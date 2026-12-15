// 群日报（group-digest）门禁：读消息与调模型**之前**就该挡住观察模式/白名单外的群。
// 原来只在最后 sendTextBatch 时才被 access 挡 —— 于是每天照样读 400 条消息 + 调一次模型
// 才被拒（白花钱，还把群消息送出了网）。2026-10-03 全量审查。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-group-digest-'));
process.env.QQ_AGENT_DATA_DIR = root;
process.on('exit', () => fs.rmSync(root, { recursive: true, force: true }));

const { GroupDigestManager } = await import('../src/features/group-digest.js');
const { updateConfig, DEFAULT_CONFIG } = await import('../src/core/config.js');
const { todayKey } = await import('../src/core/util.js');
const { ChatStore } = await import('../src/core/store.js');
const { EffectLedger } = await import('../src/core/effects.js');

function fixture({ mode = 'active', allow = ['1'], sender = null, platform = null, persona = null, effects = null, now = null, rows: rowsOverride = null, storeExtras = null, store: storeOverride = null } = {}) {
  const rows = rowsOverride ?? Array.from({ length: 20 }, (_, i) => ({
    mid: `m${i}`, ts: Date.now() - 60_000, self: false,
    sender: { uin: 100 + i, nickname: `群友${i}` }, text: `第 ${i} 条消息`
  }));
  const stats = { modelCalls: 0, sent: 0 };
  const manager = new GroupDigestManager({
    store: storeOverride ?? { recent: () => rows, listChats: () => ['group:1'], hasUncertainEffects: () => false, ...(storeExtras || {}) },
    sender: sender ?? { sendTextBatch: async () => { stats.sent += 1; return { sent: [] }; } },
    effects,
    ...(now ? { now } : {})
  });
  updateConfig({
    ...DEFAULT_CONFIG,
    runtime: { ...DEFAULT_CONFIG.runtime, mode },
    allow: { groups: allow },
    platform: { ...DEFAULT_CONFIG.platform, ...(platform ?? {}) },
    persona: { ...DEFAULT_CONFIG.persona, ...(persona ?? {}) },
    groupDigest: { ...DEFAULT_CONFIG.groupDigest, enabled: true, chats: ['group:1'] }
  });
  // 群日报用 llm.chatCompletion（全局 fetch）→ 用 fetch 桩数调用次数
  globalThis.fetch = async () => {
    stats.modelCalls += 1;
    return Response.json({ choices: [{ message: { content: '群里在聊啥' } }], usage: { total_tokens: 5 } });
  };
  return { manager, stats };
}

test('观察模式：群日报不调模型也不发', async () => {
  const f = fixture({ mode: 'observe' });
  await f.manager.runOnce();
  assert.equal(f.stats.modelCalls, 0, '观察模式不该花钱');
  assert.equal(f.stats.sent, 0);
});

test('白名单之外的群：群日报不调模型', async () => {
  const f = fixture({ mode: 'active', allow: ['999'] });
  await f.manager.runOnce();
  assert.equal(f.stats.modelCalls, 0, '不在白名单的群不该花钱（门禁要放在调模型之前）');
});

test('正常放行时仍会调模型并发送（门禁没把功能打死）', async () => {
  const f = fixture({ mode: 'active', allow: ['1'] });
  await f.manager.runOnce();
  assert.equal(f.stats.modelCalls, 1, '白名单 + active 模式要照常跑');
  assert.equal(f.stats.sent, 1);
});

test('日报卡片：forwardCards 开（默认）→ 发合并转发卡片（带群内昵称），不再发纯文本', async () => {
  const cards = [];
  const texts = [];
  const f = fixture({
    persona: { selfNickname: '犊子' },
    sender: {
      sendForwardCard: async (chatKey, nodes, options) => { cards.push({ chatKey, nodes, options }); return { message_id: 7 }; },
      sendTextBatch: async (chatKey, messages) => { texts.push({ chatKey, messages }); return { sent: [] }; }
    }
  });
  const out = await f.manager.runOnce();
  assert.equal(cards.length, 1, '默认要发卡片');
  assert.equal(texts.length, 0, '发了卡片就不该再发文本（否则群里两条日报）');
  assert.deepEqual(cards[0].nodes, [{
    type: 'node',
    data: { nickname: '犊子', content: [{ type: 'text', data: { text: '群里在聊啥' } }] }
  }]);
  assert.equal(cards[0].chatKey, 'group:1');
  assert.equal(out.results[0].asCard, true);
});

test('日报卡片：开关关掉 / 老 sender 没有 sendForwardCard → 回落纯文本', async () => {
  // ① 控制台「平台能力」里关掉 forwardCards
  const texts = [];
  const f1 = fixture({
    platform: { forwardCards: false },
    sender: {
      sendForwardCard: async () => { throw new Error('关了开关还走卡片 = 回归'); },
      sendTextBatch: async (chatKey, messages) => { texts.push({ chatKey, messages }); return { sent: [] }; }
    }
  });
  const out1 = await f1.manager.runOnce();
  assert.equal(texts.length, 1, '关掉开关要回到纯文本');
  assert.deepEqual(texts[0].messages, ['群里在聊啥']);
  assert.equal(out1.results[0].asCard, false);

  // ② sender 没有 sendForwardCard 能力（老接线/降级场景）也要能跑
  const texts2 = [];
  const f2 = fixture({
    sender: { sendTextBatch: async (chatKey, messages) => { texts2.push({ chatKey, messages }); return { sent: [] }; } }
  });
  const out2 = await f2.manager.runOnce();
  assert.deepEqual(texts2[0].messages, ['群里在聊啥'], '没有卡片能力就回落文本，不能抛错');
  assert.equal(out2.results[0].asCard, false, 'asCard 要如实报"没走卡片"（2026-10-07 复审 P3）');
});

