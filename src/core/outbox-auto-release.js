// 恢复循环里的 unknown 超期释放（策略默认关闭）。
//
// 单独成文件有两个原因：orchestrator.js 正卡在行数闸门上；这个策略也需要在日志里
// 说清楚“为什么自动放行”，否则运维只看到 held 消失却找不到操作者。
import { getConfig } from './config.js';
import { appendAudit } from './audit-log.js';
import { createLogger } from './logger.js';

const log = createLogger('outbox');

function segmentMetaFromKey(key) {
  const raw = String(key || '');
  if (!raw.startsWith('segment:')) return { id: '', part: 0 };
  const rest = raw.slice('segment:'.length);
  const split = rest.lastIndexOf('|');
  if (split < 0) return { id: rest, part: 0 };
  return { id: rest.slice(0, split), part: Number(rest.slice(split + 1)) || 0 };
}

export function releaseStaleUnknown({ store, effects, emit } = {}) {
  // 手改 config.json 可能绕过保存期归一化：这里再收敛一次（0–90 天）。
  const days = Math.min(90, Math.max(0, Math.round(Number(getConfig().outbox?.unknownAutoReleaseDays) || 0)));
  if (!(days > 0) || typeof store?.autoReleaseStaleUnknown !== 'function') {
    return { released: 0, chats: [], operations: [] };
  }
  let result;
  try {
    result = store.autoReleaseStaleUnknown(days);
  } catch (error) {
    // 磁盘满/SQLITE_BUSY 下一轮再试，不能把 5 秒恢复循环带崩。
    log.error('[outbox] 超期未知写入自动释放失败（下一轮再试）：', error?.message ?? error);
    return { released: 0, chats: [], operations: [] };
  }
  if (!result?.released) return result;
  // 与人工核对同一口径：整个 run 的未知行都清完时，副作用账本同步改判“已发送”。
  for (const item of result.operations) {
    // 自动释放没有“操作者”，但必须留下和人工核对同粒度的审计：哪条、哪个 run、
    // 按什么策略、还剩多少。否则 outbox 终态行被清掉后只剩一句汇总日志。
    appendAudit({
      action: 'outbox.auto-release',
      target: item.chatKey,
      ok: true,
      after: {
        operationId: item.operationId,
        runId: item.runId || '',
        result: 'sent',
        remaining: item.remaining,
        policyDays: days
      }
    });
    if (!item.runId || item.remaining !== 0) continue;
    try {
      const current = effects?.getById?.(String(item.runId));
      // 自动释放也要把“哪些分段已按策略放行、哪些已经确定失败”写回账本；
      // 只清 outbox 会让核对列表空了、账本却停在 unknown/旧失败分段上。
      const segmentResults = { ...(current?.detail?.segmentResults || {}) };
      for (const segment of (Array.isArray(item.segments) ? item.segments : [])) {
        if (!segment?.key) continue;
        segmentResults[segment.key] = { state: segment.state, text: String(segment.text || '') };
      }
      if (item.segmentKey) {
        segmentResults[item.segmentKey] = { state: 'sent', text: String(item.payloadText || '') };
      }
      const failedEntries = Object.entries(segmentResults)
        .filter(([, segment]) => segment?.state === 'failed')
        .map(([key, segment]) => ({ text: String(segment?.text || ''), key, ...segmentMetaFromKey(key) }))
        .filter((segment) => segment.text);
      const failedKeys = new Set(failedEntries
        .filter((segment) => segment.key.startsWith('segment:'))
        .map((segment) => segment.key));
      const failedTexts = new Set(failedEntries.map((segment) => segment.text));
      const currentFailed = Array.isArray(current?.detail?.failedSegments) ? current.detail.failedSegments : [];
      const currentMeta = Array.isArray(current?.detail?.failedSegmentMeta) ? current.detail.failedSegmentMeta : [];
      // 有本 run 的分段结果时以它为准；但账本里还没被 outbox 行覆盖的失败段
      // （例如发送前就失败、没有外发行）必须保留下来，不能被自动释放抹掉。
      const hasSegmentResults = Object.keys(segmentResults).length > 0;
      const sentWithId = new Set(Object.entries(segmentResults)
        .filter(([key, segment]) => segment?.state === 'sent' && key.startsWith('segment:'))
        .map(([, segment]) => String(segment?.text || ''))
        .filter(Boolean));
      const sentKeys = new Set(Object.entries(segmentResults)
        .filter(([key, segment]) => segment?.state === 'sent' && key.startsWith('segment:'))
        .map(([key]) => key));
      const retainedFailed = currentFailed
        .map((text, index) => ({ text: String(text || ''), ...(currentMeta[index] || {}) }))
        .filter((item) => {
          if (!item.text) return false;
          const id = String(item.id || '').trim();
          const part = Number.isInteger(item.part) ? item.part : 0;
          // 有分段 ID 时只按同一 ID/part 判断是否被 sent 覆盖；正文相同不代表同一段。
          // 与已有失败段合并也一样：同文不同 ID/part 是两条独立失败，不能按正文去重。
          return id
            ? !sentKeys.has(`segment:${id}|${part}`) && !failedKeys.has(`segment:${id}|${part}`)
            : !sentWithId.has(item.text) && !failedTexts.has(item.text);
        });
      const failedSegments = hasSegmentResults
        ? [...failedEntries.map((segment) => segment.text), ...retainedFailed.map((item) => item.text)]
        : currentFailed;
      const failedSegmentMeta = hasSegmentResults
        ? [
          ...failedEntries.map(({ id, part }) => ({ id, part })),
          ...retainedFailed.map(({ id, part }) => ({ id: String(id || ''), part: Number(part) || 0 }))
        ]
        : currentMeta;
      try {
        effects?.patchDetail?.(String(item.runId), { segmentResults, failedSegments, failedSegmentMeta });
      } catch { /* 忽略 */ }
      const hasFailed = item.allSent === false
        || failedEntries.length > 0
        || retainedFailed.length > 0
        || (!hasSegmentResults && currentFailed.length > 0);
      if (hasFailed) {
        // 让日报进入可补发的 failed，而不是留在 unknown 卡住。
        const detail = {
          reason: 'outbox-auto-release', operationId: item.operationId,
          failedSegments, failedSegmentMeta, resolvedBy: 'policy'
        };
        const settled = effects?.settle?.(String(item.runId), 'failed', detail);
        if (!settled) effects?.resolve?.(String(item.runId), 'failed', detail);
        continue;
      }
      const settled = effects?.settle?.(String(item.runId), 'sent', {
        reason: 'outbox-auto-release', operationId: item.operationId, resolvedBy: 'policy'
      });
      if (!settled) {
        effects?.resolve?.(String(item.runId), 'sent', {
          reason: 'outbox-auto-release', operationId: item.operationId
        });
      }
    } catch { /* 账本改判失败不影响 outbox 释放 */ }
  }
  log.warn(`[outbox] 按策略自动释放 ${result.released} 条超过 ${days} 天的未知写入：`
    + `${result.chats.join(', ')}（按已发送留痕，不再阻塞会话）`);
  for (const chatKey of result.chats) {
    try { emit?.('chat-update', chatKey); } catch { /* 控制台刷新失败不影响释放 */ }
  }
  return result;
}
