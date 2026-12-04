// 健康巡检测试（改进方案 C8/#7）：检查项分支、observe 跳过、失败连击抑制、恢复通知。
// 全桩件化（fetch/statfs/notify 注入），不打真实网络；health.json 落盘在临时目录。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const { runHealthCheck } = await import('../src/core/health-check.js');
const { openDatabase } = await import('../src/core/sqlite.js');
const { readOwnerUin } = await import('../src/core/notify-owner.js');
const { todayKey } = await import('../src/core/util.js');

// docker-socket 探针会读真实 /var/run/docker.sock，而本文件多条用例断言的是"全绿 / healthy"。
// 2026-10-10 实测（issue #30）：更新器的部署前门禁跑在加固 unit 里，若该单元继承的用户管理器
// 没有 docker 组，套接字必然不可访问、sudo 回退又必被 NoNewPrivileges 挡死，本文件恰好 3 条
// 用例必红、门禁拒绝升级 —— 而 CI / 开发机的测试进程都在 docker 组里，这个机器环境依赖一直
// 不可见。这里统一把 DOCKER_HOST 指向自建的可读假套接字，让本文件与机器环境解耦；
// "不可访问 → 报红"的真实失败路径由下面那条专用用例（000 权限套接字 + 注入 NNP 状态）覆盖。
const dockerSockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-health-sock-'));
const dockerSock = path.join(dockerSockDir, 'docker.sock');
fs.writeFileSync(dockerSock, '');
process.env.DOCKER_HOST = `unix://${dockerSock}`;
after(() => fs.rmSync(dockerSockDir, { recursive: true, force: true }));

// 每个用例的数据目录都记下来，整文件跑完统一清：在此之前这些目录是**只建不删**的，
// 单跑这个文件多跑几次就会在系统临时目录里堆一地 qq-health-*（本仓的测试套件只在整轮结束时
// 兜底扫一遍，单跑没有那道网；2026-10-16 连续单跑时数出 87 个）
const madeDataDirs = [];
after(() => {
  for (const dir of madeDataDirs) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 句柄占用就算了 */ }
  }
});

function makeDataDir({ withDb = true, withUpdaterState = false, withMarker = false, outboundAgoMs = 0, inboundAgoMs = 0, inboundState = 'pending', inboundAvailableInMs = null, runtimePaused = false, budgetDegraded = false, budgetPolicy = 'degrade', extraInbound = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-health-'));
  madeDataDirs.push(dir);
  if (runtimePaused || budgetDegraded) {
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
      runtime: { mode: 'active', paused: runtimePaused },
      api: { budget: budgetDegraded ? { enabled: true, dailyYuan: 1, onExceed: budgetPolicy } : {} }
    }));
  }
  if (budgetDegraded) {
    fs.writeFileSync(path.join(dir, 'usage-today.json'), JSON.stringify({ dayKey: todayKey(), estimatedYuan: 2, unpricedRuns: 0 }));
  }
  if (withDb) {
    const db = openDatabase(path.join(dir, 'messages.sqlite'));
    db.exec(`CREATE TABLE IF NOT EXISTS messages (
      chat_key TEXT NOT NULL, id INTEGER NOT NULL, mid TEXT, ts INTEGER NOT NULL,
      sender_id TEXT, sender_name TEXT, text TEXT NOT NULL, self INTEGER NOT NULL DEFAULT 0,
      reply TEXT, media TEXT NOT NULL DEFAULT '[]', mentions_self INTEGER NOT NULL DEFAULT 0,
      target_user_id TEXT NOT NULL DEFAULT '', event_kind TEXT NOT NULL DEFAULT 'message',
      state TEXT NOT NULL DEFAULT 'pending', lease_id TEXT, attempts INTEGER NOT NULL DEFAULT 0,
      available_at INTEGER NOT NULL DEFAULT 0, error TEXT
    )`);
    const now = Date.now();
    // outboundAgoMs = null 表示"库里从来没有出站记录"（模型未配/从未成功发出的部署）
    if (outboundAgoMs !== null) {
      db.prepare('INSERT INTO messages (chat_key, id, ts, text, self) VALUES (?, ?, ?, ?, 1)').run('group:1', 1, now - outboundAgoMs, 'hi');
    }
    // inboundAgoMs = null 表示"库里从来没有入站记录"；
    // inboundAvailableInMs = null 表示 available_at=0（真实入库的默认值：立即到期）
    if (inboundAgoMs !== null) {
      const availableAt = inboundAvailableInMs === null ? 0 : now + inboundAvailableInMs;
      db.prepare('INSERT INTO messages (chat_key, id, ts, text, self, state, available_at) VALUES (?, ?, ?, ?, 0, ?, ?)')
        .run('group:1', 2, now - inboundAgoMs, '有人吗', inboundState, availableAt);
    }
    // 额外的历史入站行（例如"窗口外的旧 failed 不追打"用例）
    if (extraInbound) {
      db.prepare('INSERT INTO messages (chat_key, id, ts, text, self, state, available_at) VALUES (?, ?, ?, ?, 0, ?, ?)')
        .run('group:1', 3, now - extraInbound.agoMs, '旧消息', extraInbound.state, 0);
    }
    db.close();
  }
  if (withUpdaterState) {
    fs.writeFileSync(path.join(dir, 'auto-update.json'), JSON.stringify({ status: 'failed', error: 'boom' }));
  }
  if (withMarker) fs.writeFileSync(path.join(dir, '.deploy-in-progress'), '{}');
  return dir;
}

const okFetch = async (url) => {
  const body = String(url).includes('/healthz')
    ? { ok: true, name: 'qq-agent-plus', version: '1.0.1', onebotConnected: true }
    : { status: 'ok', retcode: 0, data: { online: true, good: true } };
  return { ok: true, status: 200, json: async () => body };
};
const badFetch = async () => { throw new Error('ECONNREFUSED'); };
const okStatfs = () => ({ bavail: 100, bsize: 1024 * 1024 * 1024 });          // 100GB
const lowStatfs = () => ({ bavail: 0.2, bsize: 1024 * 1024 * 1024 });          // 0.2GB
// 余量还有 5GB（过旧阈值），但已用 95%（40G 盘对应的真实盘满前形态）
const fullStatfs = () => ({ bavail: 5, bfree: 5, blocks: 100, bsize: 1024 * 1024 * 1024 });

