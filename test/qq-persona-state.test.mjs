// 性格状态与关系记忆：默认关闭，开启后只影响提示词里的一两行。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-persona-state-'));
process.env.QQ_AGENT_DATA_DIR = dir;
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));

const { setRuntimeConfig, DEFAULT_CONFIG } = await import('../src/core/config.js');
const {
  computePersonaState, notePersonaInteraction, personaStatePrompt, personaStateSnapshot
} = await import('../src/core/persona-state.js');
const { MemoryStore } = await import('../src/memory/memory.js');

function cfgWithHumanize(over = {}) {
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.humanize = {
    ...(cfg.humanize || {}),
    enabled: true,
    personaState: { enabled: true, sleepStart: '00:00', sleepEnd: '07:00' },
    relationship: { enabled: true },
    ...over
  };
  setRuntimeConfig(cfg);
  return cfg;
}

it('状态计算：醒着掉精力，睡着回精力，活动随时间段变化', () => {
  cfgWithHumanize();
  const persona = { botName: '小鲸鱼' };
  const at = new Date('2026-10-23T10:00:00+08:00').getTime();
  const prev = { energy: 70, mood: 0, updatedAt: at - 2 * 3600000 };
  const awake = computePersonaState(prev, persona, at);
  assert.equal(awake.sleeping, false);
  assert.ok(awake.energy < 70, '醒着两小时应掉精力');
  assert.match(awake.activity, /忙/);

  const night = new Date('2026-10-23T03:00:00+08:00').getTime();
  const asleep = computePersonaState({ energy: 40, mood: 0, updatedAt: night - 3600000 }, persona, night);
  assert.equal(asleep.sleeping, true);
  assert.ok(asleep.energy > 40, '睡着应回精力');
  assert.match(asleep.activity, /睡/);

  // 0 是合法体力值：不能被 `|| 65` 当成"没设置"
  const zero = computePersonaState({ energy: 0, mood: 0, updatedAt: at }, persona, at);
  assert.equal(zero.energy, 0);
});

it('#123 早上读取要按昨晚睡眠段回精力，不能整段按清醒扣', () => {
  cfgWithHumanize();
  const persona = { botName: '小鲸鱼' };
  const prevAt = new Date('2026-10-23T23:00:00+08:00').getTime();
  const now = new Date('2026-10-24T09:30:00+08:00').getTime();
  const state = computePersonaState({ energy: 20, mood: 0, updatedAt: prevAt }, persona, now);
  assert.equal(state.sleeping, false);
  // 23:00-00:00 醒着 -2.2；00:00-07:00 睡 +56；07:00-09:30 醒着 -5.5。
  assert.ok(state.energy >= 67 && state.energy <= 69, `预期约 68，实际 ${state.energy}`);
});

it('#123 跨午夜睡眠窗口与跨多天未运行都按段结算', () => {
  cfgWithHumanize({ personaState: { enabled: true, sleepStart: '22:00', sleepEnd: '06:00' } });
  const persona = { botName: '小鲸鱼' };
  const prevAt = new Date('2026-10-23T21:00:00+08:00').getTime();
  const now = new Date('2026-10-24T07:00:00+08:00').getTime();
  const state = computePersonaState({ energy: 30, mood: 0, updatedAt: prevAt }, persona, now);
  // 1h 醒 -2.2；8h 睡 +64；1h 醒 -2.2 → 89.6。
  assert.ok(state.energy >= 89 && state.energy <= 90, `跨午夜睡眠窗口应回精力，实际 ${state.energy}`);

  cfgWithHumanize();
  const multiNow = new Date('2026-10-26T12:00:00+08:00').getTime();
  const multi = computePersonaState({
    energy: 40, mood: 0, updatedAt: multiNow - 4 * 86400000
  }, persona, multiNow);
  assert.ok(multi.energy > 40, '跨多天未运行要按每天睡眠段恢复，不能按"此刻清醒"一路扣到 0');
  assert.ok(multi.energy <= 100);
});

