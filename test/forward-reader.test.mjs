import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { readForwardMessages, refreshMessageMedia } from '../src/onebot/forward-reader.js';

// tools-core 在定义期就会读配置（buildToolDefs → getConfig，persist 会回写 data/config.json）：
// 必须先把数据目录指到临时目录，再用动态 import 载入 —— 静态 import 先于任何代码执行，
// env 来不及生效（2026-10-12 审查：本文件曾回写真实仓库的 data/config.json）。
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-forward-reader-'));
process.env.QQ_AGENT_DATA_DIR = dataDir;
const { buildToolDefs } = await import('../src/tools/tools-core.js');

const card = [{ type: 'forward', data: { id: 'fresh-resource' } }];
const messages = [{ sender: { nickname: 'test' }, message: [{ type: 'text', data: { text: 'forward content' } }] }];

test('ingest reads a received resource ID without querying the wrong message_id', async () => {
  const calls = [];
  const onebot = { call: async (action, args) => {
    calls.push([action, args]);
    if (args.id === 'fresh-resource') return { messages };
    throw Object.assign(new Error('download forward message payload is empty'), { retcode: 100 });
  } };
  assert.deepEqual(await readForwardMessages(onebot, -123, card), messages);
  assert.deepEqual(calls, [['get_forward_msg', { id: 'fresh-resource' }]]);
});

test('tool resolves a fresh resource ID, saves expanded text, then uses the archive', async () => {
  const calls = [];
  const entry = { mid: '-123', text: '[合并转发聊天记录]' };
  const ctx = {
    chatKey: 'group:1',
    store: {
      findByMid: () => entry,
      updateByMid: (chat, mid, patch) => {
        assert.equal(chat, 'group:1'); assert.equal(mid, '-123'); entry.text = patch.text;
      }
    },
    onebot: { call: async (action, args) => {
      calls.push([action, args]);
      if (action === 'get_msg') return { message: card };
      if (args.id === 'fresh-resource') return { messages };
      throw new Error('wrong lookup');
    } }
  };
  const tool = buildToolDefs().find(t => t.name === 'read_forward');
  const result = await tool.execute(ctx, { messageId: '-123' });
  assert.equal(result.isError, undefined);
  assert.match(entry.text, /合并转发 共1条/);
  assert.match(entry.text, /forward content/);
  assert.deepEqual(calls, [['get_msg', { message_id: -123 }], ['get_forward_msg', { id: 'fresh-resource' }]]);
  await tool.execute(ctx, { messageId: '-123' });
  assert.equal(calls.length, 2);
});

test('older adapters can fall back to message_id when get_msg is unavailable', async () => {
  const onebot = { call: async (action, args) => {
    if (action === 'get_msg') throw new Error('unsupported');
    assert.deepEqual(args, { message_id: -123 });
    return { data: { messages } };
  } };
  assert.deepEqual(await readForwardMessages(onebot, -123), messages);
});

test('empty or rejected resource lookup has one bounded legacy fallback', async () => {
  for (const mode of ['empty', 'rejected']) {
    let calls = 0;
    const onebot = { call: async (_, args) => {
      calls++;
      if (args.id) {
        if (mode === 'rejected') throw Object.assign(new Error('empty payload'), { retcode: 100 });
        return { messages: [] };
      }
      return { messages };
    } };
    assert.deepEqual(await readForwardMessages(onebot, -123, card), messages);
    assert.equal(calls, 2);
  }
});

test('a rejected resource lookup with any other retcode still falls back', async () => {
  let calls = 0;
  const onebot = { call: async (_, args) => {
    calls++;
    if (args.id) throw Object.assign(new Error('unsupported param: id'), { retcode: 1404 });
    return { messages };
  } };
  assert.deepEqual(await readForwardMessages(onebot, -123, card), messages);
  assert.equal(calls, 2);
});

test('transport or authentication failures are not hidden by fallback', async () => {
  let calls = 0;
  const onebot = { call: async () => { calls++; throw new Error('HTTP 401'); } };
  await assert.rejects(readForwardMessages(onebot, -123, card), /HTTP 401/);
  assert.equal(calls, 2);
});

test('嵌套转发多读一层（深度 2 封顶），再深写占位', async () => {
  const { expandForwardNodes } = await import('../src/onebot/onebot.js');
  const outer = [{ sender: { nickname: '外层' }, message: [
    { type: 'text', data: { text: '先说一句' } },
    { type: 'forward', data: { id: 'inner-rid' } }
  ] }];

  // 第一层嵌套：取一次并展开
  const calls = [];
  const ex = await expandForwardNodes(outer, {
    fetchNested: async (rid) => { calls.push(rid); return [{ sender: { nickname: '内层' }, message: [{ type: 'text', data: { text: '记录里的记录' } }] }]; }
  });
  assert.deepEqual(calls, ['inner-rid']);
  assert.match(ex.text, /↳ \[合并转发 共1条\]/, '内层要带 ↳ 与自己的条数');
  assert.match(ex.text, /内层: 记录里的记录/);

  // 内层再嵌一层：不再取数，写占位
  const calls2 = [];
  const ex2 = await expandForwardNodes(outer, {
    fetchNested: async (rid) => {
      calls2.push(rid);
      return [{ sender: { nickname: 'X' }, message: [{ type: 'text', data: { text: 'a' } }, { type: 'forward', data: { id: 'deep' } }] }];
    }
  });
  assert.equal(calls2.length, 1, '只取一层，不再往下钻');
  assert.match(ex2.text, /\[嵌套转发（未展开）\]/);
});

test('嵌套取数有上限；取不到与没有取数器都如实写占位', async () => {
  const { expandForwardNodes } = await import('../src/onebot/onebot.js');
  const mk = (id) => ({ sender: { nickname: 'A' }, message: [{ type: 'text', data: { text: '外壳' } }, { type: 'forward', data: { id } }] });

  const calls = [];
  const ex = await expandForwardNodes([mk('r1'), mk('r2'), mk('r3'), mk('r4')], {
    maxNestedFetches: 3,
    fetchNested: async (rid) => { calls.push(rid); return []; }   // 取回空 = 取不到
  });
  assert.equal(calls.length, 3, '最多为嵌套取三次');
  assert.equal((ex.text.match(/取回失败，未展开/g) || []).length, 3);
  assert.match(ex.text, /\[嵌套转发（超出取数上限，未展开）\]/);

  const ex2 = await expandForwardNodes([mk('r9')]);   // 没有 fetchNested（老调用点）
  assert.match(ex2.text, /\[嵌套转发（未展开）\]/);
});

test('聊天记录卡片：能从卡片里取到资源 id（取不到就是 null）', async () => {
  const { forwardResIdFromSegment } = await import('../src/onebot/forward-reader.js');
  const multimsg = JSON.stringify({ app: 'com.tencent.multimsg', meta: { detail_1: { resid: 'abcDEF123456xyz' } } });
  assert.equal(forwardResIdFromSegment({ type: 'json', data: { data: multimsg } }), 'abcDEF123456xyz');
  assert.equal(forwardResIdFromSegment({ type: 'json', data: { data: JSON.stringify({ app: 'com.tencent.tuwen' }) } }), null);
  assert.equal(forwardResIdFromSegment({ type: 'xml', data: { data: '<msg resid="xmlRid1234567" />' } }), 'xmlRid1234567');
  assert.equal(forwardResIdFromSegment({ type: 'forward', data: { res_id: 'rid-1' } }), 'rid-1');
  assert.equal(forwardResIdFromSegment({ type: 'text', data: { text: 'x' } }), null);
});