test('docker-socket：主进程被 NNP 加固时报红并指向修法，不再拿巡检的 sudo 当证据', async (t) => {
  // 2026-10-09 审查：巡检 unit 没有 NNP，而控制台主 unit 有（标准部署）—— 旧逻辑会让
  // "巡检进程能 sudo" 被当成"更新会走回退"，用户点按钮照样失败，是一条永不过期的假绿。
  if (process.platform === 'win32') return t.skip('需要 POSIX 权限位造 EACCES（Windows 无法复现）');
  if (process.getuid?.() === 0) return t.skip('root 无视权限位，造不出 EACCES');
  const dir = makeDataDir({});
  const sock = path.join(dir, 'fake-docker.sock');
  fs.writeFileSync(sock, '');
  fs.chmodSync(sock, 0o000);
  const prevHost = process.env.DOCKER_HOST;
  process.env.DOCKER_HOST = `unix://${sock}`;
  try {
    const r = await runHealthCheck({
      dataDir: dir, fetchImpl: okFetch, statfs: okStatfs, notify: null,
      service: 'qq-agent-linux.service', noNewPrivsStatus: true
    });
    const item = r.checks.find((c) => c.name === 'docker-socket');
    assert.ok(item, '巡检必须包含 docker-socket 一项');
    assert.equal(item.ok, false, '主进程加固且直连不可用 → 报红（旧行为在这里出假绿）');
    assert.match(String(item.detail), /NoNewPrivileges/);
  } finally {
    if (prevHost === undefined) delete process.env.DOCKER_HOST;
    else process.env.DOCKER_HOST = prevHost;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('docker-socket：主进程未加固且 sudo -n docker 可用 → 报"走回退"而不是红（防永不过期误报）', async (t) => {
  // health-check 里"直连不可用但 sudo 回退可用 → 报绿"那一支是防误报的防线：报红会每 5 分钟
  // 失败一次、连击 3 次通知 owner，而条件不会自愈（也不会有"已恢复"）。加了可注入的
  // sudoDockerProbe 之后这条分支才有确定性覆盖 —— 此前只在"无 docker 组 + 未加固 + 免密
  // sudo"的真实机器上被偶然走到，文件级 DOCKER_HOST 解耦后就再也碰不到了（2026-10-10 审查）。
  if (process.platform === 'win32') return t.skip('需要 POSIX 权限位造 EACCES（Windows 无法复现）');
  if (process.getuid?.() === 0) return t.skip('root 无视权限位，造不出 EACCES');
  const prevHost = process.env.DOCKER_HOST;
  try {
    const run = async (sudoOk) => {
      const dir = makeDataDir({});
      const sock = path.join(dir, 'fake-docker.sock');
      fs.writeFileSync(sock, '');
      fs.chmodSync(sock, 0o000);
      process.env.DOCKER_HOST = `unix://${sock}`;
      try {
        const r = await runHealthCheck({
          dataDir: dir, fetchImpl: okFetch, statfs: okStatfs, notify: null,
          service: 'qq-agent-linux.service', noNewPrivsStatus: false,
          sudoDockerProbe: () => sudoOk
        });
        return r.checks.find((c) => c.name === 'docker-socket');
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    };
    const fallback = await run(true);
    assert.equal(fallback.ok, true, '有可用的 sudo 回退就不能报红（否则是永不过期的误报）');
    assert.match(String(fallback.detail), /回退/);
    const none = await run(false);
    assert.equal(none.ok, false, '直连与回退都不可用才是真故障');
    assert.match(String(none.detail), /回退都不可用/);
  } finally {
    if (prevHost === undefined) delete process.env.DOCKER_HOST;
    else process.env.DOCKER_HOST = prevHost;
  }
});

test('send-review：同一次运行的 unknown 按 run 计数，历史遗留不永久报红', async () => {
  const dir = makeDataDir({ inboundAgoMs: null, outboundAgoMs: 0 });
  const db = openDatabase(path.join(dir, 'messages.sqlite'));
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS outbox (
      id TEXT PRIMARY KEY, run_id TEXT, chat_key TEXT NOT NULL,
      state TEXT NOT NULL, payload TEXT NOT NULL, message_id TEXT, error TEXT,
      created_at INTEGER NOT NULL DEFAULT 0
    )`);
    const now = Date.now();
    for (let i = 0; i < 3; i += 1) {
      db.prepare('INSERT INTO outbox(id,run_id,chat_key,state,payload,created_at) VALUES (?,?,?,?,?,?)')
        .run(`op-${i}`, 'run-1', 'group:1', 'unknown', '{}', now);
    }
  } finally { db.close(); }
  const fresh = await runHealthCheck({ dataDir: dir, fetchImpl: okFetch, statfs: okStatfs, notify: null });
  const item = fresh.checks.find((c) => c.name === 'send-review');
  assert.equal(item.ok, false);
  assert.match(item.detail, /1 条发送结果未知/, '三条同 run 的 unknown 只算 1 个批次');

  const db2 = openDatabase(path.join(dir, 'messages.sqlite'));
  try { db2.prepare('UPDATE outbox SET created_at=?').run(Date.now() - 30 * 86400000); } finally { db2.close(); }
  const old = await runHealthCheck({ dataDir: dir, fetchImpl: okFetch, statfs: okStatfs, notify: null });
  assert.equal(old.checks.find((c) => c.name === 'send-review').ok, true, '30 天前的遗留不报红');
});

test('全绿：控件/OneBot/水位/磁盘/完整性都过 → healthy，退出码 0', async () => {
  const dir = makeDataDir();
  const r = await runHealthCheck({ dataDir: dir, fetchImpl: okFetch, statfs: okStatfs, notify: null });
  assert.equal(r.healthy, true);
  assert.equal(r.code, 0);
  assert.equal(r.checks.find((c) => c.name === 'console-healthz').ok, true);
  assert.equal(r.checks.find((c) => c.name === 'onebot-status').ok, true);
  assert.equal(r.checks.find((c) => c.name === 'sqlite-integrity').ok, true);
});

test('控制台 /healthz 返回 HTML 200 / 空对象 也要报红', async () => {
  for (const body of ['<html>not the app</html>', '{}', JSON.stringify({ ok: true })]) {
    const dir = makeDataDir();
    const fetchImpl = async (url) => String(url).includes('/healthz')
      ? { ok: true, status: 200, text: async () => body }
      : { ok: true, status: 200, text: async () => JSON.stringify({ status: 'ok', retcode: 0, data: { online: true, good: true } }) };
    const r = await runHealthCheck({ dataDir: dir, fetchImpl, statfs: okStatfs, notify: null });
    const item = r.checks.find((c) => c.name === 'console-healthz');
    assert.equal(item.ok, false, `响应 ${body} 不能算健康`);
    assert.equal(r.healthy, false);
  }
});

test('OneBot 明确离线（get_status 顶层 ok 但 data.online=false）→ 必须报红', async () => {
  const dir = makeDataDir();
  const offlineFetch = async (url) => {
    const body = String(url).includes('/get_status')
      ? { status: 'ok', retcode: 0, data: { online: false, good: false } }
      : { ok: true };
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  };
  const r = await runHealthCheck({ dataDir: dir, fetchImpl: offlineFetch, statfs: okStatfs, notify: null });
  const item = r.checks.find((c) => c.name === 'onebot-status');
  assert.equal(item.ok, false, '协议端明确离线不能报通过');
  assert.match(item.detail, /online=false|good=false/);
  assert.equal(r.healthy, false);
});

test('控制台不可达 → 该项失败、healthy=false、退出码 1', async () => {
  const dir = makeDataDir();
  const r = await runHealthCheck({ dataDir: dir, fetchImpl: badFetch, statfs: okStatfs, notify: null });
  assert.equal(r.healthy, false);
  assert.equal(r.code, 1);
  assert.match(r.checks.find((c) => c.name === 'console-healthz').detail, /ECONNREFUSED/);
});

test('控制台绑具体网卡时按该地址探测 /healthz（固定 127.0.0.1 会永远误报）', async () => {
  const dir = makeDataDir();
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ server: { host: '192.168.1.10' } }));
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(String(url));
    return { ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0 }) };
  };
  await runHealthCheck({ dataDir: dir, consolePort: 4321, fetchImpl, statfs: okStatfs, notify: null });
  assert.ok(urls.includes('http://192.168.1.10:4321/healthz'), JSON.stringify(urls));
  assert.equal(urls.some((url) => url.includes('127.0.0.1:4321')), false);
});

test('health.json 写不进去时连击仍能累计并告警（磁盘满不能把告警通道一起弄哑）', async () => {
  const dir = makeDataDir();
  const notified = [];
  // 关键前提：文件存在且已是旧的 count=1。只有"文件不存在"时才用内存兜底的话，
  // 磁盘满场景会每轮读回旧 count，永远到不了阈值（2026-11-29 复审）。
  fs.writeFileSync(path.join(dir, 'health.json'), JSON.stringify({
    streaks: { 'console-healthz': { count: 1, lastDetail: 'old' } }, lastRunAt: 1
  }));
  const realWrite = fs.writeFileSync;
  fs.writeFileSync = function patched(target, ...rest) {
    if (String(target).includes('health.json')) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
    return realWrite.call(fs, target, ...rest);
  };
  try {
    for (let i = 0; i < 3; i += 1) {
      await runHealthCheck({
        dataDir: dir, fetchImpl: badFetch, statfs: okStatfs,
        notify: async (text) => { notified.push(text); }
      });
    }
  } finally { fs.writeFileSync = realWrite; }
  assert.ok(notified.some((text) => /健康告警/.test(text)), '写失败也要能累计到阈值并告警');
});

test('health.json 写失败当轮就是独立失败并立即告警（systemd 新进程不靠内存连击）', async () => {
  const dir = makeDataDir();
  const notified = [];
  const realWrite = fs.writeFileSync;
  fs.writeFileSync = function patched(target, ...rest) {
    if (String(target).includes('health.json')) throw Object.assign(new Error('read-only fs'), { code: 'EROFS' });
    return realWrite.call(fs, target, ...rest);
  };
  try {
    const r = await runHealthCheck({
      dataDir: dir, fetchImpl: okFetch, statfs: okStatfs,
      notify: async (text) => { notified.push(text); }
    });
    assert.equal(r.healthy, false);
    assert.equal(r.code, 1);
    const stateCheck = r.checks.find((c) => c.name === 'health-state');
    assert.equal(stateCheck?.ok, false, '写盘失败要成为独立巡检项');
    assert.match(String(stateCheck.detail), /health\.json 写入失败/);
    assert.ok(notified.some((text) => /巡检状态写入失败/.test(text)), '当轮就要尝试告警');
  } finally { fs.writeFileSync = realWrite; }
});

test('systemd 定时器：未启用/未运行/上次失败都要报红，未触发只提示', async (t) => {
  const dataDir = makeDataDir({});
  const unitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-health-units-live-'));
  t.after(() => {
    fs.rmSync(unitDir, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const timers = ['qq-agent-backup.timer', 'qq-agent-backup-drill.timer', 'process-guard.timer', 'qq-agent-health.timer', 'qq-agent-audit-prune.timer'];
  for (const name of timers) fs.writeFileSync(path.join(unitDir, name), '');
  const systemctl = (args) => {
    const unit = args[2];
    if (unit.endsWith('.timer')) {
      const disabled = unit === 'process-guard.timer';
      const inactive = unit === 'qq-agent-health.timer';
      const never = unit === 'qq-agent-audit-prune.timer';
      return {
        status: 0,
        stdout: [
          `UnitFileState=${disabled ? 'disabled' : 'enabled'}`,
          `ActiveState=${inactive ? 'inactive' : 'active'}`,
          `LastTriggerUSec=${never ? 'n/a' : 'Sun 2026-11-30 01:00:00 CST'}`
        ].join('\n')
      };
    }
    return {
      status: 0,
      stdout: [
        `Result=${unit === 'qq-agent-backup-drill.service' ? 'exit-code' : 'success'}`,
        `ExecMainStatus=${unit === 'qq-agent-backup-drill.service' ? '1' : '0'}`
      ].join('\n')
    };
  };
  const r = await runHealthCheck({
    dataDir, fetchImpl: okFetch, statfs: okStatfs, notify: null,
    systemdDir: unitDir, systemctl, containerRuntime: false, persist: false, integrityCheck: false
  });
  const item = r.checks.find((c) => c.name === 'systemd-timers');
  assert.equal(item.ok, false);
  assert.match(String(item.detail), /process-guard\.timer 未持久启用/);
  assert.match(String(item.detail), /qq-agent-health\.timer 未运行/);
  assert.match(String(item.detail), /qq-agent-backup-drill\.service 上次结果 exit-code/);
  assert.match(String(item.detail), /qq-agent-audit-prune\.timer 尚未首次触发/);
});

test('systemd 定时器：enabled-runtime、超期未触发、上次退出码非零都要报红', async (t) => {
  const dataDir = makeDataDir({});
  const unitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-health-units-runstate-'));
  t.after(() => {
    fs.rmSync(unitDir, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const timers = ['qq-agent-backup.timer', 'qq-agent-backup-drill.timer', 'process-guard.timer', 'qq-agent-health.timer', 'qq-agent-audit-prune.timer'];
  for (const name of timers) fs.writeFileSync(path.join(unitDir, name), '');
  const now = new Date(2026, 11, 1, 12, 0, 0).getTime();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = (agoMs) => {
    const d = new Date(now - agoMs);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  };
  const states = new Map();
  const reset = () => {
    for (const name of timers) {
      states.set(name, { UnitFileState: 'enabled', ActiveState: 'active', LastTriggerUSec: stamp(5 * 60 * 1000) });
    }
    states.set('qq-agent-backup.service', { Result: 'success', ExecMainStatus: '0' });
  };
  const systemctl = (args) => {
    const unit = args[2];
    const info = states.get(unit) || (unit.endsWith('.timer')
      ? { UnitFileState: 'enabled', ActiveState: 'active', LastTriggerUSec: stamp(5 * 60 * 1000) }
      : { Result: 'success', ExecMainStatus: '0' });
    return { status: 0, stdout: Object.entries(info).map(([key, value]) => `${key}=${value}`).join('\n') };
  };
  const run = () => runHealthCheck({
    dataDir, fetchImpl: okFetch, statfs: okStatfs, notify: null, now,
    systemdDir: unitDir, systemctl, containerRuntime: false, persist: false, integrityCheck: false
  });
  const item = async () => (await run()).checks.find((c) => c.name === 'systemd-timers');

  reset();
  assert.equal((await item()).ok, true, '5 个 timer 都持久启用、运行中、按期触发时应为绿');

  reset();
  states.set('process-guard.timer', { UnitFileState: 'enabled-runtime', ActiveState: 'active', LastTriggerUSec: stamp(5 * 60 * 1000) });
  const runtime = await item();
  assert.equal(runtime.ok, false);
  assert.match(String(runtime.detail), /process-guard\.timer 未持久启用（enabled-runtime）/);

  reset();
  states.set('qq-agent-health.timer', { UnitFileState: 'enabled', ActiveState: 'active', LastTriggerUSec: stamp(21 * 60 * 1000) });
  const stale = await item();
  assert.equal(stale.ok, false);
  assert.match(String(stale.detail), /qq-agent-health\.timer 上次触发距今 .*超过应有周期/);

  reset();
  states.set('qq-agent-backup.service', { Result: 'success', ExecMainStatus: '7' });
  const exitCode = await item();
  assert.equal(exitCode.ok, false);
  assert.match(String(exitCode.detail), /qq-agent-backup\.service 上次退出码 7/);
});

test('observe 模式跳过出站水位（不发消息不算故障）', async () => {
  const dir = makeDataDir();
  const r = await runHealthCheck({ dataDir: dir, mode: 'observe', fetchImpl: okFetch, statfs: okStatfs, notify: null });
  const item = r.checks.find((c) => c.name === 'outbound-freshness');
  assert.equal(item.ok, true);
  assert.match(item.detail, /observe/);
});

test('active 模式：入站到期未处理（管道停滞）→ 失败；已处理 → 通过', async () => {
  // 判据（2026-10-02 修订，宽限 60 分钟）：看的不是"出站多新"，而是"**到期的入站有没有被处理**"。
  // 入站 70 分钟前到达、仍停在 pending（到期超过 60 分钟宽限）＝ 管道停滞 → 失败。
  const stale = makeDataDir({ outboundAgoMs: 7 * 60 * 60 * 1000, inboundAgoMs: 70 * 60 * 1000 });
  const staleRun = await runHealthCheck({
    dataDir: stale, fetchImpl: okFetch, statfs: okStatfs, notify: null,
    outboundStaleMs: 6 * 60 * 60 * 1000,
  });
  const staleItem = staleRun.checks.find((c) => c.name === 'outbound-freshness');
  assert.equal(staleItem.ok, false);
  assert.match(staleItem.detail, /未被处理/);

  // 同样的出站水位，入站已经评估过（acked：回了，或按概率决定不回）→ 不是故障。
  // 这条就是 2026-10-02 08:15 那次误报的回归用例：旧判据（入站新 → 出站必须新）在这里必红。
  const handled = makeDataDir({ outboundAgoMs: 7 * 60 * 60 * 1000, inboundAgoMs: 70 * 60 * 1000, inboundState: 'acked' });
  const handledRun = await runHealthCheck({
    dataDir: handled, fetchImpl: okFetch, statfs: okStatfs, notify: null,
    outboundStaleMs: 6 * 60 * 60 * 1000,
  });
  const handledItem = handledRun.checks.find((c) => c.name === 'outbound-freshness');
  assert.equal(handledItem.ok, true);
  assert.match(handledItem.detail, /没有到期未处理的/);
});

test('active 模式：pacing 窗口内的 pending（55 分钟）→ 不算故障', async () => {
  // 自主节奏下消息按设计可等 maxSilence（默认上限 45 分钟）才统一处理 ——
  // 宽限必须大于它，否则 paced 消息会被误判成停滞（2026-10-02 复审）。
  const dir = makeDataDir({ outboundAgoMs: 7 * 60 * 60 * 1000, inboundAgoMs: 55 * 60 * 1000 });
  const r = await runHealthCheck({ dataDir: dir, fetchImpl: okFetch, statfs: okStatfs, notify: null });
  assert.equal(r.checks.find((c) => c.name === 'outbound-freshness').ok, true);
});

test('active 模式：重试耗尽的 failed 入站（末次成功出站之前）→ 失败（模型网关全挂的漏报回归）', async () => {
  // 2026-10-02 复审 P1：网关整体打挂时消息在十几秒内被三次重试耗尽 → state='failed'
  // （这类行只有控制台手动 retry-failed 才复活），出站随之中断；只数 pending 的判据会静默漏报。
  const dir = makeDataDir({ outboundAgoMs: 7 * 60 * 60 * 1000, inboundAgoMs: 70 * 60 * 1000, inboundState: 'failed' });
  const r = await runHealthCheck({
    dataDir: dir, fetchImpl: okFetch, statfs: okStatfs, notify: null,
    outboundStaleMs: 6 * 60 * 60 * 1000,
  });
  const item = r.checks.find((c) => c.name === 'outbound-freshness');
  assert.equal(item.ok, false, 'failed 的入站到期未处理必须判失败');
  assert.match(item.detail, /未被处理/);
  assert.match(item.detail, /重试已耗尽/);
});

test('active 模式：failed 之后仍有成功出站 → 不算故障（偶发单条失败不告警）', async () => {
  const dir = makeDataDir({ outboundAgoMs: 10 * 60 * 1000, inboundAgoMs: 70 * 60 * 1000, inboundState: 'failed' });
  const r = await runHealthCheck({ dataDir: dir, fetchImpl: okFetch, statfs: okStatfs, notify: null });
  assert.equal(r.checks.find((c) => c.name === 'outbound-freshness').ok, true);
});

test('active 模式：观察窗口外的旧 failed 不追打', async () => {
  // 生产库里真有 2026-09-17 的 failed 旧账（从未人工重试）—— 观察窗口 6 小时，旧账不参与判据
  const dir = makeDataDir({
    outboundAgoMs: 8 * 60 * 60 * 1000, inboundAgoMs: 10 * 60 * 1000, inboundState: 'acked',
    extraInbound: { agoMs: 7 * 60 * 60 * 1000, state: 'failed' },
  });
  const r = await runHealthCheck({ dataDir: dir, fetchImpl: okFetch, statfs: okStatfs, notify: null });
  assert.equal(r.checks.find((c) => c.name === 'outbound-freshness').ok, true);
});

test('active 模式：从未有出站记录 → 到期未处理照报、新鲜入站不误报、无入站仍是静默期', async () => {
  // 2026-10-02 复审 P2：原先 outAge===null 直接放行（"跳过（还没有出站消息记录）"），
  // 模型未配 / 从未成功发出的部署会永远绿。
  const stuck = makeDataDir({ outboundAgoMs: null, inboundAgoMs: 70 * 60 * 1000 });
  const stuckRun = await runHealthCheck({
    dataDir: stuck, fetchImpl: okFetch, statfs: okStatfs, notify: null,
    outboundStaleMs: 6 * 60 * 60 * 1000,
  });
  const stuckItem = stuckRun.checks.find((c) => c.name === 'outbound-freshness');
  assert.equal(stuckItem.ok, false);
  assert.match(stuckItem.detail, /未被处理/);

  const fresh = makeDataDir({ outboundAgoMs: null, inboundAgoMs: 10 * 60 * 1000 });
  const freshRun = await runHealthCheck({ dataDir: fresh, fetchImpl: okFetch, statfs: okStatfs, notify: null });
  const freshItem = freshRun.checks.find((c) => c.name === 'outbound-freshness');
  assert.equal(freshItem.ok, true);
  assert.match(freshItem.detail, /处理中/);
  assert.match(freshItem.detail, /还没有出站记录/);

  const empty = makeDataDir({ outboundAgoMs: null, inboundAgoMs: null });
  const emptyRun = await runHealthCheck({ dataDir: empty, fetchImpl: okFetch, statfs: okStatfs, notify: null });
  const emptyItem = emptyRun.checks.find((c) => c.name === 'outbound-freshness');
  assert.equal(emptyItem.ok, true);
  assert.match(emptyItem.detail, /静默期/);
});

test('active 模式：Agent 已暂停 → 跳过本项（消息按设计留在未读）', async () => {
  const dir = makeDataDir({
    outboundAgoMs: 7 * 60 * 60 * 1000, inboundAgoMs: 70 * 60 * 1000, runtimePaused: true,
  });
  const r = await runHealthCheck({ dataDir: dir, fetchImpl: okFetch, statfs: okStatfs, notify: null });
  const item = r.checks.find((c) => c.name === 'outbound-freshness');
  assert.equal(item.ok, true);
  assert.match(item.detail, /暂停/);
});

test('active 模式：当日预算用尽且 degrade → 跳过本项（保留未读是设计行为）', async () => {
  const dir = makeDataDir({
    outboundAgoMs: 7 * 60 * 60 * 1000, inboundAgoMs: 70 * 60 * 1000, budgetDegraded: true,
  });
  const r = await runHealthCheck({ dataDir: dir, fetchImpl: okFetch, statfs: okStatfs, notify: null });
  const item = r.checks.find((c) => c.name === 'outbound-freshness');
  assert.equal(item.ok, true);
  assert.match(item.detail, /预算/);
});

test('active 模式：入站刚到还在处理窗口内（pending 未满宽限）→ 不算故障', async () => {
  // 出站过旧 + 入站 10 分钟前（未超 30 分钟宽限）＝ 可能在处理中，不该告警
  const dir = makeDataDir({ outboundAgoMs: 7 * 60 * 60 * 1000, inboundAgoMs: 10 * 60 * 1000 });
  const r = await runHealthCheck({ dataDir: dir, fetchImpl: okFetch, statfs: okStatfs, notify: null });
  const item = r.checks.find((c) => c.name === 'outbound-freshness');
  assert.equal(item.ok, true);
  assert.match(item.detail, /处理中/);
});

test('active 模式：入站被显式排期到未来（available_at 未到）→ 不算故障', async () => {
  // 到达 40 分钟前但排期在 1 小时后（重试退避/延迟处理）：还没到期，不算卡住
  const dir = makeDataDir({
    outboundAgoMs: 7 * 60 * 60 * 1000, inboundAgoMs: 40 * 60 * 1000, inboundAvailableInMs: 60 * 60 * 1000,
  });
  const r = await runHealthCheck({ dataDir: dir, fetchImpl: okFetch, statfs: okStatfs, notify: null });
  assert.equal(r.checks.find((c) => c.name === 'outbound-freshness').ok, true);
});

test('active 模式：time-gate held 的入站 → 不算故障', async () => {
  // 静默时段收到的消息被故意持有到活跃时段：是延迟不是卡住
  const dir = makeDataDir({ outboundAgoMs: 7 * 60 * 60 * 1000, inboundAgoMs: 40 * 60 * 1000, inboundState: 'held' });
  const r = await runHealthCheck({ dataDir: dir, fetchImpl: okFetch, statfs: okStatfs, notify: null });
  assert.equal(r.checks.find((c) => c.name === 'outbound-freshness').ok, true);
});

test('active 模式：窗口内没人说话（最后一条入站也在窗口外）→ 静默期，不算故障', async () => {
  // 2026-10-01 实测误报：凌晨 00:13 部署后群里没人说话，出站水位 6 小时越线，
  // 连击 3 次就私聊 owner 报"收发停止" —— 判据要是"有人说话而 bot 没回"，不是"bot 没说话"
  const dir = makeDataDir({ outboundAgoMs: 7 * 60 * 60 * 1000, inboundAgoMs: 7 * 60 * 60 * 1000 });
  const r = await runHealthCheck({
    dataDir: dir, fetchImpl: okFetch, statfs: okStatfs, notify: null,
    outboundStaleMs: 6 * 60 * 60 * 1000,
  });
  const item = r.checks.find((c) => c.name === 'outbound-freshness');
  assert.equal(item.ok, true, '安静时段不该报"收发停止"');
  assert.match(item.detail, /静默期/);
});

test('active 模式：库里从来没有入站记录 → 静默期，不算故障', async () => {
  const dir = makeDataDir({ outboundAgoMs: 7 * 60 * 60 * 1000, inboundAgoMs: null });
  const r = await runHealthCheck({
    dataDir: dir, fetchImpl: okFetch, statfs: okStatfs, notify: null,
    outboundStaleMs: 6 * 60 * 60 * 1000,
  });
  const item = r.checks.find((c) => c.name === 'outbound-freshness');
  assert.equal(item.ok, true);
  assert.match(item.detail, /静默期/);
});

test('磁盘余量不足 → 失败', async () => {
  const dir = makeDataDir();
  const r = await runHealthCheck({ dataDir: dir, fetchImpl: okFetch, statfs: lowStatfs, notify: null });
  assert.equal(r.checks.find((c) => c.name === 'disk-space').ok, false);
});

test('磁盘余量还够但已用超过 85% → 也要失败（提前介入）', async () => {
  const dir = makeDataDir();
  const r = await runHealthCheck({ dataDir: dir, fetchImpl: okFetch, statfs: fullStatfs, notify: null });
  const item = r.checks.find((c) => c.name === 'disk-space');
  assert.equal(item.ok, false);
  assert.match(item.detail, /已用 95%/);
  assert.match(item.detail, /超过 85% 阈值/);
});

test('自动更新 failed 与部署中断标记 → 相应检查项失败', async () => {
  const dir = makeDataDir({ withUpdaterState: true, withMarker: true });
  const r = await runHealthCheck({ dataDir: dir, fetchImpl: okFetch, statfs: okStatfs, notify: null });
  assert.equal(r.checks.find((c) => c.name === 'auto-update').ok, false);
  assert.equal(r.checks.find((c) => c.name === 'deploy-interrupted').ok, false);
  assert.match(r.checks.find((c) => c.name === 'deploy-interrupted').detail, /LINUX\.md/);
});

test('连续 3 次失败才通知；恢复时补发一次"已恢复"', async () => {
  const dir = makeDataDir();
  const notes = [];
  const notify = async (text) => { notes.push(text); };
  // 三连失败：前两次静默，第三次告警
  for (let i = 1; i <= 3; i++) {
    const r = await runHealthCheck({ dataDir: dir, fetchImpl: badFetch, statfs: okStatfs, notify });
    assert.equal(r.healthy, false);
  }
  // 失败源有多个检查项（console-healthz / onebot-status 都失败）：各自在第 3 次触发
  const alerts = notes.filter((t) => t.includes('健康告警'));
  assert.ok(alerts.length >= 1, '第 3 次应发告警');
  assert.match(notes.at(-1), /healthz|状态|检查/);
  // 前两次巡检（共 2 轮 × 多项）不应有任何告警
  assert.equal(notes.filter((t) => t.includes('健康告警')).length, 2, '失败项就是 console-healthz 与 onebot-status 两项');
  // 恢复
  const ok = await runHealthCheck({ dataDir: dir, fetchImpl: okFetch, statfs: okStatfs, notify });
  assert.equal(ok.healthy, true);
  assert.match(notes.at(-1), /健康恢复/);
  // 恢复两次（两个失败类别各一条，与告警对称）
  assert.equal(notes.filter((t) => t.includes('健康恢复')).length, 2);
  // 恢复后再正常，不应重复发恢复通知
  const before = notes.length;
  const again = await runHealthCheck({ dataDir: dir, fetchImpl: okFetch, statfs: okStatfs, notify });
  assert.equal(again.healthy, true);
  assert.equal(notes.length, before, '状态没变化就不该再发任何通知');
});

// ── 2026-09-30 审查 P1：注入的通知器（生产是 notify-owner 的 sendOwnerText）**失败时返回
//    { ok:false } 而不抛**，原来只 try/catch，于是"没发出去"被记成"已送达"、且因为触发条件是
//    count===3 的硬相等，一次瞬时失败 = 整段故障期再也不告警。以下两条锁住修复。
test('通知失败（返回 ok:false）不得记成已送达，且下一轮要继续重试', async () => {
  const dir = makeDataDir();
  const attempts = [];
  // 前 2 次返回失败，第 3 次成功（模拟 OneBot 短暂不可用后恢复）
  const notify = async (text) => {
    attempts.push(text);
    const alertCount = attempts.filter((t) => t.includes('健康告警') && t.includes('onebot-status')).length;
    return alertCount >= 3 ? { ok: true, detail: '' } : { ok: false, detail: 'OneBot HTTP 500' };
  };
  for (let i = 1; i <= 5; i++) {
    await runHealthCheck({ dataDir: dir, fetchImpl: badFetch, statfs: okStatfs, notify });
  }
  const state = JSON.parse(fs.readFileSync(path.join(dir, 'health.json'), 'utf8'));
  const ob = state.streaks['onebot-status'];
  assert.ok(ob.lastNotifiedAt, '重试到成功那轮应记下送达时间');
  assert.ok(!ob.notifyError, '送达成功后应清掉错误痕迹');
  // 第 1、2 次尝试都失败（每轮 1 次 onebot-status 告警），第 3 次成功 → 共 3 次
  const onebotAlerts = attempts.filter((t) => t.includes('健康告警') && t.includes('onebot-status'));
  assert.equal(onebotAlerts.length, 3, '失败后每轮都要重试，直到送达');
});

test('通知一直失败：记下 notifyError，且不谎报在 notified 里', async () => {
  const dir = makeDataDir();
  const notify = async () => ({ ok: false, detail: 'OneBot HTTP 500' });
  let last = null;
  for (let i = 1; i <= 4; i++) {
    last = await runHealthCheck({ dataDir: dir, fetchImpl: badFetch, statfs: okStatfs, notify });
  }
  assert.ok(!last.notified.some((n) => n.startsWith('告警:onebot-status')), '没送达就不该出现在 notified');
  const state = JSON.parse(fs.readFileSync(path.join(dir, 'health.json'), 'utf8'));
  assert.match(state.streaks['onebot-status'].notifyError, /500/);
  assert.ok(!state.streaks['onebot-status'].lastNotifiedAt, '失败不得留下送达时间');
});

test('health.json 落盘含 streaks 与最后结果，权限 0600', async () => {
  const dir = makeDataDir();
  await runHealthCheck({ dataDir: dir, fetchImpl: okFetch, statfs: okStatfs, notify: null });
  // 标题里的 0600 得真判一次：这是"部署机上别人读不到巡检状态"的那条属性。
  // Windows 的 statSync().mode 没有 POSIX 权限语义，所以只在类 Unix 上断言（CI 是 Linux）。
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(path.join(dir, 'health.json')).mode & 0o777, 0o600, 'health.json 应当是 0600');
  }
  const state = JSON.parse(fs.readFileSync(path.join(dir, 'health.json'), 'utf8'));
  assert.equal(typeof state.lastRunAt, 'number');
  assert.ok(Array.isArray(state.lastResults));
  assert.equal(state.healthy, true);
  assert.ok((state.streaks['console-healthz']?.count ?? 0) === 0, '全绿时该类别无连击');
});

test('readOwnerUin：admin 一节存在时是唯一真相，老字段只在无 admin 时回退', () => {
  assert.equal(readOwnerUin({ admin: { ownerUin: '10001' }, autoUpdate: { ownerUin: '99999' } }), '10001');
  assert.equal(readOwnerUin({ admin: { ownerUin: '' }, autoUpdate: { ownerUin: '99999' } }), '');
  assert.equal(readOwnerUin({ autoUpdate: { ownerUin: '99999' } }), '99999');
});

// 2026-10-01 审查：两个本机探测必须带超时。原来交给 undici 的默认上限（约 300 秒），
// 控制台"接受连接但不响应"时一轮巡检就被拖住整个窗口 —— 而健康定时器就是 5 分钟一次，
// 巡检会自己叠在一起排不上。变异对照：把 signal 去掉 → 桩走"没传超时信号"分支，断言全红。
test('巡检：探测带超时，挂死的服务拖不住整轮', async () => {
  const dir = makeDataDir();
  // 桩：像真实 fetch 一样尊重 signal；没有 signal 就当"永远不响应"（1.2 秒后报错收场）
  // 兜底计时器必须是 **ref 的**：AbortSignal.timeout 自带的定时器是 unref 的，
  // 若桩里只有它，事件循环会被抽空、node:test 判 cancelledByParent（Linux 实测踩到）。
  const hangingFetch = (_url, init = {}) => new Promise((_resolve, reject) => {
    const signal = init?.signal;
    if (!signal) {
      setTimeout(() => reject(new Error('没有拿到 AbortSignal')), 1200);
      return;
    }
    const guard = setTimeout(() => reject(new Error('既没中止也没超时')), 5000);
    const onAbort = () => { clearTimeout(guard); reject(signal.reason ?? new Error('aborted')); };
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
  const started = Date.now();
  const r = await runHealthCheck({
    dataDir: dir, mode: 'observe', fetchImpl: hangingFetch, fetchTimeoutMs: 60, statfs: okStatfs, notify: null
  });
  const elapsed = Date.now() - started;

  for (const name of ['console-healthz', 'onebot-status']) {
    const check = r.checks.find((c) => c.name === name);
    assert.equal(check.ok, false, `${name} 挂死时必须判失败`);
    assert.ok(
      !/没有拿到 AbortSignal|既没中止也没超时/.test(check.detail),
      `${name} 的探测必须带 AbortSignal：${check.detail}`
    );
    assert.match(check.detail, /abort/i, `${name} 的失败原因应是被中止：${check.detail}`);
  }
  // 两个探测各 60ms 上限；上限放到 5 秒只为避开部署机/满载 CI 的调度抖动，
  // 仍然远小于 undici 的默认上限，也足以抓住"被挂死服务拖住"的回归。
  assert.ok(elapsed < 5000, `整轮巡检不该被挂死服务拖住，实测 ${elapsed}ms`);
  assert.equal(r.healthy, false);
  assert.equal(r.code, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('预算策略 block 时同样豁免"到期未处理"（保留未读是设计使然，不该误报停滞）', async () => {
  // 2026-10-08 二轮审查：只豁免 degrade 时，把超限策略设成 block 的用户每天都会收到一条
  // "收发链路可能停滞"的误报 —— block 的语义就是"今天不处理、消息留到明天"。
  const blocked = makeDataDir({
    outboundAgoMs: 7 * 60 * 60 * 1000, inboundAgoMs: 70 * 60 * 1000, budgetDegraded: true, budgetPolicy: 'block'
  });
  const blockedRun = await runHealthCheck({
    dataDir: blocked, fetchImpl: okFetch, statfs: okStatfs, notify: null,
    outboundStaleMs: 6 * 60 * 60 * 1000
  });
  const blockedItem = blockedRun.checks.find((c) => c.name === 'outbound-freshness');
  assert.equal(blockedItem.ok, true, `block 策略下不该报停滞：${blockedItem.detail}`);
  assert.match(blockedItem.detail, /预算/);

  // 反向：没有超预算时，同样的"到期未处理"必须照报（豁免不能变成"一律放行"）
  const normal = makeDataDir({ outboundAgoMs: 7 * 60 * 60 * 1000, inboundAgoMs: 70 * 60 * 1000 });
  const normalRun = await runHealthCheck({
    dataDir: normal, fetchImpl: okFetch, statfs: okStatfs, notify: null,
    outboundStaleMs: 6 * 60 * 60 * 1000
  });
  assert.equal(normalRun.checks.find((c) => c.name === 'outbound-freshness').ok, false);
});

test('预算豁免只认"今天"的用量文件：昨天的超限不豁免今天的停滞告警（2026-10-13 审查）', async () => {
  // 昨天超限（degrade）后、今天第一笔会话还没把 usage-today.json 重写之前，旧实现会拿昨天
  // 那份继续豁免 —— 真正的管道停滞被静默一整天（文件不重写 ⇒ 豁免自我延续）。
  const dir = makeDataDir({ outboundAgoMs: 7 * 60 * 60 * 1000, inboundAgoMs: 70 * 60 * 1000 });
  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  const yKey = `${yesterday.getFullYear()}-${pad(yesterday.getMonth() + 1)}-${pad(yesterday.getDate())}`;
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
    runtime: { mode: 'active', paused: false },
    api: { budget: { enabled: true, dailyYuan: 1, onExceed: 'degrade' } }
  }));
  fs.writeFileSync(path.join(dir, 'usage-today.json'), JSON.stringify({ dayKey: yKey, estimatedYuan: 2, unpricedRuns: 0 }));
  const r = await runHealthCheck({ dataDir: dir, fetchImpl: okFetch, statfs: okStatfs, notify: null, outboundStaleMs: 6 * 60 * 60 * 1000 });
  const item = r.checks.find((c) => c.name === 'outbound-freshness');
  assert.equal(item.ok, false, `昨天的用量文件不该豁免今天的停滞告警：${item.detail}`);
  assert.doesNotMatch(item.detail, /预算/, '这条不是"预算豁免"分支');
});

// 插件（v1）：巡检是**独立进程**，拿不到运行中注册表的状态 —— 它只查磁盘与配置：
// 装了几个、授权几个、manifest 是否合法、这台机器能不能隔离。这条用例钉住其中三态。
test('插件：总开关关着跳过；开着且 manifest 合法为绿；manifest 坏掉要报红并点名', async () => {
  const dir = makeDataDir({});
  const writeCfg = (plugins) => fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ plugins }));
  const writeManifest = (body) => {
    fs.mkdirSync(path.join(dir, 'plugins', 'demo'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'plugins', 'demo', 'plugin.json'), JSON.stringify(body));
  };
  const run = () => runHealthCheck({
    dataDir: dir, fetchImpl: okFetch, statfs: okStatfs, notify: null, consoleToken: 'test-token'
  });
  const itemOf = (result) => result.checks.find((c) => c.name === 'plugins');

  writeCfg({ enabled: false });
  writeManifest({ id: 'demo', apiVersion: 1, name: '演示', version: '1.0.0', capabilities: ['tools'] });
  const off = itemOf(await run());
  assert.equal(off.ok, true, off.detail);
  assert.match(off.detail, /总开关关着/);

  writeCfg({ enabled: true, enabledIds: ['demo'], settings: {} });
  const good = itemOf(await run());
  assert.equal(good.ok, true, good.detail);
  assert.match(good.detail, /已装 1 个，授权 1 个/);

  // 升级留下的 .backup-* 里有 plugin.json 且目录名与 id 不符 —— 它不该让巡检报红
  fs.mkdirSync(path.join(dir, 'plugins', '.backup-demo-123'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'plugins', '.backup-demo-123', 'plugin.json'), JSON.stringify({
    id: 'demo', apiVersion: 1, name: '旧版', version: '0.9.0', capabilities: ['tools']
  }));
  const withBackup = itemOf(await run());
  assert.equal(withBackup.ok, true, withBackup.detail);
  assert.match(withBackup.detail, /已装 1 个/, '内部目录不该被算成一个插件');

  writeManifest({ id: 'demo', apiVersion: 99, name: '演示', version: '1.0.0', capabilities: ['tools'] });
  const bad = itemOf(await run());
  assert.equal(bad.ok, false, 'manifest 不合法必须报出来（宿主会拒载，巡检不能装作没事）');
  assert.match(bad.detail, /apiVersion 不匹配/);
  assert.match(bad.detail, /demo/);
});

test('巡检：requireNetworkIsolation 在本机做不到时报红（即使 networkIsolation=false）', async () => {
  const dir = makeDataDir({ withDb: false });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
    plugins: {
      enabled: true,
      enabledIds: [],
      requireIsolation: false,
      networkIsolation: false,
      requireNetworkIsolation: true
    }
  }));
  const r = await runHealthCheck({
    dataDir: dir,
    fetchImpl: okFetch,
    statfs: okStatfs,
    notify: null,
    isolationProbe: () => ({ net: false })
  });
  const item = r.checks.find((c) => c.name === 'plugins');
  assert.ok(item, '巡检必须包含 plugins 项');
  assert.equal(item.ok, false, '要求网络隔离但做不到 = 插件不会加载，巡检不能报绿');
  assert.match(String(item.detail), /要求网络隔离/);
});

test('巡检：明确移出 allow 清单的会话，pending 堆积不算收发停滞', async () => {
  const dir = makeDataDir({ withDb: true });
  const old = Date.now() - 2 * 60 * 60 * 1000;
  const db = openDatabase(path.join(dir, 'messages.sqlite'));
  db.prepare("UPDATE messages SET ts=?, available_at=0 WHERE self=0").run(old);
  db.close();
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
    allow: { groups: ['999'], private: [] }
  }));
  const r = await runHealthCheck({ dataDir: dir, fetchImpl: okFetch, statfs: okStatfs, notify: null });
  const item = r.checks.find((c) => c.name === 'outbound-freshness');
  assert.ok(item, '巡检必须包含 outbound-freshness 项');
  assert.equal(item.ok, true, `被移出 allow 的会话不应触发停滞告警：${item.detail}`);
});

test('控制台交互体检：persist=false 不写 health.json，integrityCheck=false 跳过全库扫描', async () => {
  const dir = makeDataDir({ withDb: true });
  const healthFile = path.join(dir, 'health.json');
  assert.equal(fs.existsSync(healthFile), false, '前置条件：临时目录里没有 health.json');
  const r = await runHealthCheck({
    dataDir: dir,
    fetchImpl: okFetch,
    statfs: okStatfs,
    notify: null,
    persist: false,
    integrityCheck: false,
    sudoDockerProbe: () => false
  });
  assert.equal(fs.existsSync(healthFile), false, '交互体检不能覆盖定时巡检的连击状态');
  assert.equal(r.checks.some((c) => c.name === 'sqlite-integrity'), false,
    '跳过全库 integrity_check，避免同步 DatabaseSync 卡住控制台事件循环');
});

test('systemd 定时器漂移：缺 backup-drill 时报红，补齐后转绿（不误伤 Docker/手动部署）', async (t) => {
  const dataDir = makeDataDir({});
  const unitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-health-units-'));
  t.after(() => {
    fs.rmSync(unitDir, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  for (const name of ['qq-agent-backup.timer', 'process-guard.timer', 'qq-agent-health.timer', 'qq-agent-audit-prune.timer']) {
    fs.writeFileSync(path.join(unitDir, name), '');
  }
  const run = () => runHealthCheck({
    dataDir, fetchImpl: okFetch, statfs: okStatfs, notify: null,
    systemdDir: unitDir, containerRuntime: false, persist: false, integrityCheck: false
  });
  const before = (await run()).checks.find((c) => c.name === 'systemd-timers');
  assert.ok(before, '用了 systemd 定时器就必须检查这一项');
  assert.equal(before.ok, false, '缺 backup-drill 不能报绿（升级不会重跑 install-timers）');
  assert.match(String(before.detail), /backup-drill/);

  fs.writeFileSync(path.join(unitDir, 'qq-agent-backup-drill.timer'), '');
  const afterFix = (await run()).checks.find((c) => c.name === 'systemd-timers');
  assert.equal(afterFix.ok, true, afterFix.detail);

  // 没有 backup.timer 的部署（Docker/手动）跳过，不制造永久告警
  fs.rmSync(path.join(unitDir, 'qq-agent-backup.timer'));
  const skipped = (await run()).checks.find((c) => c.name === 'systemd-timers');
  assert.equal(skipped.ok, true);
  assert.match(String(skipped.detail), /未使用 systemd/);
});

test('systemd 安装整套定时器缺失：主服务 unit 或部署记录仍能识别出来', async (t) => {
  const dataDir = makeDataDir({});
  const unitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-health-units-missing-'));
  const installDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-health-install-'));
  t.after(() => {
    for (const dir of [unitDir, installDir, dataDir]) fs.rmSync(dir, { recursive: true, force: true });
  });
  const run = (extra) => runHealthCheck({
    dataDir, fetchImpl: okFetch, statfs: okStatfs, notify: null,
    systemdDir: unitDir, containerRuntime: false, persist: false, integrityCheck: false,
    ...extra
  });
  // 备份 timer 也缺，但主服务 unit 在：这是 systemd 安装，不能判成手动部署。
  fs.writeFileSync(path.join(unitDir, 'qq-agent-linux.service'), '');
  const byUnit = (await run({ service: 'qq-agent-linux.service' })).checks.find((c) => c.name === 'systemd-timers');
  assert.equal(byUnit.ok, false, '整套定时器缺失必须报红');
  assert.match(String(byUnit.detail), /qq-agent-backup\.timer/);

  // 没有 unit 文件时，部署记录也能识别。
  fs.rmSync(path.join(unitDir, 'qq-agent-linux.service'));
  fs.writeFileSync(path.join(installDir, '.deployment.json'), '{}');
  const byDeploy = (await run({ installDir })).checks.find((c) => c.name === 'systemd-timers');
  assert.equal(byDeploy.ok, false, '.deployment.json 存在说明是 systemd 部署');
  assert.match(String(byDeploy.detail), /缺少/);
});

test('mcp-isolation：要求隔离却没隔离 → 报红；显式信任的未沙箱只做说明', async () => {
  const dir = makeDataDir({});
  const run = (mcpStatus) => runHealthCheck({
    dataDir: dir, fetchImpl: okFetch, statfs: okStatfs, notify: null,
    containerRuntime: false, persist: false, integrityCheck: false, mcpStatus
  });

  const bad = (await run([
    { id: 'ok', enabled: true, ready: true, sandboxKind: 'bwrap', unsandboxed: false },
    { id: 'bad', enabled: true, ready: true, sandboxError: 'E_MCP_ISOLATION：没有 bwrap', unsandboxed: false },
    { id: 'legacy-off', enabled: true, ready: true, sandboxMode: 'off', networkIsolation: true, unsandboxed: true },
    { id: 'trusted', enabled: true, ready: true, unsandboxed: true, allowUnsandboxed: true }
  ])).checks.find((c) => c.name === 'mcp-isolation');
  assert.ok(bad, '巡检必须包含 mcp-isolation 一项');
  assert.equal(bad.ok, false, '配置要求隔离却没隔离必须报红');
  assert.match(String(bad.detail), /bad/);
  assert.match(String(bad.detail), /legacy-off/, 'mode=off 不能豁免 networkIsolation');

  const down = (await run([
    { id: 'down', enabled: true, ready: false, error: 'spawn ENOENT', unsandboxed: false },
    { id: 'silent-down', enabled: true, ready: false, error: '', stderr: '', unsandboxed: false }
  ])).checks.find((c) => c.name === 'mcp-isolation');
  assert.equal(down.ok, false, 'MCP 根本没起来也必须报红，不能只看隔离错误');
  assert.match(String(down.detail), /down/);
  assert.match(String(down.detail), /silent-down/, '没有 error 的未启动行也要报出来');

  const good = (await run([
    { id: 'ok', enabled: true, ready: true, sandboxKind: 'bwrap', unsandboxed: false },
    { id: 'trusted', enabled: true, ready: true, unsandboxed: true, allowUnsandboxed: true },
    { id: 'off', enabled: true, ready: true, sandboxMode: 'off', unsandboxed: true }
  ])).checks.find((c) => c.name === 'mcp-isolation');
  assert.equal(good.ok, true, good.detail);
  assert.match(String(good.detail), /显式未沙箱/);
});

test('巡检：插件因空控制台令牌且无网络隔离被拒载时要报红', async () => {
  const dir = makeDataDir({ withDb: false });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
    plugins: {
      enabled: true,
      enabledIds: [],
      requireIsolation: false,
      networkIsolation: true,
      requireNetworkIsolation: false
    }
  }));
  const run = (extra) => runHealthCheck({
    dataDir: dir, fetchImpl: okFetch, statfs: okStatfs, notify: null,
    isolationProbe: () => ({ net: false }), ...extra
  });
  const itemOf = async (extra) => (await run(extra)).checks.find((c) => c.name === 'plugins');
  const blocked = await itemOf();
  assert.equal(blocked.ok, false, blocked.detail);
  assert.match(String(blocked.detail), /server\.token/);
  const allowed = await itemOf({ consoleToken: 'secret-token' });
  assert.equal(allowed.ok, true, allowed.detail);
});
