// 数据目录单实例锁（2026-10-31 复审）。
//
// 背景：两个进程共用一个 data 目录会同时写 messages.sqlite / 会话索引 / 插件目录，
// 还会让效果账本的"单进程在途"前提失效。锁必须在**打开存储之前**拿到，
// 否则第二个进程虽然最终被拒，也已经做过迁移/清理/索引重写。
//
// 原子性：
// - 锁内容先写进同目录的唯一临时文件并 fsync，再用 linkSync 原子发布到锁名
//   （目标已存在即 EEXIST）；不会出现"锁文件已创建但内容还没写"的空窗口。
// - 陈旧锁接管用 renameSync 到唯一名字：并发接管时只有一个进程 rename 成功。
// - 读不到内容且文件很新 → 视为"正在创建"，短暂等待后重试，不立即判陈旧。
//
// 语义：
// - 锁文件 <DATA_DIR>/.server.lock，内容 { pid, hostname, startedAt }；
// - 同机且 pid 仍存活 → 拒绝启动（E_INSTANCE_LOCKED）；
// - 同机 pid 已不存在、或锁文件损坏且已过窗口期 → 自动接管；
// - 不同主机（共享盘）→ 一律拒绝，不猜别的机器上的 pid；
// - 同进程可重入（测试/脚本会创建多个 createApp），跨进程严格互斥。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { recoverRestoreJournal } from './restore-journal.js';

const LOCK_NAME = '.server.lock';
const GUARD_NAME = '.server.lock.guard.sqlite';
// 自动更新器会直接 `node --test` 跑候选树，不经过 scripts/test-suite.mjs 的
// `--import` 预加载；并行 test worker 共用一个 TMPDIR，默认锁目录会全部落到
// <TMPDIR>/locks，候选测试互相等锁直到更新器超时（v1.0.2 在服务器上的真实故障）。
// Node 的 test worker 会带 NODE_TEST_CONTEXT；没有显式锁目录时按测试文件派生一个，
// 让旧版更新器也能安全跑新候选测试。生产进程不会带这个变量，显式
// QQ_AGENT_LOCK_DIR 仍然优先。
if (process.env.NODE_TEST_CONTEXT && !String(process.env.QQ_AGENT_LOCK_DIR || '').trim()) {
  const owner = path.resolve(String(process.argv[1] || 'unknown'));
  const digest = crypto.createHash('sha1').update(owner).digest('hex').slice(0, 12);
  process.env.QQ_AGENT_LOCK_DIR = path.join(os.tmpdir(), `qq-test-locks-${digest}`);
}
// 空/半写锁在这个窗口内视为"另一个进程正在创建"，不抢。
const FRESH_LOCK_GRACE_MS = 5000;
const MAX_ATTEMPTS = 55;   // ≈ FRESH_LOCK_GRACE_MS / 100ms + 余量
// resolvedFile -> { count, token }。token 标识"这一次持锁记录"：锁被整体释放后
// 又有人重新获取时 token 会变，旧句柄再 release 不能动新记录。
const activeLocks = new Map();
let nextLockToken = 1;

/** realpath 失败时沿软链解析：restore 正把目标 rename 走时，不能退回软链自身路径。 */
function resolveLinkTarget(target, depth = 0) {
  if (depth < 10) {
    try {
      if (fs.lstatSync(target).isSymbolicLink()) {
        return resolveLinkTarget(path.resolve(path.dirname(target), fs.readlinkSync(target)), depth + 1);
      }
    } catch { /* 不是软链/读不到 */ }
  }
  return path.resolve(target);
}

/** 同一物理目录的不同拼写（大小写/软链/./..）必须归并到同一把锁。 */
function canonicalDataDir(dataDir) {
  try { return fs.realpathSync.native(dataDir); } catch {
    try { return fs.realpathSync(dataDir); } catch { return resolveLinkTarget(dataDir); }
  }
}

function sleep(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch { /* 不支持时直接继续 */ }
}

