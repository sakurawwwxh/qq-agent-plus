// 由 ui/app.js 机械拆出（2026-10-01，改进方案 §11「UI 结构治理」）。
// 跨文件引用一律走 import（模块作用域，不往全局词法环境里放东西）；可变状态挂 state，见 AGENTS.md。
// 搬运只切不改：每个声明的源码与拆分前逐字节一致（test/ui-modules.test.mjs 的守恒断言盯住）。
'use strict';


import { refreshStatus, renderSettings, invalidateConfigLoads } from '../app.js';
import { api } from '../core/api.js';
import { MOMENT_STATUS_LABELS, QZONE_ACTION_LABELS, QZONE_RUN_LABELS } from '../core/constants.js';
import {
  askForConfirmation, experimentalFeatureLaunchPatch, requestExperimentOwnerUin,
  syncGraduatedFeatureNavigation
} from '../core/dom-util.js';
import { $, $$, esc } from '../core/dom.js';
import { chatNameOf, fmtTime, formatChatTitle } from '../core/format.js';
import { state } from '../core/state.js';
import { saveConfig } from './settings-save.js';
function renderExperimentalSettingsSectionImpl(c) {
  const enabled = c.identityPilot?.enabled === true;
  const incident = c.incidentPilot || {};
  const livingMemory = c.livingMemory || {};
  return `
    <section class="experimental-settings">
      <h3 id="settings-experiments">实验功能</h3>
      <div class="hint">这里只控制实验功能是否运行，以及是否固化为正式入口。固化后，详细设置和业务数据在独立页面维护。</div>
      <div class="control-key-list" style="margin-top:14px">
        <div class="control-key-row">
          <span><strong>人物统一印象</strong><small id="experiment-identity-state">${enabled ? '已启用' : '已停用'} · ${c.identityPilot?.graduated === true ? '已固化' : '实验中'}</small></span>
          <span class="settings-actions" style="margin:0">
            <label class="checkbox-row" style="margin:0"><input type="checkbox" id="cfg-identity-pilot-enabled" ${enabled ? 'checked' : ''} /><span>启用</span></label>
            <button type="button" class="btn btn-small ${c.identityPilot?.graduated === true ? '' : 'btn-primary'}"
              id="launch-identity-feature" ${c.identityPilot?.graduated === true ? 'disabled' : ''}>
              ${c.identityPilot?.graduated === true ? '已固化' : '固化上线'}
            </button>
          </span>
        </div>
        <div class="control-key-row">
          <span><strong>自动好友添加</strong><small id="experiment-auto-friend-state">已退役（Issue #10：协议端不支持且易触发风控）</small></span>
          <span class="settings-actions" style="margin:0">
            <label class="checkbox-row" style="margin:0"><input type="checkbox" id="cfg-auto-friend-enabled" disabled /><span>启用</span></label>
            <button type="button" class="btn btn-small" id="launch-auto-friend-feature" disabled>已退役</button>
          </span>
        </div>
        <div class="control-key-row">
          <span><strong>黑话语料库</strong><small id="slang-pilot-state">已退役（自动发现/研究/审批已下线；旧 slang.json 不再注入）</small></span>
          <span class="settings-actions" style="margin:0">
            <label class="checkbox-row" style="margin:0"><input type="checkbox" id="cfg-slang-pilot-enabled" disabled /><span>已退役</span></label>
            <button type="button" class="btn btn-small" id="launch-slang-feature" disabled>已退役</button>
          </span>
        </div>
        <div class="control-key-row">
          <span><strong>异常处理基础设施</strong><small id="incident-pilot-state">${incident.enabled === true ? '已启用' : '已停用'} · ${incident.graduated === true ? '已固化' : '实验中'}</small></span>
          <span class="settings-actions" style="margin:0">
            <label class="checkbox-row" style="margin:0"><input type="checkbox" id="cfg-incident-pilot-enabled" ${incident.enabled === true ? 'checked' : ''} /><span>启用</span></label>
            <button type="button" class="btn btn-small ${incident.graduated === true ? '' : 'btn-primary'}"
              id="launch-incident-feature" ${incident.graduated === true ? 'disabled' : ''}>
              ${incident.graduated === true ? '已固化' : '固化上线'}
            </button>
          </span>
        </div>
        <div class="control-key-row">
          <span><strong>群游戏</strong><small id="experiment-groupgame-state">${c.groupGame?.enabled === true ? '已启用' : '已停用'} · 实验中</small></span>
          <span class="settings-actions" style="margin:0">
            <label class="checkbox-row" style="margin:0"><input type="checkbox" id="cfg-game-enabled" ${c.groupGame?.enabled === true ? 'checked' : ''} /><span>启用</span></label>
          </span>
        </div>
      </div>
      <div class="experiment-card" id="experiment-living-memory">
        <div class="experiment-card-main">
          <div class="experiment-card-title">
            <strong>长期语义记忆</strong>
            <span class="experiment-badge ${livingMemory.graduated === true ? 'is-solid' : ''}" id="living-memory-badge">${livingMemory.graduated === true ? '已固化' : '实验中'}</span>
          </div>
          <p>把群聊里值得长期保留的事件、约定和项目记下来，回复前按会话范围召回。数据只存在本机 SQLite，默认按群/私聊隔离，不跨会话共享。</p>
          <small id="living-memory-state">${livingMemory.enabled === true ? '已启用' : '已停用'} · ${livingMemory.mode === 'active' ? '注入模式' : '影子模式'}</small>
        </div>
        <div class="experiment-card-side">
          <label class="skills-switch"><input type="checkbox" class="sw" id="cfg-living-memory-enabled" ${livingMemory.enabled === true ? 'checked' : ''} /><span>启用</span></label>
          <div class="experiment-card-actions">
            ${livingMemory.graduated === true
              ? '<button type="button" class="btn btn-small" id="lm-open-console">打开记忆页</button><button type="button" class="btn btn-small" id="lm-ungraduate">取消固化</button>'
              : '<button type="button" class="btn btn-small btn-primary" id="launch-living-memory-feature">固化上线</button>'}
          </div>
        </div>
      </div>
      <div class="hint">群游戏（数字炸弹 / 谁是卧底 / 狼人杀）的详细设置与「正在进行的局」在 <b>设置 → 群游戏</b>；
        这里只控制它是否运行（生命周期）。默认关、白名单制、每群同时一局。</div>
      <div class="hint" id="experiment-launch-result"></div>
    </section>`;
}

