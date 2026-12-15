import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { verifyBackupConfig } from '../src/core/backup-config.js';

test('备份 config.json 预检兼容 UTF-8 BOM', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-backup-config-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'config.json'), '\uFEFF{"server":{"port":5757}}\n');
  assert.deepEqual(verifyBackupConfig(dir), { ok: true, message: '' });
});
