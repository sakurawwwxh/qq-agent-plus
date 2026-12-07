// 合并转发的读取：先拿"转发资源 id"，再向 OneBot 要节点列表。
//
// 为什么要走资源 id（2026-09-21，SnowLuma v1.14.15 实测）：新收到的转发卡片用
// get_forward_msg({ message_id }) 查会返回 `retcode=100 download forward message
// payload is empty`，用卡片里的资源 id 查才能拿到内容。资源 id 从当前事件或 get_msg
// 现取，所以是新鲜的；存档里存的是消息 id（资源 id 会过期，不能存）。
//
// 但老适配器/老版本只认 message_id，所以资源 id 这条路失败（报错或空结果）时一律
// 回落 message_id —— 回落也失败才把错误抛出去，不至于把能读的场景读坏。
import { expandForwardNodes, extractMediaFromSegments, forwardIdFromData, normalizeMessageSegments } from './onebot.js';

function nodes(result) {
  return Array.isArray(result?.messages) ? result.messages
    : Array.isArray(result?.data?.messages) ? result.data.messages : [];
}

/**
 * @param onebot  OneBot 客户端（只用它的 call）
 * @param messageId  转发卡片自己的 QQ 消息 id（存档里那个 #数字）
 * @param segments  可选：收消息时的原始段数组，有就直接从里面取资源 id
 */
export async function readForwardMessages(onebot, messageId, segments) {
  let message = segments;
  if (!Array.isArray(message)) {
    // 工具路径（读存档）只给了消息 id：get_msg 取回卡片拿到资源 id。
    // 取不到不算错误 —— 老适配器可能不支持 get_msg，直接走下面的兼容路径。
    try {
      const result = await onebot.call('get_msg', { message_id: Number(messageId) });
      // message_format=string 时 get_msg 返回 CQ 字符串：不解析就取不到卡片资源 id，
      // 只能走会 payload is empty 的旧路径。
      message = normalizeMessageSegments(result?.message ?? result?.data?.message);
    } catch { /* 兼容路径见文件头 */ }
  }
  const id = Array.isArray(message)
    ? message.map(forwardResIdFromSegment).find(Boolean)
    : null;
  if (id) {
    try {
      const messages = nodes(await onebot.call('get_forward_msg', { id: String(id) }));
      if (messages.length) return messages;
    } catch { /* 回落 message_id */ }
  }
  return nodes(await onebot.call('get_forward_msg', { message_id: Number(messageId) }));
}

/**
 * 从消息段里取「合并转发 / 聊天记录卡片」的资源 id。
 * - forward 段：data.id / res_id / forward_id / data_id（见 onebot.forwardIdFromData）
 * - json / xml 卡片：聊天记录卡片（app=com.tencent.multimsg）把资源 id 放在 meta.detail_1.resid，
 *   有的适配器塞在 data.data 的字符串 JSON/XML 里 —— 取到就能用 get_forward_msg({ id }) 读出来。
 *   取不到返回 null（卡片只留摘要，这是协议端给不给的问题，不是深度问题）。
 */
export function forwardResIdFromSegment(seg) {
  if (!seg) return null;
  if (seg.type === 'forward') return forwardIdFromData(seg.data);
  if (seg.type !== 'json' && seg.type !== 'xml') return null;
  const d = seg.data ?? {};
  const raw = typeof d.data === 'string' ? d.data
    : (d.data && typeof d.data === 'object' ? JSON.stringify(d.data) : '');
  const source = String(raw || '').trim();
  if (!source) return null;
  const match = /["']?resid["']?\s*[:=]\s*["']?([A-Za-z0-9_-]{8,})/i.exec(source);
  return match ? match[1] : null;
}

/** 按资源 id（不是消息 id）直接取节点：嵌套转发的内层与卡片记录都走它。 */
export async function readForwardNodesById(onebot, resId) {
  const id = String(resId ?? '').trim();
  if (!id) return [];
  try {
    const messages = nodes(await onebot.call('get_forward_msg', { id }));
    if (messages.length) return messages;
  } catch { /* 老适配器只认 message_id */ }
  // 这个入参是**资源 id，不是消息 id**：resid 常是非数字串，Number() 会得到 NaN 并以 null
  // 上 wire（等于白发一次请求，还把"取到但为空"误当失败）。只有纯数字时才值得当 message_id 再试
  //（2026-10-14 复审 P3）。
  if (!/^\d+$/.test(id)) return [];
  return nodes(await onebot.call('get_forward_msg', { message_id: Number(id) }));
}

/** 同一媒体的去重键：优先用作稳定标识 file，其次 url。 */
function mediaKey(item) {
  return `${item.kind}|${item.file || item.url || item.stickerId || ''}`;
}