it('提示词只输出一句状态，不暴露数值；关闭时返回空串', () => {
  cfgWithHumanize();
  const line = personaStatePrompt({ botName: '小鲸鱼' }, new Date('2026-10-23T10:00:00+08:00').getTime());
  assert.match(line, /^【你现在的状态】/);
  assert.doesNotMatch(line, /energy|mood|精力值|心情值/i);

  const cfg = cfgWithHumanize({ enabled: false });
  setRuntimeConfig(cfg);
  assert.equal(personaStatePrompt({ botName: '小鲸鱼' }), '');

  // 角色卡优先：平台不注入状态行，避免和卡定的语气/情绪打架
  cfgWithHumanize({ respectPersonaCard: true });
  assert.equal(personaStatePrompt({ botName: '小鲸鱼', behaviorProfile: 'card' }), '');
  cfgWithHumanize({ respectPersonaCard: false });
  assert.match(personaStatePrompt({ botName: '小鲸鱼', behaviorProfile: 'card' }), /【你现在的状态】/);
});

it('#123 频繁保存不能吞掉睡眠恢复的小数部分', () => {
  cfgWithHumanize();
  const persona = { botName: '频繁保存' };
  const base = new Date('2026-10-23T00:00:00+08:00').getTime();
  fs.writeFileSync(path.join(dir, 'persona-state.json'), JSON.stringify({
    频繁保存: { energy: 20, mood: 0, updatedAt: base, savedAt: base }
  }));
  // 每两分钟走一次提示词并落盘，模拟频繁运行；一小时睡眠应恢复约 8 点。
  for (let i = 1; i <= 30; i += 1) {
    personaStatePrompt(persona, base + i * 120000);
  }
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'persona-state.json'), 'utf8')).频繁保存;
  assert.ok(saved.energy >= 27.5 && saved.energy < 29,
    `一小时睡眠应从 20 恢复到约 28，实际 ${saved.energy}`);
});

it('#123 低精力地板会缓慢回升，不会永远卡在 0', () => {
  cfgWithHumanize();
  const persona = { botName: '地板测试' };
  const at = new Date('2026-10-23T17:00:00+08:00').getTime();
  const state = computePersonaState({ energy: 0, mood: 0, updatedAt: at - 5 * 3600000 }, persona, at);
  // 5 小时清醒本应一路扣到 0；地板按实际跨度补 5 点（封顶 6）。
  assert.ok(state.energy >= 4.9 && state.energy <= 5.1, `实际 ${state.energy}`);
});

it('#123 互动扣减按 0.1/0.2，不再吃掉每日周期净恢复', () => {
  cfgWithHumanize();
  const persona = { botName: '扣减测试' };
  const at = new Date('2026-10-23T12:00:00+08:00').getTime();
  fs.writeFileSync(path.join(dir, 'persona-state.json'), JSON.stringify({
    扣减测试: { energy: 50, mood: 0, updatedAt: at, savedAt: at }
  }));
  notePersonaInteraction(persona, { kind: 'incoming', at });
  let saved = JSON.parse(fs.readFileSync(path.join(dir, 'persona-state.json'), 'utf8')).扣减测试;
  assert.ok(Math.abs(saved.energy - 49.9) < 0.001, `入站应扣 0.1，实际 ${saved.energy}`);
  notePersonaInteraction(persona, { kind: 'outgoing', at });
  saved = JSON.parse(fs.readFileSync(path.join(dir, 'persona-state.json'), 'utf8')).扣减测试;
  assert.ok(Math.abs(saved.energy - 49.7) < 0.001, `出站应扣 0.2，实际 ${saved.energy}`);
});