async function launchExperimentalFeature(feature) {
  const button = feature === 'identity'
    ? $('#launch-identity-feature')
    : feature === 'auto-friend'
      ? $('#launch-auto-friend-feature')
      : feature === 'incidents'
        ? $('#launch-incident-feature')
        : feature === 'living-memory'
          ? $('#launch-living-memory-feature')
          : $('#launch-slang-feature');
  const result = $('#experiment-launch-result');
  let ownerUin = feature === 'slang'
    ? state.config?.slangPilot?.ownerUin
      || state.config?.identityPilot?.friendProposal?.ownerUin
      || ''
    : feature === 'incidents'
      ? state.config?.incidentPilot?.ownerUin
        || state.config?.identityPilot?.friendProposal?.ownerUin
        || state.config?.slangPilot?.ownerUin
        || ''
      : state.config?.identityPilot?.friendProposal?.ownerUin || '';
  const ownerAllowed = state.config?.allowAllWhenEmpty === true
    || (state.config?.allow?.private || []).map(String).includes(String(ownerUin));
  if (
    ['auto-friend', 'slang', 'incidents'].includes(feature)
    && (!/^\d{5,15}$/.test(ownerUin) || !ownerAllowed)
  ) {
    ownerUin = await requestExperimentOwnerUin(feature, ownerUin);
    if (!ownerUin) return;
  }
  const message = feature === 'identity'
    ? '固化上线人物统一印象？上线后会按 QQ 号聚合白名单会话中的身份和既有印象，并显示独立页面。'
    : feature === 'auto-friend'
      ? '固化上线自动好友添加？Agent 可提交好友候选，管理员批准后会立即发送申请；收到的好友申请仍需管理员审批。发送结果未知时不会自动重试。'
      : feature === 'incidents'
        ? '固化上线异常处理基础设施？上线后会记录异常、向管理员告警，并允许逐群控制自动、阻塞或继续。结果未知的旧写入不会自动重试。'
        : feature === 'living-memory'
          ? '固化上线长期语义记忆？上线后会显示独立管理页，并以影子模式开始收集与召回；不会立刻把记忆注入 QQ 回复。'
          : '固化上线黑话语料库？上线后会启用本地发现和审批流程，并显示独立页面。';
  if (!await askForConfirmation(message)) return;
  if (button) button.disabled = true;
  if (result) result.textContent = '正在上线…';
  try {
    const response = await api('/api/config', {
      method: 'POST',
      body: JSON.stringify(experimentalFeatureLaunchPatch(state.config, feature, ownerUin))
    });
    invalidateConfigLoads();
    state.config = response.config || await api('/api/config');
    syncGraduatedFeatureNavigation(state.config);
    renderSettings();
    const currentResult = $('#experiment-launch-result');
    if (currentResult) {
      currentResult.textContent = feature === 'identity'
        ? '人物统一印象已固化上线'
        : feature === 'auto-friend'
          ? '自动好友添加已固化上线'
          : feature === 'incidents'
            ? '异常处理基础设施已固化上线'
            : feature === 'living-memory'
              ? '长期语义记忆已固化上线（影子模式）'
              : '黑话语料库已固化上线';
    }
    refreshStatus();
  } catch (error) {
    if (button) button.disabled = false;
    if (result) result.textContent = `上线失败：${error.message}`;
    throw error;
  }
}

async function cancelLivingMemoryGraduation() {
  const button = $('#lm-ungraduate');
  if (button?.disabled) return;
  if (button) button.disabled = true;
  if (!await askForConfirmation(
    '取消固化长期语义记忆？会同时关闭开关并隐藏左侧入口；已保存的记忆不会删除，重新固化后可以继续使用。'
  )) {
    if (button) button.disabled = false;
    return;
  }
  const result = $('#experiment-launch-result');
  if (result) result.textContent = '正在取消固化…';
  try {
    const response = await api('/api/config', {
      method: 'POST',
      body: JSON.stringify({ livingMemory: { enabled: false, graduated: false } })
    });
    // 置作废任何还在飞的设置页加载，防止旧配置晚回来把“固化上线”又盖回“取消固化”。
    invalidateConfigLoads();
    state.config = response.config || await api('/api/config');
    syncGraduatedFeatureNavigation(state.config);
    renderSettings();
    const current = $('#experiment-launch-result');
    if (current) current.textContent = '已取消固化；记忆保留，重新固化后可继续使用。';
    refreshStatus();
  } catch (error) {
    if (button) button.disabled = false;
    if (result) result.textContent = `取消失败：${error.message}`;
  }
}

