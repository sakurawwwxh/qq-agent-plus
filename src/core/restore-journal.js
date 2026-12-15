// restore 目录替换的崩溃恢复日志。
//
// ops restore 不再直接 rename 旧目录后往目标里拷；它先在同级目录完整复制 staging，
// 再把 target → pre、staging → target 两次 rename。两次 rename 之间仍有毫秒级窗口，
// 所以把 staging/pre/target 写进共享 locks/ 的 journal：下一次启动或 restore 拿到
// 交接锁后先收口，避免进程被 SIGKILL/OOM/掉电后对着空目录启动。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export function restoreJournalPath(lockDir, key) {
  return path.join(lockDir, `${key}.restore-journal.json`);
}

function journalTmp(file) {
  return `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
}

export function writeRestoreJournal(lockDir, key, data) {
  const file = restoreJournalPath(lockDir, key);
  fs.mkdirSync(lockDir, { recursive: true, mode: 0o700 });
  const tmp = journalTmp(file);
  const payload = JSON.stringify({ version: 1, ...data, updatedAt: Date.now() }, null, 2);
  try {
    fs.writeFileSync(tmp, payload, { mode: 0o600 });
    fs.renameSync(tmp, file);
    try { fs.chmodSync(file, 0o600); } catch { /* 某些文件系统不支持 */ }
  } finally {
    try { fs.rmSync(tmp, { force: true }); } catch { /* 已发布或未创建 */ }
  }
  return file;
}

export function clearRestoreJournal(lockDir, key) {
  try { fs.rmSync(restoreJournalPath(lockDir, key), { force: true }); } catch { /* 忽略 */ }
}

function canonicalForCompare(target, depth = 0) {
  try { return fs.realpathSync.native(target); } catch {
    // 数据目录是软链、且目标在 rename 窗口里暂时不存在时，realpath 会失败；
    // 沿软链解析到真实路径，避免 journal.target(realpath) 与启动时的原始路径误判不匹配。
    if (depth < 10) {
      try {
        if (fs.lstatSync(target).isSymbolicLink()) {
          const link = fs.readlinkSync(target);
          return canonicalForCompare(path.resolve(path.dirname(target), link), depth + 1);
        }
      } catch { /* 不是软链/读不到，继续按父目录规范化 */ }
    }
    try {
      return path.join(fs.realpathSync.native(path.dirname(target)), path.basename(target));
    } catch { return path.resolve(target); }
  }
}

/**
 * 收口上一次中断的 restore。返回 { recovered, action, error }。
 * 只接受与 dataDir 同名、且 staging/pre 与 target 同级的 journal，避免损坏文件
 * 或人为篡改把别的目录 rename 走。
 */
export function recoverRestoreJournal({ dataDir, lockDir, key }) {
  const file = restoreJournalPath(lockDir, key);
  let journal;
  try {
    journal = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error?.code === 'ENOENT') return { recovered: false, action: '' };
    return { recovered: false, action: '', error: `restore journal 不可读：${error?.message ?? error}` };
  }
  const target = canonicalForCompare(String(journal?.target || ''));
  const expected = canonicalForCompare(String(dataDir || ''));
  const staging = canonicalForCompare(String(journal?.staging || ''));
  const pre = canonicalForCompare(String(journal?.pre || ''));
  if (target !== expected) {
    return { recovered: false, action: '', error: `restore journal 目标不匹配：${target}` };
  }
  const base = path.basename(expected);
  const sameParent = (candidate) => path.dirname(candidate) === path.dirname(expected);
  const valid = (candidate, prefix) => sameParent(candidate)
    && path.basename(candidate).startsWith(`${base}${prefix}`);
  if (!valid(staging, '.restore-staging-') || !valid(pre, '.pre-restore-')) {
    return { recovered: false, action: '', error: 'restore journal 路径不合法' };
  }

  // 目标还在：要么还没开始换目录，要么新目录已经换好；staging 只是残留。
  if (fs.existsSync(target)) {
    try { fs.rmSync(staging, { recursive: true, force: true }); } catch { /* 忽略 */ }
    clearRestoreJournal(lockDir, key);
    return { recovered: true, action: 'kept-target' };
  }
  // 只有 swapping 阶段才代表 staging 已完整复制并校验过；copying 的暂存区可能只有半套，
  // 绝不能把它提升为正式数据，否则一次中断恢复就会启用半套目录。
  if (String(journal?.phase || '') !== 'swapping') {
    if (fs.existsSync(pre)) {
      fs.renameSync(pre, target);
      clearRestoreJournal(lockDir, key);
      return { recovered: true, action: 'restored-previous' };
    }
    return {
      recovered: false,
      action: '',
      error: `restore journal 阶段为 ${journal?.phase || 'unknown'}，暂存区未完成，拒绝提升`
    };
  }
  // 目标不在、staging 完整：把新目录换上去。
  if (fs.existsSync(staging)) {
    fs.renameSync(staging, target);
    clearRestoreJournal(lockDir, key);
    return { recovered: true, action: 'promoted-staging' };
  }
  // 目标不在、staging 也没了：旧目录还在 pre，至少把旧数据换回来。
  if (fs.existsSync(pre)) {
    fs.renameSync(pre, target);
    clearRestoreJournal(lockDir, key);
    return { recovered: true, action: 'restored-previous' };
  }
  return { recovered: false, action: '', error: 'restore journal 存在，但 target/staging/pre 都不存在' };
}