test('read_forward：内层聊天记录用 forward/JSON/XML 三种表示都要读到正文', async () => {
  const formats = {
    forward: { type: 'forward', data: { id: 'innerRid12345' } },
    json: {
      type: 'json',
      data: { data: JSON.stringify({ app: 'com.tencent.multimsg', meta: { detail_1: { resid: 'innerRid12345' } } }) }
    },
    xml: {
      type: 'xml',
      data: { data: '<msg app="com.tencent.multimsg"><detail_1 resid="innerRid12345" /></msg>' }
    }
  };
  for (const [name, innerSegment] of Object.entries(formats)) {
    const entry = { mid: '-778', text: '[合并转发聊天记录]', media: [] };
    const calls = [];
    const ctx = {
      chatKey: 'group:1',
      store: {
        findByMid: () => entry,
        updateByMid: (_chat, _mid, patch) => { entry.text = patch.text; }
      },
      onebot: { call: async (action, args) => {
        calls.push([action, args]);
        if (action === 'get_msg') {
          return { message: [{ type: 'forward', data: { id: 'outerRid12345' } }] };
        }
        if (args.id === 'outerRid12345') {
          return { messages: [{ sender: { nickname: '外层' }, message: [innerSegment] }] };
        }
        if (args.id === 'innerRid12345') {
          return { messages: [{ sender: { nickname: '内层' }, message: [{ type: 'text', data: { text: '只有内层才有的正文' } }] }] };
        }
        throw new Error(`unexpected lookup ${JSON.stringify(args)}`);
      } }
    };
    const tool = buildToolDefs().find((t) => t.name === 'read_forward');
    const result = await tool.execute(ctx, { messageId: '-778' });
    assert.equal(result.isError, undefined, `${name}: ${JSON.stringify(result)}`);
    const payload = JSON.parse(result.content);
    assert.match(payload.text, /只有内层才有的正文/, `${name} 内层正文不能被漏掉`);
    assert.match(payload.text, /展开缓存 v2：完整/, `${name} 完整展开要写版本标记`);
    assert.equal(calls.filter(([action, args]) => action === 'get_forward_msg' && args.id === 'innerRid12345').length, 1,
      `${name} 必须真的按内层 resid 取一次`);
  }
});

test('read_forward：旧版完整存档会重新读取，修好展开器后能补回内层', async () => {
  const entry = { mid: '-779', text: '[合并转发 共1条]\n外层: 旧存档正文', media: [] };
  const inner = {
    type: 'json',
    data: { data: JSON.stringify({ app: 'com.tencent.multimsg', meta: { detail_1: { resid: 'innerRid12345' } } }) }
  };
  const ctx = {
    chatKey: 'group:1',
    store: {
      findByMid: () => entry,
      updateByMid: (_chat, _mid, patch) => { entry.text = patch.text; }
    },
    onebot: { call: async (action, args) => {
      if (action === 'get_msg') return { message: [{ type: 'forward', data: { id: 'outerRid12345' } }] };
      if (args.id === 'outerRid12345') {
        return { messages: [{ sender: { nickname: '外层' }, message: [inner] }] };
      }
      if (args.id === 'innerRid12345') {
        return { messages: [{ sender: { nickname: '内层' }, message: [{ type: 'text', data: { text: '旧存档缺失的内层正文' } }] }] };
      }
      throw new Error('unexpected lookup');
    } }
  };
  const tool = buildToolDefs().find((t) => t.name === 'read_forward');
  const result = await tool.execute(ctx, { messageId: '-779' });
  assert.equal(result.isError, undefined, JSON.stringify(result));
  const payload = JSON.parse(result.content);
  assert.match(payload.text, /旧存档缺失的内层正文/, '旧存档不能因正文前缀直接短路');
  assert.match(entry.text, /展开缓存 v2：完整/, '刷新成功后存档要升级版本');
});

test('read_forward：内层资源过期时标部分展开，并保留已读到的外层', async () => {
  const entry = { mid: '-780', text: '[合并转发聊天记录]', media: [] };
  const ctx = {
    chatKey: 'group:1',
    store: {
      findByMid: () => entry,
      updateByMid: (_chat, _mid, patch) => { entry.text = patch.text; }
    },
    onebot: { call: async (action, args) => {
      if (action === 'get_msg') return { message: [{ type: 'forward', data: { id: 'outerRid12345' } }] };
      if (args.id === 'outerRid12345') {
        return { messages: [{
          sender: { nickname: '外层' },
          message: [
            { type: 'text', data: { text: '外层可见正文' } },
            { type: 'json', data: { data: JSON.stringify({ app: 'com.tencent.multimsg', meta: { detail_1: { resid: 'innerRid12345' } } }) } }
          ]
        }] };
      }
      if (args.id === 'innerRid12345') return { messages: [] };
      throw new Error('unexpected lookup');
    } }
  };
  const tool = buildToolDefs().find((t) => t.name === 'read_forward');
  const result = await tool.execute(ctx, { messageId: '-780' });
  assert.equal(result.isError, undefined, JSON.stringify(result));
  const payload = JSON.parse(result.content);
  assert.equal(payload.partial, true);
  assert.match(payload.text, /外层可见正文/);
  assert.match(payload.text, /取回失败，未展开/);
  assert.match(payload.text, /展开缓存 v2：部分/);
  assert.match(payload.note, /部分展开/);
});

test('read_forward：旧存档刷新失败时保留原文并明确可能缺内层', async () => {
  const entry = { mid: '-781', text: '[合并转发 共1条]\n外层: 旧存档正文', media: [] };
  const ctx = {
    chatKey: 'group:1',
    store: { findByMid: () => entry, updateByMid: () => true },
    onebot: { call: async () => { throw new Error('resource expired'); } }
  };
  const tool = buildToolDefs().find((t) => t.name === 'read_forward');
  const result = await tool.execute(ctx, { messageId: '-781' });
  assert.equal(result.isError, undefined, JSON.stringify(result));
  const payload = JSON.parse(result.content);
  assert.match(payload.text, /旧存档正文/);
  assert.match(payload.note, /重新展开失败/);
  assert.match(payload.note, /缺少内层/);
});

test('已识别聊天记录卡片但缺 resid：标部分展开，不能当完整', async () => {
  const { expandForwardNodes } = await import('../src/onebot/onebot.js');
  const ex = await expandForwardNodes([{
    sender: { nickname: '外层' },
    message: [{ type: 'json', data: { data: JSON.stringify({ app: 'com.tencent.multimsg' }) } }]
  }], { fetchNested: async () => [] });
  assert.equal(ex.complete, false);
  assert.match(ex.text, /没有资源 id/);
  assert.match(ex.cacheText, /展开缓存 v2：部分/);
});