function readHolder(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** Linux: 当前系统启动 id。读不到返回空串（按"身份未知"保守处理）。 */
function linuxBootId() {
  if (process.platform !== 'linux') return '';
  try { return fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(); } catch { return ''; }
}

/**
 * Linux: 进程启动时间（/proc/<pid>/stat 第 22 字段 starttime，单位 clock tick）。
 * comm 可能带空格和括号，所以从最后一个 ')' 之后开始数；读不到返回空串。
 */
function linuxProcStart(pid) {
  if (process.platform !== 'linux') return '';
  try {
    const stat = fs.readFileSync(`/proc/${Number(pid)}/stat`, 'utf8');
    const tail = stat.slice(stat.lastIndexOf(')') + 2).trim().split(/\s+/);
    // tail[0] 是 state（字段 3），starttime 是字段 22 → 下标 19。
    return String(tail[19] || '');
  } catch {
    return '';
  }
}

function removeOwnLock(file) {
  const holder = readHolder(file);
  if (!holder || Number(holder.pid) !== process.pid
    || String(holder.hostname || '') !== os.hostname()) return false;
  // 同名进程号可能被复用（容器/快速重启）：有身份字段时必须对得上才删。
  const ownBoot = linuxBootId();
  if (holder.bootId && ownBoot && String(holder.bootId) !== ownBoot) return false;
  const ownStart = linuxProcStart(process.pid);
  if (holder.procStart && ownStart && String(holder.procStart) !== ownStart) return false;
  try { fs.unlinkSync(file); return true; } catch { return false; }
}

function releaseLock(file, token) {
  const state = activeLocks.get(file);
  if (!state || state.token !== token) return false;
  state.count -= 1;
  if (state.count > 0) return true;
  activeLocks.delete(file);
  return removeOwnLock(file);
}

function lockFsError(action, file, error) {
  const wrapped = new Error(
    `无法${action}：${file}（${error?.message ?? error}）。请确认数据目录存在且当前用户可写。`
  );
  wrapped.code = error?.code || 'E_INSTANCE_LOCK_ERROR';
  wrapped.cause = error;
  return wrapped;
}

function makeHandle(file, token) {
  // 一个句柄只能释放一次：重复 release 不能把别的持有者的引用计数减掉。
  let released = false;
  return {
    file,
    release: () => {
      if (released) return false;
      released = true;
      return releaseLock(file, token);
    }
  };
}

let exitHookInstalled = false;
/** 进程正常退出/未捕获异常走 exit 时兜底删锁；SIGKILL/OOM 走不到，由 self-pid 规则接管。 */
function installExitHook() {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.once('exit', () => {
    for (const file of [...activeLocks.keys()]) {
      try { removeOwnLock(file); } catch { /* 忽略 */ }
    }
    activeLocks.clear();
  });
}

/** 判断锁文件状态：absent / live / foreign / stale / transient。 */
function lockState(file) {
  let stat;
  try { stat = fs.statSync(file); } catch { return { state: 'absent', holder: null, stat: null }; }
  const holder = readHolder(file);
  if (!holder || !Number.isInteger(holder.pid) || holder.pid <= 0) {
    const age = Date.now() - Number(stat.mtimeMs || 0);
    return { state: age >= FRESH_LOCK_GRACE_MS ? 'stale' : 'transient', holder, stat };
  }
  if (holder.hostname && String(holder.hostname) !== os.hostname()) return { state: 'foreign', holder, stat };
  // 同 PID：先看启动标识。两项都一致说明就是本进程（另一个模块实例/worker）写的锁，
  // 不能接管；标识缺失/不一致才是上次生命周期 / PID 复用的遗留锁。
  if (Number(holder.pid) === process.pid) {
    const currentBoot = linuxBootId();
    const holderBoot = String(holder.bootId || '').trim();
    const currentStart = linuxProcStart(process.pid);
    const holderStart = String(holder.procStart || '').trim();
    if (currentBoot && holderBoot && currentStart && holderStart
      && currentBoot === holderBoot && currentStart === holderStart) {
      return { state: 'live', holder, stat, sameProcess: true };
    }
    return { state: 'stale', holder, stat, selfPid: true };
  }
  try {
    process.kill(holder.pid, 0);
  } catch (error) {
    // ESRCH = 进程不存在；EPERM 只说明我们没权限发信号，不代表 PID 没被复用 ——
    // 继续用 bootId/starttime 判断，只有身份无法确认时才保守保留锁。
    if (error?.code === 'ESRCH') return { state: 'stale', holder, stat, reason: 'pid-missing' };
  }
  // 进程号存在不等于还是原来的进程：Linux 上再用 bootId + starttime 校验。
  const currentBoot = linuxBootId();
  const holderBoot = String(holder.bootId || '').trim();
  if (currentBoot && holderBoot && currentBoot !== holderBoot) {
    return { state: 'stale', holder, stat, reason: 'boot-changed' };
  }
  const currentStart = linuxProcStart(holder.pid);
  const holderStart = String(holder.procStart || '').trim();
  if (currentStart && holderStart) {
    return currentStart === holderStart
      ? { state: 'live', holder, stat }
      : { state: 'stale', holder, stat, reason: 'pid-reused' };
  }
  // 旧锁没有启动标识、或系统信息读不到：不能证明 PID 被复用，按保守规则保留锁。
  return { state: 'live', holder, stat, identityUnknown: true };
}

/** 先写临时文件，再原子发布到锁名。返回 true=拿到，false=已存在（走状态判断）。 */
function publishLock(file) {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  const payload = JSON.stringify({
    pid: process.pid,
    hostname: os.hostname(),
    startedAt: Date.now(),
    bootId: linuxBootId(),
    procStart: linuxProcStart(process.pid)
  });
  let fd;
  try {
    fd = fs.openSync(tmp, 'wx', 0o600);
    fs.writeSync(fd, payload);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    try { fs.chmodSync(tmp, 0o600); } catch { /* 某些文件系统不支持 */ }
    const tmpStat = fs.statSync(tmp);
    try {
      fs.linkSync(tmp, file);
      // 发布后再核对一次：并发的陈旧锁接管可能刚把我们的锁名 rename 走。
      let published;
      try { published = fs.statSync(file); } catch (error) {
        if (['ENOENT', 'ENOTDIR'].includes(error?.code)) return false;
        throw error;
      }
      if (Number(published.ino) !== Number(tmpStat.ino)
        || Number(published.dev) !== Number(tmpStat.dev)) return false;
      return true;
    } catch (error) {
      if (error?.code === 'EEXIST') return false;
      // 不支持硬链接的文件系统（部分 FAT/网络盘）：退回 O_EXCL 创建。
      if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'ENOSYS'].includes(error?.code)) throw error;
      let lockFd;
      try {
        lockFd = fs.openSync(file, 'wx', 0o600);
      } catch (openError) {
        if (openError?.code === 'EEXIST') return false;
        throw openError;
      }
      let ownStat = null;
      let failure = null;
      try {
        fs.writeSync(lockFd, payload);
        fs.fsyncSync(lockFd);
        ownStat = fs.fstatSync(lockFd);
        const pathStat = fs.statSync(file);
        if (Number(ownStat.ino) !== Number(pathStat.ino)
          || Number(ownStat.dev) !== Number(pathStat.dev)) return false;
      } catch (error) {
        failure = error;
      } finally {
        try { fs.closeSync(lockFd); } catch { /* ignore */ }
      }
      if (failure) {
        // fd 关掉后再清理（Windows 不允许删除打开中的文件）；只删自己创建的那个 inode。
        try {
          if (ownStat) {
            const atPath = fs.statSync(file);
            if (Number(ownStat.ino) === Number(atPath.ino) && Number(ownStat.dev) === Number(atPath.dev)) {
              fs.unlinkSync(file);
            }
          }
        } catch { /* 已被替换/已删除 */ }
        throw failure;
      }
      return true;
    }
  } finally {
    if (fd !== null && fd !== undefined) { try { fs.closeSync(fd); } catch { /* ignore */ } }
    try { fs.unlinkSync(tmp); } catch { /* 已 link 或未创建 */ }
  }
}

