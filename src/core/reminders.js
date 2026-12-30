// 定时提醒：群友让机器人"X 点提醒我 Y" —— 落盘持久化（重启不丢），到点走主动唤醒，
// 由模型用人设口吻把提醒说出来（而不是系统模板直发）。
// 与 schedule_wake 的区别：那个是"给自己排开口时机"、内存态、每会话只留一条；
// 这里是"给别人设的承诺"、持久化、可多条、可查询/取消。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from './config.js';
import { minuteOfDayInZone, sanitizeUserText } from './util.js';

const FILE = path.join(DATA_DIR, 'reminders.json');
export const MAX_REMINDER_TEXT = 200;
const MAX_PER_CHAT = 10;      // 单个会话待触发上限（防刷）
const MAX_PENDING = 50;       // 全局待触发上限
const DONE_KEEP = 5;          // 每个会话保留最近几条已完成记录（供 list 查看）
const MAX_DELAY_MS = 30 * 24 * 60 * 60 * 1000; // 最多 30 天后（再远没意义）
const EXPIRE_AFTER_MS = 12 * 60 * 60 * 1000;   // 离线导致迟到超过 12 小时 → 作废不补发

// ── 周期提醒（repeat）与 IANA 时区 ─────────────────────────────────────────
// repeat = { kind: 'daily'|'weekly'|'cron', hour, minute, weekday, cron, tz, jitterMs }
// 到点触发后 markFired 不再结束，而是重算下一次（re-arm）；错过只补最近一次（见 reconcileRecurring）。
const DOW_NAMES = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };

/** IANA 时区合法性（本机 Intl 认不出就拒，fail-closed）。 */
export function validTimezone(tz) {
  const name = String(tz || '').trim();
  if (!name) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: name }); return true; } catch { return false; }
}

// Intl.DateTimeFormat 构造很贵（每次几十微秒），nextCronAt 会按分钟扫最多 20280 次；
// 不缓存的话一条周提醒就能同步卡住事件循环近一秒（2026-10-30 全项目审查）。
const wallFormatters = new Map();
function wallFormatter(tz) {
  const key = String(tz || '');
  let formatter = wallFormatters.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hour12: false,
      year: 'numeric', month: '2-digit', day: '2-digit',
      weekday: 'short', hour: '2-digit', minute: '2-digit'
    });
    wallFormatters.set(key, formatter);
  }
  return formatter;
}

/** 时刻 ms 在时区 tz 里的完整挂钟时间（含年月日与星期）。 */
function zonedParts(ms, tz) {
  const parts = {};
  for (const part of wallFormatter(tz).formatToParts(ms)) parts[part.type] = part.value;
  let hour = Number(parts.hour);
  if (hour === 24) hour = 0;   // 某些 ICU 把午夜格式化成 24
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour,
    minute: Number(parts.minute),
    dow: DOW_NAMES[String(parts.weekday || '').toLowerCase()] ?? 0
  };
}

/** 时刻 ms 在时区 tz 里的挂钟时间 { hour, minute, dow }。 */
export function zonedWallClock(ms, tz) {
  const p = zonedParts(ms, tz);
  return { hour: p.hour, minute: p.minute, dow: p.dow };
}

/** 本地日历前进 n 天（用 UTC 日期字段做日历运算，不受时区影响）。 */
function addLocalDays({ year, month, day }, n) {
  const t = new Date(Date.UTC(year, month - 1, day) + n * 86400000);
  return { year: t.getUTCFullYear(), month: t.getUTCMonth() + 1, day: t.getUTCDate() };
}

/**
 * 把"本地挂钟时间"解成时间戳：先当成 UTC 猜一次，再按时区偏移定点迭代。
 * 原来的做法是"挂钟分钟差 + 结果回读校正"，在夏令时切换日会错：实际经过时间与挂钟差
 * 相差 ±1 小时，回读校正可能再加/减一整天（美东春季调时 23:00 被排到 46 小时后；
 * 秋季回拨 00:00 返回与输入相同的时刻，不是"下一次"）。改成按本地日期求解后，
 * 夏季/冬季/DST 前后以及 30/45 分钟偏移的时区都按同一套逻辑处理。
 * 不存在的挂钟时间（春季跳过的 02:30）会收敛到跳变后的临近时刻（如 03:30）。
 */
function wallToInstant({ year, month, day, hour, minute }, tz, biasMs = 0) {
  const wallUtc = Date.UTC(year, month - 1, day, hour, minute);
  let guess = wallUtc + (Number(biasMs) || 0);
  let previous = null;
  for (let i = 0; i < 4; i += 1) {
    const p = zonedParts(guess, tz);
    const seenUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    const offset = seenUtc - guess;          // 时区偏移（含 DST）
    const next = wallUtc - offset;
    if (Math.abs(next - guess) < 1000) return next;
    previous = guess;
    guess = next;
  }
  // 不收敛 = 这个挂钟时间在当天不存在（春季跳过的那一小时）。取震荡里的较晚者，
  // 即"跳变之后最近的时刻"（02:30 → 03:30），比提前一小时触发更符合直觉。
  return Math.max(guess, previous ?? guess);
}

/**
 * 某本地日期上、目标挂钟时间的**最早一次未来出现**。
 * 秋季回拨时同一个挂钟时间有两次（如纽约 01:30 EDT 与 01:30 EST）：`wallToInstant`
 * 只解出一个瞬时、落在哪一次取决于初始猜测，基准夹在两次之间时容易漏掉还未来的那次。
 * 这里用 -24h/0/+24h 三个初值各解一次，收集"本地日期与挂钟都对得上且晚于基准"的结果取最早；
 * 一个都对不上（春季跳过的 02:30）时退回跳变后的临近时刻（03:30）。
 */
function resolveOnDate(parts, tz, afterMs) {
  const matches = [];
  for (const bias of [-24 * 3600e3, 0, 24 * 3600e3]) {
    const at = wallToInstant(parts, tz, bias);
    if (!(at > afterMs)) continue;
    const p = zonedParts(at, tz);
    if (p.year !== parts.year || p.month !== parts.month || p.day !== parts.day) continue;
    if (p.hour !== parts.hour || p.minute !== parts.minute) continue;
    matches.push(at);
  }
  if (matches.length) return Math.min(...matches);
  // 这个挂钟时间当天不存在（春季跳变）：取跳变之后最接近的时刻。
  const gap = wallToInstant(parts, tz);
  if (gap > afterMs) {
    const p = zonedParts(gap, tz);
    if (p.year === parts.year && p.month === parts.month && p.day === parts.day) return gap;
  }
  return null;
}

/** 下一个本地日期的 hour:minute（严格晚于 afterMs）。 */
export function nextDailyAt({ hour, minute }, tz, afterMs) {
  const after = Number(afterMs);
  if (!Number.isFinite(after)) return null;
  const cur = zonedParts(after, tz);
  let date = { year: cur.year, month: cur.month, day: cur.day };
  const target = { hour: Number(hour) || 0, minute: Number(minute) || 0 };
  for (let i = 0; i < 3; i += 1) {
    const candidate = resolveOnDate({ ...date, ...target }, tz, after);
    if (candidate) return candidate;
    date = addLocalDays(date, 1);
  }
  return after + 86400000;   // 理论不可达；宁可晚一天也不要返回过去
}

/** 下一个星期几的 hour:minute（weekday 0=周日，严格晚于 afterMs）。 */
export function nextWeeklyAt({ weekday, hour, minute }, tz, afterMs) {
  const after = Number(afterMs);
  if (!Number.isFinite(after)) return null;
  const cur = zonedParts(after, tz);
  const targetDow = ((Number(weekday) % 7) + 7) % 7;
  let date = addLocalDays({ year: cur.year, month: cur.month, day: cur.day }, (targetDow - cur.dow + 7) % 7);
  const target = { hour: Number(hour) || 0, minute: Number(minute) || 0 };
  for (let i = 0; i < 3; i += 1) {
    const candidate = resolveOnDate({ ...date, ...target }, tz, after);
    if (candidate) return candidate;
    date = addLocalDays(date, 7);
  }
  return after + 7 * 86400000;
}

