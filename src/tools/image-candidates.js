// 看图工具的候选地址收集：从消息段/存档里取同一张图的多个可尝试地址。
// 放在 tools-core 外面，避免主工具文件继续膨胀。
import { getConfig } from '../core/config.js';
import { matchesBlacklistKeyword } from '../core/keyword-rules.js';
import { refreshMessageMedia } from '../onebot/forward-reader.js';

/**
 * 这条消息里"能看的画面"：图片（含 GIF 帧条）与视频（抽帧条）。
 * 返回 { kind, urls }，urls 按“新地址 → 缓存地址 → file 换址”排序，最多 4 个。
 */
export async function currentMessageImageUrls(ctx, entry) {
  const blacklist = getConfig().store?.blacklistKeywords;
  const media = await refreshMessageMedia({
    onebot: ctx.onebot, store: ctx.store, chatKey: ctx.chatKey, entry,
    isBlocked: (text) => matchesBlacklistKeyword(text, blacklist),
    strictUnverified: Array.isArray(blacklist) && blacklist.length > 0   // 黑名单下截断存档不能当完整依据
  });
  const viewable = [];
  for (const item of media) {
    if (item?.kind !== 'image' && item?.kind !== 'video') continue;
    const urls = [];
    const add = (value) => {
      const url = String(value || '').trim();
      if (url && !urls.includes(url)) urls.push(url);
    };
    add(item.url);
    for (const url of (Array.isArray(item.fallbackUrls) ? item.fallbackUrls : [])) add(url);
    // 最后才尝试按 file 向协议端换地址：新地址和缓存地址都失效时，它仍可能救回来。
    add(item.file);
    if (!urls.length && item.stickerId && typeof ctx.stickers?.findForSend === 'function') {
      try { add((await ctx.stickers.findForSend(item.stickerId))?.url); } catch { /* 无图 */ }
    }
    if (urls.length) viewable.push({ kind: item.kind, urls });
    if (viewable.length >= 4) break;
  }
  return viewable;
}