test('观察模式挡下的群不记当日完成，恢复后可以补跑', async () => {
  // 同一文件的用例共享 DATA_DIR；先清掉前面用例写下的"今天已跑过"
  fs.rmSync(path.join(root, 'group-digest-state.json'), { force: true });
  const f = fixture({ mode: 'observe' });
  await f.manager.runOnce();
  const stateFile = path.join(root, 'group-digest-state.json');
  const state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : null;
  assert.equal(state?.doneChats?.includes('group:1') || false, false, '被挡下的群不能记完成');

  updateConfig({
    ...DEFAULT_CONFIG,
    runtime: { ...DEFAULT_CONFIG.runtime, mode: 'active' },
    allow: { groups: ['1'] },
    groupDigest: { ...DEFAULT_CONFIG.groupDigest, enabled: true, chats: ['group:1'] }
  });
  await f.manager.runOnce({ skipDone: true });
  assert.equal(f.stats.sent, 1, '恢复 active 后应补发，而不是被 already-sent-today 跳过');
});

test('发送前被暂停挡下：自动路径不记完成，安排补跑', async () => {
  const stateFile = path.join(root, 'group-digest-state.json');
  fs.rmSync(stateFile, { force: true });
  const store = new ChatStore(0, { dataDir: fs.mkdtempSync(path.join(root, 'ledger-preflight-')) });
  let f;
  try {
    const ledger = new EffectLedger(store.db);
    const sender = {
      sendTextBatch: async () => {
        throw Object.assign(new Error('Send blocked: observe/paused mode or chat not allowed'), {
          code: 'SEND_BLOCKED', beforeWrite: true
        });
      }
    };
    f = fixture({ effects: ledger, sender });
    const out = await f.manager.runOnce({ skipDone: true });
    assert.equal(out.results[0].ok, false);
    const state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : null;
    assert.equal((state?.doneChats || []).includes('group:1'), false, '确定没发出去不能记成今天完成');
    assert.ok(f.manager.deferTimer, `要安排 30 分钟后的补跑：${JSON.stringify(out)}`);
  } finally {
    f?.manager.stop();
    store.close();
    fs.rmSync(stateFile, { force: true });
  }
});

test('非预期异常也安排补跑：不能把当天日报整天咽掉', async () => {
  const stateFile = path.join(root, 'group-digest-state.json');
  fs.rmSync(stateFile, { force: true });
  const f = fixture({ mode: 'active', allow: ['1'] });
  try {
    f.manager.store.recent = () => { throw new Error('sqlite busy: disk image malformed'); };
    const out = await f.manager.runOnce({ skipDone: true });
    assert.equal(out.results[0].ok, false);
    assert.equal(out.results[0].retryable, true, '非预期异常要标成可补跑');
    assert.ok(f.manager.deferTimer, '要安排 30 分钟后的补跑');
    const state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : null;
    assert.equal((state?.doneChats || []).includes('group:1'), false, '失败的群不能记成今天完成');
  } finally {
    f?.manager.stop();
    fs.rmSync(stateFile, { force: true });
  }
});

test('老状态只有 lastRanDay：自动路径整体跳过，升级当天不重发', async () => {
  fs.rmSync(path.join(root, 'group-digest-state.json'), { force: true });
  fs.writeFileSync(path.join(root, 'group-digest-state.json'), JSON.stringify({ lastRanDay: todayKey() }));
  try {
    const f = fixture({ mode: 'active', allow: ['1'] });
    const out = await f.manager.runOnce({ skipDone: true });
    assert.equal(out.skipped, 'already-sent-today');
    assert.equal(f.stats.modelCalls, 0, '老状态已表示今天整体跑过，不该再调模型');
    assert.equal(f.stats.sent, 0, '升级当天不能把已经发过的群再发一遍');
  } finally {
    fs.rmSync(path.join(root, 'group-digest-state.json'), { force: true });
  }
});

test('关闭群日报后，自动补跑（skipDone）不再发送', async () => {
  const f = fixture({ mode: 'active' });
  updateConfig({
    ...DEFAULT_CONFIG,
    runtime: { ...DEFAULT_CONFIG.runtime, mode: 'active' },
    allow: { groups: ['1'] },
    groupDigest: { ...DEFAULT_CONFIG.groupDigest, enabled: false, chats: ['group:1'] }
  });
  const out = await f.manager.runOnce({ skipDone: true });
  assert.equal(out.skipped, 'disabled');
  assert.equal(f.stats.sent, 0, '功能已关闭，孤儿补跑不能发消息');
});

test('同一天同一个群只发一次（账本按归属日去重）', async () => {
  const store = new ChatStore(0, { dataDir: fs.mkdtempSync(path.join(root, 'ledger-dedupe-')) });
  try {
    const ledger = new EffectLedger(store.db);
    const f = fixture({ effects: ledger });
    const first = await f.manager.runOnce();
    assert.equal(f.stats.sent, 1);
    assert.ok(first.results.some((r) => r.ok === true));

    const second = await f.manager.runOnce();   // 控制台"立即运行"手点一次
    assert.equal(f.stats.sent, 1, '同一天同一群不能再发一遍');
    assert.equal(f.stats.modelCalls, 1, '已发送的日报重跑不能先调一遍模型再判 done');
    assert.ok(second.results.some((r) => r.skipped === 'effect-done'));
  } finally { store.close(); }
});