/** 5 字段简化 cron：分 时 日 月 周。日/月只认 *；分/时/周支持数字、列表 a,b、区间 a-b、步进 。
 *  返回 { minutes:Set, hours:Set, dows:Set } 或 null（不合法）。 */
export function parseCron5(expr) {
  const fields = String(expr || '').trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const [minF, hourF, domF, monF, dowF] = fields;
  if (domF !== '*' || monF !== '*') return null;
  const parseField = (field, min, max, names = {}) => {
    const out = new Set();
    for (const part of field.split(',')) {
      if (part === '*') {   // 裸 * = 全量（每分钟/每小时/每天）：漏了它 '0 9 * * *' 都解析不出来
        for (let v = min; v <= max; v += 1) out.add(v);
        continue;
      }
      const stepMatch = /^\*\/(\d+)$/.exec(part);
      if (stepMatch) {
        const step = Number(stepMatch[1]);
        if (!Number.isInteger(step) || step <= 0) return null;
        for (let v = min; v <= max; v += step) out.add(v);
        continue;
      }
      const range = /^(\w+)-(\w+)(?:\/(\d+))?$/.exec(part);
      if (range) {
        const a = /^\d+$/.test(range[1]) ? Number(range[1]) : names[range[1].toLowerCase()];
        const b = /^\d+$/.test(range[2]) ? Number(range[2]) : names[range[2].toLowerCase()];
        const step = range[3] ? Number(range[3]) : 1;
        if (!Number.isInteger(a) || !Number.isInteger(b) || a < min || b > max || a > b || step <= 0) return null;
        for (let v = a; v <= b; v += step) out.add(v);
        continue;
      }
      const single = /^\d+$/.test(part) ? Number(part) : names[part.toLowerCase()];
      if (!Number.isInteger(single) || single < min || single > max) return null;
      out.add(single);
    }
    return out.size ? out : null;
  };
  const minutes = parseField(minF, 0, 59);
  const hours = parseField(hourF, 0, 23);
  const dows = parseField(dowF, 0, 7, DOW_NAMES);
  if (!minutes || !hours || !dows) return null;
  // 标准 cron 里 0 和 7 都表示周日；先允许解析到 7，再归一成 0。
  if (dows.has(7)) { dows.delete(7); dows.add(0); }
  return { minutes, hours, dows };
}

/** 下一个满足 cron 的时刻（逐分钟扫描，两周上限 20280 次循环（覆盖夏令时回拨的 169 小时周），开销可忽略）。 */
export function nextCronAt(cron, tz, afterMs) {
  const parsed = typeof cron === 'string' ? parseCron5(cron) : cron;
  if (!parsed) return null;
  const after = Number(afterMs);
  if (!Number.isFinite(after)) return null;
  // DST 语义按"绝对分钟扫描"（与系统 cron 一致）：秋季回拨时同一个挂钟时间可能出现
  // 两次（如 01:30 EDT/EST 各触发一次），春季跳过的挂钟时间（02:30）当天不触发。
  // daily/weekly 走本地日期求解，跳过的时刻会顺延到 03:30；两者口径不同属有意保留，
  // 因为 cron 表达式本身就允许一天多次（*/15 等），不能按"每个本地日期只触发一次"去重。
  let cursor = after - (after % 60000) + 60000;
  for (let i = 0; i < 20280; i += 1) {
    const wall = zonedWallClock(cursor, tz);
    if (parsed.minutes.has(wall.minute) && parsed.hours.has(wall.hour) && parsed.dows.has(wall.dow)) return cursor;
    cursor += 60000;
  }
  return null;
}

/** 落在免打扰窗口（挂钟 HH:MM-HH:MM）内 → 顺延到窗口结束；最多顺延两次防死循环。 */
function pushOutOfQuiet(atMs, tz, quiet) {
  if (!quiet || !quiet.start || !quiet.end) return atMs;
  const toMin = (t) => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(t).trim());
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
  };
  const start = toMin(quiet.start);
  const end = toMin(quiet.end);
  if (start === null || end === null) return atMs;
  let result = atMs;
  for (let i = 0; i < 2; i += 1) {
    const wall = zonedWallClock(result, tz);
    const cur = wall.hour * 60 + wall.minute;
    const inWindow = start <= end ? (cur >= start && cur < end) : (cur >= start || cur < end);
    if (!inWindow) return result;
    let delta = end - cur;
    if (delta <= 0) delta += 1440;
    // 窗口结束时刻按本地挂钟求解：直接加绝对分钟在 DST 切换夜会差一小时
    //（例如免打扰 22:00-07:00，春季调时夜会落到 08:00 而不是 07:00）。
    const p = zonedParts(result, tz);
    const endDate = (start <= end || cur < end)
      ? { year: p.year, month: p.month, day: p.day }
      : addLocalDays({ year: p.year, month: p.month, day: p.day }, 1);
    const endAt = wallToInstant({ ...endDate, hour: Math.floor(end / 60), minute: end % 60 }, tz);
    result = endAt > result ? endAt : result + delta * 60000;
  }
  return result;
}

/** repeat 项的"下一次出现"：目标时刻 + 抖动 + 免打扰顺延。非法 repeat 返回 null。 */
export function nextOccurrenceAt(item, afterMs, { quiet = null } = {}) {
  const repeat = item?.repeat;
  if (!repeat || typeof repeat !== 'object') return null;
  // 显式写了时区但不合法：返回 null（由调用方标 failed 并给出原因），
  // 不能静默换成上海 —— 那会把提醒整体平移 8~13 小时，比失败更难发现。
  const tzRaw = String(repeat.tz ?? '').trim();
  if (tzRaw && !validTimezone(tzRaw)) return null;
  const tz = tzRaw || 'Asia/Shanghai';
  const jitter = Math.max(0, Math.min(3600000, Number(repeat.jitterMs) || 0));
  let at = null;
  if (repeat.kind === 'daily') {
    if (!Number.isInteger(repeat.hour) || !Number.isInteger(repeat.minute)) return null;
    at = nextDailyAt({ hour: repeat.hour, minute: repeat.minute }, tz, afterMs);
  } else if (repeat.kind === 'weekly') {
    if (!Number.isInteger(repeat.weekday) || !Number.isInteger(repeat.hour) || !Number.isInteger(repeat.minute)) return null;
    at = nextWeeklyAt({ weekday: repeat.weekday, hour: repeat.hour, minute: repeat.minute }, tz, afterMs);
  } else if (repeat.kind === 'cron') {
    at = nextCronAt(repeat.cron, tz, afterMs);
  }
  if (at === null) return null;
  if (jitter) at += Math.floor(Math.random() * jitter);
  return pushOutOfQuiet(at, tz, quiet);
}

/** repeat 描述的校验与归一（add 入口用）：非法抛可读错误。 */
export function normalizeRepeat(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (/^daily$/i.test(text)) return { kind: 'daily', hour: 9, minute: 0 };
    const weekly = /^weekly[:：]\s*(sun|mon|tue|wed|thu|fri|sat|\d)$/i.exec(text);
    if (weekly) {
      const w = weekly[1].toLowerCase();
      return { kind: 'weekly', weekday: DOW_NAMES[w] ?? (Number(w) % 7), hour: 9, minute: 0 };
    }
    if (/\s/.test(text)) {
      if (parseCron5(text)) return { kind: 'cron', cron: text };
      throw new Error('cron 表达式不合法（5 字段：分 时 日 月 周；日/月只认 *）');
    }
    throw new Error('repeat 只支持 daily / weekly:周几 / 5 字段 cron');
  }
  if (typeof raw !== 'object') throw new Error('repeat 格式不合法');
  const kind = String(raw.kind || '').toLowerCase();
  if (!['daily', 'weekly', 'cron'].includes(kind)) throw new Error('repeat.kind 只能是 daily / weekly / cron');
  const tz = raw.tz === undefined || raw.tz === null || raw.tz === '' ? undefined : String(raw.tz).trim();
  if (tz !== undefined && !validTimezone(tz)) throw new Error(`tz 不是合法的 IANA 时区：${tz}`);
  const jitterMs = raw.jitterMs === undefined ? 0 : Math.max(0, Math.min(3600000, Math.floor(Number(raw.jitterMs) || 0)));
  if (kind === 'cron') {
    if (!parseCron5(String(raw.cron || ''))) throw new Error('cron 表达式不合法（5 字段，日/月只认 *）');
    return { kind, cron: String(raw.cron).trim(), ...(tz ? { tz } : {}), ...(jitterMs ? { jitterMs } : {}) };
  }
  // 缺省与字符串写法同口径：只给 kind 时按 09:00；给了 hour 没给 minute 按整点。
  const hour = raw.hour === undefined ? 9 : Number(raw.hour);
  const minute = raw.minute === undefined ? 0 : Number(raw.minute);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23 || !Number.isInteger(minute) || minute < 0 || minute > 59) {
    throw new Error('repeat 需要 hour(0-23) 与 minute(0-59)');
  }
  if (kind === 'weekly') {
    const weekday = Number(raw.weekday);
    if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) throw new Error('weekly 需要 weekday(0=周日 … 6=周六)');
    return { kind, weekday, hour, minute, ...(tz ? { tz } : {}), ...(jitterMs ? { jitterMs } : {}) };
  }
  return { kind, hour, minute, ...(tz ? { tz } : {}), ...(jitterMs ? { jitterMs } : {}) };
}

