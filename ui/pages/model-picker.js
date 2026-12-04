// 模型选择/添加/删除与模型目录刷新（从 settings.js 拆出，避免碰 1800 行上限）。
'use strict';

import { closeModelModal, modelModalShell } from '../app.js';
import { api } from '../core/api.js';
import { $, esc } from '../core/dom.js';
import { askForConfirmation } from '../core/dom-util.js';
import { hostOfUrl, uiServiceOfUrl } from '../core/format.js';
import { refreshModelPriceCard } from './usage.js';
import { syncThinkingUi } from './settings.js';
import { state } from '../core/state.js';

/**
 * 模型目录变化后只刷新目录与“当前模型”提示，不重渲染整个设置页。
 * 整页 loadSettings() 会把用户正在填的 Base URL/Key/人设等未保存内容全部冲掉。
 */
async function refreshProvidersOnly({ reloadConfig = false } = {}) {
  let cfg = null;
  try {
    [cfg] = await Promise.all([
      reloadConfig ? api('/api/config') : Promise.resolve(null),
      api('/api/providers').then((data) => { state.providers = data.providers || []; })
    ]);
  } catch {
    return;   // 目录刷新失败不影响已经成功的写入；下次打开弹窗会重新拉
  }
  const c = state.config;
  if (!c?.api) return;
  const previousHost = hostOfUrl(c.api.baseUrl);
  const previousModel = String(c.api.model || '');
  if (cfg?.api) c.api = { ...c.api, ...cfg.api };
  const hostChanged = hostOfUrl(c.api.baseUrl) !== previousHost;
  const modelChanged = String(c.api.model || '') !== previousModel;
  // 服务端换渠道会清空 extraBody/thinkingParams；页面同步清掉，避免下一次保存把旧渠道参数写回新渠道。
  if (hostChanged) {
    c.api.extraBody = {};
    c.api.thinkingParams = {};
    const extra = $('#cfg-extra-body');
    if (extra) extra.value = '';
    const thinking = $('#cfg-thinking-params');
    if (thinking) thinking.value = '';
  }
  if (hostChanged) {
    const baseInput = $('#cfg-baseurl');
    if (baseInput) baseInput.value = c.api.baseUrl || '';
    try { syncThinkingUi(c.api.baseUrl || ''); } catch { /* 思考区刷新失败不影响选择 */ }
    const presetSel = $('#new-service-preset');
    if (presetSel) {
      const svc = uiServiceOfUrl(c.api.baseUrl);
      presetSel.value = svc ? svc.id : 'custom';
      const note = $('#new-service-note');
      if (note) note.textContent = svc ? svc.note : '';
    }
  }
  const p = (state.providers || []).find((x) => x.id === c.api.provider);
  const display = (p?.modelNames || {})[c.api.model] || c.api.model || '';
  const pick = $('#cfg-model-pick');
  if (pick && document.activeElement !== pick) pick.value = display;
  const providerInput = $('#cfg-provider');
  if (providerInput) providerInput.value = c.api.provider || '';
  const modelInput = $('#cfg-model');
  if (modelInput) modelInput.value = c.api.model || '';
  // 只有重拉配置（新增服务/删除当前模型）才回填可见地址；普通目录刷新别覆盖用户正在改的草稿。
  if (reloadConfig) {
    const baseInput = $('#cfg-baseurl');
    if (baseInput) baseInput.value = c.api.baseUrl || '';
  }
  if (hostChanged) {
    // 旧服务的明文/掩码 Key 不能留给新服务：按新服务自己的保存状态显示。
    const keyBox = $('#cfg-apikey');
    if (keyBox) keyBox.value = p?.hasKey ? '******' : '';
  }
  if (modelChanged || hostChanged) {
    try { state.modelPrices = await api('/api/model-prices'); } catch { /* 用旧价格表渲染 */ }
    try { refreshModelPriceCard(); } catch { /* 价格卡刷新失败不影响目录刷新 */ }
  }
  const hint = $('#provider-hint');
  if (hint && p) {
    hint.textContent = `当前：${p.displayName || p.id} · ${c.api.model || '未选模型'} @ ${p.baseURL}`
      + (p.hasKey ? ' · 已保存 API Key（不显示）' : ' · 未保存 API Key');
  }
}

