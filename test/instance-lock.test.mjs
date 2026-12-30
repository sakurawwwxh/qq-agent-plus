// 数据目录单实例锁（2026-10-31 复审）：
// 同一数据目录第二个实例必须拒绝启动；陈旧 pid / 损坏锁自动接管；stop 只删自己的锁。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-instance-lock-'));
process.env.QQ_AGENT_DATA_DIR = root;
process.env.QQ_AGENT_SKIP_INDEX_WARM = '1';
process.on('exit', () => { try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* 忽略 */ } });

const { acquireInstanceLock, acquireDataDirTransitionLock, dataDirLockKey, dataDirLockDir } = await import('../src/core/instance-lock.js');
const lockModuleUrl = pathToFileURL(path.resolve('src/core/instance-lock.js')).href;

/** 从**另一个进程**尝试拿锁；返回 { code, out }。 */
function acquireInChild(dir) {
  const script = `import { acquireInstanceLock } from ${JSON.stringify(lockModuleUrl)};
    try { const h = acquireInstanceLock(${JSON.stringify(dir)}); h.release(); console.log('ACQUIRED'); }
    catch (error) { console.log(error.code || error.message); process.exit(3); }`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
  return { code: result.status, out: `${result.stdout}${result.stderr}` };
}

function lockFile(dir) { return path.join(dir, '.server.lock'); }
function freePort() {
  return new Promise((resolve) => {
    const server = http.createServer();
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

test('跨进程互斥；同进程可重入；release 后可重新获取', () => {
  const dir = path.join(root, 'unit');
  const first = acquireInstanceLock(dir);
  assert.equal(fs.existsSync(lockFile(dir)), true);
  const child = acquireInChild(dir);
  assert.equal(child.code, 3, child.out);
  assert.match(child.out, /E_INSTANCE_LOCKED/);

  // 同进程重入：测试/脚本会在一个进程里创建多个 createApp
  const second = acquireInstanceLock(dir);
  assert.equal(first.release(), true);
  assert.equal(fs.existsSync(lockFile(dir)), true, '还剩一个持有者，锁不能提前删');
  assert.equal(second.release(), true);
  assert.equal(fs.existsSync(lockFile(dir)), false);

  const third = acquireInstanceLock(dir);
  assert.equal(third.release(), true);
});

test('同一物理目录的不同路径拼写共享同一持锁引用', { skip: process.platform !== 'win32' }, () => {
  const dir = path.join(root, 'case-spelling');
  const first = acquireInstanceLock(dir);
  const second = acquireInstanceLock(dir.toUpperCase());
  assert.equal(first.release(), true);
  assert.equal(fs.existsSync(lockFile(dir)), true, '第二个引用还在，不能提前删锁');
  assert.equal(second.release(), true);
  assert.equal(fs.existsSync(lockFile(dir)), false);
});

test('恢复交接锁：restore 持锁时启动方等待，释放后启动成功', async () => {
  const dir = path.join(root, 'transition-wait');
  const hold = acquireDataDirTransitionLock(dir);
  const script = `import { acquireInstanceLock } from ${JSON.stringify(lockModuleUrl)};
    try { const h = acquireInstanceLock(${JSON.stringify(dir)}); console.log('ACQUIRED'); h.release(); process.exit(0); }
    catch (error) { console.log(error.code || error.message); process.exit(3); }`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (chunk) => { out += chunk; });
  child.stderr.on('data', (chunk) => { out += chunk; });
  await new Promise((resolve) => setTimeout(resolve, 250));
  try {
    assert.equal(child.exitCode, null, `交接锁被持有时启动方不能继续：${out}`);
    hold.release();
    await new Promise((resolve) => child.once('close', resolve));
    assert.match(out, /ACQUIRED/);
  } finally {
    hold.release();
    child.kill();
  }
});

test('软链和真实路径共用同一把恢复交接锁', { skip: process.platform !== 'linux' }, async () => {
  const real = path.join(root, 'transition-real');
  const link = path.join(root, 'transition-link');
  fs.mkdirSync(real, { recursive: true });
  fs.symlinkSync(real, link, 'dir');
  assert.equal(dataDirLockKey(real), dataDirLockKey(link), '不同路径拼写必须用同一实例 ID');
  const hold = acquireDataDirTransitionLock(real);
  const script = `import { acquireInstanceLock } from ${JSON.stringify(lockModuleUrl)};
    const h = acquireInstanceLock(${JSON.stringify(link)}); console.log('ACQUIRED'); h.release();`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (chunk) => { out += chunk; });
  child.stderr.on('data', (chunk) => { out += chunk; });
  await new Promise((resolve) => setTimeout(resolve, 250));
  try {
    assert.equal(child.exitCode, null, `软链路径不能绕过真实路径的交接锁：${out}`);
    hold.release();
    await new Promise((resolve) => child.once('close', resolve));
    assert.match(out, /ACQUIRED/);
  } finally {
    hold.release();
    child.kill();
  }
});

test('父目录不可写时用共享 QQ_AGENT_LOCK_DIR，不回退进程临时目录', { skip: process.platform !== 'linux' }, (t) => {
  const parent = path.join(root, 'readonly-parent');
  const data = path.join(parent, 'data');
  const shared = path.join(root, 'shared-locks');
  fs.mkdirSync(data, { recursive: true });
  fs.mkdirSync(shared, { recursive: true });
  fs.chmodSync(parent, 0o555);
  const before = process.env.QQ_AGENT_LOCK_DIR;
  process.env.QQ_AGENT_LOCK_DIR = shared;
  t.after(() => {
    if (before === undefined) delete process.env.QQ_AGENT_LOCK_DIR;
    else process.env.QQ_AGENT_LOCK_DIR = before;
    try { fs.chmodSync(parent, 0o755); } catch { /* 忽略 */ }
  });
  const handle = acquireInstanceLock(data);
  assert.equal(handle.release(), true);
});

test('不同 TMPDIR 只要共享 QQ_AGENT_LOCK_DIR 仍互斥', async (t) => {
  const dir = path.join(root, 'tmpdir-shared');
  const shared = path.join(root, 'tmpdir-shared-locks');
  const otherTmp = path.join(root, 'other-tmp');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(shared, { recursive: true });
  fs.mkdirSync(otherTmp, { recursive: true });
  const before = process.env.QQ_AGENT_LOCK_DIR;
  process.env.QQ_AGENT_LOCK_DIR = shared;
  t.after(() => {
    if (before === undefined) delete process.env.QQ_AGENT_LOCK_DIR;
    else process.env.QQ_AGENT_LOCK_DIR = before;
  });
  const hold = acquireDataDirTransitionLock(dir);
  const script = `import { acquireInstanceLock } from ${JSON.stringify(lockModuleUrl)};
    const h = acquireInstanceLock(${JSON.stringify(dir)}); console.log('ACQUIRED'); h.release();`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, TMPDIR: otherTmp, TMP: otherTmp, TEMP: otherTmp }
  });
  let out = '';
  child.stdout.on('data', (chunk) => { out += chunk; });
  child.stderr.on('data', (chunk) => { out += chunk; });
  await new Promise((resolve) => setTimeout(resolve, 250));
  try {
    assert.equal(child.exitCode, null, `不同 TMPDIR 不能绕过共享锁：${out}`);
    hold.release();
    await new Promise((resolve) => child.once('close', resolve));
    assert.match(out, /ACQUIRED/);
  } finally {
    hold.release();
    child.kill();
  }
});