/** "HH:MM" → 下一次出现的绝对毫秒（按项目统一时区 UTC+8；已过则算明天）。非法返回 null。 */
export function nextAtFromHHMM(hhmm, now = Date.now()) {
  const m = /^(\d{1,2})[:：](\d{2})$/.exec(String(hhmm || '').trim());
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (hour > 23 || minute > 59) return null;
  const nowMin = minuteOfDayInZone(now);
  const targetMin = hour * 60 + minute;
  let deltaMin = targetMin - nowMin;
  if (deltaMin <= 0) deltaMin += 24 * 60;   // 已过（或就是此刻）→ 明天同一时刻
  return now + deltaMin * 60 * 1000;
}

export class ReminderStore {
  constructor(file = FILE) {
    this.file = file;
    this.items = this.#load();
  }

  #load() {
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch (error) {
      // 首次运行没有文件是正常的，只有"文件在但读不了"才值得报警并留档：
      // 静默返回空数组的后果是「提示没设成」——下一次 #save 会用空列表覆盖掉
      // 那份损坏文件，用户再也查不出提醒为什么消失（2026-09-29 审查 P2）。
      if (error?.code !== 'ENOENT') {
        console.error(`[reminder] 读取 ${this.file} 失败，本次按"没有提醒"处理，原文件已备份为 .broken-<时间戳>：`, error?.message ?? error);
        try { fs.renameSync(this.file, `${this.file}.broken-${Date.now()}`); } catch { /* 备份失败就留在原处，至少不覆盖 */ }
      }
      return [];
    }
    return Array.isArray(raw?.items) ? raw.items.filter((x) => x && x.id && x.chatKey && x.at) : [];
  }

  #save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      // 与全仓其它落盘点同口径：tmp + rename 原子替换（此前这里是唯一的直接覆盖写），
      // flush 让 rename 之前数据已经落盘，避免断电后留下"改名成功、内容为空"的文件。
      const tmp = `${this.file}.${process.pid}.tmp`;
      try { fs.rmSync(tmp, { force: true }); } catch { /* 不存在就算了 */ }
      fs.writeFileSync(tmp, JSON.stringify({ items: this.items }, null, 2), { encoding: 'utf8', mode: 0o600, flush: true });
      fs.renameSync(tmp, this.file);
      fs.chmodSync(this.file, 0o600);
    } catch (error) {
      // 落盘失败不影响内存态，但必须留痕：此前静默吞掉，磁盘满时用户看到"设好了"，
      // 重启后提醒全没了且没有任何线索（2026-09-29 审查 P2）。
      console.error('[reminder] 落盘失败（内存态继续用，重启会丢）:', error?.message ?? error);
    }
  }

  #prune() {
    // 每个会话只保留最近 DONE_KEEP 条已完成（fired/expired/canceled），pending 不剪
    const byChat = new Map();
    for (const it of this.items) {
      if (it.status === 'pending') continue;
      const list = byChat.get(it.chatKey) || [];
      list.push(it);
      byChat.set(it.chatKey, list);
    }
    const drop = new Set();
    for (const list of byChat.values()) {
      list.sort((a, b) => (b.finishedAt || 0) - (a.finishedAt || 0));
      for (const it of list.slice(DONE_KEEP)) drop.add(it.id);
    }
    if (drop.size) this.items = this.items.filter((it) => !drop.has(it.id));
  }

  /** 新增一条提醒。返回 { id, at }；超出限制/参数非法时抛带可读原因的错。
   *  createdBy = 谁提的（"a 让你提醒 b"里的 a）；targetName = 提醒谁（b）。
   *  两者都是可选的事实信息，只用于到点派发时的话术归属（2026-10-10 用户反馈：
   *  此前不记归属，派发话术又套着"你给自己留过话"的框架，模型会自己圆归属）。 */
  add({ chatKey, at, text, createdBy = '', targetName = '', repeat = null, quiet = null, refAt = 0 }) {
    const when = Number(at);
    // 提醒正文是"用户可诱导模型原样搬运"的文本，落盘前统一弱化段头（提示注入面，2026-09-28 审查 P2）
    const body = sanitizeUserText(String(text || '').trim()).slice(0, MAX_REMINDER_TEXT);
    if (!chatKey) throw new Error('缺少会话');
    if (!body) throw new Error('提醒内容不能为空');
    if (!Number.isFinite(when)) throw new Error('提醒时间不合法');
    const now = Date.now();
    if (when <= now + 5000) throw new Error('提醒时间必须晚于现在');
    if (when - now > MAX_DELAY_MS) throw new Error('最多只能设到 30 天后');
    // #9：先把"早就过期、还没被巡检标掉"的项标成 expired（它们才是真占着 pending 名额的那批），
    // 再剪留档，最后判上限 —— 否则用户会因为一堆早该作废的提醒而被告知"满了"。
    let expiredNow = false;
    for (const it of this.expired(now)) {
      if (it.repeat) {
        // 周期项不能整条作废：跳过这一期并 re-arm（与 orchestrator 的过期处理同口径）。
        this.skipOccurrence(it.id, now);
        expiredNow = true;
        continue;
      }
      it.status = 'expired';
      it.finishedAt = now;
      expiredNow = true;
    }
    this.#prune();
    if (expiredNow) this.#save();
    const pendingNow = () => this.items.filter((it) => it.status === 'pending');
    if (pendingNow().filter((it) => it.chatKey === chatKey).length >= MAX_PER_CHAT) {
      throw new Error('本会话待触发提醒已达上限（10 条），先取消一些');
    }
    if (pendingNow().length >= MAX_PENDING) {
      throw new Error('全局提醒位已满（每人上限 10 条，共 50 条），先取消一些');
    }
    const repeatNormalized = normalizeRepeat(repeat);
    if (repeatNormalized) {
      // 周期项：传入的 at 只是"第一次触发点"，之后 markFired 自动续
      if (when - now > MAX_DELAY_MS) throw new Error('首次触发最多只能设到 30 天后');
    }
    const item = {
      id: crypto.randomBytes(4).toString('hex'),
      chatKey,
      at: when,
      text: body,
      // 归属名与其他入口同口径（段头弱化 + 截断）：它们会进派发 note，也在注入面里
      createdBy: sanitizeUserText(String(createdBy || '').trim()).slice(0, 40),
      targetName: sanitizeUserText(String(targetName || '').trim()).slice(0, 40),
      status: 'pending',
      createdAt: now,
      // 用户说“明天/今天”时参照的发言时间（工具执行可能已跨过午夜，不能用 createdAt 代替）。
      refAt: Number(refAt) > 0 ? Number(refAt) : now,
      // originalAt 是承诺时间，deferTo 外因顺延会更新；投递重试不会。
      originalAt: when,
      deliveryAttempts: 0,
      firedAt: null,
      finishedAt: null,
      ...(repeatNormalized ? { repeat: repeatNormalized, fireCount: 0, dueKeys: [] } : {}),
      ...(repeatNormalized && quiet && quiet.start && quiet.end ? { quiet: { start: String(quiet.start).slice(0, 5), end: String(quiet.end).slice(0, 5) } } : {})
    };
    this.items.push(item);
    this.#save();
    return { id: item.id, at: item.at };
  }

  cancel({ id = '', chatKey = '' }) {
    const key = String(id || '').trim();
    // 不传 id 时：取消该会话**最近一条**待触发（"算了别提醒了"这种口语）。
    // 之前的写法 find(… && true) 恒命中数组里最早的一条，reverse 兜底是死代码
    // （2026-09-29 审查 P2：同一会话有两条 pending 时会取消错条）
    const hit = key
      ? this.items.find((it) => it.chatKey === chatKey && it.status === 'pending' && it.id === key)
      : [...this.items].reverse().find((it) => it.chatKey === chatKey && it.status === 'pending');
    if (!hit) return null;
    hit.status = 'canceled';
    hit.finishedAt = Date.now();
    this.#prune();
    this.#save();
    return hit;
  }

  list(chatKey, { includeDone = false } = {}) {
    return this.items
      .filter((it) => it.chatKey === chatKey && (includeDone || it.status === 'pending'))
      .sort((a, b) => a.at - b.at);
  }

  due(now = Date.now()) {
    return this.items.filter((it) => it.status === 'pending' && it.at <= now);
  }

  /** 迟到的提醒：超过 12 小时的直接作废（不补发一串"迟到的提醒"）。
   *  originalAt 是"对外承诺的到点时间"；投递重试只改 at，不能把作废时钟一起推走，
   *  否则一条永远发不出去的提醒会每 5 分钟重试、永远不过期（2026-10-21 复审 P1）。 */
  expired(now = Date.now()) {
    return this.items.filter((it) => {
      if (it.status !== 'pending') return false;
      const at = Number(it.at) || 0;
      const originalAt = Number(it.originalAt) || at;
      // 取更早的那个：投递重试只把 at 推后（仍按原承诺作废）；
      // 手工/迁移把 at 改成更早（或旧数据没有 originalAt）时也按 at 判。
      return Math.min(originalAt, at) <= now - EXPIRE_AFTER_MS;
    });
  }

  /**
   * 预算等外因挡住派发时，把到点时间显式顺延（2026-10-04 复审 P2）。
   * 只改 at、不动 status：12 小时作废时钟随新 at 重新起算 —— 否则持续超预算的当天，
   * "保持到期等明天"的提醒会在迟到满 12 小时时被 expired() 静默作废，与"顺延到明天"相反。
   */
  /**
   * 本次 occurrence 的稳定 id：给副作用账本做幂等键用。
   * 与 at 不同 —— deferTo/retryLater 会改 at，崩溃后顺延再派发时键必须还对得上。
   * 周期项 markFired/reconcileRecurring 进入下一期时清空，下次派发重新生成。
   */
  ensureOccurrenceId(id) {
    const hit = this.items.find((x) => x.id === id);
    if (!hit) return '';
    if (!hit.occurrenceId) {
      hit.occurrenceId = crypto.randomBytes(6).toString('hex');
      this.#save();
    }
    return hit.occurrenceId;
  }

  deferTo(id, at) {
    const hit = this.items.find((x) => x.id === id && x.status === 'pending');
    if (!hit) return null;
    hit.at = Number(at) || hit.at;
    // 预算/静默段属于"外因顺延"：承诺时间确实改到新窗口，作废时钟跟着新 at 起算。
    hit.originalAt = hit.at;
    // 外因顺延之间没有尝试过，不能把"连续未确认播报"的计数接着累计。
    hit.deliveryAttempts = 0;
    this.#save();
    return hit;
  }

  /**
   * 发送闸门挡下后的短暂顺延：只改下一次尝试时间，保留承诺时间 originalAt 和已发生的
   * deliveryAttempts。不能复用 deferTo（那是外因顺延，会重置承诺与重试计数）或
   * retryLater（那会多记一次失败）。
   */
  deferAttempt(id, at) {
    const hit = this.items.find((x) => x.id === id && x.status === 'pending');
    if (!hit) return null;
    hit.at = Number(at) || hit.at;
    this.#save();
    return hit;
  }

  /** 投递失败后的短暂重试：只改 at，不改 originalAt；超过上限就停止自动重试。
   *  返回 { exhausted, attempts }，调用方据此记日志/告警。 */
  retryLater(id, at, { maxAttempts = 3 } = {}) {
    const hit = this.items.find((x) => x.id === id && x.status === 'pending');
    if (!hit) return { exhausted: false, attempts: 0, missing: true };
    hit.deliveryAttempts = (Number(hit.deliveryAttempts) || 0) + 1;
    if (hit.deliveryAttempts > maxAttempts) {
      hit.status = 'failed';
      hit.finishedAt = Date.now();
      hit.error = `连续 ${hit.deliveryAttempts} 次未确认播报，已停止自动重试`;
      this.#prune();
      this.#save();
      return { exhausted: true, attempts: hit.deliveryAttempts };
    }
    hit.at = Number(at) || hit.at;
    this.#save();
    return { exhausted: false, attempts: hit.deliveryAttempts };
  }

  /** 发送结果未知/确认失败时停止自动重试（避免重复发送），保留原因供人工核对。 */
  failDelivery(id, reason = '') {
    const hit = this.items.find((x) => x.id === id && x.status === 'pending');
    if (!hit) return null;
    hit.status = 'failed';
    hit.finishedAt = Date.now();
    hit.error = String(reason || '投递结果未知，已停止自动重试');
    this.#prune();
    this.#save();
    return hit;
  }

  /** 跳过一期（迟到太久/被挡）：按周期 re-arm 到下一次，但不算正常触发。 */
  skipOccurrence(id, now = Date.now()) {
    return this.markFired(id, now);
  }

  markFired(id, now = Date.now()) {
    const it = this.items.find((x) => x.id === id);
    if (!it) return null;
    // 派发是异步的：用户可能在唤醒还在飞时取消/过期。收尾的 markFired 不能把
    // canceled/expired 的周期项改回 pending，否则取消会被静默撤销（2026-11-03 全量审查 P2）。
    if (it.status === 'canceled' || it.status === 'expired') return it;
    // 周期项：记下这次触发的 dueKey，重算下一次（re-arm），状态保持 pending。
    // 错过补最近一次的语义由 reconcileRecurring 在启动时处理；这里只管"触发后继续"。
    if (it.repeat && typeof it.repeat === 'object') {
      // 周期项从 failed 重新 arm 时（连续未确认播报耗尽）必须恢复 pending 并清掉终态，
      // 否则 markFired 只改了 at、状态仍停在 failed，due() 永远不会再收它。
      it.status = 'pending';
      it.finishedAt = 0;
      it.error = '';
      it.dueKeys = [...(Array.isArray(it.dueKeys) ? it.dueKeys : []), { due: Number(it.at) || 0, firedAt: now }].slice(-10);
      it.fireCount = (Number(it.fireCount) || 0) + 1;
      it.lastFiredAt = now;
      let next = nextOccurrenceAt(it, now, { quiet: it.quiet });
      // 护栏：markFired 被提前调用（非到期时刻）时，cron 会算回同一槽位 ——
      // 从原 at 之后重算一次，保证 re-arm 严格指向未来，避免同一期重复触发
      if (next !== null && next <= Number(it.at)) next = nextOccurrenceAt(it, Number(it.at), { quiet: it.quiet });
      if (next === null) {
        it.repeatError = '算不出下一次触发点（repeat 配置可能在时区库更新后失效），已停止';
        it.status = 'failed';
        it.finishedAt = now;
        this.#prune();
        this.#save();
        return it;
      }
      it.at = next;
      it.originalAt = next;
      it.deliveryAttempts = 0;
      // 下一期是新的 occurrence：账本里上一期的 sent/unknown 不能挡住它
      delete it.occurrenceId;
      this.#save();
      return { ...it, rearmed: true, nextAt: next };
    }
    it.status = 'fired';
    it.firedAt = now;
    it.finishedAt = now;
    this.#prune();
    this.#save();
    return it;
  }

  /** 启动/巡检用：错过多次只补最近一次。迟到期在 EXPIRE_AFTER_MS 内 → 留在原 at 正常晚触发
   *  （派发 note 自带"迟到了"说明）；超窗 → 直接跳到下一次未来触发点，不补发。 */
  reconcileRecurring(now = Date.now(), { quiet = null } = {}) {
    const touched = [];
    for (const it of this.items) {
      if (it.status !== 'pending' || !it.repeat || typeof it.repeat !== 'object') continue;
      if (Number(it.at) > now) continue;
      const lateMs = now - Number(it.at);
      if (lateMs <= EXPIRE_AFTER_MS) continue;   // 留着晚触发 = "补最近一次"
      const missed = it.at;
      const next = nextOccurrenceAt(it, now, { quiet: it.quiet || quiet });
      if (next === null) continue;
      it.missedCount = (Number(it.missedCount) || 0) + 1;
      it.lastMissedAt = missed;
      it.at = next;
      it.originalAt = next;
      it.deliveryAttempts = 0;
      delete it.occurrenceId;   // 被跳过的那一期作废，下一期用新 occurrence
      touched.push({ id: it.id, skippedFrom: missed, nextAt: next });
    }
    if (touched.length) this.#save();
    return touched;
  }

  markExpired(id, now = Date.now()) {
    const it = this.items.find((x) => x.id === id);
    if (!it) return null;
    it.status = 'expired';
    it.finishedAt = now;
    this.#prune();
    this.#save();
    return it;
  }
}

