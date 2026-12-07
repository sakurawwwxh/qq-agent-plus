// unknown 超期释放策略：默认关闭；开启后按 run 同步 effect 账本并刷新控制台。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-outbox-policy-'));
process.env.QQ_AGENT_DATA_DIR = dir;
process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 忽略 */ } });

const { updateConfig } = await import('../src/core/config.js');
const { releaseStaleUnknown } = await import('../src/core/outbox-auto-release.js');

test('默认关闭：连 store 都不碰', () => {
  let called = false;
  const out = releaseStaleUnknown({
    store: { autoReleaseStaleUnknown: () => { called = true; return { released: 1 }; } }
  });
  assert.equal(called, false);
  assert.equal(out.released, 0);
});

test('开启后：整 run 释放时同步账本，并通知控制台刷新', () => {
  updateConfig({ outbox: { unknownAutoReleaseDays: 7 } });
  try {
    const calls = [];
    const out = releaseStaleUnknown({
      store: {
        autoReleaseStaleUnknown: (days) => {
          calls.push(['store', days]);
          return {
            released: 1,
            chats: ['group:1'],
            operations: [{ operationId: 'op1', runId: 'run1', remaining: 0 }]
          };
        }
      },
      effects: {
        settle: (...args) => { calls.push(['settle', ...args]); return true; }
      },
      emit: (...args) => calls.push(['emit', ...args])
    });
    assert.equal(out.released, 1);
    assert.deepEqual(calls[0], ['store', 7]);
    assert.equal(calls[1][0], 'settle');
    assert.equal(calls[1][1], 'run1');
    assert.deepEqual(calls[2], ['emit', 'chat-update', 'group:1']);
  } finally {
    updateConfig({ outbox: { unknownAutoReleaseDays: 0 } });
  }
});

test('开启后：账本已有失败分段时，超期释放要同步分段结果且不改判 sent', () => {
  updateConfig({ outbox: { unknownAutoReleaseDays: 7 } });
  try {
    const calls = [];
    const patches = [];
    releaseStaleUnknown({
      store: {
        autoReleaseStaleUnknown: () => ({
          released: 1,
          chats: ['group:1'],
          operations: [{
            operationId: 'guard-op', runId: 'guard-run', chatKey: 'group:1', remaining: 0,
            allSent: false, failedSegments: ['B'], payloadText: 'A', segmentKey: 'segment:digest|0',
            segments: [{ key: 'segment:digest|0', state: 'sent', text: 'A' }]
          }]
        })
      },
      effects: {
        getById: () => ({ state: 'unknown', detail: { failedSegments: ['B'], segmentResults: { 'segment:digest|1': { state: 'failed', text: 'B' } } } }),
        patchDetail: (id, patch) => { patches.push([id, patch]); return true; },
        settle: (...args) => { calls.push(['settle', ...args]); return true; }
      },
      emit: () => {}
    });
    assert.equal(calls.length, 1, '已知失败分段要落成可补发的 failed，不能停在 unknown');
    assert.equal(calls[0][2], 'failed');
    assert.deepEqual(calls[0][3].failedSegments, ['B']);
    assert.deepEqual(patches[0][1].failedSegments, ['B']);
    assert.equal(patches[0][1].segmentResults['segment:digest|0'].state, 'sent');
  } finally {
    updateConfig({ outbox: { unknownAutoReleaseDays: 0 } });
  }
});

test('开启后：两段都按策略放行时清掉旧失败列表并结为 sent', () => {
  updateConfig({ outbox: { unknownAutoReleaseDays: 7 } });
  try {
    const settles = [];
    const patches = [];
    releaseStaleUnknown({
      store: {
        autoReleaseStaleUnknown: () => ({
          released: 1,
          chats: ['group:1'],
          operations: [{
            operationId: 'both-op', runId: 'both-run', chatKey: 'group:1', remaining: 0,
            allSent: true, failedSegments: [], payloadText: 'B', segmentKey: 'segment:digest|1',
            segments: [
              { key: 'segment:digest|0', state: 'sent', text: 'A' },
              { key: 'segment:digest|1', state: 'sent', text: 'B' }
            ]
          }]
        })
      },
      effects: {
        getById: () => ({ state: 'unknown', detail: { failedSegments: ['A', 'B'] } }),
        patchDetail: (id, patch) => { patches.push([id, patch]); return true; },
        settle: (...args) => { settles.push(args); return true; }
      },
      emit: () => {}
    });
    assert.equal(settles[0]?.[1], 'sent');
    assert.deepEqual(patches[0][1].failedSegments, [], '旧失败列表要随分段结果清空');
  } finally {
    updateConfig({ outbox: { unknownAutoReleaseDays: 0 } });
  }
});

