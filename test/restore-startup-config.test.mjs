import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-restore-startup-'));
const dataDir = path.join(root, 'data');
process.env.QQ_AGENT_DATA_DIR = dataDir;
process.env.QQ_AGENT_SKIP_INDEX_WARM = '1';
process.on('exit', () => fs.rmSync(root, { recursive: true, force: true }));

const { dataDirLockDir, dataDirLockKey } = await import('../src/core/instance-lock.js');
const { writeRestoreJournal } = await import('../src/core/restore-journal.js');
const { createApp } = await import('../src/console/app.js');

test('启动先收口 restore journal，再加载恢复后的配置端口', async (t) => {
  const target = dataDir;
  const staging = `${target}.restore-staging-test`;
  fs.mkdirSync(staging, { recursive: true });
  fs.writeFileSync(path.join(staging, 'config.json'), JSON.stringify({
    server: { host: '127.0.0.1', port: 5757, token: 'restored-token' },
    runtime: { mode: 'observe' }
  }));
  const lockDir = dataDirLockDir(target);
  const key = dataDirLockKey(target);
  const pre = `${target}.pre-restore-test`;
  writeRestoreJournal(lockDir, key, { target, pre, staging, phase: 'swapping' });
  const app = createApp({ log: () => {} });
  t.after(async () => { await app.stop().catch(() => {}); });
  assert.equal(app.getConfig().server.port, 5757, '运行配置必须是恢复后的端口，不是默认 3210');
  assert.equal(app.getConfig().server.token, 'restored-token');
});
