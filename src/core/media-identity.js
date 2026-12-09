// 消息媒体去重键：同一张图/同一段音视频可能带 url 也可能只有 file；
// 音频与视频有时共用同一个源 url，不能按 url 合并成一条。
export function mediaIdentity(item) {
  const sticker = String(item?.stickerId || '').trim();
  if (sticker) return `sticker:${sticker}`;
  const ref = String(item?.url || item?.file || '').trim();
  if (!ref) return '';
  return `${String(item?.kind || '')}|${ref}`;
}