/**
 * 原子接管陈旧锁：rename 成功者唯一。
 * rename 之后必须验证移走的确实是**我们观察到的那个陈旧锁**：并发场景下
 * 另一个进程可能已经接管并发布了新活锁，直接删掉会双持有（2026-10-31 复核 P1）。
 * 不是同一个文件时尽量原样 link 回去，然后由调用方重试/报错。
 */
function takeOverStale(file, expected) {
  const moved = `${file}.stale-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.renameSync(file, moved);
  } catch (error) {
    if (['ENOENT', 'EPERM', 'EBUSY'].includes(error?.code)) return false;
    throw error;
  }
  let movedStat = null;
  try { movedStat = fs.statSync(moved); } catch { /* 下面按不一致处理 */ }
  const holder = readHolder(moved);
  const sameFile = Boolean(movedStat && expected?.stat
    && Number(movedStat.ino) === Number(expected.stat.ino)
    && Number(movedStat.dev) === Number(expected.stat.dev));
  const sameHolder = expected?.holder
    ? Boolean(holder
      && Number(holder.pid) === Number(expected.holder.pid)
      && String(holder.hostname || '') === String(expected.holder.hostname || '')
      && String(holder.bootId || '') === String(expected.holder.bootId || '')
      && String(holder.procStart || '') === String(expected.holder.procStart || ''))
    : !holder;
  if (!sameFile || !sameHolder) {
    // 移走的是别人刚发布的活锁：尽量放回去，绝不继续 publish。
    let restored = false;
    try { fs.linkSync(moved, file); restored = true; } catch { /* 无硬链接或锁名已被占用 */ }
    if (!restored) {
      // 无硬链接文件系统上退回按内容复制：锁语义只看内容，removeOwnLock 也按内容校验。
      try {
        const raw = fs.readFileSync(moved);
        const fd = fs.openSync(file, 'wx', 0o600);
        try { fs.writeSync(fd, raw); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
        try { fs.chmodSync(file, 0o600); } catch { /* 某些文件系统不支持 */ }
        restored = true;
      } catch { /* 锁名已被第三个进程占用：保留 moved 给运维，绝不能删掉别人的活锁 */ }
    }
    if (restored) { try { fs.unlinkSync(moved); } catch { /* ignore */ } }
    return restored ? 'restored' : 'lost';
  }
  try { fs.unlinkSync(moved); } catch { /* ignore */ }
  return 'taken';
}

/**
 * SQLite 内核互斥：BEGIN EXCLUSIVE 是跨进程的文件锁，进程崩溃/被 SIGKILL 时由内核释放。
 * 不用文件“接管”来做互斥，否则保护锁自己也会遇到同一套陈旧接管竞态。
 */
function acquireSqliteMutex(dbPath, { timeoutMs = FRESH_LOCK_GRACE_MS, label = '实例锁保护锁' } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    let db = null;
    try {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
      db = new DatabaseSync(dbPath);
      try { fs.chmodSync(dbPath, 0o600); } catch { /* 某些文件系统不支持 */ }
      // 不用 busy_timeout 阻塞：拿不到就自己短暂退避，便于超时与清理。
      db.exec('PRAGMA busy_timeout = 0');
      db.exec('BEGIN EXCLUSIVE');
      let released = false;
      return {
        path: dbPath,
        release: () => {
          if (released) return;
          released = true;
          try { db.exec('ROLLBACK'); } catch { /* 已断开/已回滚 */ }
          try { db.close(); } catch { /* 忽略 */ }
        }
      };
    } catch (error) {
      try { db?.close(); } catch { /* 忽略 */ }
      if (!/SQLITE_BUSY|database is locked/i.test(String(error?.message ?? error))) {
        throw lockFsError(`获取${label}`, dbPath, error);
      }
      sleep(25);
    }
  }
  const error = new Error(`无法获取${label}（并发争用）：${dbPath}`);
  error.code = 'E_INSTANCE_LOCKED';
  throw error;
}

/**
 * 跨进程保护锁：把"重新检查 + 接管陈旧锁 + 发布新锁"放进同一段互斥。
 */
function acquireGuard(file) {
  return acquireSqliteMutex(path.join(path.dirname(file), GUARD_NAME));
}

/**
 * 数据/安装目录的共享锁目录：默认是数据目录同级的 locks/。
 * Docker 通过 QQ_AGENT_LOCK_DIR=/locks + `./locks:/locks` 把它映射到同一宿主目录，
 * 宿主机 ops 默认也算出同一个 `<data 父目录>/locks`，两边不会各拿一把锁。
 */
export function dataDirLockDir(dataDir) {
  const configured = String(process.env.QQ_AGENT_LOCK_DIR || '').trim();
  if (configured) return path.resolve(configured);
  return path.join(path.dirname(canonicalDataDir(dataDir)), 'locks');
}

/** 原子发布 .instance-id：先写临时文件并 fsync，再 link 到目标；崩溃不会留下空文件。 */
function writeInstanceId(idFile, value) {
  const tmp = `${idFile}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  let fd = null;
  try {
    fd = fs.openSync(tmp, 'wx', 0o600);
    fs.writeSync(fd, value);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    try { fs.chmodSync(tmp, 0o600); } catch { /* 某些文件系统不支持 */ }
    try {
      fs.linkSync(tmp, idFile);
    } catch (error) {
      if (error?.code === 'EEXIST') return false;
      // 硬链接不可用的文件系统（部分 FAT/网络盘）：退回 O_EXCL，写入失败会删掉半成品。
      if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'ENOSYS'].includes(error?.code)) throw error;
      let out = null;
      try {
        out = fs.openSync(idFile, 'wx', 0o600);
        fs.writeSync(out, value);
        fs.fsyncSync(out);
      } catch (fallback) {
        if (fallback?.code === 'EEXIST') return false;
        throw fallback;
      } finally {
        if (out !== null) { try { fs.closeSync(out); } catch { /* ignore */ } }
      }
    }
    return true;
  } finally {
    if (fd !== null) { try { fs.closeSync(fd); } catch { /* ignore */ } }
    try { fs.rmSync(tmp, { force: true }); } catch { /* 已 link 或未创建 */ }
  }
}

