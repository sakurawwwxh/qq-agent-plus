// test-suite 清理边界：只删本次 qq-test-root-*，不能按名字前缀扫掉并发任务/外部进程
// 在基础临时目录里新建的 qq-* 目录。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { test } from 'node:test';

const repo = path.resolve(import.meta.dirname, '..');

test('test-suite 退出时只清理自己的 tmpRoot，外部 qq-* 目录保留', async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-suite-cleanup-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const release = path.join(base, 'release');
  const child = spawn(process.execPath, [path.join(repo, 'scripts/test-suite.mjs'), 'cleanup-probe'], {
    cwd: repo,
    env: {
      ...process.env,
      TMPDIR: base,
      TMP: base,
      TEMP: base,
      QQ_AGENT_TEST_SUITE_RELEASE: release
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += String(chunk); });
  child.stderr.on('data', (chunk) => { output += String(chunk); });
  const closed = new Promise((resolve) => child.once('close', (code) => resolve(code)));
  t.after(() => { try { child.kill(); } catch { /* 已退出 */ } });

  const deadline = Date.now() + 15_000;
  let root = '';
  while (Date.now() < deadline) {
    const found = fs.readdirSync(base).find((name) => name.startsWith('qq-test-root-'));
    if (found) { root = found; break; }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.ok(root, `test-suite 应创建本次 tmpRoot：${output}`);

  // 模拟另一个进程在测试运行期间新建的同前缀目录。
  const sibling = path.join(base, 'qq-unrelated-job');
  fs.mkdirSync(sibling);
  const marker = path.join(sibling, 'alive');
  fs.writeFileSync(marker, 'x');
  fs.writeFileSync(release, 'go');

  const code = await closed;
  assert.equal(code, 0, `test-suite cleanup-probe 应正常退出：${output}`);
  assert.equal(fs.existsSync(marker), true, '外部进程的 qq-* 目录不能被 test-suite 清理');
  assert.equal(fs.existsSync(path.join(base, root)), false, '本次运行的 tmpRoot 必须被清理');
});