test('共享 .instance-id 无效时拒绝获取锁，不能现场换随机 ID', (t) => {
  const dir = path.join(root, 'bad-instance-id');
  const lockDir = path.join(root, 'bad-instance-locks');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(lockDir, { recursive: true });
  const before = process.env.QQ_AGENT_LOCK_DIR;
  process.env.QQ_AGENT_LOCK_DIR = lockDir;
  t.after(() => {
    if (before === undefined) delete process.env.QQ_AGENT_LOCK_DIR;
    else process.env.QQ_AGENT_LOCK_DIR = before;
  });
  fs.writeFileSync(path.join(lockDir, '.instance-id'), 'bad id with spaces');
  assert.throws(() => acquireDataDirTransitionLock(dir), (error) => error.code === 'E_INSTANCE_LOCKED');
  assert.equal(fs.readFileSync(path.join(lockDir, '.instance-id'), 'utf8'), 'bad id with spaces',
    '不能覆盖损坏的标识后继续');
});

test('数据目录被 restore 替换后，实例 ID 仍从共享锁目录读取', () => {
  const dir = path.join(root, 'replaced-data');
  fs.mkdirSync(dir, { recursive: true });
  const before = dataDirLockKey(dir);
  const moved = `${dir}.pre-restore`;
  fs.renameSync(dir, moved);
  fs.mkdirSync(dir, { recursive: true });
  // 模拟恢复了另一份带不同 .instance-id 的数据目录
  fs.writeFileSync(path.join(dir, '.instance-id'), 'different-id-123456');
  assert.equal(dataDirLockKey(dir), before, '锁标识不能跟着数据目录被替换');
});