/** 选择模型：左提供商 / 右模型，点击模型后保存到当前 api 配置并关闭。 */
function openModelPicker() {
  const providers = state.providers || [];
  if (!providers.length) {
    $('#provider-hint').textContent = '还没有模型：请先在「模型 API」里选服务预设或填地址，再点「获取列表」添加。';
    return;
  }
  const overlay = modelModalShell({
    head: '选择模型',
    body: `
      <div class="model-modal-left" id="mm-left"></div>
      <div class="model-modal-right" id="mm-right"></div>`,
    foot: `<button class="btn" id="mm-cancel">取消</button>`
  });
  const left = overlay.querySelector('#mm-left');
  const right = overlay.querySelector('#mm-right');
  // 提供商/模型是 div：补上 Enter/Space，键盘用户才能选模型。
  overlay.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const item = e.target?.closest?.('.mm-prov, .mm-model');
    if (!item) return;
    e.preventDefault();
    item.click();
  });
  const current = state.config?.api?.provider;
  let activePid = current || providers[0].id;
  function renderLeft() {
    left.innerHTML = providers.map((p) =>
      `<div class="mm-prov ${p.id === activePid ? 'active' : ''}" data-pid="${esc(p.id)}" tabindex="0" role="button" aria-pressed="${p.id === activePid}">${esc(p.displayName || p.id)}</div>`).join('');
    left.querySelectorAll('.mm-prov').forEach((el) => {
      el.addEventListener('click', () => { activePid = el.dataset.pid; renderLeft(); renderRight(); });
    });
  }
  function renderRight() {
    const p = providers.find((x) => x.id === activePid);
    if (!p) { right.innerHTML = ''; return; }
    const names = p.modelNames || {};
    right.innerHTML = p.models.map((m) => `
      <div class="mm-model" data-pid="${esc(p.id)}" data-model="${esc(m)}" tabindex="0" role="button">
        <span class="mm-check">${m === state.config?.api?.model && p.id === current ? '✓' : ''}</span>
        <span>${esc(names[m] || m)}</span>
        <span class="muted" style="font-size: var(--fs-xs)">${esc(m)}</span>
      </div>`).join('') || '<div class="muted" style="padding:10px">该提供商下没有模型</div>';
    right.querySelectorAll('.mm-model').forEach((el) => {
      el.addEventListener('click', async () => {
        const pid = el.dataset.pid;
        const model = el.dataset.model;
        const switchingProvider = hostOfUrl(state.config?.api?.baseUrl) !== hostOfUrl(p.baseURL);
        try {
          // 只更新 provider/model/baseUrl；apiKey 保持当前已保存值，不把密钥回写到接口请求里
          await api('/api/config', {
            method: 'POST',
            body: JSON.stringify({ api: { provider: pid, model, baseUrl: p.baseURL } })
          });
          // 就地更新，不整页重渲染：别的分区可能还有没保存的输入。
          state.config.api.provider = pid;
          state.config.api.model = model;
          state.config.api.baseUrl = p.baseURL;
          const pick = $('#cfg-model-pick');
          if (pick) pick.value = (p.modelNames || {})[model] || model;
          const providerInput = $('#cfg-provider');
          if (providerInput) providerInput.value = pid;
          const modelInput = $('#cfg-model');
          if (modelInput) modelInput.value = model;
          // 可见的 Base URL 必须跟着换：不然保存时拿旧地址和新 provider 比较，直接报冲突。
          const baseInput = $('#cfg-baseurl');
          if (baseInput) baseInput.value = p.baseURL || '';
          // 服务端只在 Base URL 的 host 变化时清这两个字段；同家换模型要保留，清掉再保存会误删配置。
          if (switchingProvider) {
            state.config.api.extraBody = {};
            state.config.api.thinkingParams = {};
            const extra = $('#cfg-extra-body');
            if (extra) extra.value = '';
            const thinking = $('#cfg-thinking-params');
            if (thinking) thinking.value = '';
            // 旧服务的 Key 不能留给新服务（否则保存会把旧 Key 登记到新渠道）。
            const keyBox = $('#cfg-apikey');
            if (keyBox) keyBox.value = p.hasKey ? '******' : '';
            try { syncThinkingUi(p.baseURL || ''); } catch { /* 思考区刷新失败不影响选择 */ }
            const presetSel = $('#new-service-preset');
            if (presetSel) {
              const svc = uiServiceOfUrl(p.baseURL);
              presetSel.value = svc ? svc.id : 'custom';
              const note = $('#new-service-note');
              if (note) note.textContent = svc ? svc.note : '';
            }
          }
          // 价格卡按新模型回填；不刷新会把旧模型单价写到新模型名下。
          try { state.modelPrices = await api('/api/model-prices'); } catch { /* 用旧价格表 */ }
          try { refreshModelPriceCard(); } catch { /* 价格卡刷新失败不影响选择 */ }
          const hint = $('#provider-hint');
          if (hint) {
            hint.textContent = `当前：${p.displayName || p.id} · ${model} @ ${p.baseURL}`
              + (p.hasKey ? ' · 已保存 API Key（不显示）' : ' · 未保存 API Key');
          }
          closeModelModal(overlay);
        } catch (e) {
          $('#provider-hint').textContent = `选择失败：${e.message}`;
          closeModelModal(overlay);
        }
      });
    });
  }
  renderLeft();
  renderRight();
  overlay.querySelector('#mm-cancel').addEventListener('click', () => closeModelModal(overlay));
}

