// 群内 owner 只读命令：默认关闭、只认 owner、不处理引用/转发里的伪命令。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createGroupCommandService } from '../src/admin/group-commands.js';

function makeService({ enabled = true, chats = [], owner = '900001', decision = null, game = null, usage = {}, budget = {}, livingMemory = null, livingMemoryStatus = null } = {}) {
  const sent = [];
  const stopped = [];
  const service = createGroupCommandService({
    getConfig: () => ({
      admin: { ownerUin: owner, groupCommands: { enabled, chats } },
      api: { budget },
      livingMemory,
      // 按群档位：全局 30%，本群 0% —— 行为卡必须说本群的值（issue #121）
      store: { unifiedTier: false, sliderMode: 'probability', randomPercent: 30, groupSliderPos: { 1: 0 } },
      conversation: { mode: 'legacy', unifiedMode: false, groupModes: { 1: 'threaded' } },
      groupGame: { enabled: true, chats: ['group:2'] }   // 本群 1 不在游戏白名单
    }),
    getStatus: () => ({
      snapshot: () => ({
        cfg: { runtime: { mode: 'active', paused: false } },
        queues: { byState: { pending: 2, held: 1, deferred: 3 } },
        outbox: { byState: { sending: 0, unknown: 1 } },
        onebot: { connected: true }
      })
    }),
    getOrchestrator: () => ({
      decisionFor: () => decision,
      sessions: { todayUsage: () => usage },
      livingMemory: { status: () => livingMemoryStatus || { stats: {} } }
    }),
    getGroupGame: () => ({
      games: new Map(game ? [['group:1', game]] : []),
      summaryFor: () => '【进行中的游戏】谁是卧底：投票中',
      stop: async (chatKey) => { stopped.push(chatKey); return { ok: true }; }
    }),
    send: async (chatKey, text) => { sent.push({ chatKey, text }); },
    log: () => {}
  });
  return { service, sent, stopped };
}

const msg = (text, senderId = '900001') => ({ senderId, text, self: false });

test('只认 owner，且群命令总开关/群白名单必须打开', async () => {
  const { service, sent } = makeService({ enabled: false });
  assert.equal(await service.handleGroupMessage({ chatKey: 'group:1', kind: 'group', stored: msg('状态') }), false);

  const on = makeService({ chats: ['2'] });
  assert.equal(await on.service.handleGroupMessage({ chatKey: 'group:1', kind: 'group', stored: msg('状态') }), false, '不在白名单');
  assert.equal(await on.service.handleGroupMessage({ chatKey: 'group:1', kind: 'group', stored: msg('状态', '42') }), false, '非 owner');
  assert.equal(await on.service.handleGroupMessage({ chatKey: 'group:1', kind: 'private', stored: msg('状态') }), false, '私聊不处理');
  assert.equal(sent.length, 0);
});

test('owner 群内状态/行为卡/最近决策/结束游戏都直接回复，不经过模型', async () => {
  const { service, sent, stopped } = makeService({
    decision: { outcome: 'skipped', reason: '随机未命中', tier: 2, percent: 60, pendingCount: 4, hits: { probability: true } },
    game: { gameId: 'undercover' }
  });
  const accepted = [];
  for (const command of ['状态', '/状态', '@机器人 状态', '行为卡', '最近决策', '结束游戏']) {
    assert.equal(await service.handleGroupMessage({
      chatKey: 'group:1', kind: 'group', stored: msg(command),
      onAccepted: () => accepted.push(command)
    }), true, command);
  }
  assert.equal(accepted.length, 6, '命令执行前就要收口消息');
  assert.equal(sent.length, 5, '结束游戏由引擎自己播报，不重复补一条确认');
  assert.match(sent[0].text, /pending 2/);
  const card = sent.find((item) => /本群机器人说明/.test(item.text)).text;
  assert.match(card, /回复策略/);
  assert.match(card, /约 0% 概率回应/, '行为卡要读按群概率，不能把全局 30% 说成本群的');
  assert.match(card, /对话模式：threaded/, '行为卡要读按群对话模式，不能拿全局 legacy');
  assert.match(card, /本群不在游戏白名单/, '全局开着但本群没勾选，不能报"开启"');
  assert.match(sent.find((item) => /最近决策/.test(item.text)).text, /随机未命中/);
  assert.deepEqual(stopped, ['group:1']);
});

test('新增只读命令：帮助/今日用量/预算/待处理/记忆概览都不经过模型', async () => {
  const { service, sent } = makeService({
    usage: { runs: 3, totalTokens: 1234, estimatedYuan: 0.12, unpricedRuns: 1, byFeature: { chat: { calls: 2 }, 'group-digest': { calls: 1 } } },
    budget: { enabled: true, dailyYuan: 1, onExceed: 'degrade' },
    livingMemory: { enabled: true, mode: 'active' },
    livingMemoryStatus: {
      stats: { active: 12, total: 14, turns: 30, scopes: [{ scopeKey: 'group:1', count: 4 }] },
      embedding: { configured: true }
    }
  });
  for (const command of ['帮助', '今日用量', '预算', '待处理', '记忆概览']) {
    assert.equal(await service.handleGroupMessage({ chatKey: 'group:1', kind: 'group', stored: msg(command) }), true, command);
  }
  assert.equal(sent.length, 5);
  assert.match(sent[0].text, /群主命令/);
  assert.match(sent[0].text, /今日用量/);
  assert.match(sent[1].text, /token 1234/);
  assert.match(sent[1].text, /group-digest 1 次/);
  assert.match(sent[1].text, /没有价格记录/);
  assert.match(sent[2].text, /¥0\.12 \/ ¥1\.00/);
  assert.match(sent[2].text, /只回应 @/);
  assert.match(sent[3].text, /未处理 2/);
  assert.match(sent[3].text, /结果不确定 1/);
  assert.match(sent[4].text, /本群 4 条/);
  assert.match(sent[4].text, /全局 12 条活跃/);
});

test('引用/转发里的命令不算 owner 自己输入；backlog 重放也不执行', async () => {
  const { service, sent } = makeService();
  assert.equal(await service.handleGroupMessage({
    chatKey: 'group:1', kind: 'group', stored: msg('[引用#1·42：状态] ？')
  }), false);
  assert.equal(await service.handleGroupMessage({
    chatKey: 'group:1', kind: 'group', stored: msg('状态'), backlog: true
  }), false);
  assert.equal(sent.length, 0);
});