test('日报分段部分成功：账本记部分失败，重跑只补失败段且不调模型', async () => {
  const store = new ChatStore(0, { dataDir: fs.mkdtempSync(path.join(root, 'ledger-partial-')) });
  try {
    const ledger = new EffectLedger(store.db);
    let calls = 0;
    const batches = [];
    const sender = {
      sendTextBatch: async (_chatKey, messages, options = {}) => {
        calls += 1;
        batches.push({ messages: [...messages], options });
        if (calls === 1) {
          return {
            sent: [{ text: messages[0], messageId: 'm1' }],
            failed: [{ index: 1, text: '后半段没发出去', error: 'boom', segmentId: 'digest', part: 1 }]
          };
        }
        return { sent: [{ text: messages[0], messageId: 'm2' }], failed: [] };
      }
    };
    const f = fixture({ effects: ledger, sender });
    const first = await f.manager.runOnce();
    assert.equal(first.results[0].partial, true, '分段只发出第一部分时要如实报部分成功');
    assert.deepEqual(first.results[0].failedSegments, ['后半段没发出去']);
    assert.equal(ledger.stats().byState.failed, 1, '部分失败不能记 sent');
    const key = `digest:group:1:${todayKey()}`;
    assert.deepEqual(ledger.get('digest', key).detail.failedSegments, ['后半段没发出去']);
    assert.deepEqual(ledger.get('digest', key).detail.failedSegmentMeta, [{ id: 'digest', part: 1 }]);

    const second = await f.manager.runOnce();
    assert.equal(calls, 2, '重跑要补发');
    assert.deepEqual(batches[1].messages, ['后半段没发出去'], '只补失败段，不能把整份日报再发一遍');
    assert.deepEqual(batches[1].options.segmentIds, ['digest'], '补发要沿用失败段的分段 ID');
    assert.deepEqual(batches[1].options.segmentParts, [1], '补发要沿用失败段的 part');
    assert.equal(f.stats.modelCalls, 1, '重跑失败段不需要重新调模型');
    assert.equal(ledger.stats().byState.sent, 1);
    assert.equal(second.results[0].partialRetry, true);
    assert.deepEqual(ledger.get('digest', key).detail.sentSegments.map((item) => item.messageId), ['m1', 'm2']);
  } finally { store.close(); }
});

test('日报部分结果未知：人工强制重试只补剩余段，不重新生成整份', async () => {
  fs.rmSync(path.join(root, 'group-digest-state.json'), { force: true });
  const store = new ChatStore(0, { dataDir: fs.mkdtempSync(path.join(root, 'ledger-partial-unknown-')) });
  try {
    const ledger = new EffectLedger(store.db);
    let calls = 0;
    const batches = [];
    const sender = {
      sendTextBatch: async (_chatKey, messages) => {
        calls += 1;
        batches.push([...messages]);
        if (calls === 1) {
          return {
            sent: [{ text: messages[0], messageId: 'm1' }],
            failed: [{ index: 1, text: '结果未知的后半段', error: 'socket timeout' }]
          };
        }
        return { sent: [{ text: messages[0], messageId: 'm2' }], failed: [] };
      }
    };
    const f = fixture({ effects: ledger, sender, storeExtras: { hasUncertainEffects: () => true } });
    const first = await f.manager.runOnce();
    assert.equal(first.results[0].uncertain, true);
    assert.equal(ledger.stats().byState.unknown, 1);
    const key = `digest:group:1:${todayKey()}`;
    assert.deepEqual(ledger.get('digest', key).detail.failedSegments, ['结果未知的后半段']);
    assert.equal(ledger.get('digest', key).detail.sentSegments[0].messageId, 'm1');

    const auto = await f.manager.runOnce({ skipDone: true });
    assert.equal(auto.results[0].ok, false, '自动补跑不能重发');
    assert.equal(calls, 1);
    assert.equal(f.stats.modelCalls, 1);

    const forced = await f.manager.runOnce({ forceUnknown: true });
    assert.equal(forced.results[0].partialRetry, true, '人工确认后只补剩余段');
    assert.deepEqual(batches[1], ['结果未知的后半段'], '不能把第一段已经送达的内容再发一遍');
    assert.equal(f.stats.modelCalls, 1, '补剩余段不需要重新调模型');
    assert.equal(ledger.stats().byState.sent, 1);
    assert.deepEqual(ledger.get('digest', key).detail.sentSegments.map((item) => item.messageId), ['m1', 'm2']);
  } finally { store.close(); }
});

test('跨午夜：日报归属开始那天，第二天照常发（不再被标成已发）', async () => {
  const store = new ChatStore(0, { dataDir: fs.mkdtempSync(path.join(root, 'ledger-midnight-')) });
  try {
    // 固定到上海时区 23:58（= UTC 15:58），不依赖 CI 机器的本地时区。
    // 旧写法用 new Date().setHours(23,58)，在 UTC runner 上实际是上海次日 07:58，
    // 跨午夜后仍落在同一个上海自然日，账本按归属日去重就会把第二天当成已发。
    const day1 = new Date(Date.UTC(2026, 10, 3, 15, 58, 0));
    let now = day1.getTime();
    const ledger = new EffectLedger(store.db, { now: () => now });
    const stats = { sent: 0 };
    const sender = {
      sendTextBatch: async () => {
        stats.sent += 1;
        now = day1.getTime() + 4 * 60 * 1000;   // 发送过程跨过午夜（00:02）
        return { sent: [] };
      }
    };
    const rows = Array.from({ length: 20 }, (_, i) => ({
      mid: `m${i}`, ts: day1.getTime() - 60_000, self: false,
      sender: { uin: 100 + i, nickname: `群友${i}` }, text: `第 ${i} 条消息`
    }));
    const f = fixture({ effects: ledger, sender, now: () => now, rows });
    await f.manager.runOnce();
    assert.equal(stats.sent, 1);

    // 第二天 09:30：如果进度文件按"写盘时刻"记日期，这里会被当成已经发过而静默跳过
    const day2 = new Date(Date.UTC(2026, 10, 4, 1, 30, 0));   // 上海次日 09:30
    now = day2.getTime();
    await f.manager.runOnce({ skipDone: true });
    assert.equal(stats.sent, 2, '第二天的日报必须照常发');
  } finally { store.close(); }
});

