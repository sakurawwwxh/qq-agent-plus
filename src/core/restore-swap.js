// restore 的目录替换细节：先完整复制 staging，再两次 rename；失败时回滚旧目录。
// 放在独立模块里，避免 ops.js 继续膨胀；journal 收口由 restore-journal.js 负责。
import fs from 'node:fs';
import path from 'node:path';
import { writeRestoreJournal, clearRestoreJournal } from './restore-journal.js';

const RUNTIME_FILES = [
  '.server.lock', '.server.lock.guard', '.server.lock.guard.sqlite', '.server.lock.guard.sqlite-journal',
  '.server.lock.guard.sqlite-wal', '.server.lock.guard.sqlite-shm',
  '.auto-update.lock', '.auto-update.lock.takeover',
  '.deploy.lock', '.deploy.lock.takeover', '.deploy-in-progress', '.maintenance.lock'
];

/**
 * @returns {{committed:boolean, rolledBackPrevious:boolean, error:Error|null}}
 */
export function swapRestoreDirectory({
  targetDir, pre, staging, dataRoot, hadPrevious, lockDir, lockKey, stamp, log = () => {}
}) {
  let committed = false;
  let rolledBackPrevious = false;
  let previousMoved = false;
  try {
    // 目标目录在 staging 完整复制前保持不动：硬杀最多留下 staging，不会留下半套目标。
    fs.mkdirSync(path.dirname(targetDir), { recursive: true });
    fs.rmSync(staging, { recursive: true, force: true });
    writeRestoreJournal(lockDir, lockKey, { target: targetDir, pre, staging, phase: 'copying', stamp, hadPrevious });
    fs.cpSync(dataRoot, staging, { recursive: true, force: true });
    for (const runtimeFile of RUNTIME_FILES) {
      try { fs.rmSync(path.join(staging, runtimeFile), { recursive: true, force: true }); } catch { /* 忽略 */ }
    }
    try { fs.chmodSync(staging, 0o700); } catch { /* 忽略 */ }
    writeRestoreJournal(lockDir, lockKey, { target: targetDir, pre, staging, phase: 'swapping', stamp, hadPrevious });
    if (hadPrevious) { fs.renameSync(targetDir, pre); previousMoved = true; }
    fs.renameSync(staging, targetDir);
    committed = true;
    clearRestoreJournal(lockDir, lockKey);
  } catch (error) {
    log(`恢复失败：${error?.message || error}`);
    try {
      // 先把 journal 降级成不可提升的 aborting，再动 staging：否则 rmSync 删到一半时
      // 崩溃，下次启动仍会按 swapping 把半套 staging 当成完整数据。
      writeRestoreJournal(lockDir, lockKey, { target: targetDir, pre, staging, phase: 'aborting', stamp, hadPrevious });
      if (previousMoved && !fs.existsSync(targetDir) && hadPrevious && fs.existsSync(pre)) {
        fs.renameSync(pre, targetDir);
        rolledBackPrevious = true;
      } else if (!previousMoved && hadPrevious && fs.existsSync(targetDir)) {
        // 改名/复制失败：旧目录还是完整的，可以直接启动。
        rolledBackPrevious = true;
      }
      if (fs.existsSync(staging)) fs.rmSync(staging, { recursive: true, force: true });
      if (!fs.existsSync(targetDir)) {
        log(`恢复未完成，目标目录仍不存在；恢复前的数据在 ${pre}，journal 已保留供下次启动收口`);
      } else {
        clearRestoreJournal(lockDir, lockKey);
      }
    } catch (rollbackError) {
      log(`回滚失败，恢复前的数据仍在 ${pre}：${rollbackError?.message || rollbackError}`);
    }
    return { committed, rolledBackPrevious, error };
  }
  return { committed, rolledBackPrevious, error: null };
}

/**
 * 服务启动失败后的回滚：target → failed、pre → target 之间同样有崩溃窗口。
 * 先写 journal（phase: rolling-back）；若在两次 rename 之间掉电，下次启动
 * recoverRestoreJournal 看到 target 不存在、pre 还在，会把 pre 换回来。
 */
export function rollbackRestoreDirectory({
  targetDir, pre, failed, lockDir, lockKey, stamp, log = () => {}
}) {
  writeRestoreJournal(lockDir, lockKey, {
    target: targetDir, pre, failed,
    staging: `${targetDir}.restore-staging-${stamp}`, phase: 'rolling-back', stamp, hadPrevious: true
  });
  try {
    if (fs.existsSync(targetDir)) fs.renameSync(targetDir, failed);
    fs.renameSync(pre, targetDir);
    clearRestoreJournal(lockDir, lockKey);
  } catch (error) {
    log(`回滚失败，恢复前的数据仍在 ${pre}：${error?.message || error}`);
    throw error;
  }
}