export { EXPIRE_AFTER_MS };

// ── 派发话术（唯一真源）────────────────────────────────────────────────────
// 到点唤醒时给模型的那条 note 由这里生成；orchestrator 只管条数预算与派发。
// 归属（谁提的/提醒谁）只作为事实写进来；缺归属时明确要求"别猜"——此前话术是
// "之前有人让你…"且外面套着"你之前给自己留过话"的框架，模型只能自己圆，会把
// 别人托的提醒说成被提醒人自己设的（2026-10-10 用户反馈）。

/** 到点 note 里的日期时间：只写 HH:MM 会让跨午夜的“明天”在模型嘴里变成另一个日期。 */
function reminderClockLabel(ms, tz = 'Asia/Shanghai') {
  const p = zonedParts(Number(ms) || Date.now(), tz);
  return `${p.month}月${p.day}日 ${pad2(p.hour)}:${pad2(p.minute)}`;
}

/** 把提醒正文里的“今天/明天/后天/大后天”换成具体日期（按用户发言日推算，跟多个相对词也各算各的）。 */
function reminderBodyWithDates(text, item, tz = 'Asia/Shanghai') {
  const ref = Number(item?.refAt) || Number(item?.createdAt) || Number(item?.at) || Date.now();
  const base = zonedParts(ref, tz);
  return String(text ?? '').replace(/大后天|明天|后天|今天/g, (word) => {
    const p = addLocalDays(base, RELATIVE_DAY_OFFSET[word] || 0);
    return `${p.month}月${p.day}日`;
  });
}

