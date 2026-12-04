// 插件待批的全局入口：侧栏徽标 + 插件页顶部汇总条。
// 从 plugins.js 拆出来，避免那个文件突破 1800 行；只依赖 api/dom，不反向 import 插件页。
import { api } from '../core/api.js';
import { $, esc } from '../core/dom.js';
import { askForConfirmation } from '../core/dom-util.js';

const JUMP_KEY = 'qa-plugin-pending-jump';
let bannerStatus = '';

/** 全局待批红点：侧栏「插件」按钮上的未批请求计数（跨插件汇总，审批是全局状态）。 */
async function refreshPendingBadge() {
  try {
    const data = await api('/api/plugins/pending-count');
    const n = Number(data?.count) || 0;
    document.querySelectorAll('[data-pending-badge]').forEach((node) => {
      node.textContent = n > 99 ? '99+' : String(n);
      node.style.display = n > 0 ? '' : 'none';
      node.setAttribute('aria-label', n > 0 ? `有 ${n} 条插件待处理（待批或待核对）` : '没有插件待处理');
      node.setAttribute('title', n > 0 ? `${n} 条插件待处理，点击查看` : '');
    });
  } catch { /* 计数失败不影响页面 */ }
}

/** B 站写操作的目标（BV/av 号）变成可点击链接；其它目标原样显示。 */
function pendingTargetHref(target) {
  const t = String(target || '').trim();
  if (/^BV[0-9A-Za-z]{5,}$/.test(t)) return `https://www.bilibili.com/video/${t}`;
  if (/^av\d+$/i.test(t)) return `https://www.bilibili.com/video/${t.toLowerCase()}`;
  return '';
}

async function decidePending(pluginId, pendingId, decision) {
  try {
    const result = await api('/api/plugins/approval', {
      method: 'POST',
      body: JSON.stringify({ id: pluginId, pendingId, decision })
    });
    if (decision === 'reject') {
      bannerStatus = '已拒绝';
    } else if (result?.retry) {
      bannerStatus = result.retry.ok
        ? `已批准并执行：${String(result.retry.message || '成功')}`
        : `已批准；自动重试失败：${String(result.retry.message || '未知原因')}`;
    } else {
      bannerStatus = '已批准一次';
    }
    return true;
  } catch (error) {
    bannerStatus = `${decision === 'approve' ? '批准' : '拒绝'}失败：${String(error?.message || error)}`;
    return false;
  }
}

function bindBannerActions(box, list) {
  box.onclick = async (event) => {
    const approve = event.target?.closest?.('[data-pending-approve]');
    const reject = event.target?.closest?.('[data-pending-reject]');
    const all = event.target?.closest?.('[data-pending-reject-all]');
    const op = event.target?.closest?.('[data-op-resolve]');
    if (!approve && !reject && !all && !op) return;   // 其余点击交给 plugins.js 的 data-plugin-open
    event.preventDefault();
    event.stopPropagation();
    if (op) {
      const executed = op.dataset.opExecuted === '1';
      if (!await askForConfirmation(executed
        ? '确认对方已经收到这次写操作？不会退批准与配额。'
        : '确认这次写操作没有执行？会退回批准与当天配额。')) return;
      try {
        await api('/api/plugins/write-op/resolve', {
          method: 'POST',
          body: JSON.stringify({
            id: op.dataset.opPlugin || '',
            opId: op.dataset.opId || '',
            executed
          })
        });
        bannerStatus = executed ? '已标记为对方收到' : '已标记为未执行';
      } catch (error) {
        bannerStatus = `核对失败：${String(error?.message || error)}`;
      }
    } else if (all) {
      if (!await askForConfirmation(`拒绝全部 ${list.length} 条待批请求？`)) return;
      for (const item of list) await decidePending(item.pluginId, item.id, 'reject');
    } else if (approve) {
      await decidePending(approve.dataset.pendingPlugin || '', approve.dataset.pendingApprove || '', 'approve');
    } else {
      await decidePending(reject.dataset.pendingPlugin || '', reject.dataset.pendingReject || '', 'reject');
    }
    await refreshPendingBadge();
    await loadPendingBanner();
  };
}