/** 同一父目录下多个数据目录时，用稳定实例 ID 区分锁文件；不能只看目录名。 */
export function dataDirLockKey(dataDir) {
  const explicit = String(process.env.QQ_AGENT_INSTANCE_ID || '').trim();
  if (explicit) return explicit.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80) || 'instance';
  const lockDir = dataDirLockDir(dataDir);
  const idFile = path.join(lockDir, '.instance-id');
  const valid = (value) => /^[A-Za-z0-9._-]{6,80}$/.test(String(value || '').trim());
  const read = () => {
    try {
      const value = fs.readFileSync(idFile, 'utf8').trim();
      return valid(value) ? value : '';
    } catch { return ''; }
  };
  // 首次并发启动时另一个进程可能刚 create、还没写完：短暂重读，不能把瞬时半写
  // 当成永久损坏，也不能在无效内容上现场换随机 ID。
  const readSettled = () => {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const value = read();
      if (value) return value;
      sleep(10);
    }
    return '';
  };
  const fail = (detail) => {
    const error = new Error(`实例锁标识不可用（${detail}）：${idFile}。请确认锁目录可写，或设置 QQ_AGENT_INSTANCE_ID。`);
    error.code = 'E_INSTANCE_LOCKED';
    throw error;
  };
  let exists = false;
  try { exists = fs.existsSync(idFile); } catch { exists = false; }
  if (exists) {
    const value = readSettled();
    if (value) return value;
    // 文件存在但内容无效：绝不能现场换一个随机 ID 继续跑，否则两次获取会各拿一把锁。
    // 唯一例外是“0 字节且已过创建宽限期”的硬杀残留：把它改名留档后原子重建；
    // 非空损坏内容仍然 fail-closed。
    let staleEmpty = false;
    try {
      const stat = fs.statSync(idFile);
      staleEmpty = Number(stat.size) === 0
        && Date.now() - Number(stat.mtimeMs || 0) >= FRESH_LOCK_GRACE_MS;
    } catch { staleEmpty = false; }
    if (staleEmpty) {
      try {
        fs.renameSync(idFile, `${idFile}.invalid-${Date.now()}`);
      } catch (error) {
        fail(`空标识文件无法移走（${error?.message ?? error}）`);
      }
    } else {
      fail('文件存在但内容无效');
    }
  }
  // 兼容上一个版本把 ID 写在数据目录里的部署：搬进恢复不会替换的 locks/。
  let legacy = '';
  try {
    const value = fs.readFileSync(path.join(canonicalDataDir(dataDir), '.instance-id'), 'utf8').trim();
    if (valid(value)) legacy = value;
  } catch { /* 新部署 */ }
  const generated = legacy || crypto.randomBytes(16).toString('hex');
  try {
    fs.mkdirSync(lockDir, { recursive: true, mode: 0o700 });
    if (!writeInstanceId(idFile, generated)) {
      const raced = readSettled();
      if (raced) return raced;
      fail('并发创建后内容无效');
    }
  } catch (error) {
    if (error?.code === 'EEXIST') {
      const raced = readSettled();
      if (raced) return raced;
      fail('并发创建后内容无效');
    }
    fail(`无法写入（${error?.message ?? error}）`);
  }
  const saved = readSettled();
  if (!saved) fail('写入后无法读回有效标识');
  return saved;
}