test('截断后的扫描也认 JSON 聊天记录卡片，内层正文不能漏', async () => {
  const { expandForwardNodes } = await import('../src/onebot/onebot.js');
  const nodes = [
    { sender: { nickname: 'A' }, message: [{ type: 'text', data: { text: '第一条' } }] },
    { sender: { nickname: 'B' }, message: [{ type: 'text', data: { text: '第二条' } }] },
    {
      sender: { nickname: 'C' },
      message: [{
        type: 'json',
        data: { data: JSON.stringify({ app: 'com.tencent.multimsg', meta: { detail_1: { resid: 'innerRid12345' } } }) }
      }]
    }
  ];
  const calls = [];
  const ex = await expandForwardNodes(nodes, {
    maxNodes: 1,
    fetchNested: async (rid) => {
      calls.push(rid);
      return [{ sender: { nickname: '内层' }, message: [{ type: 'text', data: { text: '截断后仍需扫描的正文' } }] }];
    }
  });
  assert.deepEqual(calls, ['innerRid12345']);
  assert.equal(ex.complete, false);
  assert.match(ex.fullText, /截断后仍需扫描的正文/);
});

test('read_forward：已撤回消息不能被重新展开复活', async () => {
  const entry = { mid: '-782', text: '[消息已撤回]', eventKind: 'recalled', media: [] };
  let updated = false;
  let called = false;
  const ctx = {
    chatKey: 'group:1',
    store: { findByMid: () => entry, updateByMid: () => { updated = true; return true; } },
    onebot: { call: async () => { called = true; return { messages: [] }; } }
  };
  const tool = buildToolDefs().find((t) => t.name === 'read_forward');
  const result = await tool.execute(ctx, { messageId: '-782' });
  assert.equal(result.isError, true);
  assert.match(String(result.content), /撤回/);
  assert.equal(called, false, '撤回后不能再请求转发资源');
  assert.equal(updated, false, '撤回占位不能被展开正文覆盖');
});

test('按资源 id 取节点：非数字 resid 不再回落成 message_id:NaN', async () => {
  const { readForwardNodesById } = await import('../src/onebot/forward-reader.js');
  const calls = [];
  const onebot = { call: async (action, args) => { calls.push([action, args]); return { messages: [] }; } };
  // 取到空也算失败 → 但 resid 不是数字，拿它当 message_id 只会发一次 NaN 请求
  assert.deepEqual(await readForwardNodesById(onebot, 'abcDEFgh123456'), []);
  assert.deepEqual(calls, [['get_forward_msg', { id: 'abcDEFgh123456' }]],
    '非数字 resid 不该再拿 Number() 的结果去当 message_id');

  // 纯数字才值得再试一次（老适配器只认 message_id 的那条兼容路径）
  calls.length = 0;
  await readForwardNodesById(onebot, '12345');
  assert.deepEqual(calls, [
    ['get_forward_msg', { id: '12345' }],
    ['get_forward_msg', { message_id: 12345 }]
  ], '数字 id 仍要保留兼容回落');
});