test('同一个句柄重复 release 不会减掉其他持有者的引用', () => {
  const dir = path.join(root, 'double-release');
  const first = acquireInstanceLock(dir);
  const second = acquireInstanceLock(dir);
  assert.equal(first.release(), true);
  assert.equal(first.release(), false, '重复释放必须无效');
  assert.equal(fs.existsSync(lockFile(dir)), true, '第二个持有者还在，锁不能被删');
  assert.equal(second.release(), true);
  assert.equal(fs.existsSync(lockFile(dir)), false);
});

test('旧句柄不能释放后来重新获取的锁', () => {
  const dir = path.join(root, 'stale-handle');
  const first = acquireInstanceLock(dir);
  assert.equal(first.release(), true);
  assert.equal(fs.existsSync(lockFile(dir)), false);
  const second = acquireInstanceLock(dir);
  assert.equal(first.release(), false, '旧句柄已释放过，不能再动新记录');
  assert.equal(fs.existsSync(lockFile(dir)), true);
  assert.equal(second.release(), true);
  assert.equal(fs.existsSync(lockFile(dir)), false);
});

test('陈旧 pid 与损坏锁自动接管；不同主机的锁不接管', () => {
  const staleDir = path.join(root, 'stale');
  fs.mkdirSync(staleDir, { recursive: true });
  fs.writeFileSync(lockFile(staleDir), JSON.stringify({ pid: 2147483647, hostname: os.hostname(), startedAt: 1 }));
  const stolen = acquireInstanceLock(staleDir);
  assert.equal(stolen.release(), true);

  const brokenDir = path.join(root, 'broken');
  fs.mkdirSync(brokenDir, { recursive: true });
  fs.writeFileSync(lockFile(brokenDir), '{not-json');
  // 刚写出的损坏锁可能是别的进程"正在创建"：要过了 5 秒窗口才允许接管。
  const old = new Date(Date.now() - 10_000);
  fs.utimesSync(lockFile(brokenDir), old, old);
  const recovered = acquireInstanceLock(brokenDir);
  assert.equal(recovered.release(), true);

  const foreignDir = path.join(root, 'foreign');
  fs.mkdirSync(foreignDir, { recursive: true });
  fs.writeFileSync(lockFile(foreignDir), JSON.stringify({
    pid: process.pid, hostname: 'another-host', startedAt: 1
  }));
  assert.throws(() => acquireInstanceLock(foreignDir), (error) => error.code === 'E_INSTANCE_LOCKED');
});

test('同一 PID 的遗留锁可接管（Docker + init 重启后 node 仍是 PID 2）', () => {
  const dir = path.join(root, 'selfpid');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(lockFile(dir), JSON.stringify({
    pid: process.pid, hostname: os.hostname(), startedAt: Date.now() - 60_000
  }));
  const handle = acquireInstanceLock(dir);
  assert.equal(handle.release(), true);
});

