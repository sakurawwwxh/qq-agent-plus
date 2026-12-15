// read_forward 的展开/存档逻辑：旧版存档、部分展开和刷新失败都要有明确出口。
// 放在 tools-core 外面，避免主工具文件继续膨胀。
import { getConfig } from '../core/config.js';
import { matchesBlacklistKeyword } from '../core/keyword-rules.js';
import {
  FORWARD_CACHE_VERSION, expandForwardNodes, parseForwardCache
} from '../onebot/onebot.js';
import { readForwardMessages, readForwardNodesById } from '../onebot/forward-reader.js';

function mediaCounts(entry) {
  const media = Array.isArray(entry?.media) ? entry.media : [];
  return {
    images: media.filter((item) => item?.kind === 'image').length,
    videos: media.filter((item) => item?.kind === 'video').length
  };
}

function blocked(text) {
  return matchesBlacklistKeyword(text, getConfig().store?.blacklistKeywords);
}

function archivePayload(entry, note = '') {
  const text = String(entry?.text || '');
  const { images, videos } = mediaCounts(entry);
  const cache = parseForwardCache(text);
  const mediaHint = images || videos
    ? `该转发已展开（读的是存档），里有 ${images} 张图${videos ? `、${videos} 条视频` : ''}；`
      + `只读文字只会看到占位符，要真正看图必须调用 get_message_images 并传 #${entry?.mid}`
    : '该转发已展开（读的是存档）';
  return {
    messageId: entry?.mid,
    text,
    images,
    videos,
    partial: cache.version < FORWARD_CACHE_VERSION || !cache.complete,
    note: note ? `${mediaHint}；${note}` : mediaHint
  };
}

/**
 * @param ctx 工具上下文（store/onebot/chatKey）
 * @param entry 已确认可见的消息存档
 * @returns {{payload?: object, error?: string, options?: object}}
 */
export async function readForwardEntry(ctx, entry) {
  // 撤回同步已把正文改成占位并清空媒体；再按 mid 展开会把已撤回内容重新写回存档。
  if (entry?.eventKind === 'recalled' || String(entry?.text || '').trim() === '[消息已撤回]') {
    return { error: '消息已撤回，不能展开转发内容。', options: { reportIncident: false } };
  }
  const archived = String(entry?.text || '');
  const isArchive = archived.startsWith('[合并转发 共');
  const cache = parseForwardCache(archived);
  // 新版且完整的存档直接读；旧版/部分展开继续尝试刷新，修好展开器后旧消息也能恢复。
  if (isArchive && cache.version >= FORWARD_CACHE_VERSION && cache.complete) {
    if (blocked(archived)) {
      return { error: '转发内容命中消息关键词黑名单，已拦截。', options: { reportIncident: false } };
    }
    return { payload: archivePayload(entry) };
  }

  let ex = null;
  let failure = '';
  try {
    const nodes = await readForwardMessages(ctx.onebot, entry.mid);
    ex = await expandForwardNodes(nodes, { fetchNested: (rid) => readForwardNodesById(ctx.onebot, rid) });
  } catch (error) {
    failure = String(error?.message ?? error).slice(0, 160);
  }

  if (ex?.text) {
    if (blocked(ex.fullText || ex.text)) {
      return { error: '转发内容命中消息关键词黑名单，已拦截，不写入存档。', options: { reportIncident: false } };
    }
    const storedText = ex.cacheText || ex.text;
    const partial = ex.complete === false;
    const updated = ctx.store.updateByMid(ctx.chatKey, entry.mid, { text: storedText, appendMedia: ex.media || [] });
    if (updated === false) {
      return { error: '消息已撤回，不能展开或写回转发内容。', options: { reportIncident: false } };
    }
    const images = (ex.media || []).filter((item) => item?.kind === 'image').length;
    const videos = (ex.media || []).filter((item) => item?.kind === 'video').length;
    return {
      payload: {
        messageId: entry.mid,
        text: storedText,
        images,
        videos,
        partial,
        note: partial
          ? '部分展开：正文里标注为未展开/取回失败的内层内容没有拿到，可用同一 messageId 稍后重试'
          : '转发里的图片（如有）可用 get_message_images + 这条消息的 #id 查看'
      }
    };
  }

  // 旧存档已经是唯一可用的内容：刷新失败不能把它丢掉，但必须告诉模型可能缺内层。
  if (isArchive) {
    if (blocked(archived)) {
      return { error: '转发内容命中消息关键词黑名单，已拦截。', options: { reportIncident: false } };
    }
    const note = failure
      ? `重新展开失败（${failure}），以上为旧存档，可能缺少内层内容`
      : '重新展开没有得到内容，以上为旧存档，可能缺少内层内容';
    return { payload: archivePayload(entry, note) };
  }
  return { error: '转发内容为空或已被 QQ 服务端丢弃（发送时间太久）' };
}
