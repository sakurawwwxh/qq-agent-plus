// 群日报：每天固定时刻，把"昨天群里聊了啥"汇总成一条（模型生成、口语化）发到配置的群。
// 白名单制（groupDigest.chats 列表），默认关；发送走 sender 的正常通道（限频/留档与普通发言一致）。
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, getConfig } from '../core/config.js';
import { vendorOfBaseUrl } from '../pricing/model-prices.js';
import { todayKey, settleWithDeadline } from '../core/util.js';
import { canRun } from '../core/access.js';
import { filterBlockedHistory } from '../core/blocklist.js';
import { chatCompletion, addUsage, emptyUsage } from '../llm/llm.js';
import { nextAtFromHHMM } from '../core/reminders.js';
import { displayNameOf } from '../core/display-name.js';
import { newTraceId, withTrace } from '../core/logger.js';
import { attachLegacyOutboxSegment, outboxRunStates } from '../core/outbox-admin.js';

const MIN_MESSAGES = 5;          // 少于这个数不生成（"昨天没人说话"没必要日报）
const WINDOW_MS = 24 * 60 * 60 * 1000;
const SAMPLE_CHARS = 2200;       // 喂给模型的聊天样本上限（省 token）
const STATE_FILE = path.join(DATA_DIR, 'group-digest-state.json');
const DEFER_MS = 30 * 60 * 1000; // 被观察/暂停挡下时的当日重试间隔
const DEFER_MAX = 8;             // 最多重试 8 次（约 4 小时覆盖），之后等下一个计划日

/** 账本里保留已发段的最小回执：正文片段 + 消息 id，便于部分失败后核对。 */
function sentReceipts(list) {
  return (Array.isArray(list) ? list : [])
    .map((item) => ({
      text: String(item?.text ?? '').slice(0, 200),
      messageId: item?.messageId ?? null,
      segmentId: String(item?.segmentId || ''),
      part: Number.isInteger(item?.part) ? item.part : 0
    }))
    .filter((item) => item.text);
}

/** 从 segment:<id>|<part> 还原失败元数据；row:/legacy: 旧键没有 ID。 */
function segmentMetaFromKey(key) {
  const raw = String(key || '');
  if (!raw.startsWith('segment:')) return { id: '', part: 0 };
  const rest = raw.slice('segment:'.length);
  const split = rest.lastIndexOf('|');
  if (split < 0) return { id: rest, part: 0 };
  return { id: rest.slice(0, split), part: Number(rest.slice(split + 1)) || 0 };
}

/** 从 detail 里还原待补发分段：文本保留给旧 UI，id/part 用于跨补发匹配。 */
function failedSegmentItems(detail) {
  const texts = (Array.isArray(detail?.failedSegments) ? detail.failedSegments : [])
    .map((text) => String(text ?? '')).filter(Boolean);
  const meta = Array.isArray(detail?.failedSegmentMeta) ? detail.failedSegmentMeta : [];
  return texts.map((text, index) => ({
    text,
    id: String(meta[index]?.id || ''),
    part: Number.isInteger(meta[index]?.part) ? meta[index].part : 0
  }));
}

/** 强制补跑前汇总：账本分段结果 + 失败文本 + outbox 里还没核对的同 run 行。 */
function digestPendingItems(store, chatKey, runId, detail) {
  const outboxStates = outboxRunStates(store?.db, runId);
  // outbox 的 sent 行是比账本 detail 更硬的送达证据：分批补发中途重启/结算写失败时，
  // detail 可能仍把 B 记为 failed，但 B 的 outbox 行已经 sent，不能再补一次。
  const delivered = new Set([...outboxStates.entries()]
    .filter(([key, item]) => key.startsWith('segment:') && item?.state === 'sent')
    .map(([key]) => key));
  const sentInLedger = new Set(Object.entries(detail?.segmentResults || {})
    .filter(([key, item]) => key.startsWith('segment:') && item?.state === 'sent')
    .map(([key]) => key));
  // 部分发送成功但账本只写成 unknown 时，sentSegments 是唯一的分段送达证据。
  const sentInDetail = new Set((Array.isArray(detail?.sentSegments) ? detail.sentSegments : [])
    .filter((item) => item && item.segmentId)
    .map((item) => `segment:${item.segmentId}|${Number.isInteger(item.part) ? item.part : 0}`));
  const deliveredAll = new Set([...delivered, ...sentInLedger, ...sentInDetail]);
  const outbox = (store?.listUnknownOperations?.(chatKey, 500) || [])
    .filter((op) => String(op.runId || '') === String(runId || ''))
    .map((op) => {
      const payload = op.payload && typeof op.payload === 'object' ? op.payload : {};
      return {
        text: String(payload.text || ''),
        id: String(payload.segmentId || ''),
        part: Number.isInteger(payload.part) ? payload.part : 0,
        opKey: `op:${op.id}`
      };
    })
    .filter((item) => item.text && !(item.id
      && (deliveredAll.has(`segment:${item.id}|${item.part}`))));
  // 同一失败可能同时出现在 segmentResults 和 failedSegments 两处：先按账本自己的
  // 分段键/ID 合并，避免把一条旧记录算成两条补发。
  const ledger = [];
  const ledgerKeys = new Set();
  const pendingNoId = [];
  for (const item of pendingSegmentItems(detail)) {
    const segmentKey = item.id ? `segment:${item.id}|${item.part}` : '';
    if (segmentKey && deliveredAll.has(segmentKey)) continue;
    const key = item.id
      ? segmentKey
      : `row:${item.segmentKey || `${item.part}|${item.text}`}`;
    if (ledgerKeys.has(key)) continue;
    ledgerKeys.add(key);
    ledger.push(item);
    if (!item.id) pendingNoId.push(item);
  }
  const pairedNoId = new Set();
  for (const failed of failedSegmentItems(detail)) {
    if (failed.id) {
      const key = `segment:${failed.id}|${failed.part}`;
      if (deliveredAll.has(key)) continue;
      if (ledgerKeys.has(key)) continue;
      ledgerKeys.add(key);
      ledger.push(failed);
      continue;
    }
    const same = pendingNoId.find((item) => !pairedNoId.has(item) && item.text === failed.text);
    if (same) { pairedNoId.add(same); continue; }
    ledger.push(failed);
  }
  const items = [];
  const usedOutbox = new Set();
  // 账本和外发记录可能各存一份旧格式副本：无 ID 时按正文一对一匹配，
  // 匹配上就共用外发记录；剩下的外发记录仍然各算一条独立分段。
  for (const entry of ledger) {
    if (entry.id) {
      const match = outbox.find((item) => !usedOutbox.has(item.opKey)
        && item.id === entry.id && item.part === entry.part && item.text === entry.text);
      if (match) {
        usedOutbox.add(match.opKey);
        items.push(match);
      } else {
        items.push(entry);
      }
      continue;
    }
    const match = outbox.find((item) => !usedOutbox.has(item.opKey)
      && !item.id && item.text === entry.text);
    if (match) {
      usedOutbox.add(match.opKey);
      items.push(match);
    } else {
      items.push(entry);
    }
  }
  for (const item of outbox) {
    if (!usedOutbox.has(item.opKey)) items.push(item);
  }
  return items.filter((item) => item.text);
}