/**
 * 数据目录恢复/启动交接锁：放在数据目录**外面**（数据目录会被 restore 整体改名），
 * restore 从检查实例锁到目录替换完成都持有它，应用启动先拿它再拿实例锁。
 */
export function acquireDataDirTransitionLock(dataDir, { timeoutMs = 10 * 60 * 1000 } = {}) {
  // 只用所有参与者都看得见的共享目录；不再回退到进程自己的 os.tmpdir()，
  // 否则不同 TMPDIR/容器命名空间会各拿一把锁，restore 与启动失去互斥。
  const lockDir = dataDirLockDir(dataDir);
  const key = dataDirLockKey(dataDir);
  const lockPath = path.join(lockDir, `${key}.restore.lock.sqlite`);
  const lock = acquireSqliteMutex(lockPath, { timeoutMs, label: '数据目录恢复/启动锁' });
  try {
    // 拿到交接锁后再收口：如果上一次 restore 在两次 rename 之间被硬杀，这里把
    // staging 换上去（或把 pre 换回来），不能对着空目录启动。
    const recovery = recoverRestoreJournal({ dataDir, lockDir, key });
    if (recovery.error) {
      const error = new Error(`数据目录恢复未收口：${recovery.error}`);
      error.code = 'E_RESTORE_RECOVERY';
      throw error;
    }
    lock.restoreRecovery = recovery;
    return lock;
  } catch (error) {
    try { lock.release(); } catch { /* 忽略 */ }
    throw error;
  }
}