test('开启后：账本里有发送前失败的 C，自动释放不能把 C 抹掉', () => {
  updateConfig({ outbox: { unknownAutoReleaseDays: 7 } });
  try {
    const settles = [];
    const patches = [];
    releaseStaleUnknown({
      store: {
        autoReleaseStaleUnknown: () => ({
          released: 1,
          chats: ['group:1'],
          operations: [{
            operationId: 'c-op', runId: 'c-run', chatKey: 'group:1', remaining: 0,
            allSent: false, failedSegments: [], payloadText: 'A', segmentKey: 'segment:digest|0',
            segments: [{ key: 'segment:digest|0', state: 'sent', text: 'A' }]
          }]
        })
      },
      effects: {
        getById: () => ({ state: 'failed', detail: { failedSegments: ['C'] } }),
        patchDetail: (id, patch) => { patches.push([id, patch]); return true; },
        settle: (...args) => { settles.push(args); return true; }
      },
      emit: () => {}
    });
    assert.deepEqual(patches[0][1].failedSegments, ['C']);
    assert.equal(settles[0]?.[1], 'failed');
  } finally {
    updateConfig({ outbox: { unknownAutoReleaseDays: 0 } });
  }
});

test('开启后：正文相同的另一分段失败不能被 sent 覆盖', () => {
  updateConfig({ outbox: { unknownAutoReleaseDays: 7 } });
  try {
    const settles = [];
    const patches = [];
    releaseStaleUnknown({
      store: {
        autoReleaseStaleUnknown: () => ({
          released: 1,
          chats: ['group:1'],
          operations: [{
            operationId: 'same-op', runId: 'same-run', chatKey: 'group:1', remaining: 0,
            allSent: false, failedSegments: [], payloadText: 'same', segmentKey: 'segment:digest|0',
            segments: [{ key: 'segment:digest|0', state: 'sent', text: 'same' }]
          }]
        })
      },
      effects: {
        getById: () => ({
          state: 'failed',
          detail: {
            failedSegments: ['same'],
            failedSegmentMeta: [{ id: 'digest', part: 1 }]
          }
        }),
        patchDetail: (id, patch) => { patches.push([id, patch]); return true; },
        settle: (...args) => { settles.push(args); return true; }
      },
      emit: () => {}
    });
    assert.equal(settles[0]?.[1], 'failed');
    assert.deepEqual(patches[0][1].failedSegments, ['same'], '同文不同分段仍要保留失败');
  } finally {
    updateConfig({ outbox: { unknownAutoReleaseDays: 0 } });
  }
});

test('开启后：已有同文失败段时，账本里另一条同文失败仍按 ID/part 保留', () => {
  updateConfig({ outbox: { unknownAutoReleaseDays: 7 } });
  try {
    const settles = [];
    const patches = [];
    releaseStaleUnknown({
      store: {
        autoReleaseStaleUnknown: () => ({
          released: 1,
          chats: ['group:1'],
          operations: [{
            operationId: 'same-failed-op', runId: 'same-failed-run', chatKey: 'group:1', remaining: 0,
            allSent: false, failedSegments: [], payloadText: 'A', segmentKey: 'segment:digest|0',
            segments: [{ key: 'segment:digest|0', state: 'sent', text: 'A' }]
          }]
        })
      },
      effects: {
        getById: () => ({
          state: 'failed',
          detail: {
            failedSegments: ['same'],
            failedSegmentMeta: [{ id: 'digest', part: 1 }],
            segmentResults: { 'segment:digest|2': { state: 'failed', text: 'same' } }
          }
        }),
        patchDetail: (id, patch) => { patches.push([id, patch]); return true; },
        settle: (...args) => { settles.push(args); return true; }
      },
      emit: () => {}
    });
    assert.equal(settles[0]?.[1], 'failed');
    assert.deepEqual(patches[0][1].failedSegments, ['same', 'same'], '同文不同分段是两条失败，不能按正文合并');
    assert.deepEqual(patches[0][1].failedSegmentMeta, [{ id: 'digest', part: 2 }, { id: 'digest', part: 1 }]);
  } finally {
    updateConfig({ outbox: { unknownAutoReleaseDays: 0 } });
  }
});

test('开启后：每条自动释放写 outbox.auto-release 审计，保留条数与策略天数', () => {
  updateConfig({ outbox: { unknownAutoReleaseDays: 7 } });
  try {
    releaseStaleUnknown({
      store: {
        autoReleaseStaleUnknown: () => ({
          released: 2,
          chats: ['group:1'],
          operations: [
            { operationId: 'op1', runId: 'run1', chatKey: 'group:1', remaining: 0 },
            { operationId: 'op2', runId: 'run1', chatKey: 'group:1', remaining: 1 }
          ]
        })
      },
      effects: {},
      emit: () => {}
    });
    const logDir = path.join(dir, 'audit-log');
    const file = fs.readdirSync(logDir).find((name) => /^audit-\d{6}\.jsonl$/.test(name));
    assert.ok(file, '自动释放必须落审计，不能只留汇总日志');
    const records = fs.readFileSync(path.join(logDir, file), 'utf8').trim().split('\n')
      .map((line) => JSON.parse(line))
      .filter((entry) => entry.action === 'outbox.auto-release' && entry.target === 'group:1'
        && ['op1', 'op2'].includes(entry.after?.operationId));
    assert.equal(records.length, 2, '每个 operation 一条审计');
    assert.equal(records[0].target, 'group:1');
    assert.equal(records[0].after.operationId, 'op1');
    assert.equal(records[0].after.runId, 'run1');
    assert.equal(records[0].after.policyDays, 7);
    assert.equal(records[0].after.remaining, 0);
    assert.equal(records[1].after.operationId, 'op2');
    assert.equal(records[1].after.remaining, 1);
  } finally {
    updateConfig({ outbox: { unknownAutoReleaseDays: 0 } });
  }
});
