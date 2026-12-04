// 巡检核心（改进方案 C8/#7）：供 `node src/ops.js health-check` 调用，也被
// qq-agent-health.timer 每 5 分钟触发。只读检查 + data/health.json 里的失败连击计数，
// 连续 3 次失败才通过 notify 通知 owner（抑制抖动），恢复时补发一次"已恢复"。
// fetchImpl / statfs 可注入：测试不打真实网络。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { openDatabase } from './sqlite.js';
import { isContainerRuntime } from './runtime.js';
import { budgetStatus } from './budget.js';
import { todayKey } from './util.js';
import { readJsonBounded } from './http-body.js';
import { parsePluginManifest } from '../plugins/manifest.js';
import { permissionFlagSupported, isolationSummary } from '../plugins/isolation.js';
import {
  SNOWLUMA_BASELINE_IMAGE, SNOWLUMA_MIN_RECOMMENDED, readComposeEnv, parseImage, compareVersions
} from './snowluma-update.js';

const OUTBOUND_STALE_MS = 6 * 60 * 60 * 1000;   // 入站静默窗口：6 小时没人说话＝静默期（原名出站水位，
                                                // 2026-10-02 判据改版后只用于比较入站时间）
const STUCK_INBOUND_MS = 60 * 60 * 1000;        // 入站到期未处理的宽限：pacing（自主节奏）下消息
                                                // 按设计可等 maxSilence（默认上限 45 分钟）才统一处理，
                                                // 60 分钟覆盖它之后仍停在 pending 才是管道死了
const DISK_MIN_BYTES = 1024 * 1024 * 1024;       // 磁盘余量：< 1GB 报警
const DISK_MAX_USED_RATIO = 0.85;               // 已用 >85% 也报警：40G 盘约剩 6G，比 1G 余量更早介入
// 待核对发送只看最近 7 天：更早的 held/unknown 属于历史遗留，不能让巡检永久按红。
const SEND_REVIEW_STALE_MS = 7 * 24 * 60 * 60 * 1000;
const NOTIFY_AFTER_STREAK = 3;                   // 连续失败到第 3 次才通知
// 两个本机探测必须带超时（2026-10-01 审查）：原来一次 fetch 用 undici 的默认上限（约 5 分钟），
// 控制台半死不活（接受连接但不响应）时，一轮巡检会被它拖住整个超时窗口 ——
// 而 qq-agent-health.timer 是 5 分钟一次，等于巡检自己叠在一起排不上。
const FETCH_TIMEOUT_MS = 10 * 1000;

/**
 * 更新路径的 `sudo -n docker` 回退通不通（与 src/core/snowluma-update.js 的 runDocker 同一条路）。
 * 用 `-n`：绝不弹密码提示；超时也压住，不让一次巡检被 sudo 拖住。
 */
function probeSudoDocker() {
  try {
    const res = spawnSync('sudo', ['-n', 'docker', 'info', '--format', '{{.ServerVersion}}'],
      { timeout: 8000, stdio: 'ignore' });
    return res?.status === 0;
  } catch {
    return false;
  }
}

/**
 * 控制台**主进程**是否被 NoNewPrivileges 加固：加固时 `sudo -n docker` 在那边**必失败**
 * （内核禁止 setuid 提权），巡检就不能拿"巡检进程自己能 sudo"当"功能可用"的证据 ——
 * 那会造出一条永不过期的假绿：巡检报"更新会走回退"，用户点按钮照样失败
 *（2026-10-09 审查；标准 unit 由 install-service.mjs 生成，默认带 NNP）。
 * 路径：systemctl show MainPID → /proc/<pid>/status 的 NoNewPrivs。
 * 拿不到（非 Linux / 服务没在跑）时按"未加固"处理 —— 保持旧行为。
 */
function mainServiceHasNoNewPrivs(service) {
  try {
    const name = String(service || '').trim();
    if (!name) return false;
    const out = spawnSync('systemctl', ['--user', 'show', '-p', 'MainPID', '--value', name],
      { timeout: 5000, encoding: 'utf8' });
    const pid = Number(String(out?.stdout || '').trim());
    if (!Number.isInteger(pid) || pid <= 0) return false;
    return /NoNewPrivs:\s*1/.test(fs.readFileSync(`/proc/${pid}/status`, 'utf8'));
  } catch {
    return false;
  }
}

// health.json 写失败时的内存兜底：磁盘满/只读时不能连"连续失败 3 次才告警"也一起失效，
// 否则最需要告警的故障反而永远不通知（同一进程内的定时巡检仍能累计连击）。
const writeFailureCache = new Map();

function loadState(dataDir) {
  let fileState = null;
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dataDir, 'health.json'), 'utf8'));
    fileState = raw && typeof raw === 'object' ? raw : null;
  } catch { /* 文件不存在/损坏 */ }
  // 写失败后文件可能还是旧的：用 lastRunAt 较新的那份，否则"磁盘满"时每轮都从旧 count 重新数，
  // 永远到不了告警阈值（2026-11-29 复审）。
  const cached = writeFailureCache.get(dataDir);
  if (cached && (!fileState || (Number(cached.lastRunAt) || 0) >= (Number(fileState.lastRunAt) || 0))) {
    return cached;
  }
  return fileState || { streaks: {} };
}

function saveState(dataDir, state) {
  const file = path.join(dataDir, 'health.json');
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
    fs.chmodSync(file, 0o600); // btrfs 兜底（Issue #11：mode 参数在该文件系统上会丢失；2026-10-12 审查）
    writeFailureCache.delete(dataDir);
  } catch (error) {
    writeFailureCache.set(dataDir, structuredClone(state));
    throw error;
  }
}

/** Agent 是否处于暂停态（runtime.paused 持久化在 config.json；读不到按未暂停）。 */
function readRuntimePaused(dataDir) {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8'));
    return cfg?.runtime?.paused === true;
  } catch {
    return false;
  }
}

/**
 * /healthz 探测地址：控制台可能只绑在具体网卡上（server.host = 192.168.x.x），
 * 固定打 127.0.0.1 会每轮误报且永远不会自愈。通配地址/本机名仍按回环探测。
 */
