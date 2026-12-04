import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-daily-marks-'));
process.env.QQ_AGENT_DATA_DIR = root;
process.on('exit', () => fs.rmSync(root, { recursive: true, force: true }));

const { dailySignedDay, markDailySigned, dailyTodo, saveDailyTodo, reserveDailyTodo, releaseDailyTodo, resetDailyMarks } =
  await import('../src/tools/daily-marks.js');
const { todayKey } = await import('../src/core/util.js');

test('跨上海自然日后内存与文件都按新的一天重置', (t) => {
  resetDailyMarks();
  const day1 = todayKey();
  const nextDayAt = Date.now() + 24 * 60 * 60 * 1000;
  markDailySigned('group:1', day1);
  saveDailyTodo('group:1', { day: day1, mids: ['m1'], count: 1 });
  assert.equal(dailySignedDay('group:1'), day1);
  assert.equal(dailyTodo('group:1')?.count, 1);

  t.mock.timers.enable({ apis: ['Date'], now: nextDayAt });
  try {
    assert.equal(dailySignedDay('group:1'), '', '第二天不能沿用昨天的签到去重');
    assert.equal(dailyTodo('group:1'), null, '第二天的待办上限不能沿用昨天的记录');
  } finally {
    t.mock.timers.reset();
    resetDailyMarks();
  }
});

test('待办占位按 mid 释放：失败一条不能清掉同群其它并发占位', () => {
  resetDailyMarks();
  assert.equal(reserveDailyTodo('group:9', 'm1', 3).ok, true);
  assert.equal(reserveDailyTodo('group:9', 'm2', 3).ok, true);
  assert.deepEqual([...dailyTodo('group:9').mids].sort(), ['m1', 'm2']);
  assert.equal(dailyTodo('group:9').count, 2);
  assert.equal(releaseDailyTodo('group:9', 'm1'), true);
  assert.deepEqual([...dailyTodo('group:9').mids], ['m2']);
  assert.equal(dailyTodo('group:9').count, 1);
  assert.equal(releaseDailyTodo('group:9', 'm2'), true);
  assert.equal(dailyTodo('group:9'), null);
  resetDailyMarks();
});

test('文件存在但 JSON 损坏：读取/占位全部拒绝，不能当成当天空记录', () => {
  resetDailyMarks();
  fs.writeFileSync(path.join(root, 'daily-marks.json'), '{"day":"broken"');
  try {
    assert.throws(() => dailySignedDay('group:1'), /每日去重状态损坏/);
    assert.throws(() => dailyTodo('group:1'), /每日去重状态损坏/);
    assert.throws(() => reserveDailyTodo('group:1', 'm1', 3), /每日去重状态损坏/);
  } finally {
    resetDailyMarks();
  }
});

test('文件是合法 JSON 但 day/内部记录损坏：不能折成空记录继续占位', () => {
  const day = todayKey();
  const file = path.join(root, 'daily-marks.json');
  const cases = [
    { day: undefined, signed: {}, todo: {}, message: /day 字段/ },
    { day, signed: {}, todo: { 'group:1': { day, mids: null, count: 1 } }, message: /mids 不是数组/ },
    { day, signed: {}, todo: { 'group:1': { day, mids: ['m1'], count: 'oops' } }, message: /count 不是非负整数/ },
    { day, signed: {}, todo: { 'group:1': { day, mids: ['m1'], count: 2 } }, message: /count 与 mids/ },
    { day, signed: { 'group:1': 'not-a-day' }, todo: {}, message: /signed\.group:1/ }
  ];
  try {
    for (const entry of cases) {
      resetDailyMarks();
      fs.writeFileSync(file, JSON.stringify(entry));
      assert.throws(() => reserveDailyTodo('group:1', 'm1', 3), entry.message);
    }
  } finally {
    resetDailyMarks();
  }
});