test('聊天记录卡片单独标成 [卡片聊天记录 …]：提示词里的锚点必须真的出现在正文里', async () => {
  const { cardToText } = await import('../src/onebot/onebot.js');
  const multimsg = JSON.stringify({
    app: 'com.tencent.multimsg', prompt: '[聊天记录]',
    meta: { detail_1: { resid: 'abcdefgh12345', title: '群聊的聊天记录' } }
  });
  // 模型按提示词找的就是这几个字；原来一律渲染成「[卡片…]」，那个锚点从来不存在
  assert.match(cardToText({ type: 'json', data: { data: multimsg } }), /^\[卡片聊天记录/);
  const news = JSON.stringify({ app: 'com.tencent.structmsg', prompt: '[分享]', meta: { news: { title: '标题', desc: '摘要' } } });
  assert.match(cardToText({ type: 'json', data: { data: news } }), /^\[卡片 /, '普通分享卡片不该跟着改名字');
  assert.equal(cardToText({ type: 'json', data: {} }), '[卡片消息]');
});

test('视频分享卡片保留 detail_1.url 中的原始短链', async () => {
  const { cardToText, segmentsToText } = await import('../src/onebot/onebot.js');
  const seg = { type: 'json', data: { data: JSON.stringify({
    app: 'com.tencent.miniapp_01', prompt: '[QQ小程序]',
    meta: { detail_1: { title: '测试视频', desc: '哔哩哔哩', url: 'https://b23.tv/AbCdEf1' } }
  }) } };
  const expected = '[卡片 [QQ小程序]：测试视频 — 哔哩哔哩 — https://b23.tv/AbCdEf1]';
  assert.equal(cardToText(seg), expected);
  assert.equal(await segmentsToText([seg]), '[卡片[QQ小程序]：测试视频 — 哔哩哔哩 — https://b23.tv/AbCdEf1]');
});

test('视频分享卡片递归查找嵌套对象和数组，采用第一个合法链接', async () => {
  const { cardToText } = await import('../src/onebot/onebot.js');
  const data = { meta: { detail_1: { title: '嵌套视频', extra: { links: [
    { url: 'https://example.com/news' },
    { url: 'https://www.bilibili.com/video/BV1xx411c7mD/?p=2&share_source=qq' },
    { url: 'https://youtu.be/second' }
  ] } } } };
  assert.equal(cardToText({ type: 'json', data: { data } }),
    '[卡片：嵌套视频 — https://www.bilibili.com/video/BV1xx411c7mD/?p=2&share_source=qq]');
});

test('非视频卡片也保留通用链接（公众号/商品/音乐等）', async () => {
  const { cardToText } = await import('../src/onebot/onebot.js');
  const data = { meta: { detail_1: {
    title: '一篇文章', desc: '公众号', url: 'https://mp.weixin.qq.com/s/example'
  } } };
  assert.equal(cardToText({ type: 'json', data: { data } }),
    '[卡片：一篇文章 — 公众号 — https://mp.weixin.qq.com/s/example]');
  // 纯图片地址不能当正文链接
  const imageOnly = { meta: { detail_1: { title: '一张图', url: 'https://example.com/a.png' } } };
  assert.equal(cardToText({ type: 'json', data: { data: imageOnly } }), '[卡片：一张图]');
});

test('视频分享卡片支持白名单平台及子域名', async () => {
  const { cardToText } = await import('../src/onebot/onebot.js');
  for (const url of [
    'https://bilibili.com/video/BV1xx411c7mD', 'https://b23.tv/AbCdEf1',
    'https://m.youtube.com/watch?v=example&t=42', 'https://youtu.be/example?t=42',
    'https://v.douyin.com/example/', 'https://www.iesdouyin.com/share/video/123',
    'http://www.bilibili.com/video/BV1xx411c7mD',
    'https://www.youtube.com/watch?v=example&feature=a%2Fb&punct=.!',
    'https://www.youtube.com/watch?v=example&empty='
  ]) {
    const data = { meta: { detail_1: { title: '平台视频', url } } };
    assert.equal(cardToText({ type: 'json', data: { data } }), `[卡片：平台视频 — ${url}]`);
  }
});

test('XML 视频卡片还原 amp 实体并保留完整 query', async () => {
  const { cardToText } = await import('../src/onebot/onebot.js');
  const data = '<msg url="https://www.youtube.com/watch?v=example&amp;t=42&amp;list=a%2Fb"><title>XML 视频</title><summary>简介</summary></msg>';
  assert.equal(cardToText({ type: 'xml', data: { data } }),
    '[卡片：XML 视频 — 简介 — https://www.youtube.com/watch?v=example&t=42&list=a%2Fb]');
  const punctuation = '<msg url="https://www.youtube.com/watch?v=example&amp;punct=.!" />';
  assert.equal(cardToText({ type: 'xml', data: { data: punctuation } }),
    '[卡片：https://www.youtube.com/watch?v=example&punct=.!]');
});

test('视频链接文本兜底去掉引号和常见尾随标点', async () => {
  const { cardToText } = await import('../src/onebot/onebot.js');
  const data = '<msg><title>视频</title><summary>简介</summary><url><![CDATA[看看（https://b23.tv/AbCdEf1）。]]></url></msg>';
  assert.equal(cardToText({ type: 'xml', data: { data } }), '[卡片：视频 — 简介 — https://b23.tv/AbCdEf1]');
});

test('纯视频 URL 卡片也有非空正文', async () => {
  const { cardToText } = await import('../src/onebot/onebot.js');
  for (const [type, data] of [
    ['json', { url: 'https://youtu.be/example' }],
    ['xml', '<msg url="https://youtu.be/example" />'],
    ['json', '{invalid: "https://youtu.be/example"}']
  ]) {
    assert.equal(cardToText({ type, data: { data } }), '[卡片：https://youtu.be/example]');
  }
});

test('普通分享卡片保留通用链接，不再只认视频主机', async () => {
  const { cardToText } = await import('../src/onebot/onebot.js');
  for (const url of ['', 'https://example.com/news', 'https://news.example.org/article']) {
    const data = { app: 'com.tencent.structmsg', prompt: '[分享]',
      meta: { news: { title: '标题', desc: '摘要', url } } };
    const base = '[卡片 [分享]：标题 — 摘要';
    assert.equal(cardToText({ type: 'json', data: { data } }), url ? `${base} — ${url}]` : `${base}]`);
  }
});

test('卡片链接只保留 http(s)，拒绝凭据与非 HTTP 协议', async () => {
  const { cardToText } = await import('../src/onebot/onebot.js');
  for (const url of [
    'https://evilbilibili.com/video/x', 'https://bilibili.com.example.org/video/x',
    'https://youtube.com.example.org/watch?v=x', 'https://notdouyin.com/video/x',
    'https://b23.tv.example.org/x', 'https://user:password@b23.tv/x',
    'https://user@www.youtube.com/watch?v=x', 'ftp://b23.tv/x', 'javascript:alert(1)'
  ]) {
    const expected = /^https?:\/\//.test(url) && !/\/\/[^/]*@/.test(url)
      ? `[卡片：普通标题 — ${url}]`
      : '[卡片：普通标题]';
    for (const [type, data] of [
      ['json', { meta: { detail_1: { title: '普通标题', url } } }],
      ['xml', `<msg url="${url}"><title>普通标题</title></msg>`]
    ]) {
      assert.equal(cardToText({ type, data: { data } }), expected, url);
    }
  }
});

test('聊天记录卡片含视频 URL 时仍保留聊天记录标记和 resid', async () => {
  const { cardToText } = await import('../src/onebot/onebot.js');
  const { forwardResIdFromSegment } = await import('../src/onebot/forward-reader.js');
  const data = { app: 'com.tencent.multimsg', prompt: '[聊天记录]', meta: { detail_1: {
    resid: 'abcdefgh12345', title: '群聊的聊天记录', url: 'https://b23.tv/AbCdEf1'
  } } };
  const seg = { type: 'json', data: { data: JSON.stringify(data) } };
  assert.equal(cardToText(seg), '[卡片聊天记录 [聊天记录]：群聊的聊天记录 — https://b23.tv/AbCdEf1]');
  assert.equal(forwardResIdFromSegment(seg), 'abcdefgh12345');
});

test('视频分享卡片保留来源昵称和自己的动态标记', async () => {
  const { cardToText } = await import('../src/onebot/onebot.js');
  const data = { prompt: '[分享]', meta: { detail_1: {
    title: '视频', desc: '简介', host: { nick: '作者', uin: '12345' }, url: 'https://b23.tv/AbCdEf1'
  } } };
  const seg = { type: 'json', data: { data } };
  assert.equal(cardToText(seg), '[卡片 [分享] · 来自 作者：视频 — 简介 — https://b23.tv/AbCdEf1]');
  assert.equal(cardToText(seg, '12345'), '[卡片 [分享] · 你自己的动态：视频 — 简介 — https://b23.tv/AbCdEf1]');
});

test('read_forward 展开正文命中黑名单时拦截，不写回存档', async () => {
  const { updateConfig, getConfig } = await import('../src/core/config.js');
  const before = structuredClone(getConfig().store || {});
  try {
    updateConfig({ store: { ...before, blacklistKeywords: ['广告'] } });
    let updated = false;
    const entry = { mid: '-456', text: '[合并转发聊天记录]' };
    const ctx = {
      chatKey: 'group:1',
      store: {
        findByMid: () => entry,
        updateByMid: () => { updated = true; }
      },
      onebot: { call: async () => ({ messages: [{ sender: { nickname: 'A' }, message: [{ type: 'text', data: { text: '广告内容' } }] }] }) }
    };
    const tool = buildToolDefs().find((t) => t.name === 'read_forward');
    const result = await tool.execute(ctx, { messageId: '-456' });
    assert.equal(result.isError, true, JSON.stringify(result));
    assert.match(JSON.stringify(result), /黑名单/);
    assert.equal(updated, false, '拦截的内容不能写回存档');
  } finally {
    updateConfig({ store: { ...getConfig().store, blacklistKeywords: before.blacklistKeywords || [] } });
  }
});

// 「消息类型」关掉自动展开后（issue #34），**按需展开这条路必须还在** ——
// 关的是"入站顺手展开"，不是"模型想看时看不到"。哪天有人把同一个闸门也加到工具上，
// 这条用例会红。
test('关掉自动展开后，read_forward 按需展开照旧可用', async () => {
  const { updateConfig } = await import('../src/core/config.js');
  const calls = [];
  const entry = { mid: '-123', text: '[合并转发聊天记录]' };
  const ctx = {
    chatKey: 'group:1',
    store: {
      findByMid: () => entry,
      updateByMid: (_chat, _mid, patch) => { entry.text = patch.text; }
    },
    onebot: { call: async (action, args) => {
      calls.push([action, args]);
      if (action === 'get_msg') return { message: card };
      if (args.id === 'fresh-resource') return { messages };
      throw new Error('wrong lookup');
    } }
  };
  const tool = buildToolDefs().find((t) => t.name === 'read_forward');
  updateConfig({ messageTypes: { expandForward: false } });
  try {
    const result = await tool.execute(ctx, { messageId: '-123' });
    assert.equal(result.isError, undefined);
    assert.match(entry.text, /forward content/, '按需展开仍要写回存档');
  } finally {
    updateConfig({ messageTypes: { expandForward: true } });
  }
});

test('read_forward 存档已展开但带图：必须给出图片数量和看图提示', async () => {
  const entry = {
    mid: '-124', text: '[合并转发 共1条]\nA: [图片]',
    media: [{ kind: 'image', file: 'a.jpg', url: 'https://example.com/a.jpg' }]
  };
  const ctx = { chatKey: 'group:1', store: { findByMid: () => entry } };
  const tool = buildToolDefs().find((t) => t.name === 'read_forward');
  const result = await tool.execute(ctx, { messageId: '-124' });
  assert.equal(result.isError, undefined);
  const payload = JSON.parse(result.content);
  assert.equal(payload.images, 1);
  assert.match(payload.note, /get_message_images/, '不提示看图工具，模型会把 [图片] 当空内容');
  assert.match(payload.note, /#-124/);
});

test('字符串 CQ 合并转发节点：图片媒体不能只被剥成纯文本', async () => {
  const { expandForwardNodes } = await import('../src/onebot/onebot.js');
  const ex = await expandForwardNodes([{
    sender: { nickname: 'A' },
    message: '看这个[CQ:image,file=abc.jpg,url=https://example.com/a.jpg,summary=截图]'
  }]);
  assert.match(ex.text, /A: 看这个\[图片\]/);
  assert.deepEqual(ex.media.find((m) => m.kind === 'image'), {
    kind: 'image', file: 'abc.jpg', url: 'https://example.com/a.jpg', summary: '截图'
  });
});

test('CQ 码实体解码与文本段保留', async () => {
  const { parseCqSegments } = await import('../src/onebot/onebot.js');
  const segments = parseCqSegments('a&#44;b[CQ:image,file=x.jpg,url=https://e/x.jpg]c');
  assert.equal(segments[0].data.text, 'a,b');
  assert.equal(segments[1].type, 'image');
  assert.equal(segments[1].data.url, 'https://e/x.jpg');
  assert.equal(segments[2].data.text, 'c');
});

test('入站字符串消息统一解析成段：图片/@/引用不再丢', async () => {
  const { normalizeMessageSegments, extractMediaFromSegments, segmentsToText } = await import('../src/onebot/onebot.js');
  const segments = normalizeMessageSegments('看[CQ:image,file=x.jpg,url=https://e/x.jpg][CQ:at,qq=42]');
  assert.deepEqual(extractMediaFromSegments(segments), [
    { kind: 'image', file: 'x.jpg', url: 'https://e/x.jpg', summary: '' }
  ]);
  assert.equal(segments.some((s) => s.type === 'at' && s.data.qq === '42'), true);
  assert.equal(await segmentsToText(segments, { selfId: '42' }), '看[图片]@42');
  assert.equal(normalizeMessageSegments(null), null);
  assert.equal(normalizeMessageSegments([{ type: 'text', data: { text: 'x' } }])[0].data.text, 'x');
});

test('read_forward 把 CQ 字符串节点里的图片写进存档媒体', async () => {
  const entry = { mid: '-789', text: '[合并转发聊天记录]' };
  let patch = null;
  const ctx = {
    chatKey: 'group:1',
    store: {
      findByMid: () => entry,
      updateByMid: (_chat, _mid, next) => { patch = next; entry.text = next.text; }
    },
    onebot: { call: async (action, args) => {
      if (action === 'get_msg') return { message: card };
      if (args.id === 'fresh-resource') {
        return { messages: [{
          sender: { nickname: '图片作者' },
          message: '看这个[CQ:image,file=pic.jpg,url=https://example.com/pic.jpg,summary=截图]'
        }] };
      }
      throw new Error('wrong lookup');
    } }
  };
  const tool = buildToolDefs().find((t) => t.name === 'read_forward');
  const result = await tool.execute(ctx, { messageId: '-789' });
  assert.equal(result.isError, undefined, JSON.stringify(result));
  assert.match(entry.text, /看这个\[图片\]/);
  assert.deepEqual(patch.appendMedia.find((m) => m.kind === 'image'), {
    kind: 'image', file: 'pic.jpg', url: 'https://example.com/pic.jpg', summary: '截图'
  });
});

test('转发节点只给 file 时，get_message_images 会先向协议端换出可取地址', async () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z1ZkAAAAASUVORK5CYII=';
  const entry = {
    mid: '-790', text: '[合并转发 共1条]\nA: [图片]', eventKind: 'message',
    media: [{ kind: 'image', file: 'forward-image.image', url: '' }]
  };
  const calls = [];
  const ctx = {
    chatKey: 'group:1',
    store: { findByMid: () => entry, updateByMid: () => true },
    onebot: { call: async (action, args) => {
      calls.push([action, args]);
      // 这条消息没有可用的转发源：展开尝试失败后应回落到存档里的 file。
      if (action !== 'get_image') throw new Error('no forward source');
      assert.equal(args.file, 'forward-image.image');
      return { url: `base64://${png}` };
    } }
  };
  const tool = buildToolDefs().find((t) => t.name === 'get_message_images');
  const result = await tool.execute(ctx, { messageId: '-790' });
  assert.equal(result.isError, undefined, JSON.stringify(result));
  assert.ok(Array.isArray(result.content));
  assert.ok(result.content.some((part) => part.type === 'image_url' && /^data:image\//.test(part.image_url?.url || '')));
  assert.deepEqual(calls.filter(([action]) => action === 'get_image'), [['get_image', { file: 'forward-image.image' }]]);
});

test('旧记录已有直发图、get_msg 失败时，仍要尝试转发接口补齐内图', async () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z1ZkAAAAASUVORK5CYII=';
  const entry = {
    mid: '-795', text: '[合并转发 共1条]\nA: [图片]', eventKind: 'message',
    media: [{ kind: 'image', file: 'direct.jpg', url: `base64://${png}` }]
  };
  const ctx = {
    chatKey: 'group:1',
    store: { findByMid: () => entry, updateByMid: () => true },
    onebot: {
      // 刷新当前段失败，但 get_msg / get_forward_msg 仍能取回转发卡片和里面的图。
      getMsg: async () => { throw new Error('get_msg temporarily failed'); },
      call: async (action, args) => {
        if (action === 'get_msg') return { message: [{ type: 'forward', data: { id: 'res-old' } }] };
        if (action === 'get_forward_msg' && args.id === 'res-old') {
          return { messages: [{
            sender: { nickname: 'A' },
            message: [{ type: 'image', data: { file: 'inner.jpg', url: `base64://${png}` } }]
          }] };
        }
        throw new Error('unexpected lookup');
      }
    }
  };
  const tool = buildToolDefs().find((t) => t.name === 'get_message_images');
  const result = await tool.execute(ctx, { messageId: '-795' });
  assert.equal(result.isError, undefined, JSON.stringify(result));
  const images = result.content.filter((part) => part.type === 'image_url');
  assert.equal(images.length, 2, '已有直发图也要继续补转发内图');
});

test('关闭自动展开时，get_message_images 补图也要过关键词黑名单', async () => {
  const { updateConfig, getConfig } = await import('../src/core/config.js');
  const before = getConfig().store;
  updateConfig({ store: { ...before, blacklistKeywords: ['广告'] } });
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z1ZkAAAAASUVORK5CYII=';
  const entry = { mid: '-796', text: '[合并转发聊天记录]', eventKind: 'message', media: [] };
  let patch = null;
  const ctx = {
    chatKey: 'group:1',
    store: { findByMid: () => entry, updateByMid: (_c, _m, next) => { patch = next; } },
    onebot: {
      getMsg: async () => ({ message: [{ type: 'forward', data: { id: 'res-ad' } }] }),
      call: async () => ({ messages: [{
        sender: { nickname: 'A' },
        message: [
          { type: 'text', data: { text: '广告加群' } },
          { type: 'image', data: { file: 'ad.jpg', url: `base64://${png}` } }
        ]
      }] })
    }
  };
  try {
    const tool = buildToolDefs().find((t) => t.name === 'get_message_images');
    const result = await tool.execute(ctx, { messageId: '-796' });
    const parts = Array.isArray(result.content) ? result.content : [];
    assert.equal(parts.filter((part) => part.type === 'image_url').length, 0, '黑名单转发里的图不能交给模型');
    assert.equal(patch, null, '黑名单转发的展开结果不能写回存档');

    // 入库时还没有黑名单规则、图已经写进存档：之后新增规则也要拦住旧媒体。
    const stored = {
      mid: '-797', text: '[合并转发 共1条]\nA: 广告加群[图片]', eventKind: 'message',
      media: [{ kind: 'image', file: 'old-ad.jpg', url: `base64://${png}` }]
    };
    let oldPatch = null;
    ctx.store.findByMid = () => stored;
    ctx.store.updateByMid = (_c, _m, next) => { oldPatch = next; };
    const oldResult = await tool.execute(ctx, { messageId: '-797' });
    const oldParts = Array.isArray(oldResult.content) ? oldResult.content : [];
    assert.equal(oldParts.filter((part) => part.type === 'image_url').length, 0, '存档里的旧转发图也要过当前黑名单');
    assert.equal(oldPatch, null);

    // 占位符存档 + 预先写入过一张转发图：重新展开命中黑名单时，历史媒体也不能返回。
    const preloaded = {
      mid: '-798', text: '[合并转发聊天记录]', eventKind: 'message',
      media: [{ kind: 'image', file: 'preloaded-ad.jpg', url: `base64://${png}` }]
    };
    let preloadedPatch = null;
    ctx.store.findByMid = () => preloaded;
    ctx.store.updateByMid = (_c, _m, next) => { preloadedPatch = next; };
    ctx.onebot.getMsg = async () => ({ message: [{ type: 'forward', data: { id: 'res-ad-2' } }] });
    ctx.onebot.call = async () => ({ messages: [{
      sender: { nickname: 'A' },
      message: [
        { type: 'text', data: { text: '广告加群' } },
        { type: 'image', data: { file: 'ad-2.jpg', url: `base64://${png}` } }
      ]
    }] });
    const preloadedResult = await tool.execute(ctx, { messageId: '-798' });
    const preloadedParts = Array.isArray(preloadedResult.content) ? preloadedResult.content : [];
    assert.equal(preloadedParts.filter((part) => part.type === 'image_url').length, 0,
      '命中黑名单时不能返回历史转发媒体');
    assert.equal(preloadedPatch, null);

    // 占位符 + 缓存图，但协议端暂时取不到转发：没有过滤依据，也不能回退到缓存图。
    const unavailable = {
      mid: '-799', text: '[合并转发聊天记录]', eventKind: 'message',
      media: [{ kind: 'image', file: 'unverifiable.jpg', url: `base64://${png}` }]
    };
    ctx.store.findByMid = () => unavailable;
    ctx.onebot.getMsg = async () => { throw new Error('get_msg unavailable'); };
    ctx.onebot.call = async () => { throw new Error('get_forward unavailable'); };
    const unavailableResult = await tool.execute(ctx, { messageId: '-799' });
    const unavailableParts = Array.isArray(unavailableResult.content) ? unavailableResult.content : [];
    assert.equal(unavailableParts.filter((part) => part.type === 'image_url').length, 0,
      '无法重新校验的缓存图不能交给模型');

    // 混合消息：当前段确认的直发图要保留，只丢无法校验的转发缓存。
    const mixed = {
      mid: '-800', text: '[合并转发聊天记录]', eventKind: 'message',
      media: [{ kind: 'image', file: 'cached-forward.jpg', url: `base64://${png}` }]
    };
    ctx.store.findByMid = () => mixed;
    ctx.onebot.getMsg = async () => ({ message: [
      { type: 'image', data: { file: 'direct-confirmed.jpg', url: `base64://${png}` } },
      { type: 'forward', data: { id: 'res-unavailable' } }
    ] });
    ctx.onebot.call = async () => { throw new Error('forward unavailable'); };
    const mixedResult = await tool.execute(ctx, { messageId: '-800' });
    const mixedParts = Array.isArray(mixedResult.content) ? mixedResult.content : [];
    assert.equal(mixedParts.filter((part) => part.type === 'image_url').length, 1,
      '直发图不能因为转发接口失败被一起丢掉');
  } finally {
    updateConfig({ store: { ...getConfig().store, blacklistKeywords: before.blacklistKeywords || [] } });
  }
});

test('转发关键词在 200 字展示截断之后，也要按完整正文拦下图片', async () => {
  const { updateConfig, getConfig } = await import('../src/core/config.js');
  const before = getConfig().store;
  updateConfig({ store: { ...before, blacklistKeywords: ['广告'] } });
  try {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z1ZkAAAAASUVORK5CYII=';
    const entry = { mid: '-803', text: '[合并转发聊天记录]', eventKind: 'message', media: [] };
    let patch = null;
    const ctx = {
      chatKey: 'group:1',
      store: {
        findByMid: () => entry,
        updateByMid: (_chat, _mid, next) => { patch = next; }
      },
      onebot: {
        getMsg: async () => ({ message: [{ type: 'forward', data: { id: 'res-late-ad' } }] }),
        call: async () => ({ messages: [{
          sender: { nickname: 'A' },
          message: [
            { type: 'text', data: { text: `${'正常内容'.repeat(60)}广告加群` } },
            { type: 'image', data: { file: 'late-ad.jpg', url: `base64://${png}` } }
          ]
        }] })
      }
    };
    const tool = buildToolDefs().find((t) => t.name === 'get_message_images');
    const result = await tool.execute(ctx, { messageId: '-803' });
    const parts = Array.isArray(result.content) ? result.content : [];
    assert.equal(parts.filter((part) => part.type === 'image_url').length, 0,
      '关键词在展示截断之后也要命中，图片不能交给模型');
    assert.equal(patch, null, '命中关键词的展开结果不能写回存档');
  } finally {
    updateConfig({ store: { ...getConfig().store, blacklistKeywords: before.blacklistKeywords || [] } });
  }
});

test('转发关键词在展示封顶点之后的节点里也要拦住图片', async () => {
  const { updateConfig, getConfig } = await import('../src/core/config.js');
  const before = getConfig().store;
  updateConfig({ store: { ...before, blacklistKeywords: ['广告'] } });
  try {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z1ZkAAAAASUVORK5CYII=';
    const entry = { mid: '-806', text: '[合并转发聊天记录]', eventKind: 'message', media: [] };
    let patch = null;
    const messages = Array.from({ length: 35 }, (_, i) => ({
      sender: { nickname: `N${i}` },
      message: i === 34
        ? [
          { type: 'text', data: { text: '普通内容 广告加群' } },
          { type: 'image', data: { file: 'late-node-ad.jpg', url: `base64://${png}` } }
        ]
        : [{ type: 'text', data: { text: `普通内容${i}` } }]
    }));
    const ctx = {
      chatKey: 'group:1',
      store: {
        findByMid: () => entry,
        updateByMid: (_chat, _mid, next) => { patch = next; }
      },
      onebot: {
        getMsg: async () => ({ message: [{ type: 'forward', data: { id: 'res-late-node' } }] }),
        call: async () => ({ messages })
      }
    };
    const tool = buildToolDefs().find((t) => t.name === 'get_message_images');
    const result = await tool.execute(ctx, { messageId: '-806' });
    const parts = Array.isArray(result.content) ? result.content : [];
    assert.equal(parts.filter((part) => part.type === 'image_url').length, 0,
      '第 34 条里的关键词也要命中，图片不能交给模型');
    assert.equal(patch, null, '命中关键词的展开结果不能写回存档');
  } finally {
    updateConfig({ store: { ...getConfig().store, blacklistKeywords: before.blacklistKeywords || [] } });
  }
});

test('旧存档只有展开文字时，get_message_images 会重新展开转发补图', async () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z1ZkAAAAASUVORK5CYII=';
  const entry = { mid: '-792', text: '[合并转发 共1条]\nA: [图片]', eventKind: 'message', media: [] };
  let patch = null;
  const ctx = {
    chatKey: 'group:1',
    store: {
      findByMid: () => entry,
      updateByMid: (_chat, _mid, next) => { patch = next; }
    },
    onebot: {
      getMsg: async () => ({ message: [{ type: 'forward', data: { id: 'res-old' } }] }),
      call: async (action, args) => {
        assert.equal(action, 'get_forward_msg');
        assert.equal(args.id, 'res-old');
        return { messages: [{
          sender: { nickname: 'A' },
          message: [{ type: 'image', data: { file: 'old.jpg', url: `base64://${png}` } }]
        }] };
      }
    }
  };
  const tool = buildToolDefs().find((t) => t.name === 'get_message_images');
  const result = await tool.execute(ctx, { messageId: '-792' });
  assert.equal(result.isError, undefined, JSON.stringify(result));
  assert.ok(result.content.some((part) => part.type === 'image_url'), '旧存档要能补回转发内图');
  assert.equal(patch?.appendMedia?.[0]?.file, 'old.jpg', '补回的图片要写回存档');
});

test('直发图与转发内图混在同一条消息：两张都要交给模型', async () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z1ZkAAAAASUVORK5CYII=';
  const entry = {
    mid: '-793', text: '[合并转发 共1条]\nA: [图片]', eventKind: 'message',
    media: [
      { kind: 'image', file: 'direct.jpg', url: `base64://${png}` },
      { kind: 'image', file: 'forward.jpg', url: `base64://${png}` }
    ]
  };
  const ctx = {
    chatKey: 'group:1',
    store: { findByMid: () => entry, updateByMid: () => true },
    onebot: {
      // get_msg 只拿得到"直发图 + 转发卡片"，转发内图必须靠再展开才能拿到。
      getMsg: async () => ({ message: [
        { type: 'image', data: { file: 'direct.jpg', url: `base64://${png}` } },
        { type: 'forward', data: { id: 'res-mix' } }
      ] }),
      call: async () => ({ messages: [{
        sender: { nickname: 'A' },
        message: [{ type: 'image', data: { file: 'forward.jpg', url: `base64://${png}` } }]
      }] })
    }
  };
  const tool = buildToolDefs().find((t) => t.name === 'get_message_images');
  const result = await tool.execute(ctx, { messageId: '-793' });
  assert.equal(result.isError, undefined, JSON.stringify(result));
  const images = result.content.filter((part) => part.type === 'image_url');
  assert.equal(images.length, 2, '直发图不能被转发刷新覆盖掉');
});

test('内层转发读取失败时，只返回本轮已核实的媒体，不合并旧缓存', async () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z1ZkAAAAASUVORK5CYII=';
  const entry = {
    mid: '-801', text: '[合并转发 共1条]\nA: 外层正常文字', eventKind: 'message',
    media: [{ kind: 'image', file: 'old-filtered.jpg', url: `base64://${png}` }]
  };
  let patch = null;
  const onebot = {
    getMsg: async () => ({ message: [{ type: 'forward', data: { id: 'res-outer' } }] }),
    call: async (action, args) => {
      assert.equal(action, 'get_forward_msg');
      if (args.id === 'res-inner') throw new Error('inner unavailable');
      assert.equal(args.id, 'res-outer');
      return { messages: [{
        sender: { nickname: 'A' },
        message: [
          { type: 'text', data: { text: '外层正常文字' } },
          { type: 'forward', data: { id: 'res-inner' } }
        ]
      }] };
    }
  };
  const store = { updateByMid: (_chat, _mid, next) => { patch = next; } };
  const media = await refreshMessageMedia({ onebot, store, chatKey: 'group:1', entry });
  assert.equal(media.length, 0, '内层没读到，旧缓存不能被当成已核实媒体返回');
  assert.equal(patch, null, '部分展开不应把未核实的旧缓存写回存档');
});