test('Linux：PID 复用/系统重启/原实例存活/旧格式锁的身份判定', { skip: process.platform !== 'linux' }, async (t) => {
  const bootId = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
  const procStart = (pid) => {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2).trim().split(/\s+/)[19];
  };
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' });
  t.after(() => child.kill());
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(fs.existsSync(`/proc/${child.pid}`), true, '测试子进程要活着');

  // PID 被复用：PID 活着但启动标识对不上 → 陈旧，可以接管。
  const reused = path.join(root, 'pid-reused');
  fs.mkdirSync(reused, { recursive: true });
  fs.writeFileSync(lockFile(reused), JSON.stringify({
    pid: child.pid, hostname: os.hostname(), startedAt: 1,
    bootId, procStart: 'not-the-same-start'
  }));
  const reusedHandle = acquireInstanceLock(reused);
  assert.equal(reusedHandle.release(), true);

  // 系统重启：bootId 不同 → 立即陈旧，不用看 PID。
  const rebooted = path.join(root, 'rebooted');
  fs.mkdirSync(rebooted, { recursive: true });
  fs.writeFileSync(lockFile(rebooted), JSON.stringify({
    pid: child.pid, hostname: os.hostname(), startedAt: 1,
    bootId: 'previous-boot', procStart: '123'
  }));
  const rebootHandle = acquireInstanceLock(rebooted);
  assert.equal(rebootHandle.release(), true);

  // 原实例仍在运行：PID 和启动标识都对上 → 保留锁，拒绝第二个实例。
  const live = path.join(root, 'live-identity');
  fs.mkdirSync(live, { recursive: true });
  fs.writeFileSync(lockFile(live), JSON.stringify({
    pid: child.pid, hostname: os.hostname(), startedAt: 1,
    bootId, procStart: procStart(child.pid)
  }));
  assert.throws(() => acquireInstanceLock(live), (error) => error.code === 'E_INSTANCE_LOCKED');

  // 信号探测可能 EPERM（其他用户的进程）：只要启动标识明确不匹配，仍要能接管。
  const otherUser = path.join(root, 'other-user');
  fs.mkdirSync(otherUser, { recursive: true });
  fs.writeFileSync(lockFile(otherUser), JSON.stringify({
    pid: 1, hostname: os.hostname(), startedAt: 1, bootId, procStart: 'not-pid-1-start'
  }));
  const otherHandle = acquireInstanceLock(otherUser);
  assert.equal(otherHandle.release(), true);

  // 同一进程的另一个模块实例/worker 写了同名锁：启动标识完全一致 → 不能接管。
  const sameProcess = path.join(root, 'same-process');
  fs.mkdirSync(sameProcess, { recursive: true });
  fs.writeFileSync(lockFile(sameProcess), JSON.stringify({
    pid: process.pid, hostname: os.hostname(), startedAt: 1,
    bootId, procStart: procStart(process.pid)
  }));
  assert.throws(() => acquireInstanceLock(sameProcess), (error) => error.code === 'E_INSTANCE_LOCKED',
    '同进程另一个模块实例的活锁不能被当成陈旧锁抢走');

  // 旧格式锁缺启动标识：不能证明 PID 被复用，保守拒绝并提示人工确认。
  const legacy = path.join(root, 'legacy');
  fs.mkdirSync(legacy, { recursive: true });
  fs.writeFileSync(lockFile(legacy), JSON.stringify({
    pid: child.pid, hostname: os.hostname(), startedAt: 1
  }));
  assert.throws(() => acquireInstanceLock(legacy), (error) => error.code === 'E_INSTANCE_LOCKED'
    && /启动标识|确认原实例/.test(error.message));
});

test('进程正常退出时自动释放锁（不依赖显式 stop）', () => {
  const dir = path.join(root, 'exit-hook');
  const script = `import { acquireInstanceLock } from ${JSON.stringify(lockModuleUrl)};
    acquireInstanceLock(${JSON.stringify(dir)});
    console.log('ACQUIRED');
    process.exit(0);`;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  assert.equal(fs.existsSync(lockFile(dir)), false, 'exit 钩子要删掉自己的锁');
  const handle = acquireInstanceLock(dir);
  assert.equal(handle.release(), true);
});