/** 从账本 segmentResults 里取尚未确认的段；强制补跑不能重新生成已发出的那部分。 */
function pendingSegmentItems(detail) {
  const results = detail?.segmentResults;
  if (!results || typeof results !== 'object') return [];
  return Object.entries(results)
    .filter(([, segment]) => segment?.state !== 'sent')
    .map(([key, segment]) => {
      const raw = String(key || '');
      const rest = raw.startsWith('segment:') ? raw.slice('segment:'.length) : raw;
      const split = rest.lastIndexOf('|');
      return {
        text: String(segment?.text || ''),
        id: raw.startsWith('segment:') ? (split >= 0 ? rest.slice(0, split) : rest) : '',
        part: split >= 0 ? Number(rest.slice(split + 1)) || 0 : 0,
        segmentKey: raw
      };
    })
    .filter((segment) => segment.text);
}

export class GroupDigestManager {
  constructor({ store, sender, sessions = null, effects = null, log = console.log, now = () => Date.now() } = {}) {
    this.store = store;
    this.sender = sender;
    this.sessions = sessions;
    // 出站副作用账本：同一天同一个群只发一次（幂等键用"归属日"，不是发送时刻）
    this.effects = effects;
    this.log = log;
    this.now = now;
    this.timer = null;
    this.deferTimer = null;
    this.deferAttempts = 0;
    this.running = false;
    this.runningTask = null;
    this.stopped = false;
    this.lastRun = null;
  }