test('黑名单扫描覆盖展示封顶点之后的节点和完整正文', async () => {
  const { expandForwardNodes } = await import('../src/onebot/onebot.js');
  // 默认 maxNodes=30：第 34 条不会出现在展示文本里，但必须进入 fullText。
  const many = Array.from({ length: 35 }, (_, i) => ({
    sender: { nickname: `N${i}` },
    message: [{ type: 'text', data: { text: i === 33 ? '普通内容 广告加群' : `普通内容${i}` } }]
  }));
  const byNodes = await expandForwardNodes(many);
  assert.doesNotMatch(byNodes.text, /N33:/, '展示受 maxNodes 限制');
  assert.match(byNodes.fullText, /广告加群/, '封顶点之后的节点也要进入扫描正文');

  // maxChars=3000：每条约 300 字，后面的节点同样不能漏扫。
  const long = Array.from({ length: 20 }, (_, i) => ({
    sender: { nickname: `L${i}` },
    message: [{ type: 'text', data: { text: `${'正常内容'.repeat(75)}${i === 19 ? '广告加群' : ''}` } }]
  }));
  const byChars = await expandForwardNodes(long);
  assert.doesNotMatch(byChars.text, /L19:/, '展示受 maxChars 限制');
  assert.match(byChars.fullText, /广告加群/, '字数封顶点之后的节点也要进入扫描正文');
});

