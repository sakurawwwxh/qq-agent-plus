#!/usr/bin/env node
// Windows 单元测试门禁：跑全量 unit，用 spec 报告与基线比对。
//
// 口径（2026-10）：Windows 上只允许**显式 skip**，不允许 fail。跨平台可修的断言已经修掉，
// 真正依赖 POSIX/Linux 的用例用 test/helpers/platform.mjs 带原因跳过。基线文件应当为空；
// 任何失败都会被 baseline-diff 判红，避免"红一片"把真正的回归淹没。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 同一 TMPDIR 下并行跑多个测试文件时，默认锁目录会撞车；preload 按文件分目录。
const LOCK_ISOLATION = `--import=${pathToFileURL(path.join(root, 'test/helpers/isolate-lock-dir.mjs')).href}`;
const unitFiles = fs.readdirSync(path.join(root, 'test'))
  .filter((name) => name.endsWith('.test.mjs'))
  .sort()
  .map((name) => path.join('test', name));

const reportDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-win-unit-'));
const reportFile = path.join(reportDir, 'spec.txt');
// 与主 test-suite 同口径：重定向临时目录、关掉启动期真实索引/网络探测、限制并发。
// 不做这三件事时 Windows job 会打真实外网、临时目录散落，并复现端口抢占。
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-win-tmp-'));
try {
  const run = spawnSync(process.execPath, [
    // Windows 上 4 并发时偶发"整文件 test failed、单跑全绿"（端口/临时文件/杀软扫描竞争）。
    // 降到 3：总时长只多约一成，换来门禁不因环境抖动误红（2026-11-29 稳定性排查）。
    '--test-concurrency=3', '--test', '--test-reporter=spec', ...unitFiles
  ], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env: {
      ...process.env,
      TMPDIR: tmpRoot, TMP: tmpRoot, TEMP: tmpRoot,
      NODE_OPTIONS: [String(process.env.NODE_OPTIONS || '').trim(), LOCK_ISOLATION].filter(Boolean).join(' '),
      QQ_AGENT_SKIP_INDEX_WARM: '1',
      QQ_AGENT_SKIP_NETWORK_PROBES: '1'
    }
  });
  const output = `${run.stdout || ''}${run.stderr || ''}`;
  if (run.status !== 0) {
    // 整文件 "test failed" 且单跑全绿时，需要这条诊断区分"测试真失败"与"子进程被环境杀掉"。
    console.error(`[test:unit:win] 测试进程 exit=${run.status} signal=${run.signal || ''} error=${run.error?.code || run.error?.message || ''} output=${output.length}B`);
  }
  fs.writeFileSync(reportFile, output);
  process.stdout.write(output);

  const diff = spawnSync(process.execPath, [path.join('scripts', 'baseline-diff.mjs'), reportFile], {
    cwd: root,
    stdio: 'inherit'
  });
  let code = diff.status ?? 1;
  // spec 报告没解析出失败（例如进程直接崩了）但测试进程非零退出：不能当绿。
  if (run.status !== 0 && code === 0) {
    console.error('[test:unit:win] 测试进程非零退出，但报告里没有可解析的失败用例；按失败处理。');
    code = 1;
  }
  process.exitCode = code;
} finally {
  fs.rmSync(reportDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