/** “获取列表”后的勾选添加弹窗：已添加的模型显示为已选（不可重复勾选）。 */
/**
 * “获取列表”后的勾选添加弹窗。
 *
 * 两个针对中转站的优化：
 *   1. 搜索框：中转站常返回几百上千个模型，没有搜索就没法用
 *   2. 双列模式：若模型 id 普遍带 "/"（OpenRouter 风格的 vendor/model），
 *      拆成左厂商 / 右模型两列，比一长条列表好找得多；否则保持单列 + 搜索
 */
function openModelAddModal(baseUrl, apiKey, remoteModels) {
  const providers = state.providers || [];
  const existingProvider = providers.find((p) => (p.baseURL || '').replace(/\/+$/, '') === baseUrl.replace(/\/+$/, ''));
  const existingIds = new Set(existingProvider?.models || []);
  const all = (remoteModels || []).slice();

  // 有多少比例的 id 是 vendor/model 形式？超过一半就启用双列
  const slashed = all.filter((m) => String(m).includes('/'));
  const dual = all.length > 0 && slashed.length / all.length >= 0.5;

  // 预先按厂商分组（仅双列模式用）
  const groups = new Map();
  for (const m of all) {
    const s = String(m);
    const vendor = dual ? (s.includes('/') ? s.slice(0, s.indexOf('/')) : '(其他)') : '';
    if (!groups.has(vendor)) groups.set(vendor, []);
    groups.get(vendor).push(s);
  }
  const vendorList = [...groups.keys()].sort((a, b) => {
    if (a === '(其他)') return 1;
    if (b === '(其他)') return -1;
    return groups.get(b).length - groups.get(a).length;
  });

  const countText = `共 ${all.length} 个模型${dual ? ` · ${vendorList.length} 个厂商` : ''}`;

  const overlay = modelModalShell({
    head: '勾选模型加入列表',
    body: `
      <div class="ma-toolbar">
        <input type="text" id="ma-search" placeholder="搜索模型或厂商…" autocomplete="off" />
        <span class="muted" id="ma-count" style="font-size: var(--fs-sm);white-space:nowrap">${esc(countText)}</span>
      </div>
      <div class="ma-body ${dual ? 'dual' : 'single'}">
        ${dual ? '<div class="model-modal-left" id="ma-left"></div>' : ''}
        <div class="model-modal-right" id="ma-right"></div>
      </div>`,
    foot: `<button class="btn" id="ma-cancel">取消</button>
           <button class="btn btn-primary" id="ma-apply">加入列表</button>`
  });

  const searchEl = overlay.querySelector('#ma-search');
  const countEl = overlay.querySelector('#ma-count');
  const right = overlay.querySelector('#ma-right');
  const left = dual ? overlay.querySelector('#ma-left') : null;
  overlay.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const item = e.target?.closest?.('.mm-prov');
    if (!item) return;
    e.preventDefault();
    item.click();
  });

  let activeVendor = dual ? vendorList[0] : '';
  let keyword = '';

  // 渲染成 checkbox 行
  const rowHtml = (m) => {
    const added = existingIds.has(m);
    const modelPart = dual && String(m).includes('/') ? String(m).slice(String(m).indexOf('/') + 1) : String(m);
    return `
      <label class="mm-model">
        <input type="checkbox" class="ma-check" value="${esc(m)}" ${added ? 'checked disabled' : ''} />
        <span class="mm-model-text">${esc(modelPart)}</span>
        ${added ? '<span class="muted" style="font-size: var(--fs-xs)">已添加</span>' : ''}
      </label>`;
  };

  function matches(m) {
    if (!keyword) return true;
    return String(m).toLowerCase().includes(keyword);
  }

  function renderRight() {
    const pool = dual ? (groups.get(activeVendor) || []) : all;
    const list = pool.filter(matches);
    right.innerHTML = list.length
      ? list.map(rowHtml).join('')
      : '<div class="muted" style="padding:10px">没有匹配的模型</div>';
    // 更新计数：显示当前筛选出来的数量
    countEl.textContent = keyword
      ? `${list.length} / ${dual ? pool.length : all.length}`
      : countText;
  }

  function renderLeft() {
    if (!left) return;
    const vendors = vendorList.filter((v) => (groups.get(v) || []).some(matches));
    left.innerHTML = vendors.length
      ? vendors.map((v) => `
          <div class="mm-prov ${v === activeVendor ? 'active' : ''}" data-vendor="${esc(v)}" tabindex="0" role="button" aria-pressed="${v === activeVendor}">
            ${esc(v)} <span class="muted" style="font-size: var(--fs-xs)">${(groups.get(v) || []).filter(matches).length}</span>
          </div>`).join('')
      : '<div class="muted" style="padding:10px">没有匹配的厂商</div>';
    left.querySelectorAll('.mm-prov').forEach((el) => {
      el.addEventListener('click', () => {
        activeVendor = el.dataset.vendor;
        renderLeft();
        renderRight();
      });
    });
    // 当前厂商被搜索过滤掉了 → 自动切到第一个可见的
    if (vendors.length && !vendors.includes(activeVendor)) {
      activeVendor = vendors[0];
      renderLeft();
      renderRight();
    }
  }

  // 搜索：输入时同时刷两列（双列模式下左列的计数也要跟着变）
  searchEl.addEventListener('input', () => {
    keyword = String(searchEl.value || '').trim().toLowerCase();
    renderLeft();
    renderRight();
  });

  renderLeft();
  renderRight();

  overlay.querySelector('#ma-cancel').addEventListener('click', () => closeModelModal(overlay));
  overlay.querySelector('#ma-apply').addEventListener('click', async () => {
    const picked = [...overlay.querySelectorAll('.ma-check:checked')].map((el) => el.value);
    const newModels = picked.filter((m) => !existingIds.has(m));
    if (!newModels.length) {
      closeModelModal(overlay);
      return;
    }
    try {
      const body = existingProvider
        ? { providerId: existingProvider.id, models: newModels.map((m) => ({ id: m, name: m })) }
        : { baseUrl, apiKey, models: newModels.map((m) => ({ id: m, name: m })) };
      const endpoint = existingProvider ? '/api/providers/models' : '/api/providers';
      await api(endpoint, { method: 'POST', body: JSON.stringify(body) });
      closeModelModal(overlay);
      $('#provider-action-hint').textContent = `已加入 ${newModels.length} 个模型。`;
      // 新建服务会切换当前 provider/model，必须重拉配置再回填，不能只刷新目录。
      void refreshProvidersOnly({ reloadConfig: true });
    } catch (e) {
      $('#provider-action-hint').textContent = `加入失败：${e.message}`;
      closeModelModal(overlay);
    }
  });
}