/** 单条提醒在派发 note 里的预估占用（正文 + 归属名 + 引号/分隔开销）。
 *  派发侧的条数预算（orchestrator 的 REMINDER_NOTE_BODY_MAX）与 note 截断（600 字）
 *  必须同一口径：漏算归属名会让"装得下"的条目在截断后丢内容却照样被标记已触发。 */
export function reminderNoteCost(item) {
  const text = String(item?.text || '');
  // note 会把“明天/今天”改写成更长的绝对日期，预算按改写后的长度留余量，避免截断。
  const datePad = (text.match(/大后天|明天|后天|今天/g) || []).length * 4;
  return text.length + datePad
    + String(item?.createdBy || '').length
    + String(item?.targetName || '').length
    + 8;
}

/** 把到点的一组提醒拼成唤醒 note（纯函数，便于单测）。 */
export function buildReminderNote(items, { now = Date.now(), lateMs = 3 * 60000 } = {}) {
  const list = Array.isArray(items) ? items.filter(Boolean) : [];
  if (!list.length) return '';
  const first = list[0];
  // 重试会把 at 推到 now+5min；note 里的时间要用承诺时刻 originalAt，否则跨午夜会写成第二天。
  const dueAt = (it) => Number(it?.originalAt) || Number(it?.at) || Date.now();
  const tzOf = (it) => {
    const tz = String(it?.repeat?.tz || '').trim();
    return validTimezone(tz) ? tz : 'Asia/Shanghai';
  };
  const at = reminderClockLabel(dueAt(first), tzOf(first));
  const late = now - dueAt(first);
  const whoOf = (it) => {
    const from = String(it.createdBy || '').trim();
    const to = String(it.targetName || '').trim();
    if (from && to) return `${from}请你提醒${to}`;
    if (from) return `${from}请你提醒`;
    if (to) return `有人请你提醒${to}`;
    return '';
  };
  const body = list.length === 1
    ? `之前${String(first.createdBy || '').trim() || '有人'}让你在 ${at} 提醒`
      + `${String(first.targetName || '').trim() ? `${String(first.targetName).trim()}：` : '：'}${reminderBodyWithDates(first.text, first, tzOf(first))}`
    : `到点了，要你提醒的事有 ${list.length} 件：${list.map((x) => `「${reminderBodyWithDates(x.text, x, tzOf(x))}」${whoOf(x) ? `（${whoOf(x)}）` : ''}`).join('、')}`;
  const hasNames = list.some((x) => String(x.createdBy || '').trim() || String(x.targetName || '').trim());
  const howto = hasNames
    ? '现在自然地把这些说出来（一两句，别说"系统提醒"）：是谁请你提醒谁的要说清，别猜也别含糊。'
    : '现在自然地把这些说出来（一两句，别说"系统提醒"）：不确定是谁托你提醒的就别猜（说"有人托我提醒"即可），更不要说是被提醒的人自己设的。';
  return `【定时提醒】${body}${late > lateMs ? '（已经迟到了一点，顺口说明下）' : ''}。${howto}`;
}

function normalizeReminderDelivery(value) {
  const lowered = String(value ?? '').normalize('NFKC').toLowerCase();
  return canonicalizeTimes(lowered)
    // 日期/星期/数量只在关键事实里比较；正文替换成占位符，避免“今天/明天”“周天/周日”
    // 这类同义写法把动作对比卡死，也避免不同日期靠正文混过去。
    .replace(DATE_RE, 'dtk')
    .replace(RELATIVE_DAY_RE, 'dtk')
    .replace(RELATIVE_WEEK_RE, 'wqk')
    .replace(/(?:周|星期|礼拜)[一二三四五六日天]/g, 'wtk')
    .replace(QUANTITY_RE, 'qtk')
    // “两瓶/2瓶”“三点/3点”在口语和数字写法之间等价；关键事实另有一层严格校验。
    .replace(/[零一二三四五六七八九十两]+/g, (run) => {
      const number = parseCnNumber(run);
      return Number.isFinite(number) ? String(number) : run;
    })
    .replace(/[\s\p{P}\p{S}]+/gu, '');
}

function isCharSubsequence(needle, haystack) {
  let index = 0;
  for (const ch of haystack) {
    if (ch === needle[index]) index += 1;
    if (index >= needle.length) return true;
  }
  return false;
}

function reminderTokens(text) {
  const tokens = new Set();
  for (const word of text.match(/[a-z0-9]+/g) || []) {
    if (word.length > 1 && !/\d/.test(word)) tokens.add(word);
  }
  for (const run of text.match(/\p{Script=Han}+/gu) || []) {
    if (run.length === 1) { tokens.add(run); continue; }
    for (let i = 0; i < run.length - 1; i += 1) {
      const token = run.slice(i, i + 2);
      // “提醒701喝水”：数字/框架词不该稀释真正的动作内容，否则模型说“该喝水了”匹配不上。
      if (!/\d/.test(token) && token !== '提醒') tokens.add(token);
    }
  }
  return tokens;
}

const NEGATION_RE = /不用|不必|不要|没有|不|没|未|别|勿|取消/;
const FORGET_RE = /(?:别|不要|勿|不)忘(?:记)?/;