test('stop 后模型才返回：不再发送，也不把当天记成已完成', async () => {
  fs.rmSync(path.join(root, 'group-digest-state.json'), { force: true });
  const f = fixture();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  globalThis.fetch = async () => {
    f.stats.modelCalls += 1;
    await gate;
    return Response.json({ choices: [{ message: { content: '这是一条不该发出去的日报。' } }], usage: { total_tokens: 5 } });
  };
  const running = f.manager.runOnce();
  for (let i = 0; i < 100 && f.stats.modelCalls === 0; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(f.stats.modelCalls, 1);
  f.manager.stop();
  release();
  const result = await running;
  assert.equal(f.stats.sent, 0, '停机后不能再发');
  assert.ok(result.results.some((item) => /停止/.test(String(item.error || ''))), JSON.stringify(result));
  const stateFile = path.join(root, 'group-digest-state.json');
  if (fs.existsSync(stateFile)) {
    const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    assert.equal((state.doneChats || []).includes('group:1'), false, '停机中断不能记成已完成');
  }
});

test('发送结果未知：账本记 unknown，同一天不再自动重发', async () => {
  const store = new ChatStore(0, { dataDir: fs.mkdtempSync(path.join(root, 'ledger-unknown-')) });
  try {
    const ledger = new EffectLedger(store.db);
    let calls = 0;
    const sender = {
      sendTextBatch: async () => {
        calls += 1;
        throw Object.assign(new Error('socket timeout'), { outcome: 'unknown' });
      }
    };
    // 模拟 outbox 里有本次 effect 的 unknown 行
    const f = fixture({ effects: ledger, sender, storeExtras: { hasUncertainEffects: () => true } });
    const first = await f.manager.runOnce();
    assert.ok(String(first.results[0]?.error).includes('未知'));
    assert.equal(ledger.stats().byState.unknown, 1);

    const second = await f.manager.runOnce();
    assert.equal(calls, 1, '结果未知后绝不自动重发');
    assert.ok(String(second.results[0]?.error).includes('未知'));
  } finally { store.close(); }
});

test('in-flight 不记今日完成：同一天补跑仍会再试（不会永久跳过）', async () => {
  const store = new ChatStore(0, { dataDir: fs.mkdtempSync(path.join(root, 'ledger-inflight-')) });
  try {
    const { todayKey } = await import('../src/core/util.js');
    // 本文件前面的用例可能已把 group:1 写进"今日已完成"；这条用例要单独验证
    // in-flight 是否写进度，先清掉共享状态文件。
    fs.rmSync(path.join(root, 'group-digest-state.json'), { force: true });
    const ledger = new EffectLedger(store.db);
    const day = todayKey();
    const begun = ledger.begin({ kind: 'digest', chatKey: 'group:1', idemKey: `digest:group:1:${day}` });
    assert.equal(begun.action, 'proceed');
    const f = fixture({ effects: ledger });

    const first = await f.manager.runOnce();
    assert.ok(String(first.results[0]?.error).includes('还在发送中'));
    assert.equal(f.stats.sent, 0, '在途时不能发');
    assert.equal(f.stats.modelCalls, 0, '在途时不能先读消息/调模型再报 in-flight');

    // 在途结束后用 skipDone 补跑：如果上一轮被记成"今日已完成"，这里会被 already-sent-today 跳过。
    ledger.settle(begun.id, 'failed', { error: '模拟在途结束' });
    const second = await f.manager.runOnce({ skipDone: true });
    assert.equal(f.stats.sent, 1, 'in-flight 不能写进 doneChats，否则当天日报永久丢失');
    assert.ok(!second.results.some((r) => r.skipped === 'already-sent-today'));
  } finally { store.close(); }
});

test('确定没发出去（failed）：同一天允许再试一次', async () => {
  const store = new ChatStore(0, { dataDir: fs.mkdtempSync(path.join(root, 'ledger-failed-')) });
  try {
    const ledger = new EffectLedger(store.db);
    let calls = 0;
    const sender = {
      sendTextBatch: async () => {
        calls += 1;
        if (calls === 1) throw Object.assign(new Error('connect ECONNREFUSED'), { outcome: 'failed' });
        return { sent: [] };
      }
    };
    const f = fixture({ effects: ledger, sender });
    await f.manager.runOnce();
    assert.equal(ledger.stats().byState.failed, 1);
    await f.manager.runOnce();
    assert.equal(calls, 2, '能证明没送达的失败允许重试');
    assert.equal(ledger.stats().byState.sent, 1);
  } finally { store.close(); }
});

test('核对一半后强制补跑：只补未确认分段，不重新生成整份', async () => {
  const store = new ChatStore(0, { dataDir: fs.mkdtempSync(path.join(root, 'ledger-force-half-')) });
  try {
    for (let i = 0; i < 20; i += 1) {
      store.appendIncoming('group:1', {
        mid: `h${i}`, ts: Date.now() - 60_000, senderId: '42', senderName: '群友', text: `第 ${i} 条`
      }, { recordOnly: true });
    }
    const ledger = new EffectLedger(store.db);
    const key = `digest:group:1:${todayKey()}`;
    const begun = ledger.begin({ kind: 'digest', chatKey: 'group:1', idemKey: key });
    ledger.settle(begun.id, 'unknown', {
      failedSegments: ['B'],
      failedSegmentMeta: [{ id: 'digest', part: 1 }],
      segmentResults: {
        'segment:digest|0': { state: 'sent', text: 'A' },
        'segment:digest|1': { state: 'pending', text: 'B' }
      }
    });
    const op = store.beginSend('group:1', begun.id, { type: 'text', text: 'B', segmentId: 'digest', part: 1 });
    store.finishSend(op, { error: 'socket timeout', outcome: 'unknown' });
    const sent = [];
    const sender = {
      sendTextBatch: async (_chatKey, messages, options = {}) => {
        sent.push({ messages, options });
        return { sent: [{ text: messages[0], messageId: 'm-b' }], failed: [] };
      }
    };
    const f = fixture({ effects: ledger, sender, store });
    const result = await f.manager.runOnce({ forceUnknown: true });
    assert.equal(f.stats.modelCalls, 0, '强制补跑已确认一半的日报不能重新调模型');
    assert.deepEqual(sent[0].messages, ['B'], '只补未确认的 B 段');
    assert.deepEqual(sent[0].options.segmentIds, ['digest']);
    assert.equal(result.results[0].ok, true);
    assert.equal(ledger.get('digest', key).state, 'sent');
  } finally { store.close(); }
});

test('强制补跑：B 已确认未发、C 仍待核对时，要同时补 B 和 C', async () => {
  const store = new ChatStore(0, { dataDir: fs.mkdtempSync(path.join(root, 'ledger-force-bc-')) });
  try {
    for (let i = 0; i < 20; i += 1) {
      store.appendIncoming('group:1', {
        mid: `bc${i}`, ts: Date.now() - 60_000, senderId: '42', senderName: '群友', text: `第 ${i} 条`
      }, { recordOnly: true });
    }
    const ledger = new EffectLedger(store.db);
    const key = `digest:group:1:${todayKey()}`;
    const begun = ledger.begin({ kind: 'digest', chatKey: 'group:1', idemKey: key });
    ledger.settle(begun.id, 'unknown', {
      failedSegments: ['B'],
      failedSegmentMeta: [{ id: 'digest', part: 1 }],
      segmentResults: {
        'segment:digest|0': { state: 'sent', text: 'A' },
        'segment:digest|1': { state: 'failed', text: 'B' }
      }
    });
    const c = store.beginSend('group:1', begun.id, { type: 'text', text: 'C', segmentId: 'digest', part: 2 });
    store.finishSend(c, { error: 'socket timeout', outcome: 'unknown' });
    const sent = [];
    const sender = {
      sendTextBatch: async (_chatKey, messages, options = {}) => {
        sent.push({ messages, options });
        return { sent: messages.map((text, index) => ({ text, messageId: `m-${index}` })), failed: [] };
      }
    };
    const f = fixture({ effects: ledger, sender, store });
    await f.manager.runOnce({ forceUnknown: true });
    assert.deepEqual(sent[0].messages, ['B', 'C'], 'B 和 C 都要补');
    assert.equal(f.stats.modelCalls, 0, '不能重新生成整份');
    assert.equal(ledger.get('digest', key).state, 'sent');
  } finally { store.close(); }
});

test('旧格式：账本和 outbox 各有一条无 ID 的 B，强制补跑只发一次', async () => {
  const store = new ChatStore(0, { dataDir: fs.mkdtempSync(path.join(root, 'ledger-legacy-dup-')) });
  try {
    for (let i = 0; i < 20; i += 1) {
      store.appendIncoming('group:1', {
        mid: `ld${i}`, ts: Date.now() - 60_000, senderId: '42', senderName: '群友', text: `第 ${i} 条`
      }, { recordOnly: true });
    }
    const ledger = new EffectLedger(store.db);
    const key = `digest:group:1:${todayKey()}`;
    const begun = ledger.begin({ kind: 'digest', chatKey: 'group:1', idemKey: key });
    ledger.settle(begun.id, 'failed', { failedSegments: ['B'] });
    const op = store.beginSend('group:1', begun.id, { type: 'text', text: 'B' });
    store.finishSend(op, { error: 'socket timeout', outcome: 'unknown' });
    const sent = [];
    const sender = {
      sendTextBatch: async (_chatKey, messages, options = {}) => {
        sent.push({ messages, options });
        return { sent: messages.map((text, index) => ({ text, messageId: `m-${index}` })), failed: [] };
      }
    };
    const f = fixture({ effects: ledger, sender, store });
    await f.manager.runOnce({ forceUnknown: true });
    assert.deepEqual(sent[0].messages, ['B'], '账本与 outbox 的同一条旧分段不能发两次');
    assert.equal(sent[0].options.segmentIds?.[0]?.startsWith('legacy-'), true);
  } finally { store.close(); }
});

test('连续补跑：上一轮已经收到的 B 不能被旧分段账本再补一次', async () => {
  const store = new ChatStore(0, { dataDir: fs.mkdtempSync(path.join(root, 'ledger-retry-twice-')) });
  try {
    const ledger = new EffectLedger(store.db);
    const key = `digest:group:1:${todayKey()}`;
    const begun = ledger.begin({ kind: 'digest', chatKey: 'group:1', idemKey: key });
    ledger.settle(begun.id, 'unknown', {
      failedSegments: ['B', 'C'],
      failedSegmentMeta: [{ id: 'digest', part: 1 }, { id: 'digest', part: 2 }],
      segmentResults: {
        'segment:digest|0': { state: 'sent', text: 'A' },
        'segment:digest|1': { state: 'failed', text: 'B' },
        'segment:digest|2': { state: 'failed', text: 'C' }
      }
    });
    const batches = [];
    let calls = 0;
    const sender = {
      sendTextBatch: async (_chatKey, messages, options = {}) => {
        calls += 1;
        batches.push({ messages: [...messages], options });
        if (calls === 1) {
          // B 实际送达但 finishSend 抛错，行留在 sending/unknown；C 超时也留 unknown。
          // 账本本轮只能记 partial，下一轮不能因为 B 行还 unknown 就再发一遍。
          const sentOp = store.beginSend('group:1', options.runId, {
            type: 'text', text: 'B', segmentId: 'digest', part: 1
          });
          store.finishSend(sentOp, { error: 'finishSend failed after delivery', outcome: 'unknown' });
          const op = store.beginSend('group:1', options.runId, {
            type: 'text', text: 'C', segmentId: 'digest', part: 2
          });
          store.finishSend(op, { error: 'socket timeout', outcome: 'unknown' });
          return {
            sent: [{ text: 'B', messageId: 'm-b', segmentId: 'digest', part: 1 }],
            failed: [{ index: 1, text: 'C', error: 'socket timeout', segmentId: 'digest', part: 2 }]
          };
        }
        return {
          sent: messages.map((text, index) => ({
            text,
            messageId: `m-${index}`,
            segmentId: options.segmentIds?.[index],
            part: options.segmentParts?.[index]
          })),
          failed: []
        };
      }
    };
    const f = fixture({ effects: ledger, sender, store });
    const first = await f.manager.runOnce({ forceUnknown: true });
    assert.deepEqual(batches[0].messages, ['B', 'C']);
    assert.equal(first.results[0].partial, true);
    const afterFirst = ledger.get('digest', key).detail;
    assert.equal(afterFirst.segmentResults['segment:digest|1'].state, 'sent', 'B 已收到要立刻记 sent');
    assert.deepEqual(afterFirst.failedSegments, ['C']);
    await f.manager.runOnce({ forceUnknown: true });
    assert.deepEqual(batches[1].messages, ['C'], '第二轮只补 C，不能重发已经收到的 B');
    assert.equal(ledger.get('digest', key).state, 'sent');
    const rows = store.db.prepare('SELECT state,payload FROM outbox WHERE run_id=? ORDER BY rowid').all(begun.id);
    const bRow = rows.find((row) => JSON.parse(row.payload).text === 'B');
    assert.equal(bRow?.state, 'reconciled_sent', '已送达的 B 外发行不能被核对成 failed');
  } finally { store.close(); }
});

test('分批补发中途重启：outbox 已 sent 的 B 不能再补一次', async () => {
  const store = new ChatStore(0, { dataDir: fs.mkdtempSync(path.join(root, 'ledger-restart-sent-')) });
  try {
    const ledger = new EffectLedger(store.db);
    const key = `digest:group:1:${todayKey()}`;
    const begun = ledger.begin({ kind: 'digest', chatKey: 'group:1', idemKey: key });
    // 重启前 detail 还停在 failed：B 的 sent 回执只存在于 outbox。
    ledger.settle(begun.id, 'unknown', {
      failedSegments: ['B', 'C'],
      failedSegmentMeta: [{ id: 'digest', part: 1 }, { id: 'digest', part: 2 }],
      segmentResults: {
        'segment:digest|0': { state: 'sent', text: 'A' },
        'segment:digest|1': { state: 'failed', text: 'B' },
        'segment:digest|2': { state: 'failed', text: 'C' }
      }
    });
    const b = store.beginSend('group:1', begun.id, { type: 'text', text: 'B', segmentId: 'digest', part: 1 });
    store.finishSend(b, { messageId: 'm-b' });
    const c = store.beginSend('group:1', begun.id, { type: 'text', text: 'C', segmentId: 'digest', part: 2 });
    store.finishSend(c, { error: 'process killed', outcome: 'unknown' });
    const batches = [];
    const sender = {
      sendTextBatch: async (_chatKey, messages, options = {}) => {
        batches.push({ messages: [...messages], options });
        return {
          sent: messages.map((text, index) => ({
            text, messageId: `m-${index}`,
            segmentId: options.segmentIds?.[index],
            part: options.segmentParts?.[index]
          })),
          failed: []
        };
      }
    };
    const f = fixture({ effects: ledger, sender, store });
    await f.manager.runOnce({ forceUnknown: true });
    assert.deepEqual(batches[0].messages, ['C'], 'outbox 已 sent 的 B 是送达证据，不能重发');
    const detail = ledger.get('digest', key).detail;
    assert.equal(detail.segmentResults['segment:digest|1'].state, 'sent');
    assert.equal(ledger.get('digest', key).state, 'sent');
  } finally { store.close(); }
});

test('旧格式：两条正文相同的失败分段，强制补跑各发一次', async () => {
  const store = new ChatStore(0, { dataDir: fs.mkdtempSync(path.join(root, 'ledger-legacy-two-')) });
  try {
    for (let i = 0; i < 20; i += 1) {
      store.appendIncoming('group:1', {
        mid: `l2${i}`, ts: Date.now() - 60_000, senderId: '42', senderName: '群友', text: `第 ${i} 条`
      }, { recordOnly: true });
    }
    const ledger = new EffectLedger(store.db);
    const key = `digest:group:1:${todayKey()}`;
    const begun = ledger.begin({ kind: 'digest', chatKey: 'group:1', idemKey: key });
    ledger.settle(begun.id, 'failed', { failedSegments: ['B', 'B'] });
    const first = store.beginSend('group:1', begun.id, { type: 'text', text: 'B' });
    store.finishSend(first, { error: 'socket timeout', outcome: 'unknown' });
    const second = store.beginSend('group:1', begun.id, { type: 'text', text: 'B' });
    store.finishSend(second, { error: 'socket timeout', outcome: 'unknown' });
    const sent = [];
    const sender = {
      sendTextBatch: async (_chatKey, messages, options = {}) => {
        sent.push({ messages, options });
        return { sent: messages.map((text, index) => ({ text, messageId: `m-${index}` })), failed: [] };
      }
    };
    const f = fixture({ effects: ledger, sender, store });
    await f.manager.runOnce({ forceUnknown: true });
    assert.deepEqual(sent[0].messages, ['B', 'B'], '两条旧外发记录各算一段，不能合并成一条');
    assert.equal(new Set(sent[0].options.segmentIds).size, 2, '两条旧记录要拿到不同的补发 ID');
    assert.equal(ledger.get('digest', key).state, 'sent');
  } finally { store.close(); }
});

test('自动补跑：failedSegments 之外的账本失败段也要一起补，不能结 sent 漏掉', async () => {
  const store = new ChatStore(0, { dataDir: fs.mkdtempSync(path.join(root, 'ledger-extra-failed-')) });
  try {
    const ledger = new EffectLedger(store.db);
    const key = `digest:group:1:${todayKey()}`;
    const begun = ledger.begin({ kind: 'digest', chatKey: 'group:1', idemKey: key });
    ledger.settle(begun.id, 'failed', {
      failedSegments: ['B'],
      segmentResults: {
        'segment:digest|0': { state: 'sent', text: 'A' },
        'row:R': { state: 'failed', text: 'X' }
      }
    });
    const sent = [];
    const sender = {
      sendTextBatch: async (_chatKey, messages, options = {}) => {
        sent.push({ messages, options });
        return { sent: messages.map((text, index) => ({ text, messageId: `m-${index}` })), failed: [] };
      }
    };
    const f = fixture({ effects: ledger, sender, store });
    await f.manager.runOnce();
    assert.deepEqual(sent[0].messages, ['X', 'B'], '账本里只存在于 segmentResults 的 X 也要补');
    assert.equal(ledger.get('digest', key).state, 'sent');
  } finally { store.close(); }
});

test('旧格式：新生成的 legacy ID 要避开账本里已占用的同名 ID', async () => {
  const store = new ChatStore(0, { dataDir: fs.mkdtempSync(path.join(root, 'ledger-legacy-collision-')) });
  try {
    const ledger = new EffectLedger(store.db);
    const key = `digest:group:1:${todayKey()}`;
    const begun = ledger.begin({ kind: 'digest', chatKey: 'group:1', idemKey: key });
    ledger.settle(begun.id, 'failed', {
      failedSegments: ['X', 'Y'],
      // Y 已经用掉 legacy-<day>-0；X 无 ID，不能也生成同一个。
      failedSegmentMeta: [{}, { id: `legacy-${todayKey()}-0`, part: 0 }]
    });
    const sent = [];
    const sender = {
      sendTextBatch: async (_chatKey, messages, options = {}) => {
        sent.push({ messages, options });
        return { sent: messages.map((text, index) => ({ text, messageId: `m-${index}` })), failed: [] };
      }
    };
    const f = fixture({ effects: ledger, sender, store });
    await f.manager.runOnce({ forceUnknown: true });
    assert.deepEqual(sent[0].messages, ['X', 'Y']);
    assert.equal(new Set(sent[0].options.segmentIds).size, 2, '同一批的分段 ID 不能重复');
    assert.ok(sent[0].options.segmentIds.includes(`legacy-${todayKey()}-0`));
    assert.equal(ledger.get('digest', key).state, 'sent');
  } finally { store.close(); }
});

test('旧格式：补发 ID 只迁移绑定的原始失败行，不碰同文的已发送段', async () => {
  const store = new ChatStore(0, { dataDir: fs.mkdtempSync(path.join(root, 'ledger-legacy-bind-')) });
  try {
    for (let i = 0; i < 20; i += 1) {
      store.appendIncoming('group:1', {
        mid: `lb${i}`, ts: Date.now() - 60_000, senderId: '42', senderName: '群友', text: `第 ${i} 条`
      }, { recordOnly: true });
    }
    const ledger = new EffectLedger(store.db);
    const key = `digest:group:1:${todayKey()}`;
    const begun = ledger.begin({ kind: 'digest', chatKey: 'group:1', idemKey: key });
    // 老账本只有文本失败；同文的另一条早已发送，且 segmentResults 只留下了它的旧键。
    ledger.settle(begun.id, 'failed', {
      failedSegments: ['B'],
      segmentResults: { 'row:1': { state: 'sent', text: 'B' } }
    });
    const sentOp = store.beginSend('group:1', begun.id, { type: 'text', text: 'B' });
    store.finishSend(sentOp, { messageId: 'm-old' });
    const failedOp = store.beginSend('group:1', begun.id, { type: 'text', text: 'B' });
    store.finishSend(failedOp, { error: 'socket timeout', outcome: 'failed' });
    const sent = [];
    const sender = {
      sendTextBatch: async (_chatKey, messages, options = {}) => {
        sent.push({ messages, options });
        return { sent: messages.map((text, index) => ({ text, messageId: `m-${index}` })), failed: [] };
      }
    };
    const f = fixture({ effects: ledger, sender, store });
    await f.manager.runOnce({ forceUnknown: true });
    const retryId = sent[0].options.segmentIds[0];
    assert.ok(retryId.startsWith('legacy-'));
    const rows = store.db.prepare('SELECT rowid,state,payload FROM outbox ORDER BY rowid').all();
    const failedRow = rows.find((row) => row.state === 'failed');
    assert.equal(JSON.parse(failedRow.payload).segmentId, retryId, '补发 ID 要写回原始失败行');
    const results = ledger.get('digest', key).detail.segmentResults;
    assert.equal(results['row:1']?.state, 'sent', '同文已发送段的旧键不能被迁走');
    assert.equal(results[`segment:${retryId}|0`]?.state, 'sent', '补发成功后按新分段 ID 记账');
    assert.equal(Object.keys(results).filter((key) => key.startsWith('row:')).length, 1,
      '原始失败行不在账本里时，不能把补发 ID 挂到同文旧段上');
  } finally { store.close(); }
});

test('上次结果未知时：自动补跑被挡住，控制台「立即试跑一次」清掉 outbox 未知后能重发', async () => {
  const store = new ChatStore(0, { dataDir: fs.mkdtempSync(path.join(root, 'ledger-force-')) });
  try {
    // 真实 store：日报要有 20 条消息才生成
    for (let i = 0; i < 20; i += 1) {
      store.appendIncoming('group:1', {
        mid: `f${i}`, ts: Date.now() - 60_000, senderId: '42', senderName: '群友', text: `第 ${i} 条`
      }, { recordOnly: true });
    }
    const ledger = new EffectLedger(store.db);
    let calls = 0;
    const sender = {
      sendTextBatch: async (_chatKey, _messages, options = {}) => {
        calls += 1;
        if (calls === 1) {
          // 真实链路：sender 会先用 runId=effectId 写一条 outbox unknown，再抛错
          const opId = store.beginSend('group:1', options.runId, { type: 'text' });
          store.finishSend(opId, { error: 'socket timeout', outcome: 'unknown' });
          throw Object.assign(new Error('socket timeout'), { outcome: 'unknown' });
        }
        return { sent: [] };
      }
    };
    const f = fixture({ effects: ledger, sender, store });
    await f.manager.runOnce();
    assert.equal(ledger.stats().byState.unknown, 1);
    assert.equal(store.listUnknownOperations('group:1').length, 1, '前提：outbox 里有本次未知行');

    // 自动补跑：不能重发
    await f.manager.runOnce({ skipDone: true });
    assert.equal(calls, 1);

    // 人工点「立即试跑一次」：核对掉 outbox 未知行 → resolve → 重新 begin → 发送
    await f.manager.runOnce({ forceUnknown: true });
    assert.equal(calls, 2, '人工确认后要能真正重试（不能被 outbox 守卫挡住）');
    assert.equal(ledger.stats().byState.sent, 1);
    assert.equal(ledger.stats().byState.unknown, 0);
    assert.equal(store.listUnknownOperations('group:1').length, 0, '旧未知行要被核对掉');
  } finally { store.close(); }
});

test('模型返回空正文：不记当天完成，标成可补跑', async () => {
  fs.rmSync(path.join(root, 'group-digest-state.json'), { force: true });
  const f = fixture();
  globalThis.fetch = async () => Response.json({ choices: [{ message: { content: '' } }] });
  const out = await f.manager.runOnce({ skipDone: true });
  assert.equal(out.results[0].ok, false);
  assert.equal(out.results[0].retryable, true);
  assert.ok(f.manager.deferTimer, '空正文要安排补跑');
  const stateFile = path.join(root, 'group-digest-state.json');
  const state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : { doneChats: [] };
  assert.equal((state.doneChats || []).includes('group:1'), false);
});

test('消息太少：不记当天完成，标成可补跑', async () => {
  fs.rmSync(path.join(root, 'group-digest-state.json'), { force: true });
  const f = fixture({ rows: [{ mid: 'm1', ts: Date.now(), self: false, sender: { uin: 1, nickname: '甲' }, text: '在吗' }] });
  const out = await f.manager.runOnce({ skipDone: true });
  assert.equal(out.results[0].ok, false);
  assert.equal(out.results[0].retryable, true);
  assert.ok(f.manager.deferTimer, '消息太少要安排补跑');
  const stateFile = path.join(root, 'group-digest-state.json');
  const state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : { doneChats: [] };
  assert.equal((state.doneChats || []).includes('group:1'), false);
});

test('跨午夜补跑沿用发起当天，不按新日期重发', async () => {
  fs.rmSync(path.join(root, 'group-digest-state.json'), { force: true });
  const f = fixture();
  const day = '2026-12-10';
  await f.manager.runOnce({ day });
  const state = JSON.parse(fs.readFileSync(path.join(root, 'group-digest-state.json'), 'utf8'));
  assert.equal(state.lastRanDay, day, '归属日必须由调用方传入，不能用补跑时刻');
  assert.equal(state.doneChats.includes('group:1'), true);
});

test('过期 planned 预检会转 unknown，不会永久挡住日报', async () => {
  fs.rmSync(path.join(root, 'group-digest-state.json'), { force: true });
  const store = new ChatStore(0, { dataDir: fs.mkdtempSync(path.join(root, 'digest-planned-')) });
  try {
    const fixed = Date.parse('2026-12-10T23:00:00+08:00');
    const day = '2026-12-10';
    const ledger = new EffectLedger(store.db, { now: () => fixed });
    ledger.begin({ kind: 'digest', chatKey: 'group:1', idemKey: `digest:group:1:${day}`, detail: { day } });
    store.db.prepare('UPDATE effects SET created_at=? WHERE kind=? AND idem_key=?')
      .run(fixed - 20 * 60 * 1000, 'digest', `digest:group:1:${day}`);
    const f = fixture({
      effects: ledger,
      now: () => fixed,
      store: { recent: () => [], listChats: () => ['group:1'], hasUncertainEffects: () => false }
    });
    const out = await f.manager.runOnce({ day });
    assert.equal(out.results[0].ok, false);
    assert.equal(out.results[0].uncertain, true);
    assert.equal(f.stats.modelCalls, 0, '过期 planned 不能先花模型钱');
  } finally {
    store.close();
  }
});
