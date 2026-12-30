// owner 私聊通知通道（改进方案 C8/#7）。
// 供 **独立进程**（ops.js health-check 定时器）使用：它没有主进程的 OneBot WS 连接，
// 只能走 OneBot HTTP API（127.0.0.1:3390）直发。主进程内的通知（auto-update / 异常告警）
// 仍走各自的 WS 通道，不经这里。
// ownerUin 的读取口径与 src/auto-update.js 的 autoUpdateOwner 保持一致（admin 一节存在时
// 是唯一真相，老字段仅做无 admin 一节时的回退）。这里有意不 import auto-update.js：
// 本模块会被 ops 定时器在任意环境加载，不背它的部署依赖。
// http-body.js 是零依赖实现（只有 node 内建），带它不违背上面的约束。
import { readJsonBounded } from './http-body.js';

/**
 * OneBot HTTP 端点：优先用 config.json 里的固定 URL，其次端口，最后才是 ops 的环境默认。
 * 老部署常把协议端映射在 3390（容器内 3000）；只看 ops 默认端口会探到别的服务。
 */
export function onebotHttpEndpoint(cfg = {}, cfgJson = {}) {
  const url = String(cfgJson?.onebot?.httpUrl || '').trim().replace(/\/+$/, '');
  let port = Number(cfgJson?.onebot?.httpPort) || 0;
  if (!port && url) {
    try { port = Number(new URL(url).port) || (/^https:/i.test(url) ? 443 : 80); } catch { /* 非法 URL 交给默认 */ }
  }
  return {
    url: url || `http://127.0.0.1:${port || cfg.onebotPort}`,
    port: port || cfg.onebotPort
  };
}

export function readOwnerUin(config = {}) {
  const hasAdmin = Boolean(
    config.admin
    && typeof config.admin === 'object'
    && !Array.isArray(config.admin)
  );
  if (hasAdmin) return String(config.admin.ownerUin || '').trim();
  return String(
    config.autoUpdate?.ownerUin
    || config.incidentPilot?.ownerUin
    || config.identityPilot?.friendProposal?.ownerUin
    || ''
  ).trim();
}

/**
 * 给 owner 发一条 QQ 私聊。
 * @returns {{ ok: boolean, detail: string }} 失败时 detail 带原因（供 health-check 记录）。
 */
export async function sendOwnerText({ httpPort = 3390, httpUrl = '', token = '', ownerUin, text, fetchImpl = globalThis.fetch } = {}) {
  const owner = String(ownerUin || '').trim();
  if (!/^\d{5,15}$/.test(owner)) return { ok: false, detail: '未配置有效的全局管理员 QQ（admin.ownerUin）' };
  if (typeof fetchImpl !== 'function') return { ok: false, detail: '运行环境没有 fetch' };
  // 容器里协议端是 compose 网络里的 snowluma:3000，不能拼 127.0.0.1；有完整 URL 就用它。
  const base = String(httpUrl || '').trim().replace(/\/+$/, '') || `http://127.0.0.1:${httpPort}`;
  try {
    const headers = { 'content-type': 'application/json' };
    if (token) headers.authorization = `Bearer ${token}`;
    const res = await fetchImpl(`${base}/send_private_msg`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ user_id: Number(owner), message: text }),
      // 巡检是 oneshot：OneBot 半开连接不能把整个健康检查进程无限挂住。
      signal: AbortSignal.timeout(8000)
    });
    if (!res.ok) return { ok: false, detail: `OneBot HTTP ${res.status}` };
    let data;
    try {
      data = await readJsonBounded(res, 256 * 1024);
    } catch {
      // 空响应/HTML/截断 JSON 都可能是网关或代理的错误页，绝不能当成"已送达"。
      return { ok: false, detail: 'OneBot 响应不是有效 JSON（空响应或非 JSON 内容）' };
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return { ok: false, detail: 'OneBot 响应格式不正确' };
    }
    // 与主 OneBot 客户端同一口径（onebot.js:430-431）：有 status 就按 status 判，
    // 只有没有 status 时才看 retcode。status='async' 是协议端已受理（不能判失败，
    // 否则健康告警每 5 分钟重发一次）。status 和 retcode 都没有 = 无法确认送达。
    const hasStatus = data.status != null;
    const hasRetcode = data.retcode != null;
    const retcodeFailed = hasRetcode && Number(data.retcode) !== 0;
    const statusFailed = hasStatus && data.status !== 'ok' && data.status !== 'async';
    if (retcodeFailed || statusFailed) {
      return { ok: false, detail: `OneBot retcode ${data.retcode ?? data.status}` };
    }
    if (!hasStatus && !hasRetcode) {
      return { ok: false, detail: 'OneBot 响应缺少 status/retcode，无法确认已送达' };
    }
    return { ok: true, detail: '' };
  } catch (error) {
    return { ok: false, detail: error?.message ?? String(error) };
  }
}