function wantsNegative(text) {
  const raw = String(text ?? '');
  return NEGATION_RE.test(raw) && !FORGET_RE.test(raw);
}

function dateTokenRanges(text) {
  // “周一不用开会”里的“周一”只是日期，不是被否定的动作；判断否定时跳过日期片段，
  // 否则“周一”会被当成一处肯定说法，把整个否定句翻回肯定。
  const ranges = [];
  const patterns = [
    /(?:周|星期|礼拜)[一二三四五六日天]/g,
    /(?:今天|明天|后天|昨天|前天|下周|这周|本周|周末)/g,
    /\d{1,4}年(?:\d{1,2}月)?(?:\d{1,2}日)?/g,
    /\d{1,2}月\d{1,2}[日号]/g,
    /\d{1,2}(?:点|时)(?:半|\d{1,2}分?)?/g
  ];
  for (const re of patterns) {
    for (const match of text.matchAll(re)) {
      if (match.index == null) continue;
      ranges.push([match.index, match.index + String(match[0]).length]);
    }
  }
  return ranges;
}

function negatedBefore(text, at) {
  const before = text.slice(Math.max(0, at - 8), at).replace(FORGET_RE, '');
  return /(?:不用|不必|不要|没有|不|没|未|别|勿|取消)[\s\S]{0,6}$/.test(before);
}

function negatedAfter(text, at, length) {
  return /^(?:取消|取消掉|不开了|不了|没开)/.test(text.slice(at + length, at + length + 6));
}

/** 否定/取消语义：肯定提醒不能被“不开会/不用开会/开会取消”结清；同一段里另有一处肯定说法仍算播报。
 *  返回 null=没提到动作，true=只提到否定说法，false=至少有一处肯定说法。 */
function negationState(text, tokens) {
  const cleaned = text.replace(new RegExp(FORGET_RE.source, 'g'), '');
  const dateRanges = dateTokenRanges(cleaned);
  let seen = false;
  for (const token of tokens) {
    if (token.length < 2 || NEGATION_RE.test(token)) continue;
    // normalizeReminderDelivery 把日期/星期/数量替换成占位符；它们不是动作词，
    // 不能让“周一不用开会”里的 wtk 被当成一处肯定说法。
    if (/^(?:wtk|dtk|wqk|qtk)$/.test(token)) continue;
    let from = 0;
    while (true) {
      const at = cleaned.indexOf(token, from);
      if (at < 0) break;
      from = at + token.length;
      if (dateRanges.some(([start, end]) => at >= start && at < end)) continue;
      seen = true;
      if (!negatedBefore(cleaned, at) && !negatedAfter(cleaned, at, token.length)) return false;
    }
  }
  return seen ? true : null;
}

/** 原文本身出现了，但可能整句都是否定；至少要有一处未被否定的出现。 */
function hasPositiveOccurrence(text, values) {
  for (const value of values) {
    if (!value) continue;
    let from = 0;
    while (true) {
      const at = text.indexOf(value, from);
      if (at < 0) break;
      if (!negatedBefore(text, at) && !negatedAfter(text, at, value.length)) return true;
      from = at + value.length;
    }
  }
  return false;
}

function reminderMatchScore(itemText, sentText) {
  const needle = normalizeReminderDelivery(itemText);
  const text = normalizeReminderDelivery(sentText);
  if (!needle || !text) return 0;
  if (text.includes(needle)) return 1000 + needle.length;
  const core = needle.replace(/^提醒(?:我|你|一下)?\d*/, '') || needle;
  const chars = new Set([...core].filter((ch) => /\p{Script=Han}|\d/u.test(ch)));
  let covered = 0;
  for (const ch of chars) if (text.includes(ch)) covered += 1;
  const have = reminderTokens(text);
  const want = reminderTokens(core);
  let hit = 0;
  for (const token of want) if (have.has(token)) hit += 1;
  return (want.size ? hit / want.size : 0) * 10 + (chars.size ? covered / chars.size : 0);
}

/**
 * 把本轮发出的文本按提醒 occurrence 绑定成回执。
 * 每条提醒都有自己的 occurrence ID 与独立内容校验；同一条文本若真的把多条提醒都说全了，
 * 可以同时带上多个 occurrence ID，但不能用 A 条的时间/动作替 B 条过闸。
 */
export function matchReminderReceipts(items, sentTexts = [], options = {}) {
  const list = (Array.isArray(items) ? items : []).filter(Boolean);
  const messages = (Array.isArray(sentTexts) ? sentTexts : [])
    .map((entry) => (typeof entry === 'string' ? { text: entry } : entry))
    .filter((entry) => entry && typeof entry.text === 'string' && entry.text.trim());
  const receipts = new Map();
  for (const item of list) {
    const key = String(item?.occurrenceId ?? item?.id ?? '');
    if (!key || receipts.has(key)) continue;
    let best = -1;
    let bestScore = -1;
    for (let i = 0; i < messages.length; i += 1) {
      if (!reminderSpoken(item, [messages[i].text], { ...options, sentAtMs: messages[i].atMs })) continue;
      const score = reminderMatchScore(item.text, messages[i].text);
      if (score > bestScore) {
        best = i;
        bestScore = score;
      }
    }
    if (best >= 0) receipts.set(key, messages[best]);
  }
  return receipts;
}

function strongFactKeys(text) {
  const facts = reminderKeyFacts(text);
  return new Set([
    ...facts.times.map((time) => `t:${time.h24}:${time.minute}`),
    ...facts.dates,
    ...facts.weekQualifiers,
    ...facts.weekdays
  ]);
}

function allFactCount(text) {
  const facts = reminderKeyFacts(text);
  return new Set([
    ...facts.times.map((time) => `t:${time.h24}:${time.minute}`),
    ...facts.dates,
    ...facts.weekQualifiers,
    ...facts.weekdays,
    ...facts.quantities
  ]).size;
}

const FACT_HEAD = String.raw`(?:(?:下下|下|本|这|上)\s*(?:个)?\s*(?:周|星期|礼拜)|(?:今天|明天|后天|大后天|昨天|前天)|(?:今天|明天|后天|大后天|昨天|前天)?\s*(?:(?:上午|下午|晚上|中午|凌晨|早上)\s*)?(?:[0-9零一二三四五六七八九十两]{1,3}\s*(?:点|时|月|日|号|瓶|个|次|份|张|本|件|杯|碗|盒|包|支|台|人|位|岁|元|块|公里|米|分钟|小时|天|周|年)|(?:周|星期|礼拜)[一二三四五六日天]|(?:[01]?\d|2[0-3]):[0-5]\d))`;
const CLAUSE_SPLIT_RE = new RegExp(`[。！？；\\n，,、]+|(?:和|跟|与|及|然后|接着|另外|还有|并且|同时)(?=${FACT_HEAD})`);

/** 一条回执里出现多个不同时刻/星期/数量时按小句拆开；同一事项的并列内容仍算同一段。 */
function receiptGroups(text) {
  if (allFactCount(text) <= 1) return [text];
  const segments = String(text).split(CLAUSE_SPLIT_RE).map((part) => part.trim()).filter(Boolean);
  if (segments.length <= 1) return [text];
  const groups = [];
  for (let i = 0; i < segments.length; i += 1) {
    groups.push(segments[i]);
    if (!strongFactKeys(segments[i]).size) continue;
    let merged = segments[i];
    for (let j = i + 1; j < segments.length && !strongFactKeys(segments[j]).size; j += 1) {
      merged += segments[j];
      groups.push(merged);
    }
  }
  return groups;
}

/**
 * 一条提醒是否真的被本轮发出的**文本**播报（纯函数）。
 * 只看文字：表情/图片/语音不算回执；两件提醒只说了其中一件时，另一件不能跟着结清。
 * 关键事实（时间/日期/星期/数量）必须与同一条回执内文相符；否定和对象变化都不能算播报。
 */