test('release 不会删掉别的进程的锁', () => {
  const dir = path.join(root, 'mismatch');
  const handle = acquireInstanceLock(dir);
  fs.writeFileSync(lockFile(dir), JSON.stringify({ pid: process.pid + 1, hostname: os.hostname(), startedAt: 2 }));
  assert.equal(handle.release(), false);
  assert.equal(fs.existsSync(lockFile(dir)), true);
});

test('createApp().start() 持锁，stop() 释放；运行中第二个实例起不来', async () => {
  const { DEFAULT_CONFIG, updateConfig } = await import('../src/core/config.js');
  const { createApp } = await import('../src/console/app.js');
  const port = await freePort();
  updateConfig({
    ...DEFAULT_CONFIG,
    server: { ...DEFAULT_CONFIG.server, host: '127.0.0.1', port, token: '' },
    runtime: { ...DEFAULT_CONFIG.runtime, mode: 'observe' },
    onebot: { ...DEFAULT_CONFIG.onebot, wsUrl: 'ws://127.0.0.1:1', httpUrl: 'http://127.0.0.1:1' }
  });
  const app = createApp({ log: () => {} });
  try {
    await app.start();
    assert.equal(fs.existsSync(lockFile(root)), true, 'start 成功后要留下锁');
    const child = acquireInChild(root);
    assert.equal(child.code, 3, child.out);
    assert.match(child.out, /E_INSTANCE_LOCKED/);
  } finally {
    await app.stop();
  }
  assert.equal(fs.existsSync(lockFile(root)), false, 'stop 后要释放锁');
  const again = acquireInstanceLock(root);
  assert.equal(again.release(), true);
});


test('server.singleInstanceLock=false：不建锁，第二个进程也能启动', async () => {
  const { DEFAULT_CONFIG, updateConfig } = await import('../src/core/config.js');
  const { createApp } = await import('../src/console/app.js');
  const port = await freePort();
  updateConfig({
    ...DEFAULT_CONFIG,
    server: { ...DEFAULT_CONFIG.server, host: '127.0.0.1', port, token: '', singleInstanceLock: false },
    runtime: { ...DEFAULT_CONFIG.runtime, mode: 'observe' },
    onebot: { ...DEFAULT_CONFIG.onebot, wsUrl: 'ws://127.0.0.1:1', httpUrl: 'http://127.0.0.1:1' }
  });
  const app = createApp({ log: () => {} });
  try {
    await app.start();
    assert.equal(fs.existsSync(lockFile(root)), false, '关闭后不应创建锁文件');
    const child = acquireInChild(root);
    assert.equal(child.code, 0, child.out);
  } finally {
    await app.stop();
  }
});


