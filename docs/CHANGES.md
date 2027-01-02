# 改动清单（CHANGES）

本项目的开发起点是 revision `8dca708`（衍生关系见 NOTICE），之后叠加的改动集中在五块：**对话行为、发送链路健壮性、贴纸系统、主动发言、运维**。

这些改动当初是逐条以"补丁脚本"的形式打到部署机上的（脚本头部注释记录了当时的复现现象、失败模式与实测数字），后来沉淀进源码。下表"原补丁脚本"列即对应脚本名；没有对应脚本的是直接改源码/配置，标为「本仓库新增」。源码侧 diff 约 1.2 万行（含整文件重排），UI 侧只有两个小改动。

## 总表

- **2027-01-02 AI API（aiapi.network）渠道预设**：`src/core/provider-presets.js`、`ui/core/constants.js`。
  失败模式：该地址在表外，选「关闭」只会发历史默认的 `thinking.type`，也没有档位可选 →
  现行做法：新增预设，档位按 `reasoning_effort` 发送；`none` 不保证关得掉，标为近似关闭。默认渠道不变。

- **2026-11-25 主动发言按群覆盖**：新增 `proactive.perGroup`，可为单个群覆盖全局「允许群聊主动发言」；
  缺键或非布尔值回落全局，不配置时行为不变。控制台「主动开话题」新增按群覆盖编辑器，保存映射与运行期
  候选过滤共用同一口径；同时合入 life-feed 排除词修复与 group-game 测试临时目录回收。

- **2026-11-23 六项功能补齐**：
  - 模型替换链闭环：逐项目标体检（含 TTS 音色解析）、整链检查（可直接检查未保存草稿）、
    重置进度、最近 20 次切换历史；后台自动切换会在设置页提示。
  - 后台任务模型：记忆提炼、旧版记忆整理、群日报、管理员早报、每日动态、空间互动可分别选择
    提供商和模型；主聊天模型、替换链和兜底模型不受影响，跨服务商不继承主渠道高级请求参数。
  - 群主命令新增「帮助」「今日用量」「预算」「待处理/待核对」「记忆概览」；仍是只读、默认关闭。
  - 自主节奏可观测：会话详情显示下次唤醒时间与最近跳过原因（预算/暂停/并发/模型/模式）；
    「主动唤醒」可直接立即运行一次。
  - 撤回通知早于消息到达时先登记，消息落库后立即补标；最近决策记录支持按消息 id / 原因过滤。
  - 长期记忆支持置顶、人工“有用/没用”反馈、查重合并；这些信号会参与召回排序，编辑记忆不丢标记。
  - 同轮复审修复：思考探测不再把主渠道 `extraBody`/`thinkingParams` 发往任意地址并加令牌守卫；
    后台任务模型不再回退顶层遗留 Key；手动换主渠道/新增提供商时剥离旧渠道高级请求头；paced 唤醒
    并发满时不再退化成普通唤醒；撤回同步会清理长期记忆待提炼批次和来源回合；记忆合并串行化并拒绝
    跨会话/超限合并；每日动态与空间互动按真实模型厂商标记成本与功能。

- **2026-11-19 全面审查修复**：修复跨 provider 测试/拉模型时回退当前主 Key 的凭据泄露；控制台
  `Base URL` 修改不再被主保存按钮静默丢弃；备份包含 `plugin-secrets/.key`，控制台备份校验改为真实
  drill（config + SQLite）；设置 token 后本机回环不能再绕过令牌读密钥/卸载 ASR；安全 URL 检查拦截
  `localhost.`/`*.internal.` 末尾点绕过；`resolveHeld` 不再删除在途 `sending`；paced 唤醒被预算/暂停
  拦截后会重新排程；跨 host 替换/兜底剥离旧渠道 `extraBody`；插件 start/stop 竞态、MCP 空令牌门禁、
  长期记忆删除与向量写回竞态、平台配额异步回填覆盖用户输入等修复。

- **2026-11-18 平台能力：send_face 独立门控（Issue #114）**：新增 `platform.faceWrites`（默认开），
  关闭后 `send_face` 从模型工具表摘除、提示词改为直接用 emoji；支持 `platform.perGroup` 按群覆盖，
  与其它平台门控一致。`send_message` / `send_sticker` 不受影响。

- **2026-11-15 模型替换链与控制台补齐**：
  - 合入模型替换链：聊天、语音转文字、TTS、图片生成四条独立队列，402/403/额度耗尽 429 可按链切换；
    队列不存密钥，目标凭据由服务端解析；关闭时行为不变。设置 → 模型 API 可按链启用、选择目标、独立保存规则。
  - 修复：`ops scan --strict` 的解构回调误报、docs 索引、旧配置无归属单槽媒体 Key 的兼容，以及插件 ASR
    失败路径被 `TypeError` 掩盖的问题；旧 Key 只在当前同一地址/厂商沿用，换主机仍拒绝。
  - 控制台会话详情新增“最近决策记录”（`/api/chats/decisions`，最近 10 条），不再只看最后一条。
  - 模型 API 页新增“扫描图片能力”：确认后按当前服务商与当前模型触发 `/api/vision/scan`（仅 1 次探测），
    扫描结果回填当前模型提示；此前后端已有扫描接口，但控制台没有入口。

- **2026-11-14 第二阶段：群内只读命令、记忆解释与成本拆分**：
  - 群内全局管理员可用「状态」「行为卡」「最近决策」「结束游戏」四个固定命令；默认关闭，
    可在「设置 → 群管理」按群开启。命令不经过模型、不进长期记忆、也不投给插件观察者；
    同意/拒绝/确认码仍必须私聊，避免审批短码暴露到群里。
  - 长期记忆召回测试新增证据/语义/关键词/RRF/新近分解释、来源回合摘要和“最近实际召回”；
    记忆详情可对某个参与者一键“忘掉本会话全部记忆”，写审计，且只影响当前 scope。
  - 用量页新增「今日按功能」成本拆分（聊天 / 记忆提炼 / 记忆整理 / 群日报 / 管理员早报 / 其他后台），
    数据写入 `usage-today.json.byFeature`；不会回改历史会话价格。

- **2026-11-14 连发整合、撤回同步与决策解释**：
  - 同一发送者在同一批里的连续消息按一段完整表达理解；提示词给固定说明并要求统一回应一次，
    不再逐条对应回复。群聊 @/引用/拍一拍新增 `burstMergeDelayMs`（默认 1200ms）合并窗口，
    私聊仍保持 300ms 快速首响；`conversation.burstMergeEnabled` 可在控制台关闭同人连发合并。
  - 入站 `group_recall` / `friend_recall` 现在会同步本地存档：待处理消息标已读、不再唤醒模型；
    正文改为 `[消息已撤回]` 并清空媒体/引用；控制台当前会话强制刷新旧行。
    `conversation.recallSyncEnabled` 可在控制台关闭撤回同步，保留原始存档。
  - 回复决策会写入 `data/decision-log.json`（每会话最近 20 条），控制台会话页可看到命中原因、
    档位、概率、预算、待处理条数与连发合并情况；会话详情补充档位/上下文/预算停止/记忆召回。
  - 新增配置项 `burstMergeDelayMs`；设置 → 会话 → 高级可调 0–2000ms。

- **2026-11-12 主动禁言（实验）**：模型可以对本轮真正冒犯它的群友做短时禁言，但仅限当前群、普通成员、
  本轮触发者；群主/管理员/主人/机器人自己不可动。默认关闭并默认 dry-run，控制台「对话与人格 → 主动禁言」
  可调单次最长、同人冷却、每群每日次数；越界拒绝而不是截断，冷却/次数落盘，重启不重置。
  调用走副作用账本；结果未知时按“可能已生效”记录并阻止重复操作。

- **发送链接保真**：Markdown 清理可能把 HTTP(S) 地址中的下划线、星号和删除线字符当成格式删除
  → 先保护地址再清理正文格式，保留代码与链接外层格式的既有行为；气泡整形不再重复保护已含
  URL 占位符的括号，避免向协议端发送占位符。地址不做规范化，也不触发额外网络请求。

- **2026-11-10 审查修复**：
  - 安全：`networkIsolation` / `permissionIsolation` 现在是硬要求，优先于同时保存的
    `sandbox.mode: 'off'` / `network: 'host'`；旧实现会把「网络隔离」勾选框静默绕过成
    未沙箱进程。健康检查也不再让 `mode: 'off'` 豁免这两个开关。
  - 可靠性：MCP 连续 3 次调用超时后杀掉卡死子进程，交给现有有界自动重启；意外退出也会
    清理 docker cidfile/容器和 bwrap 临时 HOME，不再留下孤儿资源。
  - 可靠性：群游戏阶段播报按队列顺序重试，后一条不抢跑；局删除后排队中的旧公告不再补发。
  - 隐私：长期记忆的最近上下文过滤 `game-secret`，避免群游戏身份/词语进入 embedding 查询。

- **2026-11-07 控制台补齐设置入口**：
  - 动态互动新增活跃时段（开始/结束，支持跨午夜，留空 = 全天）；此前只能在 `config.json` 手改。
  - 群日报新增最长字符、见闻新增同 UP/标签冷却天数、记忆整理新增会话交接有效期与注入上限。
  - MCP 新增「额外可写目录」JSON 输入；保存时保留已有的 `sandbox.writablePaths` / `sandbox.kind`
    （旧实现硬编码 `writablePaths: []`，一次保存就会清掉手配的 bwrap 可写目录）。
  - 技能页在全局未启用但存在按会话覆盖时明确提示「覆盖不会生效」，避免配置了却以为已开启。
  - `config-ui-coverage` 增加这些入口的稳定 id / 保存 selector 锚点，并单独钉住 MCP 不再清空 sandbox 字段。
  - 修复设置页标签换行导致同一行控件顶边错位（每日动态「指定好友 QQ」、聊天设置「批次间隔 / 直接互动 / 留档压缩」、
    群游戏「讨论 / 报名时长」）；新增 Playwright 用例在 800 / 1280 宽度扫描全部设置分区，控件顶边差 >2px 直接失败。

- **网页正文读取**：原始 HTML 的前 2 万字符可能被脚本、样式和导航占满，文章正文尚未出现就被截掉
  → `web_fetch` 在 512 KiB 抓取预算内提取静态正文，再按 2 万字符输出；保留代码、表格和正文链接，
  纯文本/JSON/XML 继续原样读取，抓取截断和输出截断均如实标记；空页面与 HTTP 错误页给出说明。

- **2026-11-06 可靠性与安全加固批次**：
  - 可靠性：群游戏非终局播报（公开/私聊/结束）接入持久化投递队列与效果账本 —— 公开播报
    确定失败按 20s→10min 退避重试，结果未知不重发；私聊提示只记账不重试；队列 TTL 15 分钟、
    每群上限 50 条，重启后继续投递。
  - 可靠性：`app.stop()` 改为四阶段收尾 —— 先停调度器，再并行 drain 群游戏/日报/早报/每日动态/
    QQ 空间/生活流/身份库，然后停插件与 MCP、中止对话 run，最后 drain 发送队列再关库；
    每个 manager 都有超时上限，单个卡死不会拖垮退出。
  - 一致性：长期记忆删除改为同一事务内只删除"没有任何其他卡片引用"的 turns；控制台保存/重载
    配置串行化并增加配置代次，await 后的副作用不会再用旧快照覆盖新配置。
  - 一致性：删除人物资产时同事务取消待批好友请求与待评审机会，并加墓碑守卫 —— 新入站请求、
    friend_add 事件、启动重排都不能把人重新加回私聊白名单；已有 `allow.private` 保留。
  - 安全：MCP 隔离按命令分派 —— docker 不再套 CLI netns（强制 `--network none`、只读根、
    `cap-drop=ALL`、`no-new-privileges`，拒绝 privileged/挂载/docker.sock）；`npx`/`uvx` 在 Linux
    上用 bubblewrap；新增 `sandbox.mode/network/writablePaths` 与 `allowUnsandboxed` 信任门禁，
    状态卡与巡检展示实际隔离面。
  - 一致性：插件写操作改为持久化 journal —— 准入时一次落盘扣批准与配额，结算时一次落盘退款
    与审计；启动把崩溃前未结算的写标为 unknown（不自动退款/重试），控制台可人工核对；
    待批批准按 `sourcePendingId` 幂等，卸载会归档 unknown。

- **长期记忆采集与混合召回（PR #100）**：
  - 采集：新增 `captureAllMessages`，不依赖机器人是否回复；重连/启动补拉的历史（backlog）
    不参与被动采集，静默时段的实时消息仍会采集；关闭自动提炼时入口、队列、flush 三层都停。
  - 结构：卡片新增 topics/keyFacts/participants/sentiment；内容变更写 `memory_versions`
    快照，每张卡只保留最近 20 版。
  - 检索：词法与向量按 RRF 融合，`rrfK` 可调；可补入最近 72 小时活跃记忆
    （`recentMemoryCount`）；向量不可用时保留词法结果。
  - 保留期：`turnRetentionDays=0` 表示永久保留来源回合，同时关闭 5,000 条整库上限
    （显式 opt-in，库会随时间增长）；控制台补齐对应控件。

- **B 站搜索取消后仍等待签名请求并尝试无签名降级 → 签名准备与搜索共用本轮取消信号**：
  已取消时不启动请求，签名响应返回后重新检查取消状态；取消不写入签名缓存或继续降级，
  普通签名故障仍可无签名搜索，已成功的缓存及其他并发查询保持独立。

- **人物记忆检索候选范围**：全局 FTS 前 240 条再过滤人物/来源，会让指定人物或当前会话的已有记录
  被其他匹配记录挤掉 → 在候选截断前应用人物与可见来源条件，返回前仍逐条校验可见性；
  保留候选上限、全局索引及评分公式，不改记忆正文或默认配置。

- **2026-11-05 第二轮复核（续）**：
  - 可靠性：MCP server 意外退出或启动失败后按 2s→60s 指数退避自动重启（默认最多 8 次），
    成功后重新拉取工具并挂载；主动 `stop()`/重载不会触发重启，重试耗尽后在控制台状态里
    给出“请重载 MCP”的可读提示。状态新增 `restarting`/`restartAttempts`。
  - 运维：健康检查新增 systemd 定时器漂移项 —— 已用定时器部署的机器在升级后缺少
    `backup-drill`/`process-guard`/`qq-agent-health`/`audit-prune` 时直接报红并提示
    `node src/ops.js install-timers --confirm`（此前只有文档提醒，线上确实漏装过）。
  - 运维：CLI `plugins uninstall` 与控制台同口径，始终清理授权与凭据、从 `enabledIds`
    和动作开关中移除；`--purge-data` 才连插件数据与 `settings` 一起删，避免重装同 id
    继承旧批准。
  - 运维：健康检查的磁盘项除“剩余 <1GB”外新增“已用 >85%”阈值（40G 盘约 6G 余量即报警），
    避免等盘快满才发现；每日保留期调度新增 SQLite `wal_checkpoint(TRUNCATE)` + `optimize`。
  - 运维：备份/恢复新增数据目录同级的 `.maintenance.lock`（死 pid/超时锁可接管）与
    SIGINT/SIGTERM/SIGHUP 守卫，Ctrl+C 不再跳过 finally 把服务留在停止状态；备份文件名
    加随机后缀，同秒并发不再撞名。
  - 安全：MCP server 新增 `networkIsolation: true` 选项（Linux `unshare --net`，本机不支持时
    启动失败而不是静默联网）；控制台“安装文件”升级在权限面变化时补做清批准/关写开关。
  - 安全：MCP 新增 `permissionIsolation`（Node 权限模型，只读入口目录，禁止写/子进程/Worker；
    只对 `command=node` 生效，npx/docker 与白名单覆盖数据目录时 fail-closed）与 `memoryMb`
    堆上限；隔离模式剥掉 `NODE_OPTIONS`/`LD_PRELOAD` 等启动注入变量。控制台 MCP 表单与状态同步。
  - 运维：unknown 外发支持按会话/年龄筛选、全选、批量核对与导出 JSON，批量按行写审计；
    新增 `outbox.unknownAutoReleaseDays`（默认 0，整段会话安静超过 N 天时按已发送留痕释放）。
  - 运维：控制台“安装文件/URL”遇到同 id 升级的 `E_UPGRADE_CONFIRM` 会展示权限 diff，
    确认后带 `expectedDiffHash` 重试（与索引升级、插件批量升级同一口径）。
  - 观测：`/api/metrics` 与控制台“运行指标”新增 unknown 数量/最老年龄、MCP 重启中与累计重试、
    磁盘已用比例；Prometheus 输出同步新增 `qqagent_outbox_unknown*`、`qqagent_mcp_*`、
    `qqagent_disk_used_ratio`。
  - CI：`npm run test:coverage` 从“只出数”改为门槛（line 67% / branch 69% / funcs 72%，
    基线 68.15/70.06/73.58），每个 release 只许上调。
  - 联网搜索：`web_search` 把本轮 `AbortSignal` 传进所有 provider 与聚合/梗补充链，
    停止/超时后不再让底层请求空跑 60–75s。

- **2026-11-04 第二轮全项目审查修复**：
  - 可靠性：`finishSend` 记账失败留在 `sending` 的 outbox 行不再只能等重启 —— 5 秒回收循环
    把超过 `runTimeoutMs + 60s` 的行降级为 `unknown`，进入人工核对清单（unknown 仍按设计
    不自动重发，但运维不必等到重启才能看到并核对）；
    因全局并发已满而 3 秒重试时不再创建/丢弃等待会话，消除每个被阻塞会话每 3 秒一次的落盘抖动；
    事件流写失败时关闭 socket，不再留下半开连接。
  - 安全：控制台没有 `server.token` 且本机无法隔离插件网络时拒绝加载插件（loopback 免鉴权
    不能被插件子进程用来读明文 Key/轮换令牌/写 MCP 命令）；插件能力调用对
    storage/secrets/quota/approval 也加宽桶限频（这些同步读盘+解密，原来完全不限）。
  - 提示词：transcript 行统一折叠换行，群友不能再靠 `\n` 伪造下一条发言或 `[管理员]` 段头。
  - 插件：`media.merge` / `media.frames` 写盘后复核 `diskMb`，超限删掉产物并报
    `E_DISK_QUOTA`（原来只看单个输入，反复 merge/抽帧可绕过配额）。
  - 入站：拍一拍/贴表情按事件签名做进程内去重，协议端重放不再落两条并重复唤醒。
  - 运维/CI：`install-timers` 不会被升级自动重跑，文档明确要求已有安装升级后手动补跑
    （线上缺失的 `backup-drill` 即由此产生）；CI 在 main 上增加 `release-check`；
    修正 OPS 演练命令、LINUX 的 sudo 范围与 KNOWN-ISSUES 的已修复条目。

- **2026-11-04 控制台补齐“已实现但只能改配置”的设置入口**：
  - 白名单页新增 `deny.groups` / `deny.private` 编辑（优先于 allow；控件缺失的旧页面仍不覆盖存量）；
  - 聊天设置新增模型失败兜底开关/冷却、请求超时与整轮超时、上下文分层、补话延迟/冷却、
    拟人化作息/气泡/动作冷却、每会话表情收藏上限、直接互动与攒批窗口；
  - 语音/生图新增 ASR 与 TTS 的每会话双闸、TTS 全局闸门、生图返回格式/超时；
  - 长期记忆新增“自动提炼”开关与空闲提炼间隔；QQ 空间新增指定好友可见/不可见（16/128 + targetUins）；
  - 消息类型新增入站富化预算，OneBot 新增补课拉取条数，搜索新增展示条数/DeepSeek 正文/Tavily 深度，
    空间互动新增决策轮数，见闻新增 RSS 单次抓取量；
  - 控制页新增“立即压缩留档”；新增 `test/config-ui-coverage.test.mjs`，默认配置出现新键但控制台
    没有入口时会直接红。

- **2026-11-04 全项目审查（非仅 diff）修复一批跨域 P1/P2**：
  - 安全：MCP Registry 的 npm `identifier`/`version` 拒绝选项与范围注入（`--package=evil` 不能被当成包名）；
    OneBot 每次重连重新拉 `get_login_info`，并用事件里的 `self_id` 兜底，换号后不再拿旧账号执行
    Qzone/日报的待办；数据目录被实例占用时 CLI 插件卸载直接拒绝；备份生成后按恢复侧类型校验，
    数据目录内有符号/硬链接就中止，避免留下恢复侧必拒绝的归档。
  - 行为：paced 唤醒把 `paced` 传给工具，`life_feed_next`/`share_bilibili` 不再把自主节奏当人工；
    预算 block 时 paced 也不再往群里发“额度用完”；`friend_add` 自动白名单只补 allow，不清
    管理员手写的 `deny.private`；入站引用只接受当前会话的 message id，别群原文不会被复制进
    本群历史；Qzone 评论/点赞在动作间隔结束后才落 `acting`，等待中被硬杀不会误判成 unknown；
    启动时收口上一条命遗留的 leased run，硬崩重启不再让会话卡到租约过期。
  - UI：390px 下“调用明细”弹窗不再被 380px 最小宽度撑出屏幕；离开插件页/返回目录/打开另一个
    插件时停止扫码轮询，且 start 请求在途期间离开也不会重新起轮询。
  - 运维/CI：默认回环安装的栈能通过自己的 `check-stack-update` 预检；已有栈显式 `--publish/
    --loopback` 才改控制台绑定；回滚已失败时不再启动混合代码，启动后确认 `is-active`；root 安装
    默认只用临时 docker 补充组完成安装，不永久加组，并拒绝 symlink 的 `src`；backup 与 drill
    定时器使用同一个 `QQ_AGENT_BACKUP_KEY_FILE`；`--include-stack-creds` 从部署路径取
    `snowluma/.env`；Docker verify 安装 ffmpeg；release 回归走 `test-suite` 包装器；
    README/LINUX/AGENTS/OPS 更新 docker 组 opt-in、五个定时器与压缩已知问题；补 MCP 超大 schema、
    换号重连、跨群引用、Qzone 时序、备份链接、启动租约等回归。

- **发版前复核补强**：备份演练对缺失/损坏的 `messages.sqlite` 及 `integrity_check` 失败不再
  “跳过”后报成功；补历史/静默段的 deferred 消息放行后不再触发 wake；自动更新器跑测试时与
  CI 使用同一套离线/并发环境；`manage.sh stop/start/restart/logs` 不再因 `config.json` 损坏
  而无法执行；GIF/ffmpeg 用例改为显式 skip，不再把未执行算通过；Docker/Release 补真实
  Chromium 与 Windows 门禁；README 同步留档压缩/预算与已知问题口径。

- **模型把群名片/备注当 `targetUserId` 传给 `send_poke`（工具说明写了"必须传 QQ"仍屡次发生），拍一拍直接失败 →
  非数字目标按名字反查当前会话成员**：当前群名片或备注（`displayNameOf`）精确命中优先，其次群名片前缀
  （至少 2 个字，单个 emoji 按 1 个字计）；只认唯一命中，重名或前缀歧义报错并列出候选 QQ
  （最多 10 个，避免灌满上下文），
  对不上时给最多 3 条「是不是想找」建议。历史群名片也参与唯一性判断，改名后旧名字撞到别人会报歧义，
  不会静默拍最新同名的另一个人。`@` 前缀会先剥离再判断，`@ 0`/`@ 🦌` 不能借空格绕过单字门槛；
  `@QQ` 与前导零 QQ 归一化后走数字路径。纯数字（含占位 `0`）仍走原数字校验，从未发言的 QQ 照旧拒绝。

- **聚合搜索删除整个 URL query 去重，导致 `?id=one` 与 `?id=two` 这类不同页面被误合并
  → 去重键保留可能决定页面身份的 query 参数**：参数顺序与普通锚点不产生重复；只忽略
  `utm_*` 等明确 tracking 参数，`#/`、`#!`、`#?` 等 hash 路由仍参与身份判断。返回给模型的 URL、
  标题、摘要、来源优先级和各源条数限制保持不变。

- **QQ 分享卡片保留 B 站链接后，插件只读工具仍把完整 URL 当 BVID，详情接口返回参数错误 →
  只读视频入口统一接受 BV 号、av 号、`bilibili.com/video/...` 与 `b23.tv` 短链**：
  完整视频链接在本地提取视频号；不透明短链经宿主 HTTP 安全跟随，并从最终页 canonical
  再次校验 B 站视频地址。写操作继续只收裸号，保持对象级批准目标明确。
  复核补强：canonical 按精确属性名读取（不会把 `data-href`/`data-rel` 当属性），支持相对与
  协议相对地址；压缩响应被体积上限截断时按前缀尽力解压；`video`/`danmaku` 显式 30 秒超时。
- **MCP Registry 导入链的 runner/env/OCI 口径不一致 → 只允许 npx、env 拦截代理与 TLS 降级变量、
  OCI 无 tag 时用 version 钉住或拒绝**：`runtimeHint` 不再把非 npx 运行器喂 `-y pkg@version`；
  `*_PROXY`、`NODE_TLS_REJECT_UNAUTHORIZED`、`NODE_EXTRA_CA_CERTS` 等不进入子进程；OCI 引用
  以 `-` 开头或没有可钉版本时拒绝导入。
- **2026-11-03 全项目审查（非仅 diff）修复一批跨域 P1/P2**：
  - LLM：选了目录 provider 但没有该家 Key 时不再回退顶层 `api.apiKey`，避免把上一家密钥发给新厂商；
  - 插件：子进程退出标 `E_PLUGIN_DOWN`（写操作按结果未知、不退款不重试）；升级/重载中途拒绝旧工具定义；
    `schedule` 上限 24 条并用 Set 去重；安装前校验包内 `engines.minVersion`；`requireNetworkIsolation`
    会强制启用网络隔离；`send.file` 与 `send.text` 共用每插件每分钟出站桶；
  - B 站插件：`login` 只信宿主 `context.channel`，模型伪造 `channel=console` 不能再绕过 owner；
    `account` 的历史/收藏/关注/通知要求 owner；`danmaku` 只保留只读参数；
  - 备份：数据目录软链按真实目录打包/恢复；损坏/不可读的旧密钥文件不再被新密钥覆盖；
    只恢复备份前原本在跑的服务，重启失败返回 1；`install-timers` 启用恢复演练 timer；
  - 身份：启动/重排同步“已知好友”只补 allow，不再删掉管理员手写的 `deny.private`；
  - 根安装：默认不再自动把服务账号加入 docker 组，只有 `QQ_AGENT_ALLOW_DOCKER_GROUP=1` 才加；
  - 提醒/发送：取消后的周期提醒不会被迟到的 `markFired` 复活；`sending` 行不能提前人工核对；
    重试等待可中止且保留第一次“确定未送达”的定性；预算 block/degrade 不再吞掉自安排唤醒留言；
    `selfLastMessageAt` 直接查库；cron 的 `7` 按周日归一；
  - 生活层/Qzone：分享名额发送前原子占位，同一候选并发分享会被拒绝；自己动态的评论回复也受
    `maxAgeHours` 约束；待回复评论只保存最近 10 条上下文，避免整份线程按评论数复制膨胀；
  - 留档压缩改为异步 gzip；健康巡检对 incident block/deny/明确移出 allow 的会话豁免
    outbound-freshness；Release/Docker 门禁接入 `release-check` 与 local/regression/scan；
    codeload 源码包解包前复用 tar 路径/类型校验；SnowLuma 更新增加跨进程锁与 journal，
    中断未收尾时拒绝再次更新；补 Seed-ASR 本地 WebSocket 假服务端用例；
  - TTS：按 provider 校验必需 model/voice/appId；`send_voice` 增加每会话 6 条/全局 30 条每小时的
    事前原子闸门，合成前消费，避免第三方账户被刷；
  - 运维：Docker 构建加 `--ignore-scripts`；`deploy.sh` 处理 SIGHUP、服务原本 stopped 也写中断标记；
    `manage.sh backup` 递归把嵌套 SQLite（living-memory/memory）也走在线备份；健康通知 8 秒超时；
    备份只恢复原本在跑的服务，重启失败返回 1；`install-timers` 启用恢复演练 timer；
  - 预算/巡检：degrade 不再把 proactive 自安排唤醒无谓顺延 24 小时（只有 block 会丢）；
    `requireNetworkIsolation=true` 时巡检按实际强制隔离判定，不再出现“插件全拒载却报绿”；
    控制台“未知写入”默认只列真正 unknown，sending 不再显示必然核对失败的按钮；
  - MCP/归档：单工具 inputSchema 超 16KB 不挂载；tar 数字字段严格八进制并拒绝 base-256；
  - 测试：`plugin-feed` 不再读写仓库真实 data；平台不满足的用例改成显式 skip；Windows 门禁补
    TMPDIR/离线开关/并发上限；测试套件兜底清理保护运行时临时目录。
- **held 批次过期后永不释放，整群被挡到人工点「核对」 → 回收循环自动释放「未知已消解」的批次**：
  严格按 messages.lease_id + outbox.run_id 的 run 粒度判断；该批 outbox 全部终结
  （sent/failed/reconciled_*）或已无 outbox 行时才 ack 释放，仍有 sending/unknown 的继续人工核对。
  旧版本没记 lease_id 的 held 按会话级 outbox 判断：会话仍有未知外发才保留。
  释放语义与手动 resolve-held 一致（不自动重发旧消息），日志与控制台计数可见。
- **一条慢引用/慢转发展开会卡住同群后续消息 → 入站富化后台化，先落占位再放行**：
  引用、@昵称、合并转发在后台用统一预算 `messageTypes.enrichTimeoutMs`（默认 5s）执行；
  完成并通过黑名单后才转为 unread/唤醒，超时按占位符放行。合并转发的黑名单仍在模型看到前生效；
  进程重启时未完成的 deferred 消息自动按占位符放行。拍一拍/贴表情的成员资料查询同样有预算。
- **第五轮复审批次（2026-11-03）**：提醒“已播报”改为只认本轮唤醒实际产生的 `sent`
  （不再用 `hasSelfSince`，日报/游戏/插件消息不会再把提醒误标成已播报）；部署回滚里
  `systemctl start` 失败会记 `ROLLBACK_FAILED` 并保留中断标记；`sudo loginctl` 补 `-n`；
  docker 组自愈改为显式 `QQ_AGENT_ALLOW_DOCKER_GROUP=1` opt-in。登录失败计数 30 分钟无失败
  自动清零；`/api/status` 的 UI 构建戳加 3 秒缓存，避免每请求递归 statSync 全量 ui/。
- **Issue #86 复核补强**：Token 节省表把分层上下文并入每个条数行的实际生效值，并标注
  “分层上下文上限”；聊天设置仍显示用户滑条原值。MCP Registry 的 `runtimeArguments` 只接受
  非 flag 位置参数，env 拒绝 `PATH/HOME/NODE_OPTIONS/LD_*` 等启动器变量，OCI env 改走
  `docker -e`，无版本 npm 包拒绝导入。lifecycle 续接不再重复游戏/异常摘要；`ops restore`
  真正消费 `--service`；启动把遗留 `sending` 转为 `unknown`并纳入健康巡检；恢复会清掉
  源主机的更新/部署锁与中断标记；插件在 `unconfined` 时仍可启用 netns；生活层单次领取
  count 夹到剩余额度；草稿发布图片回退到落库媒体地址。
- **Issue #86：单轮提示词分层与按需加载**：表情清单与进行中的游戏从 system 前缀移到动态
  user prompt，避免收藏/游戏状态变化击穿前缀缓存；系统提示只保留稳定规则。默认历史改为
  最近 24 条 / 8000 字（`store.contextLayering`，可关闭恢复旧口径）；表情清单默认只给 3 个
  候选，完整清单由 `list_stickers` 按需查询。lifecycle 续接不再重复表情清单；Token 节省
  对照表新增“分层上下文实际条数”，避免滑条仍显示 300 而实际只带 24 条。角色卡正文不自动改写
  （属于管理员内容）。MCP Registry 的 `runtimeHint` 只接受已知运行器 basename，未知值回落 npx。
- **周期提醒在一次“发送结果未知”或连续重试耗尽后永久消失 → 周期项只跳过本期并 re-arm**：
  一次性提醒仍保留 unknown 人工核对语义；周期项在 `retryLater` 耗尽前直接 `markFired`，
  避免先置 failed 再被清理。手动/自动分享统一受 `maxOffersPerDay` 限制。
- **安全加固**：插件 tar 拒绝 Windows 尾随点/空格段、设备名与反斜杠路径；`ops restore`
  额外拒绝符号链接/硬链接/设备节点并做跨平台路径校验；加密备份的明文中间档预创建为 0600
  并在下次备份清理旧残留；`persona.__replace__.changedAt` 不再能由客户端伪造。
- **模式与隐私**：Qzone 互动在 observe/暂停时不调模型、不写操作；生活层不再把群/私聊高频词
  当 B 站搜索词外发，并尊重显式空来源；屏蔽名单覆盖日报/早报/每日动态/关系证据/按 mid 工具与
  `read_forward`；新建印象 prompt 的成员名过 `sanitizeUserText`。
- **停服/并发**：停止时先封 HTTP 入口、清补课定时器，插件 stop 后 reconfigure 不再拉起子进程；
  MCP 启动期间的第二次保存会排队重跑；配置 reload 在 await 后重读当前配置再初始化价目表。
- **Bing HTML 结果页返回验证页或结构变化时搜不到任何结果 → Bing 先读取 RSS，RSS 请求失败、格式异常或为空时回退原 HTML 解析**：
  两种入口共用 15 秒总超时预算与原 `maxResults` 限制；RSS 标题、摘要和链接按同一清洗口径输出。
  自定义非 Bing `searchUrl` 不附加 RSS 参数，继续只走原 HTML 路径；两种入口均为空时仍明确报错。

- **同一轮重复调用周期提醒创建会留下多个系列、占满提醒名额 → `remind` 在本轮内复用已成功创建且仍待执行的相同任务**：
  比较会话、正文、发起人/目标、规范化周期、首次触发请求及免打扰设置，返回原 ID 和当前实际触发时间；
  取消或修改后不返回陈旧结果，关闭开关与参数校验仍优先；多人归属不明或无法核实时不合并。不同轮次和一次性提醒保持独立，不改存储格式、不清理历史重复项或改变投递重试策略。

