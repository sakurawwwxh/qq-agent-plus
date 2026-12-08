// 控制台 unknown 路由：批量核对的范围校验、逐条审计、effect 账本同步。
// store 行为在 store.test.mjs 里测；这里只锚路由层容易回归的编排。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerOutboxRoutes } from '../src/console/routes/outbox.js';
import { clearAdminServices, setAdminServices } from '../src/admin/index.js';

function harness(body, { singleResult = null, effectCurrent = null } = {}) {
  const routes = [];
  const calls = { list: [], reconcile: [], single: [], audit: [], emit: [] };
  const store = {
    listUnknownOperations: (...args) => { calls.list.push(args); return [{ id: 'op1' }]; },
    unknownSummary: () => ({ total: 1, oldestAgeMs: 3_600_000 }),
    reconcileUnknownRows: (options) => {
      calls.reconcile.push(options);
      return {
        reconciled: 1,
        remaining: 0,
        operations: [{ operationId: 'op1', runId: 'run1', chatKey: 'group:1', result: 'sent', remaining: 0 }]
      };
    },
    reconcileUnknownOperation: (...args) => { calls.single.push(args); return singleResult; }
  };
  const effectCalls = { settle: [], resolve: [], patch: [] };
  let currentEffect = effectCurrent;
  const effects = {
    settle: (...args) => { effectCalls.settle.push(args); return true; },
    resolve: (...args) => { effectCalls.resolve.push(args); return true; },
    getById: () => currentEffect,
    patchDetail: (id, patch) => {
      effectCalls.patch.push([id, patch]);
      currentEffect = { ...(currentEffect || {}), detail: { ...(currentEffect?.detail || {}), ...(patch || {}) } };
      return true;
    }
  };
  const router = { add: (method, pattern, handler) => routes.push({ method, pattern, handler }) };
  registerOutboxRoutes(router, {
    json: (res, status, payload) => { res.status = status; res.payload = payload; },
    readBody: async () => body,
    store,
    effects,
    auditWrite: (...args) => calls.audit.push(args),
    emit: (...args) => calls.emit.push(args)
  });
  const invoke = async (method, pathname) => {
    const pathOnly = pathname.split('?')[0];
    const route = routes.find((item) => item.method === method && item.pattern.test(pathOnly));
    assert.ok(route, `缺少路由 ${method} ${pathname}`);
    const res = {};
    const match = pathOnly.match(route.pattern);
    await route.handler({}, res, match, new URL(`http://127.0.0.1${pathname}`));
    return res;
  };
  return { calls, effectCalls, invoke };
}

test('批量核对：没有 ids/olderThanDays/all 一律拒绝，不能误清整个会话', async () => {
  const { calls, invoke } = harness({ result: 'sent', confirm: true });
  const res = await invoke('POST', '/api/chats/group_1/unknown-operations/reconcile');
  assert.equal(res.status, 409);
  assert.equal(calls.reconcile.length, 0, '范围不明确的请求不能落到 store');
});

test('批量核对：按选中 id 执行，逐条写审计并同步 effect 账本', async () => {
  const { calls, invoke } = harness({ result: 'sent', confirm: true, ids: ['op1'] });
  const res = await invoke('POST', '/api/chats/group_1/unknown-operations/reconcile');
  assert.equal(res.status, 200);
  assert.equal(res.payload.reconciled, 1);
  assert.deepEqual(calls.reconcile[0], {
    chatKey: 'group:1', ids: ['op1'], result: 'sent', before: 0, limit: 500
  });
  assert.equal(calls.audit.length, 1, '每条核对结果都要留审计');
  assert.equal(calls.audit[0][0], 'outbox.reconcile');
  assert.equal(calls.audit[0][2].after.batch, true);
  assert.deepEqual(calls.emit[0], ['chat-update', 'group:1']);
});

test('批量核对：同步回写管理员发送动作的目标结果', async () => {
  const seen = [];
  setAdminServices({ reconcileEffect: (input) => { seen.push(input); return true; } });
  try {
    const { invoke } = harness({ result: 'sent', confirm: true, ids: ['op1'] });
    const res = await invoke('POST', '/api/chats/group_1/unknown-operations/reconcile');
    assert.equal(res.status, 200);
    assert.deepEqual(seen, [{ runId: 'run1', result: 'sent', messageId: undefined, chatKey: 'group:1' }]);
  } finally {
    clearAdminServices();
  }
});