  // 这些失败是"环境暂时不允许发"而不是"今天已经处理完"：要留到 30 分钟后的补跑，
  // 不能写进 doneChats 让当天日报永久丢失。禁言/限频在 09:30 很常见（2026-11-29 盲审）。
  #retryableFailure(error) {
    return /观察\/暂停|还在发送中|禁言|发送频率超限|移出日报白名单/.test(String(error || ''));
  }

  #cfg() {
    const raw = getConfig().groupDigest || {};
    return {
      enabled: raw.enabled === true,
      time: String(raw.time || '09:30'),
      chats: Array.isArray(raw.chats) ? raw.chats.map((x) => String(x || '').trim()).filter(Boolean) : [],
      maxChars: Math.min(600, Math.max(80, Number(raw.maxChars) || 300))
    };
  }

  start() {
    this.reconfigure();
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.deferTimer) clearTimeout(this.deferTimer);
    this.deferTimer = null;
  }

  /** 停机收尾：等在途一轮日报（可能正在发送）结束，最多 5 秒。 */
  async drain(timeoutMs = 5000) {
    this.stopped = true;
    await settleWithDeadline([this.runningTask], timeoutMs);
  }

  /** 持久化的"最近一次真正跑完的日期"（内存里那份重启就没了，补跑判断要靠它）。 */
  /**
   * 今天已经发过哪些群：{ any, done, legacy }。
   *  - done = 今天已完成的群（新状态逐群记）；
   *  - 老状态只有 lastRanDay（历史版本 / 外部写入）→ legacy=true，视为「今天整体跑过了」，保持旧口径；
   *  - any = 今天跑没跑过（单独判断"一个群都没发出去"时用）。
   */
  #todayDone(day = todayKey(this.now())) {
    try {
      const state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
      if (state?.lastRanDay !== day) return { any: false, done: new Set(), legacy: false };
      if (Array.isArray(state.doneChats)) return { any: state.doneChats.length > 0, done: new Set(state.doneChats), legacy: false };
      return { any: true, done: new Set(), legacy: true };
    } catch { return { any: false, done: new Set(), legacy: false }; }
  }

  // 每群发完就落盘「已完成的群」：只在整轮结束时写的话，多群串行发到一半被重启（每次部署都会重启）
  // 会让下一次启动把已经收到日报的群再发一遍（2026-10-13 全项目审查 P2-3）。
  #writeProgress(done, day = todayKey(this.now())) {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const tmp = `${STATE_FILE}.${process.pid}.tmp`;
      // 归属日由调用方传入：一轮跨过午夜时，日期必须还是"开始那一轮"的日子。
      // 用写盘时刻的 todayKey 会把第二天标成已发（2026-10-30 审查 P2）。
      fs.writeFileSync(tmp, JSON.stringify({ lastRanDay: day, doneChats: [...done] }), { mode: 0o600, flush: true });
      fs.renameSync(tmp, STATE_FILE);
    } catch { /* 状态写不进去只影响重启后的补跑判断 */ }
  }

  /** 全部群都被"观察/暂停/白名单"挡下时的当日重试（30 分钟一次，最多 8 次）。 */
  #scheduleDefer(day = todayKey(this.now())) {
    if (this.stopped) return;
    if (this.deferAttempts >= DEFER_MAX) return;   // 放弃当天，等下一个计划日
    this.deferAttempts += 1;
    // 覆盖句柄前先清旧的：手动「立即运行」+ 自动补跑可能各排一个，旧的会变成孤儿，
    // 关闭功能后 stop() 清不到它，30 分钟后仍可能发日报（2026-10-19 复审 P2）。
    if (this.deferTimer) clearTimeout(this.deferTimer);
    this.deferTimer = setTimeout(() => {
      this.deferTimer = null;
      // 补跑仍归属发起当天：23:45 排的补跑跨过午夜后不能按新一天重发/挤掉次日计划。
      withTrace(newTraceId(), () => this.runOnce({ skipDone: true, day })).catch((error) => this.log('[group-digest] 补跑出错:', error));
    }, DEFER_MS);
    if (this.deferTimer.unref) this.deferTimer.unref();
    this.log(`[group-digest] 当前不可运行，${DEFER_MS / 60000} 分钟后重试（第 ${this.deferAttempts} 次）`);
  }

  reconfigure() {
    this.stop();
    this.deferAttempts = 0;
    const cfg = this.#cfg();
    if (!cfg.enabled) return;
    this.stopped = false;
    const at = nextAtFromHHMM(cfg.time, this.now());
    if (at === null) {
      this.log('[group-digest] 时间格式不合法（应为 HH:MM），已停用');
      return;
    }
    // 补跑（2026-10-12 审查）：进程在计划时刻之后才启动（或计划时刻整段关机）时，
    // 原先直接排到下一天 —— 当天整日跳过、无任何记录。当天这个时刻已过且今天没跑过
    // → 立即补一次（与 daily-moments 的 startupCatchup 同一语义）。
    // 判定看的是**还有哪些群没发**，不是"今天有没有跑过"：多群串行发到一半被重启（部署即重启）时，
    // 用后者的口径会把剩下的群整天咽掉 —— 既没有日报也没有任何记录（2026-10-14 复审 P3）。
    // legacy 状态（老文件只有 lastRanDay）例外：不知道跑了哪些群，按旧口径整体当已跑过。
    const todayOccurrence = todayKey(at) === todayKey(this.now()) ? at : at - 24 * 60 * 60 * 1000;
    const doneToday = this.#todayDone();
    const pending = doneToday.legacy ? [] : cfg.chats.filter((chatKey) => !doneToday.done.has(chatKey));
    if (this.now() >= todayOccurrence && pending.length) {
      this.log(`[group-digest] 今天的计划时刻已过，还有 ${pending.length} 个群没发，立即补跑一次`);
      withTrace(newTraceId(), () => this.runOnce({ skipDone: true })).catch((error) => this.log('[group-digest] 补跑出错:', error));
    }
    const wait = Math.max(1000, at - this.now());
    this.timer = setTimeout(() => {
      withTrace(newTraceId(), () => this.runOnce({ skipDone: true })).catch((error) => this.log('[group-digest] 运行出错:', error));
      this.reconfigure();   // 排下一天
    }, wait);
    if (this.timer.unref) this.timer.unref();
    this.log(`[group-digest] 已排程：${cfg.time}，群 ${cfg.chats.length} 个`);
  }

  status() {
    const cfg = this.#cfg();
    return {
      enabled: cfg.enabled,
      time: cfg.time,
      chats: cfg.chats,
      running: this.running,
      lastRun: this.lastRun
    };
  }

  /** 立即跑一轮（控制台手动触发/测试用）。返回每个群的执行结果。 */
  async runOnce(opts = {}) {
    if (this.stopped) return { skipped: 'stopped' };
    if (this.running) return { skipped: 'already-running' };
    this.running = true;
    const task = this.#runOnceBody(opts);
    this.runningTask = task;
    try {
      return await task;
    } finally {
      this.running = false;
      if (this.runningTask === task) this.runningTask = null;
    }
  }

  async #runOnceBody({ skipDone = false, forceUnknown = false, day: forcedDay = null } = {}) {
    const cfg = this.#cfg();
    // 自动补跑（skipDone）必须尊重 enabled：关闭功能时 stop() 可能已经错过某个在途补跑，
    // 手动「立即运行」不传 skipDone，仍按显式意图执行（2026-10-19 复审 P2）。
    if (skipDone && !cfg.enabled) return { skipped: 'disabled' };
    if (!cfg.chats.length) return { skipped: 'no-chats' };
    const results = [];
    // 归属日：整轮只算一次。跨午夜时发送时刻已经是第二天，但这一轮仍属于开始那天。
    const day = forcedDay || todayKey(this.now());
    {
      const today = this.#todayDone(day);
      // 老状态只有 lastRanDay：自动路径按旧口径整体当今天跑过，否则升级当天定时器会把
      // 已经发过的群再发一遍（reconfigure 的补跑判断已这样处理，这里要同口径）。
      if (skipDone && today.legacy) return { skipped: 'already-sent-today' };
      const done = today.done;
      for (const chatKey of cfg.chats) {
        // 只对**自动**路径跳过：控制台手点重跑是明确意图，不该被「今天发过」挡下。
        if (skipDone && done.has(chatKey)) { results.push({ chatKey, ok: true, skipped: 'already-sent-today' }); continue; }
        try {
          const r = await this.#digestOne(chatKey, cfg, day, { forceUnknown });
          results.push({ chatKey, ...r });
          // 被观察/暂停/白名单挡下、或发送前确定没发出去（连接被拒等）的群不算"今天已完成"：
          // 否则 30 分钟后的补跑会把它们当 already-sent-today 跳过，当天日报永久丢失。
          // 结果未知（uncertain）不走这里，继续等人工核对（2026-11-30 复审 P2）。
          const blocked = r.ok === false && (r.retryable === true || this.#retryableFailure(r.error));
          if (!blocked && !r.uncertain && !this.stopped) {
            done.add(chatKey);
            this.#writeProgress(done, day);
          }
        } catch (error) {
          const msg = String(error?.message ?? error).slice(0, 200);
          // 非预期异常也要安排补跑：这一群没进 done，若只在启动时补跑，白天一次偶发异常
          // 就会把当天的日报整天咽掉。账本已在 #digestOne 的 finally 收尾；
          // 若账本已是 sent/unknown/skipped，补跑会自行跳过，不会重复发送。
          let retryable = true;
          try {
            const state = this.effects?.get?.('digest', `digest:${chatKey}:${day}`)?.state;
            if (state === 'sent' || state === 'unknown' || state === 'skipped') retryable = false;
          } catch { /* 读账本失败时按可重试处理，让 skipDone 与账本兜底 */ }
          results.push({ chatKey, ok: false, error: msg, retryable });
          this.log(`[group-digest] ${chatKey} 失败：${msg}`, error);
        }
      }
      this.lastRun = { at: this.now(), results };
      // 有群被观察/暂停挡下、或发送前确定没发出去：30 分钟后重试（skipDone 会跳过已发成功的群）。
      const anyBlocked = results.some((r) => r.ok === false && (r.retryable === true || this.#retryableFailure(r.error)));
      if (anyBlocked) {
        this.#scheduleDefer(day);
      } else {
        this.deferAttempts = 0;
      }
      return { ok: true, results };
    }
  }

  /** 账本结算失败不能改判发送结果：已发出去的段若被记成 failed，补跑会重复发。 */
  #settle(effectId, state, detail) {
    try {
      this.effects?.settle(effectId, state, detail);
    } catch (error) {
      this.log(`[group-digest] 账本结算失败（${state}）：`, error?.message ?? error);
    }
  }

  async #retryUnknownDigestSegments(chatKey, day, existing, itemsOverride = null) {
    const items = Array.isArray(itemsOverride) && itemsOverride.length
      ? itemsOverride
      : failedSegmentItems(existing?.detail);
    if (!items.length) return { ok: false, error: '没有待补发的日报分段' };
    if (this.stopped) return { ok: false, error: '群日报已停止' };
    if (!this.effects?.resolve) return { ok: false, error: '账本不可用，无法核对上次未知发送' };
    // 账本已经确认 sent 的分段，对应的 unknown 外发行是“回执没记上”，核对结果也应是
    // sent；按 failed 清掉会让控制台审计与实际送达相反。
    const sentKeys = new Set([
      ...Object.entries(existing?.detail?.segmentResults || {})
        .filter(([key, segment]) => key.startsWith('segment:') && segment?.state === 'sent')
        .map(([key]) => key),
      ...(Array.isArray(existing?.detail?.sentSegments) ? existing.detail.sentSegments : [])
        .filter((item) => item?.segmentId)
        .map((item) => `segment:${item.segmentId}|${Number.isInteger(item.part) ? item.part : 0}`)
    ]);
    let cleared = true;
    for (const op of this.store.listUnknownOperations?.(chatKey, 500) || []) {
      if (String(op.runId || '') !== String(existing.id)) continue;
      const payload = op.payload && typeof op.payload === 'object' ? op.payload : {};
      const segmentId = String(payload.segmentId || '');
      const part = Number.isInteger(payload.part) ? payload.part : 0;
      const result = segmentId && sentKeys.has(`segment:${segmentId}|${part}`) ? 'sent' : 'failed';
      if (typeof this.store.reconcileUnknownOperation !== 'function'
        || !this.store.reconcileUnknownOperation(op.id, result)) {
        cleared = false;
        break;
      }
    }
    if (!cleared) return { ok: false, error: '清理上次未知发送失败，请稍后再试' };
    if (!this.effects.resolve(existing.id, 'failed', {
      reason: 'manual-force-partial',
      failedSegments: items.map((item) => item.text),
      failedSegmentMeta: items.map(({ id, part }) => ({ id, part }))
    })) return { ok: false, error: '上次未知日报状态已经变化，请重新核对' };
    return this.#retryDigestSegments(chatKey, day, items);
  }

  async #retryDigestSegments(chatKey, day, segments) {
    const items = (Array.isArray(segments) ? segments : [])
      .map((item) => (typeof item === 'string'
        ? { text: String(item ?? ''), id: '', part: 0 }
        : { text: String(item?.text ?? ''), id: String(item?.id ?? ''), part: Number.isInteger(item?.part) ? item.part : 0 }))
      .filter((item) => item.text);
    const failedSegments = items.map((item) => item.text);
    if (!failedSegments.length) return { ok: false, error: '没有待补发的日报分段' };
    if (this.stopped) return { ok: false, error: '群日报已停止' };
    const idemKey = `digest:${chatKey}:${day}`;
    const prior = this.effects?.get?.('digest', idemKey);
    const priorSent = Array.isArray(prior?.detail?.sentSegments) ? prior.detail.sentSegments : [];
    const priorSentCount = Number(prior?.detail?.sentCount) || 0;
    let began = this.effects?.begin({ kind: 'digest', chatKey, idemKey, detail: { day } });
    if (began?.action === 'done') return { ok: true, skipped: 'effect-done' };
    if (began?.action === 'review') {
      return { ok: false, error: '上一次日报投递结果未知，已停止自动重试（可在控制台点「立即试跑一次」确认重试）' };
    }
    if (began?.action === 'in-flight') return { ok: false, error: '上一轮日报还在发送中' };
    const effectId = began?.id || null;
    // 升级前的旧记录只有 failedSegments 文本、没有分段 ID：先补一个可沿用的
    // legacy id，补发成功后才能和原来的失败记录对上，而不是每轮都留一条待补发。
    if (items.some((item) => !item.id)) {
      const legacyItems = items.filter((item) => !item.id);
      // 旧账本可能已经用了 legacy-<day>-0/-1：新补的 ID 必须跳过已占用的，
      // 否则同一批两条分段拿到同一个 (id,part)，账本后写覆盖前写，重复/漏发。
      const usedIds = new Set(items.filter((item) => item.id).map((item) => item.id));
      let seq = 0;
      items.forEach((item, index) => {
        if (item.id) return;
        let id = '';
        do { id = `legacy-${day}-${seq}`; seq += 1; } while (usedIds.has(id));
        usedIds.add(id);
        item.id = id;
        item.part = index;
      });
      try {
        this.effects?.patchDetail?.(effectId, {
          failedSegmentMeta: items.map(({ id, part }) => ({ id, part }))
        });
      } catch { /* 忽略 */ }
      const attachedKeys = new Map();
      for (const item of legacyItems) {
        try {
          const attached = attachLegacyOutboxSegment(this.store.db, effectId, item.text, item.id, item.part);
          if (attached?.rowid) attachedKeys.set(item, `row:${attached.rowid}`);
        } catch { /* 忽略 */ }
      }
      // 账本里旧的 row:/legacy: 分段键也要迁到新 ID，否则补发成功后会同时存在
      // “旧键 failed + 新键 sent”，整份永远结不清。优先迁 attach 选中的同一原始行。
      try {
        const current = this.effects?.getById?.(effectId);
        const results = { ...(current?.detail?.segmentResults || {}) };
        let migrated = false;
        const migratedKeys = new Set();
        for (const item of legacyItems) {
          const preferred = attachedKeys.get(item);
          const oldKeys = Object.keys(results).filter((key) => !key.startsWith('segment:')
            && !migratedKeys.has(key) && String(results[key]?.text || '') === item.text);
          // 绑定到原始失败行时只认那一行自己的旧键；不能退化成“同文任取一条”，
          // 否则会把补发 ID 挂到正文相同的已发送段上。没有原始行可绑定的旧账本
          // 才退回按正文匹配，且只认尚未发送的键。
          let oldKey = '';
          if (preferred) {
            oldKey = results[preferred] ? preferred : '';
          }
          if (!oldKey) {
            oldKey = oldKeys.find((key) => results[key]?.state !== 'sent') || '';
          }
          if (!oldKey) continue;
          migratedKeys.add(oldKey);
          const segment = results[oldKey];
          delete results[oldKey];
          results[`segment:${item.id}|${item.part}`] = {
            state: segment?.state === 'sent' ? 'sent' : 'failed',
            text: item.text
          };
          migrated = true;
        }
        if (migrated) this.effects?.patchDetail?.(effectId, { segmentResults: results });
      } catch { /* 忽略 */ }
    }
    const canReuseIds = items.length > 0 && items.every((item) => item.id);
    const options = {
      runId: effectId,
      ...(canReuseIds
        ? { segmentIds: items.map((item) => item.id), segmentParts: items.map((item) => item.part) }
        : {})
    };
    // 以迁移后的账本为底；outbox 里已经 sent 的分段是更硬的送达证据，先合并进来。
    // 这样上一轮“B 已送达但进程重启/结算失败”留下的旧 failed 键会被纠正为 sent，
    // 不会再被本轮错误地结回 failed 或重新发送。
    const retryBaseResults = { ...(this.effects?.getById?.(effectId)?.detail?.segmentResults || {}) };
    for (const [key, state] of outboxRunStates(this.store.db, effectId)) {
      if (!key.startsWith('segment:') || state?.state !== 'sent') continue;
      retryBaseResults[key] = {
        state: 'sent',
        text: String(state.text || retryBaseResults[key]?.text || '')
      };
    }
    try {
      const result = await this.sender.sendTextBatch(chatKey, failedSegments, options);
      const stillFailedItems = Array.isArray(result?.failed) ? result.failed : [];
      // 失败项缺 segmentId 时用发送顺序/正文回落到本轮 item，保证账本按分段身份记账。
      const failedRecords = stillFailedItems.map((item) => {
        const at = Number.isInteger(item?.index) ? items[item.index] : null;
        const fallback = at || items.find((candidate) => candidate.text === String(item?.text ?? '')) || null;
        return {
          text: String(item?.text ?? fallback?.text ?? ''),
          id: String(item?.segmentId || fallback?.id || ''),
          part: Number.isInteger(item?.part) ? item.part
            : (Number.isInteger(fallback?.part) ? fallback.part : 0)
        };
      }).filter((item) => item.text);
      const stillFailed = failedRecords.map((item) => item.text);
      const stillFailedMeta = failedRecords.map(({ id, part }) => ({ id, part }));
      const failedKeys = new Set(failedRecords
        .filter((item) => item.id)
        .map((item) => `segment:${item.id}|${item.part}`));
      const segmentResults = { ...retryBaseResults };
      for (const item of items) {
        if (!item.id) continue;
        const key = `segment:${item.id}|${item.part}`;
        segmentResults[key] = { state: failedKeys.has(key) ? 'failed' : 'sent', text: item.text };
      }
      const sentCount = priorSentCount + (Array.isArray(result?.sent) ? result.sent.length : 0);
      const sentSegments = [...priorSent, ...sentReceipts(result?.sent)];
      // 本轮没覆盖到的旧失败键（例如刚迁移失败、或只存在于 segmentResults 的 X）
      // 不能被“本轮 stillFailed 为空”顺手结 sent，否则 X 永久漏发。
      const sentTexts = new Set(Object.values(segmentResults)
        .filter((segment) => segment?.state === 'sent')
        .map((segment) => String(segment?.text || '')).filter(Boolean));
      const unresolved = Object.entries(segmentResults)
        .filter(([key, segment]) => segment?.state !== 'sent'
          && String(segment?.text || '').trim()
          && (key.startsWith('segment:') || !sentTexts.has(String(segment.text))))
        .map(([key, segment]) => ({ text: String(segment.text), ...segmentMetaFromKey(key) }));
      const failedTexts = [...stillFailed];
      const failedMeta = [...stillFailedMeta];
      for (const entry of unresolved) {
        if (entry.id) {
          const key = `segment:${entry.id}|${entry.part}`;
          if (failedKeys.has(key)) continue;
          failedKeys.add(key);
        } else if (failedTexts.includes(entry.text)) continue;
        failedTexts.push(entry.text);
        failedMeta.push({ id: entry.id, part: entry.part });
      }
      if (failedTexts.length) {
        const uncertain = effectId ? this.store.hasUncertainEffects(effectId) : true;
        this.#settle(effectId, uncertain ? 'unknown' : 'failed', {
          stage: 'send-partial-retry', partial: true, sentCount, sentSegments,
          segmentResults, failedSegments: failedTexts, failedSegmentMeta: failedMeta
        });
        return {
          ok: false, partial: true, uncertain, retryable: !uncertain, sentCount, failedSegments: failedTexts,
          error: uncertain
            ? `补发日报仍有 ${failedTexts.length} 段结果未知，已停止自动重试，请人工核对`
            : `补发日报仍有 ${failedTexts.length} 段未发出，稍后只补这些分段`
        };
      }
      this.#settle(effectId, 'sent', {
        partialRetry: true, segments: failedSegments.length, sentCount, sentSegments, segmentResults,
        failedSegments: [], failedSegmentMeta: []
      });
      return { ok: true, partialRetry: true, segments: failedSegments.length };
    } catch (error) {
      const msg = String(error?.message ?? error).slice(0, 200);
      const uncertain = effectId ? this.store.hasUncertainEffects(effectId) : true;
      this.#settle(effectId, uncertain ? 'unknown' : 'failed', {
        stage: 'send-partial-retry', error: msg, sentCount: priorSentCount,
        sentSegments: priorSent, failedSegments,
        failedSegmentMeta: items.map(({ id, part }) => ({ id, part }))
      });
      return {
        ok: false, uncertain, retryable: !uncertain, failedSegments,
        error: uncertain ? `补发日报结果未知，已停止自动重试：${msg}` : `补发日报失败：${msg}`
      };
    }
  }

  async #digestOne(chatKey, cfg, day = todayKey(this.now()), { forceUnknown = false } = {}) {
    if (!String(chatKey).startsWith('group:')) return { ok: false, error: '只支持群聊' };
    // 门禁放在**读消息与调模型之前**：原来只在最后 sendTextBatch 时才被 access 挡住，
    // 于是观察/暂停模式、已移出白名单（allow）或被手改 deny 的群，每天照样读 400 条消息 +
    // 调一次 chatCompletion 才被拒 —— 白花钱还把群消息送出了网（2026-10-03 全量审查）。
    if (!canRun(chatKey)) return { ok: false, error: '观察/暂停模式，或该会话不在白名单内' };
    const idemKey = `digest:${chatKey}:${day}`;
    // 只读账本预检：已发送/在途/结果未知的日报不该再读消息、调模型。写账本仍放在真正发送前，
    // 这样进程在生成期间重启不会留下 planned → unknown（2026-11-29 盲审）。
    const existing = this.effects?.get?.('digest', idemKey) || null;
    if (existing?.state === 'sent' || existing?.state === 'skipped') {
      return { ok: true, skipped: 'effect-done' };
    }
    // planned 已经有一个发送/补发在途：必须在读消息、调模型之前挡住。否则每次手点
    // 「立即试跑一次」都会先花一次模型调用，最后才返回 in-flight。
    if (existing?.state === 'planned') {
      // begin() 内部的 TTL 只在新一轮 begin 时生效；这里为了省模型调用提前返回，
      // 必须自己看一次 created_at，否则 settle 写库失败留下的 planned 会永久卡住。
      const ttl = Math.max(60_000, Number(this.effects?.ttlMs) || 15 * 60 * 1000);
      const age = this.now() - Number(existing.created_at || 0);
      if (age < ttl) return { ok: false, error: '上一轮日报还在发送中' };
      try {
        const expired = this.effects?.begin({ kind: 'digest', chatKey, idemKey, detail: { day } });
        if (expired?.action === 'review') {
          return {
            ok: false,
            uncertain: true,
            error: '上一轮日报超时未收口，已转为结果未知，请人工核对后再重试'
          };
        }
      } catch { /* 账本读异常时仍按在途挡住，交给重启/人工处理 */ }
      return { ok: false, error: '上一轮日报还在发送中' };
    }
    if (existing?.state === 'unknown') {
      const pending = digestPendingItems(this.store, chatKey, existing.id, existing.detail);
      if (pending.length) {
        if (!forceUnknown) {
          return {
            ok: false, uncertain: true,
            error: '上一次日报只送达一部分，剩余分段结果未知，已停止自动重试（可在控制台点「立即试跑一次」确认补发）'
          };
        }
        return this.#retryUnknownDigestSegments(chatKey, day, existing, pending);
      }
      if (!forceUnknown) {
        return {
          ok: false, uncertain: true,
          error: '上一次日报投递结果未知，已停止自动重试（可在控制台点「立即试跑一次」确认重试）'
        };
      }
    }
    if (forceUnknown && existing && (existing.state === 'unknown' || existing.state === 'failed')) {
      const pending = digestPendingItems(this.store, chatKey, existing.id, existing.detail);
      if (pending.length) {
        return this.#retryUnknownDigestSegments(chatKey, day, existing, pending);
      }
    }
    if (existing?.state === 'failed') {
      // 与强制补跑同一口径：failedSegments、segmentResults 里的失败段和 outbox
      // 待核对行都要补，不能只看 failedSegments 而把只存在于分段结果里的 X 漏掉。
      const pending = digestPendingItems(this.store, chatKey, existing.id, existing.detail);
      if (pending.length) return this.#retryDigestSegments(chatKey, day, pending);
    }
    let effectId = null;
    let settled = false;
    const settle = (state, detail = {}) => { settled = true; if (effectId) this.#settle(effectId, state, detail); };
    try {
      const since = this.now() - WINDOW_MS;
      const rows = filterBlockedHistory(
        this.store.recent(chatKey, { limit: 400, includeSelf: true, readOnly: true }), chatKey
      ).filter((m) => Number(m?.ts) >= since);
      // 媒体/分享占位不是系统噪声：日报里保留它们，才能看到群里发过图、卡片、转发和分享。
      const mediaPlaceholder = /^\[(?:图片|表情包|卡片|合并转发|视频|语音|B站分享|插件分享)/;
      const speakable = rows.filter((m) => {
        const text = String(m?.text || '').trim();
        if (!text) return false;
        return !/^\[/.test(text) || mediaPlaceholder.test(text);
      });
      if (rows.length < MIN_MESSAGES) {
        // 没发出去，也还没调模型：按 failed 结算（允许稍后手动再跑），
        // 不留下 planned 让下一次 begin 当成"在途"而永久卡住。
        settle('failed', { stage: 'too-few-messages', messages: rows.length });
        return { ok: false, retryable: true, error: `消息太少（${rows.length} 条），跳过` };
      }
      // 参与者统计（含机器人自己的发言）
      const byUser = new Map();
      for (const m of rows) {
        const uid = String(m?.senderId || '');
        if (!uid) continue;
        // 称呼统一（2026-10-11 反馈：日报还喊群名片）——备注/代号优先，与聊天提示词同一口径
        const cur = byUser.get(uid) || { name: displayNameOf(uid, String(m?.senderName || '')), count: 0 };
        cur.count += 1;
        byUser.set(uid, cur);
      }
      const top = [...byUser.values()].sort((a, b) => b.count - a.count).slice(0, 4);
      // 样本：从 tail 往前取，直到字符上限（越新越重要）
      const sample = [];
      let used = 0;
      for (const m of [...speakable].reverse()) {
        const line = `${m.self ? '我' : displayNameOf(String(m?.senderId || ''), String(m?.senderName || ''))}: ${String(m.text).replace(/\s+/g, ' ').slice(0, 120)}`;
        if (used + line.length > SAMPLE_CHARS) break;
        sample.push(line);
        used += line.length;
      }
      sample.reverse();
      const prompt = [
        '下面是一段群聊记录（最近的排在后）。请写一条"群日报"发给群里：用你的口吻，1~3 句短句（分条发就传数组的写法不需要，这里只要一条文本，句间用换行），',
        '概括这段时间群里聊了什么、有什么好玩的事；不列清单、不用"总结/日报如下"这类公文腔，像群友随口复盘。',
        `参与活跃：${top.map((t) => `${t.name}(${t.count}条)`).join('、')}；总消息 ${rows.length} 条。`,
        '',
        sample.join('\n')
      ].join('\n');
      let r;
      try {
        r = await chatCompletion({
        messages: [
          { role: 'system', content: '你是这个群里的普通群友，用口语聊天，不用 Markdown、不列条目、不写"大家"之类的客服腔。' },
          { role: 'user', content: prompt }
        ],
        temperature: 0.7,
        purpose: 'write',
        feature: 'group-digest'
        // 不设 maxTokens：思考模型（如 Command Code 上的 deepseek）的思考 token 也吃这个预算，
        // 压太小会出现"思考完预算没了 → content 为空"（2026-09-28 服务器实测）。输出长度用 maxChars 截。
        });
      } catch (error) {
        // 模型没产出 = 明确没发出去：failed 允许下一次（手动/次日）重来
        settle('failed', { stage: 'model', error: String(error?.message ?? error).slice(0, 200) });
        throw error;
      }
      // 群日报的模型调用也花钱：计入今日台账（此前完全没账，2026-10-07 复审 P3）。
      try {
        const usage = emptyUsage();
        addUsage(usage, r?.usage);
        usage.calls = 1;
        const vendor = r?.originBaseUrl ? vendorOfBaseUrl(getConfig(), r.originBaseUrl) : '';
        this.sessions?.recordExternalUsage?.(usage, { model: r?.model || '', vendor, feature: 'group-digest' });
      } catch { /* 记账失败不影响发布 */ }
      const text = String(r.message?.content || '').trim().slice(0, cfg.maxChars);
      if (!text) {
        settle('failed', { stage: 'model', error: 'empty-content' });
        return { ok: false, retryable: true, error: '模型没有产出内容' };
      }
      // 停机/停用后在途模型调用可能刚返回：此时不能再发，也不要把这一天记成已完成。
      if (this.stopped) {
        settle('skipped', { stage: 'send', reason: 'stopped' });
        return { ok: false, error: '群日报已停止' };
      }
      // 生成期间管理员可能刚把这个群移出白名单：发送前用当前配置复查，不能发到已移除的群。
      if (!this.#cfg().chats.includes(chatKey)) {
        settle('failed', { stage: 'send', reason: 'chat-removed' });
        return { ok: false, error: '该群已移出日报白名单' };
      }
      // 真正要发了才登记账本：幂等键用**归属日**，跨午夜补跑/部署重启都不会把同一份日报
      // 发两遍；上次结果未知时停止自动重试，等人工核对后再手动运行。
      let began = this.effects?.begin({
        kind: 'digest',
        chatKey,
        idemKey: `digest:${chatKey}:${day}`,
        detail: { day }
      });
      if (began?.action === 'review') {
        // 人工点「立即试跑一次」= 明确确认要重试：把 unknown 改判为 failed（留 resolvedBy 审计）
        // 再重新 begin。自动补跑（skipDone）绝不做这一步 —— unknown 不自动重试。
        if (forceUnknown && this.effects?.resolve) {
          // 上次发送留下的 outbox unknown 行还挂在同一个 effect id 上：sender 的
          // hasUncertainEffects 会在真正发送前直接抛错，不清掉人工恢复永远走不通。
          let cleared = true;
          for (const op of this.store.listUnknownOperations?.(chatKey, 500) || []) {
            if (String(op.runId || '') !== String(began.id)) continue;
            if (!this.store.reconcileUnknownOperation?.(op.id, 'failed')) cleared = false;
          }
          if (!cleared) return { ok: false, error: '清理上次未知发送失败，请稍后再试' };
          this.effects.resolve(began.id, 'failed', { reason: 'manual-force' });
          began = this.effects.begin({
            kind: 'digest',
            chatKey,
            idemKey: `digest:${chatKey}:${day}`,
            detail: { day }
          });
          if (began?.action !== 'proceed') return { ok: false, error: '强制重试没有生效，请检查账本状态' };
        } else {
          return { ok: false, error: '上一次日报投递结果未知，已停止自动重试（可在控制台点「立即试跑一次」确认重试）' };
        }
      }
      if (began) {
        if (began.action === 'done') return { ok: true, skipped: 'effect-done' };
        if (began.action === 'in-flight') return { ok: false, error: '上一轮日报还在发送中' };
      }
      effectId = began?.id || null;
      // 发送形态：默认走「聊天记录」卡片（platform.forwardCards，2026-10-07 协议端能力升级）。
      // 卡片把一段较长的汇总收在一个可展开的气泡里，比一长串文字更清爽；
      // 关掉开关（控制台「平台能力」）就回到原来的纯文本发送。
      const appCfg = getConfig();
      // asCard 报告"真的走了卡片"：sender 没有这个能力（老接线/降级）时会回落文本，
      // 只看开关键就会回一个与实际不符的 true（2026-10-07 复审 P3）。
      const asCard = appCfg.platform?.forwardCards !== false && typeof this.sender.sendForwardCard === 'function';
      let sendResult = null;
      try {
        if (asCard) {
          const nickname = String(appCfg.persona?.selfNickname || '').trim() || '群日报';
          // runId 传 effect id：sender 的 outbox 会挂在这条副作用上，失败时能区分
          // "确定没发出去"与"结果未知"（后者绝不自动重发）。
          await this.sender.sendForwardCard(chatKey, [{
            type: 'node',
            data: { nickname, content: [{ type: 'text', data: { text } }] }
          }], { runId: effectId });
        } else {
          sendResult = await this.sender.sendTextBatch(chatKey, [text], { runId: effectId, segmentIds: ['digest'] });
        }
      } catch (error) {
        const msg = String(error?.message ?? error).slice(0, 200);
        const uncertain = effectId ? this.store.hasUncertainEffects(effectId) : true;
        settle(uncertain ? 'unknown' : 'failed', { stage: 'send', error: msg });
        return {
          ok: false,
          uncertain,
          // 确定没发出去（暂停/非活跃/禁言/连接被拒等）允许 30 分钟后自动补跑；
          // 结果未知绝不自动重发（宁可少一份，不能重复）。2026-11-30 复审 P2。
          retryable: !uncertain,
          error: uncertain ? `发送结果未知，已停止自动重试，请人工核对：${msg}` : msg
        };
      }
      // sendTextBatch 可能把长日报拆成多段：一段成功、一段失败时不能整份记 sent，
      // 否则群里缺一段、后台却显示完成，而且下一次补跑会把已发段再发一遍。
      const failedItems = Array.isArray(sendResult?.failed) ? sendResult.failed : [];
      const failedSegments = failedItems.map((item) => String(item?.text ?? '')).filter(Boolean);
      const failedSegmentMeta = failedItems.map((item) => ({
        id: String(item?.segmentId || ''),
        part: Number.isInteger(item?.part) ? item.part : 0
      }));
      if (failedItems.length) {
        const sentCount = Array.isArray(sendResult?.sent) ? sendResult.sent.length : 0;
        const sentSegments = sentReceipts(sendResult?.sent);
        const uncertain = effectId ? this.store.hasUncertainEffects(effectId) : true;
        settle(uncertain ? 'unknown' : 'failed', {
          stage: 'send-partial', partial: true, sentCount, sentSegments, failedSegments, failedSegmentMeta,
          asCard, chars: text.length, messages: rows.length
        });
        return {
          ok: false, partial: true, uncertain, retryable: !uncertain, sentCount, failedSegments,
          error: uncertain
            ? `日报只发出 ${sentCount} 段，余下 ${failedSegments.length} 段结果未知，已停止自动重试，请人工核对`
            : `日报只发出 ${sentCount} 段，余下 ${failedSegments.length} 段未发出，稍后只补这些分段`
        };
      }
      settle('sent', { asCard, chars: text.length, messages: rows.length });
      return { ok: true, chars: text.length, messages: rows.length, text, asCard };
    } finally {
      if (!settled) settle('failed', { stage: 'unexpected' });
    }
  }
}