test('展示封顶点之后的嵌套转发也要扫描内层正文', async () => {
  const { expandForwardNodes } = await import('../src/onebot/onebot.js');
  const nodes = Array.from({ length: 35 }, (_, i) => ({
    sender: { nickname: `N${i}` },
    message: i === 34
      ? [{ type: 'forward', data: { id: 'res-late-inner' } }]
      : [{ type: 'text', data: { text: `普通内容${i}` } }]
  }));
  const calls = [];
  const ex = await expandForwardNodes(nodes, {
    fetchNested: async (rid) => {
      calls.push(rid);
      return [{
        sender: { nickname: '内层' },
        message: [{ type: 'text', data: { text: '普通内容 广告加群' } }]
      }];
    }
  });
  assert.ok(calls.includes('res-late-inner'), '封顶点之后的内层也要读取');
  assert.match(ex.fullText, /广告加群/, '内层正文也要进入扫描正文');
});

test('直发图只有 file 没有 URL 时，转发失败也要保留', async () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z1ZkAAAAASUVORK5CYII=';
  const entry = { mid: '-804', text: '[合并转发聊天记录]', eventKind: 'message', media: [] };
  const ctx = {
    chatKey: 'group:1',
    store: { findByMid: () => entry, updateByMid: () => true },
    onebot: {
      getMsg: async () => ({ message: [
        { type: 'image', data: { file: 'direct-file-only.jpg' } },
        { type: 'forward', data: { id: 'res-fail' } }
      ] }),
      call: async (action, args) => {
        if (action === 'get_image' && args.file === 'direct-file-only.jpg') return { url: `base64://${png}` };
        throw new Error('forward unavailable');
      }
    }
  };
  const tool = buildToolDefs().find((t) => t.name === 'get_message_images');
  const result = await tool.execute(ctx, { messageId: '-804' });
  const images = result.content.filter((part) => part.type === 'image_url');
  assert.equal(images.length, 1, '只有 file 的直发图也是本轮已核实的媒体');
});