function renderDailyMomentsSection(c) {
  const moments = c.dailyMoments || {};
  const visibility = Number(moments.visibility) || 4;
  const targetUins = Array.isArray(moments.targetUins) ? moments.targetUins : [];
  const randomMode = Array.isArray(moments.scheduleWindows);
  const hour = Number(moments.hour ?? 23);
  const minute = String(moments.minute ?? 30).padStart(2, '0');
  const interval = Math.min(30, Math.max(1, Math.round(Number(moments.intervalDays) || 1)));
  const intervalIsPreset = [1, 2, 3, 5, 7].includes(interval);
  const windows = moments.scheduleWindows || [{
    start: `${String(hour).padStart(2, '0')}:${minute}`,
    end: `${String((hour + 1) % 24).padStart(2, '0')}:${minute}`, count: 1
  }];
  return `
    <h3 id="settings-moments">QQ 空间动态</h3>
    <div class="checkbox-row"><input type="checkbox" id="cfg-moments-enabled" ${moments.enabled === true ? 'checked' : ''} />
      <label for="cfg-moments-enabled">启用 QQ 空间动态</label></div>
    <div class="field"><label for="cfg-moments-source">内容来源</label>
      <select id="cfg-moments-source">
        <option value="self" ${String(moments.source || 'self') === 'self' ? 'selected' : ''}>人设自己的动态（不收集群聊）</option>
        <option value="group" ${moments.source === 'group' ? 'selected' : ''}>群聊见闻（从群里挑一个瞬间）</option>
        <option value="mixed" ${moments.source === 'mixed' ? 'selected' : ''}>混合（人设为主，群聊作灵感）</option>
      </select></div>
    <div class="checkbox-row"><input type="checkbox" id="cfg-moments-lifefeed" ${moments.useLifeFeed === true ? 'checked' : ''} />
      <label for="cfg-moments-lifefeed">人设动态可参考生活层见闻（只作灵感，不强制发）</label></div>
    <div class="field"><label for="cfg-moments-autopublish">发布方式</label>
      <select id="cfg-moments-autopublish">
        <option value="draft" ${moments.autoPublish !== true ? 'selected' : ''}>只生成草稿，等我确认</option>
        <option value="auto" ${moments.autoPublish === true ? 'selected' : ''}>自动发布到 QQ 空间</option>
      </select>
      <div class="hint">默认只生成草稿；自动发布会走现有发布闸门，失败不会重试。</div>
    </div>
    <div class="checkbox-row"><input type="checkbox" id="cfg-moments-catchup" ${moments.startupCatchup !== false ? 'checked' : ''} />
      <label for="cfg-moments-catchup" id="cfg-moments-catchup-label">${randomMode ? '重启后在未结束的范围内补跑' : '服务错过固定时刻后补跑'}</label></div>
    <div class="field"><label for="cfg-moments-schedule-mode">定时方式（上海时间）</label>
      <select id="cfg-moments-schedule-mode">
        <option value="windows" ${randomMode ? 'selected' : ''}>时间范围内随机发布</option>
        <option value="fixed" ${randomMode ? '' : 'selected'}>固定时刻</option>
      </select>
    </div>
    <div id="moment-fixed-time" ${randomMode ? 'hidden' : ''}>
      <div class="field-row">
        <div class="field"><label>执行小时（上海时间）</label><input type="number" id="cfg-moments-hour" min="0" max="23" value="${esc(moments.hour ?? 23)}" /></div>
        <div class="field"><label>执行分钟</label><input type="number" id="cfg-moments-minute" min="0" max="59" value="${esc(moments.minute ?? 30)}" /></div>
      </div>
      <div class="field-row">
        <div class="field"><label for="cfg-moments-interval">发送间隔</label>
          <select id="cfg-moments-interval">
            <option value="1" ${interval === 1 ? 'selected' : ''}>每天</option>
            <option value="2" ${interval === 2 ? 'selected' : ''}>每 2 天</option>
            <option value="3" ${interval === 3 ? 'selected' : ''}>每 3 天</option>
            <option value="5" ${interval === 5 ? 'selected' : ''}>每 5 天</option>
            <option value="7" ${interval === 7 ? 'selected' : ''}>每 7 天</option>
            <option value="custom" ${intervalIsPreset ? '' : 'selected'}>自定义</option>
          </select></div>
        <div class="field" id="moment-interval-custom-wrap" ${intervalIsPreset ? 'hidden' : ''}>
          <label for="cfg-moments-interval-custom">自定义天数（1-30）</label>
          <input type="number" id="cfg-moments-interval-custom" min="1" max="30" value="${esc(interval)}" /></div>
      </div>
      <div class="hint">发送间隔以上次成功发布为基准：满 N 天才发下一篇；没到期的日子不读群聊、不调模型。失败不顺延，次日重试。</div>
    </div>
    <div id="moment-random-windows" ${randomMode ? '' : 'hidden'}>
      <div id="moment-window-rows">${windows.map(renderMomentWindowRow).join('')}</div>
      <button type="button" class="btn btn-small" id="moment-window-add" title="添加时间范围" aria-label="添加时间范围">+</button>
    </div>
    <div class="field-row">
      <div class="field"><label>说说可见范围</label>
        <select id="cfg-moments-visibility">
          <option value="1" ${visibility === 1 ? 'selected' : ''}>所有人可见</option>
          <option value="4" ${visibility === 4 ? 'selected' : ''}>好友可见</option>
          <option value="16" ${visibility === 16 ? 'selected' : ''}>指定好友可见</option>
          <option value="64" ${visibility === 64 ? 'selected' : ''}>仅自己可见</option>
          <option value="128" ${visibility === 128 ? 'selected' : ''}>指定好友不可见</option>
        </select></div>
      <div class="field"><label>指定好友 QQ（逗号分隔）</label>
        <input type="text" id="cfg-moments-target-uins" value="${esc(targetUins.join(','))}" placeholder="123456789,987654321" />
        <div class="hint">16 = 仅名单内好友可见；128 = 名单内好友不可见。留空时按 QQ 空间默认范围处理。</div></div>
    </div>
    <div class="field-row">
      <div class="field"><label>每群最低消息数</label><input type="number" id="cfg-moments-min-messages" min="0" max="100" value="${esc(moments.minMessagesPerGroup ?? 3)}" /></div>
      <div class="field"><label>最多汇总群数</label><input type="number" id="cfg-moments-max-groups" min="1" max="50" value="${esc(moments.maxGroups ?? 12)}" /></div>
      <div class="field"><label>每群最多读取消息</label><input type="number" id="cfg-moments-max-messages" min="5" max="300" value="${esc(moments.maxMessagesPerGroup ?? 80)}" /></div>
      <div class="field"><label>素材提示词上限（字符）</label><input type="number" id="cfg-moments-max-prompt" min="20000" max="500000" step="10000" value="${esc(Number(moments.maxPromptChars) > 0 ? Number(moments.maxPromptChars) : 120000)}" /></div>
    </div>
    <div class="checkbox-row"><input type="checkbox" id="cfg-moments-images" ${moments.allowImages !== false ? 'checked' : ''} />
      <label for="cfg-moments-images">允许模型查看并选择近期群图或收藏图</label></div>
    <div class="field-row">
      <div class="field"><label>单条说说最多配图</label><input type="number" id="cfg-moments-max-images" min="0" max="4" value="${esc(moments.maxImages ?? 1)}" /></div>
      <div class="field"><label>最多研究调用</label><input type="number" id="cfg-moments-research" min="0" max="10" value="${esc(moments.maxResearchCalls ?? 4)}" /></div>
      <div class="field"><label>模型最大轮次</label><input type="number" id="cfg-moments-rounds" min="2" max="16" value="${esc(moments.maxRounds ?? 8)}" /></div>
    </div>
    <div class="settings-actions">
      <button class="btn btn-small" id="daily-moments-preview-btn">生成新草稿</button>
      <button class="btn btn-primary btn-small" id="daily-moments-run-btn">立即总结并执行</button>
      <span id="daily-moments-action-result" class="muted"></span>
    </div>
    <div id="daily-moments-status" class="daily-moments-status"><span class="muted">正在读取状态…</span></div>
    <h3 id="settings-digest">群日报</h3>
    <div class="checkbox-row"><input type="checkbox" id="cfg-digest-enabled" ${c.groupDigest?.enabled === true ? 'checked' : ''} />
      <label for="cfg-digest-enabled">每天定时汇总过去 24 小时的群聊内容，发送到指定群（默认关）</label></div>
    <div class="field-row">
      <div class="field"><label for="cfg-digest-time">发送时间（北京时间 HH:MM）</label>
        <input type="text" id="cfg-digest-time" value="${esc(c.groupDigest?.time || '09:30')}" placeholder="09:30" /></div>
      <div class="field"><label for="cfg-digest-max">日报最长字符</label>
        <input type="number" id="cfg-digest-max" min="80" max="600" value="${esc(c.groupDigest?.maxChars ?? 300)}" /></div>
      <div class="field"><label>发到哪些群（勾选机器人已加入的群）</label>
        <div id="cfg-digest-chats-box"></div></div>
    </div>
    <div class="settings-actions">
      <button class="btn btn-small" id="digest-run-btn" type="button">立即试跑一次</button>
      <span id="digest-run-result" class="muted"></span>
      <span class="muted">试跑会真的把日报发到上面配置的群里</span>
    </div>
    <h3 id="settings-briefing">管理员早报</h3>
    <div class="checkbox-row"><input type="checkbox" id="cfg-briefing-enabled" ${c.adminBriefing?.enabled === true ? 'checked' : ''} />
      <label for="cfg-briefing-enabled">每天将昨日群聊摘要以机器人身份私聊给管理员（默认关）</label></div>
    <div class="field-row">
      <div class="field"><label for="cfg-briefing-time">发送时间（北京时间 HH:MM）</label>
        <input type="text" id="cfg-briefing-time" value="${esc(c.adminBriefing?.time || '09:30')}" placeholder="09:30" /></div>
      <div class="field"><label for="cfg-briefing-max">最多字数</label>
        <input type="number" id="cfg-briefing-max" min="80" max="600" value="${esc(c.adminBriefing?.maxChars ?? 300)}" /></div>
    </div>
    <div class="field"><label>汇报哪些群（不勾选 = 所有当前可运行的白名单群）</label>
      <div id="cfg-briefing-chats-box"></div></div>
    <div class="settings-actions">
      <button class="btn btn-small" id="briefing-run-btn" type="button">立即试跑一次</button>
      <span id="briefing-run-result" class="muted"></span>
      <span class="muted">试跑会真的私聊管理员；收件人取「设置 → 管理员」里的 QQ</span>
    </div>`;
}

// ── 定时提醒（设置 → 定时提醒）──────────────────────────────────────────
// 提醒本身是聊天里说"X 点提醒我 Y"由模型用 remind 工具立的；这一页管两件事：
// 开关（关掉后工具与到期派发都停，数据保留）和已立提醒的查看/取消。
/**
 * 群游戏设置分区（2026-09-29 审查 P2）：这里放全部群游戏配置与「正在进行的局」。
 * 按 `docs/EXPERIMENTAL_FEATURE_STANDARD.md`，「实验功能」页只保留启停与转正动作，
 * 需要更多配置的特性必须有自己的页面（照本文件 renderRemindersSection 的样子做）。
 * 启停开关仍在「实验功能」页（那是生命周期控制面），这里只显示它的状态。
 */