/**
 * 只做启动前的 restore journal 收口，不创建实例锁。
 * singleInstanceLock=false 时也必须跑，否则中断的 restore 会对着空目录启动。
 */
export function recoverRestoreForStartup(dataDir, options = {}) {
  const transition = acquireDataDirTransitionLock(dataDir, options);
  try {
    return transition.restoreRecovery || { recovered: false, action: '' };
  } finally {
    transition.release();
  }
}

/**
 * 获取数据目录锁。成功返回 { file, release() }；失败抛 E_INSTANCE_LOCKED。
 * @param {string} dataDir
 * @param {{log?: Function}} [options]
 */
export function acquireInstanceLock(dataDir, options = {}) {
  // 实例锁在数据目录内，restore 会把整个目录改名；启动必须先在目录外和恢复交接。
  const transition = acquireDataDirTransitionLock(dataDir);
  try {
    const handle = acquireInstanceLockInner(dataDir, options);
    handle.restoreRecovery = transition.restoreRecovery;
    return handle;
  } finally {
    transition.release();
  }
}

function acquireInstanceLockInner(dataDir, { log = () => {} } = {}) {
  try {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  } catch (error) {
    throw lockFsError('创建数据目录', dataDir, error);
  }
  const file = path.join(canonicalDataDir(dataDir), LOCK_NAME);
  const existing = activeLocks.get(file);
  if (existing) {
    existing.count += 1;
    return makeHandle(file, existing.token);
  }
  const register = () => {
    const token = nextLockToken;
    nextLockToken += 1;
    activeLocks.set(file, { count: 1, token });
    installExitHook();
    return makeHandle(file, token);
  };

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const guard = acquireGuard(file);
    try {
      let published = false;
      try {
        published = publishLock(file);
      } catch (error) {
        throw lockFsError('写入实例锁', file, error);
      }
      if (published) return register();
      const { state, holder, stat, identityUnknown } = lockState(file);
      if (state === 'live' || state === 'foreign') {
        const who = holder
          ? `pid ${holder.pid}${holder.hostname ? ` @ ${holder.hostname}` : ''}`
          : '无法确认持有者';
        const oldHint = identityUnknown
          ? '该锁缺少进程启动标识（可能是旧版本或本机系统信息不可读），无法确认 PID 是否已被复用；请先确认原实例已经退出，再手动删除该锁文件。'
          : '同一数据目录只能跑一个实例；确认旧进程已退出后可删除该锁文件再启动。';
        const error = new Error(`数据目录已被另一个实例占用（${who}）：${file}。${oldHint}`);
        error.code = 'E_INSTANCE_LOCKED';
        error.holder = holder;
        throw error;
      }
      if (state === 'transient') {
        sleep(100);
        continue;
      }
      if (state !== 'stale') continue;
      log(`[lock] 接管陈旧实例锁：${file}（${holder?.pid ? `pid ${holder.pid} 已不存在` : '内容损坏且已过窗口期'}）`);
      const outcome = takeOverStale(file, { holder, stat });
      if (outcome === 'lost') {
        // 我们把别人刚发布的活锁移走了、且锁名已被第三个进程占用：本次 acquire 必须终止，
        // 不能再 publish（否则会与那个仍活着但暂时“无锁文件”的实例双持有）。
        const error = new Error(`并发接管锁失败，请重试：${file}`);
        error.code = 'E_INSTANCE_LOCKED';
        throw error;
      }
      // 接管和发布都还在保护锁内：不能留下锁名暂时空着的窗口给第三个进程。
      try {
        published = publishLock(file);
      } catch (error) {
        throw lockFsError('写入实例锁', file, error);
      }
      if (published) return register();
    } finally {
      guard.release();
    }
  }
  const error = new Error(`无法获取数据目录锁（并发争用）：${file}`);
  error.code = 'E_INSTANCE_LOCKED';
  throw error;
}


/**
 * 只读查看数据目录锁状态（运维 restore 前检查用）。
 * @returns {{file: string, state: 'absent'|'live'|'foreign'|'stale'|'transient', holder: object|null}}
 */
export function inspectInstanceLock(dataDir) {
  const file = path.join(canonicalDataDir(dataDir), LOCK_NAME);
  const { state, holder } = lockState(file);
  return { file, state, holder };
}
