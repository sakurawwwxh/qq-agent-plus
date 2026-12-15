import assert from 'node:assert/strict';
import test from 'node:test';
import { buildReminderNote, reminderSpoken } from '../src/core/reminders.js';

test('同文提醒按目标人区分：只播报张三不能结清李四', () => {
  const now = Date.now();
  const zhang = { text: '喝水', targetName: '张三', createdAt: now, at: now };
  const li = { text: '喝水', targetName: '李四', createdAt: now, at: now };
  const sent = ['王五让我提醒张三喝水'];
  assert.equal(reminderSpoken(zhang, sent, { now }), true);
  assert.equal(reminderSpoken(li, sent, { now }), false);
  assert.equal(reminderSpoken(li, ['王五让我提醒李四喝水'], { now }), true);
});

test('否定句不能结清肯定提醒，“别忘了”仍算肯定播报', () => {
  const now = Date.now();
  const item = { text: '周一开会', createdAt: now, at: now };
  assert.equal(reminderSpoken(item, ['周一不用开会'], { now }), false);
  assert.equal(reminderSpoken(item, ['周一不开会'], { now }), false);
  assert.equal(reminderSpoken({ ...item, text: '喝水' }, ['别忘了喝水'], { now }), true);
  assert.equal(reminderSpoken({ ...item, text: '喝水' }, ['别忘记喝水'], { now }), true);
});

test('混合肯定/否定提醒原样复述仍算播报', () => {
  const now = Date.now();
  const item = { text: '早点睡，别熬夜', createdAt: now, at: now };
  assert.equal(reminderSpoken(item, ['早点睡，别熬夜'], { now }), true);
  assert.equal(reminderSpoken(item, ['今晚不用早点睡'], { now }), false);
});


test('周期提醒 note 使用 repeat.tz，不用默认上海时区', () => {
  const at = Date.parse('2026-12-12T14:00:00Z'); // 纽约 09:00，上海 22:00
  const note = buildReminderNote([{
    text: '喝水', at, repeat: { tz: 'America/New_York' }
  }], { now: at });
  assert.match(note, /12月12日 09:00/);
});

test('提醒目标必须在“提醒”之后，且支持带括号的称呼', () => {
  const now = Date.now();
  const item = { text: '喝水', targetName: '张三（群主）', createdBy: '李四', createdAt: now, at: now };
  assert.equal(reminderSpoken(item, ['李四让你提醒张三喝水'], { now }), true);
  const cross = { text: '喝水', targetName: '张三', createdBy: '李四', createdAt: now, at: now };
  assert.equal(reminderSpoken(cross, ['张三让你提醒李四喝水'], { now }), false,
    '张三只是 createdBy，不是本条的目标人');
});

test('混合提醒的自然改写仍能结清', () => {
  const now = Date.now();
  const item = { text: '早点睡，别熬夜', createdAt: now, at: now };
  assert.equal(reminderSpoken(item, ['早点休息，别熬夜'], { now }), true);
  assert.equal(reminderSpoken(item, ['不要熬夜，早点休息'], { now }), true);
});

test('一条消息覆盖多个 target，或目标在句首，也要正确结清', () => {
  const now = Date.now();
  const sent = ['张三让我提醒李四喝水，王五让我提醒赵六吃饭'];
  assert.equal(reminderSpoken({ text: '喝水', targetName: '李四', createdAt: now, at: now }, sent, { now }), true);
  assert.equal(reminderSpoken({ text: '吃饭', targetName: '赵六', createdAt: now, at: now }, sent, { now }), true);
  assert.equal(reminderSpoken({ text: '喝水', targetName: '张三', createdAt: now, at: now }, sent, { now }), false);
  assert.equal(reminderSpoken({ text: '喝水', targetName: '李四', createdAt: now, at: now }, ['李四，提醒你喝水'], { now }), true);
});