function renderGroupGameSection(c) {
  const games = Array.isArray(c.groupGame?.games) ? c.groupGame.games : ['number-bomb', 'undercover'];
  const enabled = c.groupGame?.enabled === true;
  return `
    <h3 id="settings-groupgame">群游戏</h3>
    <div class="hint">系统负责轮次、计票与判定，模型只负责氛围与解说；卧底的词只走私聊，公开摘要里不含身份。
      默认关、白名单制、每群同时一局。</div>
    <div class="muted" style="margin:6px 0 10px;font-size: var(--fs-sm)">当前状态：<b>${enabled ? '已启用' : '已停用'}</b>
      —— 开关在「实验功能」页（生命周期），这里是详细设置与局面。</div>
    <div class="field-row">
      <div class="field"><label>允许开局的群（勾选机器人已加入的群）</label>
        <div id="cfg-game-chats-box"></div></div>
      <div class="field"><label for="cfg-game-daily">每群每天最多开局数</label>
        <input type="number" id="cfg-game-daily" min="1" max="50" value="${esc(c.groupGame?.dailyLimitPerChat ?? 6)}" /></div>
      <div class="field"><label for="cfg-game-maxtime">单局时长上限（分钟）</label>
        <input type="number" id="cfg-game-maxtime" min="5" max="180" value="${esc(c.groupGame?.maxDurationMin ?? 60)}" /></div>
    </div>
    <div class="checkbox-row"><input type="checkbox" id="cfg-game-private" ${c.groupGame?.allowPrivateInvite === true ? 'checked' : ''} />
      <label for="cfg-game-private">允许私聊发词/身份（谁是卧底与狼人杀都必需；只发给报名/在册的人，失败不重试）</label></div>
    <div class="field-row">
      <div class="field"><label for="cfg-game-maxplayers">每局人数上限</label>
        <input type="number" id="cfg-game-maxplayers" min="2" max="30" value="${esc(c.groupGame?.maxPlayers ?? 10)}" /></div>
      <div class="field"><label for="cfg-game-round">单回合超时（秒，0=插件默认）</label>
        <input type="number" id="cfg-game-round" min="0" max="600" value="${esc(c.groupGame?.roundSeconds ?? 0)}" /></div>
      <div class="field"><label for="cfg-game-discuss">白天讨论时长（秒）</label>
        <input type="number" id="cfg-game-discuss" min="0" max="600" value="${esc(c.groupGame?.discussSeconds ?? 0)}" /></div>
      <div class="field"><label for="cfg-game-recruit">开局报名时长（秒）</label>
        <input type="number" id="cfg-game-recruit" min="0" max="300" value="${esc(c.groupGame?.recruitSeconds ?? 45)}" /></div>
    </div>
    <div class="hint">需要私聊的游戏（谁是卧底/狼人杀）默认先<strong>报名</strong>：想玩的在群里发一句「我玩」或「报名」，
      够人数才发牌、发牌才发私聊——不会把只是在群里插话的围观者拉进局（报名默认 45 秒；设 0 就回到"按最近发言者直接发牌"）。</div>
    <div class="hint">白天讨论到点会自动进投票；中途<strong>超过半数</strong>存活玩家说一句「投吧 / 直接投」也会立刻开投
      （说「投 3」这种带目标的算投票，不算想开投）。讨论时长与单回合超时<strong>小于 30 秒按 30 秒生效</strong>（0 = 用插件默认，白天讨论默认 120 秒）。</div>
    <div class="checkbox-row"><input type="checkbox" id="cfg-game-bomb" ${games.includes('number-bomb') ? 'checked' : ''} />
      <label for="cfg-game-bomb">允许「数字炸弹」</label></div>
    <div class="checkbox-row"><input type="checkbox" id="cfg-game-undercover" ${games.includes('undercover') ? 'checked' : ''} />
      <label for="cfg-game-undercover">允许「谁是卧底」</label></div>
    <div class="checkbox-row"><input type="checkbox" id="cfg-game-werewolf" ${(Array.isArray(c.groupGame?.games) ? c.groupGame.games : []).includes('werewolf') ? 'checked' : ''} />
      <label for="cfg-game-werewolf">允许「狼人杀」（6~9 人，角色：狼/预言家/女巫/守卫/平民；夜里私聊提交行动，白天讨论投票；整局都在私聊，见下面的豁免开关）</label></div>
    <div class="checkbox-row"><input type="checkbox" id="cfg-game-reveal" ${c.groupGame?.revealWords !== false ? 'checked' : ''} />
      <label for="cfg-game-reveal">谁是卧底/狼人杀结算时公开词与身份（关掉只公布胜方）</label></div>
    <div class="checkbox-row"><input type="checkbox" id="cfg-game-privatedm" ${c.groupGame?.allowGamePrivateDm === true ? 'checked' : ''} />
      <label for="cfg-game-privatedm">游戏期间私聊豁免（只对局内玩家；默认关）</label></div>
    <div class="hint">私聊发送的两条路，任选其一即可让游戏跑起来：
      <b>① 白名单/加好友（推荐，最稳）</b>——把想玩的人加进「聊天白名单 → 私聊」，顺手加个好友更好；
      <b>② 打开本页的「游戏期间私聊豁免」</b>——只在本局进行中、只发给报名参加的那几个人、只发引擎文本，
      模型自己发消息仍受白名单限制（管理员屏蔽的人永远发不进）。谁是卧底只有发词一条私聊；狼人杀整局都要私聊，
      没有 ① 或 ② 就只有白名单里的人能收到。</div>
    <h3 style="margin-top:18px">正在进行的局</h3>
    <div id="gg-running"><span class="muted">正在读取…</span></div>
    <div class="settings-actions">
      <button class="btn btn-small" id="gg-refresh-btn" type="button">刷新</button>
      <span class="muted">局跑歪了可以就地结束（等效于让机器人执行「结束游戏」；结束时会在群里发一句说明）</span>
    </div>`;
}

function renderRemindersSection(c) {
  return `
    <h3 id="settings-reminders">定时提醒</h3>
    <div class="hint">群友说「明天 9 点提醒我交作业」时它会把提醒记下来（落盘、重启不丢），到点用它自己的口吻说出来。
      限制：单条 ≤200 字、最多设到 30 天后、单会话待触发 10 条 / 全局 50 条、离线导致迟到超 12 小时作废不补发。</div>
    <div class="checkbox-row"><input type="checkbox" id="cfg-reminders-enabled" ${c.reminders?.enabled !== false ? 'checked' : ''} />
      <label for="cfg-reminders-enabled">启用定时提醒（关掉后不再接受新提醒、到点也不派发；已存数据保留，重新打开继续用）</label></div>
    <h3 style="margin-top:18px">待触发</h3>
    <div id="reminders-pending"><span class="muted">正在读取…</span></div>
    <h3 style="margin-top:18px">最近完成（触发 / 取消 / 过期）</h3>
    <div id="reminders-recent"><span class="muted">正在读取…</span></div>
    <div class="settings-actions">
      <button class="btn btn-small" id="reminders-refresh-btn" type="button">刷新</button>
      <span class="muted">取消某条立即生效，不需要保存；上面的开关改完要点「保存设置」</span>
    </div>`;
}

