#!/usr/bin/env node
// 测试临时目录集中清理入口（测试卫生，2026-10-09）。
//
// 为什么需要：大量用例用 `fs.mkdtempSync(path.join(os.tmpdir(), 'qq-...-'))` 建工作目录，
// 用完不删；一轮全量会往系统临时目录里堆上百个 qq-* 目录（本地实测单轮 220 个），CI/
// 服务器长期跑会把 /tmp 塞满。调用点分散在 123 个文件、共 185 处，逐个改的改动面太大，
// 所以在唯一入口把**子进程**的 TMPDIR/TMP/TEMP 指到本次运行专属的一个根目录，跑完整体
// 删除 —— 一次覆盖全部用例，且不改任何测试逻辑。
//
// 为什么必须在子进程里设：os.tmpdir() 在进程启动时读环境变量（Node 文档口径），
// 在本进程里改已经晚了；只有 spawn 出去的子进程才会读到新的值。
//
// 安全边界：基础目录仍取当前 os.tmpdir()（即尊重用户已设的 TMPDIR/TMP/TEMP），只创建并
// 删除本次运行专属的 qq-test-root-*。绝不扫描基础目录下其它 qq-* 目录：并发跑的另一轮
// 测试、外部任务刚创建的目录都可能是活的，按名字前缀猜归属迟早会误删。个别用例若给
// 子进程传了自定义 env，必须显式带上 TMPDIR/TMP/TEMP（或指到 fixture 目录），不能靠
// 事后扫目录兜底。清理在正常退出、测试失败、以及收到 SIGINT/SIGTERM 时都会执行。
//
// 用法：
//   node scripts/test-suite.mjs             # = npm test（单元 + 提示词/渲染/滚动/用量回归）
//   node scripts/test-suite.mjs unit        # = npm run test:unit
//   node scripts/test-suite.mjs local       # = npm run test:local
//   node scripts/test-suite.mjs regression  # = 四个独立回归脚本
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 并行测试文件共用 TMPDIR 时，默认锁目录会撞在一起；preload 按测试文件分目录。
const LOCK_ISOLATION = `--import=${pathToFileURL(path.join(repoRoot, 'test/helpers/isolate-lock-dir.mjs')).href}`;

// 单元用例即目录清单：等价于 `node --test test/*.test.mjs`，但不依赖 shell 展开 glob
// （npm 在 Windows 下走 cmd.exe，glob 不展开，交给 shell 会在跨平台时掉用例）。
const UNIT_FILES = fs
  .readdirSync(path.join(repoRoot, 'test'))
  .filter((f) => f.endsWith('.test.mjs'))
  .sort()
  .map((f) => path.join('test', f));

// 几百个测试文件里不少会临时监听端口/启动 app。Windows 上并发 4 仍会偶发文件级
// "test failed"（单独跑全绿，SQLite/端口/文件句柄在负载下互撞）；Windows 默认降到 2，
// Linux/CI 保持 4。QQ_AGENT_TEST_CONCURRENCY 仍可显式覆盖。
const DEFAULT_CONCURRENCY = process.platform === 'win32' ? 2 : 4;
const TEST_CONCURRENCY = String(Math.max(1, Number(process.env.QQ_AGENT_TEST_CONCURRENCY) || DEFAULT_CONCURRENCY));

const SUITES = {
  unit: [[process.execPath, [`--test-concurrency=${TEST_CONCURRENCY}`, '--test', ...UNIT_FILES]]],
  regression: [
    [process.execPath, ['test/test-prompt.mjs']],
    [process.execPath, ['test/render-test.mjs']],
    [process.execPath, ['test/scroll-test.mjs']],
    [process.execPath, ['test/usage-e2e.mjs']],
  ],
  local: [[process.execPath, ['test/local/run.mjs']]],
  // 清理语义回归探针：只等外部放行后退出，不跑用例；由 test-suite-cleanup.test.mjs 驱动。
  'cleanup-probe': [[process.execPath, ['test/fixtures/cleanup-probe.mjs']]],
  // 覆盖率：与 unit 同一批文件，只是多一个 Node 内置覆盖率开关；
  // 走这里可以复用 TMPDIR 重定向与统一清理。
  // 2026-12-11 基线：line 69.34% / branch 70.77% / funcs 75.13%，门槛各留约 1 个点余量并上调。
  // ratchet：每个 release 只许上调，不许下调；低于门槛 Node 直接以非 0 退出。
  coverage: [[process.execPath, [
    `--test-concurrency=${TEST_CONCURRENCY}`,
    '--experimental-test-coverage',
    '--test-coverage-lines=68',
    '--test-coverage-branches=70',
    '--test-coverage-functions=74',
    '--test', ...UNIT_FILES
  ]]],
};
// 默认集与改动前的 `npm test` 完全一致：只含 unit + regression，不含 local。
SUITES.all = [...SUITES.unit, ...SUITES.regression];