export function reminderSpoken(item, sentTexts = [], options = {}) {
  const raw = (Array.isArray(sentTexts) ? sentTexts : []).map((text) => String(text ?? '')).filter(Boolean);
  if (!raw.length) return false;
  const wantText = String(item?.text || '');
  const needle = normalizeReminderDelivery(wantText);
  if (!needle) return false;
  // 同一句“喝水”可能同时提醒张三和李四。回执里必须出现对应目标人，
  // 否则只播报张三的文本会把李四的提醒一起结清。
  const targetName = String(item?.targetName || '').trim().replace(/[（(].*?[）)]/g, '').trim();
  const target = normalizeReminderDelivery(targetName);
  const targetHit = (rawText) => {
    // 目标必须和某一次“提醒”绑定；不能只看最后一次（多提醒合并成一条 note 时目标可能在前面）。
    // 允许“李四，提醒你”这种目标在动词前的自然语序，但排除“张三让你提醒李四”里的 creator。
    if (!target || /^\d+$/.test(target)) return true;
    const plain = normalizeReminderDelivery(rawText);
    let from = 0;
    while (true) {
      const verb = plain.indexOf('提醒', from);
      if (verb < 0) break;
      if (plain.indexOf(target, verb + 2) >= 0) return true;
      const before = plain.slice(0, verb);
      const at = before.lastIndexOf(target);
      if (at >= 0 && !/(?:让|请|叫|托)/.test(before.slice(at + target.length))) return true;
      from = verb + 2;
    }
    return false;
  };
  const tzRaw = options.tz || item?.repeat?.tz || 'Asia/Shanghai';
  const tz = validTimezone(tzRaw) ? tzRaw : 'Asia/Shanghai';
  const now = Number(options.now) || Date.now();
  // 相对日期以用户发言时间为锚；回执以真实发送时间为锚（跨午夜时结算时刻可能已过一天）。
  const itemRelativeRef = Number(item?.refAt) || Number(item?.createdAt) || now;
  const itemDateRef = Number(item?.at) || itemRelativeRef;
  const sentRef = Number(options.sentAtMs) || now;
  const factOptions = {
    itemDateRef, itemRelativeRef, sentDateRef: sentRef, sentRelativeRef: sentRef, tz
  };
  const itemRescheduled = RESCHEDULE_RE.test(wantText);
  // 去掉“提醒/提醒我/提醒701”这类框架前缀后，名字、动作、数字都参与比较。
  const core = needle.replace(/^提醒(?:我|你|一下)?\d*/, '') || needle;
  const want = reminderTokens(core);
  const chars = new Set([...core].filter((ch) => /\p{Script=Han}|\d/u.test(ch)));
  if (!want.size && !chars.size) return false;
  const wantNeg = wantsNegative(wantText);
  const wantClauses = String(wantText).split(/[。！？；\n，,、]+/)
    .map((part) => normalizeReminderDelivery(part))
    .filter(Boolean);
  const wantStates = wantClauses.map((clause) => negationState(clause, want)).filter((state) => state !== null);
  const wantMixed = wantStates.includes(true) && wantStates.includes(false);
  const matches = (rawText) => {
    // 关键事实必须在这一条回执里全部对上；不能拿另一条消息的时间来救这一条的动作。
    if (keyFactsMismatch(wantText, rawText, factOptions)) return false;
    // 星期、数量、时间、日期也不能从别的事项借过来；多出来的事实直接判无法确定。
    if (extraFactMismatch(wantText, rawText, factOptions)) return false;
    if (!itemRescheduled && RESCHEDULE_RE.test(rawText)) return false;
    const text = normalizeReminderDelivery(rawText);
    if (!text) return false;
    if (!targetHit(rawText)) return false;
    // 混合肯定/否定提醒（“早点睡，别熬夜”）原样复述时，不能因为句子里有“别”就判成取消。
    if (wantNeg) {
      const fullWant = normalizeReminderDelivery(wantText);
      if (fullWant && text.includes(fullWant)) return true;
    }
    const clauses = String(rawText).split(/[。！？；\n，,、]+/)
      .map((part) => normalizeReminderDelivery(part))
      .filter(Boolean);
    // 否定词可能出现在上一条小句里；按小句判断，避免“不开会，开会”被前一处的“不”误伤。
    const states = clauses.map((clause) => negationState(clause, want)).filter((state) => state !== null);
    if (states.length && (wantMixed
      ? !(states.includes(true) && states.includes(false))
      : (wantNeg ? !states.includes(true) : !states.includes(false)))) return false;
    if (wantMixed) {
      const positiveWant = wantClauses.filter((clause) => negationState(clause, want) === false).join('');
      const positiveSent = clauses.filter((clause) => negationState(clause, want) === false).join('');
      if (positiveWant && positiveSent && reminderMatchScore(positiveWant, positiveSent) >= 5) return true;
    }
    const contained = clauses.some((clause) => clause.includes(needle) || clause.includes(core));
    if (contained) {
      if (wantNeg) return true;
      return clauses.some((clause) => (clause.includes(needle) || clause.includes(core))
        && hasPositiveOccurrence(clause, [needle, core]));
    }
    const have = reminderTokens(text);
    let hit = 0;
    for (const token of want) if (have.has(token)) hit += 1;
    const tokenScore = want.size ? hit / want.size : 0;
    let covered = 0;
    for (const ch of chars) if (text.includes(ch)) covered += 1;
    const charScore = chars.size ? covered / chars.size : 0;
    // 允许少说/多说少量虚词，但不允许把名字或对象换成同长度的另一个词：
    // 只要有一边的字序能完整包住另一边，并且覆盖达到 70%，才按省略/补充处理。
    const coreLen = [...core].length;
    const textLen = [...text].length;
    if (Math.min(coreLen, textLen) >= Math.max(2, Math.ceil(coreLen * 0.7))
      && (isCharSubsequence(core, text) || isCharSubsequence(text, core))) return true;
    // 换语序但内容齐全（例如“开会改到下午三点”）：token 和字符都要几乎全中。
    if (tokenScore >= 0.9 && charScore >= 0.95) return true;
    return false;
  };
  for (const rawText of raw) {
    for (const group of receiptGroups(rawText)) if (matches(group)) return true;
  }
  return false;
}

const CN_NUM = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
function parseCnNumber(raw) {
  const text = String(raw ?? '');
  if (/^\d+$/.test(text)) return Number(text);
  if (text === '半') return 30;
  if (text.includes('十')) {
    const [tensRaw, onesRaw] = text.split('十');
    const tens = tensRaw ? (CN_NUM[tensRaw] ?? NaN) : 1;
    const ones = onesRaw ? (CN_NUM[onesRaw] ?? NaN) : 0;
    return Number.isFinite(tens) && Number.isFinite(ones) ? tens * 10 + ones : NaN;
  }
  let value = 0;
  for (const ch of text) {
    if (!(ch in CN_NUM)) return NaN;
    value = value * 10 + CN_NUM[ch];
  }
  return text ? value : NaN;
}

const TIME_WORD_RE = /(上午|下午|晚上|中午|凌晨|早上)?\s*([0-9]{1,2}|[零一二三四五六七八九十两]{1,3})\s*(?:点|时)(?:\s*(半|[0-9]{1,2}|[零一二三四五六七八九十]{1,3})\s*分?)?/g;
const CLOCK_RE = /(?<!\d)([01]?\d|2[0-3]):([0-5]\d)(?!\d)/g;

function timeParts(hourRaw, minuteRaw, periodRaw, explicit24 = false) {
  const hourText = String(hourRaw ?? '');
  const hour = parseCnNumber(hourRaw);
  const minute = minuteRaw == null || minuteRaw === '' ? 0 : parseCnNumber(minuteRaw);
  if (!Number.isFinite(hour) || !Number.isFinite(minute) || hour > 24 || minute > 59) return null;
  const hasPeriod = /上午|下午|晚上|中午|凌晨|早上/.test(periodRaw);
  const rawPeriod = /上午|早上|凌晨/.test(periodRaw) ? 'am'
    : /下午|晚上|中午/.test(periodRaw) ? 'pm' : 'none';
  // 24 小时制本身就带时段信息：15:00 不能和“凌晨三点”算同一件事。
  const period = rawPeriod === 'none' && hour >= 13 && hour < 24 ? 'pm' : rawPeriod;
  const h24 = period === 'pm' && hour < 12 ? hour + 12 : hour;
  // 只有裸写“三点”保留歧义；带时段、带前导零或大于 12 点都属于明确时刻。
  const explicit = explicit24 || hasPeriod || hour === 0 || hour > 12 || /^0\d/.test(hourText);
  return { h12: h24 % 12 === 0 ? 12 : h24 % 12, minute, period, h24, explicit };
}