function consoleProbeHost(dataDir) {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8'));
    const host = String(cfg?.server?.host || '').trim();
    if (host && host !== '0.0.0.0' && host !== '::' && host !== 'localhost') {
      return host.includes(':') ? `[${host}]` : host;   // IPv6 字面量要带方括号
    }
  } catch { /* 读不到按回环 */ }
  return '127.0.0.1';
}

/** 读插件段（只看开关与授权清单；此处不加载插件、不碰任何插件代码）。 */
function readPluginConfig(dataDir) {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8'));
    const plugins = cfg?.plugins && typeof cfg.plugins === 'object' ? cfg.plugins : {};
    return {
      enabled: plugins.enabled === true,
      requireIsolation: plugins.requireIsolation !== false,
      requireNetworkIsolation: plugins.requireNetworkIsolation === true,
      networkIsolation: plugins.networkIsolation !== false,
      revoked: Array.isArray(plugins.revoked) ? plugins.revoked : [],
      enabledIds: plugins.enabledIds || []
    };
  } catch {
    return { enabled: false, requireIsolation: true, networkIsolation: true, requireNetworkIsolation: false, revoked: [], enabledIds: [] };
  }
}

/**
 * 当日预算用尽、且策略本身就会**保留未读**（此时"到期未处理"是设计使然，不该报停滞）。
 * degrade：只回 @，其余保留未读；block：整批不跑，消息留到明天 —— 两种都会让消息堆着，
 * 只豁免 degrade 的话 block 用户每天都会收到一条"收发链路可能停滞"的误报（2026-10-08 审查）。
 */
/** 读“按设计不会处理”的会话：incident block / deny.private|group / 明确不在 allow 清单里。 */
function readIntentionalChatState(dataDir) {
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8')); } catch { /* 无配置 */ }
  const blocked = new Set();
  try {
    const db = openDatabase(path.join(dataDir, 'incident-pilot.sqlite'), { readOnly: true });
    try {
      for (const row of db.prepare("SELECT chat_key AS chatKey FROM chat_runtime_controls WHERE mode='blocked'").all()) {
        blocked.add(String(row.chatKey || ''));
      }
    } finally { db.close(); }
  } catch { /* 实验功能未启用/旧库没有表 */ }
  const list = (value) => (Array.isArray(value) ? value : []).map(String);
  return {
    blocked,
    allowGroups: list(cfg?.allow?.groups),
    allowPrivate: list(cfg?.allow?.private),
    denyGroups: list(cfg?.deny?.groups),
    denyPrivate: list(cfg?.deny?.private)
  };
}

function intentionallyNotProcessed(chatKey, state) {
  const key = String(chatKey || '');
  if (state.blocked.has(key)) return true;
  const [kind, id] = key.split(':');
  const deny = kind === 'private' ? state.denyPrivate : state.denyGroups;
  if (deny.includes(id)) return true;
  const allow = kind === 'private' ? state.allowPrivate : state.allowGroups;
  // allow 为空时语义是“未配置”，不在这里替管理员下结论；非空时明确不在清单里 = 设计上不处理。
  return allow.length > 0 && !allow.includes(id);
}

function readBudgetKeepPending(dataDir) {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8'));
    const usage = JSON.parse(fs.readFileSync(path.join(dataDir, 'usage-today.json'), 'utf8'));
    // 只认"今天"的用量文件（与 sessions.todayUsage 同一口径，2026-10-13 审查）：昨天超限后、
    // 今天第一笔会话还没把文件重写之前，不能拿昨天那份豁免今天的停滞告警 —— 否则真正的
    // 管道停滞会被"预算已用尽"的豁免一整天地静默掉。
    const status = budgetStatus(cfg, usage && usage.dayKey === todayKey() ? usage : {});
    return status.exceeded && ['degrade', 'block'].includes(status.onExceed);
  } catch {
    return false;
  }
}

/**
 * 跑一轮巡检。
 * @param {object} opts
 *   dataDir / mode(observe|active) / consolePort / onebotHttpPort / onebotToken
 *   notify: async (text) => void|null   通知通道（ops.js 里接 core/notify-owner）
 *   fetchImpl / statfs / sudoDockerProbe 注入点（测试）
 * @returns {{ healthy: boolean, checks: Array, notified: string[], code: number }}
 */
