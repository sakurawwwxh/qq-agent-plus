// 会话 unknown 外发的查看 / 单条核对 / 批量核对路由（从 console/app.js 拆出）。
// 批量核对按行写审计：管理员一次操作可以清很多条，但每条都要能追溯到操作者与结果。
import { getAdminServices } from '../../admin/index.js';
export function registerOutboxRoutes(router, deps = {}) {
  const json = deps.json;
  const readBody = deps.readBody;
  const store = deps.store;
  const effects = deps.effects;
  const auditWrite = deps.auditWrite;
  const emit = deps.emit;
  if (!router || !json || !readBody || !store || !effects || !auditWrite || !emit) {
    throw new Error('registerOutboxRoutes 需要 router/json/readBody/store/effects/auditWrite/emit');
  }

  const keyOf = (params) => `${params[1]}:${params[2]}`;
  const segmentMetaFromKey = (key) => {
    const raw = String(key || '');
    if (!raw.startsWith('segment:')) return { id: '', part: 0 };
    const rest = raw.slice('segment:'.length);
    const split = rest.lastIndexOf('|');
    if (split < 0) return { id: rest, part: 0 };
    return { id: rest.slice(0, split), part: Number(rest.slice(split + 1)) || 0 };
  };
  const olderThanMs = (days) => {
    const n = Number(days);
    return Number.isFinite(n) && n > 0 ? Math.min(3650, n) * 86_400_000 : 0;
  };
  const validDays = (days) => {
    const n = Number(days);
    return Number.isFinite(n) && n >= 0 && n <= 3650;
  };

  // run_id 可能就是副作用账本的 effect id（日报/提醒等）：admin 核对完 outbox 后
  // 账本同步改判，否则「未知写入」标了已发送、日报仍显示 unknown 甚至会被强制重发。
  // 只在该 run 的所有未知行都核对完、且确认"已发送"时同步账本：
  // 标 sent 是保守方向（宁可不去重发，也不重复发）；标 failed 交给日报的显式重试路径。
  const settleEffect = (operation, result) => {
    if (!operation.runId) return;
    // 每个分段的结果持久化到账本：outbox 行可能被清理/轮转，但不能因此丢失
    // “哪一段已确认、哪一段还没发”的依据。key 优先用业务分段 ID + part；
    // 没有 ID 的普通发送用行 id，至少不会把两条相同正文合并。
    let segmentResults = {};
    let legacyFailed = [];
    let legacyMeta = [];
    try {
      const current = effects.getById?.(String(operation.runId));
      if (current?.detail?.segmentResults && typeof current.detail.segmentResults === 'object') {
        segmentResults = { ...current.detail.segmentResults };
      }
      if (Array.isArray(current?.detail?.failedSegments)) legacyFailed = current.detail.failedSegments.slice();
      if (Array.isArray(current?.detail?.failedSegmentMeta)) legacyMeta = current.detail.failedSegmentMeta.slice();
    } catch { /* 账本读取失败按本次结果处理 */ }
    for (const segment of (Array.isArray(operation.segments) ? operation.segments : [])) {
      if (!segment?.key) continue;
      segmentResults[segment.key] = { state: segment.state, text: String(segment.text || '') };
    }
    if (operation.segmentKey) {
      segmentResults[operation.segmentKey] = { state: result, text: String(operation.payloadText || '') };
    }
    // 旧账本没有 ID，只能按正文匹配；但一条凭据最多抵消一条同文旧记录。
    // 用计数而不是 Set：两条 SAME 只有一条发件箱确认时，另一条必须继续待核对。
    const knownCredits = new Map();
    for (const item of Object.values(segmentResults)) {
      const text = String(item?.text || '');
      if (text) knownCredits.set(text, (knownCredits.get(text) || 0) + 1);
    }
    // 旧账本里只有文本；新账本带 ID/part。有 ID 的失败段必须按同一分段判断
    // 是否已被本次核对覆盖，不能因为正文相同就把另一段（例如入队前失败的 B）删掉。
    // 无 ID 的剩余失败只写进 failedSegments，不塞合成键到 segmentResults：合成键
    // 一旦落盘，下次核对会被当成另一条永久失败，用户确认完也结不清。
    const extraFailed = [];
    legacyFailed.forEach((rawText, index) => {
      const text = String(rawText || '');
      if (!text) return;
      const meta = legacyMeta[index] || {};
      const id = String(meta.id || '').trim();
      const part = Number.isInteger(meta.part) ? meta.part : 0;
      if (id) {
        const key = `segment:${id}|${part}`;
        // 已确认发送的同一段保持 sent；其余残留的 pending/failed 都以这份失败清单为准。
        if (segmentResults[key]?.state !== 'sent') segmentResults[key] = { state: 'failed', text };
        return;
      }
      const credits = knownCredits.get(text) || 0;
      if (credits > 0) {
        knownCredits.set(text, credits - 1);
        return;
      }
      extraFailed.push({ text, id: '', part: 0 });
    });
    const segmentStates = Object.entries(segmentResults);
    const failedEntries = [
      ...segmentStates
        .filter(([, item]) => item?.state === 'failed')
        .map(([key, item]) => ({
          text: String(item?.text || ''),
          ...segmentMetaFromKey(key)
        }))
        .filter((item) => item.text),
      ...extraFailed
    ];
    const outstanding = failedEntries.map((item) => item.text);
    const failedSegmentMeta = failedEntries.map(({ id, part }) => ({ id, part }));
    const allSent = segmentStates.length > 0 && extraFailed.length === 0
      && segmentStates.every(([, item]) => item?.state === 'sent');
    const runResult = allSent
      ? 'sent'
      : (outstanding.length > 0 ? 'failed' : (operation.allSent === false ? 'failed' : result));
    const patch = { segmentResults, failedSegments: outstanding, failedSegmentMeta };
    try { effects.patchDetail?.(String(operation.runId), patch); } catch { /* 忽略 */ }
    if (operation.remaining !== 0) return;
    // 管理员跨群发送的动作状态也要跟着核对结果走，否则动作永远停在 unknown，
    // 撤回会跳过已经人工确认发送的目标。
    try {
      getAdminServices()?.reconcileEffect?.({
        runId: String(operation.runId),
        result,
        messageId: operation.messageId,
        chatKey: operation.chatKey
      });
    } catch { /* 联动失败不影响 outbox 核对 */ }
    try {
      if (runResult === 'sent') {
        // 账本可能停在 planned（发送后、结算前崩溃且 15 分钟内重启）、unknown 或
        // 人工纠正前的 failed；settle 处理 planned，resolve 处理后两者。
        const settled = effects.settle(String(operation.runId), 'sent', {
          reason: 'outbox-reconcile', operationId: operation.operationId, resolvedBy: 'manual'
        });
        if (!settled) {
          effects.resolve(String(operation.runId), 'sent', {
            reason: 'outbox-reconcile', operationId: operation.operationId
          });
        }
      } else {
        const detail = {
          reason: 'outbox-reconcile',
          operationId: operation.operationId,
          failedSegments: outstanding,
          failedSegmentMeta,
          resolvedBy: 'manual'
        };
        const settled = effects.settle(String(operation.runId), 'failed', detail);
        if (!settled) effects.resolve(String(operation.runId), 'failed', detail);
      }
    } catch { /* 账本改判失败不影响 outbox 核对结果 */ }
  };

  router.add('GET', /^\/api\/chats\/(group|private)_(\d+)\/unknown-operations$/, async (req, res, params, url) => {
    const key = keyOf(params);
    const limit = Number(url?.searchParams?.get('limit')) || 100;
    const rawDays = url?.searchParams?.get('olderThanDays');
    const days = rawDays == null ? 0 : Number(rawDays);
    if (!validDays(days)) return json(res, 400, { error: 'olderThanDays 必须是 0–3650 的有限数字' });
    return json(res, 200, {
      operations: store.listUnknownOperations(key, limit, {
        olderThanMs: olderThanMs(days)
      }),
      summary: store.unknownSummary(key)
    });
  });

  router.add('POST', /^\/api\/chats\/(group|private)_(\d+)\/unknown-operations\/([\w-]+)\/reconcile$/, async (req, res, params) => {
    const body = await readBody(req);
    if (body.confirm !== true || !['sent', 'failed'].includes(body.result)) {
      return json(res, 409, { error: '核对未知写入需要明确结果和确认' });
    }
    const key = keyOf(params);
    try {
      const result = store.reconcileUnknownOperation(params[3], body.result, key);
      if (!result || result.chatKey !== key) {
        return json(res, 404, { error: '未知写入不存在或已核对' });
      }
      settleEffect(result, body.result);
      auditWrite('outbox.reconcile', key, {
        req,
        after: { operationId: result.operationId, runId: result.runId || '', result: body.result, remaining: result.remaining }
      });
      emit('chat-update', key);
      return json(res, 200, { ok: true, result });
    } catch (error) {
      return json(res, 409, { error: String(error?.message ?? error) });
    }
  });

  router.add('POST', /^\/api\/chats\/(group|private)_(\d+)\/unknown-operations\/reconcile$/, async (req, res, params) => {
    const body = await readBody(req);
    if (body.confirm !== true || !['sent', 'failed'].includes(body.result)) {
      return json(res, 409, { error: '批量核对需要明确结果和确认' });
    }
    const ids = Array.isArray(body.ids) ? body.ids.map(String).filter(Boolean) : [];
    const rawDays = body.olderThanDays;
    const days = rawDays == null ? 0 : Number(rawDays);
    if (!validDays(days)) {
      return json(res, 400, { error: 'olderThanDays 必须是 0–3650 的有限数字' });
    }
    // 没有明确范围就拒绝：避免一个字段缺失的请求把整个会话的 unknown 全标成同一结果。
    if (ids.length === 0 && !(days > 0) && body.all !== true) {
      return json(res, 409, { error: '批量核对需要 ids、olderThanDays 或 all=true 之一' });
    }
    const key = keyOf(params);
    try {
      const out = store.reconcileUnknownRows({
        chatKey: key,
        ids,
        result: body.result,
        before: days > 0 ? Date.now() - olderThanMs(days) : 0,
        limit: 500
      });
      for (const operation of out.operations) {
        settleEffect(operation, body.result);
        auditWrite('outbox.reconcile', key, {
          req,
          after: {
            operationId: operation.operationId,
            runId: operation.runId || '',
            result: body.result,
            remaining: operation.remaining,
            batch: true
          }
        });
      }
      emit('chat-update', key);
      return json(res, 200, {
        ok: true,
        reconciled: out.reconciled,
        remaining: out.remaining,
        operations: out.operations
      });
    } catch (error) {
      return json(res, 409, { error: String(error?.message ?? error) });
    }
  });
}