test('配了黑名单时，无法重新展开的已展开存档不再返回缓存图', async () => {
  const { updateConfig, getConfig } = await import('../src/core/config.js');
  const before = getConfig().store;
  updateConfig({ store: { ...before, blacklistKeywords: ['广告'] } });
  try {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z1ZkAAAAASUVORK5CYII=';
    const entry = {
      mid: '-805', text: '[合并转发 共1条]\nA: 正常内容', eventKind: 'message',
      media: [{ kind: 'image', file: 'cached-unverified.jpg', url: `base64://${png}` }]
    };
    const ctx = {
      chatKey: 'group:1',
      store: { findByMid: () => entry, updateByMid: () => true },
      onebot: {
        getMsg: async () => { throw new Error('source expired'); },
        call: async () => { throw new Error('forward unavailable'); }
      }
    };
    const tool = buildToolDefs().find((t) => t.name === 'get_message_images');
    const result = await tool.execute(ctx, { messageId: '-805' });
    const parts = Array.isArray(result.content) ? result.content : [];
    assert.equal(parts.filter((part) => part.type === 'image_url').length, 0,
      '无法重新核验的缓存图不能交给模型');
  } finally {
    updateConfig({ store: { ...getConfig().store, blacklistKeywords: before.blacklistKeywords || [] } });
  }
});

