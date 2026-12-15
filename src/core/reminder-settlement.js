// 定时提醒的发送回执与失败收尾。
// 一次唤醒可能带多条提醒，发送结果只有一批文本；这里按 occurrence ID 绑定回执，
// 每条提醒都在自己的回执内校验内容；同一条文本真说全多条时各自带 ID，不共用时间/动作。
// 收尾异常只处理尚未结算的条目，已确认的发送证据不会被改判成 failed。
import { matchReminderReceipts } from './reminders.js';
import { safeSlice } from './util.js';

export function createReminderSettlement(options) {
  const { batch, effects, reminders, store, unknownBefore, now, chatKey, log } = options;
  const confirmed = new Set();

  const settle = (pair, state, detail) => {
    try {
      if (pair.effectId) effects.settle(pair.effectId, state, detail);
    } catch (error) {
      log.error(`[reminder] 账本结算失败（${state}）：`, error?.message ?? error);
    }
  };

  const settleUnknown = (pairs, reason = 'outbox-unknown') => {
    for (const pair of pairs) {
      if (confirmed.has(pair.occurrenceId)) continue;
      confirmed.add(pair.occurrenceId);
      settle(pair, 'unknown', { reason });
      try {
        if (pair.it.repeat && typeof pair.it.repeat === 'object') reminders.markFired(pair.it.id, Math.max(Number(now) || 0, Date.now()));
        else reminders.failDelivery(pair.it.id, '发送结果未知，已停止自动重试，请人工核对');
      } catch (error) {
        log.error(`[reminder] 未知结果收尾失败：${pair.it.id}`, error?.message ?? error);
      }
    }
  };

  const failAndRetry = (pairs) => {
    let exhausted = 0;
    let rearmed = 0;
    for (const pair of pairs) {
      try {
        const outcome = options.retryOrRearm(pair, Date.now() + 5 * 60 * 1000);
        if (outcome === 'exhausted') exhausted += 1;
        else if (outcome === 'rearmed') rearmed += 1;
      } catch (error) {
        log.error(`[reminder] 重试安排失败：${pair.it.id}`, error?.message ?? error);
      }
    }
    return { exhausted, rearmed };
  };

  const accept = (result) => {
    // 本轮 run 的真实 ID 只有 wake 返回才知道（租约在唤醒内部才领取）；
    // result.runId 优先，直接构造时传的 options.runId 只作为测试/兜底。
    const runId = String(result?.runId ?? options.runId ?? '');
    try {
      // 只认本轮发出的文本：纯表情/图片/语音不算；但带文字的表情、TTS 语音确实把提醒说出来了。
      const sent = (Array.isArray(result?.sent) ? result.sent : [])
        .filter((m) => m && typeof m.text === 'string' && m.text.trim()
          && (m.type == null || ['text', 'face', 'voice'].includes(m.type)));
      const items = batch.map((pair) => ({
        occurrenceId: pair.occurrenceId, id: pair.it.id, text: pair.it.text,
        targetName: pair.it.targetName, createdBy: pair.it.createdBy,
        at: pair.it.at, createdAt: pair.it.createdAt, refAt: pair.it.refAt, repeat: pair.it.repeat
      }));
      const receipts = matchReminderReceipts(items, sent, { now: Date.now() });
      // 把 occurrence ID 写回发送回执本身：后续核对/审计能看到这条文本覆盖了哪些提醒。
      try {
        for (const [occurrenceId, receipt] of receipts) {
          if (!Array.isArray(receipt.reminderOccurrenceIds)) receipt.reminderOccurrenceIds = [];
          if (!receipt.reminderOccurrenceIds.includes(occurrenceId)) receipt.reminderOccurrenceIds.push(occurrenceId);
        }
      } catch { /* 只读回执对象不阻断结算 */ }
      const spoken = batch.filter((pair) => receipts.has(pair.occurrenceId));
      const unspoken = batch.filter((pair) => !receipts.has(pair.occurrenceId));
      for (const pair of spoken) {
        confirmed.add(pair.occurrenceId);
        const receipt = receipts.get(pair.occurrenceId);
        settle(pair, 'sent', {
          deliveredAt: Date.now(),
          receiptMessageId: receipt?.messageId ?? null,
          receiptText: safeSlice(String(receipt?.text || ''), 200)
        });
        try {
          reminders.markFired(pair.it.id, Math.max(Number(now) || 0, Date.now()));
        } catch (error) {
          log.error(`[reminder] 已送达但 markFired 失败：${pair.it.id}`, error?.message ?? error);
        }
      }
      if (spoken.length) {
        log.info(`[reminder] 已确认播报 ${spoken.length}/${batch.length} 条：${chatKey} `
          + `${spoken.map((pair) => String(pair.it.text)).join(' / ')}`);
      }
      if (!unspoken.length) return;

      // 发送结果不确定（outbox unknown/sending）时绝不自动重试：只把未确认的那几条按人工核对语义处理。
      let uncertain = false;
      let queryFailed = false;
      try {
        uncertain = store.listUnknownOperations(chatKey, 100, { includeSending: true })
          .some((op) => (!runId || String(op.runId || '') === runId) && !unknownBefore.has(op.id));
      } catch (error) {
        queryFailed = true;
        log.error('[reminder] 未知发送记录查询失败：', error?.message ?? error);
      }
      if (queryFailed) {
        // 查询失败 ≠ 确认存在 unknown。不能据此把提醒永久停用：只复位 effect，
        // 提醒保持到点，下一轮重新评估（真有 unknown 时会再走下面的分支）。
        for (const pair of unspoken) {
          confirmed.add(pair.occurrenceId);
          settle(pair, 'failed', { reason: 'unknown-query-failed' });
        }
        log.warn(`[reminder] 本轮无法确认外发状态，${unspoken.length} 条提醒留到下一轮：${chatKey}`);
        return;
      }
      if (uncertain) {
        settleUnknown(unspoken);
        log.error(`[reminder] 有未确认的外发，${unspoken.length} 条提醒停止自动重试：${chatKey}`);
        return;
      }

      // 预检没让这一轮真正跑起来（静音/观察/并发/预算等）：没有任何发送，
      // 不能算一次投递失败——否则连续几次预检跳过就把重试次数耗光，提醒被永久停用。
      // effect 复位成 failed 让下一次 begin 能继续，提醒本身保持到点等下一 tick。
      if (!result) {
        for (const pair of unspoken) {
          confirmed.add(pair.occurrenceId);
          settle(pair, 'failed', { reason: 'wake-skipped' });
        }
        log.info(`[reminder] 本轮未真正运行，${unspoken.length} 条提醒留到下一轮：${chatKey}`);
        return;
      }

      // 发送前闸门被拒（禁言/限频/暂停）：确定没发出去，但这不是一次“投递失败”，
      // 不能消耗重试次数 —— 否则禁言四轮后提醒被永久停用，解禁也不会再提醒。
      if (result?.sendBlocked) {
        for (const pair of unspoken) {
          confirmed.add(pair.occurrenceId);
          settle(pair, 'failed', { reason: 'send-blocked' });
          // 模型已经跑过一轮，但发送被禁言/限频挡下；提醒还停在原 at 的话 30 秒后又会
          // 重新唤醒一次。只顺延下一次尝试时间，保留 originalAt 与已发生的失败次数。
          try { reminders.deferAttempt?.(pair.it.id, Date.now() + 5 * 60 * 1000); } catch (error) {
            log.error(`[reminder] 发送被拒后顺延失败：${pair.it.id}`, error?.message ?? error);
          }
        }
        log.warn(`[reminder] 发送被闸门拒绝，${unspoken.length} 条提醒顺延 5 分钟：${chatKey}`);
        return;
      }

      // 本轮确实没确认发出这几条：账本 failed 允许 5 分钟后重试。
      for (const pair of unspoken) {
        confirmed.add(pair.occurrenceId);
        settle(pair, 'failed', { reason: 'no-send' });
      }
      const { exhausted, rearmed } = failAndRetry(unspoken);
      if (exhausted || rearmed) {
        const retried = unspoken.length - exhausted - rearmed;
        log.error(`[reminder] ${exhausted + rearmed} 条连续未确认播报，已停止自动重试`
          + (rearmed ? `（其中 ${rearmed} 条周期提醒已重排下一期）` : '')
          + (retried ? `；另外 ${retried} 条 5 分钟后重试` : '') + `：${chatKey}`);
      } else {
        log.warn(`[reminder] 本轮未确认播报 ${unspoken.length}/${batch.length} 条，5 分钟后重试：${chatKey}`);
      }
    } catch (error) {
      // 收尾本身抛错：只处理尚未结算的条目，已经拿到的发送证据不能改判成 failed。
      log.error('[reminder] 播报结果收尾异常，保留已确认回执：', error?.message ?? error);
      settleUnknown(batch.filter((pair) => !confirmed.has(pair.occurrenceId)), 'settlement-error');
    }
  };

  const reject = (error) => {
    // 唤醒本身抛错：没有任何发送证据，按 failed 处理（允许下一次重试）。
    const pending = batch.filter((pair) => !confirmed.has(pair.occurrenceId));
    for (const pair of pending) {
      confirmed.add(pair.occurrenceId);
      settle(pair, 'failed', { reason: 'wake-error', error: String(error?.message ?? error).slice(0, 200) });
    }
    const { exhausted, rearmed } = failAndRetry(pending);
    const retried = pending.length - exhausted - rearmed;
    log.error(`[reminder] 唤醒出错，`
      + (exhausted ? `${exhausted} 条已停止重试` : '')
      + (exhausted && rearmed ? '，' : '')
      + (rearmed ? `${rearmed} 条周期提醒已重排下一期` : '')
      + ((exhausted || rearmed) && retried ? '，' : '')
      + (retried ? `${retried} 条 5 分钟后重试` : '')
      + ':', error?.message ?? error);
  };

  return { accept, reject, confirmed };
}