test('并发接管陈旧锁：多个进程同时抢，只能有一个成功', async () => {
  const dir = path.join(root, 'race');
  const outcomes = path.join(dir, 'outcomes');
  const release = path.join(dir, 'release');
  fs.mkdirSync(outcomes, { recursive: true });
  fs.writeFileSync(lockFile(dir), JSON.stringify({ pid: 2147483647, hostname: os.hostname(), startedAt: 1 }));
  // 用 barrier 代替固定 400ms：每个子进程先登记“已尝试”，winner 等到父进程放行才释放锁。
  // 慢 runner 上 Node 启动超过 400ms 时，固定窗口会让晚到的进程在 winner 释放后又拿到锁。
  const script = `import fs from 'node:fs';
    import path from 'node:path';
    import { acquireInstanceLock } from ${JSON.stringify(lockModuleUrl)};
    try {
      const h = acquireInstanceLock(${JSON.stringify(dir)});
      fs.writeFileSync(path.join(${JSON.stringify(outcomes)}, process.pid + '-acquired.txt'), '1');
      console.log('ACQUIRED');
      while (!fs.existsSync(${JSON.stringify(release)})) await new Promise((resolve) => setTimeout(resolve, 25));
      h.release();
      process.exit(0);
    } catch (error) {
      fs.writeFileSync(path.join(${JSON.stringify(outcomes)}, process.pid + '-locked.txt'), '1');
      console.log(error.code || error.message);
      process.exit(3);
    }`;
  const run = () => new Promise((resolve) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { out += chunk; });
    child.on('close', (code) => resolve({ code, out }));
  });
  const pending = Promise.all(Array.from({ length: 5 }, run));
  let results;
  try {
    for (let i = 0; i < 200 && fs.readdirSync(outcomes).length < 5; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(fs.readdirSync(outcomes).length, 5, '5 个子进程都要先登记尝试结果');
  } finally {
    fs.writeFileSync(release, '1');
    results = await pending;
  }
  const winners = results.filter((r) => /ACQUIRED/.test(r.out));
  const losers = results.filter((r) => /E_INSTANCE_LOCKED/.test(r.out));
  assert.equal(winners.length, 1, `必须恰好一个成功：${results.map((r) => r.out).join(' | ')}`);
  assert.equal(losers.length, 4, `其余必须被拒：${results.map((r) => r.out).join(' | ')}`);
});

test('保护锁用 SQLite 排他事务，释放后可重新获取', () => {
  const dir = path.join(root, 'guard-sqlite');
  const first = acquireInstanceLock(dir);
  assert.equal(first.release(), true);
  const second = acquireInstanceLock(dir);
  assert.equal(second.release(), true);
});

test('持有保护锁的子进程被强杀后，锁由内核释放，不会永久挡住启动', async () => {
  const dir = path.join(root, 'guard-crash');
  fs.mkdirSync(dir, { recursive: true });
  const guard = path.join(dir, '.server.lock.guard.sqlite');
  const script = `import { DatabaseSync } from 'node:sqlite';
    const db = new DatabaseSync(${JSON.stringify(guard)});
    db.exec('BEGIN EXCLUSIVE');
    console.log('GUARDED');
    setTimeout(() => {}, 30000);`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((resolve, reject) => {
    let out = '';
    child.stdout.on('data', (chunk) => {
      out += chunk;
      if (/GUARDED/.test(out)) resolve();
    });
    child.stderr.on('data', (chunk) => { out += chunk; });
    child.on('close', () => reject(new Error(`保护锁子进程提前退出：${out}`)));
  });
  child.kill('SIGKILL');
  await new Promise((resolve) => child.once('close', resolve));
  const handle = acquireInstanceLock(dir);
  assert.equal(handle.release(), true);
});

test('另一个进程短暂持有保护锁时，获取方会等它释放再继续', async () => {
  const dir = path.join(root, 'guard-wait');
  fs.mkdirSync(dir, { recursive: true });
  const guard = path.join(dir, '.server.lock.guard.sqlite');
  const script = `import { DatabaseSync } from 'node:sqlite';
    const db = new DatabaseSync(${JSON.stringify(guard)});
    db.exec('BEGIN EXCLUSIVE');
    console.log('GUARDED');
    setTimeout(() => { try { db.exec('ROLLBACK'); db.close(); } catch {} }, 300);
    setTimeout(() => {}, 2000);`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((resolve, reject) => {
    let out = '';
    child.stdout.on('data', (chunk) => {
      out += chunk;
      if (/GUARDED/.test(out)) resolve();
    });
    child.stderr.on('data', (chunk) => { out += chunk; });
    child.on('close', () => reject(new Error(`保护锁子进程提前退出：${out}`)));
  });
  try {
    const handle = acquireInstanceLock(dir);
    assert.equal(handle.release(), true);
  } finally {
    child.kill();
  }
});

