import assert from 'node:assert/strict';
import test from 'node:test';
import { createReminderSettlement } from '../src/core/reminder-settlement.js';

function harness({ unknownThrows = false, unknownOps = [], runId = '' } = {}) {
  const effects = [];
  const fired = [];
  const failed = [];
  const retried = [];
  const deferred = [];
  const batch = [
    { occurrenceId: 'occ-a', effectId: 'effect-a', it: { id: 'a', text: '下午三点开会' } },
    { occurrenceId: 'occ-b', effectId: 'effect-b', it: { id: 'b', text: '下午三点喝水' } }
  ];
  const settlement = createReminderSettlement({
    batch,
    effects: { settle: (id, state, detail) => effects.push({ id, state, detail }) },
    reminders: {
      markFired: (id) => fired.push(id),
      failDelivery: (id, reason) => failed.push({ id, reason }),
      deferTo: (id, at) => deferred.push({ id, at, kind: 'defer' }),
      deferAttempt: (id, at) => deferred.push({ id, at, kind: 'attempt' })
    },
    store: {
      listUnknownOperations: () => {
        if (unknownThrows) throw new Error('db unavailable');
        return unknownOps;
      }
    },
    unknownBefore: new Set(),
    retryOrRearm: (pair) => { retried.push(pair.it.id); return 'retry'; },
    now: 1_000_000,
    chatKey: 'group:1',
    runId,
    log: { info() {}, warn() {}, error() {} }
  });
  return { effects, fired, failed, retried, deferred, settlement };
}

test('提醒回执按 occurrence ID 绑定：说错的那条不能结清，回执带明确 ID', () => {
  const h = harness();
  const wrongTime = { text: '下午两点开会', messageId: 'm1' };
  const right = { text: '下午三点喝水', messageId: 'm2' };
  h.settlement.accept({ sent: [wrongTime, right] });
  assert.deepEqual(h.effects.map((row) => [row.id, row.state]), [
    ['effect-b', 'sent'], ['effect-a', 'failed']
  ]);
  assert.equal(h.effects[0].detail.receiptMessageId, 'm2');
  assert.equal(h.effects[0].detail.receiptText, '下午三点喝水');
  assert.deepEqual(right.reminderOccurrenceIds, ['occ-b']);
  assert.equal(wrongTime.reminderOccurrenceIds, undefined);
  assert.deepEqual(h.fired, ['b']);
  assert.equal(h.failed.length, 0);
  assert.deepEqual(h.retried, ['a']);
});

test('未知发送记录查询失败时只复位未确认条目，不把提醒永久停用', () => {
  const h = harness({ unknownThrows: true });
  const message = { text: '下午三点喝水', messageId: 'm2' };
  h.settlement.accept({ sent: [message] });
  assert.deepEqual(h.effects.map((row) => [row.id, row.state]), [
    ['effect-b', 'sent'], ['effect-a', 'failed']
  ]);
  assert.equal(h.effects[0].detail.receiptMessageId, 'm2');
  assert.deepEqual(h.fired, ['b']);
  assert.equal(h.failed.length, 0, '查询失败不等于确认 unknown，不能 failDelivery');
  assert.equal(h.retried.length, 0, '也不算一次投递尝试');
});

test('带文字的表情和 TTS 语音也是有效回执，不能导致重复提醒', () => {
  for (const type of ['face', 'voice']) {
    const h = harness();
    h.settlement.accept({ sent: [{ type, text: '下午三点喝水', messageId: `m-${type}` }] });
    assert.deepEqual(h.effects.map((row) => [row.id, row.state]), [
      ['effect-b', 'sent'], ['effect-a', 'failed']
    ], `${type} 说出的提醒要结清`);
    assert.deepEqual(h.fired, ['b']);
  }
});

test('同会话其它 run 的 unknown 不能把本轮提醒判成不确定', () => {
  const h = harness({ runId: 'run-mine', unknownOps: [{ id: 'other-op', runId: 'other-run' }] });
  h.settlement.accept({ sent: [] });
  assert.deepEqual(h.effects.map((row) => [row.id, row.state]), [
    ['effect-a', 'failed'], ['effect-b', 'failed']
  ], '别的发送未知时，本轮提醒仍应走 5 分钟后重试');
  assert.deepEqual(h.retried, ['a', 'b']);
  assert.equal(h.failed.length, 0, '不能把本轮提醒永久停掉');
});

test('预检没跑起来（false/undefined）不算投递失败，不消耗重试次数', () => {
  for (const result of [false, undefined]) {
    const h = harness();
    h.settlement.accept(result);
    assert.deepEqual(h.effects.map((row) => [row.id, row.state]), [
      ['effect-a', 'failed'], ['effect-b', 'failed']
    ], 'effect 要复位成可重试，不能停在 planned');
    assert.deepEqual(h.retried, [], '预检跳过不是一次投递尝试');
    assert.equal(h.failed.length, 0, '不能触发连续失败停用');
  }
});

test('禁言/限频挡下发送（sendBlocked）也不算投递失败', () => {
  const h = harness();
  h.settlement.accept({ sent: [], sendBlocked: true });
  assert.deepEqual(h.effects.map((row) => [row.id, row.state]), [
    ['effect-a', 'failed'], ['effect-b', 'failed']
  ]);
  assert.deepEqual(h.retried, []);
  assert.equal(h.failed.length, 0, '解禁后还要继续提醒，不能停用');
  assert.deepEqual(h.deferred.map((x) => [x.id, x.kind]), [['a', 'attempt'], ['b', 'attempt']], '只顺延尝试时间');
});