it('#123 低精力补偿在阈值附近连续', () => {
  cfgWithHumanize();
  const persona = { botName: '阈值测试' };
  const at = new Date('2026-10-23T17:00:00+08:00').getTime();
  const prevAt = at - 6 * 3600000;
  const below = computePersonaState({ energy: 33.1, mood: 0, updatedAt: prevAt }, persona, at);
  const above = computePersonaState({ energy: 33.3, mood: 0, updatedAt: prevAt }, persona, at);
  // 6 小时清醒后：33.1 → 19.9，33.3 → 20.1；补偿在 20 附近应连续收敛，
  // 不能出现 19.9+6=25.9 这种跨阈值跳变。
  assert.ok(below.energy > 19 && below.energy < 20.1, `实际 ${below.energy}`);
  assert.ok(above.energy > 20 && above.energy < 20.3, `实际 ${above.energy}`);
  assert.ok(Math.abs((above.energy - below.energy) - 0.2) < 0.1,
    `阈值两侧差值应接近 0.2，实际 ${below.energy} / ${above.energy}`);
});

it('控制台快照：启用时给出状态，card 档标成不注入', () => {
  cfgWithHumanize();
  const snap = personaStateSnapshot({ botName: '小鲸鱼' });
  assert.equal(snap.enabled, true);
  assert.equal(snap.injected, true);
  assert.ok(typeof snap.energy === 'number');
  assert.ok(snap.activity);

  const card = personaStateSnapshot({ botName: '小鲸鱼', behaviorProfile: 'card' });
  assert.equal(card.enabled, true);
  assert.equal(card.injected, false);
  assert.equal(card.cardFirst, true);
});

it('互动会抬心情、掉精力，并落盘', () => {
  cfgWithHumanize();
  const persona = { botName: '互动测试' };
  const at = Date.now();
  const before = computePersonaState({}, persona, at);
  notePersonaInteraction(persona, { kind: 'incoming', at });
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'persona-state.json'), 'utf8'));
  const stored = saved['互动测试'];
  assert.ok(stored, '状态应按人设落盘');
  const after = computePersonaState(stored, persona, at);
  assert.ok(after.mood >= before.mood, '有互动时心情不应下降');
  assert.ok(after.lastInteractionAt >= at);
  assert.ok(fs.existsSync(path.join(dir, 'persona-state.json')));
});

it('关系记忆：只更新已有印象的人，按互动次数分档', () => {
  cfgWithHumanize();
  const memory = new MemoryStore();
  memory.append('group:1', 'memberImpression', '喜欢猫，说话直接', {
    userId: '42',
    target: '阿明'
  });
  for (let i = 0; i < 6; i += 1) memory.noteInteraction('42', { at: Date.now() });
  const member = memory.getMember('group:1', '42');
  assert.equal(member.relationship.interactions, 6);
  assert.match(memory.formatForPrompt('group:1'), /关系：有点熟/);
  assert.match(memory.formatForPrompt('group:1'), /今天聊过/);

  // 记忆整理只改写印象，不能把关系计数清零
  memory.replaceMemberForConsolidation('group:1', '42', '阿明', ['喜欢猫，说话直接']);
  assert.equal(memory.getMember('group:1', '42').relationship.interactions, 6);
  assert.equal(memory.noteInteraction('999', {}), null, '陌生人不建档案');
});

it('关系记忆关闭时，提示词与升级前一致', () => {
  const cfg = cfgWithHumanize({ relationship: { enabled: false } });
  setRuntimeConfig(cfg);
  const memory = new MemoryStore();
  memory.append('group:1', 'memberImpression', '喜欢猫', { userId: '42', target: '阿明' });
  memory.noteInteraction('42');
  assert.doesNotMatch(memory.formatForPrompt('group:1'), /关系：/);
});

it('角色卡优先时，关系标签也不覆盖卡定的关系', () => {
  const cfg = cfgWithHumanize();
  cfg.personaPerChat = { 'group:1': { behaviorProfile: 'card' } };
  setRuntimeConfig(cfg);
  const memory = new MemoryStore();
  memory.append('group:1', 'memberImpression', '喜欢猫', { userId: '42', target: '阿明' });
  for (let i = 0; i < 6; i += 1) memory.noteInteraction('42');
  assert.doesNotMatch(memory.formatForPrompt('group:1'), /关系：/);
});