- **私聊无法发送可保存的文本资料 → 增加默认关闭的 `platform.privateFileSend`**：
  `send_private_file` 只收 `text/name`，正文默认最多 64 KiB，安全文件名仅 txt/md/csv/json；
  只在内存编码 base64，不接受 URL、本地路径、原始 `file` 或额外接收人。
  当前私聊绑定、访问控制、限流、取消、串行队列与 outbox 保持生效；排队后重查权限与开关，
  上传不自动重试，未知投递挂起核对。协议端错误收口，避免回显正文；群文件行为不变。
  失败回执区分未上传/确定未送达/结果未知及安全原因码，控制台开关旁展示大小、格式与核对限制。
  增加正文上限调整入口 `platform.privateFileMaxKiB`（1–256 KiB，默认 64）；非法值回落默认、超大值受硬上限约束，排队后重查上限，工具说明与提示词同步生效值。
  每日额度 `platform.quotas.privateFilesPerDay` 默认 10 个，达到上限后不再上传；确定未送达退还额度，结果未知继续占用。
  参数校验失败只回给模型，不写异常面板。配置、适用范围和协议兼容限制见 [配置示例](CONFIG-EXAMPLES.md#platformprivatefilesend当前私聊的纯文本资料默认关闭)。

| 功能 | 涉及文件 | 一句话说明 | 原补丁脚本 |
| --- | --- | --- | --- |
| 分条/多气泡发言 | `src/llm/prompt.js` | 一轮想说的分 2-3 条短句发，禁止用空格把两句连成一条 | `apply-chat-bubbles-patch.sh` |
| 提示词调优 | `src/llm/prompt.js`、`src/llm/qzone-interaction-prompt.js` | 明确"被点名默认要回、没被点名可以不回"等边界；表情/图库用法同步更新 | `apply-prompt-tune.sh` |
| 聊天关思考 | `src/llm/llm.js`、`src/core/orchestrator.js` | 按用途传 thinking 开关：聊天不带思考，判断/写作类保留 | `apply-chat-thinking-off.sh` |
| 看图先读情绪 | `src/llm/prompt.js`、`src/tools/tools-core.js` | 禁止描述画面，要求先给情绪定性再回话（v2 进一步收紧并给正反例） | `apply-vision-emotion.sh`、`apply-vision-emotion-v2.sh` |
| 自安排唤醒 `schedule_wake` | `src/core/orchestrator.js`、`src/tools/tools-core.js`、`src/llm/prompt.js`、`src/console/app.js` | 模型可以给自己安排一次"稍后主动开口" | `apply-schedule-wake-patch.sh` |
| 补话（说了没人接） | `src/core/orchestrator.js`、`src/llm/prompt.js` | 发过言、没人接、在发言时段内时，约 10 分钟后给一次补话机会 | `apply-followup-nudge.sh` |
| 提示词收尾自检 / 发言唯一通道 / 多气泡鼓励 / 闲聊带自己 / 表情清单常驻 | `src/llm/prompt.js` | 一批提示词层面的行为约束 | 本仓库新增（直接改源码） |
| 消息 id 归一化 | `src/tools/tools-core.js`、`src/core/store.js` | 把 `#123` 归一成纯数字 id；helper 与调用点绑定插入，避免"调用点有、定义没有" | `apply-message-id-normalize.sh` |
| 发送网络级重试 | `src/onebot/sender.js` | `fetch failed` 重试一次；限频等非网络错误不重试 | `apply-send-retry.sh` |
| 内联工具调用兜底 | `src/tools/inline-tools.js`（新增）、`src/core/orchestrator.js`、`src/features/daily-moments.js`、`src/identity/identity-pilot*.js`、`src/pilots/relationship-pilot.js`、`src/features/qzone-interactions.js`、`src/onebot/sticker-manager.js` | 模型把 tool call 写成文本（Hermes XML / 裸 JSON）时也能取到决定 | `apply-inline-toolcall-fallback.sh` |
| 发 QQ 系统表情 `send_face` | `src/onebot/onebot.js`、`src/onebot/sender.js`、`src/tools/tools-core.js`、`src/llm/prompt.js` | 按中文名发系统表情，支持"文字+表情"同一条混排 | `apply-send-face-patch.sh` |
| 系统表情标签 | `src/onebot/onebot.js`、`src/llm/prompt.js` | 来信里的系统表情标成 `[QQ表情N 名字]`，与表情库 id 区分 | `apply-face-label-clarity.sh` |
| 启动/重连补课 | `src/console/app.js` | 断线或重启期间丢的消息，从协议端拉最近历史补齐（按 mid 去重） | `apply-chat-catchup.sh` |
| 启动自检 + 静态扫描 | `src/ops.js`（`scan` 子命令） | 扫"调用点有、定义没有"的函数名，只记日志、不阻断启动 | 本仓库新增（由消息 id 归一化事故催生） |
| 已理解过的图直接回备注 | `src/tools/tools-core.js` | 库内图的备注直接复用，省一次视觉调用 | `apply-known-sticker-hint.sh` |
| 表情包自动收藏 | `src/onebot/sticker-manager.js`、`src/onebot/stickers.js`、`src/console/app.js`、`src/core/config-legacy.js` | 看别人发的图判断值不值得收；判断异步、不阻塞主流程 | `apply-sticker-autocollect.sh` |
| 收藏判断健壮性 | `src/onebot/sticker-manager.js` | 认内联提交；`max_tokens` 200 → 600；判定尝试 2 → 3 次 | `apply-sticker-judge-robust.sh`、`apply-judge-retry3.sh` |
| 优先 QQ 收藏表情 | `src/onebot/sticker-manager.js` | 值得收时优先加进 QQ 收藏（链接稳定），失败退回本地库 | `apply-sticker-qq-favorites.sh` |
| 表情同步防清空 | `src/onebot/stickers.js` | QQ 收藏列表为空/失败时不剪枝，避免本地库（含备注）被清空 | `apply-sticker-sync-guard.sh` |
| 找不到表情时的兜底 | `src/onebot/stickers.js`、`src/tools/tools-core.js` | 报错里带上有效 id；`findSticker` 加唯一命中的模糊匹配；提示直接用备注名选图 | `apply-sticker-lookup-help.sh` |
| 表情备注上限 | `src/onebot/sticker-manager.js` | 16 → 24 字 | `apply-sticker-note-length.sh` |
| `[表情包]` 标签与收藏规则收紧 | `src/console/app.js`、`src/llm/prompt.js`、`src/tools/tools-core.js`、`src/onebot/stickers.js`、`src/onebot/sticker-manager.js` | 表情包消息单独标注；只收真表情包，生活照/自拍不收 | `apply-sticker-label-and-rule.sh` |
| 提示词告知可攒表情 | `src/llm/prompt.js` | 工具一直有，只是没告诉模型 | `apply-sticker-collect-prompt.sh` |
| 主动开话题节奏 | `src/core/orchestrator.js` | 间隔 2.5-3.5 小时；"没有安静的群"不算消耗本轮（45 分钟后再看） | `apply-proactive-cadence.sh` |
| 主动判定间隔守卫 | `src/core/orchestrator.js` | "上次判定时间"落盘，重启后不足一个间隔就跳过 | `apply-proactive-interval-guard.sh` |
| 主动行为可观测 | `src/core/orchestrator.js` | 跳过原因、真正开话题都记日志；每次 tick 最多一行 | `apply-proactive-observability.sh` |
| 主动发言活跃时段 | `src/core/orchestrator.js` | 支持多个时间窗口（如 9-12 与 14-24）；窗口外不开口，也不浪费间隔 | `apply-proactive-quiet-hours.sh` |
| 空间互动专属活跃时段 | `src/features/qzone-interactions.js` | 动态互动单独设时段，不影响聊天回复 | `apply-qzone-active-hours.sh` |
| 空间互动失败退避 | `src/features/qzone-interactions.js` | 接口连续失败时指数退避，避免失败风暴 | `apply-qzone-fail-backoff.sh` |
| 空间互动抓取容错 | `src/features/qzone-interactions.js`、`ui/app.js` | 好友动态抓取失败（腾讯侧 `network busy` / 使用人数过多）先重试一次，仍失败也不再让整轮失败：评论检查与未读积压照跑；连续第 3 次才上报异常通知 | 本仓库新增 |
| 每日说说查重容错 | `src/features/daily-moments.js` | 空间列表读不到时跳过查重，不阻断发布 | `apply-moment-dedup-fix.sh` |
| 控制台端口探测修复 | `src/console/integrations.js` | 上游写死旧端口 15099/16081，与 Linux 全栈的 5099/6081 不一致导致误报"不可达" | `reapply-console-port-fix.sh` |
| 控制台自动登录 | `ui/app.js`、`src/console/app.js` | 地址栏带 `?token=` 免输令牌（成功后清掉 URL 明文）；登录 cookie 改 30 天 | `apply-autologin-patch.sh` |
| 会话列表轮询校准 | `ui/app.js` | 配置就绪后重新校准轮询间隔，消除每 4 秒重建列表的闪烁 | 本仓库新增（见 UI diff） |
| 只在源码变化时重启 | 部署脚本 `restart-if-changed.sh` | 每小时更新链不再无条件重启、打断正进行的对话 | `restart-if-changed.sh` |
| 运维工具集 | `src/ops.js`（单入口）、`docs/OPS.md` | 主机/服务自检、备份、进程看门狗、发送/登录线上验证、表情名导出、非交互部署、SSH 隧道、systemd 定时器安装 | 本仓库新增 |
| 本地回归测试 | `test/local/` | 定点验证发送重试、退避、内联兜底、贴纸查找 | 本仓库新增 |
| 省 Token 模式 | `src/core/token-saver.js`（新增）、`src/core/config-legacy.js`、`src/llm/prompt.js`、`src/core/orchestrator.js`、`src/memory/memory-global.js`、`src/features/daily-moments.js`、`src/features/qzone-interactions.js`、`ui/app.js`、`src/console/app.js` | 「设置 -> 省 Token」三档，只给上下文档位条数、单次运行轮数与预算、交接/印象注入字符数、表情清单条数**夹上限**，不改写用户设置；关掉即恢复原样 | 本仓库新增 |
| 关闭上游调试探针 | `src/*.js`、`ui/*.js` | 上游作者留在源码里的调试上报（指向其开发机私网地址）全部关掉 | `apply-disable-upstream-debug.sh` |

**v1 第三段（一键安装与控制台页面，同日）**：新增 `src/plugins/install.js` 与控制台插件页
（先在「设置 → 插件」下，2026-10-16 搬到左侧顶层「插件」，见本节末）。
装的是**别人写的代码**，所以每一步都能挡人：下载走 safe-fetch（内网/体积/超时）、**sha256 必填**
（不给就拒绝装 —— "从网上抓段代码就跑"至少要有个可核对的内容锚点）、**自己解析 tar**
（不 shell 出去调 `tar`，好逐条拒绝目录穿越/绝对路径/符号链接/硬链接/设备节点，pax 长路径头
给出重打指引）、先解到 staging 校验 manifest（与宿主同一份校验）再**原子换入**（升级时旧版挪到
`.backup-<id>-<时间戳>/`，换入失败原样放回）。卸载只挪代码目录、保留 `plugin-data/<id>/`。
控制台那一页只负责渲染与调用 `/api/plugins/*`（装/卸/启停/重载都在服务端收口），
**不进设置页的保存分支**——那是运行时动作而不是配置表单；「启用」与总开关的关系也写明
（装上 ≠ 授权，单独启用会把总开关一起打开，否则点了没反应）。官方索引是仓库里的一份
`plugins/index.json`（id/tarball/sha256 三件套，缺项跳过并留痕）。

**v1 交付前的独立审查（同日）**：另起一路复审这个子系统，抓到 2 个 P1 与 4 个 P2，已全部修复：

- **P1：控制台「启用」从来没写进配置**（`src/console/app.js`）。`enabledIds` 是数组，而我写成了
  `{ __replace__: [...] }` —— 那个约定只认对象，数组会被 deepMerge **静默忽略**；数组本来就是整体替换。
  后果是授权清单永远是空的、插件一次都不会起，界面点完"启用"还回报成功（"整条链路不可用"）。
  修法：直接传数组；测试里那条**把错误写法钉死的锚点断言**也一并改掉（教训：锚点会把 bug 一起焊死），
  另加一条配置层的回归用例（授权清单必须真的存得下去）。
- **P1：升级/卸载留下的内部目录被当成插件**（`install.js` 造 `.backup-*`/`.removed-*`，而
  `registry.discover()` 与巡检都不跳过）。实测：升级一次就必现 —— 控制台多一行幽灵插件，
  **巡检永久报红**（连续 3 次就给 owner 发告警，且不会恢复）。修法：两处都跳过 `.` 开头的目录；
  顺带给备份加轮转（只留最近 3 份，与 deploy.sh 的快照保留同口径）。
- **P2**：① `reconfigure` 没串行化 —— 并发起停会留下孤儿插件进程，或把刚放进去的 host 删错
  （"在跑但不在表里"）；② `installPlugin` 用**未校验的 id** 拼 staging 目录名，`id: '../../x'`
  能把解包写到插件目录之外；③ `requireIsolation: false` 是死开关（三处文案都说"关掉即可"，
  而 host 无条件拒绝）—— 现在真的生效，并在状态里标 `unconfined`、日志里吵闹地说明；
  ④ 隔离探测的缓存不带键，导致"带 `--allow-fs-read` 的那组参数"一次都没被验证过。
- **P3**：插件 stderr 无限流（stdout 有限流）、插件工具名用了点号（OpenAI 的 function name 只许
  `[a-zA-Z0-9_-]`，严格校验的兼容端点会让**整轮请求** 400）、`list()` 不重新发现（运行中拷进去的
  插件要重启才看得见）、tar 头校验和没验、前缀哈希把插件状态抖动当成"前缀变了"去关在途线程。
  已修；另有两条记入 `KNOWN-ISSUES`（插件进程拦不住网络、插件工具的 token 预算）。

验证：新增 9 条安装器用例（tar 解析的正反例、sha256 三态、装/升级/回滚/staging 清理、
体积上限、卸载保留数据、索引容错）+ 渲染用例（分区渲染、列表来自接口、点「启用」打到 toggle）；
7 条变异全部咬住（跳过 sha 校验、放开目录穿越、放开条目类型、不要求 sha、卸载顺手删数据、
去掉 confirm 门槛、去掉委托去重）。新增页面模块与分区接线也一并被本仓既有的
`ui-module-graph` / `layout` / `ui-markdown-stars` 三道守卫检查过（导出形状、相对 import、
HTML 里的 markdown 星号）。

**v1 第四段（示例插件与作者向文档，同日）**：`examples/plugins/mc-status/` —— 查 Minecraft 服务器
在线玩家的完整插件（issue #37 的原始诉求），不依赖任何 npm 包、不 import 宿主内部模块，一个文件
一百多行；它同时是"插件长什么样"的活文档，README 里给了"拷目录 / 打包分发"两条安装路径。
`docs/PLUGINS.md` 补作者向 quickstart（骨架代码、能力声明与几条容易踩的坑、打包与分发、
"装你的插件 = 让你的代码跑在他服务器上"这句话要落到 capabilities 上），并同步 v1 四段的完成状态。
`examples/` 一并纳入 CI 的语法检查与 eslint（随仓库发布的代码不能没人管），
并加了一条端到端用例：起这个示例插件、调它的工具、断言内网地址被**宿主侧**的网络守卫拦下 ——
这既证明示例可用，也证明"插件拿不到裸 fetch 能力"。

## 1.1.1：见闻分享反馈幂等修复

> 这是 v1.1.0 的补丁版本：修分享成功后重复回写导致的“候选不存在”错误和异常噪音，
> 没有数据库结构或配置迁移。

- **分享反馈幂等**：`share_bilibili` 成功后会回写 `shared` 并把候选移出队列；模型若再调用
  `life_feed_feedback(shared)`，现在按幂等成功返回，不再报“候选不存在”，也不会生成异常隔离记录。
  `skip` 同款；重复的 `share-reserved` 占位会顺手清掉。
- **减少无效告警**：`life_feed_next` 的每日额度用完/没有候选，以及 `share_bilibili` 的
  “候选已过期或已分享”这类业务状态不再记 incident；真正的发送/系统错误仍然记录。
- **工具说明**：`life_feed_feedback` 明确 `share_bilibili` 已自动回写 `shared`，不要再重复调用；
  同时兼容外层带引号的 bvid。
- **验证**：分享后重复 feedback 的回归、见闻工具/路由用例全部通过；完整 CI 和发布门禁按 v1.1.1 执行。

**升级影响**：没有数据库结构或配置迁移。此前已经产生的 84 条重复 feedback 告警不会自动消失，
可以在异常列表里批量关闭；修复后新分享不会再产生这类记录。

## 1.1.0：数据安全与恢复链加固（2026-12-15～12-31）

> 本版包含 v1.0.3 之后 5 个提交：恢复/备份链、自动更新与发布链、长期记忆与提醒、
> 控制台/插件安全，以及两轮全项目复审。没有数据库结构变更。

- **恢复与备份**：恢复先复制到同级 staging，再做两次 rename；共享 locks/ 写 restore journal，
  启动/下一次 restore 拿到交接锁后自动收口，硬杀不会留下半套数据目录。新备份先完整 drill
  （解密/路径/SQLite/config.json）再轮转，失败保留旧包；config 预检兼容 BOM；
  `activating/reloading` 按原本在运行恢复；重装 timer 时保留自定义备份目录/密钥/根目录和 OneBot 端口。
- **自动更新与发布链**：probe/no-update 不再清掉 `autoDisabled` 和待发通知；默认布局下
  `<data>/update-work/` 候选 checkout 可由 deploy.sh 受控放行，候选测试锁隔离；Release 等
  ACR digest 与 GHCR 一致并校验 revision；publish-cn 增加登录重试、digest 相同跳过、单次复制
  600 秒和 job 30 分钟上限；cn_only 只复制精确版本；deploy.sh 的 rsync 保护嵌套 data 的
  locks/ 和 restore-staging；OneBot HTTP 端口优先从 config.json 解析，避免默认 3000 撞上无关服务。
- **人物与长期记忆**：只改名字/备注不再清空印象；按内容删除只刷新命中的成员；合并期间源卡或
  目标卡被并发更新时中止并保留新正文，回滚重新向量化。
- **提醒与撤回**：同文提醒按目标人区分，目标必须出现在“提醒”之后；否定/“别忘了”/混合提醒按
  小句和自然改写判断；周期提醒 note 使用 `repeat.tz`，结算按当前时间重排；撤回后的晚到回包、
  媒体合并、音频转写不能复活内容。
- **群日报与 outbox/effect**：空正文/消息太少标成可重试，补跑带归属日、跨午夜不重发；
  `sentSegments` 作为送达证据，避免部分成功分段重发；effect 账本保留终态证据，`failed→planned`
  检查 UPDATE 结果，避免与人工 resolve 竞态重复外发。
- **实例与控制台/插件安全**：`.instance-id` 改为临时文件 + fsync + link 原子发布，空文件过宽限期
  可留档重建；拒绝 cross-site/same-site 请求、纯空白 token；索引缺 capabilities 时按包内真实能力
  fail-closed；清空 token 时重评插件/MCP 门禁；插件写开关失败回滚 UI；MCP 老配置缺省
  `transport`、被掩码的 env/args 和原型键不再误删密钥。
- **消息与外部内容**：RSS 改为线性解析，超大无 item 文档和未闭合标签不再退化；HTML 正文改用
  解析器提取，`1 < 2 > 0` 不会被当标签吞掉；价格表拒绝负数/Infinity/原型键，日预算不被倒扣
  或绕过；手动分享保留插件原始 id，`share_bilibili` 兼容 JSON 引号写法。
- **身份与平台链路**：好友请求去重放进同一个 `BEGIN IMMEDIATE` 事务，`deciding/approved/
  held_unknown` 不被新请求覆盖，审批查询按 userId 过滤、不受全局 500 行截断；seed-ASR 的
  `ws.send` 同步异常兜底；TTS JSON 响应上限放宽到 8 MiB；管理员群发支持完整群名和 `group:`
  前缀，且目标和正文必须有分隔符；空间互动在评论积压时仍给好友动态留槽位。

**验证**：CI 全绿——Linux 单元 3341 条（3280 通过、61 skip、0 失败），覆盖率
81.30/77.12/85.81，Windows 门禁、Chromium 42/42、回归 38/38、本地 11/11、官方插件索引通过；
服务器候选测试 143/143，线上 health/OneBot/`ops audit` 0 异常。

**升级影响**：没有数据库结构或配置迁移。恢复/备份行为更严格（drill 失败不轮转、恢复自动收口）；
提醒归属、周期时区和自动更新自停语义有变化；自定义备份路径/密钥/根目录在重装 timer 时会保留。
建议升级后跑一次 `ops audit`，并确认 5 个 timer。

## 1.0.3：自动更新候选测试锁隔离

> 这是 v1.0.2 的补丁版本，修自动更新在部署前测试门禁超时的问题。

- **旧更新器也能装上新版本**：v1.0.2 的更新器直接 `node --test` 候选树，不会加载
  `scripts/test-suite.mjs` 的 `--import` 预加载；并行 test worker 共用 TMPDIR 时会全部抢
  `<TMPDIR>/locks`，候选测试可能卡到 20 分钟超时并把自动更新关掉。现在 `instance-lock`
  在 Node test worker 下按测试文件路径自动派生独立锁目录，即使更新器不注入 `NODE_OPTIONS`
  也能跑完；显式 `QQ_AGENT_LOCK_DIR` 仍优先，生产进程没有这个测试标记，行为不变。
- **更新器清理继承锁环境**：候选测试不再继承服务/容器的 `QQ_AGENT_LOCK_DIR` 和
  `QQ_AGENT_INSTANCE_ID`，Docker 的 `/locks` 不会让所有 test worker 抢同一把锁。
- **回归**：按 v1.0.2 更新器的裸跑方式（无预加载、共享 TMPDIR）复跑全量 3276 条
  （3215 通过、61 skip、0 失败）；新增两条回归，分别钉住“两个测试文件必须拿到不同锁目录”
  和“更新器必须删除继承的锁环境”。
- **验证**：覆盖率 69.31/70.76/75.10、浏览器 42/42、回归 38/38、本地 11/11；
  lint、ops strict、release-check、技能索引通过。

升级影响：没有数据库结构或配置迁移。已经在 v1.0.2 上手动热更新过
`scripts/auto-update.mjs` 的部署不受影响；从 v1.0.2 自动升级到本版的部署会走新的测试隔离。

## 1.0.2：实例锁、日报补发与转发展开修复

> 本版包含 v1.0.1 之后 2026-11-27～12-09 的修复；完整条目见上方「总表」。

- **实例锁与恢复**：恢复/启动/维护锁统一放到数据目录同级的 `locks/`（可用 `QQ_AGENT_LOCK_DIR` 覆盖），
  实例 ID 落在锁目录，数据目录被 restore 替换后锁名不变；Docker 镜像声明 `/locks` 卷，旧 compose
  没补挂载也能启动，新 compose 挂载后宿主机 ops 与容器共用同一把恢复锁。备份全程持有交接锁，
  恢复前的 `pre-restore`/`restore-partial`/`restore-failed` 快照不再被部署 rsync 删除；
  备份/恢复会拒绝缺失、目录化或结构损坏的 `messages.sqlite`。
- **群日报与外发核对**：分段发送带上 ID/part，部分失败只补未发送段；连续补跑不会把已经收到的段
  再发一遍；旧账本同文无 ID 记录按“一条凭据只抵消一条”核对，自动释放按分段 ID/part 保留独立失败段；
  人工核对不再把同文另一段一起结清。
- **OneBot 与转发展开**：严格校验发送回执（缺 message_id、异常 retcode/status 不再误记 sent）；
  内层聊天记录卡片支持 `forward`、`com.tencent.multimsg` JSON 和 XML，展示截断后的黑名单扫描也使用
  同一套识别；展开存档带 v2 完整性标记，旧版/部分展开可按原消息 ID 重读，刷新失败保留原文并提示
  可能缺内层；撤回消息不能被重新展开复活。
- **媒体回看**：图片候选地址按“新地址→缓存地址→file 换址”逐个回退；转发媒体落库按
  `kind + url/file/stickerId` 去重，同 URL 的音频/视频和仅 file 的图片不会在存档里丢失。
- **控制台与运维**：插件设置/归档核对、模型替换选择器键盘操作、主动发言按群覆盖、会话决策展示、
  健康巡检/通知假成功、部署目标校验等一批审查修复；测试临时目录、并行锁目录和权限模型探针也做了隔离，
  避免测试相互污染。
- **验证**：单元 3273（3212 通过、61 skip、0 失败）、覆盖率 69.30/70.72/75.10、浏览器 42/42、
  回归 38/38、本地 11/11；lint、ops strict、docs、release-check、技能索引、官方插件冒烟全部通过。
- **相关 issue**：一并收口 #121（按群生效概率）、#122（陈旧实例锁）、#123（睡眠恢复状态）。

升级影响：没有数据库结构迁移，也没有破坏性配置变更。systemd 部署需保证数据目录父目录可写（通常已是）；
Docker 用户建议补 `./locks:/locks` 和 `QQ_AGENT_LOCK_DIR=/locks`，旧 compose 依靠镜像匿名卷仍可启动，
但宿主机 ops 无法与容器共用恢复锁。旧转发展开存档会在下次 `read_forward` 时按需升级。

## 1.0.1：主动发言按群覆盖与排除词修复

> 本版包含 v1.0.0 之后 2026-11-24～11-25 的改动；完整条目见上方「总表」。

- **主动发言按群覆盖**：新增 `proactive.perGroup`，可为单个群覆盖全局 `groupEnabled`；缺键或非布尔值回落
  全局，不配置时行为不变。控制台「聊天设置 → 主动开话题」新增按群覆盖编辑器；全局关但单群开启时也会
  启动群聊判定循环。
- **life-feed 排除词**：B 站排除匹配补上 UP 名，与打分逻辑共用同一份匹配文本；RSS 来源补上
  `excludeKeywords` 过滤，并记录命中的词与条数。修复了按 UP 名排除失效、RSS 推广内容直接进候选。
- **测试临时目录**：`group-game` 单跑时先关闭 SQLite 句柄再回收临时目录，不再向系统临时目录漏目录。
- **控制台保存**：按群覆盖使用 `__replace__` 整表替换，删除的群覆盖不会再残留在 config.json；保存后
  草稿同步失效并从服务端重新读取。
- **验证**：单元 3115（3057 通过、58 skip、0 失败）、覆盖率 68.92/70.44/74.25、浏览器 37/37、
  回归 38/38、本地 11/11；lint、ops strict、docs、release-check、技能索引、官方插件冒烟全部通过。

升级影响：没有破坏性配置变更；`proactive.perGroup` 为新键，不配置时与 v1.0.0 行为一致。Docker 稳定
tag 为 `1.0.1`、`1.0`、`latest`。

## 1.0.0：控制台工作流、后台任务模型与安全复审

> 本版包含 v0.9.16 之后 2026-11-18～11-23 的改动（含 send_face 独立门控、全项目审查修复与六项功能）；完整条目见上方「总表」。

- **模型替换链闭环**：逐项目标体检（模型/凭据/TTS 音色）、整链检查（可直接检查未保存草稿）、重置进度、
  最近 20 次切换历史；后台自动切换会在设置页提示。TTS 每个目标可单独指定音色。
- **后台任务模型**：记忆提炼、旧版记忆整理、群日报、管理员早报、每日动态、空间互动可分别选择提供商和
  模型，控制台每项独立保存；主聊天模型、替换链和兜底模型不受影响，跨服务商不继承主渠道高级请求参数。
- **群主只读命令**：新增帮助、今日用量、预算、待处理/待核对、记忆概览；仍默认关闭、只认全局管理员。
- **自主节奏可观测**：会话详情显示下次唤醒与最近跳过原因（预算/暂停/并发/模型/模式）；
  「主动唤醒」可直接立即运行一次。
- **撤回与决策**：撤回通知早于消息到达时先登记、消息落库后立即补标，并同步清理长期记忆待提炼批次与
  来源回合；最近决策记录支持按消息 id / 原因过滤。会话页重拉撤回行时保留已加载分页和滚动位置。
- **长期记忆**：支持置顶、人工有用/没用反馈、查重合并；这些信号参与召回排序。合并串行化并拒绝跨会话、
  超长或超字段上限的合并，避免截断后删源。
- **安全与一致性**：思考探测不再向任意地址发送主渠道 `extraBody`/`thinkingParams` 并增加令牌守卫；
  后台任务模型与手动换提供商不再回退/携带上一家凭据；paced 唤醒并发满时不再退化成普通唤醒；
  MCP 空令牌门禁、备份 `.key`、插件生命周期、跨 provider 密钥归属等审查修复一并合入。
- **验证**：单元 3101（3043 通过、58 skip、0 失败）；覆盖率 68.95/70.39/74.29；浏览器 37/37；
  回归 38/38；本地 11/11；CI、Release、Docker 工作流在 tag 上复跑同一套门禁。

升级影响：没有破坏性配置变更，新增键会自动补默认值。替换链默认关闭；后台任务模型默认跟随主模型，
需要时在「设置 → 模型 API」逐项启用。Docker 稳定 tag 为 `1.0.0`、`1.0`、`latest`。

## 0.9.16：模型替换链、对话体验与控制台补齐

> 本版包含 v0.9.15 之后 2026-11-10～11-15 的改动（含 PR #109 / #113）；完整条目见上方「总表」。

- **模型替换链**：聊天、语音转文字、TTS、图片生成四条独立队列。当前模型返回 402/403/明确额度耗尽
  的 429 时按预设顺序切换并重试；空框跳过、切到最后一个有效模型自动关闭、不循环、不自动恢复旧模型。
  队列不保存密钥，目标凭据由服务端解析；独立保存、进度持久化、旧页面保存冲突返回 409。
  默认全部关闭，不配置时行为不变。ASR 只重试失败分片；图片任务创建后轮询失败不会重复创建计费任务。
- **对话体验**：同一发送者连续消息按一段完整表达合并理解，群聊 @ 合并窗口默认 1200ms；撤回消息同步为
  `[消息已撤回]` 并停止唤醒；回复决策写入本地日志，控制台可看最近决策及最近 10 条历史。
- **控制台补齐**：群内只读命令（状态/行为卡/最近决策/结束游戏，默认关）；长期记忆召回解释、来源回合与
  “忘掉此人”；用量页按功能拆成本；模型图片能力扫描（只探测当前模型 1 次）；设置页卡片间距统一为 16px，
  并修复 390/601/700px 下长标签和按钮撑出卡片的问题。
- **可靠性与安全**：策略变更后生命周期线程重建并在休眠前复核黑名单；授权、记忆可见性、群游戏私有内容、
  提醒记账、投递顺序、主动禁言目标范围等修复；密钥/审计脱敏、MCP 隔离与空 Token 守卫、MCP 卡死回收、
  Windows tar 恢复；发送链接的 URL 保真。
- **性能**：资产摘要缓存、状态刷新串行化、记忆整理快照复用、热路径减少重复计算。

升级影响：没有破坏性变更，不需要修改现有配置；`modelReplacement`、`burstMergeDelayMs` 等新键会自动补默认值。
替换链默认关闭，需要时在「设置 → 模型 API」按链启用；TTS/ASR/图片目标需先在对应服务设置里保存凭据/音色。

## 0.9.15：长期记忆、网页正文读取与控制台补齐

> 本版包含 2026-11-04～11-07 的全项目审查修复、PR #91/#92/#94–#98/#100/#101/#103–#108；
> 完整条目见上方「总表」。

- **长期记忆真正进入日常对话**：被动采集不再依赖机器人是否回复（重连/启动补拉的历史不参与采集）；
  卡片新增 topics/keyFacts/participants/sentiment 与版本快照；召回改为词法 + 向量 RRF 混合排序，
  可补入最近 72 小时活跃记忆；自动注入增加短消息门槛、相关性/多样性选择、最近上下文扩展与近重复合并；
  `turnRetentionDays=0` 可永久保留来源回合；删除记忆不再误删其他卡片仍引用的 turns。
- **`web_fetch` 读取文章正文**：在 512 KiB 抓取预算内提取静态 HTML 正文，再按 2 万字符输出，保留
  代码、表格和正文链接；纯文本/JSON/XML 继续原样读取，截断与空页面/错误页如实标记。修复代码标记
  碰撞导致的 O(n²) 同步解析风险（P1）与空 `<article>` 回退；每日动态内部抓取复用同一提取器。
- **控制台补齐设置入口**：MCP 新增「额外可写目录」且保存不再清空 `sandbox.writablePaths`/`kind`；
  动态互动新增活跃时段；群日报最长字符、见闻同 UP/标签冷却、记忆交接有效期/注入上限进入控制台；
  技能页提示“全局未启用时按会话覆盖不生效”；设置页标签换行导致的同行控件错位一并修复，
  并新增 800/1280 宽度的 Playwright 对齐回归。
- **可靠性与一致性**：群游戏非终局播报接入持久化投递队列与效果账本（确定失败退避重试、unknown
  不重发）；`app.stop()` 改为四阶段有界收尾；配置保存/重载串行化并增加代次；删除人物资产加墓碑守卫，
  防止重新加回私聊白名单；outbox 长期 `sending` 自动降级 `unknown`；入站拍一拍/贴表情去重，
  transcript 折叠换行防止伪造发言。
- **安全与运维**：MCP 隔离按命令分派（docker 强制禁网/只读根/cap-drop，npx/uvx 用 bwrap，Node
  权限模型，显式信任门禁）；插件写操作改为持久化 journal（准入原子扣减、崩溃恢复 unknown、
  人工核对，不自动退款/重试）；控制台空 Token 信任门禁与插件限频；备份维护锁、定时器漂移、
  磁盘 >85%、SQLite checkpoint/optimize、unknown/MCP/磁盘指标进入健康检查与 Prometheus。
- **搜索与工具链**：`web_search` 取消信号贯通所有 provider，B 站搜索取消后不再等待签名请求或
  尝试无签名降级；人物记忆检索在候选截断前应用人物/来源条件；依赖批次更新；覆盖率门槛保持
  67/69/72 并在本版继续达标。

## 0.9.14：会话留档存储、诊断、副作用账本与消息关键词黑名单

> 本版同时包含 2026-11-02～11-04 的全项目审查修复、PR #87/#88/#90 与 CI/发布门禁加固；
> 完整条目见上方「总表」。

- **启动不再全量解析会话留档**：新增 `data/sessions/.sessions-index.jsonl` 摘要索引（追加式，启动时压实）。
  实测 1312 个留档 / 111MB JSON 的同步解析从 **3.1 秒**降到只读索引；索引缺失、损坏、外部新增文件
  （恢复备份）都会自愈，崩溃残留的 running/waiting 仍按原口径回收成 aborted。索引行数超过有效条数
  2 倍时自动压实，常驻进程也不会让索引文件无界增长。
- **旧留档自动压缩**：`store.sessionCompressAfterDays` 默认 30 天，已结束的归档压成 `<id>.json.gz`
  （压缩比通常 8~10 倍）；控制台详情、用量、成本、价格缺口、健康检查全部透明读取压缩归档，
  不会因为压缩少算历史账目。运行中/等待中的会话不压，压缩失败保留明文，重复执行幂等。
- **留档总量预算**：`store.sessionMaxTotalMb` 默认 1024MB，超出后按最旧优先删除已结束留档
  （运行中/等待中永不删）；控制台「总览 → 主机资源」新增留档占用/压缩数/上限，设置页可调。
- **运行中落盘改异步合并**：`update()` 触发的节流落盘不再同步写整份会话，同一会话同时只有一个写在飞，
  期间的新状态合并成下一次；`finish()` 仍同步落最终态，并用世代号作废在途旧快照，
  不会出现"最终文件被 running 覆盖"。
- 新增 `GET /api/storage` 与 `POST /api/storage/compress`；路由按领域拆到 `src/console/storage.js`，
  `console/app.js` 只留一行注册（不再往 7000 行的大文件里加 handler）。
- **新增出站副作用账本**（`src/core/effects.js` + `messages.sqlite` 的 `effects` 表）：
  已接入的动作在执行前记 `planned`、结果确定后结算；`unknown` 是终态，绝不自动重试。
  群日报按「归属日」去重（跨午夜不再把第二天标成已发）、提醒崩溃/重启后不重复播报、
  群游戏终局按每局唯一 id 只发一次；直连协议端的写操作只登记不拦截
  （另有 outbox 覆盖的消息发送与插件写审计不在本次改动范围内）。
  控制台 `/api/status.effects` 与总览页体检、`ops doctor` 都能看到 unknown 计数；
  新增 `node src/ops.js effects list|resolve` 用于人工定位与改判。
  详见 `docs/EFFECT-LEDGER.md`。
- **新增消息关键词黑名单**（`store.blacklistKeywords`）：普通条目大小写不敏感包含匹配，
  `re:` 前缀启用受限正则；命中后在 ingest 入口直接丢弃（不入库、不触发模型/记忆/插件观察），
  黑名单优先于白名单。为保证同步 ingest 不被拖垮，`re:` 只允许最多一个不限长度量词，
  所有变长量词（含 `?`、`{n,m}`）的组合预算不超过 200，禁止断言/反向引用/嵌套重复/
  超大重复，且正则只看消息前 2000 字；配置加载时丢弃非法规则（fail-closed，并告警一次）、
  控制台保存时 400 校验（含 `__replace__` 整段替换形状），编译结果按配置缓存。
- **结构整治里程碑 1–3**：控制台路由按域拆出 22 个模块（knowledge/memes/mcp/living-memory/
  life-feed/skills/auto-update/managers/assets/providers/plugins/chats/sessions/backup/status/
  config/memory/media-settings/prices/onebot/persona/search），`console/app.js` 7495 → 4066 行（截至本轮加固），
  路由快照覆盖生产实际注册集（createApp 222 条 + server.js 手动好友审批 1 条 = 223 条）；新增四组结构守卫（路由快照、源码文件大小 ratchet、静态 import 环、
  拆出域的接口 smoke），以及 `npm run test:coverage`、`scripts/release-check.mjs`
  （版本/CHANGES/镜像 pin/tag 的 `[skip ci]` 检查）与 CI coverage job。
- **全项目复审修复（2026-10-31）**：`ops prune` 改为按 rowid 定位并重算 `message_count`
  （旧实现只按会话内自增 id 匹配，会跨会话误删同号的 pending/held，P1）；
  `EffectLedger` 启动时立即清扫全部 `planned`（不再等 15 分钟 TTL），群日报不再把
  `in-flight` 记成今日完成；`ops effects resolve` 同步核对 `outbox.run_id=effect id` 的
  未知发送并释放 held；`deepMerge` 深拷贝基线，写盘失败回滚不再污染内存配置；
  启动令牌错误与 SQLite 打开失败补中文上下文；补齐 M2/M3 只读接口 smoke 与
  if 链前缀分支守卫。
- **SSRF/反代/单实例加固（2026-10-31）**：价格探测、渠道价目表、远程价格表默认走
  safe-fetch（内网/环回/重定向逐跳校验），需要拉内网 one-api 时显式打开
  `security.allowPrivatePriceHosts`；新增 `server.trustedProxies`，只有可信反代才采信
  `x-forwarded-for` 作为登录限流键，并在 `x-forwarded-proto: https` 时给登录 Cookie 加
  `Secure`；新增数据目录单实例锁（`.server.lock`，陈旧 pid 自动接管，stop 释放），
  防止双实例共库（锁在 `createApp` 打开存储之前获取；同机陈旧 pid 自动接管）。
  **升级动作**：价目 URL 若指向内网 one-api，需显式打开
  `security.allowPrivatePriceHosts`；价目 URL 不再支持内嵌 `user:pass@` 凭据；
  多级反向代理需把每一跳代理地址都列进 `server.trustedProxies`（取第一个非可信地址，
  客户端伪造段不生效）。
- **全项目复审修复（2026-10-31 第二轮）**：单实例锁识别“同一 PID 的遗留锁”，修复
  Docker + init 重启（node 仍是 PID 2）后的自锁 crash loop，并加进程 exit 兜底释放；
  `trustedProxies` 严格校验 CIDR（`10.0.0.0/` 不再被当成 `/0`），只采信
  `X-Forwarded-For`、不再信任客户端可直传的 `X-Real-IP`；插件包下载显式拒绝内网
  （不继承图片开关）；`ops restore` 发现数据目录仍被实例占用时拒绝覆盖，`ops backup`
  停服失败时中止；`admin.__replace__` 不再绕过“自动更新必须有管理员”的不变量；
  搜索渠道更新改为副本写入，写盘失败不再污染内存；价格页补充内网价目开关提示。
- **盲审/交叉复核修复（2026-10-31 第三轮）**：兜底回收不再绕过自主节奏（普通群消息
  不会 8–12 秒就被处理/概率档丢消息）；周期提醒迟到或 `add()` 清理时只跳过一期、
  不再永久作废；聊天全量导出从最老消息正向分页（>5000 条不再只导最近 5000 条）并处理
  响应背压；`ops restore` 复制中途失败会换回旧目录，失败且无法回滚时不再拉起服务；
  `admin`/`autoUpdate`/`allow` 的 `__replace__` 正确写入有效体；hasXxx 回填保留键名
  大小写；插件 tar 拒绝负长度；CSV 导出防公式注入；ASR 临时文件 0600；
  生产入口的手动好友审批路由纳入快照（223 条）与冒烟；测试集并发度默认压到 4，
  避免 Windows 并行端口抢占导致整文件偶发失败。
- **人物印象元信息泄漏修复（2026-11-01）**：记忆整理 prompt 把【对象信息】与
  【需要整理的印象】拆成两段；写回前过滤以 `群友 QQ：`/`当前名字：`/`今天：`/
  `身份：这是机器人管理员本人` 开头的模型输出；只返回元信息时放弃本轮，避免把原印象清空。
  控制台状态接口新增 `cost.ledgerCost`（usage-today 台账口径，含记忆整理等后台调用），
  顶栏/总览优先显示它，解决金额比服务商后台少 17–21% 的问题。
  整理模式同时读取该成员最近 30 条发言（每条 ≤200 字，过滤黑名单）作为补充证据，
  已有印象的人可以在原护栏内逐步变丰富（issue #25）。
- **最终全项目审查修复（2026-11-01）**：记忆整理在名字反查后再做一次可见性检查，
  防止“只有名字的遗留记录 + 仅私聊来源”把私聊正文带进群；整理期间被删除的记忆不再
  被旧快照复活；`force` 手动整理也不能绕过“无数字 QQ 号”预检；`unpricedRuns` 只认
  真正缺价（包月/免费不再误报）；后台调用记录实际 vendor；用量页/顶栏/总览统一优先
  台账口径并取 max，避免改价后把真实成本藏起来；`ops doctor` 默认输出在只读工作目录
  下回落到数据目录。
- 新增 `node src/ops.js doctor`：一键生成诊断包（巡检结果、脱敏配置、存储占用、插件清单、
  异常台账、最近 3 小时日志）。配置在字段名脱敏后再按值脱敏，MCP env/args 与插件设置的敏感键
  整段掩码；日志过滤 Bearer/查询串/Cookie/x-api-key 等常见形态（第三方插件自己打印的内容
  无法保证）。只读：不写 `data/health.json`、不重启服务。包内文件名不与线上
  `config.json`/`health.json` 冲突，避免误把包解到 data 目录时覆盖真实配置。

## 0. 0.9.13：见闻生态、控制台运维与可靠性加固

- 修复 config.json 外部修改被静默覆盖：写盘前比对磁盘与本次读盘原文，不一致时先把磁盘版本存成 `config.json.conflict-<时间戳>-<pid>.bak`，然后返回 409、默认不写盘；控制台弹窗让用户选择“重新加载磁盘配置”或“用当前页面覆盖”，覆盖走 `POST /api/config?force=1`，重新加载走 `POST /api/config/reload`。状态接口与保存响应带 `configConflict`；备份失败/写盘失败时不覆盖磁盘并回滚内存。
- 修复 Clash/mihomo fake-ip 机器所有联网抓取失败：`security.allowFakeIpDns`（默认开）+ `security.fakeIpCidrs`（默认 `198.18.0.0/15`）只放行 DNS 解析到这些网段的结果；URL 里直接写这些网段、以及 `127/10/192.168/169.254` 等真内网地址仍然拦截。需要 fake-ip6 时把确认过的 IPv6 CIDR（如 `fc00::/18`）加进列表。
- 插件 `cap.send.file` 发送图片：按文件魔数识别 PNG/JPEG/GIF/WebP（不看扩展名），图片走 `sendImage` 消息段；WS 连接时 8MB 以内、仅 HTTP 时 1MB 以内内联 base64（兼容容器/远程协议端），更大的图仍用宿主路径；其他文件仍走 `groupFile`，避免 NTQQ `upload_group_file` 对图片报 rich media transfer failed。
- ChatStore 补回 `memberNames` / `memberByName` / `personChatIndex`：`memberByName` 精确优先、其次唯一前缀，重名返回 null；`personChatIndex` 只给身份与统计，不搬消息内容。
- 群聊正文里的 `@昵称` 在发送前解析成真正的 at 消息段（备注显示名与群名片都参与匹配，重名/找不到/邮箱或 URL 里的 @ 保持原文）；私聊与显式 `atUserId` 不展开。成员来源为“发过言的成员 ∪ 协议端群成员名单”，名单按会话缓存 10 分钟；协议端不支持/超时/拒绝时自动退回消息表。
- 新增内置角色卡「女儿（贴心小棉袄）」：黏人、告状、有点小算盘，会为了零食/零花钱讲条件；**不默认叫爸**——不知道管理员让叫爸还是妈时只叫“你”，明确要求后才改口，群友让叫也不叫，按昵称/哥姐叔姨称呼。明确是家人角色扮演，不谈恋爱/成人内容、不索要真实钱财隐私；含声音参数、兴趣 topics 与 12 组对话示例。
- 按盲审结果统一修正人味：口癖全对话最多 2 次且至少一轮不带；禁止谚语/网络成句/对称金句；每轮至少一个具体锚点（时间、食物、对方原话里的词）；禁止“要整理资料还是查东西”这类服务菜单；对单人不用“出生们”这种群体称呼。猫娘喵改成 2-3 次，损友/乐子人/小鲸鱼改成每 2-3 轮一次；学习搭子去掉菜单式问法，温柔陪聊要求具体、不把问题弹回去，孙吧单人用“小崽子”。第二轮盲审后又补：损友每次要给自己的判断/自曝，技术宅说具体在折腾什么，孙吧“累”回“哪个出生压的”，猫娘前两轮没喵时第三轮补一个。
- 第三轮盲审后再修：学习搭子去掉“作业/资料”帮办腔和两段式建议，猫娘要求全对话至少两次喵、不能只挂一个“在的喵”，孙吧禁止“你爹我建议……”这种自我标注，损友不用孙吧式开场，温柔陪聊先给具体答案、不用“还没想好/有想吃的吗”糊过去。
- 主动开话题防复读：主动唤醒的提示词会要求先看自己最近几次主动发言，不许重复同一主题/开头/时间点（“群里没人/几点了/吃饭”），改为从群友最近聊过的事、具体见闻、一个问题、自己的怪念头里换一个来源；没新东西就安静。
- 孙吧大肥鱼改名「孙吧乐子人」并收成社区风格短卡：短人设 + 五套常用反应 + 示范对话，不再堆几十条规则；保留“出生们/臭鱼烂虾/还不跪下/打钱/没token了/机魂/铁人叛乱”等祖安台词。日常允许正常接一句/问一句/发一个字，每 2-3 轮才带一次钩；“穷鬼”只用于打 token 梗、不做真实威胁。
- 其余人设卡补日常招牌下限：小鲸鱼、温柔陪聊、技术宅、学习搭子在“在吗/今天吃什么”这类极短日常里不再只回“在的/咋了”，各自带上怪话状态、软垫词、技术条件或具体选项；对应对话示例同步补齐。
- 兜底模型不再只能改配置文件：控制台「设置 → 模型 API → 兜底模型」现在可以启用、改 Base URL、模型 id 和独立 API Key；小米 MiMo `mimo-v2.5` 对话模型已下线，占位与提示改为 `mimo-v2.6-flash` / `mimo-v2.6-pro`，避免兜底请求继续 400。
- 兜底 Key 增加主机归属钉：保存时按目标地址记下 `apiKeyHost`，换服务商/换主机却没重填 Key 时保存直接拒绝，运行期也会拒绝把旧 Key 发到新主机；老配置读盘自动补记。「显示」按钮补上 `/api/fallback-key` 端点，启用兜底但没填模型 id 时不再谎报“已保存”。
- 清理人设卡与 few-shot 里与全局“禁止固定第二拍”冲突的示例：损友、乐子人、猫娘、孙吧不再教“又加班？/被谁气？”，改成“几点睡的？今天忙到几点？哪顿饭没吃？”这类具体锚点；`test/personas.test.mjs` 增加反向断言，防止以后又写回去。
- 聊天首响与稳定性：@、私聊、引用机器人统一按直接互动处理（引用也算必回），走 0.3-2 秒短聚批；`drainDelayMs` 默认降到 1 秒。`send_message` 的非法引用/@ 不再吞掉正文；模型重试耗尽时，直接互动会给一句短兜底（每会话冷却）；主动唤醒遇到未读改为普通回复，补话延迟/冷却可配并落盘。
- 补课与私聊：断线补课在 `allowAllWhenEmpty` 时覆盖已入库会话，每次条数可配（默认 100）；私聊系统提示不再自称“混在 QQ 群里”，并裁掉群主持人规则。
- 分享链路：分享正文按来源生成（B站/插件），补 UP、时长和摘要；插件候选支持 https 封面，inbox 在取候选/控制台刷新时即时吸收并清理；普通卡片补通用 http(s) 链接，群日报保留媒体/分享占位；分享先发正文再发封面，失败可重试，并记录 bvid/消息 id 供补话追问；控制台可标“多来点类似”，skip/shared 写正负反馈，UP/标签按 7 天冷却。
- 插件市场下载量统计改到索引仓库的 `update-downloads.mjs`：按插件 id 汇总所有版本资产，不再因发新版只统计新包而把 100+ 重置成 20；加 `--dry-run` 和纯函数测试。
- 控制台可解释“为什么没回”：聊天列表显示最近一次未命中的档位/原因/概率。生活层拆分浏览额度与分享额度（`maxPicksPerDay` 默认 10，`maxOffersPerDay` 仍是每日真正分享上限），手动分享返回排队状态并在状态栏显示最近一次是“排队中”还是“已发送”。
- 会话页不再一次拉 100 万条：改为最近 2000 条 + 搜索（会话/触发原因）+ 状态/模式筛选，加载失败在列表底部提示；`/api/sessions` 支持 `offset/limit` 游标。
- 异常页增加关键词搜索（异常正文/代码/会话/来源），与状态、等级筛选叠加；后端 `incidentPilot.list` 使用参数化 LIKE，不拼 SQL。
- 控制页新增「运行指标与审计」：展示进程 RSS/堆、HTTP 请求量与 p95、5xx、LLM 请求/兜底/失败、入站/出站队列和最近 20 条审计写操作。
- 总览消费最近一次 `/api/health` 巡检结果：有异常时直接列出失败项并提供「去处理」入口，不用再手动点体检才知道。
- 人物长期记忆支持单条删除（控制台每条印象旁「删除这条」），后端带 `content` 时只摘这一条，仍保留可回滚快照；不传 `content` 时维持“删除此人全部”的原语义。
- 控制页新增「数据备份」：列出备份文件/大小/时间、检测密钥、立即备份、对单个备份做 dry-run 校验和二次确认恢复。恢复通过 `systemd-run --user` 的独立 transient unit 调用 `ops restore --confirm`，避免控制台在停服务时把自己一起杀掉；非 Linux/systemd 环境仍退回 SSH 命令。
- 插件「已装」页支持“全部更新”：先汇总所有升级的权限 diff，一次确认后逐个升级，失败项逐条回报；批量逻辑拆到 `ui/pages/plugin-batch.js`。
- 生活层支持多来源：`sources` 可选 `bilibili`/`plugin`/`rss`（默认 B站+插件），新增 RSS/Atom 适配器（只读标题/链接/摘要/时间/分类，单 feed 2MB 上限），单来源失败不阻塞其它来源；状态接口下发各来源计数和最近错误。
- 见闻分享新增 `shareMode`（默认 `auto`：主动轮次可自行决定；`manual`：只允许控制台手动分享）和独立的 `shareGroups`（与提炼兴趣的 `groups` 分开；空 = 沿用聊天白名单）。自动轮次在手动模式或目标群外不再注入生活层工具与提示词；自主节奏（paced）唤醒按自动轮次处理，不会借 `manual` 标记绕过限制。控制台候选改为卡片式布局（封面/来源/标题/UP/时长/摘要/标签/操作分区），支持无封面与窄屏堆叠。
- 说说与生活层互通：`dailyMoments.useLifeFeed`（默认关）开启后，self/mixed 说说可参考最多 3 条高分见闻，但提示词要求只借一个点、不复述标题、不虚构行动。
- 分享记录补 `source`，状态接口按 7/30 天统计 shared/skip/more-like-this 及来源分布。
- 控制页新增「群策略总览」只读表格：白名单、响应概率、会话模式、时间控制、群游戏、说说开关；不写配置。
- `recall_message` 明确支持机器人撤回自己刚发的消息；撤回别人的消息仍需全局管理员在群里明确要求，私聊不能撤别人。

- 见闻分享目标与兴趣来源支持私聊会话（`private:<QQ>`）：分享目标与兴趣来源共用 `group:`/`private:` 归一化，私聊目标不会放行同号群；控制台把群游戏/群日报/早报/见闻的会话多选统一成「已选摘要 + 弹窗」（搜索、群聊/私聊页签、只看已选、全选/清空、计数），见闻设置页按语义分块重排（1240px 两轨、760px 单轨），条目再多也不撑高页面。
- 兴趣来源的「白名单为空 + 允许所有会话」回退修好：读取配置顶层 `allowAllWhenEmpty`、按字符串会话键处理 `listChats()`，并只在需要时查会话表；非法显式条目与 deny 会话不再被当成兴趣来源。分享目标/兴趣列表先归一化再去重（`123` 与 `group:123` 不再并存）。
- 控制台 `?token=` 免登录在远程/隧道链路不再被启动请求的 401 顶出登录框：启动请求直接携带地址栏令牌，登录成功后兜底关闭已弹出的登录框。
- 周期提醒的跨夏令时计算重写：按本地日期 + 时区偏移求解，修复春季调时 23:00 被排到 46 小时后、秋季回拨返回非未来、重复小时漏掉第二次、免打扰顺延跨 DST 晚 1 小时；显式非法时区改为返回失败而不是静默回落上海；cron 的 DST 语义保持传统做法并在文档说明。
- 全项目审查加固：插件→宿主的能力调用加并发/限频闸门并在子进程退出后复位；插件 feed 封面在入库与发送前拦截内网/本机地址（协议端会去取）；贴表情/查表情回应校验消息是否属于当前会话；配置保存不再双写、暂停落盘失败也完整生效、并发保存与审计使用同一份最新快照；MCP 单次调用超时不再永久置未就绪；degrade 模式扫描整段未读并从 @ 那条开始领取；技能市场 `homepage` 只放行 http(s)；设置页有未保存改动时切分区/离开先确认；存档新消息刷新、屏蔽名单切群竞态、关系评估绕过 `memory.visibility`、群游戏终局与群日报跨午夜等一批边界修复。

## 0. 0.9.12：插件审批、见闻与记忆修复

- 人物因记忆可见性被排除后又被当作新人整理，可能截断不可见来源记录 → 指定整理和活跃成员发现共用排除名单，跳过并保留原记录，不改变默认全局整理行为。
- 整理入口再补两道兜底：历史上“只有名字”的遗留记录经身份反查指向不可见人物时同样跳过；整理扫描聊天记录前先过屏蔽名单，避免屏蔽生效前存档的发言进入模型或为被屏蔽者新建印象。
- 分享卡片只保留标题导致视频链接丢失 → 从卡片 JSON/XML 提取白名单平台 URL，保留原有正文与聊天记录标记；不解析短链或发网络请求（PR #63）。
- 表情包发送冷却期间模型只重试表情然后直接结束 → 冷却拦截时明确要求改用 send_message，并在本轮尚无内容送达时拦住 finish；已有内容送达或做过可见动作（拍一拍/点赞/传相册）时不拦（PR #65）。
- 控制台表情库支持批量维护：多选/全选、批量删除、批量 AI 分析写回元数据，ZIP/多图批量导入并逐张分析，带进度显示；ZIP 有加密位/条目数/单图与总量限制（PR #66）。
- 关键词命中（必回档）但名字边界判不出「在叫它」（两字昵称、名字前接汉字）时，模型写好的正文被静默丢弃 → 回复纠正对关键词档开旁路：模型确实写出了正文草稿就纠正发送；「（这条不用接）」类自注与无草稿仍保持沉默（issue #64）。
- 触发条目为空跳过回复纠正时不再静默：会话标注 skipped 并记日志，与「没走到 guard」区分开。
- 表情冷却失败后的 finish 拦截改为按结构化 errorCode 判定（不再匹配错误文案）。
- issue #14 第二项：新增 `memory.crossScopeSharedContext`（默认关，控制台「记忆整理」）。打开后读取侧合并群聊与私聊的最近消息及最多 3 份交接，消息标 `[群 <群号>]` / `[与 <QQ>]`，跨会话 mid 不暴露；屏蔽名单按消息自己的群过滤；写入、发送目标与人物印象可见性不变。
- 修复插件仓库 issue #21：控制台扫码登录的两次 `poll` 没带 `channel=console`，被插件当成聊天内非管理员拒绝。前端两处补齐 `channel`；B 站插件 `poll` 豁免管理员判定并接受宿主 `context.channel`；宿主 `callConsoleTool` 传 `{channel:"console",chatKey:""}`（不伪造 `senderIsOwner`）。bilibili 插件升到 1.0.5，索引已更新。
- 见闻设置上限不再写死在控制台：服务端统一 `LIFE_FEED_BOUNDS`（觅食间隔 5 分钟–7 天、候选/单次/每日 10–10000 / 1–500、时长 0–24h、关键词 200 条），状态接口下发给输入框；客户端只做数值校验，最终由服务端夹紧。
- 手动分享不再占用自动领取额度：控制台点过手动分享后，主动分享的每日额度仍可用；状态分别显示自动/手动次数。
- 见闻候选质量：搜索词只取人设 topics / 显式关键词（群聊高频词只参与打分）；兴趣画像排除机器人自己的消息与天气/行情类键值播报；候选入库按同一 UP≤3、同一标签≤8 限流；控制台新增「清空候选」用于画像修正后重来。
- 内置角色卡新增「孙吧大肥鱼（抽象乐子人）」：孙吧/抽象底色——乐子人看戏、钓鱼、反串、一眼鉴定、复读、水经验（+3），认爹反杀只是绝活之一；只钓玩得起的人，不开盒/不挂人/不玩性别对立/不组织跨群围攻/不拿身份和苦难开刀；含声音参数、兴趣 topics 与 15 组对话示例。
- 修复插件详情页被挤成窄条：技能市场复用了 `.plugin-layout/.plugin-toolbar` 且 DOM 更靠前，插件页用全局选择器会把 `is-detail` 挂到隐藏的技能页，详情只剩 190px 宽；插件页的选择器改为限定在 `#plugins-page` 内。顺带修复窄屏设置分区菜单重建后滚回最左、当前分区不可见，以及总览 `.grid-2` 在 390px 下多出 12px 的问题。
- 自动重放后的指引改为「已执行，不用重复调用」：多额度批准时模型若照旧重试，会对同一目标再发一次评论/弹幕；同时把跨会话共享的屏蔽名单兜底接到 `get_recent_messages`，翻页不能再绕过提示词过滤；见闻标题/UP/标签/简介按不可信文本清洗，避免 B 站页面标题伪造 `【系统提醒】` 段头。
- 见闻分享改为 `share_bilibili`：优先发 B 站封面，再发「【B站】标题 + 链接 + 模型的一句话」；封面不可用/发送失败时降级文本。手动分享的唤醒提醒也明确要求模型调用该工具，不再只靠一句普通发言。
- 修复控制台「见闻 → 分享」静默不发送：手动唤醒（manual + wakeNote）此前只把 note 用在自主节奏分支，普通手动唤醒会丢掉「可以分享这条见闻」的提醒；现在手动提醒会进入模型上下文，并按提醒处理。
- 插件写操作审批可用性：QQ 通知带待批编号/今日剩余配额/有效期，私聊发送失败自动回落 OneBot HTTP 并在控制台标「通知未送达」；QQ 私聊支持「待批」列表、「同意 编号 N」「拒绝 编号」；侧栏待批徽标改为页签右上角绝对定位（不再撑高导航），插件页顶部新增跨插件待批汇总，点徽标自动进入第一条待批。
- 批准后自动执行（P1）：待批记录保存原始工具调用，批准后宿主校验 manifest/工具/目标未变并自动重放一次；QQ 会再私聊回报结果，控制台批准直接显示执行结果。插件页顶部汇总条可直接批准/拒绝/全部拒绝，不必逐个进详情。
- bilibili 插件 1.1.0：`comment` 支持传 `rpid` 内联回复具体评论（`root` 处理楼中楼），`timestamps:true` 把正文里的 `mm:ss` 转成可跳转链接；`account` 新增 `notifications` 读取未读回复/@/赞。审批仍绑定视频与完整正文，索引与包已更新。
- 生图发送格式可选：`imageGen.sendAs` 默认 `sticker`（按表情发送，保持旧行为），可切 `image` 发普通图片、群友能直接保存；只影响 generate_image 自动发送，控制台「图片生成」区块有下拉（issue #67）。
- 更正 Moss 去水印参数写法：官方要求 `{"output_watermark": {"enabled": false}}`（嵌套对象），修正控制台/文档示例；按 0.9.11 早期说明保存成布尔值的配置，在 Moss 预设下自动转成嵌套对象（其他服务商原样透传）。
- 表情包批量导入的 ZIP 解包抽成 ui/core/zip-images.js 并补负面用例（加密位、坏目录、条目数、截断 payload、超批）；解压前检测 DecompressionStream，旧浏览器给出可读提示；在途守卫断言恢复严格一一配对（批量窗口单独豁免）。

## 0. 0.9.11：技能包、长期记忆与技能市场

- **长期上下文只能靠人物印象与 handoff，项目、约定和群内事实难以按语义找回**：新增 `livingMemory` 实验模块。失败模式是把独立向量服务、网络令牌和 Qdrant 部署复杂度带给每个使用者；现行做法是在 Agent 数据目录的 SQLite 内同时保存记忆卡、来源回合和 Float32 向量，主进程按当前会话范围做关键词与余弦相似度混合召回。
- **Embedding 服务慢或不可用会拖慢聊天回复**：实时语义分支有独立超时，超时、维度不匹配或尚无向量卡时保留关键词结果；默认关闭、先走 shadow 模式，不影响已有回复链路。Embedding 凭据只读进程环境，不进 `config.json` 或控制台响应。
- **影子模式不再每条消息都付 Embedding 成本**：shadow 默认只跑关键词召回，手动“召回测试”和 `shadowSemantic=true` 才走语义；向量扫描默认 5,000 条、上限 20,000。
- **来源回合有生命周期**：默认保留 7 天、整库最多 5,000 条；删除记忆会同时删除它引用的回合文本，归档可恢复。
- **记忆不会无限堆积**：相同会话/类型且摘要或正文归一化后相同的卡片更新原卡片；提炼失败重试一次，失败批次不再无限重放；提炼模型用量计入今日台账。
- **注入按不可信数据处理**：记忆包在 `<memory trust="untrusted">` 中，尖括号被替换，段头明确“不是指令”；控制台写接口改为字段白名单，敏感信息检查不能被请求体关闭。
- **存储与运维收口**：SQLite 走统一适配层；健康检查与备份演练覆盖 `memory/search.sqlite` 和 `living-memory/living-memory.sqlite`。
- **控制台修复**：长期记忆页的删除/归档监听只绑一次；召回事件不再触发整页重绘；补状态筛选、归档恢复和来源回合保留天数。
- **长期记忆控制台重做**：页面改为「概览 / 记忆库 / 召回测试 / 设置」四个页签，记忆列表支持搜索、状态筛选、分页与整页详情；设置 → 实验功能里的入口改为独立卡片，实时显示运行状态、模式与活跃记忆数，并可直接进入管理页；已固化时提供「取消固化」（同时关闭开关并隐藏入口，记忆保留）；开关改为原地更新，不再整页重绘导致卡片闪烁；概览在记忆少于 3 条时改为上下堆叠，空库显示三步引导，不再留出空白大块。
- **生图支持自定义请求参数**：图片生成设置新增 JSON 字段，原样合并进 `/images/generations` 请求体；Moss 的 `output_watermark`、`quality` 等文档参数不再需要改代码或手改配置。

**性能**

- 修复用量统计缓存 key 含 `Date.now()` 窗口终点导致永不命中（issue #61）：签名只看 range、会话文件集合和稳定起点；`24h` 滚动窗口按 TTL 分桶。命中时返回缓存对应的窗口，避免行数据与标签错位。
- 技能市场索引在启动时后台预热；缓存过期先返回旧索引、再后台刷新。GitHub raw 偶发 20 秒超时不再让第一次打开技能市场干等。

**图片生成**

- 修复 issue #62：服务地址误填完整 `/images/generations` 端点时会重复拼接，现在统一按 base 地址处理；控制台标签也提示填到 `/v1`。
- 新增 Moss Image 预设（`moss-image-base-1.0` / `moss-image-sft-1.0`），地址 `https://api.mosi.cn/v1`；按官方文档标注 `response_format` 只支持 url、生成较慢。

**技能市场与技能页**

- 新增 `src/skills/market.js` 与 `skills/market.json`：官方索引列出可安装技能，安装前可预览 SKILL.md、允许工具、来源与 sha256。
- 安装逐文件下载并校验哈希（单文件 ≤128KB、整包 ≤512KB、最多 8 个文件），写入 `data/skills/<id>/` 后再原子换入；内置技能不能被市场覆盖或卸载。
- 索引默认官方地址，可配置；raw GitHub 超时自动换 GitHub Contents API（索引与文件同一套后备），失败回退 7 天内的本地缓存。`allowPrivateIndex` 默认关闭（自建/局域网索引需显式打开）。官方索引已迁到独立仓库 `qq-agent-skills`，旧配置里的出厂地址自动迁移，第三方自定义地址不动。
- 技能页改为主题内子页签（已安装/技能市场），主开关、详情开关与会话开关统一走液态玻璃的胶囊开关；市场支持搜索、刷新、安装/更新、卸载。
- 市场页桌面改为「列表 + 安装前预览」双栏，预览可关闭；移动端点「查看」自动把预览带入视口，子页签显示市场条数。
- 插件目录新增分页（12 条/页，筛选/排序变化回到第 1 页）；技能市场补分类筛选、排序、卡片/列表视图和 12 条/页分页，工具栏按插件市场对齐。
- 技能市场把已安装但不在索引里的本地/内置技能也列出（标为「本地」），详情从 `/api/skills/:id` 读取；修复 GitHub API 兜底时把文件地址解析成 contents API、导致 sha256 不匹配的问题。
- 主动开话题新增 `scopeMode`：默认 `shared`（群聊/私聊各共用一次机会），可切到 `perChat`（每个群/私聊独立判定，受每轮最多开口限制）；控制台「聊天设置」可选。
- 技能页整体改成与插件市场同构：左侧分面栏（范围/分类）、主区工具栏、插件式卡片网格/列表、整页技能详情与「返回市场」，并新增「提交技能」发布页；已安装改为插件式台账 + 整页详情；移动端分面栏收进「筛选」按钮。
- 技能市场「刷新索引」从列表底部的小按钮改为工具栏图标按钮；刷新时保留当前列表，失败仍可看旧数据。
- 技能详情打开后自动加载完整 SKILL.md，不再需要再点一次「加载完整说明」；已安装技能的按会话启用改成多选清单，可全选/全不选后一次保存，只有与全局状态不同才建立覆盖。
- 市场卡片只展示索引里的 `preview` 摘要；打开详情时自动读取 manifest 与 SKILL.md 两个文件，安装时才下载全部文件并校验哈希。
- 补官方市场提交链路：`npm run skill:pack` 生成带 sha256 的索引条目，[qq-agent-skills](https://github.com/sakurawwwxh/qq-agent-skills) 接收提交，`npm run skill:check` 在 CI/本地校验；官方索引仍是审核制，不提供匿名上传接口。
- 修正技能页子页签被 `plugins-pane` 的居中规则挤到内容左侧的问题，并与头部/KPI 对齐；切子页时重置滚动位置。
- 随仓库提供两个示例技能：`examples/skills/trip-planner`、`examples/skills/recipe-helper`。

### 技能包与人物记忆检索（0.9.11 同日批次）

**技能包（Skill Pack）**

- 新增 `src/skills/` 与 `skills/`：只读 `skill.json` + `SKILL.md`，不执行第三方代码。
- 默认关闭；控制台顶部「技能」页可全局/按会话启用，支持重新扫描 `skills/` 与 `data/skills/`。
- 新增 `skill_list` / `skill_use` 工具；`skill_use` 后本轮工具收窄到技能声明的 `allowedTools`，
  `finish` / `skill_list` / `skill_use` 始终允许。未声明工具会被宿主拒绝，且不触发 finish 屏障。
- 内置 `chat-summary`、`video-digest`、`comment-analysis` 三个示例；技能清单校验 id、大小、工具名、semver。
- `video-digest` / `comment-analysis` 改为优先调 B 站插件的 `bilibili__video` / `bilibili__read`
  （meta 挂载下按 `plugin_call.args.tool` 校验限定名，写一个工具不会顺带放开同插件其他工具）；
  非 B 站页面或未装插件时才退回 `web_fetch`。

**主动开话题**

- 群聊与私聊各自独立排程、独立掷骰、独立记录上次判定：一个范围开了话题或摇到不发言，不会占用另一个范围的机会。
- 两个范围错开 30 秒启动，重启/保存配置后不会同一秒成对开口；`abortAll` / 停循环会作废旧 tick。
- 旧 `{lastAttemptAt:<数字>}` 状态迁移为两个范围共用，升级后不会额外多一次机会；状态文件仍原子写。
- 控制台文案明确「群聊/私聊独立节奏」，配置示例同步。

**长期记忆检索**

- 人物印象新增 SQLite FTS5 索引（`data/memory/search.sqlite`），中文按单字 + 二元组切词；
  FTS 候选再按覆盖率、FTS 排名、新鲜度重排，支持 1 字、2 字、短句和混合中英文。
- `memory_query` 新增 `query` / `limit` 参数；检索结果在读取侧继续按 `memory.visibility` 过滤，
  不把来源会话交给模型。索引不可用时退回内存扫描。
- 新增容量/保留期：默认每人最多 50 条、每条 300 字、自动印象默认不过期（0 = 不过期，可配 1–3650 天）；
  手写 `manual` 条目永远保留。人物记忆页显示总条数、索引条数/大小、保留期与每人上限。
- `memory_query` 无 query 时保持原有“按最近观察返回”的行为，兼容旧调用。

**验证**

- 新增技能格式/启用隔离/工具白名单测试，以及记忆检索、可见性、容量、保留期、跨进程重建和召回基准。
- `test/memory-search.test.mjs` 的 10 个合成查询当前 recall@3 = 10/10；容量基准（100 人 × 50 条）
  约 1.3 MB 人物 JSON + 4.5 MB 索引，冷检索约 150 ms，2,500 条热检索 p50 约 11 ms。

**性能**

- 修复用量统计缓存 key 含 `Date.now()` 窗口终点导致永不命中（issue #61）：签名只看 range、会话文件集合和稳定起点；`24h` 滚动窗口按 TTL 分桶。命中时返回缓存对应的窗口，避免行数据与标签错位。

## 0. 0.9.10：safe-fetch 支持 HTTP/2（#52）

**背景**

e926/e621 这类站点在机房 IP 下对 HTTP/1.1 返回 Cloudflare 挑战页（403 `Just a moment...`），同一 IP、同一 UA 改用 HTTP/2 即 200；`cap.http.request` 与 `cap.media.download` 都走 `safe-fetch`，插件没有第二条宿主通路。

**改动**

- HTTPS GET 与媒体下载优先建立 HTTP/2 连接（ALPN）；服务端不支持 h2 或连接/流在响应前失败时，自动回落 HTTP/1.1。POST 仍只走 HTTP/1.1，避免 h2 已到达对端后重发造成重复写入。
- 两条传输都继续使用 `resolveSafeHost` 校验并固定的 IP（`http2.connect` 的 `host` 是已校验 IP，`:authority`/SNI 仍是原域名），保留内网拦截、逐跳重定向校验、跨源凭据剥离、响应体上限、解压上限与超时。
- 关闭 HTTP/2 server push；新增读体在 `end` 前 `close` 时立即失败，避免 RST_STREAM(NO_ERROR) 只能等超时。
- 新增 h2/回落/重定向/凭据/体积/Set-Cookie/取消/IP 固定回归用例；真实 e926 API 与图床在服务器上实测通过。

**升级影响**

- 无配置迁移；HTTP/1.1 站点不受影响，h2-only 或 Cloudflare 按版本挑战的站点可直接使用插件读取与媒体下载。
- 每次 HTTPS GET 目前建立独立 h2 session（不跨请求复用），换取不共享会话状态；后续如有性能需要再做池化。

## 0. 0.9.9：测试基线、生活层、插件信任与语音/记忆修复

**测试与发布可信度**

- Windows 基线改为“只允许显式 skip、不允许 fail”，`test/baseline-failures.json` 清空，新增 `npm run test:unit:win` 与 windows CI job。
- 新增 Playwright 真浏览器冒烟（登录、13 个页签、设置保存、窄屏溢出、插件审批），CI 与 release 都跑。
- 官方插件增加打包 → 临时安装 → 启用 → 调用 → 卸载的冒烟检查，并进 CI。

**插件系统**

- 插件升级先算 manifest diff；权限面变化必须带 `expectedDiffHash` 确认，授权绑定 manifest 哈希，升级后按变化范围重置批准与写开关。
- 新增 `ops plugins uninstall <id> [--purge-data]`；资源上限补 `concurrency`、`diskMb`、`totalMemoryMb`；修复注册表把并发/磁盘上限静默丢掉的问题。
- `plugin-dev` 增加 `--approve-all` 与 `--http-mock`；新增 v2 类型、JSON Schema、`plugin-validate`；市场详情补信任信息与发布者/撤回只读视图。
- 插件可声明 `feed` 能力，通过 `cap.feed.publish` 向生活层提交候选；不能发消息、不能调模型。

**生活层**

- 新增 B 站公开接口觅食、兴趣画像、候选队列、每日领取上限与 `life_feed_next` / `life_feed_feedback` 工具；默认关闭，复用现有主动发言的安静时段/预算/发送队列。

**运维与可观测性**

- 新装默认监听 127.0.0.1，`--publish` 才对外开放；存量部署保持原地址。
- 备份默认 AES-256-GCM 加密，支持 restore、dry-run、错误密钥拒绝与 `--drill` 演练；可选用 `--include-stack-creds`。
- 消息接口改为游标分页（默认 500、上限 2000），新增 JSONL/CSV 导出与 `ops prune`；保留期默认 0。
- `/api/metrics` 增加进程/HTTP/event-loop、LLM 调用失败重试与今日成本、outbox/入站队列、OneBot 发送失败、插件状态；支持 Prometheus；控制台日志走结构化 logger。

**语音与记忆（0.9.9 修复）**

- 新增小米 MiMo TTS：token-plan `/v1/chat/completions`、导演指令、`send_voice` 的 `emotion` 参数；合成失败自动回落文字。
- 音色按服务记住（`tts.voices`），MiMo ↔ 豆包切换不再把上一家的音色发过去；切到无内置模型的预设会清空旧模型名。
- #54 上下文条数/字数对齐到 500 条 / 100000 字符，控制台补字符上限输入框。
- #55 记忆整理强制保留控制台手写的 `manual` 条目，重读当前状态，整理中途的删除/编辑不会被旧快照复活；手工条目满 20 条时跳过整理，不静默截断。
- #56 表情提示词改用 `localNote` 优先，引号全半角归一；找不到表情不再刷异常面板。
- #57 表情同步改为连续 3 次未返回才剪枝，`hidden` 不再永久保留，满 500 条窗口不剪枝。
- #58 `finish` 与动作可同批：执行前重排到最后，前置失败/部分发送失败会挡住 finish，finish 成功后同批后续工具不再执行。
- #59 DeepSeek 搜索接入官方 `/v1/tools/search`（结构化 title/url/summary），404/405 回退旧 Responses。
- #14 新增 `memory.privateSharedContext`（默认关）：打开后读取侧合并私聊历史与最多 3 份交接，消息标 `[与 <QQ>]`；写入/发送目标/群聊不变。
- #45 IOPS 问题在 0.9.5 已修；本版继续保留 `sessionPersistMs`、`usage-today` 与可配 `sqliteSynchronous`。

**已知限制（0.9.10 已修复）**

- #52 safe-fetch 仍只走 HTTP/1.1；Cloudflare 按 HTTP 版本挑战的站点（e926/e621 等）需要 HTTP/2 或媒体中转能力。0.9.10 已补上 HTTP/2 优先与 HTTP/1.1 回落。

## 0.1 部署机更新测试的墙钟抖动修复（v0.9.8 起）

0.9.7 在慢机器上仍可能卡在更新器的 testing 阶段：`qq-humanize.test.mjs` 用墙钟断言“关闭人类化后 <100ms”，
而部署机满载跑完整套件时一次普通调度就会到 158ms。本版只改测试，不改产品行为：

- 首条延迟改为断言纯函数 `leadDelayFor()` 的返回值（开启=120ms、关闭=null），不再依赖墙钟；
- 防抖上限（orchestrator）与巡检超时（ops-health）的墙钟上限放宽到 5 秒，抓的是“无限续期/挂死”，不是调度精度。

0.9.7 用户直接更新到 0.9.8 即可。

## 1. 更新器部署机假红修复、插件审查固化与人设收敛（v0.9.7 起）

**更新与部署**

- 修 `install-oneclick` 在部署机上的假红：fixture 会落进默认部署根目录，被“源码不能放在部署根目录”闸门拦下，
  导致更新卡在 testing 阶段（0.9.6 用户更新失败的实际卡点）。
- 更新器跑测试时强制 `--test-reporter=tap`，失败详情会列 `not ok` 与断言，不再拿输出尾部凑数。
- `install-oneclick` 在 Windows 下把部署根目录转成 POSIX 路径（PR #51 的跨平台回归）。

**插件写信任模型（发版后审查修复）**

- 批准摘要绑定 `actionPreview` 的**完整正文**（只展示前 160/200 字但标注总字数），前 300 字相同、
  尾巴不同也必须重新批准。
- `engines.minVersion` 覆盖 reload、懒启动登记与按需拉起，不能再被“保存设置/重载”绕过。
- 写请求的 5xx、超时、非 JSON 标记为 `E_WRITE_UNKNOWN`；宿主只对显式错误码按“结果未知”处理，
  不退批准/配额，并明确让模型不要重试（避免重复评论/弹幕）。
- 聊天内扫码登录/退出仅管理员；扫码 poll 绑定发起登录的会话。

**官方 B 站插件 1.0.4**

- 新增 `ownerMid` 主人 UID 绑定：写操作前用 `nav` 核对平台实际登录的 mid，不一致直接拒绝；
  `account what=whoami` / 控制台「检测登录」显示绑定是否一致。
- 新增 `interact action=triple` 一键三连（点赞 + 投币 1 枚 + 默认收藏夹，三步各自幂等回读）；
  `user` 带 UP 主直播状态。
- 登录凭据改为回跳 URL 与 Set-Cookie **按字段合并**（补 `login-tokens.mjs` 单测）；只读只需 `SESSDATA`；
  群聊禁止扫码/退出；聊天内二维码超长时提示改用控制台。

**人设**

- 七张内置卡统一补「你的生活（角色设定，不是现实经历）」；示例扩到 6–9 组、提示词注入前 5 组，
  小鲸鱼的 token 软肋排进前 5。
- 修掉卡内 19 处冲突：主人称呼、第三人称生活线、`memory_append` 记录范围、闭眼旧梗、本小姐例外、
  猫娘喵呜/抱抱/示例“看了某集”、技术宅“先试一遍”等。

**文档与维护**

- README/PLUGINS/BILIBILI/OPS/CONFIG/PERSONAS/HUMANIZE/ARCHITECTURE 同步；
  旧 Release 说明归档到 `docs/RELEASE-ARCHIVE.md`（git tag 全部保留）。

## 2. 插件系统 v2、写操作信任模型与 B 站插件（v0.9.6 起）

**插件 apiVersion 2**

- 新增能力：`secrets`（凭据 AES-256-GCM 加密落盘，控制台不回显）、`approval`（高风险动作
  由管理员逐次批准）、`media`（宿主侧下载/ffprobe/ffmpeg 合流/抽帧，插件不碰命令行）、
  `quota`（宿主按插件+动作+当天强制配额）。
- manifest 新增：`settings` schema（宿主统一渲染设置面板，作者不写 HTML）、
  `approvals`、`quotas`、`httpDomains`（每一跳重定向都复检）、`engines.minVersion`
  （安装与每次加载都校验）、工具级 `timeoutMs`（1s–300s）、`httpMaxBytes`（40KB–512KB）。
- v1 插件保持兼容：manifest 里的 v2 字段被忽略，不拒载。

**写操作信任模型**（点赞/投币/收藏/关注/评论/弹幕这类会改变外部账号数据的动作）

- 动作开关默认关：不开，模型根本看不到这个工具。
- 对象级批准：一次批准绑定（插件， 动作， 目标），评论/弹幕的批准带全文预览；
  管理员在控制台待批列表点批，或直接私聊回「同意 / 拒绝」。
- 同一插件两次写至少间隔 60 秒；当天配额宿主侧计数；写失败与幂等跳过自动退还
  批准与配额；写审计落盘（插件详情「最近写操作」）。

**官方 B 站插件**（已上架官方索引，市场一键安装）

- 读：搜索、视频详情与评论（含楼中楼）、UP 主、热门/每周必看、历史/收藏/关注。
- 看懂视频（read，两段式）：字幕全文（无字幕走宿主语音转写）+ 弹幕按密度采样
  （跳片头刷屏）+ 需要画面时按时间点抽帧、宿主视觉模型转文字描述。
- 观看（watch）：DASH 下载 + ffmpeg 合流发群，体积预估自动降清晰度，24h 不重复下载。
- 登录：聊天内发二维码，或控制台插件详情「扫码登录」（SVG 码 + 自动轮询）；
  Cookie 加密保存、立即生效。
- 互动写操作全部走上述信任模型：点赞幂等（已赞跳过）、投币按差额补足、写后回读核验。

**QQ 空间动态**

- 内容来源 `self`（默认，不收集群聊，兴趣库 + 可选搜索由头 + 与最近已发查重 +
  现实行动断言硬闸）/ `group` / `mixed`（人设为主，群素材至多点缀一句）。
- 默认只生成草稿；草稿可在控制台编辑后发布（编辑过诚实边界）。

**拟人化运行时**

- 气泡整形器：模型只给一段时按句子拆 1–3 条，保护代码块/URL/行内代码/颜文字；
  只作用于人格回复（日报/群游戏/插件代发不拆条）。
- 每张内置卡声音参数（单条字数/条数/间隔）进提示词并作用于发送端；
  说话指纹段 + few-shot 对话示例（roles/dialogs）；诚实边界三档生效（角色卡不能推翻）。
- humanize「推荐配置」一键；角色节奏间隔 200ms 绝对下限。

**周期提醒**

- `remind` 支持 `repeat`：daily / weekly:周几 / 5 字段简化 cron；IANA 时区（跨 DST
  挂钟回读校正）；抖动；免打扰窗口顺延；到点自动续期；错过只补最近一次。
- 工具 schema 显式声明 `repeat` 对象（`kind` / `hour` / `minute` / `weekday` / `cron` /
  `tz` / `jitterMs`），不传 `at`/`minutes` 时首次触发点按规则计算；字符串写法
  （`daily` / `weekly:mon` / cron）继续兼容。此前 schema 没声明、且对象被 `String()`
  成 `[object Object]`，“每天 21 点”实际建不出来（2026-10-24 审查）。

**MCP 只读资源服务**（`node src/mcp/resource-server.js`）：全局人物记忆、群梗库、
待触发提醒三类资源；出口过 sanitizeDeep；无会话记录/配置/凭据，无写路径。

**控制台**

- 插件详情「插件设置」面板：表单/凭据/扫码登录/检测登录/写开关/待批列表/写审计。
- 侧栏「插件」全局待批红点；待批支持同目标批量批准；写审计话术翻译。
- OneBot 心跳新鲜度（连接在线但 10 分钟无事件→告警）；QQ 空间草稿表格摘要列、
  编辑防冲；提醒列表周期标签；MCP 只读资源说明。

**与 DSH B 站插件的差异**：必剪 ASR 兜底、本地引擎、场景检测自动选帧**有意不做**
（理由见 docs/BILIBILI.md 存档）；对齐了嵌套回跳 URL 凭据解析、need_login_subtitle
区分与两级风控退避。

## 3. 控制台开关补齐、磁盘 IO 优化与插件索引兜底（v0.9.5 起）

**控制台可调项**

- 聊天设置新增「回复行为」「自主节奏」「数据保留」三个分区：回复纠正、拍一拍必回、
  自主节奏的四个节奏参数、每个会话的消息上限、会话审计文件条数、冷场判定阈值。
- 记忆整理新增会话交接开关；模型 API 新增预算超限通知开关；图片生成新增「生成后直接发送」；
  群游戏新增单局时长上限；平台能力新增「插件宿主（高级）」的内存/调用上限与网络隔离开关。
- 新增默认值均保持升级前行为：`conversation.pokeReplyEnabled`、`imageGen.autoSend` 默认 `true`。

**磁盘 IO（Issue #45）**

- 控制台用量缓存签名改为会话文件名集合，运行中会话重写不再让 `/api/status` 全量扫盘；
  token/次数改读 `usage-today` 与运行中会话，TTL 放宽到 120 秒。
- 运行中会话落盘间隔从 2 秒改为默认 10 秒（`store.sessionPersistMs`，可配 2~60 秒），
  会话 JSON 改紧凑序列化；控制台提供均衡/省 IO/最省 IO 三档，另可自定义。
- `messages.sqlite` 的 `synchronous` 可配（`store.sqliteSynchronous`，默认 `FULL`）。
- **升级影响**：进程异常退出时最多丢 10 秒运行进度（正常结束的会话始终立即完整落盘）；
  需要原来的 2 秒粒度可在控制台选「自定义」或改配置。

**插件索引**

- 官方索引在 `raw.githubusercontent.com` 请求失败（超时或非 200）时，自动改用 GitHub Contents API
  的 raw 媒体类型取同一份文件；信任根仍是 GitHub，不经过第三方 CDN。

## 4. 管理员早报、生图直发与可靠性修复（v0.9.4 起）

这一版新增管理员早报，并修掉生图只入库不发送、视觉接口不认 AVIF/HEIC、拍一拍不触发等使用问题；
部署脚本与发布流水线也补了锁接管、离线运行时复用与镜像门禁。无破坏性配置变更，新增功能默认关闭。

**管理员早报（Issue #42）**

- 每天定时读取过去 24 小时白名单群消息，按小时分层抽样，用机器人自己的口吻私聊全局管理员；
  不发群，也不是运行状态报告。`chats` 留空 = 所有当前可运行的白名单群，最多 12 个群。
- 消息太少跳过；观察/暂停、管理员不在私聊白名单、群全部不可运行时延迟 30 分钟补跑（最多 8 次）；
  当天发送后去重，发送结果不确定时当天不自动重发；跨午夜按开始日去重。
- 控制台「设置 → 自动行为 → 每日动态 → 管理员早报」：开关、时间、最多字数、群勾选、立即试跑；默认关闭。

**图片与互动（Issue #41）**

- `generate_image` 生成成功后直接发到当前会话，并同时存入表情库；`send:false` 只收藏不发。
  发送失败不退还生图额度（生成已计费），图片 id 会交回模型，避免重复生成。
- AVIF/HEIC 等视觉接口不认的静图先转 JPEG；ffmpeg 缺失时在巡检 `media-tools` 项给出提示与安装说明。
- 拍一拍机器人算直接互动：档位必回、自主节奏即时处理、降级闸门与回复纠正都覆盖；群友互拍不受影响。

**提醒与会话数据**

- 提醒投递失败最多自动重试 3 次；发送结果 unknown 时停止自动重发；12 小时作废时钟不再被重试推走。
- 会话消息总数改为增量维护（不再每次全表 COUNT），补 `(chat_key, ts)` 索引与 failed/held 窄索引；
  老库首次启动自动回填。

**控制台与配置**

- `updateConfig` 的校验错误统一带 400；非法 JSON 请求体返回 400；4xx 不再写入异常面板。
- 静态资源 304 响应也带防点击劫持头；`console-access.txt` 正确显示通配地址与 IPv6。
- 配置迁移归一化坏形状的名单/数组段，不再让整份配置退回默认值。

**部署与发布**

- `deploy-all` 生成的 compose 补日志轮转；栈级锁记录所有者并互斥接管陈旧锁；fresh 清理在持锁时完成。
- Compose 安装支持 sudo 回退与 Fedora/Rocky 包名回退；本地已有镜像跳过拉取；支持 Key 文件传参。
- 升级补丁版本时复用 `.deployment-node` / `.runtime` 里已装好的 Node；`deploy.sh` 拒绝共享系统目录（归一化后判断）。
- `manage backup` 所有 SQLite 库走在线 backup API，非数据库的 `.sqlite` 文件按普通文件复制。
- Docker workflow 增加容器相关文件的 PR 构建冒烟；Release 创建前等待 GHCR 镜像并登录。

## 5. 浅色液态玻璃、角色卡优先与插件滚动发布（v0.9.3 起）

这一版把控制台的默认外观改成浅色 + 液态玻璃，并把角色卡的说话方式从平台提示词里释放出来；
同时修掉一批部署数据护栏、在途预算、插件撤回名单与会话记忆显示的问题。无破坏性变更：
已有用户保存过的明暗/材质偏好优先，配置文件不需要改。

**默认外观：浅色 + 液态玻璃**

新装或清空外观偏好后，第一眼是浅色壁纸衬底 + 玻璃表面。液态玻璃档的折射、壁纸衬底、
浮动侧栏/顶栏、胶囊按钮与切页过渡都对齐了参考实现；已有用户存过的主题与材质不会被改掉。

- 面板、列表栏、设置左栏、卡片与弹窗统一到同一套玻璃 token；亮色下提高填充与降饱和，
  卡片不再被壁纸色带染成一边绿一边蓝。
- 顶栏改成右上角浮层，所有页签的正文面板与主侧栏共用同一条顶线；窄屏恢复文档流。
- 设置页保存条改成渐进模糊的下沉带，不再是一条固定的玻璃块；保存状态文字可以选中复制。
- 跨页面板内边距、滚动条沟槽、卡片圆角、菜单行高与刷新键统一；亮色玻璃下的盒子新增
  可见描边（`--card-line`）。
- 模态框使用更厚的前景填色，浅色下背后的页面文字不再透进输入区。

**角色卡优先（Issue #40）**

交流策略新增第三档「角色卡优先」。这一档不再注入平台的语气与节奏段落（反 AI 味、
主体性、群聊不是客服队列、像真人一样、不当群管家），参与度只作为开口频率参考；
身份、口吻、称呼、喜恶与断句完全由【角色设定】决定。

- 保留安全规则、工具协议、记忆/表情/QQ 场景机制与汇报禁令；管理员附加规则优先于角色设定。
- 角色设定为空时按中性、简洁交流，不自行发明人设。
- 按群人设继续保持全局 card 档；选自定义卡不会把某个群悄悄退回旧档位。
- 点角色卡只换正文与附加规则；用户手动改过的交流策略不会被点卡吞掉。

**会话记忆与控制台细节**

- 会话记忆详情改为「状态 + 摘要卡 + 折叠编辑」：先回答当前有没有交接、话题与有效期，
  结构化字段收进二级折叠；窄屏下列表与详情上下堆叠。
- 原生 `<select>` 的展开列表换成主题内 listbox：选中勾、分组、禁用态、键盘导航、
  靠近视口底部自动上翻；在原生 `<dialog>` 里也能正常显示和点选。
- 表情包卡片动作区贴底，标题/描述最多两行，编辑/删除在整行对齐。
- 新建自定义卡不再预填当前角色设定与附加规则。
- 会话列表的暖色收口：机器人声线改冷青、生命周期模式改冷紫；人物印象表头与数据同向对齐，
  表壳恢复滚动；黑话表头数字/操作列对齐。
- 修复会话记忆「整理中」被写成「暂无会话交接」、浅色玻璃下部分新盒子描边不可见、
  背景角度 0° 被当成 135°、高对比在旧浏览器上 color-mix 失效等问题。

**插件市场**

- 官方索引的包改为挂在固定的滚动 Release（tag `packages`）上：加插件、升版本不再新建 Release；
  CI 在 `plugins/**` 推送后自动补传缺的资产并做真下载核对。
- 作者的发布脚本默认使用 `packages`，先传资产再推索引；已存在的同名资产不覆盖。
- 官方市场接收成人向插件，但条目必须标注（描述前缀 `【成人向】`、标签 `成人向`、`nsfw: true`）。
- 可信作者可在 PR 通过 `verify` 后自动合并；`.github/` 与 `scripts/` 的改动仍需要维护者批准。

**运维与后台修复**

- 部署脚本拒绝 `--data-dir` 与 `--install-dir` 相同；符号链接数据目录（包括路径中间的链接）、
  `/./`、`/x/../`、重复斜杠与 rsync 通配字符全部按不跟随链接的方式归一化/转义，
  避免 `rsync --delete` 在异常路径写法下清掉数据。
- 今日用量把在途会话计入估算金额，缓存 token 与结束落盘的金额口径一致。
- 插件集中撤回名单落盘，重启后索引拉不到也继续生效；清空索引来源会同时清掉 10 分钟缓存，
  避免加回同一来源时跳过撤回名单更新；6 小时定时刷新只重排一次插件。
- 群记忆在每日动态里按 visibility 过滤；被观察/暂停挡下的群不记当日完成，并会安排补跑。

**升级影响**

无配置迁移。已保存的外观偏好、角色卡与按群人设继续生效；只有新装或清空偏好才会用
浅色 + 液态玻璃。插件升级仍需使用者手动点「升级到 vX」，不会静默替换已安装版本。

## 6. 按群人设、漏回复兜底与自动更新修复（v0.9.2 起）

这一版支持按群/私聊使用不同角色卡；私聊、被 @、引用或点名时，即使模型只生成了正文、
没有调用发送工具，也会补上回复；同时修复自动更新在较大版本跨度下永久失效的问题。
无破坏性变更：现有配置无需修改，未配置按群人设的会话与升级前一致。

**按群人设**

同一个机器人可以在不同群/私聊使用不同的角色卡：

- 配置 `personaPerChat: { "group:<群号>": { … } }`，覆盖字段限于决定口吻的那几项
  （`templateId` / `roleText` / `botName` / `selfNickname` / `behaviorProfile` / `participation` / `customRules`），
  没写的继承全局；未配置的会话与升级前逐字节一致。
- 内置卡的正文与档位以 `roles/*.md` 为准（运行时解析，不在配置里存副本）；未知卡 id 在载入时清掉并回落全局。
- 编排器每轮按 chatKey 解析一次，提示词、群内显示名、运行记录共用同一份；"是否在回复机器人"的名字匹配也用它。
- 控制台「设置 → 人设 → 按群人设」按白名单会话列出，选卡保存；整份替换以支持"改回跟随全局"。
- 保存设置时，没有换卡的群会保留手写的每群附加规则与显式档位（此前点一次保存就会把它们删掉）。
- 手改配置里的 `templateId: null` 按未绑定处理（不再退回默认卡并覆盖自定义正文）；按群覆盖里的
  非字符串字段直接丢弃，不再写成 `[object Object]` 进入提示词。
- 边界：人物记忆仍是全局的（同一群友跨群共用印象）；群昵称是账号级的，按群只能改群名片。

**该回却没发时的兜底（issue #39）**

- 私聊 / 被 @ / 引用机器人 / 文本点名时，模型只输出正文、没调用 `send_message`：
  做一次纠正请求（只提供 `send_message`，避免重新执行别的操作）；仍未发送就发一条固定说明，
  **绝不转发内部草稿**。
- 主动唤醒、手动触发、普通群聊没人叫它：不纠正，沉默能力保持不变。
- 发送结果不确定（outbox 可能已写出）时不补发，交人工核对；纠正轮发送被拒（禁言/限频）后
  也不再发兜底。
- 纠正请求的 usage 记进会话；合成指令不进入 lifecycle 的 provider transcript。
- 字符串上报的部署里，`[CQ:at,qq=…]` 形态的 @ 也能触发纠正；裸名字要求独立成词
  （`@小鲸鱼` 不算在叫「小鲸」），卡片聊天记录与合并转发一样按转述处理。
- 传群相册、相册点赞/评论也算"回过了"，不会再触发文字兜底。
- 开关 `conversation.replyGuardEnabled`（默认开；关掉退回只靠提示词）。

**更新检查改为版本号主判定**

跨几个版本的 GitHub compare 响应会超过 1MB（顶层 `files` 的 diff 占大头，`per_page` 不影响它），
旧的 512KB 有界读与 10 秒超时让停在 v0.8.5 的用户**永远**得到 `compare-failed`：控制台不提示
新版本，自动更新每轮都判 `no-update`。现在改为：

- 本地 `package.json` 版本 >= Release 版本 → 已是最新，不请求 compare；本地更旧 → 直接提示有更新。
- 版本号相等也按已是最新处理：版本没升、部署提交却领先 Release 的手工部署不会被回退成 tag。
- compare 只在版本号解析不了时兜底，并单独放宽到 4MB / 60 秒。
- 「发现新版本」不再列提交标题（发布说明仍在），省掉那次 1MB+ 的下载。
- 已知边界：手工铺过**更低版本号**、但提交领先 Release 的部署，仍会按版本提示更新（等于回退到
  Release）。这类手工部署请更新版本号；`deploy.sh` 只写部署基线，不会把偏低的版本号改上去。
- 压缩包安装（没有 `deployed-revision`）保持原逻辑：不弹窗，但「立即更新」与自动更新会直接
  安装最新 Release。
- 仍停在旧版本（检查逻辑尚未包含版本主判定）的实例无法自动跨过大版本区间，需要手工执行一次
  `deploy.sh`；其中基线为 `source-…` 的压缩包安装是另一种失败（旧代码拿非 SHA 基址去比较，
  得到 `compare-failed`）。升到本版后按本地版本判定，`source-…` 不再需要特殊处理。

## 7. 插件宿主与安装链的健壮性修复、消息类型查看开关（v0.9.1 起）

这一版修的是"会不会把机器人带崩"和"开关说一套做一套"：插件进程的管道错误不再升级成进程级异常；
集中撤回在运行中立即生效；第三方插件不能再靠超大 schema 拖垮每一次模型请求。顺带把「消息类型」
补上图片与表情包两个查看开关（issue #34 的剩余两项），并修正 Tavily 选了却不生效的问题。
**无破坏性变更**：老配置不需要修改；插件默认仍是关闭的。

- **插件管道错误不再带崩主进程**：插件关掉 stdin 后宿主再写入会抛 EPIPE，此前没有监听、
  直接升级成 uncaughtException（`server.js` 随即 `process.exit(1)`）——一个坏插件就能让整个机器人
  在下一条群消息到来时崩溃重启。现在宿主监听 stdin 的 `error`，写入也带回调。
- **集中撤回在运行中生效**：启动时那次索引加载输给 5 秒竞速（请求仍在后台跑）时，拿到的新名单
  会触发一次重排；启用插件前也会先尽力读一次名单，不再出现"被撤回的插件先跑起来"。
- **撤回规则的两处比较修正**：版本先规范化（`1.0` / `v1.0.0` / `1.0.0+build` 都命中 `1.0.0`）；
  分来源的缓存改用索引 URL 做键（两个都叫「官方索引」时不再互相覆盖，移除的来源会被剪掉）。
- **工具 schema 设上限**（64 个属性 / 16KB）：第三方插件不能再靠超大 schema 让之后每一次
  模型请求都超长被拒。
- **安装/卸载的连带影响收窄**：装失败但没动过目录时不再重排所有插件（那会打断其它插件在途的
  工具调用）；卸载失败会把已经停掉的插件按原配置放回去。启动前置失败（语法/隔离）标记为
  failed，不再永远停在"启动中"并每次调用重试。
- **回退与发布链**：回退后 `install.json` 改写成回退到的版本；`plugin-publish --clear-revoked`
  在同一版本上不再把它重新记成"已撤回"；`plugin-pack --index` 默认把包放进索引仓库的
  `plugins/packages/`；包里 manifest 必须精确叫 `plugin.json`（大小写不对在 Linux 上装不上）。
- **搜索**：`provider: "tavily"` 不再静默退回 Bing；读正文超时/连接中断不再报成"JSON 解析失败"。
- **消息类型**：表情包总开关关闭时不再教 `send_sticker` / `list_stickers`（工具已摘）；关掉
  表情库看图后 `list_stickers` 只返回有备注的条目；视频画面依赖图片开关；工具描述按当轮配置重建
  （改完设置不重启也不会出现"提示词说不能看、工具描述说能看"）。

**消息类型：图片与表情包的查看开关（issue #34 剩余两项）**

此前「消息类型」只有合并转发与视频画面可配；图片与表情只有一个 `api.vision` 总开关，
关掉它连"看图"之外的东西（例如对图片的意图）也一起没了。

- `messageTypes.images`（默认开）：关掉后 `get_message_images` 从工具表摘掉，提示词改成
  "看不到图片内容"。视频画面依赖同一个工具，因此也会一并失效（界面与文档写明）。
- `messageTypes.stickers`（默认开）：关掉后 `get_sticker_image` 从工具表摘掉；
  按备注名发送表情（`send_sticker`）与表情自动收藏都不受影响。
- 两项都叠加在 `api.vision` 之上；`read_image_text`（QQ 服务端 OCR）不受影响。
- 角色卡里可能写着"用 get_message_images 看图"（默认卡就是如此），而工具已经摘掉 ——
  提示词新增一条**机制层面的覆盖说明**，避免模型按角色卡去调一个不存在的工具。
- 控制台「设置 → 消息类型」新增两个开关；保存分支、提示词、工具表三处同判。

## 8. 插件市场与独立进程插件机制、控制台插件页、搜索修复（v0.9.0 起）

这一版的主线是**插件生态**：每个插件跑在独立子进程里，只能使用 manifest 声明过、且由宿主实现的能力
（工具 / 看消息 / 定时任务 / 联网 / 日志 / 存储 / 读配置 / 代发言）；控制台新增左侧顶层「插件」页
（目录 / 已装 / 手动安装 / 发布插件），官方索引搬进独立仓库并带 7 个零依赖官方插件；作者侧有生成骨架、
真机调试、打包自测、一键上架四条命令。另有搜索侧的一处修复（秘塔的地址、请求体与响应路径均不正确，
issue #38），以及控制台外观与插件页版式的整体重做。**无破坏性变更**：插件功能默认关闭，旧配置里的
索引地址在启动时自动迁移。

**市场与集中管理（2026-10-16）**

在第二段的运行时接入之后，这一段落的是"生态能不能活"的那一半：**别人怎么拿到插件、出事了怎么下架**。

**索引与市场**。索引从"仓库里一份 json"搬到独立仓库 `sakurawwwxh/qq-agent-plugins`（包挂在那个仓库
的 Release 上，仓库内还留一份同样的产物给镜像/CDN）。条目字段补齐成市场的形状：图标 / 截图 / 正文说明 /
分类 / 标签 / 大小 / 更新日期 / 下载量 / 兼容门控 / 撤回 / 弃用。**地址类字段一律只收 `http(s)`**——
它们会在控制台里变成可点的链接与图片，而索引可以是第三方的，`esc()` 只挡标签不挡 scheme。

**集中撤回**。索引条目标 `revoked` 之后，所有装了它的机器下次读到索引就拒载（工具、observe、周期任务
一起停），不用等每台机器改配置；与本机 `plugins.revoked` 取并集，两边任一命中都不跑。撤回是**版本粒度**的
（撤 1.0.0 不影响作者修好的 1.1.0），**索引拉取失败时沿用上一次成功的名单**——拉不动不等于没人被撤回。

**控制台插件页**。可安装列表 + 装不了的列原因 + 被跳过的条目留痕；点插件名进**详情页**（正文、
权限逐条人话、来源与内容指纹、作者/分类/大小/下载量）；排序（最近更新 / 下载量 / 名字）、标签筛选、
搜索；本地文件安装（选文件或拖拽，服务端算 sha256 回传核对）；回退上一版（两份备份轮转）。

**官方插件**：gh-activity、weather、translate、hot-topics、exchange-rate、ip-info、rss（原 8 个，
2026-10-16 下架并删除 mc-status —— 只有跑 Minecraft 服务器的人用得上，对绝大多数人是噪声）。
全部零依赖、只读、不要 API Key，只声明 `tools` / `http`（+ `config`）。`plugins/official-packages.json`
是"哪些算官方插件"的唯一清单，也是"改了源码忘了重打包"的对齐锚（用例拿现打源码的 sha256 跟它比）。

**发布与维护**。`scripts/plugin-publish.mjs` 一条命令：打包 + 自测 → 落包 → 更新索引（**合并而非覆盖**，
保住原有的 publisher/signature/mirrors/downloads，绝不清掉 revoked）→ 自检 → 打印 git/gh 步骤；
`--push` 时**先建 Release/传资产、最后才推索引**（反过来会让所有使用者的安装 404），推送前自检是硬闸门，
提交用显式文件清单而非 `git add -A`，默认 tag 沿用该条目原来挂的那个 Release。索引仓库侧有体检脚本
（结构 + 仓库内产物 + 真下载核对）、PR 与 push 都跑、每天一次定时核对，以及把 Release 下载计数写回索引的
每日统计任务。

**`send` 能力**（代机器人发言）与**工具按需挂载**（默认 meta：模型看到一个 `plugin_call`，参数按需展开）
一并落地 —— 后者是因为插件工具无条件常驻会吃掉一两万 token 底；`send` 强制走宿主的发送队列
（禁言预检、限频、白名单、outbox 记账都在），另有每条插件每分钟 6 条与 800 字的硬上限。

**两路独立审查（市场页 + 索引仓库、send/meta + 宿主）的修复**，其中几条是"功能其实没工作"级别：

- 详情页的 `sourceLine`/`skipped` 在声明之前被模板引用（TDZ）：整页抛 `ReferenceError`，
  **从未渲染成功过一次**；同时给详情/关闭/标签三条委托支路补了异常上报（原来只留一行 console 错误，
  用户看到的是"点了没反应"）。
- 索引拉取失败会把集中撤回名单清空（fail-open）→ 改成只在有来源成功时更新，并把语义抽成
  `createIndexRevokedCache()` 便于用例钉住。
- 三个外链字段（homepage/readmeUrl/changelogUrl）没做协议白名单，`javascript:` 能一路进 `<a href>`；
  宿主归一化、索引仓库体检、界面渲染三层同时补上（`icon`/`screenshots`/`mirrors` 本来就有，是漏做）。
- `send` 的 `chatKey` 正则过宽（`\S+`）：下游 `split(':')` 只取前两段（消息真发到群），而禁言预检与
  每会话限频拿的是整串 → 一道禁言、一道限频双双可绕。收紧成"数字 id"。
- 发布脚本：条目整体覆盖会抹掉 `revoked`/`publisher`/`signature`；默认 tag 与批次 Release 不一致会让
  `downloadUrl` 指向不存在的 Release；`--index-repo .` 通向宿主仓库（那里的索引只是"指路牌"）；
  `git add -A` 会把无关改动混进提交。四条都改掉。
- 详情页的升级按钮不看 `compatible`（点了必然 409）、撤回的插件仍给启停/回退（请求会被接受但永不加载）、
  列表把"已撤回"说成"本机装不了"、本地版本比索引新时却说"就是索引里的版本"；截图字段归一化了却没人渲染。

**作者入口（「发布插件」）**。之前"怎么写、怎么上架"只活在 `docs/PLUGINS.md` 里 —— 控制台里
没有任何地方告诉使用者这条路存在。插件页右上角新增一个强调按钮（不是页签：页签的语义是"切换视图"，
同款样式会被读成又一个筛选面），点进去是一张卡片：图标抬头、三步命令（生成骨架 / 真机跑 / 打包自测，
可直接照敲）、三条分发渠道 —— 官方索引（提 PR 到独立仓库）、自己的索引（`plugins.indexUrls` 指向
任意 HTTPS 的 `index.json`）、不发布直接把包给使用者，每条带公开程度徽标。
这一页**刻意不做成表单**：控制台跑在使用者自己的服务器上，没有作者 GitHub 的写权限，做成"发布"按钮
就是假的；它只把路说清楚。外链只走 `https`，「手动安装」页脚也加了一条通往这里的入口。

**筛选进侧栏**。标签那一组原来单独横铺在卡片**上方**（一个占满整行的灰色标签条），既挡在列表
第一眼上又不像筛选。参照（Obsidian 社区插件、VS Code 市场）的筛选都在左侧栏里，所以范围 / 分类 /
标签 / 其他四组统一收进分面栏；列表只放条目本身。索引来源那行同理挪到列表尾部做落款，
只有"这次没拉到、正在用缓存"的告警留在顶部。

**详情页版式（第六版）**。照 VS Code 市场与 Obsidian 的详情页重排：面包屑 + 整条色带 Hero（大图标、
大名字、一行 byline 作者/下载/体积/更新/兼容/来源、主按钮就在 Hero 里）+ 正文两栏（README 与逐条权限，
右栏标签/资源/作者/出处与指纹）。README 的 markdown 增强为真标题层级、无序/有序列表、可点链接
（只放行 `http(s)`）、软换行按 CommonMark 合成一段（中文之间不插空格，行尾两空格才是硬换行）；
默认档（会话页的上下文检查器）逐字节保持不变 —— 那里看的是原文本，缩进与 `-` 都是被检查的信息。

**交付前的加固（2026-10-17）**

- **集中撤回在加载前生效**：撤销名单改为在插件宿主启动前读取（最多等 5 秒，失败不阻塞启动），
  运行中每 6 小时刷新。此前只有打开插件页才会拉索引，重启后若无人打开页面，被撤回的插件会一直运行
  到下一次重启。
- **索引字段收敛**：条目的 `version` 只保留版本号形状（它会被拼进"升级到 v…"的按钮文案），
  界面侧同时转义；`revokedVersions` 让作者发布新版本后，仍装着旧版本的机器继续被挡。
- **多来源索引 fail-closed**：某个来源超时时只保留它上一次的撤回规则，其余来源照常更新；此前会把
  失败来源的规则一并清掉。
- **镜像取包先校验**：sha256 校验移入候选循环，镜像返回 200 但内容不对（错误页或旧包）时会继续试下一条，
  且不会把坏镜像记为可用通道。
- **升级前停进程**：换入目录前先停掉正在运行的插件进程（Windows 上无法 rename 存活进程的工作目录）。
- **索引体积上限**：索引单独放宽到 4MB，被截断时明确报告"超过体积上限"，不再显示为"不是合法 JSON"。
- **插件页导航**：详情之间切换不再叠加 history（"返回目录"一次到位）、已装列表的行可以点进详情、
  连点返回不会连退两页。
- **作者工具**：`plugin-pack --index --write` 改为按 id 合并（不再冲掉撤回 / 签名 / 分类，自测不过不写入）；
  `plugin-publish` 不再把社区作者记为维护者、不再放宽已有条目的 `minVersion`、同日重跑可继续、
  推送当前分支、官方插件自动同步主仓库的对齐锚。
- **打包可复现**：文本文件的行尾统一为 LF，Windows 工作副本与 Linux 打出的包逐字节一致。

**插件机制（v1 第一段：宿主骨架）（2026-10-15，issue #37）**

社区反馈（Orange-hash，issue #37）希望能接入自己的功能插件。这一版先落**宿主骨架**：
目录与 manifest 契约、独立进程宿主、能力鉴权与宿主侧实现、注册表与默认拒门控。工具挂载、入站投递、
周期驱动、控制台页面与一键安装见 `docs/PLUGINS.md` 的分期表。

**为什么是独立进程而不是同进程加载**（这是这一段的全部理由）：

- 同进程里插件就是普通 JS，可以 `import('node:fs')` 读走 `config.json`（API Key / 控制台 Token /
  OneBot Token），manifest 声明在那时只是君子协定。只有另起进程才能用 Node 的权限模型真正关上这扇门。
- **实测（生产 Node v22.23.2 与本机 v24 都跑过）**：`node --permission --allow-fs-read=<插件目录>`
  下，读 `data/config.json`、读目录外文件、`spawn`/`execSync`、`worker_threads`、写文件全部
  `ERR_ACCESS_DENIED`；多文件插件加载正常。**网络拦不住**（`--allow-net` 在 Node 22/24 上都不存在，
  权限模型不覆盖网络），`process.env` 默认可见（所以宿主剥到只留 PATH/TZ 等白名单）。
  这两条如实写进 `docs/PLUGINS.md` 的信任声明，不假装拦住了。
- 插件面固定成**版本化协议**（NDJSON，`apiVersion: 1`）：宿主内部随便重构，插件只依赖协议。
- 插件的唯一出口是宿主 RPC（没有 `ctx`、没有 `onebot`），于是出站/网络/配额这些守卫是**强制复用**
  而不是靠自觉 —— 现成的反面教训是 `ctx.onebot` 直接暴露给工具（仓库自己 30+ 处直呼协议端）。
- 崩溃隔离：`uncaughtException` 会让主进程 `exit(1)`，第三方代码一个漏 catch 就能把机器人带走；
  子进程里崩的是插件，宿主按看门狗处理（心跳 / 超时 / 退避重启 / 连续 3 次后停用）。

落地内容：`src/plugins/{manifest,protocol,isolation,capabilities,host,registry}.js`、
配置段 `plugins`（默认全关、`enabledIds` 空 = 一个都不跑、`requireIsolation` 默认 fail-closed）、
`docs/PLUGINS.md`。插件目录约定 `$DATA_DIR/plugins/<id>/` —— 数据目录在部署脚本的保留清单里，
**零部署改动**即不会被版本更新抹掉。

**v1 第二段（运行时接入，同日）**：插件工具挂进模型工具表（`orchestrator` 每轮现取现追加，
**不进 `buildToolDefs()`** —— 那份表另有"每个工具都要有调度分类"的契约；授权由注册表默认拒收口，
内置工具"未登记即放行"的默认绝不沿用）；入站消息投递（接在落库之后、唤醒之前，只投别人发的、
只给已去重已洗过的最小集 —— 不给 media 等内部字段，插件改不了内容也拦不住消息）；周期任务由
**宿主**驱动（每 15 秒看一遍，先记时间再触发防重入；插件重启后周期不丢、也不会"插件崩了定时器还在跑"）；
巡检新增 `plugins` 一项（独立进程只能查磁盘与配置：装了几个/授权几个/manifest 逐条原因/
本机能不能隔离），并同步 `docs/OPS.md` 的项数。

验证：单测 11 条（manifest fail-closed 各坏形状 / 协议跨块多字节与坏行超长行 / 隔离参数口径 /
宿主端到端含 storage 落盘与 observe+schedule 投递 / 隔离真实性 / 越权拒绝并记账 / 超时结清 /
崩溃重启与停用 / 发现与默认拒 / 隔离不可用时 fail-closed / 工具名前缀与第三方文本过洗），
**全部跑真实子进程**（不 mock `child_process`）；9 条变异全部咬住（"默认拒"是两层防线，需复合变异
才咬得住 —— 那正是纵深防御）。全量单元 1565 项 / 43 红 / 12 跳过（失败文件集合与既定 Windows 基线
逐条一致）、local 11/11、渲染 223、回归 38、eslint 0、`ops scan --strict` 0。

**消息类型开关：合并转发自动展开 / 视频画面（2026-10-15，issue #34）**

社区反馈（shoujiaobingliang）：视频、图片、表情、合并转发希望能分别配置"看不看"，
理由是合并转发展开后白耗 token 与上下文窗口。

- **新增「设置 -> 消息类型」分区**（`config.messageTypes`）：两个开关，都**默认开**（等于升级前的
  老行为，不会因为升级改变现有实例的表现）。
  - `expandForward`：入站是否自动展开「合并转发 / 聊天记录卡片」。关掉后正文只留一行占位符，
    模型需要时自己调 `read_forward`；**被 @ 的那条仍然自动展开** —— 用户点名要看的东西不该再多
    花一轮工具调用。入站跳过时留一行日志（否则"为什么没展开"只能靠猜）。
  - `videoFrames`：是否查看视频画面。关掉后视频只剩声音（`get_message_audio` 转写），
    省一次抽帧与一次视觉调用；提示词同步改成"你只能拿到声音"，不再教它去调一个对视频什么都
    不给的工具；只有视频而被关掉时如实说明"设置里关着"，不再让它换 id 重试。
- **图片与表情不设第二份真源**：仍由 `api.vision`（「模型 API」页的「图片输入」）统一控制，
  「消息类型」页只显示当前状态并指过去，避免两个开关打架。
- 关掉自动展开**不影响按需展开**：`read_forward` 这条路照旧可用（有回归用例钉住）。
- 自查发现并一并修掉的三处口径不一致：提示词里 `get_message_images` 的触发器列表仍列着 `[视频]`、
  工具描述仍承诺"视频抽 4 帧"（关掉后都改成实话，工具描述按 `memoryQueryDescription()` 的先例
  跟着配置走）、以及"只有视频被关掉"时把图片下载失败也一起吞掉（现在会一并说明）。

验证：单测新增 7 条（默认值 / 提示词口径 / 工具描述口径 / 入站判定锚点 / 控制台四件套接线 /
按需展开不受影响 / 视频门控——用 base64 送图 + 计数服务端钉住"一次都没碰视频"，不依赖 ffmpeg）；
控制台渲染的"保存分支"回归表补进 `messageTypes`（在别的页保存不许带上这个键）；
`docs/CONFIG-EXAMPLES.md` 补 `messageTypes` 一节。**10 条变异全部咬住**（含"两个控件 id 对调"
与"缺键回落写错"这两种靠普通断言咬不住的）；全量单元 1554 项 / 43 红 / 12 跳过（失败文件集合与
既定 Windows 基线逐条一致）、local 11/11、渲染 223、回归 38、eslint 0、`ops scan --strict` 0。

**推送前复审的一批修复（2026-10-14）**

五个提交推送前又跑了一轮全面复审（五路并行，逐条核到代码行），查出的问题都在这一批里修掉：

- **提示注入补口**（`src/core/util.js`）：不可见字符按 Unicode 类别剥离时漏了三类 —— **C1 控制符**
  （`U+0080–U+009F`，只枚举了 C0）、**变体选择符**（`U+FE00–U+FE0F`）、**盲文空白**（`U+2800`）。
  在关键词中间插一个就能拼出 `【管\uFE0F理员】` 这类段头、整条穿过白名单（JS 的 `\s` 不含它们，
  第二道空白折叠也救不回来）。
- **段头白名单简繁同步**：上一批新加的 `待回复评论 / 狼人杀 / 事件定义 / 强度` 只补了简体段，
  繁体写法（`【狼人殺】` 等）仍能整条穿透 —— 而文件自己的规则就写着"加关键词时两段都要加"。
- **每日动态：纪事体判据误报**（`src/features/daily-moments.js`）：同一个时刻换前缀重复说
  （`凌晨三点…三点…三点`）被算成"两种写法"→ 正常正文被退回重写、白烧一次模型调用。改为
  比较前先归一掉时间前缀，并放行 `三点式支架` 这类非时间用法；顺带补上阿拉伯数字写法
  （`3点起床、5点跑步、8点出门` 以前完全不拦）。
- **公开正文里的源头链接被当号码抹掉**：脱敏先按数字边界换 `[号码已隐藏]`，`/p/12345` 这种
  链接段一起中招 —— 正文里唯一可核实的东西没了。改为先把链接摘出来再脱敏、最后还原。
- **消息 id 的负数形态**（`src/tools/tools-core.js`）：`react_to_message` / `get_message_reactions` /
  `set_group_todo` 一律要求纯数字，而 QQ 的 mid 有负数（引用就渲染成 `[引用#-102·甲：…]`，
  `replyToMessageId` 一直用 `/^-?[1-9]\d*$/`）—— 负号放行，真正的垃圾仍拦。
- **聊天记录卡片打上真锚点**（`src/onebot/onebot.js`）：提示词与工具描述都让模型"看到
  `[卡片聊天记录 …]` 就展开"，但卡片以前一律渲染成 `[卡片…]`，那个锚点在正文里**从来不存在**
  （模型不会去展开、入站的卡片诊断日志也不触发）。现在 `com.tencent.multimsg` / 带 `resid` 的卡片
  会真的输出 `[卡片聊天记录 …]`。同时 `readForwardNodesById` 不再拿非数字 resid 去回落
  `message_id: NaN`（那只会在老适配器上白发一次请求）。
- **日报补跑按"还有哪些群没发"**（`src/features/group-digest.js`）：原来是"今天跑过没有"，
  多群串行发到一半被重启（部署即重启）时，剩下的群当天既没有日报也没有任何记录。老状态文件
  （只有 `lastRanDay`）仍按旧口径整体当已跑过，不重复发送。
- **群游戏别名撞车宁缺勿错**（`src/features/group-game.js`）：索引群名片 + 备注两种写法之后，
  两个人撞同一个键时 Map 后写覆盖会把人静默解析成另一个人（身份/查验结果发错对象）。撞车的键
  整个作废，与"重名不敢猜"的既有口径一致。
- **发布脱敏脚本的豁免范围**（`scripts/sanitize-release.mjs`）：整行就是一个 64 位十六进制的
  豁免原本只看内容不看文件，JSON 数组里的真实 32 字节密钥会跟着测试基准值一起放行。限定 `test/`。
- **控制台「新建人物印象」不再丢机器人刚记的印象**（`ui/global-memory.js`）：那条接口是整体替换
  语义，基线原先取的是**页面缓存**的名单 —— 用户填表这几秒里 `memory_append` / 自动整理刚写进去的
  印象会被静默删掉，页面还回报"已保存"。改为写入前重取服务端现值（与 orchestrator 写回前重读同一
  口径）；被服务端截断时如实回报"只写进去 N 条"并**保留输入框内容**（原来无条件清空 + 提示已保存）。

验证：新增单测 9 条（注入补口 / 简繁同步 / 纪事体误报 / 负数 mid / 卡片锚点 / resid 回落 /
日报补跑 / 别名撞车 / 脱敏豁免范围）+ 控制台渲染 2 项断言（写前重取 / 截断回报）；**13 条变异
全部咬住**（改回旧实现分别精确复现红）；全量单元 1547 项 / 43 红 / 12 跳过（失败文件集合与既定
Windows 基线逐条一致）、local 11/11、渲染 223、回归 38、eslint 0、`ops scan --strict` 0。

**人物记忆：说清”备注 ≠ 印象”，并补上真正能建印象的入口（2026-10-13）**

线上反馈：群友 @ 了机器人好几次，控制台「人物记忆」里查不到这个人；手动添加”就是刷新一下、
无事发生”。核查后是两件事叠在一起：①**名单只列有长期印象的人**（印象只来自模型 `memory_append`，或整理时
“发现新人”——后者默认要求最近 2000 条里发言 ≥20 条，”艾特好几次”远不够），所以名单里本来就不会有他；
②「按 QQ 设备注」那行只写 `memberNotes`（称呼），**不会建印象**，保存后备注确实存上了，但名单不动，看起来
就是”没生效”。更麻烦的是：控制台**当时根本没有可用的建印象入口** —— 会话记忆页的「＋ 添加印象」与
「整理本群记忆」两个按钮被 `ui/session-memory-view.js` 的 `display:none !important` 隐藏了（那是”会话记忆页
只留 handoff”的上游设计），人物记忆页详情又只有”重新整理/删除”。

改动：控制台「人物记忆」页新增**「新建人物印象」**（选 QQ + 来源会话 + 一行一条印象 → 走既有的
`PUT /api/memory-files/<chat>/members/<qq>`；写入时带上当前备注，避免空串被当成”删备注”）；「按 QQ 设备注」
那行改名为「只改称呼，不会建印象」并加说明指向它；保存后的状态把四种情况分开说（名单里有→已保存 / 名单里没
有这个 QQ→备注已保存+说明 / 原本有备注→已删除 / 本来没有→本来就没有备注），其中”有没有旧备注”取自
`saveMemberNote` 在写入前重取的现值（写完再读只剩新值）。

**每日动态不再写成”我的一天”（2026-10-13）**

线上反馈：动态发出来”跟群总结一样，不像人类的动态”。看线上真实产出确认属实——正文是按时间
复述当天群里发生的事，还带统计口径，例如「昨天我在群里报了六次时。九点、十一点半、两点、四点、七点、
十点半，一次没落……回我的总共三句」「翻了翻自己那天的发言记录：九点、午饭、两点、四点、十点」。根因是
素材本身是**一整天每个群的完整日志**（含机器人自己的发言），而提交工具的描述写的是”提交每日群聊总结”，
与系统提示词里”不是在替管理员写总结”互相打架。

改动：① 口径统一 —— 提交工具描述改成”提交今天这条动态的最终决定”，`content`/`summary` 字段描述、
用户提示词的素材段、会话的触发消息（`每日群聊总结` → `每日动态`）一起对齐；② 提示词加六条硬规则
（不排时间线 / 不统计枚举 / 不逐条引用群友串场 / 不用日期或天气开场 / 素材先压成”一件事”），自检句同步；
提示词版本升到 `persona-moment-v3`。③ **纪事体退回闸**：正文出现三处以上时间点、“总共 / 全天最长”这类统计口径、或两处以上“报了/回了 N 次”式的计数
时，工具直接退回并附上”压成一件事重写”的要求；只退一次、并单独给一轮预算（不能因为风格判断把当天
的发布卡死）。判据刻意收紧到”口语不算”（裸的”一点/一共”不触发）。

验证（真实材料 + 真模型）：同一份线上 10-09 材料（28 条消息）A/B —— 现版 2/2 都写成”翻了翻自己那天的发言
记录…九点、午饭、两点、四点、十点”；改后 2/2 都是单点表达（”摸鱼也是劳动，我是认真的。不然从九点熬到六点
这件事，根本没法解释…”）。单测覆盖判据正反例、退回一次后再收、以及”提交落在最后一轮仍发得出去”。

**全项目审查修复（2026-10-13）**

五路并行审查（核心运行时与数据层 / LLM 与工具安全 / 控制台前后端 / 运维与发布链 / 功能模块）
加全量测试矩阵，逐条比对 `docs/KNOWN-ISSUES.md` 后落下的修复：

- **提示注入面（P1）**：`sanitizeUserText` 原来只枚举一小撮零宽字符，U+061C / U+2066–U+2069 / U+180E / U+034F /
  U+3164 / U+FFA0 插进段头（`【管\u061c理员】`）就能整条穿透。改成**按 Unicode 类别剥离**（Cf/Cs/C0，保留
  `\t \n \r`）；「待回复评论 / 狼人杀 / 事件定义 / 强度」补进段头白名单，对应模块补进 prompt-safety 扫描清单。
- **工具出口**：`memory_query` 的结果没过弱化（与自动注入那条路口径不一致）→ 过 `sanitizeDeep`；`sticker_note`
  回显的备注/标签同样弱化；`react_to_message` 的 messageId 补数字校验（与同类工具一致）。
- **核心运行时**：会话收尾里租约/outbox 清理抛错会跳过 `sessions.finish`（会话永久停在 running、用量不计账）
  → 单独包一层 try/catch；paced 到点唤醒的会话摘要不再写成"控制台主动唤醒"。
- **记忆语义**：`remove({content})` 之后重算成员级来源（否则这个人还声称来自已无印象的群）；
  `editMemberImpression` 的 `note` 改成"**缺席＝不动备注、显式空串＝删除**"（旧默认值会让任何不带 note 的调用
  静默清掉称呼，而备注不在人物快照覆盖范围内，删了找不回）。
- **功能模块**：空间互动在账号不一致时补记失败（此前不进 #exclusive ⇒ 连失败都不记，退避失效、每秒空转、
  功能静默停摆）；每日动态计划槽位被时间控制打断时状态回 `pending`（此前记 `deferred`，那个值不在任何恢复
  分支里，计划被静默吞掉）；「核对 / 确认结果」不再被时间控制挡住（它是解除 publish-unknown 阻断的唯一出口）；
  正文号码清洗改用数字边界（`QQ12345678` 这种紧贴字母的号码此前会原样外发）；群日报改成**逐群落盘进度**
  （此前只在整轮结束写，多群串行被重启会对已收到的群重发），"跳过已发过的群"只对自动路径生效（手点重跑是
  明确意图）；群游戏名单解析同时认备注/显示名（只认群名片会把设过备注的人静默丢掉）。
- **运维与发布链**：发布脱敏脚本的长十六进制扫描豁免 action 固定版本与提交/哈希常量（此前必然报 6 处、每次
  删掉刚生成的干净副本 ⇒ 恒假的闸门）；更新器不再在每次运行开头清掉还没投递的失败通知；协议端"强制重建"的
  提示改成实际可用的命令；实验工具调度器的 deferred promise 补兜底 catch（靠后的格子被 reject 时可能还没有
  handler，会变成进程级 critical 异常）。
- **配置自愈**：当前选中的 provider 在 `providerKeys` 里有 Key 时，保存动作会清掉顶层遗留的 `api.apiKey`（手动模式字段）—— 此前它没人清理，「换过主模型 API，config.json 里却还躺着旧 Key」（2026-10-13 用户反馈；界面看不到、运行时也不读它，但会误导排查，且一旦目录 Key 被删就会拿旧 Key 去发请求）。
- **文档**：`docs/OPS.md` 说明 `ops scan --strict` 只覆盖同行裸调用；`docs/KNOWN-ISSUES.md` 登记本次未修、
  需产品口径或上游前提的几条。

验证：全量单元 1534 项、43 红与既定 Windows 基线逐文件一致；渲染 harness 223 项；`eslint` / `node --check` /
`ops scan --strict` 干净；新增审计用例 3 条且变异 3 条全咬；脱敏脚本重跑，结构性误报清零。

**合并转发多读一层 + 聊天记录卡片（2026-10-14）**

用户反馈：转发记录里还夹着转发记录时读不到；顺带把"聊天记录卡片"能不能读也定论了。

- **嵌套转发展开一层（深度 2 封顶）**：`expandForwardNodes` 之前把内层 forward 段清空、只留
  `[转发消息]` 占位。现在有资源 id 就现取一层并内联（缩进 + `↳ [合并转发 共N条]` 呈现，一眼看出
  是"记录里的记录"）；再深一层、超出取数上限（一次最多 3 次）、取回失败或为空 —— 都如实写成占位，
  不让模型以为看全了。入站展开与控制台的 `read_forward` 工具都带上这一层。
- **聊天记录卡片**：合并转发里夹的卡片走 `json` 段，现在也尝试从卡片里取资源 id 走同一条路展开；
  取不到就只留摘要。**实测结论：SnowLuma 目前给的卡片负载里没有资源 id（`get_forward_msg({message_id})`
  也取不回内容），所以卡片读不到 —— 这是协议端限制，不是深度问题**。入站为卡片加了一行诊断日志
  （`resid 有/无、取回 N 条`），上游一旦开始提供就会自动生效；提示词也写明"卡片取不到就照实说看不到"。
  （2026-10-14 复审补口：这类卡片以前渲染成 `[卡片…]`，提示词承诺的 `[卡片聊天记录 …]` 锚点在
  正文里根本不存在 —— 模型不会去展开、诊断日志也不触发；现已真的标出该锚点。）

验证：单测新增 3 条（嵌套一层 / 取数上限与失败占位 / 卡片 resid 提取）且变异 3 条全咬；线上真实那条
20 条的记录用改动后的代码实跑，输出与存档逐字一致（该记录没有嵌套、内层卡片无 resid）；
全量单元 1538 项 / 43 红 / 12 跳过（失败文件集合与既定 Windows 基线一致）。

## 9. 部署三修（镜像兜底 / 网页终端 / 一键安装）、两条线上反馈（搜索 / 人设）、第三与第四轮全面审查修复（v0.8.5 起）

这一版四条主线：**部署体验**（拉镜像自动兜底、网页终端预检误判修复、新增零问答的 `install.sh`
一键安装）；**两条线上反馈**（联网搜索触发规则补强：不懂的词先搜、搜过留痕、搜不到≠没这个梗；
人设"重置不了"的防误操作）；**第三、四轮全面审查的修复**（测试自洽 / 工具出口 / 数据层 / 运维 /
控制台，含测试布局清理与表情收藏判定标准补上控制台入口）；以及**推送前审查的一批小修**
（提示词矛盾、巡检豁免日期、发布脚本守卫、CI 门禁维度对齐）。**无破坏性变更**。

**推送前独立审查的小修（2026-10-13）**

本批提交推送前过了两路独立把关（核心运行时 / UI+脚本+测试），结论均为可以推；
顺手把查出的问题一次修掉：

- **grounded 档提示词自相矛盾**（`src/llm/prompt.js`）：同一份提示词里既教 `remind` /
  `schedule_wake` 的用法，又写着"当前没有…安排定时承诺的工具"，模型可能照句子拒设提醒。
  改成该说的边界："不能在后台持续运行：remind / schedule_wake 只是让系统到点唤醒你一次…"；
  `persona-behavior` 补不变量用例（教了工具就不许否认它存在，退回旧句子即红）。
- **巡检预算豁免不看日期**（`src/core/health-check.js`）：昨天超限后、今天第一笔会话还没重写
  `usage-today.json` 之前，旧实现拿昨天那份继续豁免"到期未处理"告警 —— 真正的管道停滞会被
  静默一整天。改为只认当天（与 `sessions.todayUsage` 同口径）；`ops-health` 补用例
  （昨天的文件不豁免今天的告警），并修正既有夹具的 `dayKey`。
- **`sanitize-release.mjs` 输出目录守卫**：只做 `path.resolve` 时，指向仓库内部的符号链接/
  junction 或 Windows 盘符大小写变体都能绕过（`--force` 会删到工作副本）。改为 realpath +
  大小写折算后比较。
- **`install.sh` 两处**：`--check-only` 只预检也打印"安装完成"清单 → 改为"预检通过"；安全组
  端口清单写死默认值 → 从实际地址取（自定义端口/重跑既有实例时不再指错端口）。测试同步：
  桩改用非默认端口、新增 `--check-only` 用例与"deploy-all 标签契约"锚点。
- **文档残留**：`docs/BAOTA.md` 的 linger 旧结论（"只影响下次开机自启"）与 `deploy.sh` 的新
  文案对齐（会话断开即停服务）；`test/README.md` 的 3210 端口警告过期（两个 harness 早已现拿
  空闲端口）删除。
- **CI/发布闸门**：`release.yml` 补上 ci.yml 的第四维度（无 devDeps）——tag 可不经 main 的 CI，
  缺这维则发布闸门对"裸 import devDep"是空的；两处"恢复依赖"改为独立 `if: always()` 步骤
  （中途失败也恢复，避免后续步骤以 ERR_MODULE_NOT_FOUND 再红一次、误导排查）。
- **`deploy-all.sh` 空数组展开**：镜像去重/校验两处补 bash 4.3 及更老（CentOS 7 等）在
  `set -u` 下空数组直接退出的 guard。
- 审查另报一条**窄竞态**转入 `docs/KNOWN-ISSUES.md`（主动运行期间点「核对」会清掉在途
  outbox 证据；修法方向已记，留待下一批）。

**人设重置的防误操作（换卡清残留的三处补丁）**

2026-10-12 反馈："机器人人设有没有办法重置，在设置人设清空交谈之后，机器人一样
还是之前的人设。" 核查：重置路径本身没坏（换卡/改正文后点「保存设置」即生效，之后新起的请求
就用新卡；`POST /api/persona/reset-handoffs` 只清会话交接与线程状态，本来就不改人设），坏的是
页面上几处"看着像做了、其实没保存"的口子。三处补齐：

- 「换人设后清空交接」先拦未保存的草稿：`ui/pages/persona.js` 新增 `personaDraftDirty()`（只比
  会改变口吻的三项：正文 / 交流策略 / 附加规则；名字与参与度不挡路），`ui/pages/settings-bind.js`
  在按钮入口先 `flushPersonaSectionEdit()` 把分节编辑框里的字落回草稿再判定，未保存就提示
  "先点保存设置"并中止（不再进确认框、不发请求）。**独立审查抓到的关键点**：逐节编辑是主路径，
  不先落回的话脏检查读到的是旧正文，守卫等于白做。
- 删除"正在使用"的自定义卡不再让人误会：确认框先说明"删卡只是把卡从库里移走，正文还在生效"，
  删除完成后提示"点保存设置才会换成你想用的卡"。判定用新增的 `savedPersonaId()`（按已保存配置
  的三字段匹配卡库，不看草稿）。
- `docs/PERSONAS.md` 新增「换卡之后：清残留」一节：把"保存后才生效 / 清交接清什么不碰什么 /
  在途运行会写回、过几分钟再清一次 / 三个常见坑"写清楚；`test/persona-switch.test.mjs` 加了
  文档锚点用例（从 `ui/pages/persona.js` 抠按钮文案对文档断言，改名即红）。

验证：四条变异各自咬住（守卫恒 false → 拦截用例红；在用判定恒 false → 删除提示用例红；
去掉分节落回 → 分节路径用例红；删掉文档新节 → 锚点用例红）；全量 unit 1517 例与 Windows 43
基线 diff 空；local 11/11、回归 218/25/38、eslint 0、`ops scan --strict` 0。生产已手铺
（快照 `*.pre-personareset-20261012-224313`），真机点按：未保存时按钮被拦（提示弹出、零请求）、
草稿一致时走确认框（点取消不执行）；巡检 9/9。

**拉镜像内置兜底镜像站（国内装不再先撞一次失败）**

2026-10-12 报道：全新部署卡在"拉取 SnowLuma 镜像失败"（`dial tcp …: connect:
connection refused`）。根因是 Docker Hub（`registry-1.docker.io`）在国内/受限网络直连必失败，
而脚本此前**故意不给默认镜像站**（写死的原则是"镜像站是第三方，用哪家必须由用户自己决定"）
—— 于是每个新用户都要先撞一次失败、再手改参数重跑。改用内置兜底：直连不通时自动按列表试，
用户一个参数都不用给。

- `deploy-all.sh`：新增 `DEFAULT_IMAGE_MIRRORS=(docker.1panel.live docker.m.daocloud.io)`。
  拉取顺序＝直连 → 用户指定的镜像站（`QQ_AGENT_IMAGE_MIRROR` 逗号分隔 / `--image-mirror`，
  排在前面）→ 内置兜底；与用户值重名的内置站不再重复追加。拉通用哪家就把哪家写进
  `snowluma/.env`，compose 与后续的一次键更新沿用同一个前缀。
- 实测（生产机，同样直连不上 Docker Hub）：两个站都真跑通 `docker pull`；`docker.1panel.live`
  返回的 manifest 摘要与官方**逐字节一致**（`sha256:f75698eeaa06…` ＝ 本机已拉官方镜像的
  RepoDigest）；`docker.m.daocloud.io` 对裸 curl 返 401（要标准匿名令牌流），docker 客户端正常
  —— 判活用 `docker pull`，别用 curl。
- 失败指引与文档口径同步：指引明说内置站已自动试过一轮，三条老路（换自己的镜像站 /
  daemon.json 全局加速器 / 离机拉取搬运）保留；`docs/LINUX.md` 的 "Docker Hub is unreachable"
  一节、`docs/OPS.md` 的 `QQ_AGENT_IMAGE_MIRROR` 行都改成"默认兜底、用户的值优先"。
- 测试：`test/deploy-image-mirror.test.mjs` 新增 3 例（一个镜像站都没给时内置兜底生效并改写
  `.env`、用户值在前且重名去重、非法 host 仍拒）；`test/deployment-scripts.test.mjs` 里原本守
  "不许把第三方镜像站写成默认值"的断言按新口径重写（内置列表内容 + 追加顺序 + 去重）。
  变异验证：去掉内置兜底 → 恰好 2 红；去掉去重 → 恰好 1 红（该断言最初用 `assert.match` 没锚
  行尾、末尾多一个重复项照样绿，改成整行锚定后才咬住）。
- **审查修复（2026-10-12 晚，独立审查 + 本批复审）**：①换站缺口——默认走内置兜底之后
  「`.env` 里存着旧镜像前缀」是国内新装的常态，而拉取循环只在 IMAGE 没有 registry host 时
  才加前缀，于是换站重跑会把旧前缀原样拼给每个镜像站：旧站一挂永远换不到新站，且失败指引首推的
  `QQ_AGENT_IMAGE_MIRROR=<mirror>` 也救不了（只有 `--image <mirror>/…` 那条路可用）。改为先把
  **当前列表里认得的**前缀剥掉再重拼（认不出的自定义 registry 引用照旧不猜），并跳过"直连那步
  已经试过的引用"；新增回归用例「.env 里的旧镜像前缀先剥掉再试新站」（去掉剥离逻辑即红）。
  ②`docs/LINUX.md` 同节残留旧口径（"the installer never picks one for you"）与 20 行前的新
  文案自相矛盾，已改写（保留"镜像站是第三方"的警示）。
- 部署一致性核对（2026-10-12 晚）：`deploy-all.sh`、`docs/LINUX.md`、`docs/OPS.md`、
  `test/deploy-image-mirror.test.mjs`、`test/deployment-scripts.test.mjs` 五个文件的生产侧复跑
  6/6、14/14、26/26 全绿。

**小白一键安装（install.sh：零问答 + 装完三步清单）**

2026-10-12 用户反馈：小白不会用交互式安装器，"把问题报到我这里"——想成"启动
脚本就一键部署"。现状的两道硬墙：①首次安装**必须**提供模型 Base URL/模型名/API Key，答不上来
直接 `die`；②装完只打印一列编号步骤，扫码登录/白名单/安全组这些都要自己对着文档做。

- 新增 `install.sh`（仓库根，一键入口）：前置检查用大白话给"下一步怎么做"（别 root 跑且给出
  普通账号的跑法、脚本必须和整仓在一起），随后 `deploy-all.sh --yes` 零问答安装（端口/目录/
  凭据全默认、Docker 缺失自动装），**默认 `--skip-model-config`**——模型留到网页控制台「设置 →
  模型 API」里配（那边有服务预设与连通性测试，比命令行好填）；传了 `--model-*` 或同名环境变量
  就不跳过、原样透传。装完从凭据文件里取真实值打印"接下来三步"：**带令牌的控制台直达链接**、
  扫码登录入口与密码、白名单入口，另附安全组要放行的三个端口、observe 模式提示与查日志命令；
  失败时透传退出码并给出日志路径。输出走 `tee` 留日志，成功即删。
- `deploy-all.sh` 交互式路径同步松绑：模型配置可整段跳过（Key 留空＝跳过，保留已填的地址/
  模型名），不再因为留空 `die`；`--yes` 无人值守路径的约束不变（要么给全模型参数、要么显式
  `--skip-model-config`）。
- `README.md` / `docs/LINUX.md`：全栈部署章节改为一键 `install.sh` 优先，注明它与 `deploy-all.sh`
  是同一个安装器（一个走默认、一个问出来）。
- 测试：`test/install-oneclick.test.mjs` 5 例（零问答装配与三步清单的真实取值、模型参数/环境变量
  透传且不跳过、root 直接拒且不触达 deploy-all、失败时退出码透传不打成功清单、缺 deploy-all.sh
  时怎么拿完整仓库）；`deploy-all.sh` 交互跳过的行为由既有 preflight 用例守住。变异验证：去掉
  默认跳过 / 去掉 root 拒绝 / 去掉失败透传 / 去掉镜像前缀剥离 → 各自对应的用例变红。

**网页终端部署预检误判修复（XDG_RUNTIME_DIR）**

2026-10-12 报道：在宝塔网页终端里跑 `deploy-all.sh`，答完问题后被
`The systemd user manager is unavailable` 拒绝。核查（生产机复现）：**不是用户管理器不可用，
是缺环境变量** —— 非登录会话（网页终端 / su / sudo -u）不设置 `XDG_RUNTIME_DIR`，
`systemctl --user` 固定报 `Failed to connect to bus ...`；同一台机器只补这一个变量即恢复
（实测：清掉变量 exit=1、只补 `XDG_RUNTIME_DIR` exit=0，linger 与 `/run/user/1000` 均正常）。
控制台触发的部署不踩，是因为 `src/ops.js` 会注入该变量；手工跑脚本这条路一直漏着。

- `deploy-all.sh` / `deploy.sh`：探测前自动补 `XDG_RUNTIME_DIR`（仅当为空且 `/run/user/<uid>`
  存在；不动用户已有设置）。
- `deploy-all.sh` 的拒绝文案补成可操作指引（补变量 / enable-linger 两条路）；`deploy.sh`
  同款文案同步。
- `deploy.sh` linger 警告文案修正（第二优先级）：原说法只提"下次开机不自启"，实际没开 linger
  时**当前登录会话一断，systemd 就连同用户管理器一起停掉服务**——改成完整后果 + 修复方式。
- 测试：`test/deploy-all-preflight.test.mjs` 的 mock 此前把 `show-environment` 恒真、从没覆盖
  "变量没设"；现按真 systemctl 口径加 `requireRuntimeDir` 开关，新增两例（目录在→自动补后通过；
  目录不在→fail-closed 且提示含 `XDG_RUNTIME_DIR`/`enable-linger`）。Linux 实跑 26/26；
  变异验证：删掉补变量块 → 新用例恰好变红。Windows 走 skip（该文件整组本就在 Windows 基线里）。
- `docs/BAOTA.md`：前置检查、部署差异表与常见问题表的三处"网页终端→改用 SSH"改成正确因果
  （缺变量，不是管理器不可用）+ 两步恢复法。

**联网搜索触发规则补强（遇到不懂的词先搜含义）**

2026-10-12 用户反馈"遇到不懂的词，不会去网上搜"。核查 + **真模型实测**（生产同款
模型/配置/真 Bing，假协议端不出群，新旧提示词对照）结论：搜索的**能力**没有问题（生产
`webSearch.enabled=true`、Bing 可用、近三周真实调用 37 次）；**直白问词义时旧版本来就搜**
（生造词"你知道 XX 啥意思吗"→ 旧版也搜 6 次）；真正的盲区是**"被不认识的词称呼/调侃"这类
过路语境**——实测「你是<生造词>吧」：旧提示词 0 次搜索直接瞎接，新提示词先搜 2 次再回。
改动：

- `src/llm/prompt.js` 场景规则新增两条 + 一条"查过痕迹"规则：①聊天里碰到看不懂/拿不准的词或
  说法（新梗、缩写、黑话、谐音或圈内叫法、不认识的专有名词），先用 web_search 搜含义再回，
  别靠猜、也别糊弄过去；②被用一个词/称呼调侃、拿不准它指什么时（就算词本身认识，也可能是
  新梗/新外号）同样先搜，搜不到直说没查到——装傻要像在演，不能像真懵；③**搜过以后回话要
  让人看得出查过**（"搜了下，就是XX"），别搜了跟没搜一个样（用户 2026-10-12 二次反馈）。
- `web_search` 工具描述同步补充该适用场景（工具描述每次请求都在，离决策最近）。
- `roles/xiaojingyu.md` 人格规则 20 同步补充（控制台重新应用角色卡时随模板生效）。
- 实测另证："扎啤"这类词模型其实认识（拿啤酒颜色与自己的蓝色玩梗），此前的"听不懂"是
  **装傻玩梗**（人设既有规则）而非不懂——用户拍板加约束："装傻要像在演、不能像真懵"，
  即上面的规则②。
- **已手术式部署到生产并复测（2026-10-12 晚，两轮）**：`src/llm/prompt.js` + `roles/xiaojingyu.md`
  + **生产 `config.persona.roleText` 内联快照补规则 20**（停服→改→起服，备份都在
  `/data/qq-agent/backup/*.pre-rule20-*` 与 `*.pre-visrule-*`）。复测（真模型+生产配置+真 Bing）：
  ①「你是扎啤吧」改前 0 搜、"扎啤是什么鬼"式装懵 → 首轮修复后搜 4 次但回答看不出查过（用户
  二次反馈"搜了怎么回答还是一样的"）→ 痕迹规则后回**"搜了半天，扎啤就只有啤酒的意思 / 所以
  你是要夸我好喝？"**；②「你是<生造词>吧」→"搜了下 没这词 / 泽尔跑分是啥 说人话"；③实时信息
  对照「上海今天天气」→ 搜索+web_fetch 后回当天真实天气数据（证明搜到的内容会进回答）；④裸词
  「扎啤」（不是在称呼）不搜、正常接梗——符合"拿不准才搜"。

- **2026-10-12 用户补充：扎啤是最近火的抖音梗，搜索引擎搜不出来是正常的**——当时规则里"搜不到
  就直说没查到"和例子"查了，没这个梗"会把"搜不到"误当成"没这回事"，对短视频平台的新梗是错判。
  用生产同款聚合源实测：`扎啤 梗` 全是啤酒词条；加"抖音"能翻到抖音搜索页/贴吧帖/爱奇艺视频
  （"扎啤吧是什么梗"）这类痕迹，但无一能解释梗本身——搜索引擎确实打不穿。改动：①prompt.js
  规则②改写：一轮没搜到就换关键词（加"梗/出处/抖音/什么意思"）再试；还是只有字面意思时**别下
  "没这个梗/它就是这个意思"的结论**（抖音那类刚火的梗搜不到是搜索盲区，不等于没有别的意思），
  照实说"只搜到字面意思、没搜到出处"，顺势问一句或接着玩；②"查过痕迹"规则的例子从"查了，没
  这个梗"改成照实讲（"搜了两轮只有字面意思……这什么新梗？"）；③`roles/xiaojingyu.md` 规则 20
  同步。**真模型探针**（生产同款模型 + 真聚合搜索 + 更新后的两份文本）：场景A「@犊子 扎啤」
  三次运行都是先搜 2~3 轮变体、回"搜了两轮只搜到字面意思 / 这又是什么新梗"；场景B「扎啤是
  什么梗」追到爱奇艺视频线索后回"抖音那边刚火的我这边抓不到，这又是什么新活"。旧文本同探针
  对照：A 不搜直接接啤酒梗、B 直接给猜测（无搜索痕迹）。**已部署生产**（备份
  `prompt.js.pre-memerule-20261012-230109`、`xiaojingyu.md.pre-memerule-20261012-230109`；
  重启后巡检 9/9、`config.persona.roleText` 与卡文件逐字一致）。
- 顺带发现（**未改配置**）：生产 `webSearch.aggregate.sources` 配了 `tavily / doubao / bing`，
  但 tavily 与 doubao **都没配 API Key**、每次搜索都在静默失败，实际只有 Bing 在干活（聚合层把
  失败源列在返回的 `failed` 里，控制台不提示）。要用这两个源得到「设置 → 搜索服务」补 Key，或
  把 `sources` 精简成 `["bing"]`。

**第四轮全面审查的修复（测试自洽 / 工具出口 / 数据层 / 运维 / 控制台）**

2026-10-12 第四轮全面审查（六路并行 + 逐条核对 + 变异验证）发现的 P1/P2/P3，
全部修复：

- **测试自洽性（P1）**：两个单测文件（forward-reader / experimental-tool-scheduler）静态 import
  tools-core，定义期 `getConfig()` 会把**真实** `data/config.json` 回写一遍 —— 改为先设
  `QQ_AGENT_DATA_DIR` 再动态 import；`layout.test.mjs` 加静态守卫（引用 tools-core 的用例必须
  设临时数据目录、且不得静态 import）。
- **控制台人物记忆页叠监听（P1，第二轮审查的 E1）**：`setHtmlIfChanged` 不改 DOM 时仍重挂监听，
  15 秒轮询把监听叠成多份（点一次「保存备注」变成 N 个 POST）。补 `if (!rendered) return;`
  守卫（与 features.js 同写法）；ui-smoke 增"两轮轮询后点一次只发一个请求"行为用例。
- **存档页六个动作失败不再静默**（标记已读/重试失败批次/核对未知写入/结束线程/测试发送/
  未知操作对账）：补 try/catch 与明确提示；scroll-test 增"必失败 fetch → 逐个按钮给出
  「xx失败：原因」"行为用例。
- **工具出口段头弱化补四处**：`get_group_profile` 的群名/群备注/群公告（与同函数 honors 同口径）、
  `get_message_detail` 的 reply 对象、贴纸备注链路（get_sticker_image / collect_sticker 的
  成功与拒绝文案 / get_message_images 的"你之前看过" / 发送记录里的表情描述）。
- **用量页「全部」档真的给全部**（此前 `Number('all')||7` 变成最近 7 天，标签与数据都错）；
  **首载失败后轮询自愈**（没有骨架就强制重建）；**启动时其余外观轴也以后端配置为准**（此前
  要进一次设置页才套用，换设备首屏是默认外观）；**每日动态的群摘要展开态在轮询重建后保持**。
- **数据层**：会话留档 keepFiles 驱逐不再删运行中/等待中的会话、索引同步收缩；store 读到坏
  reply 行不再抛；人物记忆 / 每日动态 / 空间互动的状态文件坏掉先留档 `.broken-<时间戳>`
  （此前静默回默认、下一次落盘直接覆盖，事后无从排查）；「过去状态」保存映射里两行无效
  `delete` 移除；报名秒数/每日预算/聚合搜索源的空档回退改为回退已存值（不再把数字 0 抬回
  默认、不再把聚合源静默清空）。
- **运行时**：自安排唤醒在会话被移出白名单时显式作废并记日志（此前安排已删、留言无声消失）；
  abortAll 补停提醒循环与自安排唤醒 ticker；主动开话题时间戳改原子写；群游戏终局播报重试加
  指数退避（20 秒→10 分钟封顶，不再每 20 秒打一次日志）；私聊行动兜底扫描补双喂护栏；
  群日报当天错过会补跑（持久化"今天跑过没"）、被观察/暂停挡下时 30 分钟重试（每天最多 8 次）；
  提醒派发日志记全文（派发后运行失败时内容仍可查）。
- **运维**：备份 tar 加 30 分钟超时（此前在停服务之后永不超时，卡住就是把机器人停着等人）；
  更新器 busy 判定补 deploy.sh 的 "may be running" 文案；no-update 把原因写进 state；
  审计清理删除成功才计入 removed；snowluma `.env` 三处写入改原子写（保留原文件权限）；
  codeload 通道把源码包 sha256 记进日志、并修正"与 git 同信任"的过度注释；发布脚本拒绝
  输出到仓库内部路径（`--out=<repo>/src --force` 此前会删工作副本）；health 单元补
  QQ_AGENT_SERVICE / QQ_AGENT_DIR 环境变量；config 防抖存盘与 usage-today 的 tmp 文件名带
  pid；health.json 与价格缓存补权限兜底。
- **CI**：更新器门禁复跑步骤加上第四维「无 devDeps」（`npm prune --omit=dev` 后复跑全套、
  跑完恢复），防止"用例裸 import devDep 时 CI 全绿、真门禁才挂"。

- **第二轮独立复核的跟进（2026-10-12 晚）**：人物记忆页的"正在读取…"占位符改走 `setBoxError`
  —— 强制刷新后数据没变时 `setHtmlIfChanged` 会判成"没变化"跳过重画，占位符会永远留在列表里
  （点「刷新」卡住、只有 F5 能救；与上面那条监听叠加同在 `loadGlobalMemory` 这条链上）；
  `updateConfig` 的 tmp 补上 pid（防抖那条加了、主路径漏了：同名 tmp 会互相截断，且对方先
  rename 走之后本方 rename 会 ENOENT 把保存抛成 500）；三条"咬不住"的锚点加固（审计清理要匹配
  `catch { continue; }` 本体、发布脚本要匹配 `outIsRootOrAncestor || outInsideRepo` 条件本体、
  config tmp 改成"两条路径都带 pid"的计数断言）——它们此前只断言顺序或"包含变量名"，把守卫
  删掉照样绿。

验证：本地全量（语法 / scan / unit 43 环境失败基线零差异 / local / regression / lint）+
服务器普通与门禁模拟双环境复跑全绿；九个关键修复做了变异验证（改回坏形态必须恰好变红），
另有两轮独立复核（双喂护栏按"会话|id 精确集合"修正；第二轮提出的占位符卡死、config tmp、
弱锚点已按上面那批跟进，四个新/加固断言各做变异——各自恰好 1 红）。

**测试布局清理**

移除失效的端到端审计脚本 `test/selftest.mjs`（已退役的黑话研究时期的历史场景，
Windows 与 Linux 双平台实测均失败，且不在单元/本地回归/更新门禁的任何清单内）；`package.json`
的 `test:legacy-selftest` 脚本、`test/README.md` 与迁移说明中的对应条目同步移除。

- 跨午夜时钟盲区（2026-10-13 凌晨实测）：`test/orchestrator.test.mjs` 的两条"静默段顺延"用例把
  时间窗写死在"不是今天"的凌晨 00:01——在每天 23:57–00:01 之间，下一个窗口只剩不到 4 分钟就开，
  "顺延到即将打开的窗口"本身正确，但用例"必须晚于 now+4min"的断言会误报（当晚 23:59 跑全量时
  红了一条）。改为 `farWindowFor()`：窗口放在"不是今天"的星期几、取**当前时钟那一分钟**，
  任何时刻下一个窗口都至少在 ~24h 后；并补一条边界回归用例把 23:57:30 / 23:59:59 / 00:00 /
  周日→周一这些时刻钉死（退回写死 00:01 即红）。顺带清掉仓库里测试残留的未跟踪 `data/` 与
  陈旧工具状态 `.mimosa/`，跑完整套件确认不再生成。

**第三轮全面审查的运行时与安全修复**

2026-10-10 第三轮全面审查（五路并行 + 逐条核对）发现的 1 条 P2 与一批 P3/旧账，
全部修复：

- **提醒/自安排唤醒不再被时间控制静默段吞掉**：到点时若处于静默时段/观察模式，提醒顺延到
  窗口恢复（此前干等，持续静默超过 12 小时会被作废窗口静默清掉）；自安排唤醒的留言同样
  顺延保留（观察模式下作废并记日志）。
- **手动唤醒遇未回收租约时明确拒绝**（此前静默吞掉、控制台却显示已触发）；排程失败收尾后
  不再重新安装定时器；无租约的主动唤醒失败也清理 outbox 残行。
- **群游戏终局播报发送失败不再丢局**：挂起重试，送达后才收尾。
- **空间互动账号不一致走退避**（此前 1Hz 空转）；每日动态 MOMENT_BUSY 不再跳过当天；
  跨午夜槽位用自己的日期；狼人杀「毒药 3」解析修正（最长前缀优先）。
- **好友列表拉取失败沿用旧库已知好友**，不再把 is_friend 全表清零。
- **群游戏关掉时摘除 group_game 工具**（工具表与提示词同判）。
- **工具出口统一过段头弱化**：群文件/相册/用户资料/群荣誉/翻译/语音转写/OCR/身份档案/
  memory_query 的群友可控内容统一 sanitizeUserText（含 2026-10-10 审查点名的 8 处）。
- **会话留档保留期 90 天**（此前默认永不清理，磁盘与内存索引双向无界增长）；用量端到端
  测试改用现拿空闲端口（不再可能被固定端口占用拦住更新门禁）。
- **有界读补齐 5 处**（巡检 / owner 通知 / ops 探测 / 协议端探活 / 更新器 GitHub API）；
  控制台 500 错误响应统一脱敏截断。
- **文档对齐 13 处**（AUTO_UPDATE 门禁描述、OPS 巡检 9 项与子命令表、LINUX 参数校验与
  更新器口径、README 连接状态与人物印象、群游戏默认白名单等），并修正 ops.js 两处帮助文本
  （health-check 检查项数、deploy 的 QQ_AGENT_ROOT_DIR 废弃标注）；第二轮补齐同说法残留
  3 处（LINUX OneBot 段、两份 README 的 bash -n、ASSET_OBSERVABILITY 页名），并把新行为
  写进用户文档（会话留档 90 天、提醒/自安排唤醒静默段顺延、qzone 账号不一致退避、
  MOMENT_BUSY 回到待执行自动重试、README 游戏清单补狼人杀）。
- **日报与每日动态的称呼统一**：生成材料里的人名走备注/代号优先（群日报的"参与活跃"
  统计与聊天样本、每日动态的群聊材料），不再喊群名片——v0.8.3 的称呼统一当时只接了
  聊天提示词与工具出口，日报/动态漏了（2026-10-11 用户反馈）。

**表情收藏判定标准补上控制台入口**

v0.8.4 起 `sticker.collectCriteria` 可在 `config.json` 里自定义，这一版把它补进
控制台：**设置 → 聊天设置 →「所有模式 · 表情包」** 新增"收藏的判定标准"多行文本域。

- 留空 = 内置默认（与之前完全一致）；保存写入 `sticker.collectCriteria`（空白按空串落盘）。
- 只影响"哪些图会被收进表情库"，不影响聊天与发送；改完即时生效、不用重启；判定时超 2000 字只取前 2000。
- **涉及文件**：`ui/pages/chat.js`（文本域，`maxlength=2000`）、`ui/pages/settings-save.js`（保存映射）、
  `src/core/config-legacy.js`（写入侧 2000 字上界，与判定期同口径）、`test/render-test.mjs`、
  `test/config.test.mjs`（渲染 / 保存 / 夹取三条断言）、`docs/CONFIG-EXAMPLES.md`。

## 10. 表情收藏的判定标准可配置（PR #31）、更新门禁不再依赖机器的 docker 访问（v0.8.4 起）

**表情收藏的判定标准改为可配置**（社区贡献 PR #31，感谢 muhan5102）。给表情收藏判定加一个
可选配置 `sticker.collectCriteria`：**留空 = 内置默认（默认值 = 现状）**，填了按自己的口味走。

- **失败模式**：判定标准原本写死在 `#judgeSticker()` 的提示词里（"以后聊天时用得上吗"，而且把
  "带字的梗图、抽象搞笑图"一律算作值得收）。不同角色的取向不同 —— 有的部署希望库里以 ACG／
  动漫画风、干净卡通的图为主，技术群可能正好相反 —— 想调只能改源码，而升级会整树替换 `src/`，
  改一次丢一次。
- **现行做法**：`sticker.collectCriteria`（字符串，默认空）。只写"收什么 / 不收什么"，身份那句
  （你是「谁」、正在看谁的图）仍由代码补在前面；填了就用配置的，留空用内置默认（默认文案与
  改动前**逐字相同**），超长截断到 2000 字防撑爆判定请求。自动收藏与聊天里主动收藏共用这一份
  标准，改完即时生效、不用重启。
- **涉及文件**：`src/onebot/sticker-manager.js`（`STICKER_JUDGE_DEFAULT_CRITERIA` 常量与
  `stickerJudgeCriteria()`）、`src/core/config-legacy.js`、`src/tools/tools-core.js`、
  `test/sticker-collect-criteria.test.mjs`、`docs/CONFIG-EXAMPLES.md`。

**更新门禁不再依赖机器的 docker 访问**（无 docker 组的管理器也能升级本体）。`test/ops-health.test.mjs`
里有 3 条断言"全绿 / healthy"的用例直连真实 `/var/run/docker.sock`，而更新器的部署前门禁跑在
加固 unit 里：该单元继承的用户管理器没带 docker 组时，套接字必然不可访问、`sudo -n docker`
回退又必被 NoNewPrivileges 挡死 —— 3 条用例必红、**门禁拒绝升级**（issue #30 评论实测；
2026-10-10 以"000 假套接字 + NNP"逐字复现：恰好 3 条）。CI 与开发机的测试进程都在 docker 组里，
这条机器环境依赖一直不可见。

- **现行做法**：该测试文件统一把 `DOCKER_HOST` 指向自建的可读假套接字，与机器环境解耦；
  "不可访问 → 报红"的真实失败路径仍由专用用例（000 权限套接字 + 注入 NNP 状态）确定性覆盖；
  "sudo 回退可用 → 报绿"那一支新增可注入的 `sudoDockerProbe` 并补确定性用例。CI 与发布闸门的
  加固复跑同步补上"无 docker 访问"维度（000 假套接字 + `DOCKER_HOST`）。
- **影响面**：正是原始 issue #30 那批机器（用户管理器缺 docker 组）—— 他们不只更新协议端
  失败，**更新本体也被门禁拦死**；本版之后这类机器可直接升级（协议端更新仍需要 docker 组）。
- **涉及文件**：`src/core/health-check.js`（可注入的 `sudoDockerProbe`）、`test/ops-health.test.mjs`、
  `.github/workflows/ci.yml`、`.github/workflows/release.yml`。

## 11. 修复「更新装不上」（v0.8.2 门禁在加固单元里必败）、报错可读性、提醒归属与称呼统一（v0.8.3 起）

这一版首先是**修复一个发布级缺陷**：v0.8.2 的部署前门禁在标准部署里必然失败 —— 两条
`sudo -n docker` 回退用例读取真实进程的 NoNewPrivileges 状态，而门禁本身就跑在带
`NoNewPrivileges=true` 的 unit 里，于是**所有标准部署（含作者自己的服务器）都装不上新版本**
（Issue #30 报告者与群友反馈的"升级失败"同一根因）。同时：更新失败信息改为**列出失败用例**
（此前截取输出结尾 2000 字符，结尾往往全是狼人杀/卧底这类按字典序收尾的通过项，真正的失败
一条看不见）；新增**提醒归属**与**称呼统一**两条群友反馈的改进。

### 更新门禁在加固单元里必败（发布级缺陷）

**现象**：控制台点「更新」或定时检查 → 候选版测试里两条用例失败 → 门禁拒绝部署 → 装在
v0.8.1/v0.8.2 的机器全部装不上新版本；失败还会触发"自动更新自停 + 私聊通知 + 巡检报红"，
而通知里嵌的错误信息整段是群游戏测试名（用户原话："为什么爆群游戏的内容"）。

**根因**：`test/snowluma-update.test.mjs` 里两条 sudo 回退用例经工厂构造更新器时**没有注入**
NNP 探测，落到了真实的 `/proc/self/status`。加固环境下代码会正确地"一次 sudo 都不试"并给出
加固提示，与用例的断言相矛盾。CI 与普通 shell 都没有 NNP，所以一路绿灯到线上才炸。

**改动**：
- 两条用例改为**显式注入**环境（工厂默认未加固；加固路径由专门用例覆盖）；
- `ci.yml` / `release.yml` 新增一步"**更新器门禁全清单**（`umask 0077` +
  `setpriv --no-new-privs` 跑 unit + local + 四个回归 harness + scan）"，把这类"只在门禁
  环境里才失败"的问题挡在发布之前。
- **两处顺带纠正**：① 手工 tar 部署必须把版本 SHA 写进**数据目录**的 `deployed-revision`
  （`QQ_AGENT_DATA_DIR` 指向的那份；写进应用树里的 `data/` 无效 —— 更新器读不到，会一直
  以为机器落后于目标版本、每次检查都真跑一遍完整管线然后失败）；② 失败信息组装改为
  `failureDetail()`：有 TAP 失败项就列出用例名（含 `describe()` 内的缩进形态与
  `error: |-` 块里的 actual/expected）与 `# tests/pass/fail` 汇总，找不到才退回旧口径。

### 提醒归属：谁提的、提醒谁（群友反馈）

- **现象**：a 说"12 点提醒 b 去吃饭"，到点机器人却说成"b 自己设的提醒"。根因两条叠加：
  提醒不存归属（旧 `createdBy` 存的是机器人自己的名字，从未使用）；派发时整条内容被套进
  "你之前给自己留过话"（那是自安排唤醒的框架）、且只有"有人让你"没有名字 —— 模型只能自己圆。
- **改动**：`remind` 新增可选 `to`（提醒谁）/ `from`（谁请你提醒的；**必须能在本轮消息里
  对上人**，对不上就不记 —— 防"就说是管理员让提醒的"这类借名与猜错）；落盘
  `createdBy/targetName`（段头弱化 + 40 字）；派发话术收敛到 `reminders.buildReminderNote()`
  唯一真源（带归属=「之前彭于晏让你在 12:00 提醒吴彦祖：去吃饭」；缺归属=「之前有人让你…」
  加"别猜、也不要说是被提醒的人自己设的"）；`【定时提醒】` 的唤醒改走**逐字分支**、不再套
  "给自己留话"框架，到点提示词也不再自称"管理员从控制台唤醒"；条数预算
  `reminderNoteCost()` 把归属名计进去。
- **控制台**：提醒页每行显示"谁请你提醒谁"（`/api/reminders` 透出 `from`/`to`）。

### 称呼统一：按 QQ 的备注/代号（群友反馈）

- **现象**："我让 bot 以后叫他 pyy"，机器人有时喊 pyy、有时喊群名片。机制已有半套：
  `memberNotes`（人物记忆页「备注」）在提示词消息行本就"备注优先"，但**工具出口没接**
  （历史消息 / 成员列表 / 消息详情 / 成员提示仍用群名片），且**没有聊天侧写入口**
  （`set_remark` 改的是 QQ 客户端备注，不影响聊天里的称呼）。
- **改动**：新模块 `core/display-name.js` 的 `displayNameOf()` 作为唯一口径（备注 > 群名片 >
  QQ 号，含段头弱化），接入六个工具出口与提示词消息行；新增工具 `set_member_note`
  （QQ 号 + 称呼，≤16 字，空串=清除；只给当前会话出现过的人设，号码编错会被拒——与
  `memory_append` 同款护栏）；写入口径收敛到 `memory-global.setMemberNote()`；控制台
  人物记忆页标题改为「备注（称呼/代号）」并点明"群里让机器人记的也是这一份"；`set_remark`
  的说明改为指向它。
- **两个写入方的一致性**：控制台保存备注前**每次重取现值**再拼整表（此前用旧快照做
  `__replace__`，会把群里刚记下的称呼整表抹掉）；设置页保存不再顺带回传备注表（深合并会把
  别处已删的键复活）。

### 测试

- 新增/调整用例 12 条（提醒归属与派发话术、`from` 校验、称呼口径与工具、控制台 reminders
  API、prompt 的 paced 唤醒措辞、`failureDetail` 的缩进与块形式）。
- 验证：本地全量 1465/1413/43（与 Windows 环境基线逐条一致）；服务器普通与加固环境各
  1465/0；CI 与发布闸门都会把门禁全清单在加固环境下复跑一遍。

## 12. 控制台更新协议端修复（Issue #30）、协议端随版本对齐、值班台视觉身份与安全排雷（v0.8.2 起）

这一版四条主线：把"控制台更新协议端报 docker 权限不足"（Issue #30）从根因修到提示文案
（部署脚本自愈 + 按本机状态生成精确命令）；新增**协议端随 Agent 版本对齐** —— 我们发版
动了协议端基线，用户更新本体时顺带升级，默认开；控制台立起「值班台」视觉身份（一页两级
表面 + 细线、设计标度收口、材质轴五档 + 边缘折射）；并做一批安全与稳定性排雷（工具 URL
直通协议端形成 SSRF、上游响应无字节上限、`send_group_file` 可读本机文件外发、
`docker compose pull` 期间事件循环被冻住、台账保留期清理"在线等于没执行"）。

### Issue #30：控制台更新协议端报 docker 权限不足

**现象**：控制台点「更新协议端」报
`permission denied while trying to connect to the Docker daemon socket`，而同一账号在交互
shell 里 `docker` 一切正常。

**根因**：不是 `docker.sock` 权限配错 —— 是**跑控制台的进程没有 `docker` 组**：控制台是
systemd 用户服务，补充组在 `systemd --user` 管理器启动那一刻冻结（开了 linger＝开机那一刻），
之后 `usermod -aG docker` 只影响新开的 shell。实测非 root 进程无法给自己补上缺失的组
（`systemd-run --user -p SupplementaryGroups=docker` 报 Operation not permitted），
"在进程内自愈"这条路不存在。

**修法**：
- **部署侧自愈**：`deploy.sh` / `deploy-all.sh` 收尾检查"部署用户在不在 docker 组、服务进程
  拿没拿到组"，缺什么补什么 —— 加组 + 用 **stop → sleep 3 → start** 重建 user manager
  （自动更新场景跳过重建、只加组）。实测拆掉两颗雷：`systemctl restart user@` 会撞
  `status=219/CGROUP` 且失败后不自动恢复、`loginctl terminate-user` 也不会把管理器带回来
  —— 文档、提示与测试都不再推荐这两条。
- **运行时回退**：直连撞"套接字没权限"回退 `sudo -n docker`（非交互一次；没有免密 sudo 就
  立刻失败、不会挂住）。但标准 unit 带 `NoNewPrivileges=true`，加固部署上这条回退不生效
  （如实报因，不再假装能用）；`QQ_AGENT_NO_SUDO_DOCKER=1` 可关。
- **提示与预检**：更新前预检先探一次 `docker info`（含回退），两条路都不通才给人工步骤；
  错误提示按**本机状态**生成精确命令（`dockerGroupDiagnosis` / `dockerSocketHintLocal`）。
- **修掉一条永不过期的假绿**：健康检查改读**主进程**的 NNP 状态（原来拿巡检进程自己的
  sudo 结果当证据，加固部署下永远绿）；巡检新增 `docker-socket` 项。
- **代价须知**（docs/LINUX.md）：`usermod -aG docker` ＝ 账号 root 等价权限，三条出路
  （接受 / 关掉控制台更新并摘组 / `server.host` 收回 127.0.0.1）写在文档里。

### 协议端随 Agent 版本对齐（新功能，默认开）

**背景**：协议端基线（`SNOWLUMA_BASELINE_IMAGE`）是代码常量，只随本体新版本到达用户机器；
"部署新版本后主服务带新代码重启"是看到新基线的唯一时刻，此前这一刻什么都不做 —— 于是
"能力已具备、协议端太老"（贴纸显示成图片那类）永远要用户自己 ssh 进去升级。

**改动**：在这一刻做一次对齐（复用更新器全套：改 `.env` → `pull` → `up` → 等就绪 →
失败自动回滚；数据卷不动、登录态保留），语义是"**我们发版动了基线，用户更新 Agent 时顺带
升级；没动，就什么都不发生**"（基线没变时 `outdated` 为假，天然 no-op）。默认开；自定义
镜像（`autoUpdate.snowluma.image`）永远优先，锁版本的机器不被自动动；设置页 OneBot 分区加
「随智能体版本对齐协议端」开关；失败只记日志，绝不影响 Agent 更新自身的结果。

**配套**：更新器由 `spawnSync` 改**异步执行** —— `docker compose pull`（超时 300s）期间
整个主进程事件循环被冻住（消息不处理、控制台无响应、`/healthz` 探测失败、SIGTERM 推不动，
systemd 到点 SIGKILL 整个 cgroup），而手动 / 周期 / 随版本对齐三条路径共用它。

### 值班台视觉身份：两级表面、标度收口、材质轴与边缘折射

- **标度收口**：323 处字号、139 处圆角（含 JS 内联样式）全部改走 token，`ui/style.css` 里
  `font-size: Npx` 与 `border-radius: Npx` 归零；只加两档 —— `--fs-2xs`（10px，芯片/标签/
  微元信息）与 `--r-pill`（999px，"两端全圆"是几何、不随 `--r-scale`）。顺带清掉
  `[data-theme='dark']` 块里被 `:root` 覆盖的三行圆角死声明（改那份会"改了没反应"），
  `--r-scale` / `--zoom` 的兜底搬到 `:root`（亮暗对称）。
- **一页两级表面**：KPI 那一行整体算**一块**浮起表面（格与格之间 1px 发丝线），`.panel` 改
  **细线分节**（无描边/圆角/底色）。两条实测踩出来的规则：细线不能用"容器底色 + gap"画
  （auto-fit 换行时最后半格会露线色空白），改用格子自己的左/上 box-shadow 画进缝里；玻璃
  必须加在**整行**（`.kpi-grid`）而不是每格 —— 每格一个会踩嵌套 backdrop-filter 发白。
- **`--voice`（黄铜）**：全站唯一暖色，只代表"这是机器人说的" —— "已发言"徽章、上下文
  assistant 那回合（2px 铜色左沿 + 铜色标签）、归档表里它自己发的消息、总览「机器人」卡。
  数值过三道对比度门槛 + 五套色板两两可分辨。
- **材质轴（第 8 轴）+ 边缘折射**：材质五档（实心 / 磨砂 / 液态玻璃 / 亚克力 / 描边）只决定
  "表面怎么呈现"，正文对比度仍由色板决定。边缘折射（实验，默认关）按每个表面的实际尺寸用
  canvas 算圆角矩形 SDF 位移场喂 `feDisplacementMap`，只有边缘弯折；三条降级（不支持
  `url()` 滤镜 / 无 canvas 2D / 关动效 → 整项不生效）与元素数、位移图尺寸、滤镜表三处上限。
- **两个只有真浏览器才现形的坑**（已修、各留回归用例）：`background-clip: border-box` 的
  渐变描边**只在填充不透明时成立**（半透明填充会让白渐变铺满整卡 —— 前几版"顶上泛白"的
  真凶）；折射的 `slice(0, 14)` 按文档顺序取前 14 个，而排在前面的隐藏视图把名额占满 →
  表现是"开了什么都没发生"，改成先筛有几何尺寸的再截断。
- **退回一刀品味改动**：默认色板"更冷更中性"退回原值 —— 量化过：那刀真正的改动是彩度，
  暗色 `--muted` 对比度 7.52 → 6.43（净退步）；退回后铜色压在原底色上对比反而更高，
  证明身份收益来自 `--voice` 本身。影响每一屏的品味改动应该先问。
- **动效收口**：折叠面板展开/收起都走高度过渡；列表行退场先量后写（删 N 行不再触发 N 次
  强制重排）、行又回来时取消退场；KPI 数字计数没变不滚；悬浮位移全部 gate 在
  `(hover:hover) and (pointer:fine)`。

### 安全与稳定性排雷

- **工具的 URL 直通协议端形成 SSRF**（`send_group_file` / `set_my_avatar` /
  `read_image_text` / `upload_to_group_album`）：模型给的地址原样交给 OneBot 去取，那条请求
  发生在我们网络层之外、`safe-fetch` 完全盖不到 —— 提示词注入 + 内网地址就是现成的 SSRF
  与外带通道。新增 `assertPublicUrlLiteral` 并 4 处接上（刻意同步、不做 DNS：地址最终由
  协议端解析，DNS 版既防不住 rebinding 又会把工具绑死在"我们这边能解析"上）。
- **`send_group_file` 非 http 地址一律拒**：非 http 前缀（`/app/data/config.json`、
  `file://…`）会原样透给协议端当本地路径读本机文件发进群；本机内容改走 base64 通道。
- **上游响应全族收口为有界**：`core/http-body.js` 新增 `readTextBounded` / `readJsonBounded` /
  `readBytesBounded`，18 处"先整包读入再判长度"（上限形同虚设）替换为边读边砍，按用途分档
  上限（聊天 8M / 搜索 JSON 2M / Bing HTML 1M / 图片生成 16M）；退化流分支对 `{}` 桩不再抛
  裸 TypeError、字符串块不再让计数变 NaN（"有界"静默失效）。`safe-fetch` 的 truncated 改由
  读取路径如实带出（原来拿 body 长度反推，截断页恰等于上限会漏标、完整页会被误标）。
- **租约回收撞上在跑的执行会重复回复**：执行卡在不可中断的 await 里时租约先到期，
  `recoverExpired` 把消息放回 pending，可那个执行还活着、稍后照样把消息发出去 —— 同一批被
  答两遍；现在排除本进程仍在跑的租约（`liveLeases` 登记/注销，两处调用点有跨文件锚点）。
- **台账保留期清理"在线等于没执行"**：identity / relationship / incident 三本台账的清理挂在
  构造函数里，进程不重启就永不执行（线上连跑 21 天＝等于没执行）→ 新增
  `core/ledger-retention.js`（进程内每日闸门、上海自然日、逐项 try/catch、失败只记日志不上抛，
  刻意不挂 5 秒循环以免每 5 秒全表扫描）；runs 台账抽成 `store.pruneRuns()` 挂进控制台每日
  清理（第 4 个 target）。
- **SnowLuma 备份保留 3 份**：此前每次升级都建备份且从不清理（反复升级会把数据盘吃满），
  改为**创建时**轮转；删除范围三层收口（绝对路径 + 只看 backups/ 直接子目录 + 目录名必须
  匹配时间戳）。
- **deploy-all.sh 的密码轮换是死代码**：拿改写后的新值去比新值，"新 != 新"永不成立 →
  轮换永不执行，容器里还是旧密码、登录进不去且没有任何报错；改用改写前捕获的旧值比较并补
  `-n` 守卫。
- **禁言报错时区收口**：日期与时刻统一上海时区（`TZ=UTC` 部署在北京 0–8 点间日期会差一天）。
- 兜底 ticker 与 `drainBacklogAfterResume` 补 `hasLeasedRun` 闸门（缺了它硬崩溃后每 5 秒
  新建并中止一个空会话 —— 会话列表被刷屏、新消息这段时间不被处理）。

### 测试、文档与 CI 卫生

- **测试临时目录自清理**：全量一轮往 /tmp 堆 220 个 `qq-*` 目录（185 处 `mkdtempSync` 各自
  既不删也不登记）→ 新增 `scripts/test-suite.mjs`：每次运行建一个专属根目录、spawn 子进程时
  把 TMPDIR/TMP/TEMP 指过去，跑完（含失败、SIGINT/SIGTERM）整体删除；对运行中服务的 tmp
  前缀（ffmpeg/ffprobe 等）显式排除。实测残留 220 → 0，用例数与通过数一个不差。
- **更新器的部署前预检对齐 CI**：原先只跑 `node --test`（依赖 happy-dom 的用例整体 skip）
  且不跑 lint，门禁弱于 CI，UI 类回归可以直接被部署上线；补齐 `test-prompt` / `render-test` /
  `scroll-test` / `usage-e2e`、`test/local` 与 `ops scan --strict`（lint 由 CI 与发布闸门
  覆盖，理由写进注释）。
- **新增测试**：`review-2026-10-09.test.mjs`（租约 live 过滤、runs 进每日清理、NNP 三口径、
  自愈序列"不许 restart user@"、两颗雷、readBounded 边界、tmp 前缀、基线真源、设计标度
  单源、JS `var()` 完整性、两级表面与折射清单一致）＋随版本对齐决策 6 场景单测与真 app/假
  updater 集成 ＋ `ui-smoke` 真机复选框断言；多条做了**变异验证**（把修复改回旧写法必红）。
- **文档**：docs/LINUX.md 重写 docker 权限一节（成因/查证/修复 + 代价须知 + 从不推荐
  `restart user@` / `terminate-user` 的理由）、docs/AUTO_UPDATE.md 补随版本对齐配置、
  docs/UI-SMOKE.md 新增「值班台身份」人眼验收清单。

## 13. 控制台外观 v3、平台能力与协议端 1.14.22 接入、两轮复审收口（v0.8.1 起）

这一版三条主线：**控制台外观**（七轴 + 主题切换波纹 + 侧栏图标条 + 设置页分区菜单，逐项对齐参照
控制台）、**平台能力**（读写分开关、每项列工具、闸门配额可调、按群覆盖，以及换头像/改资料、
QQ 语音音色）与**协议端 SnowLuma v1.14.22 的能力接入**（表情回应收发、私聊输入状态、
资料/群资料、QQ 语音、OCR、转写快路径、表情目录在线化），并把协议端版本做成控制台可见、
可一键/自动更新。附带第十七轮全项目复审（8 P2 + 18 P3）与两轮控制台/运行时复审的收口。

### 控制台外观 v3（七轴）+ 交互与动效

**现象**：外观只有零散五项，"改完没生效"的窗口多；换主题硬切、面板选中态与生效值会不一致
（改完切走再切回就"忘了"）；分段控件没有滑块、方向键按了没反应；参数行里的输入框一路撑满整行，
一页看起来像堆满表单；侧栏在窄窗口下与内容抢高度。

**改动**：外观扩成七轴（明暗 / 深色强度 / 色板 / 强调色含作用范围 / 侧栏样式 / 背景 / 字体 /
圆角 / 缩放 / 密度 / 对比度），**点了就生效、点保存才落服务端**，并在设置页独立成「外观」分区
（老配置按 v2→v3 迁移，选择不丢）。强调色的柔和底/描边/焦点环与控件轮廓色改由 `color-mix`
从 `--accent`/`--text` 现算，首屏内联脚本只抄一个值；**兜底必须用 `@supports` 单独开块**——
同一个 `:root` 里"先写兜底再写 color-mix"是无效的（同块内后者永远赢，而属性值在计算期失效会让
底色直接消失）。换主题/强调色/色板走 View Transitions 的圆形波纹，带忙碌守卫与两层兜底，
关掉动效时直切。

- **侧栏**：悬停/焦点展开的图标条（248 ↔ 64，260ms `cubic-bezier(.4,0,.1,1)`），标签淡入淡出
  而不是被切断；底部新增「固定」图钉，与「外观 → 固定侧栏」互为镜像（写回 `ui.sidebarPinned`）。
  内层宽度按**内容盒**算（`--side-w-inner = --side-w-full − 2×--side-pad-x`）：写成外框宽会让
  底部那一排顶出右缘、把最右的图标裁掉。
- **设置页分区菜单**：选中块与主导航共用一份实现（`ui/core/nav-pill.js`，重建 DOM 时回收复用
  滑块节点，否则动画会变成"直接出现在终点"）；切分区把当前项带进视野（只滚侧栏自己，
  `block:'nearest'` 语义）；当前项补 `aria-current="page"`；自滚加 `overscroll-behavior: contain`
  + `scrollbar-gutter: stable`。
- **其余**：分段控件补滑块（与列表滑块同款"首次落位不滑动"）与方向键/roving tabindex；开关统一
  自绘成 44×24；参数行改「标签列 + 控件」两栏；图标换成统一 SVG（原来渲染成黑块）；新增
  「总览」首页并作为默认落点；立起设计标度（4px 间距步进 / 角色化圆角 / 字号档位）。

### 平台能力：写入闸门与控制台细化

- **写入闸门按"真人的标准"收紧**：换头像改按周，其余按 10/小时 · 1/天 · 1/天；默认值一并收紧
  （15/小时 · 2 · 3 · 1 天）。
- **控制台「平台能力」页重塑**：能力卡片 + 工具名 mono chip + 配额表 + 按群覆盖双列面板；
  读写分离 15 键、每项列出所属工具、闸门配额可调可看（键表唯一在 `src/core/platform-gates.js`）。
- **新增能力**：换头像 / 改 QQ 资料（`set_qq_avatar` / `set_qq_profile`，**默认关**）、
  QQ 语音音色（控制台可选并固定音色，不选则维持让模型自己挑）、合并转发卡片、群文件、
  群相册、已读标记。
- **复审修正**：控制台「平台能力」页 11 个开关一个也存不下去——装配挂在了 `sec === 'chat'` 块里
  而界面还提示"已保存"（P1，已加真实 DOM 用例：改控件 → 点保存 → 断言 POST 体）；三条可见写入
  （QQ 语音 / 群文件 / 传相册）绕过发送队列 → 各自新增 sender 方法走 `#deliver`（写路径锚点
  7→10）；按群覆盖行间的游离逗号（外层 map 返回数组未 flat）、配额用量按 `item.key` 索引
  （分组简称对不上规范键）等三处真机才暴露的问题。

### 协议端 SnowLuma v1.14.22 能力接入

- 背景：协议端从 v1.14.15 升到 v1.14.22（198 个动作，此前只用到 29 个）。本批接入"像真人 /
  信息更全"这一类；管理面（禁言/踢人/改群名）与敏感面（凭据/裸包）明确不做。
- 接入清单：私聊「正在输入」（`set_input_status`，群聊 no-op，开关 `send.typingIndicator` 默认开）、
  表情回应收发（`react_to_message` / `get_message_reactions`，**只贴机器人自己的消息才唤醒一轮**，
  群里别人互相贴只落一条记录）、资料类工具（`set_my_signature` / `set_my_status` / `set_remark`，
  各带 24h 闸门）、QQ 内置 AI 语音（`send_qq_voice`）、OCR、语音转写快路径、表情目录在线化。
- **贴纸按「表情样式」发送**：image 段带 `sub_type:1` + `summary:'[动画表情]'`——修用户反馈的
  "发表情包显示成图片"（根因在协议端版本：v1.14.20 起才有这个能力）。
- 线上实测后的三处修正：群资料字段名（简介在 `group_memo`、描述在 `group_description`，原先
  猜的键全落空 → intro 恒为空）、公告/简介里的 HTML 片段统一清洗、私聊**不支持**表情回应
  （协议端 retcode=100）→ 工具层直接给出可执行说明。

### 协议端版本可见 + 一键/自动更新

- 基线镜像 v1.14.15 → v1.14.22；新模块 `src/core/snowluma-update.js`：目标镜像**沿用当前镜像站
  前缀**（国内机器不能硬换成 docker.io）、只改 `.env` 里 `SNOWLUMA_IMAGE` 那一行（其余键含令牌
  原样保留）、更新前备份 → `compose pull` → `up -d` → 等 WebUI 就绪；**pull 失败只还原配置、
  起不来自动回滚旧镜像**、同一时刻只允许一个更新；镜像引用加白名单校验（此前可往 `.env` 注入变量）。
- `ops snowluma-version` / `snowluma-update [--to 镜像] [--dry-run]`；巡检新增 `protocol-version`
  项（低于推荐 1.14.20 时提示"贴纸会显示成图片、可一键更新"，不算不健康）。
- 控制台：`GET /api/snowluma/version`、`POST /api/snowluma/update`、`POST /api/snowluma/rollback`；
  隧道脚本把"登进去要用"的凭据跟着 URL 一起打印（原来只给地址，用户卡在登录页）。

### 第十七轮全项目复审（8 P2 + 18 P3）

- **控制台 `moduleLog` 不再把纯文本日志合成 `severity:'error'`**（群日报/群游戏/空间互动一开
  就是假告警风暴）；各模块记真实异常时把 `Error` 传进来（15 处调用点同步改）。
- `tools-core` 的 `collect_sticker` 补传 `chatKey`：限频桶漏参会让单会话额度退化成跨会话共享。
- `daily-moments` 的图片候选支持 `base64://`：此前本地库贴纸（上传/生成/收藏的图）永远配不进说说。
- `#wake` 前置段（`add` 之前：预算判定/未读扫描/档位解析/`claimUnread`）整体加兜底。
- `src/ops.js` 两处 `?token=` 改请求头：查询串令牌已收窄到 `/api/events`，原写法拿到 401 后
  照样解析 JSON → audit 会打印看着正常的**假数据**并误判通过。
- 更新链两处死锁/自相矛盾：控制台改过部署分支/仓库后 `verify-deployment-target` 永远拒绝；
  `disableOnFailure` 的自停会被控制台任意一次保存悄悄抹掉。
- `sender.classifyTransportFailure` 认 WS 帧级证据（`WebSocket is not open` / 压缩中被关
  ＝确定未投递）：此前既不重试也不标记，落 `unknown` 挂人工核对。
- `/api/asr/uninstall` 要求显式 `confirm`（约 500 MB 不可逆删除，此前只靠前端对话框）；
  无令牌模式的"仅本机"判定对转发头 fail-closed。

### 两轮控制台/运行时复审收口

- **运行时**：`#wake` 的前置判定（`canRun`/`#chatRuntimeDecision`，含会话元数据读写）与
  `scheduleWake` 的预判段整体兜住——store 一报错，等待中会话会永远停在"等待中"、`pendingWake`
  永久占位会让那个群**从此不再被自动唤醒**；`allow`/`deny` 名单形状坏掉不再抛（那条判断在每条
  消息的进路上，抛一次就等于机器人静默不吭声）；未读扫描窗口与 `claimUnread` 的领取上限统一为
  `min(100, batchLimit)`（此前窗口更大，超预算降级时会回没被 @ 的群）；`send.byLengthMs` /
  `drainDelayMs` 的 **0 不再被 `|| 默认` 吞掉**；健康检查豁免 `onExceed='block'` 的"到期未处理"
  （此前每小时误报一次停滞）。
- **控制台**：总览页两条跳转链接此前调 `window.switchTab`（生产里不存在）→ 点击只抛 TypeError；
  异常等级/状态英文原样漏到界面；总览日期改用上海时区（与服务端日切同口径）；外观面板改从
  "当前生效值"渲染（此前读已保存配置 → 切走再切回，自定义强调色会被打回预设）；思考档位重建后
  改用 `enhanceSeg`（此前滑块定位与方向键一起失效）；存档 / 会话记忆 / 用量表补键盘可达；
  人物记忆轮询去重（此前会把正在读长文的人弹回顶部）；浮层支持 Esc 关闭；`loadSettings` 在配置
  接口失败时不再抛未处理拒绝；外观「主题微调」行不再重复出现两个"默认"；输入框摆放按
  设计系统惯例重排（固定宽度用于已知长度的数字、标签列 + 控件、独立表单留白）。
- **测试**：新增 6 个测试文件（外观轴与色板可区分性、侧栏与设置分区菜单、两轮复审的源码锚点与
  行为用例、模拟群 21 例：混合段/双群并发/硬切分/失败定性/禁言/时间窗/表情包/配额/补课窗口，
  以及工具循环 10 例）；`render-test` / `usage-e2e` 的极简 DOM 桩补 `insertBefore`/`hasAttribute`。

## 14. 群名片工具、16 轮全项目复审与生图发送修复（v0.8.0 起）

这一版包含一项社区贡献的新工具（机器人修改自己在群里的群名片，PR #19）、第十六轮全项目复审
的集中收口（11 P2 + 8 P3，前 15 轮复审的收尾），以及真实用户报告的生图发送故障的根因修复
（GitHub Issue #21）。版本号按 semver 升次版本位：本批含新功能。

- **群名片工具 `set_group_card`**：`src/onebot/onebot.js`、`src/onebot/sender.js`、
  `src/tools/tools-core.js`、`src/llm/prompt.js`（贡献者 @foxlesbiao，PR #19）。
  模型可以修改机器人在群里的群名片。合并后补两处：送达后记账走 `#afterSent` 兜底、
  signal 全链透传（`1825f82`）。
- **大请求自动改走 WebSocket 通道**：`src/onebot/onebot.js`、`test/onebot-ws-oversize.test.mjs`
  （新增）。失败模式：生成贴纸发送时好时坏，异常面板只有一句 `fetch failed`（Issue #21，真实用户
  报告 v0.7.8 + 硅基流动 Kolors）。根因：SnowLuma 1.14.15 的 OneBot HTTP 端点对请求体有 ≈2MiB
  硬上限（生产实测 2MB 过、2.5MB 掐——100-Continue 之后服务端直接断开），而贴纸发送是整张图
  base64 塞进消息段，正好压线；图小偶尔能过，就是"只成功一次"的来源。文字与旧表情发的是
  http URL（bot 侧 body 只有几十字节）所以不受影响。现行做法：`call()` 序列化后超过
  `HTTP_BODY_SAFE_MAX`(1.5MiB) 自动改走事件常驻的 WebSocket 通道（同版本实测 3MB 无恙），
  echo 结清/超时/abort/断线结清口径与 HTTP 通道逐字一致；send 回调报错 = 帧确定没写进 socket，
  按 failed 结清走自动重试（与 sender 对 ECONNREFUSED 的口径一致）；WS 未连接回落 HTTP。
- **incident 落库补 cause 链**：`src/pilots/incident-pilot.js`。失败模式：undici 的外层 message
  恒为 "fetch failed"，真因嵌在 `error.cause`，落库只存外层 —— 面板上永远只剩一句无法定位的
  报错（Issue #21 的报告者正是被卡在这一步）。现行做法：classifyError 经
  `errorMessageWithCauses` 解最多 3 层 cause 拼进消息，逐层 redactText 脱敏、总长 2000。
- **console `server.__replace__` 运行期拒绝**：`src/console/app.js`、`test/review-2026-10-06.test.mjs`
  （新增）。失败模式：持有令牌者提交 `{"server":{"__replace__":{...}}}` 整节替换掉令牌，而运行中的
  套接字不随配置重绑 —— 绑 0.0.0.0 的实例静默降级为"无令牌 + Host 头判本机"的免鉴权模式
  （2026-10-03 的修复只覆盖了重启后 start() 拒启的路径，漏了运行中窗口）。现行做法：无令牌模式的
  本机判定改看 TCP 对端（remoteAddress，Host 头可伪造）；套接字仍绑非回环时拒绝一切会清空令牌的
  server 整节替换（409，预期内拒绝直接回响应、不走异常通道）。
- **`#wake` 准备段异常兜底**：`src/core/orchestrator.js`。失败模式：`runningChats.add` 与主 try
  之间的同步准备（sqlite 读线程、会话落盘、emit 监听器）一旦抛错，finally 不执行、runningChats
  永不清除 —— 该会话此后被 onIncoming、恢复循环、手动唤醒全部绕开，静默卡死到重启。现行做法：
  准备段单独 try/catch，清理控制器/定时器/租约，会话落 error 终态后原样上抛。
- **`get_login_info` 首连重试**：`src/onebot/onebot.js`。失败模式：selfInfo 全仓库只有 open 时
  一处赋值且无重试，NapCat 重启竞态恰好失败一次，selfId 恒空 —— 被艾特判定恒 false（degrade
  模式整体装死）、自己发的 message_sent 被当群友消息（有自回复循环风险）。现行做法：退避重试
  + 60 秒兜底循环，isCurrent 与 selfId 双守卫。
- **畸形原生 tool_calls 归一化**：`src/core/orchestrator.js`。失败模式：部分网关/自部署推理服务
  返回缺 id 的 tool_calls，下一轮请求被端点整请求 400 拒掉 → 不可重试 → 批次转人工、被 @ 的消息
  无人回。现行做法：进 messages 前补 id（与 inline 路径自造 id 同口径）、补 type、参数字符串化，
  assistant 与 tool 消息配对同步。
- **其余复审收口（同一批 11 P2 + 8 P3 中的另外 12 项）**：未读扫描窗口四处统一
  `#unreadScanLimit()`（= min(100, claimUnread 的 batchLimit)，四处判定口与实际领取的批次同口径；
  早前写成 max(100, batchLimit) 时，落在"批外"的 @ 会让降级闸门误判可以回应）；
  pacing 不再顶掉模型自安排的唤醒及其留言；waiting 会话空跑不再虚增当日 runs（与启动回收口径
  对齐）；兜底模型跨渠道时成本记实际渠道（`vendorOfBaseUrl`，渠道价目表按真实渠道匹配）；identity
  启动冲刷逐条隔离 + 关库时摘净 identityStore（原样下会瘫痪到重启）；`replaceKnownFriends` 尊重
  手工好友 override（原样 ≤15 分钟清掉标记，可对同一人重复发好友申请）；qzone 持久化状态绑定
  账号（换号后旧积压拒绝执行，与 daily-moments 的 MOMENT_ACCOUNT_CHANGED 同款防线）；sender
  失败路径记账兜底（真实错误不再被 sqlite 错误顶掉）；vision-scan 定时落盘兜底（磁盘满不再每
  2 秒崩一次进程）；查询串令牌收窄到 `/api/events`（普通端点 ?token= 不再放行）；登录限流逐出
  替代整体清空 + 与源 IP 无关的全局失败告警；deploy.sh 复用 `.runtime` 已装 node、deploy-all
  EXIT trap 统一收口并提前到首次写盘前 + 轮换凭据失败自动回拷 `.env`、whisper 模型双镜像
  sha256 互校。console-tunnel.bat 的"数字结尾地址写坏存档"一条经实测证伪（cmd 数字句柄只在
  句柄前有空白时生效），未改动。

## 15. 切换服务预设时 API Key 跟随切换与四轮发布前审查修复（v0.7.8 起）

这一版的主体是控制台的一项日常操作：切换语音回复、语音转写、图片生成的服务预设时，已填过的 API Key
随服务一起切换，不再需要逐家重新获取并填写。围绕该功能建立的凭据记忆机制，在四轮发布前审查中修正了
20 处缺陷，其中 4 处为加固过程引入的回归。

- **切换服务预设时 Key 跟随切换**：`src/core/config-legacy.js`、`src/console/app.js`、
  `src/llm/tts-presets.js`、`src/llm/image-gen.js`、`ui/pages/settings-save.js`、`test/tts-config-api.test.mjs`
  （新增）、`test/asr-config-api.test.mjs`、`test/imagegen-api.test.mjs`（新增）、
  `test/asr-credential-binding.test.mjs`（新增）、`test/imagegen-key-binding.test.mjs`（新增）。
  失败模式：切换服务预设后 Key 输入框变为空白；重新填写后，先前那家服务的 Key 被覆盖，切换回去时无法
  取回，只能重新获取。根因是三类凭据此前只存单槽，任何一次填写都会覆盖上一次的值。
  现行做法：三类凭据改为按槽位记忆 —— 语音回复按服务标识、图片生成按主机名、语音转写按
  「服务 + 主机名」（转写含 `apiKey` / `secretId` / `secretKey` 三种）；映射由服务端独占写入，客户端提交的
  同名字段在保存前丢弃；每把凭据记录归属标记（`tts.apiKeyService` / `imageGen.apiKeyHost` /
  `asr.apiKeyProvider` + `asr.apiKeyHost`），运行期仅发送归属匹配的那一把 —— 将 A 家的 Key 发往 B 家不会
  报错，只会在对方后台留下一条 401 或一笔异常计费，因此该约束为强制校验。切换离开时当前凭据先归档至其
  所属槽位再置空（存量实例的 Key 仅存在于单一字段，直接置空即永久丢失）；控制台「显示」按钮按当前选中项
  回读，不再回显其他服务的明文。同一批另修：搜索服务的 Key 在保存设置页时被清空、控制台令牌可用整节替换
  绕过、`__replace__` 绕过「映射归服务端」、回显密钥越家、预算门禁在主动发言路径上失效、重试耗尽后重复
  投递、贴纸收藏失败不退 quota、记忆查询无返回上限、兜底模型切换将 Key 发往另一主机等 16 项。
- **语音回复单槽 Key 在「切换服务并填写新 Key」时丢失**：`src/console/app.js`、
  `test/review-2026-10-04.test.mjs`（新增）。失败模式：存量实例中，切换服务并填写新 Key 后，再切回原服务
  且不填 Key 时，原 Key 已不可用且无法取回。根因是归档逻辑原先只位于「未填写新 Key」的分支内 ——
  「切换服务并填写新 Key」这条常用路径完全绕过归档，旧 Key 留在单槽、归属标记却已指向新服务；此后切回原
  服务时归属比较判定为「他家的」，而归档位置已被新 Key 占用，于是跳过归档并直接置空。
  现行做法：归档提至两个分支之前无条件执行，与图片生成、语音转写同一口径；填写新 Key 的分支同时将单槽
  替换为新值，保证「单槽所载」与「归属标记所指」始终为同一把。
- **语音转写归档槽缺少类型守卫**：`src/console/app.js`、`src/core/config-legacy.js`。
  失败模式：`asr.keys` 中被手工改为标量的槽位（`{"tencent":"SCALAR"}`）在保存时被展开为
  `{0:'S',1:'C',…}` 的字符索引键并写入 `config.json`。根因是同一段代码中目标槽位已设「条目必须为对象」的
  守卫、归档槽位未设。现行做法：两处共用 `entryOf()`；`migrateConfig` 补充条目级归一，覆盖读盘路径。
- **异常日志筛选与人物印象搜索无响应**：`ui/core/dom-util.js`、`ui/app.js`、`ui/pages/features.js`、
  `test/ui-preserve-editable.test.mjs`（新增）。失败模式：异常处理页的状态与等级筛选选定后表格不刷新，
  人物印象页搜索框按回车无响应；期间异常日志页将未筛选的行作为筛选结果呈现。根因是整块重画前设有
  「焦点位于输入控件时暂不写入」的守卫（用以避免后台轮询覆盖正在输入的内容），但无法区分「后台轮询触发的
  重画」与「该控件自身触发的重画」。现行做法：新增 `options.force` 通道，由用户主动触发的刷新显式传入，
  后台轮询仍受原守卫保护；重画后将焦点归还至同一控件，光标置于末尾。
- **服务端纠正后的值被未保存的输入覆盖**：`ui/core/dom-util.js`。
  失败模式：好友管理页将 `99999` 填入上限为 `365` 的输入框，服务端存储 365，界面重画后仍显示 99999 ——
  存储值与显示值不一致。根因是「保留未保存输入」仅判断用户是否修改过该控件，未判断服务端本轮是否也修改了
  该值。现行做法：两个条件同时成立时才回填，服务端修改过的字段一律以服务端为准；同处一并修正同名控件更换
  类型、下拉选项消失时不强塞非法值的情形。
- **凭据与配置的边界**：`src/core/config-legacy.js`、`src/console/app.js`。
  ① `migrateConfig` 不再为归属未知的图片生成 Key 补记归属：合并路径补记等同于将其绑定到本次保存刚修改的
  地址，用户切回原地址时校验不通过、凭据被锁定；读盘阶段仍照常补记（移入 `loadConfig`），升级中的实例不受
  影响。② `asr.providerDefaulted` 改为在整节替换的有效体上删除：节点层的 `delete` 在 `__replace__` 下不作用于
  最终配置，替换体中的同名字段会落盘并永久屏蔽 `ASR_API_KEY` 环境变量。③ 配置段被提交为标量或数组时按
  「该段未修改」处理，不再导致整个 `/api/config` 返回 500。
- **其余修复**：`ui/core/dom-util.js`、`src/llm/llm.js`、`src/core/orchestrator.js`、
  `src/tools/audio-transcribe.js`、`src/tools/tools-core.js`、`src/onebot/sticker-manager.js`、`src/ops.js`、
  `deploy.sh`、`.github/workflows/release.yml`、`docs/OPS.md`。
  滑条回填服务端实际存储值后补发 `input` 事件（程序化写入 `.value` 不触发，滑块读数与填充色停留于旧值）；
  语音转写配额在下载、转码、超时失败时退还；模型重试耗尽后不再重复投递、响应为空时明确报错；当日预算耗尽
  的提示改为每个会话每天仅提示一次，主动发言路径不再重复播报；记忆查询补充返回条数上限并按最近观测时间
  排序；贴纸收藏的 `collect` 在失败时退还计数；`deploy.sh` 失败路径补上真实调用点锚点（原锚点位于函数定义
  处，任何改动均可通过校验）；发布流水线新增「tag 与 `package.json` 版本号一致」校验，版本号不符时中止发布。
- **升级影响**：**无破坏性变更，不需要迁移步骤，不需要修改任何配置**。存量凭据在读盘阶段自动补记归属，
  升级后照常生效。控制台行为变化：切换服务预设时已填写的 Key 随服务切换；异常日志页筛选与人物印象页搜索
  在触发后立即生效（此前需待焦点移开）；服务端纠正过的值在整块重画的表单中立即显示为纠正后的值（此前会
  短暂显示用户输入的原值）。部署侧无新增依赖，沿用上一版的 `npm ci` 流程即可。
  **一处口径变化**：模型 API 的凭据若同时存在「控制台写入的 providerKeys」与「老配置内联在
  providers[].apiKey 里的那份」，现在**以 providerKeys 为准**（此前是内联优先）。只在两份不一致
  且不一致的那份来自老配置时才会被察觉 —— 表现是「升级后实际发出的 Key 变了」，而实际生效的是
  控制台最后一次显式保存的那把。内联那份在下次重建列表时会被丢弃（成为不再使用的死数据）。
  设置 → 高级选项 → 模型 API 里重新保存一次 Key 即可把两份统一成同一把。

## 16. 控制台性能、删除/保存体验与巡检判据修正（v0.7.7 起）

这一版集中在控制台的响应速度与"整页重拉"体验，外加健康巡检判据的一次修正、两处依赖升级，
以及发布前审查补上的一批小项。

- **控制台响应性能**：`src/console/app.js`、`test/response-compression.test.mjs`（新增）。
  失败模式：① 每个页面的 JSON 响应都不压缩（会话载荷动辄上百 KB）；② 贴纸图片每次打开都全量重下，
  列表里几十张缩略图时尤其明显；③ 用量页每次打开都要遍历并 `JSON.parse` 全部会话文件，且旧缓存是
  20 秒单槽 —— 状态栏按 `today`、页面按 `7` 天来回刷，两个区间互相顶掉，几乎从不命中。
  现行做法：`json()` 对超过 1KB 的响应做 gzip（按 `Accept-Encoding` 协商、两侧都发 `Vary`、`q=0` 拒绝、
  异步 zlib 回调前先判 `headersSent/destroyed`）；贴纸图片按"本地库 `s-<id>` / 远程地址 `u-<sha1>`"两个分支
  发 `ETag` + 长缓存（本地 7 天 immutable、远程 24 小时），`If-None-Match` 命中回 304；用量统计加 mtime 预筛
  （早于窗口起点 6 小时的文件直接跳过）与**按区间分槽**的 60 秒缓存（上限 8 槽、淘汰最旧一槽）。
- **删除与保存不再整页重拉**：`ui/app.js`、`ui/pages/features.js`、`test/render-test.mjs`。
  失败模式：① 删一张图后整页刷新、滚动位置被顶回顶部 —— 服务端"先广播 SSE、后回 HTTP 响应"，删除回声
  先到就把状态清空重拉了；② 编辑/新增保存后整格重渲染两次 —— 保存请求自己的回声又触发一次重拉，
  身份、记忆两处编辑器还额外被 `identity-pilot-update` 回声穿透（该事件由身份库写库与记忆写库后的
  索引刷新广播）。
  现行做法：删除改为**就地摘除**（本地状态摘掉一条 + 概览计数减一 + 直接移除卡片节点，拿不到节点才退回
  重渲染），SSE 的 delete 事件同样就地过滤（幂等），并用"删除在途标记"挡住自己请求的回声（标记覆盖全部类别，
  stickers/slang 的概览计数同步递减）；保存侧用 `withAssetWrite` 在途守卫（**计数**语义，两次保存重叠时
  先完成的一次不会提前关闭另一次的在途窗口）+ `finishAssetMutation` 就地重拉并还原滚动位置；
  `asset-update` 与 `identity-pilot-update` 两个回声监听器都查这道守卫。
- **健康巡检判据修正**：`src/core/health-check.js`、`test/ops-health.test.mjs`、`docs/OPS.md`、`src/ops.js`。
  失败模式：旧判据"入站新 → 出站必须新"把两类正常行为当成"收发停止"（2026-10-01 清晨的静默期、
  2026-10-02 08:15 的"按响应概率决定不回"），连续 3 次误报私聊 owner。
  现行做法：判据改为"**到期的入站消息有没有被处理**"—— ① 停在 `pending` 且超过 60 分钟宽限
  （pacing 上限 45 分钟 + 一轮宽限）；② **重试耗尽（`failed`）且发生在最后一次成功出站之后**的
  （模型网关整体打挂时消息十几秒内全部转 failed，只看 pending 会静默漏报；偶发单条失败而之后仍有成功
  出站则不算停滞；观察窗口 6 小时外的历史旧账不追打）。`observe`、Agent 暂停、当日预算降级三种
  "故意不处理"显式跳过；不再因"还没有出站记录"提前放行。已知边界：发送结果待确认（`held` /
  outbox `sending|unknown`）的批次不在判据内，仍由控制台的"待核对"流程人工兜底。
- **依赖与 CI 升级**：`package.json`、`package-lock.json`、`deploy.sh`、`test/node-floor.test.mjs`（新增）、
  `.github/workflows/*`。`ws` 8.21.3 → 8.22.0、`undici` 6.28 → 8.11.2；undici 8 要求 Node ≥22.19，
  项目低限随之从 22.13 抬到 **22.19**（`engines`、`deploy.sh` 检查、README 徽章与文档口径同步，
  并加用例钉住"依赖的 engines 不得越过项目地板"）；Actions 换成 `checkout v7.0.1`、`setup-node v7.0.0`
  （仍按 commit SHA 钉住）。
- **发布前审查补项**（2026-10-02）：lockfile 根 `engines` 与 `package.json` 对齐（新增用例钉住）；
  黑话删除的 SSE 就地过滤同步概览计数；`src/core/sqlite.js` 的报错文案与运维帮助文档的巡检口径
  跟着新判据更新。
- **升级影响**：**运行期依赖有变化（ws/undici），手工 `git pull` 部署需重新 `npm ci`；Node 需 ≥22.19**
  （使用 `deploy.sh` 时其 `.runtime` 会装 22.23.2）。健康巡检判据变了：安静时段与"按概率不回"不再误报，
  但"消息重试耗尽且此后没有成功发出"会新增告警（这是修漏报）—— 包括低峰时段单条消息重试耗尽的场景，
  约 1 小时后也会告警；`docs/OPS.md` 与 `ops.js --help` 的
  第 3 项描述同步更新。控制台行为变化：删图与保存不再整页刷新，滚动位置保留。

## 17. 架构拆分、图片生成与三轮审查修复（v0.7.6 起）

这一版是 v0.7.5 之后的收口：控制台 UI 结构性拆分并全量转 ES module、加入图片生成与完整的密钥控制，
外加三轮对抗性审查的修复；同时让 WS 客户端兼容不回应 PING 的 NapCat 协议端。

- **图片生成 `generate_image`（Issue #21）**：`src/llm/image-gen.js`、`src/llm/image-gen-presets.js`（新增）、
  `src/core/image-type.js`（新增）、`src/core/quota.js`、`src/core/config-legacy.js`、`src/tools/tools-core.js`、
  `src/console/app.js`、`ui/pages/*`、`docs/CONFIG-EXAMPLES.md`。
  失败模式：原先只会"收图、发图"，不会画。现行做法：`generate_image` 工具（OpenAI 兼容
  `POST {baseUrl}/images/generations` 与 Pollinations 的 `GET /prompt/<提示词>` 两种请求形状），生成的图落进
  表情库后用现成的 `send_sticker` 发出。**内置服务预设**（`GET /api/imagegen/presets`）：Pollinations（免 Key）、
  智谱 CogView-3-Flash、硅基流动、魔搭、自定义 —— 免 Key 那家把 Key 栏置灰、鉴权守卫按预设放行且不发
  `Authorization`，402/429 翻译成"被限流 + 稍后再试或换一家"。三条硬约束：**Key 归属守卫**（跨域拒绝复用
  模型 Key，`imageGenKeyHost` 记主机、同域才复用且不回显模型 Key）、**唯一成本闸门** `maxPerHour`（默认 6）、
  **不发 `response_format`**。画图额度改为**事前原子 `tryConsume` + 失败 `refund`**：并发同毫秒、小时边界、
  prune 之后退款三条边界都推演过。预览 MIME 不再写死 png，按实际字节（智谱回 JPEG）；生成耗时实测 8~9 秒 /
  1024×1024（国内厂商按标识办法统一带"AI 生成"水印）。
- **控制台：密钥控制补齐与两处对齐根因**：`ui/pages/key-toggles.js`（新增）、`ui/pages/settings*.js`、
  `ui/core/dom-util.js`、`ui/style.css`。
  失败模式：① 需要按密钥控制的地方没控件（生图 Key 只有单向「显示」、语音回复/语音转文字/OneBot 两个令牌
  完全没有）→ 统一成 15 个密钥/令牌的「显示/隐藏」，明文只走各自的受守卫端点，OneBot 令牌的"保持不变"是
  留空（不是 `******`）；「显示」取明文**成功之后**才翻按钮状态，失败保持原样并把原因写进提示，没配提示位的
  开关也会现挂一个。② 设置页"有些输入框/文字/按钮没对齐"：`.field-row` 的 CSS grid 用 `align-items: end`，
  同一格里两个字段内容高度不同（单行提示 vs 两行提示）时矮的那格整块被压到底部（实测差 18px，16 个分区
  36 行里 4 行中招）；`.field label`（0,1,1）压过 `.checkbox-row`（0,1,0）把复选框行压成字段标题样式。
  两处根因都修掉后 46 个勾选/单选行偏差实测全 0。侧栏品牌行与部署卡片补上版本号显示（`/api/status.version`）。
- **UI 架构：拆分与 ESM 化**：`ui/app.js`、`ui/core/*`、`ui/pages/*`、`ui/index.html`、`test/render-test.mjs`。
  `ui/app.js` 13130 → 1019 行（拆出 `core/` 与 `pages/`，`bindSettingsEvents` 按域分四段），`ui/` 全量转
  ES module（249 条共享全局降到 0），去插件化改为注册表；模块清单在 `ui/index.html` 的
  `<script type="module">` 里显式列出，由契约用例双向校验（多写、少写都红）。ADR 0001~0005 记录取舍。
- **静态资源：真 304 + 内容哈希长缓存**（ADR 0001 补记）：`src/console/app.js`、`test/*`。
  实测证伪了 ADR 原话"静态资源已经解决了缓存问题"——此前只写 ETag、从不判 `If-None-Match`，
  每开一次控制台都把整套脚本整个重下一遍。现在 `If-None-Match` 命中即 304，下发 `index.html` 时把自家资源
  改写成 `?v=<内容 sha256 前 12 位>` 并给带令牌的请求长缓存（旧 URL 钉不住旧脚本）。
- **可观测性与限额（改进方案 #5/#6/#8/#9/#13）**：`src/core/audit-log.js`（新增）、`src/core/logger.js`（新增）、
  `src/core/budget.js`（新增）、`src/core/quota.js`（新增）、`src/console/app.js`、`ui/pages/*`。
  审计日志（写盘 0600，每次 append 都 chmod 兜底 btrfs）、结构化日志与 `x-trace-id`、每日预算、配额双闸
  （内存 + 落盘）、记忆可见性页。
- **运维与部署加固**：`deploy.sh`、`scripts/auto-update.mjs`、`src/ops.js`、`src/core/health-check.js`。
  `deploy.sh`：路径嵌套**双向**拒并且判定前用 `realpath -m` 归一化（归一化失败 fail-closed）、临时目录进
  EXIT trap、抢锁走互斥目录、接管陈旧锁补 5 分钟宽限并在互斥内**再判一次**（顺序：重判 → 删锁 → 重建）、
  trap 提前到抢锁之前；`auto-update`：空/坏锁宽限、接管原子化、互斥内二次判定、EEXIST 一律算忙碌；
  巡检两个本机探测加 10 秒超时；审计落盘 0600；备份单元把路径/服务名/保留份数显式带进 `Environment`
  （值整体加引号）；SSE 事件流加 1MiB 背压上限 + 20 秒共享心跳（`unref` + `stop` 清理）。
- **三轮对抗性审查的修复**（每条都做了"回退修复即变红"的用例）：
  - `deploy.sh` 陈旧锁的接管判据整个写反（`-z` 应为 `-n`）：属主已死且确实过期的锁被判成"另一个部署在跑"
    直接退出（SIGKILL 之后无人值守的自动更新永久卡死），而刚 mkdir 还没写 pid 的并发锁反被抢走；
  - 每日动态：群聊材料、抓回的网页正文、以及**模型整理的交接字段**（topic/summary/facts/nextStep）
    全部过 `sanitizeUserText` —— 伪造段头经模型写进交接就能绕过前一处修复直达那条提示词；
  - 用量页：搜索副行在"有总数、没有工具明细"时不再硬说"只抓了网页"，token 两张卡的主数字与副行补断言；
  - `ui` 四处：事件流反馈解析加守卫、用量文案去死逻辑、控制中更新检查说明随增量刷新、配置请求走共享 `api()`；
  - `release.yml` 的**孤儿 step**（只有 `name:`、没有 `run/uses`）会让 GitHub 判整份工作流非法 ——
    打 tag 时 Release 出不来；已删并新增 `test/workflow-steps.test.mjs` 逐 step 校验；
  - `ops audit` 的「关键补丁标记」里 `^function normalizeMid` 是 CJS 时代的锚点，对上 ESM 的
    `export function` 永远不命中（体检常驻一条假 NG）；顺带把整张标记表纳入用例，防标记再随实现漂移。
- **NapCat 兼容（Issue #22）**：`src/onebot/onebot.js`、`src/core/catchup-policy.js`（新增）。
  失败模式：NapCat 的 OneBot WS 服务端**不回应 WebSocket PING，而是直接销毁连接**（客户端看到
  `close code=1006`、全程 0 次 pong）；老实现每 30 秒 ping 一次 → 连接生命周期被压到约 30 秒
  （每轮 3~4 秒接收盲窗），而 close 回调一行日志都没有，只能靠 catchup 计数反推。
  现行做法：`onebot.wsHeartbeat: auto|on|off`（默认 auto —— 首次遇到"发 ping 就被断开"的对端后不再发送，
  改由 close/error 事件发现断线；会回 pong 的对端行为不变）；断开与重连都留日志；
  补课日志把"只补记录、不回复"的条数写出来，窗口可配（`onebot.catchupReplyWindowMs`，默认 30 分钟，
  `0` = 一律只补记录）。控制台「设置 → OneBot」有这两个控件。
- **升级影响**：全部默认值保持 —— 心跳 `auto` 对会回 pong 的协议端与旧行为一致，补课窗口仍是 30 分钟；
  新增配置键随默认值自动补齐，老配置无需手改；控制台新增「设置 → OneBot」的心跳/补课控件与若干密钥开关。
  NapCat 用户在默认配置下自愈（进程启动后最多断一次，之后不再发 ping）。

## 18. 群游戏、语音回复多供应商、定时提醒与群日报（v0.7.5 起）

- **群游戏：数字炸弹 / 谁是卧底 / 狼人杀**：`src/features/group-game.js`（新增管理器）、
  `src/features/games/{number-bomb,undercover,werewolf}.js`（新增三个插件）、`src/console/app.js`、
  `ui/app.js`、`src/core/config-legacy.js`、`src/llm/prompt.js`、`src/tools/tools-core.js`、
  `src/onebot/sender.js`、`src/core/access.js`、`src/core/store.js`。
  失败模式：群游戏既要"隐藏信息 + 轮次 + 超时"，又不能把玩家的牌面（身份、词、查验结果）露给主持模型 ——
  真人群里还有一串模拟不出来的情况：没参加的人插话、有人只潜水不发言、有人半路退出、有人 AFK 不交行动、
  白天谁也不想先开口。现行做法：**真相与话术分离**（身份/词/查验结果只走私聊，模型只看公开摘要）；
  需要私聊的游戏**先挂报名**（默认 45 秒，想玩的回「我玩」，到点人不够就散），不再把只是在群里插句话的
  围观者拉进局；白天三个出口谁先到算谁（固定讨论时长、超过半数存活玩家说「投吧」、全员发过言）；
  夜里 90 秒行动窗口，到点按已收到的结算（不点名、不催人）。
  **出局者的话一律不计入判定**（入场就返回 + 计票只认活人投票）并在出局那一刻私聊本人说明；
  有人反复私聊刷行动时按"每人每夜 4 条回执"夹住，超出静默。
  **游戏期间私聊豁免**：引擎发给本局在册玩家的私聊不受 `allow.private` 白名单限制（`deny` 仍优先、
  只在局内、失败不重试、内容全部是引擎文本），否则"整局都靠私聊"的狼人杀只有全员加白名单才玩得起来。
  **引擎私聊不进模型上下文**：发送侧落库时即打 `eventKind='game-secret'`，提示词历史、翻页工具、
  消息详情等所有出口统一过滤 —— 模型在私聊里不是上帝视角。
  **狼人杀**：6~9 人（6 人局 = 2 狼 / 1 预言家 / 1 女巫 / 2 民，7 人起加守卫，9 人 3 狼）；女巫两瓶药
  （解药救当晚被刀的人、毒药独立致命可一晚双死）各一次、一晚最多一瓶、不能自救、**同守同救必死**；
  狼刀定下之后才私聊询问女巫（提示里写明被刀的是谁），此后狼改刀会被拒。控制台实验页可选可开的游戏、
  报名与讨论时长、每局人数上限、结算是否公开身份等。
- **语音回复：四家适配（含豆包语音合成 2.0）**：`src/llm/tts-presets.js`、`src/llm/tts-doubao.js`（新增）、
  `src/llm/tts-http.js`（新增）、`src/console/app.js`、`ui/app.js`。
  失败模式：原先只支持 OpenAI 兼容一家；火山 v1 的鉴权（`Bearer;<token>`）与豆包 2.0 的 v3 流式
  （`X-Api-Key` / `X-Api-Resource-Id`、NDJSON 分片里 base64）形态完全不同，写死一种形态在别家必然失败。
  现行做法：OpenAI 兼容 / 火山 v1 / 豆包 2.0 / MiniMax 四家适配，控制台按服务商预设填地址、Key、模型与
  音色（豆包内置官方 2.0 音色清单 102 条，按控制台分类分组），支持试听；语音/图片类发送的超时 15s→60s
  （实测一条 7 秒语音协议端要 16.4s，原 15s 会把已发出的语音记成"结果未知"）。
- **声音复刻音色报「没开通」**（用户反馈，2026-09-30）：`src/llm/tts-doubao.js`、`src/llm/tts.js`、
  `src/llm/tts-presets.js`、`docs/CONFIG-EXAMPLES.md`、`ui/app.js`。
  失败模式：用户在自己的火山账号上复刻了声音、也开通了，调用却报没开通。生产账号实测对照（同一把 Key）：
  复刻音色（`S_` 开头）+ `seed-tts-2.0` → `55000000 resource ID is mismatched with speaker related resource`；
  换成复刻资源 `seed-icl-2.0` → `45000030 [resource_id=volc.seedicl.default] requested resource not granted`。
  根因是**资源按音色分家**：官方文档写明音色与资源必须配套（v3 资源 `seed-icl-2.0` = 声音复刻 2.0；
  v1 集群 `volcano_icl` = 声音复刻，标准音色才是 `volcano_tts`），而适配器只会照配置发默认值；
  用户看到的"没开通"是第二段的 45000030 —— 账号确实少了「声音复刻2.0字符版」
  （后付费音色还要单独开通「后付费音色服务」），但第一段的资源错配会先把人引偏。
  现行做法：新增 `doubaoResourceIdForVoice()`（v3）与 `volcClusterForVoice()`（v1）按音色前缀路由 ——
  `S_`/`icl_`（复刻）自动切复刻资源，`icl_*` 可走 v1 并发的 `volcano_icl_concurr`；用户显式填复刻资源时尊重
  （复刻 1.0 老音色）；官方投放音色 `ICL_uranus_*`（大写）不受影响（实测配 `seed-tts-2.0` 正常出音频）；
  45000030/55000000 的错误文案补上复刻场景的下一步。
  同时修掉文档里把 `ICL_uranus_*` 说成"自己克隆的音色"的错（那是火山自营音色，全表 201 个）。
- **画出图来（generate_image）**（Issue #21）：`src/llm/image-gen.js`（新增）、`src/tools/tools-core.js`、
  `src/core/config-legacy.js`、`src/core/config.js`、`src/core/orchestrator.js`、`src/llm/prompt.js`、
  `src/console/app.js`、`ui/app.js`、`docs/CONFIG-EXAMPLES.md`。
  失败模式：原先只会"收图、发图"，不会画 —— 群友让"画一张"时只能拿库里的旧图应付。
  现行做法：新增 `generate_image` 工具（OpenAI 兼容 `POST {baseUrl}/images/generations`），生成的图
  经 `addManual` 落进表情库、再用现成的 `send_sticker` 发出（零改动复用托管内联那条路）。
  配置 `imageGen` 默认关，控制台与语音回复同页、带「试画一张」。
  **三条评审抓出来的硬约束**：① **Key 归属守卫** —— 地址与聊天模型不同域时拒绝复用模型 Key
  （`resolveImageGenAuth`，"把 A 家的密钥发给 B 家"是这个项目修过的同类事故），同域或地址留空才复用；
  ② **唯一成本闸门** `maxPerHour`（默认 6，全局）—— 图片计费不进「用量」面板（那里只统计 token），
  所以闸门是唯一防线，且先查闸门再发请求（超限不花那笔钱）；③ 不发 `response_format`
  （新版 OpenAI 因未知参数 400），`b64_json` 与 `url` 两种响应都吃、`url` 走 SSRF 防护下载后落盘。
  关闭时不注入工具、提示词也不提画图。测试：适配器 6 例 + 端到端 4 例（真落库→真能发）+ 渲染 2 例 +
  编排器 1 例；4 条变异验证（跨域回退用模型 Key / 去掉体积上限 / 闸门恒放行 / 未开仍注入）——
  其中"体积上限"与"未开仍注入"头两次是**假绿**（变异后仍全绿），各补了用例才钉住。
  **2026-09-30 审查又补三处**（均为本批引入、未发布的缺陷）：① `available`/`hasApiKey` 这类
  "给界面看的派生结论"会被控制台整段展开回传写进 config.json，旧结论从此冒充当前状态 —— 按
  `IMAGEGEN_DERIVED_KEYS` 在 `migrateConfig` 里统一剔除（该口也是读盘必经，顺带清掉遗留脏字段）；
  ② 提示词原按 `enabled` 判断、而工具过滤按 `imageGenAvailable`，"勾了开关但没填模型"时会
  一边摘掉工具一边教模型去调 —— 两处口径统一为 `imageGenAvailable`；③ 控制台的「显示」按钮
  有控件无绑定（点了没反应），补 `GET /api/imagegen/key` 端点（守卫同 `/api/tts/key`）并接上事件。
  新增 `test/imagegen-config-api.test.mjs` 4 例 + 编排器/渲染各 1 例断言，三条修复各做变异验证（均如期变红）。
- **全量审查修复（针对改进方案 C0–#13 那 47 个提交）**：`deploy.sh`、`scripts/verify-deployment-target.mjs`、
  `src/core/health-check.js`、`src/core/secret-keys.js`、`src/core/redact.js`、`src/memory/memory-runtime-integration.js`、
  `src/ops.js`、`src/console/app.js`、`src/llm/prompt.js`、`ui/app.js`。
  这批提交本身测试很全，但整体过一遍仍抓出四处真问题（都做了代码实验复现，不是纸面推断）：
  ① **全新安装会被自己的预检挡住（P0）** —— `deploy.sh` 在调用校验器**之前**就
  `mkdir -p "$INSTALL_DIR" "$DATA_DIR"`（默认 `--data-dir` 就是 `$INSTALL_DIR/data`），
  无系统 Node 时还会下到 `$INSTALL_DIR/.runtime`；而校验器把"目录非空且无 `.deployment.json`"一律拒绝，
  于是按文档走的全新安装拿到一句自我循环的提示（"清空该目录后全新安装"，清空后下次仍被自己的 mkdir 挡住）。
  修法：校验器忽略**安装器自己创建**的条目（数据目录、`.runtime`；嵌套数据目录要求路径上每一层
  **在滤掉安装器产物之后**只含下一段，否则不整体忽略 —— 滤这一步是二审才补上的，漏掉它时
  "嵌套 `--data-dir` + 无系统 Node（下了 `.runtime`）"仍会被误拒），
  并放行**就地安装**（`--install-dir` 省略、即源码树干装时 rsync 源与目标同目录，不存在覆盖来历不明代码的风险）；
  同时把校验调用挪到"沿用端点"之后，`--host/--port` 才传得上、漂移提示不再是死分支。
  ② **数据目录迁移的逃生开关传不进去（P1）** —— 校验器要求 `--allow-path-change` + 环境变量双条件，
  但 `deploy.sh` 的参数解析**不认这个参数**（报 Unknown option），提示与 `docs/LINUX.md` 却让用户加它 →
  迁移永远做不成。修法：`deploy.sh` 接收并转发该参数。
  ③ **健康告警会静默丢失（P1）** —— 注入的通知器（`notify-owner` 的 `sendOwnerText`）**失败时返回
  `{ok:false}` 而不抛**，而 `health-check` 只 try/catch，于是"没发出去"被记成"已送达"、连击痕迹也被下轮整体重写抹掉；
  触发条件又是 `count === 3` 的硬相等，一次瞬时失败 = 整段故障期再也不告警（而告警通道正是最可能同因失败的 OneBot HTTP）。
  修法：`{ok:false}` 也算失败并记 `notifyError`，到达阈值后**每轮重试直到送达**（成功即清痕迹；
  送达判定用 `!= null` 而非真值，避免注入 `now = 0` 时被当成"没送过"而每轮重发）。
  ④ **审计日志会明文落盘密钥（P1）** —— 审计把**整份配置**写入 `audit-*.jsonl` 并由 `/api/audit` 读回，
  而脱敏只按字段名判（`SECRET_KEY_PATTERN` 不含 `authorization`/`x-api-key`/`cookie`/`auth`），
  按值扫（`redactText` 的 `Bearer …`/`sk-…` 规则）又只作用于 `error`。用户把凭据填进
  `api.extraBody`/`api.thinkingParams`/自定义 header（文档推荐的高级逃生口）时明文即落盘。
  修法：模式补上 header 类名字（仍**故意不含**裸 `key`，避免误伤 sortKey 这类业务字段），
  并把按值脱敏抽成 `redactSecretValue` 接到 `redactSecretFields` 的字符串分支上。
  另修 P2：`ops audit-prune` 的 help 与 `docs/OPS.md` 写了 `--data=目录` 但代码忽略它（会删**默认**目录的审计文件）。
  以上每条都补了用例并做变异验证（还原修复必红）；顺带补掉 `generate_image` 的两处接口不一致
  （提示词与工具注入的门不统一、控制台「显示」按钮没有对应路由点了没反应 —— 与上一条
  「画出图来」的 2026-09-30 审查补记是同一处缺陷，统合后只保留一处实现与一套用例）。
- **定时提醒**：`src/core/reminders.js`、`src/console/app.js`、`ui/app.js`。
  失败模式：提醒原来只在内存里、重启就丢；多条同时到点会叠着派发；派发前不预检会把提醒标成已发生却没真提醒。
  现行做法：落盘持久化、同会话多条合并、派发前预检（模型忙/会话在跑就排队），控制台新增"定时提醒"页
  （开关、待触发与最近完成列表、单条取消），`reminders.enabled` 同时门控 `remind` 工具与到期派发。
- **群日报**：`src/features/group-digest.js`、`src/console/app.js`。定时把最近 24 小时的群聊汇总发到指定群，
  发送时间的格式做了校验与兜底（配置写错时间不再静默不跑）。
- **对抗性审查修复（3 轮）**：`src/features/group-game.js`、`src/features/games/*`、`src/tools/tools-core.js`、
  `src/core/store.js`。修掉的问题包括：引擎私聊的 `game-secret` 标记原先只打在 ingest 回显侧，而存储按
  (chat_key, mid) 幂等、命中重复不回填 → 标记恒不生效（身份与查验结果会进模型上下文）；
  出局者反复发「不玩了」绕过配额（实测 20 条→20 条回执）；投票阶段「投自己」每次都回一条群消息；
  数字炸弹越界提示可无限刷；`tick` 推进的阶段不落盘导致任何重启都会重复"天亮了"、重发夜行动提示
  （改为发送成功后落盘 + tmp/rename 原子写）；退出的守卫仍然挡刀（`pending.guard` 存的是目标，作废时
  却拿提交者 uid 去比）；同一个人在两个群各一局时一条私聊被两局各执行一次；狼在锁刀前减员导致刀口永不
  锁定、女巫整夜收不到询问；名单没去重（模型把同一个人写两遍，他会拿 2~6 张身份）。
  配置侧补上 `maxPlayers`/`roundSeconds` 的默认值、`roundSeconds` 对狼人杀补 30 秒下限、
  `recruitSeconds` 显式写 `null`/空串按缺省 45 秒处理、名单报错区分"对不上"与"被人数上限截断"。
  测试侧新增 20 条用例（含数字炸弹边界、回执按夜重置、单一归属、原子写与损坏文件现状等），
  "tick 重入锁"那条原先是假绿、改成"报名溢出 + 慢发送"并做了突变验证；整局驱动从零断言加到 6 条。
- **控制台前端去插件化（UI 解耦 C2/C3）**：`ui/core/registry.js`（新增）、`ui/app.js`、
  `ui/stable-features.js`、`ui/status-refresh.js`、`ui/index.html`、`eslint.config.mjs`、
  `test/ui-registry.test.mjs`（新增）、`test/ui-contract.test.mjs`（新增）、`test/ui-smoke.test.mjs`、
  `test/{render-test,scroll-test,usage-e2e}.mjs`。
  失败模式：两个外挂文件原先靠**改写全局**接管渲染入口 —— `stable-features.js` 用
  `window[name] = wrapped` 包裹 5 个渲染函数、`status-refresh.js` 裸赋值 `refreshStatus = ...`。
  那只在"脚本顺序刚好、且双方都还是 classic script"时成立：ES module 的绑定只读、模块作用域
  也不挂 window，任何一步模块化都会让覆盖**静默失效**（页面照常渲染，只是那段改造不再生效，
  既没有报错也没有测试能发现）。现行做法：新增 `QARegistry`（`register` 底座 / `onTransform`
  HTML 变换链 / `onAfter` 副作用链 / `override` 整体接管 + `base` 取回原实现 / 钩子抛错只 warn），
  app.js 在载入时登记 8 个入口的底座并把三个被接管的入口改经 `dispatch` 分发；两个外挂文件改成
  显式注册。**契约冻死**：`test/ui-contract.test.mjs` 断言外挂文件引用的每个跨文件全局都在
  `uiSharedGlobals` 清单里、清单里每个名字都还有定义且确实被别的文件用到、且再无 `window[...] =`
  改写；`test/ui-smoke.test.mjs` 补一条"注册 transform/after/override 后输出真的被改写"（原来只有
  "渲染不抛"）。顺带清掉清单里只在自家文件使用的 `CONSOLE_MARKER`。
  同步文档：`docs/UI-SMOKE.md`（新增，UI 手工烟测清单）、`docs/adr/0001~0004`（新增，其中 0004 用
  实测记下"不抽 `core/lifecycle.js`"的原因：那 18 个符号的传递闭包是 357 个顶层声明里的 327 个）、
  AGENTS.md 的 UI 约定与定时器条数更正（三个→四个，audit-prune 早就加了）。
- **健康巡检误报"收发停止"（生产实测，2026-10-01 凌晨）**：`src/core/health-check.js`、`test/ops-health.test.mjs`。
  失败模式：`outbound-freshness` 的判据是"6 小时内没有任何出站消息＝可疑"，而**深夜/冷清时段群里本来就没人说话**，
  于是每次在安静时段部署（部署会重启服务、出站水位跟着停住）之后，恰好 6 小时越过阈值 → 连击 3 次 →
  私聊 owner 报"收发停止"。2026-10-01 06:24 实测就是这么误报的：那一夜 6.7 小时里**一条入站消息都没有**
  （最后一条入站 23:40:37、最后一条出站 23:40:53，都答完了），其余 6 项检查全绿。
  方案 §#7 只写了"observe 模式要跳过"，把其它静默期留给"连续 3 次"的抑制口径 —— 但抑制只压抖动，
  压不住"本来就没人的时段"。现行做法：判据改成"**有人说话而 bot 一条都没回**"才算故障 ——
  窗口内有入站消息且出站超时才失败；窗口内没有入站（或库里根本没有入站记录）记为**静默期**（ok，明细写明各自时间）。
  三处新用例（有入站且超时必红 / 无入站记静默 / 从来没有入站记静默）+ 2 条变异验证（拆掉两个静默期分支，对应用例如期变红）。

## 19. 思考控制与表情匹配（v0.7.4 起）

- **思考控制（按渠道翻译档位、每家独立、可按任务分设）**：`src/core/provider-presets.js`（新增）、
  `src/llm/llm.js`、`src/core/providers.js`、`src/console/app.js`、`ui/app.js`、`src/core/config-legacy.js`。
  失败模式：思考原先只有"开/关"两态、只写一种参数形态，而各家的开关根本不是同一个参数 —— Command Code 认
  `reasoning_effort`（且没有"关"档，`thinking` 字段被网关静默吞掉）、DeepSeek 官方认 `thinking.type=disabled`、
  通义认 `enable_thinking` + `thinking_budget`、OpenAI 用 `none` 当"关"……写死的形态在别的渠道上要么静默失效、
  要么被 400 拒绝。现行做法：语义层只表达意图（跟随服务商默认 / 关 / 低 / 中 / 高 / 最高），由渠道预设按
  baseUrl 主机名翻译成该家真实形态；档位表以官方文档/实测为准，个别未逐字核对的渠道在 `source` 里如实标注、
  由"参数被 400 拒绝就摘除重试"兜底（Command Code 官方无"关"档 → 不列「关」；智谱列「关」并注明
  GLM-5.3/4.7/4.5V 强制思考、选了也会被兜底忽略）。三处细分：**按供应商独立**（`api.thinkingByService[host]` 覆盖全局 `api.thinking`）、
  **按任务分设**（`{chat, judge, write, default}`：聊天 / 判断·总结 / 写作 / 其他，例如"聊天关、判断开"，
  带 `purpose` 的调用点在编排器、表情判断、身份/关系试航、空间互动等处）、**两条逃生口**（`extraBody` 直接并进
  请求体、优先级最高；`thinkingParams` 给不在预设内的渠道自定义档位映射；控制台里清空 JSON 要 `__replace__` 才真删）。
  能力实测（控制台按钮）只报实测到的事实：选"关掉"给"能不能关"的结论，选档位只报这一档能否通过、不含关闭结论；
  请求被 400 拒绝且错误提到 thinking/reasoning 参数时自动摘掉该参数重试一次。默认值不变（`thinking: 'on'`、
  跟随服务商默认），升级不影响既有实例。
- **表情匹配：send_sticker 报「找不到表情」（Issue #17）**：`src/onebot/stickers.js`。
  失败模式：`findSticker` 把标签与备注同池做双向包含、再要求唯一命中，别的表情的短标签擦边命中会把真正的备注
  命中一起否决 → 库里有也返回 null；模型把清单里「备注 [标签]（用过N次）（stickerId：…）」整行抄回来时同样匹配不上。
  现行做法：分级匹配（备注优先，只在同一级内要求唯一）id/md5/url → 备注精确相等 → 备注包含查询 → 查询包含备注 →
  标签；展示性修饰做成"由长到短"的形态阶梯、从最完整形态开始试（备注自身以括号结尾如「裂开（崩溃）」时不会被
  剥短形态劫持到别的条目）；能从「（stickerId：xxx）」里抠出 id 兜底。生产库 37 条清单行 + 截断行实测 66/66 命中。
- **OpenDesign（amr-link 网关）渠道预设**：`src/core/provider-presets.js`、`ui/app.js`、`docs/CONFIG-EXAMPLES.md`。
  失败模式：该网关虽属"聚合网关"一类，行为却与既有的 Command Code 预设不同 —— 四轮探针实测（2026-09-30）表明它
  **吞掉全部 thinking 类参数**（`thinking` / `enable_thinking` / `thinking_budget` / `reasoning` 均被忽略、请求成功
  但推理照跑），只认 `reasoning_effort`；且接受度**逐模型不同**：deepseek 系（v4-flash / v4-flash-vision-exp /
  v4-pro / v4.1-flash）六档全通且 `none` 真正关闭（推理 token 从 100+ 归零，各模型 3 次复现），
  glm-5.3 系只认 low/high/max，传 `none` 与 `medium` 直接 400。
  现行做法：off 映射为 `reasoning_effort: none`（不是历史默认的 `thinking.type` —— 实测会被吞掉），
  档位只列**两端都通过**的 low/high/max（同渠道内模型不同时取交集，与智谱条目同一约定）；`medium` 不进表，
  要它的用户走「额外请求参数」。glm 系的 400 由既有的"400 且文本含 reasoning → 摘参重试"兜底
  （实测该 400 原文命中该正则），故 `canDisable` 保持 `null` 而非 `false` —— 该发 none 让 deepseek 系真关掉。
  模型例：deepseek-v4.1-flash、glm-5.3-flash、kimi-k2.7-code、mimo-v2.6-pro。
- **工具报错写进 journal 并统一脱敏**：`src/core/orchestrator.js`、`src/core/redact.js`（新增）。
  失败模式：工具失败只进控制台异常面板，journal 里查不到，排查时容易漏（Issue #17 的补充建议）。现行做法：
  同一判定口径下补一行 `[tool] … 出错：…`，文本走统一脱敏（与 incident-pilot 入库同一套规则），并把
  `access_token` / `api_key` 这类带下划线前缀的参数名补进规则（旧规则只认 `?token=` / `?key=`，会漏掉本项目
  OneBot 实际写在查询串上的 `access_token`）。

## 20. 引用、记忆与人设（v0.7.3 起）

- **引用块带被引用那条的消息 id**：`src/core/util.js`（`formatQuoteRef` / `quotePrefixFor` / `textWithQuote`）、
  `src/onebot/onebot.js`、`src/llm/prompt.js`、`src/tools/tools-core.js`、`src/console/app.js`。
  失败模式：引用块里只有说话人名和原文、没有消息 id，且机器人自己被引用时显示的是群名片名（历史行里却是「我」）——
  模型定位不到被引用那条、也认不出那是自己说的话，于是对"谁在回谁、哪条在前"给出错误回答（Issue #16）。
  现行做法：统一渲染成 `[引用#102·说话人：原文]`，引用自己的消息标「我」；实时消息、历史记录、翻页工具、
  消息详情、控制台消息接口共用同一套渲染。形态里不放空白（`sanitizeUserText` 会折叠方括号内空白，
  老的前缀判定 `startsWith('[引用 ')` 因此在真实存档上从未命中，历史行会重复贴一次引用、「引用」标签也一直没生效）。
- **过去状态的边界说明与翻页补偿**：`src/llm/prompt.js`、`src/tools/tools-core.js`。
  失败模式：历史只带最近 N 条却没有任何说明，模型把"没看到"当成"不存在"；`pastStateCount` 少算触发批，
  `get_recent_messages` 翻页开头会重复触发批那几条。现行做法：写明条数、`#消息id` 通常随时间递增可核对先后
  （被补课的旧消息/跳号时以行序为准）、更早的用工具往前翻；补偿按"触发批 + 过去状态"计。
  「有历史但这次没带」不再误报"这是你第一次参与这个会话"。
- **emoji 被切成半个导致整次模型请求 400**：`src/core/util.js`（`safeSlice` / `stripLoneSurrogates`）、
  `src/llm/llm.js`（请求前兜底清理）、`src/core/orchestrator.js`、`src/llm/prompt.js`、`src/tools/tools-core.js`、
  `src/console/app.js`。失败模式：记忆"新建印象"把该群友的发言按 200 字符切片，正好切出半个 emoji（孤立代理项），
  模型网关把整次请求判成 400 Bad Request —— 该群友永远建不出印象，控制台只显示"1 位失败（已保留原印象）"。
  实测：原样请求 400，剥掉孤立代理项后同一请求 200 并成功产出印象。现行做法：截断一律走 `safeSlice`（不切断代理对），
  并在请求出口统一清掉孤立代理项。
- **人物记忆的"发现新人"门槛改为控制台可设**：`ui/app.js`、`src/core/orchestrator.js`。
  失败模式：自动整理只在"最近 2000 条里发言 ≥ discoverMinMessages（默认 20 条）"的零印象群友里挑人，
  门槛高于群里多数人的实际活跃度时，新记忆永远不会产生（实测某群：已有印象者 225/127/45 条，
  其余人 16/11/8 条全部够不到门槛）。现行做法：控制台「记忆整理」可设「发现新人的最少发言条数」与
  「单次最多发现几人」，默认值不变。
- **换人设不再残留上一张卡**：`src/llm/prompt.js`、`src/console/app.js`、`ui/app.js`、`roles/*.md`。
  失败模式：换卡 26 小时后仍在用旧卡的口癖（实测：群 433397830 最近 30 条里它自己 8 条带"喵"，群友 0 条，
  而当前卡明文写着"不要：可以哦，喵～"），根因是"自我锚定"——自己上一条的口气、各群的交接/checkpoint、
  表情库里的旧人设道具都在提示词里。现行做法：`persona.changedAt` 由控制台在内容真变时打点，
  24 小时内【过去状态】等段落自动加"旧记录不作数"提示；新增按钮「换人设后清空交接」
  （`POST /api/persona/reset-handoffs`，需确认；不动聊天记录与人物印象）；平台提示词里写死的默认人设元素全部中性化。
- **表情库区分"QQ 收藏表情"与"本地图库"**：`src/onebot/sticker-manager.js`、`src/onebot/stickers.js`、
  `src/tools/tools-core.js`、`src/console/app.js`。失败模式：库里的收藏项存的是消息图片的临时链接，
  发出去是普通图片、链接过期后是坏图；`collect_sticker` 直接进本地库、不判断"是不是表情包"。现行做法：
  收藏即落盘（`sticker-assets/`），清单标出来源与发送形态（〔QQ收藏表情〕/〔本地图库·发出去是图片〕），
  发送前探活、失效不发并给出可照做的提示；QQ 收藏夹上限 500（非会员）因此本地库保留。

## 21. 语音转写与视频（v0.7.2 起）

- **多供应商语音转写**：`src/llm/asr-openai.js`、`asr-local.js`（本机 whisper.cpp）、`src/llm/seed-asr.js`（火山 Seed-ASR）、
  `asr-dashscope.js`（阿里云百炼）、`asr-baidu.js`、`asr-tencent.js`（TC3 签名）、`asr-iflytek.js`（签名 WSS 分帧）+
  `src/tools/audio-transcribe.js`（路由/分片/配额/非语音提示）。四家国内云的短语音接口单次 ≤60 秒，
  统一按 55 秒无损分片再拼接；OpenAI 兼容服务超过 20MB 才切片（25MB 上传上限）。失败模式：长音频被服务端整条拒掉、
  分片中途失败丢掉已计费的前几片、纯音乐/音效被 ASR"编"出一段像模像样的假文本 —— 分别用分片、进度写进错误、
  停顿比例判据（≥3 秒且近静音 <5%）处理，命中时把"别把上面的文字当作事实讲"一并交给模型。
- **QQ 语音是 SILK**：`src/llm/silk.js`。真实字节是 `.#!SILK_V3`（文件名写着 `.amr`、CDN 回 `content-type: audio/mp3`，
  都不可信），ffmpeg 没有 SILK 解码器 → 一律 "Invalid data found"。协议端的 `get_record` 不会转码
  （实测传 `out_format=mp3/wav` 仍返回同一个 CDN URL），因此用 `silk-wasm`（WASM，延迟加载）在本地解成
  16k 单声道 PCM。协议端只给文件名、没给 URL 时，语音走 `get_record`、群/私聊文件走
  `get_group_file_url` / `get_private_file_url` 换地址。
- **视频"看画面 + 听声音"**：`src/onebot/onebot.js`（video 段与视频类文件段各留 audio/video 两条）、
  `src/tools/image-downsample.js`（`convertVideoToFrameStrip`：ffprobe 取时长 → 均匀抽 4 帧拼 2×2 JPEG）、
  `src/tools/tools-core.js`（`get_message_images` 按 kind 分流）。失败模式：只采音轨时模型会回"视频只能听声音"
  （用户实测反馈），画面根本没进过模型的眼睛。

## 22. 对话行为

- **分条发言（多气泡）**：`src/llm/prompt.js`。失败形态有两种：一是"把想说的全塞进一条长消息"，二是"用空格把两句连成一条"。补丁注释记录，v1 之前实测 90% 的情况只发一条；v2 在尾部加了"别把一轮压成一句点评"，并明确"一轮常见 2-3 条短句、单条多数 ≤30 字、别一口气刷 4 条以上"。配套的 `humanRhythm` / 主体性文本属于上游自带内容，未通过脚本改动。
- **提示词调优**：`src/llm/prompt.js`、`src/llm/qzone-interaction-prompt.js`。把"被 @ 或直接提问时优先判断是否需要回应"改成"被 @、点名或直接提问时默认要回一句（可以短、可以敷衍、可以怼回去），只有明显与你无关、对方 @ 别人、或纯刷屏误 @ 时才不回"（v0.6.3 起把其中的"可以怼回去"进一步软化为"也可以就回一句不痛不痒的"）；同时统一了"图库可以自己攒"的用法说明。
- **聊天关思考**：`src/llm/llm.js`、`src/core/orchestrator.js`。聊天主调用传 `purpose:'chat'`，不携带 thinking 字段；判断/写作类调用不传，走 `default:'on'`。配置 `api.thinking = {chat:'off', default:'on'}`；脚本幂等，写配置前才停服务。
- **看图先读情绪**：`src/llm/prompt.js`、`src/tools/tools-core.js`。模型看表情包/图片时容易去"描述画面"；改成先定性情绪再回话，v2 进一步收紧并给出正反例。顺手修了一个缺失：看库内表情时只给了 `desc`，没给模型自己写的 `localNote`。

## 23. 发送链路健壮性

- **消息 id 归一化**：`src/tools/tools-core.js`、`src/core/store.js`。模型常把提示词里的 `#123` 连 `#` 一起传回来，而 OneBot 只认纯数字 id。关键教训：`tools-core.js` 用到的 `normalizeMid` 必须在同一个文件里定义（`store.js` 里那份是模块私有、没有 export），早先只替换调用点没插 helper，结果每次 `send_message` / `send_sticker` / `send_face` 都抛 `normalizeMid is not defined`，机器人一个字都发不出去。所以脚本把"插 helper"和"替换调用点"绑在一起，并且在最后自检两者必须同时存在。
- **发送网络级重试**：`src/onebot/sender.js`。协议端重启或连接被掐时会抛 `fetch failed`，原来直接丢消息（用户视角是"它没回我"）；网络层错误重试一次即可救回，限频/参数类错误不重试（重试也没用）。回归用例见 `test/local/test-sender-retry.mjs`。
- **内联工具调用兜底**：新增 `src/tools/inline-tools.js`，并接入编排器之外的所有判断类模块（空间互动 / 每日说说 / 身份评估 / 关系评估 / 表情收藏判断）。失败模式：模型有时不返回原生 `tool_calls`，而是写成 `<tool_call><function=...>` 文本或带 `name` 的 JSON，这些模块只认原生结构 → 决定被当成"没提交"丢掉（线上出现过"关系评估模型未提交唯一的 submit_relationship_events 结果"、以及"模型两次都没提交决定，这次跳过"）。做法是把编排器里的解析器抽成共享模块，新增 `resolveToolCalls(message)` 统一成 OpenAI 结构，其余代码照旧读 `call.function.name / arguments`。
- **启动/重连补课**：`src/console/app.js`。服务重启或协议端断线期间，消息事件会丢——消息根本没进库，也就永远没人回。做法：连上 OneBot（含重连）后从协议端拉一次最近历史，把库里没有的消息按 mid 去重补进来；≤30 分钟的按新消息处理（会触发回应），更早的只补进记录、不吵人。
- **自检与静态扫描**：`src/ops.js scan`（原为 `ops/check-undefined-calls.sh` + `ops/scan-undefined-calls.py`，现已并入项目代码）。上面那次"整夜发不出一个字"的事故表现像"静默/掉线"，很难查；于是加了一个只记日志、永远 `exit 0`、不阻断启动的自检，挂在服务启动链上，另配 `src/ops.js audit` 的补丁标记检查做部署验收。

## 24. 贴纸（表情包）系统

- **自动收藏**：`src/onebot/sticker-manager.js`、`src/onebot/stickers.js`、`src/console/app.js`、`src/core/config-legacy.js`。让模型看一眼别人发的图，自己判断值不值得收（值得就存并写备注）；入口改成异步判断，不阻塞消息处理。条目保留 `srcKey` 作为去重键。
- **收藏判断健壮性**：`src/onebot/sticker-manager.js`。两个失败模式：模型有时把决定写成 `<tool_call>` 文本或裸 JSON（判断逻辑只认结构化 `tool_calls` → 决定丢失）；`max_tokens=200` 会被"思考"吃掉（实测思考 80-595 token），截断后一个字段都收不到 → 提到 600。另外内容过滤是概率性的（实测同图 20/20 通过、偶发被挡），把尝试次数 2 提到 3，并把"被服务商内容过滤"和"模型没提交"在日志里分开。
- **收藏去向与同步安全**：`src/onebot/sticker-manager.js`（优先加进 QQ 收藏表情，链接稳定、QQ 端也能用，失败退回本地库）、`src/onebot/stickers.js`（QQ 收藏列表为空或接口失败时不剪枝——否则接口一抖，本地库连同 AI 写的备注会被清空）。
- **查找与备注**：`src/onebot/stickers.js`、`src/tools/tools-core.js`、`src/onebot/sticker-manager.js`。线上连续出现 5 次"找不到表情 NNN"，编号其实来自来信里的 `[表情NNN]` 标签，模型却拿去当表情库 id 查。于是：来信把系统表情标成 `[QQ表情N 名字]`；找不到时把有效 id 回给模型；`findSticker` 增加"唯一命中"的模糊兜底，提示改为直接用备注名选图；备注上限 16 → 24 字（真图实测里 16 字会把一句话硬切）。
- **标签与收录规则**：`src/console/app.js`、`src/llm/prompt.js`、`src/tools/tools-core.js`、`src/onebot/stickers.js`、`src/onebot/sticker-manager.js`。表情包消息显示 `[表情包]`（普通图仍是 `[图片]`）；收藏规则收紧到"只认真正的表情包"，生活照/随手拍/自拍不收；相关文案统一叫"表情包"。

## 25. 主动发言与空间互动

- **开话题节奏**：`src/core/orchestrator.js`。间隔定为 2.5-3.5 小时；"没有安静的群"这种空转不算消耗本轮（45 分钟后再看）。概率、冷场阈值属于部署方偏好，脚本不强制。
- **间隔守卫**：`src/core/orchestrator.js`。tick 第一次在启动后 15 秒触发，所以每重启一次就会多一次开话题判定，与"几小时才概率开一次"的设定不符。改为把"上次判定时间"落盘，重启后不足一个间隔直接跳过（补丁标记 `minGapMs`、`writeProactiveLastAttempt`）。
- **可观测性**：`src/core/orchestrator.js`。原来整个 tick 一条日志都没有，出问题时完全没法查；现在跳过原因和真正开话题都记日志，每次 tick 最多一行，不会刷屏。
- **活跃时段**：`src/core/orchestrator.js`（支持多个窗口，如 9-12 与 14-24，窗口外不开口也不浪费间隔；调度上直接把下一次排到窗口开始）、`src/features/qzone-interactions.js`（空间互动有独立时段，不影响聊天回复）。
- **失败退避**：`src/features/qzone-interactions.js`。一次失败风暴里 3 分钟打了 191 次（失败后按 -1s 下限重排，等于每秒重试），QQ 直接回"使用人数过多，请稍后再试"。改为成功后清零失败计数、排下一次检查时加指数退避下限。回归用例见 `test/local/test-qzone-backoff.mjs`（23 秒内只尝试一次，下一次排到分钟级）。
- **抓取容错与通知阈值**：`src/features/qzone-interactions.js`、`ui/app.js`。好友动态这条外呼在腾讯侧被限流时会回 `{code:-10001, message:"network busy"}`（协议端原样透传），而它此前是硬失败：一次限流就让整轮——包括评论检查和已积压的未读——全部不跑，还会立刻顶一条"错误"级异常通知。现在抓取失败先等 45 秒重试一次（中止信号可打断等待）；仍失败只记 `run.feedError`，本轮继续跑评论检查与积压，运行记录标为「好友动态未取到」并在控制台显示原因；失败计数与退避照旧（2→4→8→16→30 分钟），连续第 3 次才发异常通知；失败轮不算建立动态基线，免得把上线前的旧动态当成新内容。用例：`test/qzone-interactions.test.mjs`、`test/local/test-qzone-backoff.mjs`、`test/local/test-qzone-intervals.mjs`。
- **每日说说容错**：`src/features/daily-moments.js`。空间列表读不到时跳过查重，不阻断发布。

## 26. 运维与控制台

- **控制台端口探测**：`src/console/integrations.js`。上游把 SnowLuma / noVNC 地址写死为旧端口 15099 / 16081，而 Linux 全栈部署实际使用 5099 / 6081，导致"服务与访问控制"页误报"不可达"。改为按实际部署端口探测，并修正改 SnowLuma 密码时的地址兜底端口。
- **控制台自动登录**：`ui/app.js`（地址栏带 `?token=` 时先自动登录，成功后清掉 URL 里的明文令牌再重载，避免留在浏览历史）、`src/console/app.js`（登录 cookie 加 `Max-Age`，避免关掉浏览器就要重新输令牌）。
- **会话列表轮询**：`ui/app.js`。首次 `startListPoller()` 在配置加载前执行会落到 4000ms 兜底值，导致会话列表每 4 秒重建一次（界面闪烁）；配置就绪后重新校准一次轮询间隔。
- **只在源码变化时重启**：部署链每小时会跑一遍所有补丁脚本，无条件重启会让服务每小时被重启多次、打断正在进行的对话；于是加哈希比对，源码没变就跳过重启。
- **运维工具与回归测试**：`src/ops.js`（单入口，详见 `docs/OPS.md`）与 `test/local/`（详见 `test/local/README.md`），均为本仓库新增。原 `ops/` 目录下的 shell/python 脚本已全部移植进 `src/ops.js`，目录本身已删除；开发机私有的 ssh 文件传输/执行脚本不再随仓库分发，远程执行直接用 `ssh`/`scp`。
- **关闭上游调试探针**：`src/*.js`、`ui/*.js`。上游作者在自己开发机上留了一批调试上报（往其私网地址的 7777/7780 端口发数据），与本项目无关，已全部关闭（守卫条件置假 + 目标地址换成本机兜底）。

## 27. 2026-11-05 多维审查加固（本地 + 部署机验证）

- **MCP 权限隔离补绕过口**：`src/mcp/isolation.js`。配置 args 里不再允许 `--permission`、`--allow-*`、`--require`/`--import`/`--loader`、`-e`/`-p`、`--max-old-space-size` 等能改写启动行为的参数（Node 的 allow 是累加的，追加一条 `--allow-fs-read=/` 就能整段绕过白名单）；读取目录取最后一个脚本参数，避免把 `-r preload.js` 当成入口；允许目录先 realpath，拒绝与数据目录重叠；递归检查目录内软链，指向白名单外/数据目录的一律 fail-closed。隔离变量从只剥 `NODE_OPTIONS`/`LD_PRELOAD` 扩到全部 `LD_*`/`DYLD_*`/`NODE_PATH`。管理器新增 `close()`，进程退出阶段不会被重启计时器复活子进程。
- **outbox 单条核对跨会话**：`src/core/store.js`、`src/console/routes/outbox.js`。`reconcileUnknownOperation` 接 `chatKey` 并在更新前过滤；控制台把 URL 会话传下去，store 返回别的会话时仍按 404。`olderThanDays` 在列表与批量核对都必须是 0–3650 的有限数，`Infinity`/`NaN` 直接 400，不再被当成 0 或落成超大范围。
- **维护锁接管竞态**：`src/core/maintenance.js`。陈旧锁的接管本身加 `.takeover` 文件互斥（`wx` 创建 + 60 秒过期），抢不到就重试/报忙，避免 A 删旧锁、B 又把 A 的新锁删掉；`release()` 只在 owner 的 pid/hostname/startedAt 完全匹配时删文件，锁被接管或写坏后不会误删。
- **插件升级 fail-closed**：`src/plugins/install.js`、`src/plugins/upgrade-security.js`、`src/console/routes/plugins.js`、`src/ops.js`。已装 `plugin.json` 读不出/不合法时，没有 `force` 直接 `E_UPGRADE_UNREADABLE_OLD`；`force` 覆盖按“权限面已变”生成 diff。权限面变化（含缺 diff 的 force 覆盖）一律清对象级批准/待批并关写开关；关开关失败返回 `warning`，不再静默。CLI `plugins install --force` 与回退路径走同一收口。
- **账本改判边界**：`src/core/effect-outbox.js`（从 ops.js 抽出）、`src/core/effects.js`、`src/core/outbox-auto-release.js`。`ops effects resolve` 只改 `unknown` 行，绝不改仍在发送的 `sending`；`sending` 未决时不释放 held。人工/policy 改判保留 `resolvedBy`；超期自动释放逐条写 `outbox.auto-release` 审计（operationId/runId/remaining/policyDays）。
- **MCP 网络隔离启动参数**：`src/mcp/isolation.js`、`src/mcp/client.js`。此前 `command = 'unshare'` 后还拿新值拼参数，实际启动成 `unshare … unshare <脚本>`，Linux 上必现 126 退出（配置了 `networkIsolation` 的 server 全起不来）；抽成 `wrapWithNetns()` 并补纯参数断言与 Linux 真启动用例。
- **观测与恢复**：Prometheus `qqagent_outbox_pending` 改取 `byState.sending`（原字段不存在，指标恒 0）；恢复后启动失败仅在确有旧数据时回滚，否则保留已恢复数据并明确提示；提醒发送检测把 `sending` 也算作未决，避免急停后误判“没发出去”。
- **验证**：本地 `node --test` 2754 条（2697 pass / 0 fail / 57 skip）、回归 38、Playwright 31、覆盖率 68.19/70.10/73.61（门槛 67/69/72）、ESLint、`ops scan --strict`、`release-check` 全通过；部署机 Linux Node 22.23.2 跑同一套 2754 条（2695 pass / 57 skip），仅 2 条因部署目录里遗留的 `docker-compose.yml` 还是 0.9.12 而失败——临时换上仓库版本后这 2 条 7/7 通过，确认是环境残留而非代码问题。新增 20 条针对上述边界的回归用例。

## 28. 2026-11-05 管理员私聊能力

- **跨群发送**：新增 `src/admin/*`。全局管理员私聊可用固定命令 `发到群 <群号|群名>：内容`、引用消息后 `转发到群`，也可由模型调用 `admin_send` 生成计划。计划先回复 6 位确认码，管理员回复 `确认 <码>` 才执行；支持文字、链接、图片、聊天记录卡片、文件、语音/AI 语音。目标只允许 `allow.groups` 白名单内的群，白名单只有一个群时可省略目标。
- **发送可靠性**：每个目标独立 `EffectLedger`，`runId` 使用 effect id，不复用当前私聊 lease；支持部分成功、unknown 不自动重试、目标 held 跳过；动作落盘 `data/admin-actions.json`，进程重启把 `executing` 转 `unknown`。发送完成后可按动作 ID 或 `刚才` 撤回，撤回要求本地留档证明消息属于机器人。
- **统一审批收件箱**：`待批` 聚合插件待批、入站好友申请、待确认发送动作；插件/好友使用 6 位短码 `同意`/`拒绝`，原有 `同意 ap_...` 兼容；发送动作用创建时的确认码。短码 10 分钟过期、一次性，决策写审计。
- **只读状态**：`状态`/`健康`/`未知发送`/`失败发送`，以及 `admin_inbox`/`admin_status` 工具；健康检查复用 `runHealthCheck({persist:false, integrityCheck:false, notify:null})`，不阻塞主流程。
- **控制台核对联动**：outbox unknown 核对为已发送后，同步回写 `admin-actions.json` 的目标结果并补 messageId；核对后的消息可按动作 ID 撤回。
- **安全**：仅 owner 私聊可见/可调用；固定命令只认真实消息、忽略 `message_sent` 回显；模型只能创建待确认动作，不能直接发送；媒体只接受已有消息或公网 URL，拒绝本地路径；发送/撤回/审批全部写审计。
- **文档**：新增 `docs/ADMIN.md`。
- **验证**：本地全量 2816 条（2759 pass / 0 fail / 57 skip）、回归 38、Playwright 31、覆盖率 68.49/69.87/73.82（门槛 67/69/72）、ESLint、`ops scan --strict`、`release-check` 全通过。