/** 插件页顶部的全量待批条；返回列表供调用方复用（失败返回空数组，不影响页面）。 */
async function loadPendingBanner() {
  const box = $('#plugins-pending-banner');
  if (!box) return [];
  try {
    const data = await api('/api/plugins/pending');
    const list = Array.isArray(data?.pending) ? data.pending : [];
    // 卸载后归档的“结果未知”写操作没有插件详情页可进，必须保留全局核对入口。
    const opData = await api('/api/plugins/write-ops').catch(() => ({ ops: [] }));
    const ops = Array.isArray(opData?.ops) ? opData.ops : [];
    const opsTotal = Math.max(ops.length, Number(opData?.total) || 0);
    if (!list.length && !ops.length) {
      box.hidden = true;
      box.innerHTML = '';
      return [];
    }
    const now = Date.now();
    const rows = list.slice(0, 20).map((item) => {
      const mins = Math.max(1, Math.round((Number(item.expiresAt) - now) / 60000));
      const warn = item.notify?.ok === false ? '<i class="ppb-warn">通知未送达</i>' : '';
      return `<div class="ppb-row">
        <button type="button" class="ppb-open" data-plugin-open="${esc(item.pluginId)}" data-pending-jump="1">
          <strong>${esc(item.pluginName)}</strong>
          <span>${esc(item.label)}${item.target ? ` → ${esc(item.target)}` : ''}</span>
          <em>剩 ${mins} 分</em>${warn}
        </button>
        <button type="button" class="ppb-act" data-pending-approve="${esc(item.id)}" data-pending-plugin="${esc(item.pluginId)}">批准</button>
        <button type="button" class="ppb-act" data-pending-reject="${esc(item.id)}" data-pending-plugin="${esc(item.pluginId)}">拒绝</button>
      </div>`;
    }).join('');
    const opRows = ops.map((op) => `<div class="ppb-row">
        <span class="ppb-open"><strong>${esc(op.pluginId)}</strong>
          <span>${esc(op.action || '写操作')}${op.target ? ` → ${esc(op.target)}` : ''}（结果未确认）</span></span>
        <button type="button" class="ppb-act" data-op-resolve="1" data-op-plugin="${esc(op.pluginId)}" data-op-id="${esc(op.id)}" data-op-executed="1">已收到</button>
        <button type="button" class="ppb-act ppb-act-danger" data-op-resolve="1" data-op-plugin="${esc(op.pluginId)}" data-op-id="${esc(op.id)}" data-op-executed="0">未执行</button>
      </div>`).join('');
    box.hidden = false;
    box.innerHTML = `<div class="ppb-head"><b>${list.length ? `${list.length} 条待批` : ''}${list.length && opsTotal ? ' · ' : ''}${opsTotal ? `${opsTotal} 条待核对写操作` : ''}</b>
      <span>可直接批准/拒绝或核对；点待批条目进入插件详情</span>
      ${list.length > 1 ? '<button type="button" class="ppb-act ppb-act-danger" data-pending-reject-all="1">全部拒绝</button>' : ''}</div>
      ${rows ? `<div class="ppb-rows">${rows}</div>` : ''}
      ${opRows ? `<div class="ppb-rows">${opRows}</div>` : ''}
      ${list.length > 20 ? `<div class="ppb-more">还有 ${list.length - 20} 条，进入插件页查看</div>` : ''}
      ${opsTotal > ops.length ? `<div class="ppb-more">还有 ${opsTotal - ops.length} 条待核对写操作未显示，清理较新的记录并刷新后继续</div>` : ''}
      ${bannerStatus ? `<div class="ppb-status">${esc(bannerStatus)}</div>` : ''}`;
    bindBannerActions(box, list);
    // 从侧栏徽标点进来：自动打开第一条待批所在插件（click 由 plugins.js 的委托处理）
    let jump = false;
    try {
      jump = sessionStorage.getItem(JUMP_KEY) === '1';
      sessionStorage.removeItem(JUMP_KEY);
    } catch { /* 隐私模式禁 storage：只少一次自动跳转 */ }
    if (jump) document.querySelector('[data-pending-jump]')?.click();
    return list;
  } catch {
    box.hidden = true;
    return [];
  }
}

export { refreshPendingBadge, loadPendingBanner, pendingTargetHref };