test('多段核对：只要有一段失败，账本记 failed 并保留失败分段', async () => {
  const { invoke, effectCalls } = harness({ result: 'sent', confirm: true }, {
    singleResult: {
      operationId: 'op1', runId: 'run1', chatKey: 'group:1', result: 'sent',
      remaining: 0, allSent: false, failedSegments: ['two'], payloadText: 'one',
      segmentKey: 'segment:digest|0',
      segments: [
        { key: 'segment:digest|0', state: 'sent', text: 'one' },
        { key: 'segment:digest|1', state: 'failed', text: 'two' }
      ]
    }
  });
  const res = await invoke('POST', '/api/chats/group_1/unknown-operations/op1/reconcile');
  assert.equal(res.status, 200);
  assert.equal(effectCalls.settle.length, 1);
  assert.equal(effectCalls.settle[0][0], 'run1');
  assert.equal(effectCalls.settle[0][1], 'failed', '最后核对的是已发段也不能把整份记 sent');
  assert.deepEqual(effectCalls.settle[0][2].failedSegments, ['two']);
  assert.deepEqual(effectCalls.settle[0][2].failedSegmentMeta, [{ id: 'digest', part: 1 }]);
});

test('多段核对：还有未知分段时，也要先持久化当前分段结果', async () => {
  const { invoke, effectCalls } = harness({ result: 'failed', confirm: true }, {
    singleResult: {
      operationId: 'op1', runId: 'run1', chatKey: 'group:1', result: 'failed',
      remaining: 1, allSent: false, failedSegments: ['two'], payloadText: 'two',
      segmentKey: 'segment:digest|1',
      segments: [{ key: 'segment:digest|1', state: 'failed', text: 'two' }]
    }
  });
  await invoke('POST', '/api/chats/group_1/unknown-operations/op1/reconcile');
  assert.deepEqual(effectCalls.patch[0][1].failedSegments, ['two']);
  assert.deepEqual(effectCalls.patch[0][1].failedSegmentMeta, [{ id: 'digest', part: 1 }]);
  assert.equal(effectCalls.settle.length, 0, '整份还没核对完，不能提前结算');
});

test('多段核对：账本已确认有失败分段时，不能改判 sent', async () => {
  const { invoke, effectCalls } = harness({ result: 'sent', confirm: true }, {
    singleResult: {
      operationId: 'op1', runId: 'run1', chatKey: 'group:1', result: 'sent',
      remaining: 0, allSent: true, failedSegments: [],
      segmentKey: 'segment:digest|0',
      segments: [{ key: 'segment:digest|0', state: 'sent', text: 'one' }]
    },
    effectCurrent: { state: 'failed', detail: { failedSegments: ['two'] } }
  });
  await invoke('POST', '/api/chats/group_1/unknown-operations/op1/reconcile');
  assert.equal(effectCalls.settle.some((call) => call[1] === 'sent'), false,
    '历史失败分段还在账本里时不能把整份日报改判 sent');
});

test('多段核对：补发超时后人工确认已收到，unknown 账本可以改判 sent', async () => {
  const { invoke, effectCalls } = harness({ result: 'sent', confirm: true }, {
    singleResult: {
      operationId: 'op1', runId: 'run1', chatKey: 'group:1', result: 'sent',
      remaining: 0, allSent: true, failedSegments: [], payloadText: 'two',
      segmentKey: 'segment:digest|1',
      segments: [{ key: 'segment:digest|1', state: 'sent', text: 'two' }]
    },
    effectCurrent: { state: 'unknown', detail: { failedSegments: ['two'] } }
  });
  await invoke('POST', '/api/chats/group_1/unknown-operations/op1/reconcile');
  assert.equal(effectCalls.settle[0]?.[1], 'sent');
});

test('多段核对：确认失败分段已收到后，failed 账本也能纠正为 sent', async () => {
  const { invoke, effectCalls } = harness({ result: 'sent', confirm: true }, {
    singleResult: {
      operationId: 'op1', runId: 'run1', chatKey: 'group:1', result: 'sent',
      remaining: 0, allSent: true, failedSegments: [], payloadText: 'two',
      segmentKey: 'segment:digest|1',
      segments: [{ key: 'segment:digest|1', state: 'sent', text: 'two' }]
    },
    effectCurrent: { state: 'failed', detail: { failedSegments: ['two'] } }
  });
  await invoke('POST', '/api/chats/group_1/unknown-operations/op1/reconcile');
  assert.deepEqual(effectCalls.patch[0][1].failedSegments, []);
  assert.equal(effectCalls.patch[0][1].segmentResults['segment:digest|1'].state, 'sent');
  assert.equal(effectCalls.settle[0]?.[1], 'sent');
});