test('新查到的同名文件没有地址时，保留缓存里可用的图片地址', async () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z1ZkAAAAASUVORK5CYII=';
  const entry = {
    mid: '-807', text: '[合并转发聊天记录]', eventKind: 'message',
    media: [{ kind: 'image', file: 'same-image.jpg', url: `base64://${png}` }]
  };
  const ctx = {
    chatKey: 'group:1',
    store: { findByMid: () => entry, updateByMid: () => true },
    onebot: {
      getMsg: async () => ({ message: [
        { type: 'image', data: { file: 'same-image.jpg' } },
        { type: 'forward', data: { id: 'res-merge-fail' } }
      ] }),
      call: async () => { throw new Error('get_image/forward unavailable'); }
    }
  };
  const tool = buildToolDefs().find((t) => t.name === 'get_message_images');
  const result = await tool.execute(ctx, { messageId: '-807' });
  const images = result.content.filter((part) => part.type === 'image_url');
  assert.equal(images.length, 1, '新记录只有 file 时不能盖掉缓存里的可用地址');
});

test('新地址解码失败时回退到缓存地址', async () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z1ZkAAAAASUVORK5CYII=';
  const entry = {
    mid: '-808', text: '[合并转发聊天记录]', eventKind: 'message',
    media: [{ kind: 'image', file: 'pic.jpg', url: `base64://${png}` }]
  };
  const ctx = {
    chatKey: 'group:1',
    store: { findByMid: () => entry, updateByMid: () => true },
    onebot: {
      getMsg: async () => ({ message: [{ type: 'image', data: { file: 'pic.jpg', url: 'base64://' } }] }),
      call: async (action) => {
        if (action === 'get_image') return { url: `base64://${png}` };
        throw new Error('forward unavailable');
      }
    }
  };
  const tool = buildToolDefs().find((t) => t.name === 'get_message_images');
  const result = await tool.execute(ctx, { messageId: '-808' });
  assert.equal(result.content.filter((part) => part.type === 'image_url').length, 1);
});

test('缓存地址也坏掉时按 file 向协议端换地址', async () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z1ZkAAAAASUVORK5CYII=';
  const entry = {
    mid: '-809', text: '[合并转发聊天记录]', eventKind: 'message',
    media: [{ kind: 'image', file: 'bad-cache.jpg', url: 'base64://' }]
  };
  const ctx = {
    chatKey: 'group:1',
    store: { findByMid: () => entry, updateByMid: () => true },
    onebot: {
      getMsg: async () => ({ message: [{ type: 'image', data: { file: 'bad-cache.jpg' } }] }),
      call: async (action, args) => {
        if (action === 'get_image' && args.file === 'bad-cache.jpg') return { url: `base64://${png}` };
        throw new Error('forward unavailable');
      }
    }
  };
  const tool = buildToolDefs().find((t) => t.name === 'get_message_images');
  const result = await tool.execute(ctx, { messageId: '-809' });
  assert.equal(result.content.filter((part) => part.type === 'image_url').length, 1);
});

test('节点只有嵌套转发时也要展开，并把内层图片带回外层', async () => {
  const { expandForwardNodes } = await import('../src/onebot/onebot.js');
  const outer = [{ sender: { nickname: '外层' }, message: [{ type: 'forward', data: { id: 'inner-only' } }] }];
  const ex = await expandForwardNodes(outer, {
    fetchNested: async () => [{
      sender: { nickname: '内层' },
      message: [{ type: 'image', data: { file: 'inner.jpg', url: 'https://example.com/inner.jpg' } }]
    }]
  });
  assert.match(ex.text, /↳ \[合并转发 共1条\]/);
  assert.match(ex.text, /内层: \[图片\]/);
  assert.ok(ex.media.some((m) => m.kind === 'image' && m.url === 'https://example.com/inner.jpg'),
    '内层图片不能被丢掉');
});

test('read_forward：展开期间撤回，晚到回包不能把正文/图片写回', async () => {
  const entry = { mid: '-784', text: '', eventKind: 'message', media: [] };
  let recalled = false;
  const store = {
    findByMid: () => (recalled
      ? { ...entry, text: '[消息已撤回]', eventKind: 'recalled', media: [] }
      : { ...entry }),
    updateByMid: (chatKey, mid, patch) => {
      if (recalled) return false;
      Object.assign(entry, patch);
      return true;
    }
  };
  const ctx = {
    chatKey: 'group:1',
    store,
    onebot: {
      call: async () => {
        recalled = true;
        return { messages: [{ sender: { nickname: 'x' }, message: [{ type: 'text', data: { text: '迟到正文' } }] }] };
      }
    }
  };
  const tool = buildToolDefs().find((t) => t.name === 'read_forward');
  const result = await tool.execute(ctx, { messageId: '-784' });
  assert.equal(result.isError, true);
  assert.match(String(result.content), /撤回/);
  assert.equal(entry.text, '', '已撤回后不能再写入正文');
  assert.deepEqual(entry.media, [], '已撤回后不能再追回媒体');
});