const requested = process.argv[2] || 'all';
const commands = SUITES[requested];
if (!commands) {
  console.error(`未知测试集：${requested}（可选：${Object.keys(SUITES).join(' / ')}）`);
  process.exit(2);
}

// 本次运行唯一的临时根目录：子进程的 TMPDIR/TMP/TEMP 全部指向它，退出时只删它。
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-test-root-'));
let cleaned = false;
function rmBestEffort(target) {
  // maxRetries/retryDelay：子进程（尤其是 node --test 拉起的用例孙进程）在被杀后
  // 可能还短暂持着文件句柄，Windows 上会 EPERM/EBUSY；多等几轮让它们退干净。
  return fs.rmSync(target, { recursive: true, force: true, maxRetries: 25, retryDelay: 200 });
}
function cleanup() {
  if (cleaned) return;
  cleaned = true;
  try {
    rmBestEffort(tmpRoot);
  } catch (err) {
    // 清理失败不应覆盖测试结果，但要能看见。
    console.error(`[test-suite] 临时目录清理失败：${tmpRoot} —— ${err.message}`);
  }
}

// 子进程只继承我们重定向后的临时目录，其余环境原样透传。
// 单元测试会频繁 createApp().start()；默认配置里的技能索引是真实 GitHub 地址，
// 启动预热会让每个测试都发一次外网请求（离线 CI 还会拖到超时）。测试集里统一关掉。
const childEnv = {
  ...process.env,
  TMPDIR: tmpRoot, TMP: tmpRoot, TEMP: tmpRoot,
  NODE_OPTIONS: [String(process.env.NODE_OPTIONS || '').trim(), LOCK_ISOLATION].filter(Boolean).join(' '),
  QQ_AGENT_SKIP_INDEX_WARM: '1',
  QQ_AGENT_SKIP_NETWORK_PROBES: '1'
};
let current = null;
let aborted = null;

function run(cmd, args) {
  return new Promise((resolve) => {
    current = spawn(cmd, args, { cwd: repoRoot, env: childEnv, stdio: 'inherit' });
    current.on('close', (code, signal) => {
      current = null;
      resolve({ code, signal });
    });
  });
}

// 收到信号先把信号转给正在跑的子进程，主循环退出后统一清理。
function onSignal(sig) {
  aborted = aborted || sig;
  if (current) current.kill(sig);
}
process.on('SIGINT', () => onSignal('SIGINT'));
process.on('SIGTERM', () => onSignal('SIGTERM'));
// 兜底：任何路径退出都清一次（cleanup 幂等）。
process.on('exit', cleanup);

let exitCode = 0;
for (const [cmd, args] of commands) {
  if (aborted) break;
  const { code, signal } = await run(cmd, args);
  if (signal) {
    aborted = signal;
    break;
  }
  if (code !== 0) {
    exitCode = code ?? 1;
    break;
  }
}

// 信号中断时给刚被杀掉的子进程/孙进程一点退出时间再清，否则它们手里的文件句柄会让 rm 失败。
if (aborted) await new Promise((resolve) => setTimeout(resolve, 1000));
cleanup();
if (aborted) process.exit(aborted === 'SIGINT' ? 130 : 143);
// 不用 process.exit：最后一个子进程的 stdio 句柄可能还在异步关闭，
// Windows 上强制退出会撞 libuv 断言（`UV_HANDLE_CLOSING`，表现为用例全过但退出码 127）。
// 设置 exitCode 让事件循环自然结束即可。
process.exitCode = exitCode;