/** 把“下午三点”“15:00”写成同一种可比文本；时段差异由 keyFactsMismatch 单独把关。 */
function canonicalizeTimes(text) {
  return String(text)
    .replace(TIME_WORD_RE, (match, periodRaw, hourRaw, minuteRaw) => {
      const parts = timeParts(hourRaw, minuteRaw, periodRaw);
      return parts ? `t${parts.h12}m${parts.minute}` : match;
    })
    .replace(CLOCK_RE, (match, hourRaw, minuteRaw) => {
      const parts = timeParts(hourRaw, minuteRaw, '', true);
      return parts ? `t${parts.h12}m${parts.minute}` : match;
    });
}

function timeFacts(text) {
  const facts = [];
  const push = (hour, minute, periodRaw, explicit24 = false) => {
    const parts = timeParts(hour, minute, periodRaw, explicit24);
    if (parts) facts.push(parts);
  };
  for (const match of String(text).matchAll(TIME_WORD_RE)) {
    push(match[2], match[3] ? parseCnNumber(match[3]) : 0, match[1]);
  }
  for (const match of String(text).matchAll(CLOCK_RE)) push(Number(match[1]), Number(match[2]), '', true);
  return facts;
}

function simpleFacts(text, regex, formatter) {
  const facts = new Set();
  for (const match of String(text).matchAll(regex)) {
    const value = formatter.call(null, match);
    if (value) facts.add(value);
  }
  return facts;
}

const DATE_RE = /(?:(\d{4})\s*年\s*)?([0-9]{1,2}|[一二三四五六七八九十]{1,3})\s*月\s*([0-9]{1,2}|[一二三四五六七八九十]{1,3})\s*[日号]?/g;
const RELATIVE_DAY_RE = /大后天|明天|后天|今天|昨天|前天/g;
const RELATIVE_DAY_OFFSET = { 大后天: 3, 后天: 2, 明天: 1, 今天: 0, 昨天: -1, 前天: -2 };
const RELATIVE_WEEK_RE = /(下下|下|本|这|上)\s*(?:个)?\s*(?:周|星期|礼拜)/g;
const WEEK_QUALIFIER = { 下下: 'after-next', 下: 'next', 本: 'this', 这: 'this', 上: 'last' };
const QUANTITY_RE = /([0-9]+|[零一二三四五六七八九十两]+)\s*(瓶|个|次|份|张|本|件|杯|碗|盒|包|支|台|人|位|岁|元|块|公里|米|分钟|小时|天|周|月|年)/g;
const RESCHEDULE_RE = /取消|改期|改时间|延期|推迟|另约|改日|不开了|不举行|停止|终止|叫停/;

function pad2(value) {
  return String(Number(value)).padStart(2, '0');
}

function dateFact(year, month, day) {
  return `date:${year}-${pad2(month)}-${pad2(day)}`;
}

function relativeDateFact(word, refMs, tz) {
  const shifted = addLocalDays(zonedParts(refMs, tz), RELATIVE_DAY_OFFSET[word] || 0);
  return dateFact(shifted.year, shifted.month, shifted.day);
}

/** 只写月日时，取离基准日最近的那一年；同距离优先未来。 */
function nearestYear(month, day, refMs, tz) {
  const ref = zonedParts(refMs, tz);
  const refDay = Date.UTC(ref.year, ref.month - 1, ref.day);
  let best = null;
  for (let year = ref.year - 1; year <= ref.year + 1; year += 1) {
    const diff = Date.UTC(year, month - 1, day) - refDay;
    if (!best || Math.abs(diff) < Math.abs(best.diff)
      || (Math.abs(diff) === Math.abs(best.diff) && diff >= 0)) best = { year, diff };
  }
  return best.year;
}

/** 提醒里“说错就完全不同”的关键内容：时间、日期、星期与数量。 */
function reminderKeyFacts(text, { dateRefMs, relativeRefMs, tz } = {}) {
  const source = String(text ?? '');
  const zone = tz || 'Asia/Shanghai';
  const dates = new Set();
  for (const match of source.matchAll(DATE_RE)) {
    const month = parseCnNumber(match[2]);
    const day = parseCnNumber(match[3]);
    if (!Number.isFinite(month) || !Number.isFinite(day)) continue;
    const year = match[1] ? Number(match[1]) : (dateRefMs ? nearestYear(month, day, dateRefMs, zone) : 0);
    dates.add(dateFact(year, month, day));
  }
  for (const match of source.matchAll(RELATIVE_DAY_RE)) {
    const word = match[0];
    dates.add(relativeRefMs ? relativeDateFact(word, relativeRefMs, zone) : `rel:${word}`);
  }
  const weekQualifiers = new Set();
  for (const match of source.matchAll(RELATIVE_WEEK_RE)) {
    weekQualifiers.add(`week:${WEEK_QUALIFIER[match[1]] || match[1]}`);
  }
  // 日期里的年月日不是“数量”，先剔掉再抽数量，避免 2027 年被当成 2027 个东西。
  const withoutDates = source.replace(DATE_RE, ' ');
  return {
    times: timeFacts(source),
    dates,
    weekQualifiers,
    weekdays: simpleFacts(source, /(?:周|星期|礼拜)([一二三四五六日天])/g, (m) => `weekday:${m[1] === '日' || m[1] === '天' ? 'sun' : m[1]}`),
    quantities: simpleFacts(withoutDates, QUANTITY_RE, (m) => {
      const n = parseCnNumber(m[1]);
      return Number.isFinite(n) ? `qty:${n}:${m[2]}` : '';
    })
  };
}

function sameTime(want, have) {
  if (want.h12 !== have.h12 || want.minute !== have.minute) return false;
  if (want.explicit && have.explicit) {
    if (want.h24 !== have.h24) return false;
    return want.period === 'none' || have.period === 'none' || want.period === have.period;
  }
  // 提醒写明了上午/下午或 24 小时制，回执不能把时段省掉；裸写“三点”仍允许回执补时段。
  if (want.explicit && !have.explicit) return false;
  if (!want.explicit && have.explicit) return true;
  return true;
}

function keyFactsMismatch(reminderText, sentText, options = {}) {
  const want = reminderKeyFacts(reminderText, {
    dateRefMs: options.itemDateRef, relativeRefMs: options.itemRelativeRef, tz: options.tz
  });
  const have = reminderKeyFacts(sentText, {
    dateRefMs: options.sentDateRef, relativeRefMs: options.sentRelativeRef, tz: options.tz
  });
  for (const time of want.times) {
    if (!have.times.some((other) => sameTime(time, other))) return true;
  }
  for (const fact of want.dates) if (!have.dates.has(fact)) return true;
  for (const fact of want.weekQualifiers) if (!have.weekQualifiers.has(fact)) return true;
  for (const fact of want.weekdays) if (!have.weekdays.has(fact)) return true;
  for (const fact of want.quantities) if (!have.quantities.has(fact)) return true;
  return false;
}

/** 同一条回执里多出来的星期/数量/时间/日期不能来自别的事项。 */
function extraFactMismatch(reminderText, sentText, options = {}) {
  const want = reminderKeyFacts(reminderText, {
    dateRefMs: options.itemDateRef, relativeRefMs: options.itemRelativeRef, tz: options.tz
  });
  const have = reminderKeyFacts(sentText, {
    dateRefMs: options.sentDateRef, relativeRefMs: options.sentRelativeRef, tz: options.tz
  });
  if (want.times.length && have.times.some((time) => !want.times.some((own) => sameTime(own, time)))) return true;
  const wantWeeks = [...want.weekQualifiers].sort().join('|');
  const haveWeeks = [...have.weekQualifiers].sort().join('|');
  if (wantWeeks !== haveWeeks) return true;
  for (const key of ['dates', 'weekdays', 'quantities']) {
    if (want[key].size && [...have[key]].some((fact) => !want[key].has(fact))) return true;
  }
  return false;
}
