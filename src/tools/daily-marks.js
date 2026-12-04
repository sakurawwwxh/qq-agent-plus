// 「每群每天一次」类动作的去重状态（群签到 / 群待办）。
// 以前只存在模块级 Map 里：进程一重启（每次部署/自动更新都重启）当天就能再签一次，
// 而签到是群里可见的对外写。这里落一份小 JSON，按上海自然日保留当天记录。
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../core/config.js';
import { todayKey } from '../core/util.js';

const FILE = path.join(DATA_DIR, 'daily-marks.json');
let cache = null;

function corrupt(message, cause) {
  return Object.assign(new Error(`每日去重状态损坏：${message}`), { code: 'E_DAILY_MARKS', cause });
}

function isDayKey(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function validateState(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw corrupt('顶层不是对象');
  if (!isDayKey(raw.day)) throw corrupt('day 字段缺失或不是有效日期');
  const signed = raw.signed ?? {};
  if (typeof signed !== 'object' || Array.isArray(signed)) throw corrupt('signed 字段格式不对');
  for (const [chatKey, value] of Object.entries(signed)) {
    if (!chatKey || !isDayKey(value)) throw corrupt(`signed.${chatKey} 不是有效日期`);
  }
  const todo = raw.todo ?? {};
  if (typeof todo !== 'object' || Array.isArray(todo)) throw corrupt('todo 字段格式不对');
  for (const [chatKey, rec] of Object.entries(todo)) {
    if (!chatKey || !rec || typeof rec !== 'object' || Array.isArray(rec)) throw corrupt(`todo.${chatKey} 不是对象`);
    if (!isDayKey(rec.day) || rec.day !== raw.day) throw corrupt(`todo.${chatKey}.day 与顶层日期不一致`);
    if (!Array.isArray(rec.mids)) throw corrupt(`todo.${chatKey}.mids 不是数组`);
    if (!Number.isInteger(rec.count) || rec.count < 0) throw corrupt(`todo.${chatKey}.count 不是非负整数`);
    const mids = rec.mids.map((mid) => String(mid ?? ''));
    if (mids.some((mid) => !mid)) throw corrupt(`todo.${chatKey}.mids 含空值`);
    if (new Set(mids).size !== mids.length) throw corrupt(`todo.${chatKey}.mids 含重复项`);
    if (rec.count !== mids.length) throw corrupt(`todo.${chatKey}.count 与 mids 数量不一致`);
  }
  return { signed, todo };
}

function load() {
  const day = todayKey();
  // 进程跨天运行：内存里的 day 必须跟着上海自然日滚动，否则待办上限/去重与签到
  // 在第二天仍按昨天的记录判断（文件里的 day 也会一直写旧值）。跨天时要重新读文件，
  // 不能直接拿空缓存覆盖别的进程刚写下的今天记录。
  if (cache && cache.day !== day) cache = null;
  if (cache) return cache;
  let text;
  try {
    text = fs.readFileSync(FILE, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') {
      cache = { day, signed: {}, todo: {} };
      return cache;
    }
    throw corrupt(`读取失败：${error?.message ?? error}`, error);
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    // 文件存在但坏了：不能当成“今天还没签/没设待办”，否则会重复外发并覆盖历史。
    throw corrupt(`JSON 解析失败：${error?.message ?? error}`, error);
  }
  const { signed, todo } = validateState(raw);
  if (raw.day > day) throw corrupt(`day ${raw.day} 晚于今天`);
  // 正常跨日：日期合法、内部结构也完整，才允许按新一天初始化。
  if (raw.day !== day) {
    cache = { day, signed: {}, todo: {} };
    return cache;
  }
  cache = { day, signed, todo };
  return cache;
}

function persist() {
  const data = load();
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
    const tmp = `${FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, FILE);
    try { fs.chmodSync(FILE, 0o600); } catch { /* 非 POSIX 文件系统忽略 */ }
    return true;
  } catch { return false; }
}

export function dailySignedDay(chatKey) {
  return String(load().signed[String(chatKey)] || '');
}

/** 返回是否已落盘；失败时内存也回滚，调用方必须停止外发。 */
export function markDailySigned(chatKey, day) {
  const data = load();
  const key = String(chatKey);
  const previous = data.signed[key];
  data.signed[key] = String(day);
  if (persist()) return true;
  if (previous === undefined) delete data.signed[key];
  else data.signed[key] = previous;
  return false;
}

/** 确定没签出去时释放占位；返回是否已落盘。 */
export function clearDailySigned(chatKey, day) {
  const data = load();
  const key = String(chatKey);
  if (day !== undefined && data.signed[key] !== String(day)) return true;
  const previous = data.signed[key];
  delete data.signed[key];
  if (persist()) return true;
  if (previous !== undefined) data.signed[key] = previous;
  return false;
}

/** 返回 { day, mids:Set, count }：mids 用 Set 给调用方沿用原来的判断写法。 */
export function dailyTodo(chatKey) {
  const rec = load().todo[String(chatKey)];
  if (!rec || rec.day !== load().day) return null;
  return { day: rec.day, mids: new Set(Array.isArray(rec.mids) ? rec.mids : []), count: Number(rec.count) || 0 };
}

export function saveDailyTodo(chatKey, rec) {
  const data = load();
  const key = String(chatKey);
  const previous = data.todo[key];
  data.todo[key] = { day: rec.day, mids: [...rec.mids], count: rec.count };
  if (persist()) return true;
  if (previous === undefined) delete data.todo[key];
  else data.todo[key] = previous;
  return false;
}

/**
 * 外发前原子占位（检查去重/每日上限 + 落盘）。返回 previous 供"确定没送达"时回滚。
 * 占位失败时调用方必须停止外发；结果未知时保留占位，避免重试造成两次对外写。
 */
export function reserveDailyTodo(chatKey, mid, max) {
  const day = todayKey();
  const rec = dailyTodo(chatKey);
  const today = rec && rec.day === day ? rec : { day, mids: new Set(), count: 0 };
  const key = String(mid);
  if (today.mids.has(key)) return { ok: false, reason: 'duplicate' };
  if (today.count >= Number(max)) return { ok: false, reason: 'limit' };
  const next = { day, mids: new Set(today.mids).add(key), count: today.count + 1 };
  if (!saveDailyTodo(chatKey, next)) return { ok: false, reason: 'persist' };
  return { ok: true };
}

/** 确定没发出去时只释放这一条 mid 的占位，保留同群其它并发占位。 */
export function releaseDailyTodo(chatKey, mid) {
  const day = todayKey();
  const rec = dailyTodo(chatKey);
  if (!rec || rec.day !== day) return true;
  const key = String(mid);
  if (!rec.mids.has(key)) return true;
  const mids = new Set(rec.mids);
  mids.delete(key);
  if (!mids.size) return removeDailyTodo(chatKey);
  return saveDailyTodo(chatKey, { day, mids, count: Math.max(0, rec.count - 1) });
}

/** 确定没发出去时释放占位；返回是否已落盘。 */
export function removeDailyTodo(chatKey) {
  const data = load();
  const key = String(chatKey);
  const previous = data.todo[key];
  delete data.todo[key];
  if (persist()) return true;
  if (previous !== undefined) data.todo[key] = previous;
  return false;
}

/** 仅供测试：清空内存与落盘状态。 */
export function resetDailyMarks() {
  cache = null;
  try { fs.rmSync(FILE, { force: true }); } catch { /* ignore */ }
}