export async function runHealthCheck(opts = {}) {
  const {
    dataDir,
    mode = 'active',
    consolePort = 3210,
    onebotHttpPort = 3390,
    onebotHttpUrl = '',
    onebotToken = '',
    snowlumaDir = '',
    service = '',
    containerRuntime = null,   // 可注入（测试）：null＝按运行环境判断
    noNewPrivsStatus = null,   // 可注入（测试）：null＝自动探测主服务进程
    sudoDockerProbe = null,    // 可注入（测试）：null＝走真实 probeSudoDocker()
    isolationProbe = isolationSummary, // 可注入（测试）：返回 isolationSummary() 的形状
    mcpStatus = null,          // 可注入（测试/控制台）：McpManager.status() 的行；ops 巡检没有运行时状态
    systemdDir = '',           // 可注入（测试）：默认 ~/.config/systemd/user
    installDir = '',           // 部署根目录（含 .deployment.json）：用于识别 systemd 安装
    consoleToken = '',          // 控制台 server.token：插件网络隔离缺失时要求非空
    systemctl = null,          // 可注入（测试）：返回 spawnSync 形状
    outboundStaleMs = OUTBOUND_STALE_MS,
    notify = null,
    fetchImpl = globalThis.fetch,
    fetchTimeoutMs = FETCH_TIMEOUT_MS,
    statfs = null,
    now = Date.now(),
    // 控制台「一键体检」在 **Web 进程内**调用：跳过全库 integrity_check（同步、O(库大小)）
    // 和 health.json 落盘，避免一次点击把事件循环/定时巡检的连击状态拖坏。
    integrityCheck = true,
    persist = true,
  } = opts;

  const checks = [];
  const add = (name, ok, detail = '') => checks.push({ name, ok, detail });
  const container = containerRuntime === null ? isContainerRuntime() : Boolean(containerRuntime);
  // AbortSignal.timeout 覆盖整次请求（含读 body）：挂死的服务在 fetchTimeoutMs 内必被中止，
  // 巡检不会为它多等一个 undici 默认超时。
  const probeSignal = () => AbortSignal.timeout(fetchTimeoutMs);

  // ① 控制台 /healthz（按实际绑定地址探测，见 consoleProbeHost）
  try {
    const res = await fetchImpl(`http://${consoleProbeHost(dataDir)}:${consolePort}/healthz`, { signal: probeSignal() });
    const body = await readJsonBounded(res, 64 * 1024).catch(() => ({}));
    // 只看 HTTP 200 会把 HTML 错误页/别的服务/空 {} 当成健康；必须认出本应用的结构。
    const valid = res.ok && body?.ok === true && body?.name === 'qq-agent-plus';
    add('console-healthz', valid,
      valid ? `HTTP ${res.status}`
        : res.ok ? 'HTTP 200 但响应不是 qq-agent-plus healthz' : `HTTP ${res.status}`);
  } catch (error) {
    add('console-healthz', false, error?.message ?? String(error));
  }

  // ② OneBot get_status
  try {
    const headers = { 'content-type': 'application/json' };
    if (onebotToken) headers.authorization = `Bearer ${onebotToken}`;
    // 容器里协议端是 compose 网络里的另一个服务（snowluma:3000），不是 127.0.0.1。
    // 优先用完整的 httpUrl；没给才回落到宿主机式的端口探测。
    const onebotBase = String(onebotHttpUrl || '').replace(/\/+$/, '') || `http://127.0.0.1:${onebotHttpPort}`;
    const res = await fetchImpl(`${onebotBase}/get_status`, { method: 'POST', headers, body: '{}', signal: probeSignal() });
    // 有界读：巡检目标是本机协议端，但"巡检把常驻进程读爆"这类亏不能再吃第二次（2026-10-10 审查）
    const data = await readJsonBounded(res, 256 * 1024).catch(() => ({}));
    // get_status 顶层 status=ok 只代表"接口调用成功"；QQ 掉线时 data.online/good 会是 false，
    // 只看顶层会把"协议端明确离线"误报成健康。
    const online = data?.data?.online;
    const good = data?.data?.good;
    const reportedOffline = online === false || good === false;
    add('onebot-status', res.ok && data?.status === 'ok' && !reportedOffline,
      !res.ok ? `HTTP ${res.status}`
        : reportedOffline ? `协议端报告离线（online=${online ?? '?'}, good=${good ?? '?'}）`
          : `retcode=${data?.retcode ?? '?'}`);
  } catch (error) {
    add('onebot-status', false, error?.message ?? String(error));
  }

  // ②b 协议端（SnowLuma）版本：只读 compose 项目的 .env（不 exec docker，巡检要便宜且无副作用）。
  // 低于推荐版本**不算不健康**（机器人照常工作，只是贴纸会显示成图片），所以 ok=true + 在
  // detail 里把"该升级"说清楚 —— 控制台「设置 → OneBot」页可以一键更新。
  try {
    if (!snowlumaDir) add('protocol-version', true, '未配置协议端目录（跳过）');
    else {
      const env = readComposeEnv(snowlumaDir);
      const version = parseImage(env.image).version;
      if (!env.exists) add('protocol-version', true, '没找到协议端 compose 项目（跳过）');
      else if (!version) add('protocol-version', true, `镜像 tag 认不出：${env.image || '(空)'}`);
      else if (compareVersions(version, SNOWLUMA_MIN_RECOMMENDED) < 0) {
        add('protocol-version', true,
          `${version} 低于推荐 ${SNOWLUMA_MIN_RECOMMENDED}（贴纸会显示成图片）；控制台可一键更新到 ${parseImage(SNOWLUMA_BASELINE_IMAGE).version}`);
      } else {
        add('protocol-version', true, `${version}（镜像 ${env.image}）`);
      }
    }
  } catch (error) {
    add('protocol-version', true, `跳过：${error?.message ?? error}`);
  }

  // ②b Docker 套接字可读写性（Issue #30）。
  //     协议端是靠 docker 管的，控制台里的「更新协议端」要能连上守护进程。
  //     这里用 fs.access 而不是跑 `docker info`：要的就是“这个进程的组对不对”
  //     这一个事实，不依赖守护进程本身健不健康，也不引入外部命令。
  //     ⚠️ 这一项只代表**拉起巡检的那个进程**有没有权限。巡检由 systemd timer 拉起，
  //     组同样来自 systemd --user 管理器 —— 所以它恰好能提前抓到
  //     “管理员后加进 docker 组、但用户管理器没重建”那种状态（交互 shell 里 docker 好用、
  //     只有控制台里报 permission denied），而那正是只会在点下“更新协议端”那一刻才爆发的坑。
  try {
    const dockerHost = String(process.env.DOCKER_HOST || '');
    const sock = dockerHost.startsWith('unix://') ? dockerHost.slice('unix://'.length) : '/var/run/docker.sock';
    fs.accessSync(sock, fs.constants.R_OK | fs.constants.W_OK);
    add('docker-socket', true, `可读写 ${sock}`);
  } catch (error) {
    // 主进程被 NNP 加固时回退必失败（2026-10-09 审查）：先判，别让"巡检能 sudo"造成假绿。
    const hardened = noNewPrivsStatus ?? mainServiceHasNoNewPrivs(service);
    if (error?.code === 'ENOENT') {
      // 没装 docker、或用了远程 DOCKER_HOST ——与 protocol-version 的“跳过”同一口径：
      // 这不是异常，不该把巡检报红。容器里更是常态（协议端由 compose 管）。
      add('docker-socket', true, container
        ? '容器模式：未挂载宿主 docker 套接字（协议端更新由 compose 管理，跳过）'
        : '没有 docker 套接字（未装 docker 或用了远程 DOCKER_HOST，跳过）');
    } else if (hardened) {
      add('docker-socket', false,
        `${error?.code || '不可读'}：控制台主进程被 NoNewPrivileges 加固，sudo 回退不可用，`
        + '更新协议端会失败；修法见 docs/LINUX.md「控制台里更新协议端报 docker 权限不足」');
    } else if ((sudoDockerProbe ?? probeSudoDocker)()) {
      // ⚠️ 关键：不能只因为"直连不可用"就报失败。更新路径有一条 `sudo -n docker` 回退
      //（Issue #30，与 deploy-all.sh 同一条路），那条路通则功能就是**能用**的。
      // 只报直连失败会造出一条**永不过期的误报**：巡检每 5 分钟失败一次、连击 3 次通知 owner，
      // 而因为那个条件不会自己恢复，也永远不会有"已恢复"通知。
      add('docker-socket', true,
        `直连不可用（${error?.code || '不可读'}），但 sudo -n docker 可用 —— 更新协议端会走回退；`
        + '永久修法见 docs/LINUX.md「控制台里更新协议端报 docker 权限不足」');
    } else {
      add('docker-socket', false,
        `${error?.code || '不可读'}：直连与 sudo -n docker 回退都不可用，控制台里更新协议端会失败；`
        + '见 docs/LINUX.md「控制台里更新协议端报 docker 权限不足」');
    }
  }

  // ③ 媒体工具：ffmpeg/ffprobe 是可选能力（语音转写、视频抽帧、GIF 帧条、超大图降采样）。
  // 缺失不影响文字聊天，但相关功能会失败 —— 记绿并写明安装命令，避免误报连击。
  {
    const has = (cmd) => spawnSync(cmd, ['-version'], { timeout: 3000, stdio: 'ignore' }).status === 0;
    const ffmpeg = has('ffmpeg');
    const ffprobe = has('ffprobe');
    if (ffmpeg && ffprobe) {
      add('media-tools', true, 'ffmpeg/ffprobe 可用');
    } else {
      const missing = [!ffmpeg && 'ffmpeg', !ffprobe && 'ffprobe'].filter(Boolean).join('/');
      add('media-tools', true, `未安装 ${missing}（可选：语音转写、视频抽帧、GIF 帧条不可用；`
        + 'Debian/Ubuntu 装 ffmpeg，Fedora/RHEL 装 ffmpeg 包）');
    }
  }

  // ④ 入站处理水位：判据是"**到期的入站消息有没有被处理**"，而不是"入站新 → 出站必须新"，
  //    也不是"bot 一直没说话"。
  // - observe 模式本来就不发消息 → 跳过（否则每 5 分钟固定误报）。
  // - 窗口内没有入站消息（深夜/冷清时段）→ 静默期，出站为空是正常行为 → 记 ok。
  //   2026-10-01 实测踩到：凌晨 00:13 部署后群里没人说话，出站水位在 05:40 越过 6 小时，
  //   连击到 3 次就私聊 owner 报"收发停止" —— 纯误报，判据本身把静默期排除掉。
  // - 2026-10-02 08:15 第二种误报：入站很新，但编排器按响应概率**决定不回**（日志：
  //   「未命中触发条件（概率 60%，未触发），已标记已读、不响应」），旧判据"入站新 → 出站必须新"
  //   把这种合法沉默当成收发停止，又弹了一次告警。实际上对每条入站消息，编排器要么发起回复、
  //   要么决定不回并标记已读（state='acked'），补课窗口外的入库时更是直接 acked —— 两者都算
  //   "处理过"。time-gate 的 held（故意延迟）和发送失败重试的 backoff（available_at 在未来）
  //   也都不是卡住。所以真正的故障信号只剩一个：**有消息到期了却一直停在 pending**——管道死掉
  //   才会出现这种堆积。
  // - 三种"故意不处理"要显式豁免（2026-10-02 复审补）：① 观察模式；② Agent 已暂停
  //   （orchestrator 在 paused 时直接 return，消息留在 pending）；③ 当日预算用尽且
  //   onExceed='degrade'（文档化行为："保留未读，被 @ 或跨日再处理"）。没有这三条豁免，
  //   暂停一天或预算超限的部署会被误报成"收发停滞"。
  // - STUCK_INBOUND_MS 取 60 分钟：pacing（自主节奏）下消息被设计为等待
  //   minWake~maxSilence 分钟（默认 20、上限 45）才统一处理，30 分钟宽限会把 paced 消息
  //   误判成卡住；60 分钟覆盖 pacing 上限 + 一轮宽限。注意：maxSilenceMinutes 若手工改到
  //   > 60，这里要同步调大，否则 paced 消息会被误报（控制台不暴露该键）。
  // - 2026-10-02 复审补 P1：**failed（重试耗尽）也算"没被处理"**。模型网关整体打挂时，
  //   消息会在十几秒内被三次重试耗尽、全部转 failed（这类行只有控制台手动 retry-failed 才会
  //   复活），出站随之中断 —— 只看 pending 会把这种"进程活着但完全答不了话"静默漏报。
  //   failed 只认**发生在最后一次成功出站之后**的：偶发单条失败而 bot 之后还能正常说话，
  //   不算链路停滞；生产库里两周前的旧 failed 也落在观察窗口外，不追打。
  //   已知边界：发送结果待确认（held / outbox sending|unknown）的批次不在判据内 ——
  //   那条链路由控制台的"待核对"流程人工兜底，暂不并入自动告警（避免与 time-gate 的
  //   故意延迟混淆）。
  // - 也因此不再用"还没有出站记录"提前放行：从未成功发过消息的部署，只要入站到期未处理
  //   同样要报（原先这条早退会让"模型没配/从未发出"的部署永远绿）。
  if (mode === 'observe') {
    add('outbound-freshness', true, '跳过（observe 模式不发消息）');
  } else if (readRuntimePaused(dataDir)) {
    add('outbound-freshness', true, '跳过（Agent 已暂停，消息按设计留在未读）');
  } else if (readBudgetKeepPending(dataDir)) {
    add('outbound-freshness', true, '跳过（当日预算已用尽且策略为 degrade/block：保留未读是设计行为）');
  } else {
    try {
      const db = openDatabase(path.join(dataDir, 'messages.sqlite'), { readOnly: true });
      try {
        const out = db.prepare('SELECT max(ts) AS m FROM messages WHERE self=1').get();
        const inbound = db.prepare('SELECT max(ts) AS m FROM messages WHERE self=0').get();
        const outAge = out === undefined || out.m === null ? null : now - Number(out.m);
        const inAge = inbound === undefined || inbound.m === null ? null : now - Number(inbound.m);
        if (inAge === null) {
          add('outbound-freshness', true, '静默期：还没有入站消息记录（没有人在说话，出站为空属正常）');
        } else if (inAge > outboundStaleMs) {
          add('outbound-freshness', true, `静默期：最近一次入站距今 ${Math.round(inAge / 60000)} 分钟（超过 ${Math.round(outboundStaleMs / 60000)} 分钟没人说话，出站为空属正常）`);
        } else {
          // 卡住的入站 = 到期仍未处理，两类：① pending 且已到期（max(ts, available_at) 过
          // 宽限线 —— available_at 在未来的是显式排期/退避重试，不是卡住；held 天然不算）；
          // ② failed（重试耗尽）且发生在最后一次成功出站之后（见上方注释的取舍）。
          // 两类都限定在观察窗口内：窗口外的历史遗留不追打。
          const lastOutTs = outAge === null ? 0 : now - outAge;
          const rows = db.prepare(
            "SELECT chat_key AS chatKey," +
            " COALESCE(SUM(state='pending'),0) AS pendingCount," +
            " COALESCE(SUM(state='failed' AND ts > ?),0) AS failedCount," +
            " min(ts) AS oldest" +
            " FROM messages" +
            " WHERE self=0 AND ts > ? AND max(ts, available_at) <= ?" +
            "   AND (state='pending' OR (state='failed' AND ts > ?))" +
            " GROUP BY chat_key"
          ).all(lastOutTs, now - outboundStaleMs, now - STUCK_INBOUND_MS, lastOutTs);
          const intentional = readIntentionalChatState(dataDir);
          const active = rows.filter((row) => !intentionallyNotProcessed(row.chatKey, intentional));
          const stuck = {
            pendingCount: active.reduce((sum, row) => sum + Number(row.pendingCount || 0), 0),
            failedCount: active.reduce((sum, row) => sum + Number(row.failedCount || 0), 0),
            oldest: active.length ? Math.min(...active.map((row) => Number(row.oldest) || now)) : now
          };
          const stuckCount = Number(stuck.pendingCount || 0) + Number(stuck.failedCount || 0);
          const outDetail = outAge === null ? '；还没有出站记录' : `；出站距今 ${Math.round(outAge / 60000)} 分钟`;
          if (stuckCount > 0) {
            add('outbound-freshness', false,
              `有 ${stuckCount} 条入站消息到期超过 ${Math.round(STUCK_INBOUND_MS / 60000)} 分钟未被处理` +
              (Number(stuck.failedCount) > 0 ? `（其中 ${stuck.failedCount} 条重试已耗尽）` : '') +
              `（最早一条距今 ${Math.round((now - Number(stuck.oldest)) / 60000)} 分钟）—— 收发链路可能停滞`);
          } else if (inAge < STUCK_INBOUND_MS) {
            add('outbound-freshness', true,
              `最近入站处理中（${Math.round(inAge / 60000)} 分钟前收到${outDetail}）`);
          } else {
            add('outbound-freshness', true,
              `最近入站没有到期未处理的（最后一条距今 ${Math.round(inAge / 60000)} 分钟${outDetail}）`);
          }
        }
      } finally { db.close(); }
    } catch (error) {
      add('outbound-freshness', false, `入站处理水位读不了: ${error?.message ?? error}`);
    }
  }

  // ⑤ 待核对发送：held 消息 / outbox sending|unknown 会挡住整会话（legacy 闸门）。
  // 不自动释放 unknown（可能已发出），但必须让运维看见，不能只藏在聊天页里。
  try {
    const db = openDatabase(path.join(dataDir, 'messages.sqlite'), { readOnly: true });
    try {
      const cutoff = Date.now() - SEND_REVIEW_STALE_MS;
      const held = Number(db.prepare("SELECT COUNT(*) AS n FROM messages WHERE state='held' AND ts>=?").get(cutoff)?.n) || 0;
      // 与 getChatMeta 同口径：一次 run 发 3 条只算 1 个待核对批次。
      // 老库 created_at=0 的行没有可靠时间，按历史遗留处理，不纳入巡检红线。
      const uncertain = Number(db.prepare(`SELECT COUNT(DISTINCT COALESCE(run_id,id)) AS n
        FROM outbox WHERE state IN ('sending','unknown') AND created_at>=?`).get(cutoff)?.n) || 0;
      // 最老 unknown 的年龄（老库 created_at=0 的行没有可靠时间，不参与年龄计算）。
      // 只看最近的“批次数量”看不出一个会话已经被卡了多久，日报要能直接看到。
      const oldest = Number(db.prepare(`SELECT MIN(created_at) AS at FROM outbox
        WHERE state='unknown' AND created_at>0`).get()?.at) || 0;
      const oldestDays = oldest ? Math.max(1, Math.floor((Date.now() - oldest) / 86_400_000)) : 0;
      if (held || uncertain) {
        add('send-review', false, `有 ${held} 条 held 消息、${uncertain} 条发送结果未知`
          + `${oldestDays ? `（最老一条已 ${oldestDays} 天）` : ''}`
          + '（会影响对应会话回复），请在控制台核对');
      } else {
        add('send-review', true, '没有待核对的发送');
      }
    } finally { db.close(); }
  } catch (error) {
    const message = String(error?.message ?? error);
    if (/no such (?:table: (?:outbox|messages)|column: created_at)/i.test(message)) {
      add('send-review', true, '旧库还没有发送核对表/字段（跳过）');
    } else {
      add('send-review', false, `发送核对清单读不了: ${message}`);
    }
  }

  // ⑥ 磁盘余量
  try {
    const st = typeof statfs === 'function' ? statfs(dataDir) : fs.statfsSync(dataDir);
    const avail = Number(st.bavail) * Number(st.bsize);
    // 老测试桩只给 bavail/bsize；拿不到总量时退回“只看余量”，不能把 NaN 当 100% 已用。
    const total = Number(st.blocks) * Number(st.bsize);
    const free = Number(st.bfree) * Number(st.bsize);
    const usedRatio = total > 0 && Number.isFinite(free) ? Math.min(1, Math.max(0, 1 - free / total)) : 0;
    const tooFull = usedRatio > DISK_MAX_USED_RATIO;
    add('disk-space', avail >= DISK_MIN_BYTES && !tooFull,
      `可用 ${(avail / 1024 / 1024 / 1024).toFixed(2)} GB`
      + (total > 0 ? `（已用 ${(usedRatio * 100).toFixed(0)}%）` : '')
      + (tooFull ? `，超过 ${Math.round(DISK_MAX_USED_RATIO * 100)}% 阈值` : ''));
  } catch (error) {
    add('disk-space', false, `磁盘余量读不了: ${error?.message ?? error}`);
  }

  // ⑥ 自动更新状态
  if (container) {
    // 容器里的更新是"换镜像"，没有 auto-update.json 这回事；旧卷里残留的 failed 状态
    // 也不能拿到这里报红（那会让迁移过来的用户永久看到一条无法自愈的告警）。
    add('auto-update', true, '容器模式：应用由镜像管理（跳过自动更新状态）');
  } else {
    try {
      const upd = JSON.parse(fs.readFileSync(path.join(dataDir, 'auto-update.json'), 'utf8'));
      add('auto-update', upd?.status !== 'failed', upd?.status === 'failed' ? `status=failed（${String(upd?.error || '').slice(0, 120)}）` : `status=${upd?.status ?? 'unknown'}`);
    } catch {
      add('auto-update', true, '跳过（无 auto-update.json）');
    }
  }

  // ⑦ 部署中断标记（36c649a 加固项）：存在＝上次部署被 SIGKILL/OOM 打断且未收尾
  const marker = path.join(dataDir, '.deploy-in-progress');
  if (container) {
    add('deploy-interrupted', true, '容器模式：不适用（部署由镜像/编排负责）');
  } else {
    add('deploy-interrupted', !fs.existsSync(marker), fs.existsSync(marker) ? '存在中断标记，按 docs/LINUX.md「部署被中断后怎么恢复」处理' : '');
  }

  // ⑧ messages 库完整性（适配层只读打开）。控制台交互体检跳过：DatabaseSync 会同步扫全库。
  if (integrityCheck) {
    try {
      const db = openDatabase(path.join(dataDir, 'messages.sqlite'), { readOnly: true });
      try {
        const row = db.prepare('PRAGMA integrity_check').get();
        add('sqlite-integrity', row?.integrity_check === 'ok', row?.integrity_check ?? '');
      } finally { db.close(); }
    } catch (error) {
      add('sqlite-integrity', false, error?.message ?? String(error));
    }
  }

  // ⑨ 插件（v1）：装了几个、授权几个、manifest 有没有问题、这台机器能不能隔离。
  // 巡检是**独立进程**（ops health-check），拿不到运行中注册表的状态 —— 它只查磁盘与配置；
  // "某个插件此刻是不是在跑"由控制台「插件」页回答（那是唯一有活注册表的地方）。
  try {
    const pluginCfg = readPluginConfig(dataDir);
    if (pluginCfg.enabled !== true) add('plugins', true, '插件总开关关着（跳过）');
    else {
      const root = path.join(dataDir, 'plugins');
      let entries = [];
      // 跳过宿主自己的中间目录（.staging-/.backup-/.removed-）：它们里面有 plugin.json，
      // 但目录名与 id 不一致 —— 不跳过就是"每次升级后巡检永久报红"（2026-10-15 复审 P1）
      try {
        entries = fs.readdirSync(root, { withFileTypes: true })
          .filter((e) => e.isDirectory() && !e.name.startsWith('.'));
      }
      catch { entries = []; }
      const broken = [];
      for (const entry of entries) {
        const dir = path.join(root, entry.name);
        let raw = null;
        try { raw = JSON.parse(fs.readFileSync(path.join(dir, 'plugin.json'), 'utf8')); }
        catch { broken.push(`${entry.name}（读不到 plugin.json）`); continue; }
        // 与宿主用**同一份**校验（plugins/manifest.js）：两处口径分裂的话，
        // "巡检说没事、宿主却拒载"是最难受的一种状态。
        const parsed = parsePluginManifest(raw, { dir });
        if (!parsed.ok) broken.push(`${entry.name}（${parsed.error}）`);
        else if (parsed.manifest.id !== entry.name) broken.push(`${entry.name}（manifest 的 id 与目录名不一致）`);
      }
      const cannotRun = !permissionFlagSupported() && pluginCfg.requireIsolation !== false;
      // 网络隔离：本机做不到时——要求了就报红（fail-closed 说好的不许装），没要求就如实说明（不报红，
      // 否则 Windows/macOS 上每次巡检都红，等于把红变成噪音）
      const netOk = (isolationProbe ?? isolationSummary)().net;
      // requireNetworkIsolation 会强制启隔离（host.js），与 networkIsolation 是否勾选无关；
      // 只看要求位，否则"要求了但又取消勾选"时插件全被拒载、巡检却报绿。
      const netBlocked = pluginCfg.requireNetworkIsolation === true && !netOk;
      // registry 的拒载条件同一口径：无令牌且没有网络隔离时，插件一个都不会加载。
      const tokenBlocked = !String(consoleToken || '').trim()
        && !(pluginCfg.networkIsolation === true && netOk);
      const revoked = pluginCfg.revoked.length
        ? `撤回名单 ${pluginCfg.revoked.length} 条（${pluginCfg.revoked.slice(0, 3).join(', ')}${pluginCfg.revoked.length > 3 ? ' …' : ''}）`
        : '';
      const detail = [
        `已装 ${entries.length} 个，授权 ${Array.isArray(pluginCfg.enabledIds) ? pluginCfg.enabledIds.length : 0} 个`,
        broken.length ? `有问题：${broken.join('; ')}` : '',
        revoked,
        cannotRun ? '本机 Node 不支持权限隔离，插件不会被加载（换 Node，或明确关掉 plugins.requireIsolation）' : '',
        !netOk && pluginCfg.networkIsolation !== false && !pluginCfg.requireNetworkIsolation
          ? '插件进程的网络未隔离（本机没有可用的网络命名空间）：插件能自己连出去，控制台里也会显示'
          : '',
        netBlocked ? '要求网络隔离但本机做不到，插件不会被加载（换 Linux，或关掉 plugins.requireNetworkIsolation）' : '',
        tokenBlocked ? '控制台没有设置 server.token，而本机无法隔离插件网络，插件不会被加载（先在控制台设置令牌）' : ''
      ].filter(Boolean).join('；');
      add('plugins', broken.length === 0 && !cannotRun && !netBlocked && !tokenBlocked, detail);
    }
  } catch (error) {
    add('plugins', false, error?.message ?? String(error));
  }

  // ⑨b MCP 隔离：配置要求隔离却没起来 / 未沙箱又没显式信任 → 报红；
  // 显式信任的未沙箱 server 只做说明（管理员已经拍过板）。
  if (Array.isArray(mcpStatus)) {
    const enabled = mcpStatus.filter((row) => row?.enabled !== false);
    if (enabled.length) {
      // 除了隔离问题，还要报“根本没起来”：配置里有 enabled、但既不在启动/重启、
      // 也没有 ready，说明 spawn 失败或启动流程卡死；不能等 error 字段非空才报。
      const unavailable = (row) => !row?.ready && !row?.starting && !row?.restarting;
      // 显式 sandbox.mode:'off' 是管理员要求不隔离，不算“未按配置隔离”；
      // 但 networkIsolation/permissionIsolation 仍是硬要求，不能被 mode:'off' 豁免。
      const isolateMismatch = (row) => (row.networkIsolation === true || row.permissionIsolation === true || row.sandboxMode !== 'off')
        && row.unsandboxed && row.allowUnsandboxed !== true;
      const bad = enabled.filter((row) => row.sandboxError || isolateMismatch(row) || unavailable(row));
      const trusted = enabled.filter((row) => row.unsandboxed && row.allowUnsandboxed === true);
      const detail = bad.length
        ? `有 ${bad.length} 个 server 不可用或未按配置隔离：${bad.map((row) => row.id).join(', ')}`
        : `已配置 ${enabled.length} 个 server`
          + `${trusted.length ? `，其中 ${trusted.length} 个显式未沙箱` : ''}`;
      add('mcp-isolation', bad.length === 0, detail);
    }
  }

  // ⑩ systemd 定时器完整性：升级只换代码，不会重跑 install-timers —— 新增 timer
  //（例如 0.9.14 的 backup-drill）在旧安装上会静默缺失，巡检以前完全看不到这类漂移。
  // 识别安装方式不能只看 backup.timer：整套定时器都没装时它也会缺席，会被误判成手动部署。
  // 部署记录（.deployment.json）或主服务 unit 存在，就说明是 systemd 安装，必须查全 5 个；
  // Docker/手动部署不报红。定时器还要已启用、正在运行、上次任务成功；从未触发会明确显示。
  if ((process.platform === 'linux' || systemdDir) && !container) {
    const dir = systemdDir || path.join(os.homedir(), '.config', 'systemd', 'user');
    const has = (name) => fs.existsSync(path.join(dir, name));
    const serviceName = String(service || '').trim();
    const serviceUnit = serviceName && !serviceName.endsWith('.service') ? `${serviceName}.service` : serviceName;
    const deploymentFile = installDir ? path.join(installDir, '.deployment.json') : '';
    const systemdManaged = has('qq-agent-backup.timer')
      || Boolean(deploymentFile && fs.existsSync(deploymentFile))
      || Boolean(serviceUnit && has(serviceUnit));
    if (systemdManaged) {
      const required = ['qq-agent-backup.timer', 'qq-agent-backup-drill.timer', 'process-guard.timer', 'qq-agent-health.timer', 'qq-agent-audit-prune.timer'];
      const missing = required.filter((name) => !has(name));
      if (missing.length) {
        add('systemd-timers', false, `缺少 ${missing.join('、')}：升级后需执行 node src/ops.js install-timers --confirm`);
      } else if (typeof systemctl !== 'function' && (systemdDir || process.platform !== 'linux')) {
        add('systemd-timers', true, '5 个定时器文件齐全（测试目录，未检查运行状态）');
      } else {
        const runSystemctl = typeof systemctl === 'function'
          ? systemctl
          : (args) => spawnSync('systemctl', args, { encoding: 'utf8', timeout: 3000 });
        const show = (unit, props) => {
          const res = runSystemctl(['--user', 'show', unit, ...props.flatMap((p) => ['-p', p])]);
          if (!res || res.status !== 0) return null;
          return Object.fromEntries(String(res.stdout || '').split('\n').filter(Boolean).map((line) => {
            const i = line.indexOf('=');
            return i < 0 ? [line, ''] : [line.slice(0, i), line.slice(i + 1)];
          }));
        };
        const problems = [];
        const notes = [];
        // 按 unit 的实际周期留出宽限；超过说明 timer 虽 active 但已经不再按期触发。
        const ageLimits = {
          'qq-agent-backup.timer': 8 * 24 * 60 * 60 * 1000,
          'qq-agent-backup-drill.timer': 32 * 24 * 60 * 60 * 1000,
          'process-guard.timer': 30 * 60 * 1000,
          'qq-agent-health.timer': 20 * 60 * 1000,
          'qq-agent-audit-prune.timer': 32 * 24 * 60 * 60 * 1000
        };
        const parseTrigger = (value) => {
          if (!value || value === 'n/a') return null;
          const match = /(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})/.exec(String(value));
          if (!match) return NaN;
          return Date.parse(`${match[1]}T${match[2]}`);
        };
        const ageText = (ms) => {
          const hours = ms / 3600000;
          return hours >= 48 ? `${Math.round(hours / 24)} 天` : `${Math.round(hours)} 小时`;
        };
        for (const timer of required) {
          const info = show(timer, ['UnitFileState', 'ActiveState', 'LastTriggerUSec']);
          if (!info) { problems.push(`${timer} 状态读取失败`); continue; }
          // enabled-runtime/static/generated 等都不是重启后仍生效的持久启用。
          if (!/^(enabled|linked)$/.test(info.UnitFileState || '')) {
            problems.push(`${timer} 未持久启用（${info.UnitFileState || 'unknown'}）`);
          }
          if (info.ActiveState !== 'active') problems.push(`${timer} 未运行（${info.ActiveState || 'unknown'}）`);
          const lastAt = parseTrigger(info.LastTriggerUSec);
          if (Number.isNaN(lastAt)) problems.push(`${timer} 上次触发时间无法解析（${info.LastTriggerUSec}）`);
          else if (lastAt === null) notes.push(`${timer} 尚未首次触发`);
          else {
            const age = now - lastAt;
            const limit = ageLimits[timer] || 24 * 60 * 60 * 1000;
            if (age > limit) problems.push(`${timer} 上次触发距今 ${ageText(age)}，已超过应有周期`);
          }
          const service = timer.replace(/\.timer$/, '.service');
          // 巡检自己的 unit 不能拿"上次退出码"判本轮：一次失败会让下一次永远读到 exit-code，
          // 形成自锁告警环（本轮的实际 checks 已经能说明问题）。只跳过这一条自引用。
          if (service === 'qq-agent-health.service') continue;
          const last = show(service, ['Result', 'ExecMainStatus']);
          if (!last) problems.push(`${service} 上次结果读取失败`);
          else if (last.Result && last.Result !== 'success') {
            problems.push(`${service} 上次结果 ${last.Result}${Number(last.ExecMainStatus) ? `（退出码 ${last.ExecMainStatus}）` : ''}`);
          } else if (Number(last.ExecMainStatus)) {
            problems.push(`${service} 上次退出码 ${last.ExecMainStatus}`);
          }
        }
        add('systemd-timers', problems.length === 0,
          [problems.join('；'), notes.join('；')].filter(Boolean).join('；') || '5 个定时器已持久启用、运行中，最近按期触发，上次任务成功');
      }
    } else {
      add('systemd-timers', true, '未使用 systemd 定时器（Docker/手动部署）');
    }
  }

  let healthy = checks.every((c) => c.ok);

  // ── 抑制与通知：按类别计连击；连续 NOTIFY_AFTER_STREAK 次失败才通知，恢复补发一次 ──
  // persist=false 时（控制台交互体检）不读/不写 health.json，避免覆盖定时巡检的连击状态。
  const notified = [];
  if (persist) {
  const state = loadState(dataDir);
  state.streaks = state.streaks || {};
  state.lastRunAt = now;
  state.healthy = healthy;
  state.lastResults = checks;
  if (typeof notify === 'function') {
    for (const c of checks) {
      const prev = state.streaks[c.name] || { count: 0 };
      if (!c.ok) {
        const count = prev.count + 1;
        // 保留上一轮的送达痕迹：整体重写会把 lastNotifiedAt/notifyError 抹掉，
        // 于是"这轮到底发出去没有"再也查不到（2026-09-30 审查 P1）。
        const next = { count, lastDetail: c.detail };
        // 用 != null 而不是真值判断：注入的 now 允许为 0（测试造时间），
        // 真值判断会把已送达的 0 当成"没送过"从而每轮重发（2026-09-30 复审）。
        if (prev.lastNotifiedAt != null) next.lastNotifiedAt = prev.lastNotifiedAt;
        if (prev.notifyError) next.notifyError = prev.notifyError;
        state.streaks[c.name] = next;
        // 到达阈值后**每轮都重试直到送达成功**：告警通道正是 OneBot HTTP，
        // 最需要告警的故障场景下最容易发不出去；原来只在 count===3 那一次尝试，
        // 一次瞬时失败就等于整段故障期静默（2026-09-30 审查 P1）。
        if (count >= NOTIFY_AFTER_STREAK && next.lastNotifiedAt == null) {
          const sent = await tryNotify(notify, `【QQ Agent 健康告警】${c.name} 连续 ${count} 次检查失败：${c.detail || '无详情'}（每 5 分钟巡检一次，恢复后会通知）`);
          if (sent.ok) {
            state.streaks[c.name].lastNotifiedAt = now;
            delete state.streaks[c.name].notifyError;
            notified.push(`告警:${c.name}`);
          } else {
            state.streaks[c.name].notifyError = sent.detail;
          }
        }
      } else if (prev.count >= NOTIFY_AFTER_STREAK) {
        // 恢复通知同样看结果：发失败了照常清零连击（已经恢复是事实），但记下失败痕迹 ——
        // 成功后要把痕迹清掉，否则留一条"上次恢复没发出去"的陈旧诊断（2026-09-30 复审）。
        const sent = await tryNotify(notify, `【QQ Agent 健康恢复】${c.name} 已恢复正常`);
        if (sent.ok) {
          notified.push(`恢复:${c.name}`);
          delete state.recoveryNotifyError;
        } else {
          state.recoveryNotifyError = sent.detail;
        }
        state.streaks[c.name] = { count: 0 };
      } else if (prev.count) {
        state.streaks[c.name] = { count: 0 };
      }
    }
  }
  try { saveState(dataDir, state); } catch (error) {
    // 写不进去不能静默：磁盘满恰恰是最需要看到这条日志的时候。systemd 每次巡检都是新进程，
    // 内存里的连击状态无法跨轮累积 —— 所以写入失败本身算一项独立失败并立即尝试告警，
    // 不能等 health.json 里的 streak 到 3（那个文件已经写不进去了）。2026-11-30 复审 P2。
    const detail = `health.json 写入失败：${error?.message ?? error}`;
    console.error(`[health] ${detail}`);
    checks.push({ name: 'health-state', ok: false, detail });
    healthy = false;
    if (typeof notify === 'function') {
      const sent = await tryNotify(notify, `【QQ Agent 健康告警】巡检状态写入失败：${detail}（检查磁盘空间/只读/权限；后续巡检可能无法累计连击）`);
      if (sent.ok) notified.push('告警:health-state');
      else console.error(`[health] 状态写入失败告警未送达：${sent.detail}`);
    }
  }
  }

  return { healthy, checks, notified, code: healthy ? 0 : 1 };
}

/**
 * 调用注入的通知器并归一化结果。
 * 生产注入的是 notify-owner 的 sendOwnerText：它**失败时返回 { ok:false, detail } 而不抛**，
 * 所以只 try/catch 会把"没发出去"当成"已送达"。两种失败都要认（2026-09-30 审查 P1）。
 * 返回 undefined（旧测试里的式样 `async (text) => { notes.push(text) }`）按成功处理。
 */
async function tryNotify(notify, text) {
  try {
    const r = await notify(text);
    if (r && typeof r === 'object' && r.ok === false) {
      return { ok: false, detail: String(r.detail || r.error || '通知发送失败') };
    }
    return { ok: true, detail: '' };
  } catch (error) {
    return { ok: false, detail: error?.message ?? String(error) };
  }
}