/** 删除模型：左提供商 / 右模型（带删除按钮），暗红色调。 */
function openModelDeleteModal() {
  const providers = state.providers || [];
  if (!providers.length) {
    $('#provider-action-hint').textContent = '模型目录为空，没有可删除的模型。';
    return;
  }
  const overlay = modelModalShell({
    head: '删除模型',
    body: `
      <div class="model-modal-left" id="md-left"></div>
      <div class="model-modal-right" id="md-right"></div>`,
    foot: `<button class="btn" id="md-cancel">关闭</button>`,
    danger: true
  });
  const left = overlay.querySelector('#md-left');
  const right = overlay.querySelector('#md-right');
  overlay.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const item = e.target?.closest?.('.mm-prov');
    if (!item) return;
    e.preventDefault();
    item.click();
  });
  let activePid = providers[0].id;
  function renderLeft() {
    left.innerHTML = providers.map((p) =>
      `<div class="mm-prov ${p.id === activePid ? 'active' : ''}" data-pid="${esc(p.id)}" tabindex="0" role="button" aria-pressed="${p.id === activePid}">${esc(p.displayName || p.id)}</div>`).join('');
    left.querySelectorAll('.mm-prov').forEach((el) => {
      el.addEventListener('click', () => { activePid = el.dataset.pid; renderLeft(); renderRight(); });
    });
  }
  function renderRight() {
    const p = providers.find((x) => x.id === activePid);
    if (!p) { right.innerHTML = ''; return; }
    const names = p.modelNames || {};
    right.innerHTML = p.models.map((m) => `
      <div class="mm-model" data-model="${esc(m)}">
        <span>${esc(names[m] || m)}</span>
        <span class="muted" style="font-size: var(--fs-xs)">${esc(m)}</span>
        <button class="mm-del">删除</button>
      </div>`).join('') || '<div class="muted" style="padding:10px">该提供商下没有模型</div>';
    right.querySelectorAll('.mm-model').forEach((el) => {
      el.querySelector('.mm-del').addEventListener('click', async (e) => {
        e.stopPropagation();
        const model = el.dataset.model;
        const inUse = state.config?.api?.provider === p.id && state.config?.api?.model === model;
        if (!await askForConfirmation(inUse
          ? `模型 ${model} 正在使用中。删除后会自动切到该服务下剩余的第一个模型，确定删除？`
          : `确定从「${p.displayName || p.id}」删除模型 ${model}？`)) return;
        try {
          const removed = await api('/api/providers/models', {
            method: 'DELETE',
            body: JSON.stringify({ providerId: p.id, modelId: model })
          });
          const index = providers.findIndex((x) => x.id === p.id);
          if (index >= 0 && removed?.provider) providers[index] = { ...providers[index], ...removed.provider };
          renderRight();
          // 服务端可能把当前模型切到剩余的第一个：重拉配置，别让页面还指着已删除的 id。
          void refreshProvidersOnly({ reloadConfig: true });
        } catch (err) {
          alert(`删除失败：${err.message}`);
        }
      });
    });
  }
  renderLeft();
  renderRight();
  overlay.querySelector('#md-cancel').addEventListener('click', () => closeModelModal(overlay));
}

export { openModelAddModal, openModelDeleteModal, openModelPicker, refreshProvidersOnly };
