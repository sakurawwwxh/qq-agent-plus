import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, after } from 'node:test';
import { startAppWithPortRetry } from './helpers/port.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-config-secret-rebind-'));
process.env.QQ_AGENT_DATA_DIR = root;
const { DEFAULT_CONFIG, updateConfig, getConfig, reloadConfig } = await import('../src/core/config.js');
const { createApp } = await import('../src/console/app.js');
after(() => {
  fs.rmSync(root, { recursive: true, force: true });
  reloadConfig();
});

test('设置回传掩码时，密钥只跟随同一个服务目标恢复', async (t) => {
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.server = { ...cfg.server, host: '127.0.0.1', token: '' };
  cfg.runtime.mode = 'observe';
  cfg.onebot.wsUrl = 'ws://127.0.0.1:1';
  cfg.onebot.httpUrl = 'http://127.0.0.1:1';
  cfg.webSearch = {
    ...cfg.webSearch,
    providers: [{
      id: 'sp-keep', name: 'keep', type: 'openai',
      baseUrl: 'https://search.example.com/v1', apiKey: 'sk-keep', count: 6, timeoutMs: 20000
    }]
  };
  cfg.mcp = {
    ...cfg.mcp,
    servers: [{
      id: 'm-keep', name: 'm-keep', transport: 'stdio', command: 'npx',
      args: ['server', '--token', 'sk-arg'], env: { API_KEY: 'sk-env' }
    }, {
      // 老配置/文档允许省掉 transport；控制台保存总会显式带 stdio。
      id: 'm-legacy', name: 'm-legacy', command: 'npx',
      args: ['server', '--token', 'sk-legacy-arg'], env: { API_KEY: 'sk-legacy' }
    }]
  };

  let app = null;
  const started = await startAppWithPortRetry({
    create: (port) => {
      cfg.server = { ...cfg.server, port };
      updateConfig(cfg);
      app = createApp({ log: () => {} });
      return app;
    }
  });
  app = started.app;
  const port = started.port;
  t.after(async () => { await app.stop(); });

  const request = async (route, body) => {
    const response = await fetch(`http://127.0.0.1:${port}${route}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    return { status: response.status, body: await response.json() };
  };
  const provider = () => getConfig().webSearch.providers.find((item) => item.id === 'sp-keep');
  const mcpServer = () => getConfig().mcp.servers.find((item) => item.id === 'm-keep');

  let response = await request('/api/config', {
    webSearch: { providers: [{ id: 'sp-keep', type: 'openai', baseUrl: 'https://search.example.com/v1', apiKey: '******' }] }
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(provider().apiKey, 'sk-keep', '同一 type+host 应恢复旧 Key');

  response = await request('/api/config', {
    webSearch: { providers: [{ id: 'sp-keep', type: 'openai', baseUrl: 'https://evil.example.com/v1', apiKey: '******' }] }
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(provider().apiKey, undefined, '换 host 后不能把旧 Key 带给新端点');

  response = await request('/api/config', {
    webSearch: { providers: [{ id: 'sp-new', type: 'openai', baseUrl: 'https://new.example.com/v1', apiKey: '******' }] }
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const added = getConfig().webSearch.providers.find((item) => item.id === 'sp-new');
  assert.equal(added?.apiKey, undefined, '新增服务没有旧 Key 可恢复，也不能报 500');

  response = await request('/api/config', {
    mcp: {
      servers: [
        { id: 'm-keep', transport: 'stdio', command: 'npx', args: ['server', '--token', '******'], env: { API_KEY: '******' } },
        { id: 'm-legacy', command: 'npx', args: ['server', '--token', '******'], env: { API_KEY: '******' } }
      ]
    }
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const legacy = getConfig().mcp.servers.find((item) => item.id === 'm-legacy');
  assert.equal(legacy.env.API_KEY, 'sk-legacy', '缺省 transport 的老 server 也要能恢复 env 密钥');
  assert.equal(legacy.args[2], 'sk-legacy-arg', '缺省 transport 的老 server 也要能恢复 args 密钥');

  response = await request('/api/config', {
    mcp: { servers: [{ id: 'm-keep', transport: 'stdio', command: 'npx', args: ['server', '--token', '******'], env: { API_KEY: '******' } }] }
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  let server = mcpServer();
  assert.equal(server.env.API_KEY, 'sk-env', 'command 未变时恢复 env 密钥');
  assert.equal(server.args[2], 'sk-arg', 'command 未变时恢复 args 密钥');

  response = await request('/api/config', {
    mcp: { servers: [{ id: 'm-keep', transport: 'stdio', command: 'node', args: ['server', '--token', '******'], env: { API_KEY: '******', ['__proto__']: '******' } }] }
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  server = mcpServer();
  assert.equal(Object.hasOwn(server.env, 'API_KEY'), false, 'command 变了就不能恢复旧 env 密钥');
  assert.equal(server.args[2], undefined, 'command 变了就不能恢复旧 args 密钥');
  assert.equal(Object.hasOwn(server.env, '__proto__'), false, '原型键不能写进配置');

  response = await request('/api/config', {
    mcp: { servers: [{ id: 'm-new', transport: 'stdio', command: 'node', args: ['server', '--token', '******'], env: { SAFE: 'ok', API_KEY: '******', ['__proto__']: '******' } }] }
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const fresh = getConfig().mcp.servers.find((item) => item.id === 'm-new');
  assert.equal(fresh.env.SAFE, 'ok');
  assert.equal(Object.hasOwn(fresh.env, 'API_KEY'), false, '新 server 的掩码不能落盘');
  assert.equal(Object.hasOwn(fresh.env, '__proto__'), false, '新 server 也不能写原型键');
  assert.deepEqual(fresh.args, ['server', '--token'], '新 server 恢复不了的掩码参数直接丢掉');
});
