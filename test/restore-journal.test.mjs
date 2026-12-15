import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const {
  writeRestoreJournal, recoverRestoreJournal, restoreJournalPath
} = await import('../src/core/restore-journal.js');
const { acquireDataDirTransitionLock, dataDirLockDir, dataDirLockKey } = await import('../src/core/instance-lock.js');

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-restore-journal-'));
  const target = path.join(root, 'data');
  const pre = `${target}.pre-restore-20261211-120000`;
  const staging = `${target}.restore-staging-20261211-120000`;
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, 'config.json'), '{"old":true}');
  const lockDir = path.join(root, 'locks');
  const key = 'journal-test';
  writeRestoreJournal(lockDir, key, { target, pre, staging, phase: 'swapping' });
  return { root, target, pre, staging, lockDir, key };
}

test('restore journal：目标还在时清掉 staging，保留原目录', (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.root, { recursive: true, force: true }));
  fs.mkdirSync(f.staging, { recursive: true });
  fs.writeFileSync(path.join(f.staging, 'new.txt'), 'new');
  const r = recoverRestoreJournal({ dataDir: f.target, lockDir: f.lockDir, key: f.key });
  assert.equal(r.recovered, true);
  assert.equal(r.action, 'kept-target');
  assert.equal(fs.existsSync(f.staging), false);
  assert.equal(fs.readFileSync(path.join(f.target, 'config.json'), 'utf8'), '{"old":true}');
  assert.equal(fs.existsSync(restoreJournalPath(f.lockDir, f.key)), false);
});

test('restore journal：目标缺失时把完整 staging 换上去', (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.root, { recursive: true, force: true }));
  fs.rmSync(f.target, { recursive: true, force: true });
  fs.mkdirSync(f.staging, { recursive: true });
  fs.writeFileSync(path.join(f.staging, 'config.json'), '{"new":true}');
  fs.mkdirSync(f.pre, { recursive: true });
  fs.writeFileSync(path.join(f.pre, 'config.json'), '{"old":true}');
  const r = recoverRestoreJournal({ dataDir: f.target, lockDir: f.lockDir, key: f.key });
  assert.equal(r.action, 'promoted-staging');
  assert.equal(fs.readFileSync(path.join(f.target, 'config.json'), 'utf8'), '{"new":true}');
  assert.equal(fs.existsSync(f.staging), false);
  assert.equal(fs.existsSync(f.pre), true, '旧目录仍应保留作快照');
});

test('restore journal：staging 也没了时把 pre 换回来', (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.root, { recursive: true, force: true }));
  fs.rmSync(f.target, { recursive: true, force: true });
  fs.mkdirSync(f.pre, { recursive: true });
  fs.writeFileSync(path.join(f.pre, 'config.json'), '{"old":true}');
  const r = recoverRestoreJournal({ dataDir: f.target, lockDir: f.lockDir, key: f.key });
  assert.equal(r.action, 'restored-previous');
  assert.equal(fs.readFileSync(path.join(f.target, 'config.json'), 'utf8'), '{"old":true}');
});

test('restore journal：目标不匹配时拒绝，不能把别的目录 rename 走', (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.root, { recursive: true, force: true }));
  const other = path.join(f.root, 'other');
  const r = recoverRestoreJournal({ dataDir: other, lockDir: f.lockDir, key: f.key });
  assert.match(r.error, /目标不匹配/);
});

test('拿到交接锁时自动收口上一次中断的 restore', (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.root, { recursive: true, force: true }));
  fs.rmSync(f.target, { recursive: true, force: true });
  fs.mkdirSync(f.staging, { recursive: true });
  fs.writeFileSync(path.join(f.staging, 'config.json'), '{"new":true}');
  const lockDir = dataDirLockDir(f.target);
  const key = dataDirLockKey(f.target);
  writeRestoreJournal(lockDir, key, { target: f.target, pre: f.pre, staging: f.staging, phase: 'swapping' });
  const lock = acquireDataDirTransitionLock(f.target, { timeoutMs: 2000 });
  try {
    assert.equal(fs.readFileSync(path.join(f.target, 'config.json'), 'utf8'), '{"new":true}');
  } finally {
    lock.release();
  }
});

test('restore journal：copying 阶段的半套 staging 不能被提升', (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.root, { recursive: true, force: true }));
  fs.rmSync(f.target, { recursive: true, force: true });
  fs.mkdirSync(f.staging, { recursive: true });
  fs.writeFileSync(path.join(f.staging, 'config.json'), '{"partial":true}');
  fs.mkdirSync(f.pre, { recursive: true });
  fs.writeFileSync(path.join(f.pre, 'config.json'), '{"old":true}');
  writeRestoreJournal(f.lockDir, f.key, {
    target: f.target, pre: f.pre, staging: f.staging, phase: 'copying'
  });
  const r = recoverRestoreJournal({ dataDir: f.target, lockDir: f.lockDir, key: f.key });
  assert.equal(r.action, 'restored-previous');
  assert.equal(fs.readFileSync(path.join(f.target, 'config.json'), 'utf8'), '{"old":true}');
  assert.equal(fs.existsSync(f.staging), true, '半套 staging 留给人工检查，不能静默启用');
});

test('软链数据目录：目标暂时不存在时也能按真实路径收口', { skip: process.platform !== 'linux' }, (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-restore-symlink-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const real = path.join(root, 'real-data');
  const link = path.join(root, 'data-link');
  fs.symlinkSync(real, link, 'dir');
  fs.mkdirSync(real, { recursive: true });
  const staging = `${real}.restore-staging-test`;
  fs.mkdirSync(staging, { recursive: true });
  fs.writeFileSync(path.join(staging, 'config.json'), '{"new":true}');
  const pre = `${real}.pre-restore-test`;
  fs.mkdirSync(pre, { recursive: true });
  fs.writeFileSync(path.join(pre, 'config.json'), '{"old":true}');
  const lockDir = path.join(root, 'locks');
  const key = 'symlink-test';
  writeRestoreJournal(lockDir, key, { target: real, pre, staging, phase: 'swapping' });
  fs.rmSync(real, { recursive: true, force: true });
  const r = recoverRestoreJournal({ dataDir: link, lockDir, key });
  assert.equal(r.action, 'promoted-staging');
  assert.equal(fs.readFileSync(path.join(link, 'config.json'), 'utf8'), '{"new":true}');
});
