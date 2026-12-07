// 备份演练的 SQLite 校验（从 ops.js 抽出，保持 ops 体量闸门）。
// 这里只做只读检查：找不到数据库、缺少 messages.sqlite、打不开或 integrity_check
// 失败都必须算演练失败，不能“跳过”后报成功。
import fs from 'node:fs';
import path from 'node:path';
import { openDatabase } from './sqlite.js';

export function listSqliteFiles(root, maxDepth = 3) {
  const found = [];
  const walk = (dir, depth) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name.endsWith('-wal') || entry.name.endsWith('-shm')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < maxDepth) walk(full, depth + 1);
      } else if (entry.isFile() && entry.name.endsWith('.sqlite')) {
        found.push(full);
      }
    }
  };
  walk(root, 0);
  return found;
}

/** 返回 { ok, count, message }；调用方负责把 message 打到 stderr。 */
const REQUIRED_MESSAGE_COLUMNS = ['chat_key', 'id', 'mid', 'ts', 'sender_id', 'text', 'self', 'state'];

export function verifyBackupDatabases(dataRoot) {
  const databases = listSqliteFiles(dataRoot);
  if (!databases.length) return { ok: false, count: 0, message: '归档里没有任何 SQLite 数据库，不能算恢复演练通过' };
  const messagesPath = path.join(dataRoot, 'messages.sqlite');
  let messageStat = null;
  try { messageStat = fs.lstatSync(messagesPath); } catch { /* 下面统一报缺失 */ }
  if (!messageStat) {
    return { ok: false, count: databases.length, message: '归档缺少 messages.sqlite，不能算恢复演练通过' };
  }
  if (!messageStat.isFile() || messageStat.isSymbolicLink()) {
    return { ok: false, count: databases.length, message: 'messages.sqlite 不是普通文件，不能算恢复演练通过' };
  }
  // 单独打开消息库核查：即使它没被 listSqliteFiles 扫到，也不能让“目录/特殊文件”
  // 或“空库”混过演练。结构完整、0 条记录的库仍然允许。
  let messagesDb = null;
  try {
    messagesDb = openDatabase(messagesPath, { readOnly: true });
    const row = messagesDb.prepare('PRAGMA integrity_check').get();
    const verdict = row ? Object.values(row)[0] : '';
    if (verdict !== 'ok') return { ok: false, count: databases.length, message: `messages.sqlite: integrity_check=${verdict || '未知'}` };
    const table = messagesDb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='messages'").get();
    if (!table) return { ok: false, count: databases.length, message: 'messages.sqlite: 缺少 messages 表（空库或不是本项目的数据库）' };
    const columns = new Set(messagesDb.prepare('PRAGMA table_info(messages)').all().map((item) => String(item.name)));
    const missing = REQUIRED_MESSAGE_COLUMNS.filter((column) => !columns.has(column));
    if (missing.length) return { ok: false, count: databases.length, message: `messages.sqlite: messages 表缺少字段 ${missing.join(', ')}` };
  } catch (error) {
    return { ok: false, count: databases.length, message: `messages.sqlite: integrity_check 失败（${error?.message || error}）` };
  } finally {
    try { messagesDb?.close(); } catch { /* 忽略 */ }
  }
  for (const file of databases) {
    if (path.resolve(file) === path.resolve(messagesPath)) continue;
    const name = path.relative(dataRoot, file);
    let db = null;
    try {
      db = openDatabase(file, { readOnly: true });
      const row = db.prepare('PRAGMA integrity_check').get();
      const verdict = row ? Object.values(row)[0] : '';
      if (verdict !== 'ok') return { ok: false, count: databases.length, message: `${name}: integrity_check=${verdict || '未知'}` };
    } catch (error) {
      return { ok: false, count: databases.length, message: `${name}: integrity_check 失败（${error?.message || error}）` };
    } finally {
      try { db?.close(); } catch { /* 忽略 */ }
    }
  }
  return { ok: true, count: databases.length, message: '' };
}
