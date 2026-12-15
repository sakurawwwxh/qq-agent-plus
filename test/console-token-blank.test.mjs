import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-blank-token-'));
process.env.QQ_AGENT_DATA_DIR = root;
process.on('exit', () => fs.rmSync(root, { recursive: true, force: true }));

const { DEFAULT_CONFIG, updateConfig } = await import('../src/core/config.js');

test('纯空白 server.token 在保存层被拒绝，避免插件门禁误判为已设令牌', () => {
  assert.throws(
    () => updateConfig({
      ...DEFAULT_CONFIG,
      server: { ...DEFAULT_CONFIG.server, host: '127.0.0.1', token: '   ' }
    }),
    /cannot be blank/
  );
});