test('多段核对：同文不同编号的失败段不能被本次核对按正文抹掉', async () => {
  const { invoke, effectCalls } = harness({ result: 'sent', confirm: true }, {
    singleResult: {
      operationId: 'op-same', runId: 'run1', chatKey: 'group:1', result: 'sent',
      remaining: 0, allSent: false, failedSegments: ['same'], payloadText: 'same',
      segmentKey: 'segment:digest|0',
      segments: [{ key: 'segment:digest|0', state: 'sent', text: 'same' }]
    },
    effectCurrent: {
      state: 'unknown',
      detail: {
        failedSegments: ['same', 'same'],
        failedSegmentMeta: [{ id: 'digest', part: 0 }, { id: 'digest', part: 1 }]
      }
    }
  });
  await invoke('POST', '/api/chats/group_1/unknown-operations/op-same/reconcile');
  assert.equal(effectCalls.settle[0]?.[1], 'failed', 'B 段还没确认，整份不能判 sent');
  assert.deepEqual(effectCalls.patch[0][1].failedSegments, ['same']);
  assert.deepEqual(effectCalls.patch[0][1].failedSegmentMeta, [{ id: 'digest', part: 1 }]);
});

test('旧账本同文无 ID：一条确认回执只能抵消一条记录，不能整批结 sent', async () => {
  const { invoke, effectCalls } = harness({ result: 'sent', confirm: true }, {
    singleResult: {
      operationId: 'op-legacy-same', runId: 'run1', chatKey: 'group:1', result: 'sent',
      remaining: 0, allSent: false, failedSegments: ['SAME'], payloadText: 'SAME',
      segmentKey: 'row:new-1',
      segments: [{ key: 'row:new-1', state: 'sent', text: 'SAME' }]
    },
    effectCurrent: { state: 'unknown', detail: { failedSegments: ['SAME', 'SAME'] } }
  });
  await invoke('POST', '/api/chats/group_1/unknown-operations/op-legacy-same/reconcile');
  assert.equal(effectCalls.settle[0]?.[1], 'failed', '第二段同文旧记录没有送达凭据，整批不能结 sent');
  assert.deepEqual(effectCalls.patch[0][1].failedSegments, ['SAME']);
  assert.deepEqual(effectCalls.patch[0][1].failedSegmentMeta, [{ id: '', part: 0 }]);
});

test('旧账本同文无 ID：两次确认各抵消一条，最后能正常结 sent', async () => {
  const { invoke, effectCalls } = harness({ result: 'sent', confirm: true }, {
    singleResult: {
      operationId: 'op-legacy-same-2', runId: 'run1', chatKey: 'group:1', result: 'sent',
      remaining: 0, allSent: false, failedSegments: ['SAME'], payloadText: 'SAME',
      segmentKey: 'row:new-1',
      segments: [{ key: 'row:new-1', state: 'sent', text: 'SAME' }]
    },
    effectCurrent: { state: 'unknown', detail: { failedSegments: ['SAME', 'SAME'] } }
  });
  await invoke('POST', '/api/chats/group_1/unknown-operations/op-legacy-same-2/reconcile');
  assert.equal(effectCalls.settle[0]?.[1], 'failed');
  await invoke('POST', '/api/chats/group_1/unknown-operations/op-legacy-same-2/reconcile');
  assert.equal(effectCalls.settle.at(-1)?.[1], 'sent', '第二条也确认后不能留下合成失败键');
  assert.deepEqual(effectCalls.patch.at(-1)[1].failedSegments, []);
});