/** 看图工具只关心图片/视频；按 kind + file/url 去重，同图的新鲜地址优先。 */
export function mergeViewableMedia(...lists) {
  const out = [];
  const index = new Map();
  const urlsOf = (item) => [item?.url, ...(Array.isArray(item?.fallbackUrls) ? item.fallbackUrls : [])]
    .map((url) => String(url || '').trim()).filter(Boolean);
  const mergeOne = (prev, next) => {
    const urls = [];
    for (const url of [...urlsOf(prev), ...urlsOf(next)]) if (!urls.includes(url)) urls.push(url);
    const base = String(prev.url || '').trim() ? prev : (String(next.url || '').trim() ? next : prev);
    const fallbackUrls = urls.filter((url) => url !== String(base.url || '').trim());
    return fallbackUrls.length ? { ...base, fallbackUrls } : base;
  };
  for (const list of lists) {
    for (const item of (Array.isArray(list) ? list : [])) {
      if (!item || (item.kind !== 'image' && item.kind !== 'video')) continue;
      const key = mediaKey(item);
      if (!index.has(key)) {
        index.set(key, out.length);
        out.push(item);
        continue;
      }
      // 同一张图可能同时有新地址和缓存地址：保留候选列表，下载失败时再换下一个。
      const at = index.get(key);
      out[at] = mergeOne(out[at], item);
    }
  }
  return out;
}

/** 旧存档可能只剩展开后的文字（media 里没有转发内图）：按消息 id/资源 id 重新展开补图。
 *  isBlocked(text) 用于复用消息关键词黑名单：命中的转发正文不能把图交给模型或写回存档。 */
export async function expandForwardMedia(onebot, messageId, segments, media = [], text = '', { isBlocked = null } = {}) {
  const looksForward = /\[(?:合并转发|转发消息|卡片聊天记录)/.test(String(text || ''))
    || (Array.isArray(segments) && segments.some((seg) => seg?.type === 'forward'));
  if (!looksForward) return { media, added: [], blocked: false, complete: true };
  const nodesList = await readForwardMessages(onebot, messageId, segments);
  const ex = await expandForwardNodes(nodesList, {
    fetchNested: (rid) => readForwardNodesById(onebot, rid)
  });
  if (ex.text && typeof isBlocked === 'function' && isBlocked.call(null, ex.fullText || ex.text)) {
    return { media: [], added: [], blocked: true, text: ex.text, complete: ex.complete !== false };
  }
  const added = mergeViewableMedia(ex.media);
  return {
    media: mergeViewableMedia(added, media),
    added,
    blocked: false,
    text: ex.text || '',
    complete: ex.complete !== false
  };
}

/**
 * 看图/听音前刷新一条消息的媒体：
 * - 当前消息段里的直发图优先，但不能覆盖存档（转发卡片内的图不在段里）；
 * - 旧存档只剩展开文字时，重新展开转发把内图补回来。
 * 返回合并后的媒体数组，并把新拿到的地址写回存档。
 */
export async function refreshMessageMedia({ onebot, store, chatKey, entry, isBlocked = null, strictUnverified = false } = {}) {
  let media = Array.isArray(entry?.media) ? entry.media.slice() : [];
  let direct = [];
  // 存档已是展开正文且命中关键词：旧媒体不能再被返回（管理员可能是在入库后才加的规则）。
  if (entry?.text && typeof isBlocked === 'function' && isBlocked.call(null, entry.text)) return [];
  let segments = [];
  if (entry?.mid != null && typeof onebot?.getMsg === 'function') {
    try {
      const data = await onebot.getMsg(entry.mid);
      segments = normalizeMessageSegments(data?.message) || [];
      // 只有 file 的图也是可取的（后面 resolveOneBotImageUrl 会用 get_image 换地址），
      // 不能因为暂时没有 http/base64 地址就从"本轮已核实"里漏掉。
      const fresh = extractMediaFromSegments(segments)
        .filter((item) => ['image', 'video'].includes(item.kind)
          && (/^(https?:\/\/|base64:\/\/)/i.test(String(item.url || '')) || String(item.file || '').trim()));
      if (fresh.length) {
        // 本轮段里确认的媒体才算 direct；同一张图若存档里已有可用 url，
        // 先从缓存补全地址，避免后面命中黑名单/部分展开时把能看的地址丢掉。
        const freshKeys = new Set(fresh.map(mediaKey));
        direct = mergeViewableMedia(fresh, media).filter((item) => freshKeys.has(mediaKey(item)));
        media = mergeViewableMedia(direct, media);
        store?.updateByMid?.(chatKey, entry.mid, { appendMedia: fresh });
      }
    } catch { /* 源消息过期时用存档媒体兜底 */ }
  }
  try {
    // getMsg 失败时 segments 是空数组；不能把空数组当成"已提供段"传下去，
    // 否则 readForwardMessages 会跳过 get_msg 直接拿 message_id 去请求转发资源。
    const expanded = await expandForwardMedia(onebot, entry?.mid, segments.length ? segments : null, media, entry?.text, { isBlocked });
    // 命中黑名单只丢转发内图；本次从当前消息段确认的直发图仍属于这条消息，可以保留。
    // 部分展开（内层取不到/被截断）时旧缓存无法核实，只能返回本轮确认的直发图 + 新读到的媒体。
    if (expanded.blocked) media = direct;
    else if (expanded.complete === false) media = mergeViewableMedia(direct, expanded.added);
    else media = expanded.media;
    if (expanded.added.length) store?.updateByMid?.(chatKey, entry.mid, { appendMedia: expanded.added });
  } catch {
    // 展开失败：正文已展开过的缓存有过滤依据，可以保留；占位符缓存来源无法核实，
    // 只保留本次从当前消息段确认的直发图。
    // strictUnverified：配置了黑名单时，"已展开"的缓存也只扫过截断文本，
    // 无法重新展开就不能再当成已核实媒体交给模型。
    if (!String(entry?.text || '').startsWith('[合并转发 共') || strictUnverified) media = direct;
  }
  return media;
}