test('旧更新器裸跑 node --test 时按测试文件隔离锁目录', (t) => {
  // v1.0.2 的更新器直接 `node --test` 候选树，没有 test-suite 的 --import 预加载。
  // 这里复刻那个环境：清掉 QQ_AGENT_LOCK_DIR/NODE_OPTIONS，用两个测试文件并发跑，
  // 确认 instance-lock 自己按 worker 的测试文件路径分锁目录。
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-lock-shim-'));
  const out = path.join(work, 'out');
  fs.mkdirSync(out);
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));
  const fixture = `import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const { dataDirLockDir } = await import(${JSON.stringify(lockModuleUrl)});
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-lock-shim-data-'));
fs.writeFileSync(path.join(process.env.LOCK_OUT, path.basename(process.argv[1]) + '.txt'), dataDirLockDir(data));
`;
  const files = ['a.test.mjs', 'b.test.mjs'].map((name) => path.join(work, name));
  for (const file of files) fs.writeFileSync(file, fixture);
  const env = { ...process.env, TMPDIR: work, TMP: work, TEMP: work, LOCK_OUT: out, NODE_OPTIONS: '' };
  delete env.QQ_AGENT_LOCK_DIR;
  delete env.QQ_AGENT_INSTANCE_ID;
  // 本用例自己就跑在 test worker 里；子进程必须像旧更新器一样是普通进程，
  // 否则 Node 会把它当成递归 test 文件直接跳过。
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, [
    '--test-concurrency=2', '--test', '--test-reporter=tap', ...files
  ], { cwd: work, env, encoding: 'utf8' });
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  const lockDirs = ['a.test.mjs.txt', 'b.test.mjs.txt'].map((name) =>
    fs.readFileSync(path.join(out, name), 'utf8').trim());
  assert.notEqual(lockDirs[0], lockDirs[1], '两个测试文件不能共用同一把锁目录');
  assert.notEqual(lockDirs[0], path.join(work, 'locks'), '不能落回共享的 <TMPDIR>/locks');
  for (const dir of lockDirs) assert.match(dir, /qq-test-locks-/);
});

test('软链数据目录在目标暂时不存在时仍定位到真实父目录的 locks', { skip: process.platform !== 'linux' }, () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-lock-symlink-'));
  const real = path.join(base, 'real-data');
  const link = path.join(base, 'data-link');
  fs.mkdirSync(real, { recursive: true });
  fs.symlinkSync(real, link, 'dir');
  const before = process.env.QQ_AGENT_LOCK_DIR;
  delete process.env.QQ_AGENT_LOCK_DIR;
  try {
    assert.equal(dataDirLockDir(link), path.join(path.dirname(real), 'locks'));
    // restore 的 rename 窗口里软链会暂时悬空，锁目录不能跟着漂到软链所在目录。
    fs.rmSync(real, { recursive: true, force: true });
    assert.equal(dataDirLockDir(link), path.join(path.dirname(real), 'locks'));
  } finally {
    if (before === undefined) delete process.env.QQ_AGENT_LOCK_DIR;
    else process.env.QQ_AGENT_LOCK_DIR = before;
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('空 .instance-id 超过宽限期会重建，不把服务永久锁死', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-empty-id-'));
  const lockDir = path.join(dir, 'locks');
  fs.mkdirSync(lockDir, { recursive: true });
  const idFile = path.join(lockDir, '.instance-id');
  fs.writeFileSync(idFile, '');
  const old = new Date(Date.now() - 60_000);
  fs.utimesSync(idFile, old, old);
  const before = process.env.QQ_AGENT_LOCK_DIR;
  process.env.QQ_AGENT_LOCK_DIR = lockDir;
  try {
    const key = dataDirLockKey(path.join(dir, 'data'));
    assert.match(key, /^[A-Za-z0-9._-]{6,80}$/);
    assert.equal(fs.readFileSync(idFile, 'utf8').trim(), key);
    assert.ok(fs.readdirSync(lockDir).some((name) => name.startsWith('.instance-id.invalid-')),
      '空文件要留档，方便排查');
  } finally {
    if (before === undefined) delete process.env.QQ_AGENT_LOCK_DIR;
    else process.env.QQ_AGENT_LOCK_DIR = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