test('多段核对：两段都确认收到后账本结为 sent，且失败分段清空', async () => {
  const { invoke, effectCalls } = harness({ result: 'sent', confirm: true }, {
    singleResult: {
      operationId: 'op1', runId: 'run1', chatKey: 'group:1', result: 'sent',
      remaining: 0, allSent: true, failedSegments: [], payloadText: 'two',
      segmentKey: 'segment:digest|1',
      segments: [
        { key: 'segment:digest|0', state: 'sent', text: 'one' },
        { key: 'segment:digest|1', state: 'sent', text: 'two' }
      ]
    },
    effectCurrent: { state: 'failed', detail: { failedSegments: ['one', 'two'] } }
  });
  await invoke('POST', '/api/chats/group_1/unknown-operations/op1/reconcile');
  assert.deepEqual(effectCalls.patch[0][1].failedSegments, []);
  assert.equal(effectCalls.settle[0]?.[1], 'sent');
});

test('新旧格式同文：新记录已发送不能抹掉另一条旧记录失败', async () => {
  const { invoke, effectCalls } = harness({ result: 'sent', confirm: true }, {
    singleResult: {
      operationId: 'op-new', runId: 'run1', chatKey: 'group:1', result: 'sent',
      remaining: 0, allSent: false, failedSegments: ['same'], payloadText: 'same',
      segmentKey: 'segment:digest|0',
      segments: [
        { key: 'row:old-1', state: 'failed', text: 'same' },
        { key: 'segment:digest|0', state: 'sent', text: 'same' }
      ]
    }
  });
  await invoke('POST', '/api/chats/group_1/unknown-operations/op-new/reconcile');
  assert.equal(effectCalls.settle[0]?.[1], 'failed', '同文不是同一分段的证据');
  assert.deepEqual(effectCalls.settle[0]?.[2].failedSegments, ['same']);
});

test('列表：olderThanDays 转成毫秒过滤，并返回会话摘要', async () => {
  const { calls, invoke } = harness({});
  const res = await invoke('GET', '/api/chats/group_1/unknown-operations?olderThanDays=2&limit=50');
  assert.equal(res.status, 200);
  assert.equal(res.payload.summary.total, 1);
  const args = calls.list[0];
  assert.equal(args[1], 50);
  assert.equal(args[2].olderThanMs, 2 * 86_400_000);
});

test('单条核对：不属于 URL 会话的记录按 404 处理', async () => {
  const { invoke } = harness({ result: 'sent', confirm: true });
  const res = await invoke('POST', '/api/chats/group_2/unknown-operations/op1/reconcile');
  assert.equal(res.status, 404, 'store 返回 null/其他会话时不能假装成功');
});

test('单条核对：把 URL 会话作为 chatKey 传给 store，store 返回别的会话时仍 404', async () => {
  const ok = harness({ result: 'sent', confirm: true }, {
    singleResult: { operationId: 'op1', runId: 'run1', chatKey: 'group:1', result: 'sent', remaining: 0 }
  });
  const res = await ok.invoke('POST', '/api/chats/group_1/unknown-operations/op1/reconcile');
  assert.equal(res.status, 200);
  assert.deepEqual(ok.calls.single[0], ['op1', 'sent', 'group:1']);
  assert.deepEqual(ok.calls.emit[0], ['chat-update', 'group:1']);

  const wrong = harness({ result: 'sent', confirm: true }, {
    singleResult: { operationId: 'op1', runId: 'run1', chatKey: 'group:2', result: 'sent', remaining: 0 }
  });
  const denied = await wrong.invoke('POST', '/api/chats/group_1/unknown-operations/op1/reconcile');
  assert.equal(denied.status, 404);
  assert.equal(wrong.calls.audit.length, 0, '未通过的核对不能留成功审计');
});

test('olderThanDays 非有限数字（Infinity/NaN）在列表与批量核对都按 400 拒绝', async () => {
  const list = harness({});
  assert.equal((await list.invoke('GET', '/api/chats/group_1/unknown-operations?olderThanDays=Infinity')).status, 400);
  assert.equal((await list.invoke('GET', '/api/chats/group_1/unknown-operations?olderThanDays=abc')).status, 400);
  assert.equal((await list.invoke('GET', '/api/chats/group_1/unknown-operations?olderThanDays=3651')).status, 400);
  assert.equal(list.calls.list.length, 0, '非法范围不能落到 store');

  const batch = harness({ result: 'sent', confirm: true, all: true, olderThanDays: Infinity });
  assert.equal((await batch.invoke('POST', '/api/chats/group_1/unknown-operations/reconcile')).status, 400);
  assert.equal(batch.calls.reconcile.length, 0);
});