/** 定时提醒页的列表加载（待触发 + 最近完成），取消后也走这里刷新。 */
async function loadRemindersView() {
  const pendBox = $('#reminders-pending');
  const recBox = $('#reminders-recent');
  if (!pendBox) return;   // 不在这一页（其他页面的渲染会走到这里，直接跳过）
  let r = null;
  try { r = await api('/api/reminders'); } catch (e) {
    pendBox.innerHTML = `<span class="muted">读取失败：${esc(e?.message || e)}</span>`;
    if (recBox) recBox.innerHTML = '';
    return;
  }
  const rows = (items, done) => items.map((it) => {
    const time = new Date(it.at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
    const statusLabel = { fired: '已触发', canceled: '已取消', expired: '已过期' }[it.status] || String(it.status || '');
    // 归属（谁提的/提醒谁）：与提醒到点派发时的话术同源（字段来自 config 的 memberNotes 口径）
    const from = String(it.from || '').trim();
    const to = String(it.to || '').trim();
    const attr = from && to ? `${from} 请你提醒 ${to}`
      : from ? `${from} 请你提醒`
      : to ? `有人请你提醒 ${to}` : '';
    const repeatLabel = { daily: '每天', weekly: '每周', cron: 'cron' }[it.repeat] || '';
    const repeatTag = repeatLabel ? `<span class="reminder-repeat">${esc(repeatLabel)}${it.status === 'pending' ? ' · 下一期见上' : ''}</span>` : '';
    return `<div class="reminder-row" data-id="${esc(it.id)}" data-chatkey="${esc(it.chatKey)}">`
      + `<span class="reminder-when">${esc(time)}</span>`
      + `<span class="reminder-chat">${esc(formatChatTitle(it.chatKey, chatNameOf(it.chatKey)))}</span>`
      + (attr ? `<span class="reminder-attr" title="${esc(attr)}">${esc(attr)}</span>` : '')
      + `<span class="reminder-text">${esc(it.text)}</span>`
      + repeatTag
      + (done ? `<span class="muted">${esc(statusLabel)}</span>` : '<button type="button" class="btn btn-small reminder-cancel-btn">取消</button>')
      + '</div>';
  }).join('');
  pendBox.innerHTML = (r?.pending || []).length ? rows(r.pending, false) : '<span class="muted">没有待触发的提醒（群友说"X 点提醒我 Y"就会出现在这里）</span>';
  if (recBox) recBox.innerHTML = (r?.recent || []).length ? rows(r.recent, true) : '<span class="muted">暂无完成记录</span>';
}

/** 群游戏「正在进行的局」：列表 + 就地结束（管理员收场用）。 */
async function loadGroupGameView() {
  const box = $('#gg-running');
  if (!box) return;   // 不在这一页（其他页面的渲染也会走到这里）
  let r = null;
  try { r = await api('/api/group-game/status'); } catch (e) {
    box.innerHTML = `<span class="muted">读取失败：${esc(e?.message || e)}</span>`;
    return;
  }
  if (!r?.enabled) {
    box.innerHTML = '<span class="muted">群游戏当前是关闭的（在「设置 → 实验功能」打开开关后，这里才会显示进行中的局）</span>';
    return;
  }
  const list = Array.isArray(r.running) ? r.running : [];
  if (!list.length) {
    box.innerHTML = '<span class="muted">当前没有进行中的局</span>';
    return;
  }
  box.innerHTML = list.map((g) => {
    const mins = Math.max(0, Math.round((Date.now() - Number(g.startedAt || 0)) / 60000));
    const summary = String(g.summary || '').replace(/^【[^】]*】/, '').trim();
    return `<div class="gg-row" data-chatkey="${esc(g.chatKey)}">`
      + `<span class="gg-chat">${esc(formatChatTitle(g.chatKey, chatNameOf(g.chatKey)))}</span>`
      + `<span class="gg-name">${esc(g.name || g.game || '')}</span>`
      + `<span class="gg-summary">${esc(summary)}</span>`
      + `<span class="gg-age">已跑 ${mins} 分钟</span>`
      + '<button type="button" class="btn btn-small gg-stop-btn">结束</button>'
      + '</div>';
  }).join('');
}

function renderMomentWindowRow(window) {
  return `<div class="moment-window-row">
    <div class="field"><label>开始</label><input type="time" class="moment-window-start" aria-label="范围开始时间" value="${esc(window.start)}" required /></div>
    <div class="field"><label>结束</label><input type="time" class="moment-window-end" aria-label="范围结束时间" value="${esc(window.end)}" required /></div>
    <div class="field"><label>计划条数</label><input type="number" class="moment-window-count" aria-label="计划条数" min="1" max="10" value="${esc(window.count)}" required /></div>
    <button type="button" class="btn btn-small moment-window-remove" title="删除时间范围" aria-label="删除时间范围">&times;</button>
  </div>`;
}

function renderQzoneInteractionSection(c) {
  const q = c.qzoneInteractions || {};
  return `
    <h3 id="settings-qzone-interactions">动态互动</h3>
    <div class="checkbox-row"><input type="checkbox" id="cfg-qzi-enabled" ${q.enabled === true ? 'checked' : ''} />
      <label for="cfg-qzi-enabled">启用好友动态阅览、点赞评论与评论回复</label></div>
    <div class="checkbox-row"><input type="checkbox" id="cfg-qzi-catchup" ${q.startupCatchup === true ? 'checked' : ''} />
      <label for="cfg-qzi-catchup">首次启用时处理已有内容</label></div>
    <div class="field-row">
      <div class="field"><label>活跃时段开始 / 结束（北京时间，留空 = 全天）</label>
        <div style="display:flex;gap:8px">
          <input type="time" id="cfg-qzi-active-start" value="${esc(q.activeHours?.start || '')}" />
          <input type="time" id="cfg-qzi-active-end" value="${esc(q.activeHours?.end || '')}" />
        </div>
        <div class="hint">窗口外不阅览动态、不消耗检查间隔；结束可早于开始表示跨午夜。</div></div>
    </div>
    <div class="field-row">
      <div class="field"><label>好友动态检查间隔（分钟）</label><input type="number" id="cfg-qzi-feed-interval" min="5" max="1440" value="${esc(q.feedIntervalMinutes ?? 60)}" /></div>
      <div class="field"><label>评论回复检查间隔（分钟）</label><input type="number" id="cfg-qzi-reply-interval" min="1" max="1440" value="${esc(q.replyIntervalMinutes ?? 5)}" /></div>
      <div class="field"><label>只处理最近（小时）</label><input type="number" id="cfg-qzi-max-age" min="1" max="720" value="${esc(q.maxAgeHours ?? 72)}" /></div>
    </div>
    <div class="field-row">
      <div class="field"><label>每次抓取动态数</label><input type="number" id="cfg-qzi-feed-count" min="1" max="50" value="${esc(q.feedFetchCount ?? 30)}" /></div>
      <div class="field"><label>检查自己的动态数</label><input type="number" id="cfg-qzi-own-count" min="1" max="30" value="${esc(q.ownPostCount ?? 10)}" /></div>
      <div class="field"><label>单批最多提交条目</label><input type="number" id="cfg-qzi-batch-items" min="1" max="50" value="${esc(q.maxBatchItems ?? 20)}" /></div>
    </div>
    <div class="checkbox-row"><input type="checkbox" id="cfg-qzi-likes" ${q.allowLikes !== false ? 'checked' : ''} />
      <label for="cfg-qzi-likes">允许自主点赞</label></div>
    <div class="checkbox-row"><input type="checkbox" id="cfg-qzi-comments" ${q.allowComments !== false ? 'checked' : ''} />
      <label for="cfg-qzi-comments">允许自主评论好友动态</label></div>
    <div class="checkbox-row"><input type="checkbox" id="cfg-qzi-replies" ${q.allowReplies !== false ? 'checked' : ''} />
      <label for="cfg-qzi-replies">允许自主回复动态评论</label></div>
    <div class="field-row">
      <div class="field"><label>每轮最多点赞</label><input type="number" id="cfg-qzi-max-likes" min="0" max="20" value="${esc(q.maxLikesPerRun ?? 3)}" /></div>
      <div class="field"><label>每轮最多评论</label><input type="number" id="cfg-qzi-max-comments" min="0" max="10" value="${esc(q.maxCommentsPerRun ?? 2)}" /></div>
      <div class="field"><label>每轮最多回复</label><input type="number" id="cfg-qzi-max-replies" min="0" max="20" value="${esc(q.maxRepliesPerRun ?? 5)}" /></div>
    </div>
    <div class="field-row">
      <div class="field"><label>评论最长字符</label><input type="number" id="cfg-qzi-comment-chars" min="5" max="200" value="${esc(q.commentMaxChars ?? 60)}" /></div>
      <div class="field"><label>回复最长字符</label><input type="number" id="cfg-qzi-reply-chars" min="5" max="200" value="${esc(q.replyMaxChars ?? 60)}" /></div>
      <div class="field"><label>写操作随机间隔（毫秒）</label>
        <div style="display:flex;gap:8px">
          <input type="number" id="cfg-qzi-delay-min" min="0" max="10000" step="100" value="${esc(q.actionDelayMinMs ?? 700)}" />
          <input type="number" id="cfg-qzi-delay-max" min="0" max="15000" step="100" value="${esc(q.actionDelayMaxMs ?? 1800)}" />
        </div></div>
      <div class="field"><label>单批最多决策轮数</label>
        <input type="number" id="cfg-qzi-decision-rounds" min="1" max="5" value="${esc(Number(q.maxDecisionRounds) > 0 ? Number(q.maxDecisionRounds) : 3)}" />
        <div class="hint">模型每次最多想几轮再决定点赞/评论；默认 3，越大越慢也越费 token。</div></div>
    </div>
    <div class="settings-actions">
      <button class="btn btn-primary btn-small" id="qzi-run-feed-btn">立即阅览好友动态</button>
      <button class="btn btn-small" id="qzi-run-reply-btn">立即检查评论回复</button>
      <span id="qzi-action-result" class="muted"></span>
    </div>
    <div id="qzone-interactions-status" class="daily-moments-status"><span class="muted">正在读取状态…</span></div>`;
}

// 由 ui/core/widgets.js 机械拆出（2026-10-01，同一次「UI 结构治理」：把混装的叶子按域归位）。
// 从 app.js 机械切出（只切不改，语句逐字节一致）；跨文件引用走 import，可变状态挂 state。

const momentStatusLabel = (record) => record?.status === 'preview' && record.decision === 'skip'
  ? '预览：决定不发布' : (MOMENT_STATUS_LABELS[record?.status] || record?.status || '-');

function renderMomentSchedule(status) {
  const slots = status.scheduleSlots || [];
  const check = status.lastScheduleCheck;
  return `${check?.reason ? `<div class="field"><label>最近调度结果</label><div>${esc(check.reason)}</div></div>` : ''}
    ${slots.length ? `<details class="moment-schedule" open><summary>随机发布计划（上海时间）</summary>
      <div class="table-wrap"><table class="usage-table"><thead><tr>
        <th>日期</th><th>时间范围</th><th>随机时间</th><th>状态</th><th>原因</th>
      </tr></thead><tbody>${slots.map((slot) => `<tr>
        <td>${esc(slot.dayKey)}</td><td>${esc(slot.windowKey)}</td>
        <td>${esc(fmtTime(slot.at))}</td><td>${esc(MOMENT_STATUS_LABELS[slot.status] || slot.status)}</td>
        <td>${esc(slot.reason || '-')}</td>
      </tr>`).join('')}</tbody></table></div>
    </details>` : ''}`;
}

/** 编辑结果提示：写进任务状态区（本页没有全局 setStatus；模块图守卫禁止跨文件全局引用）。 */
function setEditNote(text) {
  const node = document.getElementById('moment-edit-note')
    || (() => { const el = document.createElement('div'); el.id = 'moment-edit-note'; el.className = 'hint'; return el; })();
  node.textContent = text;
  const box = document.querySelector('.daily-moments-status, [id^="daily-moments"]');
  if (box && !node.isConnected) box.prepend(node);
}

async function loadDailyMomentsStatus() {
  const box = $('#daily-moments-status');
  if (!box) return;
  try {
    const status = await api('/api/daily-moments/status');
    const records = Array.isArray(status.records) ? status.records : [];
    const latest = records.find((record) => record.id === state.currentMomentId) || status.latest;
    const alreadyPublishedThatDay = records.some((record) =>
      record.id !== latest?.id
      && record.dayKey === latest?.dayKey
      && (record.publicationSource === 'manual' || !['scheduled', 'startup-catchup'].includes(record.source)
        || ['publishing', 'publish-unknown'].includes(record.status))
      && ['publishing', 'published', 'publish-unknown'].includes(record.status));
    for (const button of $$('#daily-moments-preview-btn,#daily-moments-run-btn')) button.disabled = status.running;
    const publishable = latest?.status === 'preview' && latest.decision === 'publish' && latest.content;
    // 待核对记录可能与"当前选中"不是同一条（阻断期间手动生成过预览草稿就会这样）：
    // 按钮必须跟着未决记录走，否则入口藏在旧记录里、面板上看不到，阻断却仍在。
    const unresolvedRecord = records.find((record) => record.status === 'publish-unknown');
    const blockingRecord = records.find((record) => ['publishing', 'publish-unknown'].includes(record.status));
    // 15s 状态轮询每次都把这块 innerHTML 整个重建：`<details>` 的展开态不在 HTML 里，
    // 重建即折叠 —— 正在读"内部群摘要"的人每 15 秒被收起一次。记住并恢复（2026-10-12 审查）。
    const summariesOpen = Boolean(box.querySelector('.moment-summaries')?.open);
    // 编辑态防冲：textarea 打开时轮询重画会冲掉未保存的输入 —— 记住内容与焦点，重建后恢复
    const editArea = box.querySelector('#moment-edit-area');
    const editingNow = editArea && editArea.style.display !== 'none';
    const editDraft = editingNow ? editArea.value : '';
    const editFocused = editingNow && document.activeElement === editArea;
    box.innerHTML = `
      <div class="field-row">
        <div class="field"><label>任务状态</label><div>${status.running ? '运行中' : (status.enabled ? '等待中' : '已关闭')}</div></div>
        <div class="field"><label>下次执行</label><div>${status.nextRunAt ? esc(fmtTime(status.nextRunAt)) : '-'}</div></div>
        <div class="field"><label>当前记录</label><div>${latest ? esc(`${latest.dayKey} · ${momentStatusLabel(latest)}`) : '-'}</div></div>
      </div>
      ${renderMomentSchedule(status)}
      ${blockingRecord && blockingRecord.id !== latest?.id ? `<div class="hint">有一条「${esc(momentStatusLabel(blockingRecord))}」的记录（${esc(blockingRecord.dayKey || '-')}）正在挡住所有时段的发布；下面的人工确认/核对按钮针对这条记录。</div>` : ''}
      ${latest?.content ? `<div class="field"><label>正文${publishable ? ' <button type="button" class="btn btn-small" id="moment-edit-btn">编辑</button>' : ''}</label>
        <div class="daily-moments-content" data-moment-view style="display:${editingNow ? 'none' : 'block'}">${esc(latest.content)}</div>
        ${publishable ? `<textarea id="moment-edit-area" rows="5" maxlength="2000" style="display:${editingNow ? 'block' : 'none'};width:100%">${esc(editingNow ? editDraft : (latest.content || ''))}</textarea>` : ''}</div>` : ''}
      ${latest?.reason ? `<div class="field"><label>决定理由</label><div>${esc(latest.reason)}</div></div>` : ''}
      ${latest?.error ? `<div class="moment-error" role="alert">${esc(latest.error)}</div>` : ''}
      ${latest?.tid ? `<div class="field"><label>说说 ID</label><code>${esc(latest.tid)}</code></div>` : ''}
      ${latest?.imageErrors?.length ? `<div class="moment-error">${latest.imageErrors.map(esc).join('<br>')}</div>` : ''}
      <div class="settings-actions">
        ${publishable ? `<button type="button" class="btn btn-primary btn-small" id="moment-publish-draft" ${status.running ? 'disabled' : ''}>发布这份草稿</button>` : ''}
        ${unresolvedRecord ? `<button type="button" class="btn btn-small" id="moment-reconcile" ${status.running ? 'disabled' : ''}>核对空间发布结果</button>
        <button type="button" class="btn btn-small" id="moment-resolve-missed" ${status.running ? 'disabled' : ''}>人工确认未发出</button>
        <button type="button" class="btn btn-small" id="moment-resolve-sent" ${status.running ? 'disabled' : ''}>人工确认已发出</button>` : ''}
      </div>
      ${latest?.groupSummaries?.length ? `<details class="moment-summaries"><summary>内部群摘要（${latest.groupSummaries.length}）</summary>
        ${latest.groupSummaries.map((group) => `<div class="field"><label>${esc(group.groupName || group.chatKey)}</label><div>${esc(group.summary)}</div></div>`).join('')}
      </details>` : ''}
      ${records.length ? `<div class="table-wrap"><table class="usage-table">
        <thead><tr><th>日期</th><th>摘要</th><th>来源</th><th>状态</th><th>时间</th><th></th></tr></thead>
        <tbody>${records.slice(0, 7).map((record) => `<tr>
          <td>${esc(record.dayKey || '-')}</td>
          <td class="moment-summary-cell">${record.content ? esc(String(record.content).replace(/\s+/g, ' ').slice(0, 32)) + (String(record.content).length > 32 ? '…' : '') : '<span class="pd-write-note">（无正文）</span>'}</td>
          <td>${record.publicationSource !== 'manual' && ['scheduled', 'startup-catchup'].includes(record.source) ? '定时' : '手动'}</td>
          <td>${esc(momentStatusLabel(record))}</td>
          <td>${record.endedAt || record.startedAt ? esc(fmtTime(record.endedAt || record.startedAt)) : '-'}</td>
          <td><button type="button" class="btn btn-small" data-moment-select="${esc(record.id)}">查看</button></td>
        </tr>`).join('')}</tbody>
      </table></div>` : ''}`;
    if (summariesOpen) {
      const details = box.querySelector('.moment-summaries');
      if (details) details.open = true;
    }
    if (editingNow) {
      const btn = box.querySelector('#moment-edit-btn');
      if (btn) btn.textContent = '取消编辑';
      const area = box.querySelector('#moment-edit-area');
      if (area && editFocused) area.focus();
    }
    $$('[data-moment-select]', box).forEach((button) => button.addEventListener('click', () => {
      state.currentMomentId = button.dataset.momentSelect;
      loadDailyMomentsStatus();
    }));
    const recordAction = async (action, targetId) => {
      if (action === 'publish') {
        const visibility = $('#cfg-moments-visibility')?.selectedOptions?.[0]?.textContent || '当前可见范围';
        const duplicateWarning = alreadyPublishedThatDay
          ? '\n\n今天已有发布记录；继续会再发布一条动态。'
          : '';
        if (!await askForConfirmation(`确认发布这份草稿？（${visibility}）${duplicateWarning}\n\n${String(latest.content).slice(0, 180)}`)) return;
      }
      const hint = $('#daily-moments-action-result');
      const buttons = $$('#daily-moments-preview-btn,#daily-moments-run-btn,#moment-publish-draft,#moment-reconcile,#moment-resolve-missed,#moment-resolve-sent');
      buttons.forEach((button) => { button.disabled = true; });
      if (hint) hint.textContent = action === 'publish' ? '发布中…' : '核对中…';
      try {
        if (action === 'publish') await saveConfig({ quiet: true });
        const result = await api(`/api/daily-moments/records/${targetId || latest.id}/${action}`, {
          method: 'POST',
          body: JSON.stringify({
            confirm: action === 'publish',
            force: action === 'publish',
            confirmDuplicateRisk: action === 'publish'
          })
        });
        state.currentMomentId = result.record?.id || targetId || latest.id;
        if (hint) hint.textContent = result.matched === false
          ? '近期列表未找到，仍需人工核对；未重发'
          : `${result.alreadyAttempted ? '未重复发布：' : ''}${momentStatusLabel(result.record)}`;
      } catch (error) {
        if (hint) hint.textContent = error.message;
      } finally {
        buttons.forEach((button) => { button.disabled = false; });
        await loadDailyMomentsStatus();
      }
    };
    $('#moment-publish-draft')?.addEventListener('click', () => recordAction('publish'));
    // 编辑草稿：切换到 textarea，保存走 /edit；成功后刷新状态面板
    $('#moment-edit-btn')?.addEventListener('click', () => {
      const area = $('#moment-edit-area');
      const view = box.querySelector('[data-moment-view]');
      if (!area || !view) return;
      const editing = area.style.display !== 'none';
      area.style.display = editing ? 'none' : 'block';
      view.style.display = editing ? 'block' : 'none';
      $('#moment-edit-btn').textContent = editing ? '编辑' : '取消编辑';
      if (!editing) area.focus();
    });
    $('#moment-edit-area')?.addEventListener('change', async (event) => {
      const content = String(event.target.value || '').trim();
      if (!content || content === latest?.content) return;
      try {
        await api('/api/daily-moments/records/' + encodeURIComponent(latest.id) + '/edit', {
          method: 'POST', body: JSON.stringify({ content })
        });
        setEditNote('草稿已修改（记得发布前再看一眼）');
        await loadDailyMomentsStatus();
      } catch (error) {
        setEditNote(`保存失败：${error?.message || error}`);
      }
    });
    $('#moment-reconcile')?.addEventListener('click', () => recordAction('reconcile', unresolvedRecord?.id));
    // 自动核对（reconcile）在空间里找不到那条说说时，记录会一直停在待核对并挡住所有
    // 时段的发布；这两个按钮是人工终局：确认未发出（解除阻断）或确认已发出（保持阻断）。
    const resolveAction = async (result, targetId) => {
      const warning = result === 'missed'
        ? '确认这条说说【没有发出去】？确认后解除待核对状态，当天可以重新发布；若它实际已发出，可能造成重复发布。'
        : '确认这条说说【已经发出】？确认后按已发布处理，不会再为这条重发。';
      if (!await askForConfirmation(warning)) return;
      const hint = $('#daily-moments-action-result');
      const buttons = $$('#daily-moments-preview-btn,#daily-moments-run-btn,#moment-publish-draft,#moment-reconcile,#moment-resolve-missed,#moment-resolve-sent');
      buttons.forEach((button) => { button.disabled = true; });
      if (hint) hint.textContent = '记录人工核对结果…';
      try {
        const res = await api(`/api/daily-moments/records/${targetId || latest.id}/resolve`, {
          method: 'POST',
          body: JSON.stringify({ confirm: true, result })
        });
        if (hint) hint.textContent = `已记录：${momentStatusLabel(res.record)}`;
      } catch (error) {
        if (hint) hint.textContent = `人工核对失败：${error.message}`;
      } finally {
        buttons.forEach((button) => { button.disabled = false; });
        await loadDailyMomentsStatus();
      }
    };
    $('#moment-resolve-missed')?.addEventListener('click', () => resolveAction('missed', unresolvedRecord?.id));
    $('#moment-resolve-sent')?.addEventListener('click', () => resolveAction('sent', unresolvedRecord?.id));
  } catch (error) {
    box.innerHTML = `<span class="muted">状态读取失败：${esc(error.message)}</span>`;
  }
}

function renderQzoneRunDetails(record) {
  const details = Array.isArray(record.details) ? record.details : [];
  if (!details.length) return '';
  return `<tr class="qzone-run-detail-row"><td colspan="7">
    <div class="qzone-run-details">${details.map((detail) => {
      const post = detail.post || {};
      const operations = (detail.operations || [])
        .map((operation) => QZONE_ACTION_LABELS[operation.type] || operation.type)
        .join('、');
      return `<div class="qzone-run-detail">
        <strong>对应动态 · ${esc(post.author || '好友')}</strong>
        <div>${esc(post.content || '（无正文）')}</div>
        ${detail.comment ? `<small>收到 ${esc(detail.comment.author || '好友')}：${esc(detail.comment.content || '')}</small>` : ''}
        ${detail.response ? `<small>${detail.kind === 'reply' ? '回复' : '评论'}：${esc(detail.response)}</small>` : ''}
        <small>操作：${esc(operations || detail.decision || '-')} · ${esc(detail.reason || '未记录理由')}</small>
      </div>`;
    }).join('')}</div>
  </td></tr>`;
}

async function loadQzoneInteractionStatus() {
  const box = $('#qzone-interactions-status');
  if (!box) return;
  try {
    const status = await api('/api/qzone-interactions/status');
    const records = Array.isArray(status.records) ? status.records : [];
    const latest = records[0];
    // 好友动态抓取失败不再让整轮失败：原因记在 feedError 上，这里照样把它显示出来
    const runAlert = latest?.error || (latest?.feedError ? `好友动态未取到：${latest.feedError}` : '');
    for (const button of $$('#qzi-run-feed-btn,#qzi-run-reply-btn')) {
      button.disabled = status.running;
    }
    box.innerHTML = `
      <div class="field-row">
        <div class="field"><label>任务状态</label><div>${status.running ? '运行中' : (status.enabled ? '等待中' : '已关闭')}</div></div>
        <div class="field"><label>下次检查</label><div>${status.nextRunAt ? esc(fmtTime(status.nextRunAt)) : '-'}</div></div>
        <div class="field"><label>未阅览动态</label><div>${Number(status.unreadFeeds) || 0}</div></div>
        <div class="field"><label>待决定回复</label><div>${Number(status.unreadReplies) || 0}</div></div>
        <div class="field"><label>结果待核对</label><div>${Number(status.uncertain) || 0}</div></div>
      </div>
      <div class="field-row">
        <div class="field"><label>上次好友动态检查</label><div>${status.lastFeedPollAt ? esc(fmtTime(status.lastFeedPollAt)) : '-'}</div></div>
        <div class="field"><label>上次评论检查</label><div>${status.lastReplyPollAt ? esc(fmtTime(status.lastReplyPollAt)) : '-'}</div></div>
      </div>
      ${runAlert ? `<div class="moment-error" role="alert">${esc(runAlert)}</div>` : ''}
      ${records.length ? `<div class="table-wrap"><table class="usage-table">
        <thead><tr><th>时间</th><th>类型</th><th>状态</th><th>动态</th><th>回复</th><th>写操作</th><th>延后</th></tr></thead>
        <tbody>${records.slice(0, 10).map((record) => `
          <tr>
            <td>${record.startedAt ? esc(fmtTime(record.startedAt)) : '-'}</td>
            <td>${esc(record.kind || '-')}</td>
            <td>${esc(QZONE_RUN_LABELS[record.status] || record.status || '-')}</td>
            <td>${Number(record.selectedFeeds) || 0}</td>
            <td>${Number(record.selectedReplies) || 0}</td>
            <td>${Array.isArray(record.actions) ? record.actions.length : 0}</td>
            <td>${(Number(record.deferredFeeds) || 0) + (Number(record.deferredReplies) || 0)}</td>
          </tr>
          ${renderQzoneRunDetails(record)}`).join('')}</tbody>
      </table></div>` : ''}`;
  } catch (error) {
    box.innerHTML = `<span class="muted">状态读取失败：${esc(error.message)}</span>`;
  }
}


/**
 * 「管理员早报」立即试跑按钮。放在本页模块里，避免 settings-bind.js 继续膨胀
 * （它有 max-lines 约束）；settings-bind 的跨页控件统一调这个函数。
 */
function bindAdminBriefingRunButton() {
  const button = $('#briefing-run-btn');
  if (!button || button.dataset.bound) return;
  button.dataset.bound = '1';
  button.addEventListener('click', async () => {
    const out = $('#briefing-run-result');
    if (!await askForConfirmation('立即试跑管理员早报？会给管理员发一条私聊消息，重复点击可能重复发送。')) return;
    if (out) out.textContent = '生成中…（先保存设置再试跑）';
    try {
      const r = await api('/api/admin-briefing/run', { method: 'POST', body: JSON.stringify({ confirm: true }) });
      const skipped = {
        'no-admin': '未配置管理员 QQ（设置 → 管理员）',
        'no-groups': '没有可运行的白名单群',
        'too-few': '消息太少，本次跳过',
        'already-running': '正在跑，稍等',
        blocked: `当前不可运行：${r.error || ''}`
      };
      if (out) out.textContent = skipped[r.skipped] || JSON.stringify(r).slice(0, 220);
    } catch (e) {
      if (out) out.textContent = `失败：${e.message}`;
    }
  });
}

export {
  bindAdminBriefingRunButton, cancelLivingMemoryGraduation, launchExperimentalFeature, loadDailyMomentsStatus, loadGroupGameView, loadQzoneInteractionStatus,
  loadRemindersView, momentStatusLabel, renderDailyMomentsSection, renderExperimentalSettingsSectionImpl,
  renderGroupGameSection, renderMomentWindowRow, renderQzoneInteractionSection,
  renderRemindersSection
};
