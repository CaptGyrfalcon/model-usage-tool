# 新渠道 / agent 接入指南

本文件由根目录 `AGENTS.md` 自动指引给后续智能体。适用于新增或补齐客户端、
agent、订阅、API 平台的数据源；“接入完成”意味着下方功能矩阵都经过判断和验证。

## 先确定能力和计量口径

选择稳定的 `source`（例如 `devin`），与模型供应商区分：Devin 使用 Claude 的请求
仍属于 Devin 来源。核对官方文档、当前安装版本和实际脱敏字段，记录时间、单位、
Token 是否包含缓存、响应拆分 / 重试 / fork 去重方式。优先使用官方只读 API 和
本机已登录凭据；不要发起模型任务、修改订阅或替用户生成新密钥来验证接入。

必须分别确定这三项，不能共用一个“费用”字段：

| 口径 | 用途 | 数据要求 |
|---|---|---|
| 官方 API 费用 | 总览、模型统计、趋势、请求、小票和导出 | 用已知的计量和官方费率计算，或读取服务端明确给出的模型费用。保留价格快照，费率或计量缺失时显示“未计价” |
| 实際账单 | 实收展示、余额、对账 | 明确来自账单的金额、原币、时间粒度、来源；不能拿订阅费或充值代替消费 |
| 订阅额度消耗 | 百分比、水位、额度球、耗尽预测、任务栏 | 展示 Agent 或服务端返回的余额或百分比；官方只给已用百分比时取其补数。缺失和过期窗口显示未知。免费或优惠请求遵循服务端实际消耗 |

免费活动期间，已知的官方 API 费用继续按公开费率统计，实际额度跟随服务端数据。
实收与额度用独立字段保存，缺少证据时保持未知。缓存写入费率或保留时长缺失时，
相关请求保持未计价。历史额度等效金额和估算依据保留在本地，供计算和回归使用。

账户级额度包含其他设备和产品。本机 Token 仅能说明本机请求，不能把两者差值
无条件分摊到本机。ACU、credits、Token、美元和人民币必须分别显示；`-1` 等
无限 / 非计费哨兵不能转成负余额，也不能把缺字段显示成零。

## 数据流和规范事件

`采集器 → lib.fetchSnapshot → UsageHistory → worker / IPC → renderer`。
模型、趋势、明细、小票和导出都必须读取同一历史库，避免另建只用于卡片的统计。

- 采集器放在 `src/<source>.cjs`；显式支持默认目录和环境变量覆盖，只读原数据。
- 事件至少提供 `source,eventKey,timestamp,model,input,output,cacheRead,cacheWrite,count`。
  `input` 是不含读 / 写缓存的普通输入；总 Token 为四项相加。
- `effort`、`fast`、`fastKnown` 必须由当时请求证据决定，不使用当前设置或费用反猜。
  默认速度未知；界面允许按既有规则在部分图表合入 non-fast，但原证据仍保留。
- `eventKey` 要能跨刷新、重复响应、fork、归档、重试稳定去重。继承历史不能再次累计，
  真正重试不能被合并。不把可增长的 token 总量或采样时间当作请求 ID。
- 优先读取请求实际模型，不能把会话最后选中的模型覆盖会话中所有请求。
- `pricing.cjs` 处理价格。`usage_events.api_price` 保存展示用的官方费用和拆分，查询、
  小票和导出读取这一列。旧的等效费用字段留存在本地。历史回填优先使用锁定的价表，
  缺少可核对费率时补查当前官方价表；已经确认的费用随请求证据变更才重新计算。
- Cursor 历史回填可以使用归档账单事件的 `tokenUsage.totalCents`。同时核对事件键和四项
  Token，只回填有明确模型费用的记录。`chargedCents` 与折扣属于实收口径。只有总价时
  保留“未拆分”。价目中补入 Cursor 官方公布的 GPT-5.4、GPT-5.5、GPT-5.3 Codex 和
  GLM-5.2 档位；GPT-5.4 / 5.5 使用 272k 长上下文边界。
- `UsageHistory.upsertEvents` 保存事件；`saveQuotaSample` / `saveBalanceSample` 保存真实
  采样。缓存回放保留原时间，不造新点，不覆盖真实历史，不删除远端已过期的事件。
- SQLite 结构变更要兼容老库、幂等，更新事件读写和导出；不能只新增列而遗漏读出。
- 后台结果只传必要的规范字段；密钥、原响应、邮箱和对话正文不写入事件。

## 功能矩阵：每个接入任务都必须检查

| 功能 | 主要文件 / 接入点 | 完成条件 |
|---|---|---|
| 采集、鉴权、错误与缓存 | `src/<source>.cjs` | 时间限额、受信官方域、禁止凭据重定向、匿名错误、账号隔离、读取失败保留历史 |
| 主快照与单源启动 | `src/lib.cjs` 的 `fetchSnapshot` | `Promise.allSettled`、来源对象、`sourceStatus`、全部来源不可用判断；新渠道单独可用时能启动 |
| 总览来源卡片与剩余环 | `renderer/app.js` 的 `overview<来源>`、`OVERVIEW_*` 常量与 `renderOverview`；`renderer/overview.css` | 来源卡片（品牌标志、真实套餐、今日 Token）、每个额度窗口一枚剩余环；展开明细含 30 天 Token、费用口径与说明；未连接时进入“未连接”列表；缓存 / 失败 / 滞后状态标签，过期或未知窗口显示 “—”；迷你与全屏布局 |
| 全屏供应商分类 | `renderer/app.js` 的 `overviewProviders`、`providerScope`、`providerOverviewHtml`，`renderer/providers.css` | 新来源可以在全屏导航中选择；展示同源官方额度或余额、用量、最近调用和简洁计量摘要；模型、趋势、水位、请求与导出、价目、小票都保持在所选来源 |
| 汇总与最近请求 | `lib.cjs` 的 `combined`, `sources`, `lastEventFromHistory`；`renderer/activity-calendar.js` | 新事件计入总量且只计一次，单源及全部总数一致，来源名称正确；总览按本地自然日汇总近 53 周总 Token，方格颜色只比较有用量的日子 |
| 模型供应商 / 笼统 / 速度 / 精确统计 | `lib.cjs` 的 `buildModelUsage`, `getModelUsage`, `sourceView`, `buildModelBreakdowns`，以及 `renderer/usage-charts.js` 的 `providerRows` | 各范围、来源过滤、模型 / effort 展示及四种分组保持总量。列表与环状图支持按模型供应商或 Agent 来源汇总，悬停显示组内基础模型用量和等值费用 |
| 模型页来源切换与排行 | `index.html` 的 `.logo-switch`（模型、趋势、请求、价目四页共用，样式在 `renderer/views.css`）、`OVERVIEW_BRAND_ICONS`、`brand-icons.js`；`renderer/app.js` 的 `renderModels` / `modelRowHtml`；`renderer/models.css` | 来源按钮只用品牌标志（选中项展开名称，全屏常显），`title` / `aria-label` 写全名；模型行显示供应商标志、总 Token、官方 API 费用和输入 / 写缓存 / 读缓存 / 输出构成条。未知费用显示“未计价”；展开明细刷新后保持 |
| 模型环状图 | `renderer/app.js`, `usage-charts.js`, `model-display.js` | 支持总 / 有效 Token 与官方 API 费用。费用占比仅统计已计价用量；保留未知速度证据；“全部”须包含新来源 |
| Token / 费用趋势 | `lib.cjs` 的 `getTrendUsage`, `buildTrendSeries`, `trendBundle`; `renderer/app.js` 的 `renderTrends`; `index.html` 趋势页 `.logo-switch`; `renderer/views.css` | 默认 / 自定义范围和来源过滤（品牌标志按钮），输入 / 缓存 / 输出及速度 / 模型拆分一致；合计 / 峰值 / 平均只按已开始的时段计算 |
| 请求明细与搜索 | `history.cjs`, `renderer/app.js` 的 `renderEvents`, `index.html` 的 `#eventSourceSwitch`; `renderer/views.css` | 来源标志按钮、模型 / effort 搜索、按本地日期分组、模型标志与四段构成条、分页、原单位 / 估算 / 官方汇总标签 |
| 完整 CSV / JSON 导出 | `main.cjs` 的来源白名单, `event-export.cjs`, `history.cjs` | 当前来源和搜索条件；全部记录、快照一致、CSV 公式防护、失败保留原文件 |
| 日 / 周 / 月 / 年账单小票与 PNG | `receipt.cjs`, `receipt-model.js`, `receipt.js`, `receipt-render-task.js`, `receipt-worker.js`, `brand-icons.js`, `index.html` | 来源白名单 / 选择器、来源与模型图标（Devin 使用官网符号）、分组 / 排序、Token / 费用合计、未计价提示、PNG 保存；CPU 绘制与高清 PNG 编码均在可取消 Worker 中执行，界面只接收有尺寸上限的预览，选项变化立即取消旧任务，仅展示最新结果 |
| 官方价目表与手动 / 自动刷新 | `pricing.cjs`, `pricing-table.cjs`, `lib.cjs`, `renderer/app.js` 的 `renderPricing`, `index.html` 的 `#pricingSourceSwitch` | 新来源目录（品牌标志按钮）、精确模型别名、原价 / 实收分开、更新失败保留价格、日期与来源；模型后缀不能错误映射；同模型档位合并为一张卡片，未知费率显示 “—” |
| 额度水位与历史周期 | `history.cjs`, `quota-timeline.cjs` 的 `QUOTA_POOLS`（`source` 决定池标签的品牌标志）, `lib.getQuotaTimeline`, `app.liveQuotaPoints`, `renderLevels` | 注册周期池，保存真实点、账户隔离、过期 / 提前重置、原采样时间；参考线起点推算需标明；“匀速应剩”仅在有周期参考时显示，否则为 “—”；余额池显示已采样净变化而非百分比 |
| 余额趋势（若是 API 钱包） | `balance-timeline.cjs`, `lib.getQuotaTimeline` | 币种和账号隔离，充值 / 赠送 / 消费标签；余额变化不冒充本机消费 |
| 耗尽预测和额度告警 | `quota-insights.cjs`, `main.cjs`, `renderer/app.js` | 用实际额度与周期；数据缺失或旧窗口无可靠预测，估计必须明确说明 |
| 极简额度球 / 速度模式 | `app.quotaPools`, `orbPools`, `selectedQuotaPool`, `renderOrb` | 新池可选择，百分比 / 未知速度 / 重置时间正确。隐藏已确认免费的套餐，套餐未知时可继续显示官方额度 |
| 独立用量池 / 总用量池 | `app.usagePools`, `liquid-pool.js`, `renderUsagePoolGallery` | 用量池与额度球共用免费套餐过滤规则。未知美元容量不与美元池强行相加，提供解释；日 / 周窗口不冒充 5h |
| 托盘提示和原生任务栏 | `main.cjs` 的托盘提示, `taskbar-meters.cjs`, `taskbar-native.cs` | 任务栏显示实际额度，隐藏已确认免费、无套餐或套餐已结束的来源。过期窗口显示未知，缺少美元容量时显示实际百分比；检查宿主行数与布局限制 |
| 设置、来源状态与身份展示 | `lib.DEFAULT_SETTINGS`, `renderer/app.js`, `index.html` | 所有来源选择器、源数量、套餐行、同步详情 / 时间、隐私模式；不打印密钥 |
| 后台刷新和文件监听 | `main.cjs`, `data-worker.cjs` | 窗口隐藏时仍采样；SQLite WAL / 登录变化可刷新；网络请求不过度重复 |
| 演示、文档、回归 | `renderer/preview.js`, `test/`, `README.md`, 本文件 | 合成演示含新源，加入能力表和实际限制；测试不依赖个人账号或真实日志 |

遇到“该渠道不提供此数据”也要完成接入判断：相应 UI 提示未知，文档写明证据和
原因，最终交付说明限制。不得编造美元池容量、逐请求实收、日内历史或云端 Token。

## 当前渠道能力（2026-10-23）

| 来源 | 请求来源 | 展示费用 | 额度 / 余额 | 主要限制 |
|---|---|---|---|---|
| Cursor 旧订阅 | 原官方账单接口事件 | 模型等值 / 原事件金额 | 付费套餐按服务端额度池显示。Hobby 有有限的免费 Agent 用量，任务栏隐藏该套餐的额度环 | 接口非公开；Auto 路由和速度可能未知；当前采样与缓存按账号隔离 |
| Cursor X 通用订阅 | 新 dashboard v2 账单事件，只采集 product=cursor；本地实时参数采样补充档位 | 官方模型原价等值 / 独立的 contracted 实际计费 | 共享周百分比与重置取服务端值 | 共享周账本是 credits，独立显示百分比；未知速度保留证据 |
| Codex | 本机会话及归档、ModelSpeed 测速与调度、CLI Hub 的 Codex 执行、带用量日志的临时 CLI、主动额度查询 | OpenAI 官方 Standard / Fast 费率，含 [GPT-6.3 Astra](https://developers.openai.com/api/docs/models/gpt-6.3-astra) 的短、长上下文档，未知速度采用 Standard | 服务端周 / 5h | 临时任务按可核对的样本、回合或尝试统计，不生成额度采样。旧自定义额度折算和自动审查固定费用在本地保留。北京时间 2026-11-18 至 19 的 `gpt-6-astra` 已归为 `gpt-6.2-astra` |
| Claude Code | 本地 JSONL | Anthropic 标价 | Claude Code 状态栏和桌面版的官方账号百分比采样 | 只有桌面版采样时，重置时间可以标为推算；采样未提供套餐身份 |
| DeepSeek Harness | 本地日志 + 已核验官方日账单 | 官方实收汇率换算或明确估算 | CNY / USD 账户余额 | 不参与订阅百分比；日汇总不拆成逐对话实收 |
| Kimi Code | wire 1.5 请求元数据或同一步骤的 `usage.record` 模型字段 / 旧 Python CLI StatusUpdate | K3.1 Pro / Highspeed、K3、K2.7 Code / HighSpeed、K2.6 官方 API 原价等值；K2.8 Preview、未知 TTL / 费率 / 思考路由保持未计价；实收未知 | 本机 OAuth 查询官方服务端 5h / 周 / 月度总额 / 月度 Code。任务栏合显月度总额和 5h，月度匀速参考优先采用相邻重置的历史。短期令牌由官方本地服务续期并按账号隔离 | 本机续期已核验 5h / 月度总额 / 月度 Code，未返回周限额；自动续期需新版本机官方 CLI；套餐名、美元容量与 booster 钱包未接入；缺少请求证据的模型和思考强度保持未知 |
| Devin | CLI `sessions.db` 中请求元数据 | 模型官方原价等值；SWE-2 原价，不使用活动零价格 | CLI 登录态查询服务端真实套餐名、每日 / 每周百分比与重置时间。Free 有有限的 Agent 额度，本机已确认返回日、周窗口 | Token 只含本机 CLI；未接入 Desktop / Cloud 请求日志；未知美元容量不合入总美元池 |
| Antigravity | 本机 Hub conversation SQLite 的 gen_metadata / steps.metadata，只读请求计量 | 官方标准 API 等值，含 Gemini Helium、Gemini 4 Neon 和 Claude Opus 5.5 Medium。实际账单未知 | 官方本机 GetUserStatus 的套餐、RetrieveUserQuotaSummary 的共享组 / 周与 5h 百分比及重置时间。任务栏按重置时间估算匀速参考。美元容量未知 | Gemini 统一按非 Fast，编排器按对应模型计等值。无实际模型或未知 Claude 缓存写入 TTL 的请求未计价 |
| ZCode | 3.16.3 的 `cli/db/db.sqlite` → `model_usage` 请求事实 | Z.ai 官方美元 API 费用；含未知费率写缓存的请求未计价，实际账单未知 | 个人 Coding Plan 5h / 周 / 月度工具；独立账本读取体验套餐和已领取 Token 卡（含 1024 Dev Day）的各模型 Token 桶 | OAuth 不保证付费 monitor 权限；团队、Server MCP、钱包及美元容量未接入；不把活动配置当已领取余额 |

任务栏套餐规则（2026-11-24）。已确认免费、无套餐或套餐已结束时隐藏额度环，包括 Cursor Hobby、
ZCode 免费体验和已识别的免费活动卡。已用完的付费额度仍显示 0%，套餐身份未知时仍可显示实际额度。
Kimi 查询只提供额度窗口，最后一个窗口过期时自动移除额度环，刷新得到新窗口后恢复。
ZCode 的付费套餐和独立 Token 卡分别判断。确认没有当前付费套餐时，仍可显示有效的非免费权益。
[Cursor](https://cursor.com/docs/models-and-pricing)、[Codex](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan)、
[Antigravity](https://antigravity.google/docs/plans)、[Devin](https://devin.ai/pricing)、
[Claude Code](https://code.claude.com/docs/en/quickstart)、[Kimi Code](https://www.kimi.com/code/docs/en/kimi-code-desktop/getting-started.html)、
[ZCode](https://zcode.z.ai/en/docs/configuration#free-trial-quota)。

标题栏套餐展示（2026-10-24）：所有已接入来源包含 Devin / Kimi；全屏套餐行使用
按钮以外的剩余宽度，过长时换行，小窗口省略时悬停可看全文。悬停内容与可见文字
共用隐私处理。Kimi 仍明确显示套餐未知，不按额度窗口或模型推断会员档位；本机
只读复核时接口返回 401，需要在官方客户端恢复登录后再同步额度。
合成布局验证：`npm run preview` 后运行
`npx electron scripts/check-titlebar-ui.cjs`，覆盖小窗口、1280 / 1920 / 3840 全屏、
超长套餐换行、按钮边界与隐私悬停；样张输出到 `out/titlebar-ui/`。

## 启动缓存与扫描检查点（2026-10-15）

所有渠道共用两阶段刷新：先回放 `last-snapshot.json`（原采样时间、缓存状态），
再用本地历史 / 本机增量扫描和已有价格、汇率、同账号额度缓存生成可交互的首页，
随后才启动联网同步。初次升级需运行一轮以建立快照和检查点；缓存缺失或损坏时
回退到本地扫描，不影响网络恢复。网络失败保留本地结果，不能把回放写成新的额度点。
快照不保存邮箱、凭据、原始响应或正文；账号凭据指纹变化使快照失效，执行中切号
也会丢弃该轮结果。已过重置时间的缓存水位显示未知，等待真实采样。

| 来源 | 重启后扫描策略 | 限制 |
|---|---|---|
| Cursor | 启动读取同账号已保存快照和统一历史，再后台查询服务端 | 新订阅保留既有账单增量窗口；旧订阅首次联网仍可能分页核验最近账单 |
| Codex | 持久化 JSONL 完整行字节位置、模型 / 档位上下文、额度原观测和 SQLite 日志游标。临时记录按文件签名及 Hub DB / WAL 变化重读，事件与检查点同事务提交 | 目录仍需枚举；替换 / 截断 / 改写的文件或日志库会安全重读。已有常规会话优先，临时记录按会话 ID 或 Hub 运行 ID 与尝试序号的哈希去重，缺少用量证据时不推算 |
| Claude Code | 持久化 JSONL 完整行字节位置，重启只解析新增完整行 | 未完成行不缓存正文，补齐后重新读取该行；目录仍需枚举 |
| DeepSeek Harness | 持久化会话文件变更签名；余额和历史汇率先读本地缓存 | 变化的 generation（含压缩文件）仍需重解析；缺失汇率保持未计价，等待后台补齐 |
| Devin | 持久化数据库 / WAL 签名及规范事件指纹；订阅先读同凭据缓存 | 变化的会话库仍读取请求元数据以识别旧行修正，不读取正文 |

检查点与事件共用 SQLite；仅在对应渠道成功导入事件后保存，崩溃最多导致重复读取，
不会提前跳过尚未入库的事件。历史事件仍按稳定 ID 去重，不删除既有用量。
合成界面验证：先运行 `npm run preview`，再运行
`npx electron scripts/check-startup-ui.cjs`，检查缓存首页、后台等待、离线保留和模型页切换，
样张输出到 `out/startup-ui`。

## Cursor X 通用订阅实现依据（2026-10-14）

用 `GetPlanInfo.isMerged` 或 `includedUsagePeriod=INCLUDED_USAGE_PERIOD_WEEKLY`
区分新旧订阅，而不是用登录提供商、邮箱或本机残留的 Pro 标记猜套餐。
旧订阅保留原月度账单接口；新订阅复用 Cursor 本机凭据访问官网同一后台的
`/api/dashboard/v2/query-billing-items` 和 `/api/dashboard/v2/usage-status`，不需要
复制 Grok 浏览器 Cookie。Grok Usage 页的公开客户端和官方 CSV 已核验同一 schema。
只读 GET 分页使用 scope=user、ISO startTime/endTime、pageSize 和 cursor；分页不完整、
未关联身份或异常响应不会作为空账单写入。后续刷新回读最近十分钟，旧历史不清理。

新事件使用账号指纹与 billingItemId 的哈希去重，`account_key` 可空列兼容旧库。
四类计量分别来自 `prompt-text-tokens`、`completion-text-tokens`、
`cached-prompt-text-tokens`、`cache-write-text-tokens`，相加核对 totalTokens。
模型 `grok-4-7` 规范化为 `grok-4.7`。`pricing.contracted` 是 USD 实际计费，
Included 的明确零值不覆盖模型原价；不把非 Token 计费或未支持的计量伪装成零 Token。
principal、displayLabel、邮箱、原响应和正文不保存到事件。

当前 v2 账单没有逐请求 Fast / effort 证据；没有本地实时证据的请求保留速度未知，
按既有规则暂用普通价展示等值并标注。确认过的模型 Fast 后缀仍按对应官方 Fast 行计价；
Grok 4.7 常规上下文 Fast 的输入、读缓存、输出均为普通价 2×。不能给所有 Cursor
模型硬套统一倍率，也不能由当前 Fast 开关、额度扣费或账单费用反猜历史档位。
一次性使用用户确认的 Fast 样本核算时，须说明假设，不能修改其它历史价格快照。

本机 Cursor 的 `composerData.modelConfig.selectedModels[].parameters` 会保存
`fast=true/false`（或 `speed=fast/default`）、`reasoning_effort` 和上下文参数；
不能只查 `modelName` 或要求型号带 `-fast` 后缀。已核验当前 Grok 4.7 会话保存
Fast=true / High / 256k。但该字段可随会话设置修改，当前版本的提交消息
`modelInfo` 只落盘模型名，结构化请求日志也未保存 Fast 参数；会话配置不等同于
不可变的逐请求快照。仅凭它不能自动回填整个会话的账单档位或改写已锁定费用。

`cursor-local-parameters.cjs` 由 `cursor-parameter-worker.cjs` 独立线程每 500ms 只读采样，
使用独立 SQLite 连接，仅写参数证据表；数据 Worker 的同步历史扫描不会阻塞参数采样。
后台健康状态记录采样时间、最大间隔、失败及超时次数，不带账号或正文，且不随网络刷新
或窗口隐藏停止。按账号哈希维护连续的参数时间段，请求时间前后参数一致才保存
不可变的 `cursor_local_turns`；新建会话的第一次提交还须在 2 秒内发现、匹配同期的
全局 Composer 参数及创建时间。间隔超过 2 秒、读取失败、切号和参数切换中的间隙不会补猜。
新账单须按同账号、同模型，唯一匹配到一轮请求，才采用
`local-request-observed` 的 Fast / non-fast / effort。匹配既支持距 AI 气泡开始时间
不超过 1 秒的点，也支持文本回答实际完成时间或后台连续观察的流式生成区间；
最终回答的账单时间可能比气泡开始晚十多秒，不能只依赖开始时间。
流式区间绑定已保存的不可变提交参数、当前生成标识及同一文本回答；不将工具执行
或思考气泡作为长响应区间。完成 / 中止后关闭；中断、失败、切号及重启均断开观察
区间，不能连接未采样的空隙或用当前时刻延长已完成历史。点与区间候选共同去重，
不同会话候选冲突时保留未知。`cursor_local_call_intervals` 只保存账号与调用哈希、
请求轮次哈希、起止时间，兼容现有库，不修改原事件价格或旧订阅采集。
并发歧义、其他设备请求、
漏采及运行前的请求继续未知。本地调用与账单关联使用时间匹配，证据不是服务端
实际档位；模型参数和调用标记只保留白名单字段与哈希，不存正文或原身份。
仅补充 v3 新账单；旧订阅的采集、历史费用和价格快照保持原流程。

重复同步保留 `user-confirmed` / `local-request-observed`，不降级成未知。补充档位时
仅按请求原价格快照修正模型等值及组成费用，不改 Token、实际计费、额度样本或
价格快照编号；原快照缺失则不修正。显式历史确认使用
`scripts/confirm-cursor-fast.cjs`，必须限定时间、请求数、Token 总量及当前账号，
先一致性备份再事务更新。2026-10-14 用户确认的 23 条 Grok 4.7 已独立标记
`user-confirmed`，不是自动采样证据，也没有设置账号默认 Fast。
后续显式单条 / 批次确认可用 `scripts/confirm-cursor-speed.cjs`，另须指定
`--speed=fast|standard`；校验目标范围并备份，不覆盖已有相反速度证据，保持其它
请求及实际计费不变。非 Fast 的未知速度补证据不会改变已采用的普通价金额。
请求页的速度提示与 CSV / JSON 导出保留速度依据，模型、趋势和小票读取同一历史。

周水位使用服务端额度账本 usedCents/budgetCents。总览、独立池、托盘和任务栏
统一显示官方剩余百分比。模型等值及实际账单独立显示。账单失败时保留上次成功的
账单采样时间，额度继续按当前账号的官方响应更新。
优先读取 periodStart/resetsAt，接口暂不可用时才读取
IDE 的精确百分比及 includedUsageResetsAt，容量保持未知；推算窗口起点明确标记。

2026-10-14 再核验周扣减明细：`query-billing-items` 原始响应与官方 CSV 的价格只有
USD `contracted` 实际计费；当前 Included 项没有逐请求周扣减、标准价或折扣字段，
schema 虽允许 `displayExtras.discountPercentOff`，实际 Included 项未返回它。
新只读统计 `/api/dashboard/v2/query-daily-usage` 使用 POST 查询（不是写入）：
`scope=user`、ISO startTime/endTime、`groupBy=[product]`、filters、topN，返回
totalContractedCost、totalTokens、totalIncludedTokens 与日分组；这些仍不包含周扣减。
`AiService/AvailableModels` 返回 Fast / context / effort 的型号变体，但当前账号的
Grok 4.7 元数据没有价格或共享池换算参数。`usage-status` 只有周账本汇总，
`GetCurrentPeriodUsage` 的百分比与该账本相符，没有额外逐请求扣减字段。
官方 usage-limits 说明不同产品使用不同消耗速率，未提供数值公式。不能从单次
汇总与模型等值的比值断言固定折扣、向上取整方式，或 Fast 在周池中的实际倍率；
这些都保持未知，不按猜测分摊每条请求或改写额度历史。

月度账单日期独立保留。三方模型不再伪造订阅百分比池；额外用量及 credits
月汇总来自 monthlyUsage，钱包余额尚未接入。X 共享周额度按百分比展示。
总用量池只合计有官方美元容量和剩余金额的独立池。

额度样本的 pool 追加账号指纹（cursor-weekly / cursor-models / other-models），
当前历史图仅使用当前账号的样本。无法归属账号的旧样本仍保存在数据库中，不在
新账号下展示；旧请求按原账单重新取得时补记账号，不删除或重算旧价格。失败缓存
按账号读取并保留原 fetchedAt；登录刷新也禁止使用其它账号的 session 缓存。
总览今日 / 近 30 天 Token 及等值、模型、趋势、请求、小票和导出均累计包含保留的
两账号记录，各记录只计一次。切号或回放旧账号失败缓存时，也从统一历史库重建
这些累计统计；仅当前账号的额度账本、池内本周期统计和原采样时间保持独立。

功能矩阵复用现有 Cursor 来源链路：统一历史库覆盖模型、四类 Token、趋势、明细、
小票与导出；周额度覆盖总览、历史周期、预测、额度球、独立池、托盘和原生任务栏。
演示 `npm run preview` 后使用 `?preview=1&subscription=x`，默认演示仍为旧订阅。
预览服务运行时可执行 `npm run test:cursor-ui`，用合成数据核对新旧总览、模型、趋势、
计费明细、价目、水位、迷你 / 全屏和额度球 / 独立池；样张输出到 `out/cursor-ui`。
自动回归包括旧→新→旧切号、重复 / 分页 / 失败、0% / 100% / 无限哨兵、周重置、
原价非零但实际零计费、未知速度、隐私字段剔除和单周原生任务栏行。

参考：[X 订阅](https://cursor.com/help/the-x-subscription/overview)、
[共享周额度](https://docs.x.ai/x-subscription/usage-limits)、
[管理订阅与账单](https://docs.x.ai/x-subscription/manage)、
[Cursor 官方模型价目](https://cursor.com/docs/models)。

## Devin 实现依据与复用

默认只读 `%APPDATA%\devin\credentials.toml`、`cli\sessions.db`。
可覆盖 `DEVIN_HOME`、`DEVIN_USAGE_CREDENTIALS_FILE`、`DEVIN_SESSIONS_DB`；非 Windows
路径尊重 `XDG_DATA_HOME`。鉴权用于 CLI 同款 `GetUserStatus` 只读查询，成功结果按
凭据指纹缓存一分钟。原始响应、邮箱、密钥不进入缓存或 IPC。日 / 周额度点的 pool
携带账号指纹，`lib.getQuotaTimeline` 和 live 点都过滤当前账号，防止换号混合历史。
凭据指纹变化后开启独立额度历史；不会删除旧账号点。

CLI 3000.11.3 中 `message_nodes.chat_message.metadata.metrics` 分别提供普通输入、
输出、读缓存、写缓存，`generation_model` 是请求真实模型。只在 SQL 中提取元数据，
不读取正文；按 `request_id`（缺失时 `message_id`）全局去重，兼容工具拆分及 fork
继承。没有用量的空 metrics 不生成事件。不要再累计 transcripts 的 ATIF 汇总，
否则会与同一会话库重复。后续支持其它版本时需以脱敏夹具验证实际 schema。

[官方模型文档](https://docs.devin.ai/desktop/models) 给出 SWE-2 原价：每百万 Token
输入 $3、输出 $15、缓存输入 $0.30。Medium / High / Max 使用同一 Token 原价。
SWE-2 官方未单列写缓存价，含写缓存的请求显示未计价；Devin 下的 Claude 模型在
官方模型价目表与 List Models API 中仅公布单一写缓存价（等于 Anthropic 5 分钟档
1.25× 输入价），且本地 `sessions.db` 只记录总写缓存 `cache_creation_tokens`
不区分 TTL，因此 Devin 的 Claude 写缓存按 5 分钟写缓存单价计价。原价自动更新只解析
文档明确的 list pricing，不能把促销零价替换原价。网页计划页与模型文档中的活动
截止日曾不一致，因此水位始终读取服务端实际百分比；无论免费结束、续期或改套餐，
都不使用展示费用反推扣减。Devin 事件的 `quotaEquivalentCostCents` 保持未知，
避免其它计算错误地把 API 等值当成实收。未知型号继续未计价。

参考：[订阅计费](https://docs.devin.ai/admin/billing/self-serve)、
[免费模型不消耗额度](https://docs.devin.ai/desktop/accounts/quota)、
[账号实际模型价目表 API](https://docs.devin.ai/desktop/accounts/api-reference/list-models)。
最后一个接口需要 service-user key，不能把 CLI 登录密钥混当该接口的服务密钥；
其价格是账号实际价，也不能直接替换展示原价。

## 验证完成条件

1. 合成夹具覆盖重复刷新、同响应拆分、fork / retry、模型切换、空 / 无效字段、
   0% / 100%、无限哨兵、网络失败 / 缓存 / 过期、账号切换。
2. 原价等值非零的免费请求仍不改变服务端额度；恢复收费的服务端百分比能正常更新。
3. 请求、模型、趋势、小票、导出按同一来源 / 时间范围对平，未知价格不会计为零。
4. 老数据库升级及重复采集不丢历史；导出包含来源、原单位与费用性质。
5. `npm test` 通过；任务栏变更跑 `npm run test:taskbar-native` 并看深浅色样张。
6. 用合成 `npm run preview` 检查完整 / 迷你 / 全屏和各来源选择器、额度球 / 池 / 图表。
   Devin 可运行 `npm run test:devin-ui` 做隔离的 Electron 界面检查，样张写入 `out/devin-ui`。
7. 有现存登录态时做一次只读真实查询，输出能力和状态即可，不暴露身份、凭据或账单。
8. 更新 `README.md`、`CONTRIBUTING.md` 链接和本文件能力表；最终说明覆盖功能和限制。


## Kimi Code 实现依据（2026-10-24 更新）

中英文官网重新核验：英文站与可提取的文档仍较旧，不能只依赖搜索摘要或 Markdown。
[中文会员页 API 标签](https://www.kimi.com/membership/pricing?tab=api) 当前实际加载的
[官方价格组件](https://statics.moonshot.cn/kimi-web-seo/assets/CJwxLXhv.js) 已发布 K3.1。
[英文完整价格页](https://platform.kimi.ai/docs/pricing/chat) 的 DocTable 行藏在公开 HTML
的 MDX 数据中，正文提取 / Markdown 返回空表；只读解析字面量，不执行远端代码。
以下均为 USD / 百万 Token，直接采用官方美元价，不由人民币换算：

| 精确型号 / 版本 | 普通输入 | 读缓存 | 输出 | 基础写缓存 | 1h 写缓存 |
| --- | ---: | ---: | ---: | ---: | ---: |
| `k3.1-pro` | 2 | 0.20 | 10 | 2 | 未确认 |
| `k3.1-pro-highspeed` | 4 | 0.20 | 20 | 4 | 未确认 |
| `kimi-k3`、`k3`、`k3-256k` | 3 | 0.30 | 15 | 3（5min） | 6 |
| `kimi-k2.7-code` | 0.95 | 0.19 | 4 | 不支持 | 不支持 |
| `kimi-k2.7-code-highspeed`、`kimi-for-coding-highspeed` | 1.90 | 0.38 | 8 | 不支持 | 不支持 |
| `kimi-k2.6` | 0.95 | 0.16 | 4 | 不支持 | 不支持 |

`k3.1-pro` / `k3.1-pro-highspeed` 的实际 ID 另经本机官方只读 `/coding/v1/models`
确认；不猜测带 `kimi-` 的 API 别名。[Code 模型表](https://www.kimi.ai/help/kimi-code/models)
明确 `k3` / `k3-256k` 均为 K3，`kimi-for-coding-highspeed` 为 K2.7 Code HighSpeed。
只使用这些明确对应关系，不能把订阅额度倍率当 API 价差，也不模糊裁剪型号后缀。
Code K3 关闭思考会路由 K2.8，故 `k3` / `k3-256k` 仅在逐请求 effort 明确时计价。
K3.1 Pro 和 Highspeed 关闭思考会被服务端拒绝，已完成的请求可按识别到的精确型号计价，
缺失的思考强度继续显示未知。[Kimi Code 模型配置](https://www.kimi.com/code/docs/en/kimi-code/models.html)
[缓存文档](https://platform.kimi.ai/docs/guide/context-caching) 明确 K3 5min / 1h 分档，
K2 系列没有单独写缓存。请求只有总写缓存而无 TTL 拆分时保留未计价，不猜默认 TTL。
`cacheWrite1h=0` 必须是明确证据；K3.1 正数 1h 写缓存仍未计价，目录未知值显示 “—”。

`kimi-for-coding` 按用户确认套用 `kimi-k2.7-code` 官方单价（`$0.95 / $0.19 / $4`）计价，
保留原型号显示。K2.5、K2 旧版和 Moonshot v1 已列为停用，不借当前版本价格补算旧请求。
目录每日分别读取完整表格和中文站最新价格组件；发现脚本仅允许官方 CDN，限制资源
数量，失败保留对应目录，单个来源成功也可更新。目录版本变化创建新快照，只补原来
未计价的请求并锁定新快照，不改旧快照 / 已计价历史。总计仅含已计价部分并保留覆盖率。
模型、趋势、明细、导出、小票与总览共用历史金额；实际账单和订阅美元容量仍未知。

额度推算限制：读取到的 `used_ratio` 小数位不能从 JS 浮点尾数判断；本次原始 API
与历史量化网格均为比例 0.0001，即百分比 0.01 个百分点，数据库更长的小数不代表
额外观测精度。5h 为滚动水位，可能回落；月总额与月 Code 可能同步变化，不能将
相同消耗的多个百分比当作独立价格方程。假设某区间消耗为 E，则两窗口只给出
`delta5 = E / C5` 与 `deltaMonth = E / CMonth`；容量未知时缺少绝对标尺。
即使容量已知，单一 K2.8 请求仍只能给一个加权总消费方程，无法分离输入 / 缓存 /
输出三项单价。估算需要独立的 Token 配比、足够的矩阵秩、已知模型标尺、同账号
完整请求、窗口回收与服务端滞后校正，以及舍入误差下跨区间一致；条件不满足时
保留未知。API 原价等值不直接视为订阅扣费，更不把反推价写入官方模型目录。

已核验本机官方桌面安装包中的 wire 1.5 schema：`wire.jsonl` 每条
`agent.message.appended` 通过 `message.meta.usage` 提供 `inputOther`、`output`、
`inputCacheRead`、`inputCacheCreation`。该包装消息的 `message.meta.model.model` 在新桌面端
可能是内部标识 `agent-loop`，不能作为实际模型。解析器 v2 按同 agent 的
`context.append_loop_event.step.begin`、`llm.request`（kind=loop、匹配 turnStep）、
`step.end.messageId` 关联实际调用，采用该次 request 的 model / thinkingEffort；
与包装消息沿用同一稳定 ID，不重复累计 `usage.record` 或最终消息。
直接包含真实模型的旧元数据仍兼容。
2026-11-22 本机核验发现部分 wire 1.5 日志省略 `llm.request` 和最终 assistant 包装消息，
模型写入步骤内的 `usage.record.model`。解析器 v3 仅当记录在同 agent 的 `step.begin`
和 `step.end` 之间、步骤 UUID 一致、四项 Token 与 `step.end.usage` 完全一致且模型唯一时，
用 `usage.record` 补足模型名。请求 ID、时间和 Token 继续取 `step.end`，没有证据的模型
和思考强度保留未知。升级检查点后重读可用日志，按原请求 ID 更新历史。
只导入已完成的步骤和 assistant 最终记录；不叠加 streaming 事件或 context 汇总。
优先全局 `messageId`，其次只取 `x-request-id` / 元数据 key；缺少 ID 时用继承不变的
metadata 创建时间、记录时间、agent 及同期出现序号去重，不用可增长 Token 总量。
旧 Python CLI 支持 wire envelope 的 `StatusUpdate.token_usage.input_other` 等字段；
没有当次模型 / effort / 速度证据时保留未知。高速度模型的明确 `-highspeed` 后缀
可作为 Fast 证据，不从当前设置或消耗反猜。变更文件重读、未变文件跳过；检查点在
事件成功入库后提交，部分行 / 失败不推进检查点，不删除既有历史。

官方桌面端 `/usages` schema 为 `usages.limit_5h`、`limit_7d`、`limit_month_total`、
`limit_month_code`，各含 `used_ratio`（0–1）和 `reset_time`；旧 CLI 的
`usage` / `limits[].detail` 接受明确的 limit、used / remaining 与窗口长度。
缺字段、无效比例、无限哨兵不转成零。月度两池独立，不把月度当成固定 30 天或 5h；
据 [Kimi 会员额度更新规则](https://www.kimi.com/help/membership/membership-update-rules)，月度与年度会员的额度均按订阅月刷新，实际重置时间以订阅页为准。任务栏与水位页以服务端 `reset_time` 为周期终点。月度匀速参考优先采用同账号、同额度池的上一次相邻重置时间。缺少相邻历史时，以本机显示的重置日期和时刻向前推一个月并标为估算；月末日期有歧义、发现提前重置或近期历史与推算冲突时省略。月度参考不用于耗尽预测。
任务栏 Kimi 环的中心和主弧优先显示月度总额，短弧显示 5h。
悬停分开显示月度 Code 和旧套餐的周额度。主窗口无有效月度总额时，依次使用有效月度 Code、周额度、5h。
服务端套餐名没有可核验证据，显示套餐未知。
模型原价等值接入见上文；未知模型不借用 Cursor 价目、不将未计价当作免费，也不按
Token 等值反扣服务端额度；总美元池排除该源。booster 钱包尚未接入。

鉴权复用 `%USERPROFILE%\.kimi-code/credentials/kimi-code.json` 的现存登录态。
正常查询仅访问固定官方 HTTPS `https://api.kimi.com/coding/v1/usages`，15 秒超时且禁止重定向。
2026-11-17 补齐官方续期：访问令牌临近过期（60 秒内）或 HTTP 401 时，调用本机
官方 `GET /api/v1/oauth/usage`，由官方 OAuthManager 执行 ensureFresh、刷新轮换、
原子落盘及并发竞态恢复；挂件不自行 POST token 接口、不读出或复制 refresh_token，
不启动设备登录流程、不发起模型任务。已被官方更新的 access token 优先重读重试。
优先从同一 home 的 `server/instances/*.json` 发现活跃 loopback 服务，仅向其发送
同一 home 的 `server.token`；拒绝远程主机、失效心跳、无效端口及死 PID，禁止重定向。
没有活跃服务时无窗口启动现有官方 `bin/kimi.exe web --no-open --host 127.0.0.1 --port 0`，
注册成功后读取额度并通过 shutdown 关闭自建进程；已有服务从不被关闭或重复启动。
主进程持有子进程及退出清理，数据 Worker 仅传归一化额度；CLI stdout/stderr 丢弃，
不输出启动横幅中的本地 bearer、不传原始错误、钱包、身份或其他非额度字段。
续期完成后用重读的凭据再向固定官方 HTTPS 源核验额度；账号切换或注销时丢弃
进行中的结果，避免自定义 provider OAuth 引用读到其他账号的数据。
临时服务工作目录及 TEMP/TMP/TMPDIR 默认固定复用 G 盘项目的 kimi-runtime，
可由 KIMI_USAGE_WORK_DIR 指定；可通过 KIMI_USAGE_CLI 指定已有官方 CLI。
自定义凭据须保持 `<home>/credentials/kimi-code.json` 布局方可委托官方续期。
短期令牌过期不提示重登；仅缺少可续期凭据或官方写入撤销标记后提示重登。
客户端不可用、网络错误、HTTP 403 及本地接口错误保留原采样与历史，自动重试。
缓存一分钟，错误退避一分钟；凭据轮换绕过旧错误退避，仅白名单额度入缓存，原采样时间不变。
JWT 按 issuer / sub 哈希隔离，opaque token 则按 token 哈希失效；轮换可能产生独立历史
是保守限制。主快照缓存、当前额度历史及进行中切号均隔离，不输出账号、凭据或正文。

功能矩阵：主快照和单源启动、总览卡片 / 四窗口环、统一历史 / 汇总 / 最近请求、
模型三档 / 环图 / 趋势、请求搜索 / 导出、小票 Worker / PNG、官方价目与未计价说明、历史水位 /
周期 / 预测、额度球 / 独立池 / 总池排除、托盘 / 原生任务栏、状态 / 隐私、后台刷新 /
凭据及会话监听、启动缓存 / 扫描签名、合成预览均已接入。官方未提供的数据按上述限制处理。

真实检查：2026-11-17 已通过本机官方 CLI 本地接口从过期 access token 自动续期，
确认 access / refresh token 均由官方轮换、新访问令牌有效且三个水位可读；未重新登录，
未发起模型请求。先前用户重新登录后，官方查询成功返回 5h / 月度总额度 / 月度 Code，
当前账号未返回周限额，重启后的挂件快照已核验这三个有效窗口。已产生本机会话 wire。
后续用户发起的两条真实请求已核验 Token，分别对应 `kimi-for-coding` 和 `k3-256k`，
二者 effort 均为 max；请求后的设置切换不会回填到先前调用。
首次费用接入只计价 `k3-256k`；重新核实中文官网后也支持 `k3.1-pro`，
`kimi-for-coding` 继续未计价。旧请求与 Token 保留，已计价行有独立的持久化
官方价格快照，总览 / 模型汇总与库内金额一致，实收和额度等值字段仍为空。
自动测试只用合成凭据和日志，`test/kimi*.test.cjs` 覆盖两种协议、重复 / fork /
重试 / 模型切换 / 缓存 / 过期 / 切号 / 全链路汇总与导出；`npm run test:kimi-ui`
覆盖所有页面来源、四环、月度匀速参考、迷你 / 全屏、额度球 / 独立池及小票。

参考：[官方旧 CLI 额度实现](https://github.com/MoonshotAI/kimi-cli/blob/main/src/kimi_cli/ui/shell/usage.py)、
[官方 wire 记录](https://github.com/MoonshotAI/kimi-cli/blob/main/src/kimi_cli/wire/file.py)、
[官方 TokenUsage 定义](https://github.com/MoonshotAI/kimi-cli/blob/main/packages/kosong/src/kosong/chat_provider/__init__.py)。


Kimi 新老套餐及图标补充（2026-10-23）：
[官方会员规则](https://www.kimi.com/help/membership/membership-update-rules)明确新套餐
（Plus 及以上）取消周限额，保留滚动 5h 且受月度共享额度约束；旧套餐仍保留周限额。
不从缺字段猜套餐名，也不为新套餐补造周水位。合成检查同时覆盖旧套餐四窗口和
无周窗口的三环显示。Kimi 品牌使用官网 `https://www.kimi.com/code/` 页脚字标的
独立 K 路径，源码保存在 `src/assets/kimi-symbol.svg`，通过 `ReceiptBrandIcons.kimi`
供总览、来源切换、水位来源标签、模型 / 环图 / 请求、小票 Worker 共用。
Moonshot 品牌仍保留独立图标；`kimi-*` / `k3` 型号使用 Kimi 图标。


Kimi 模型解析修复（2026-10-23）：检查点包含 parserVersion=2，旧签名触发重新导入，
相同 messageId 原位修正 `agent-loop` 名称，保留请求 ID、四类 Token 和原价格快照，
不删除历史。step 的输入、输出、缓存来自当次 step.end 证据；包装消息和 step.end
有相同 ID 时只保留一条，且逐调用证据优先于包装标识。缺少 / 不匹配的 request、
配置切换、同响应重放和 fork 继承均有合成回归。当前型号若仅有 API 别名，按别名
展示，不根据今天的 display_name 猜历史实际路由版本。


## ZCode 实现依据（2026-10-24）

已核验本机官方桌面版 3.16.3，以及 [官方使用统计](https://zcode.z.ai/cn/docs/usage-stats)、
[官方开源代码](https://github.com/zai-org/ZCode)。默认只读 %USERPROFILE%/.zcode/cli/db/db.sqlite
的 model_usage 请求事实表，不叠加 message、part、turn_usage 或桌面汇总，避免重复计量。
input_tokens 已含缓存，普通输入必须减去 cache_read_input_tokens 与
cache_creation_input_tokens；output_tokens 已含推理，不额外叠加 reasoning_tokens。
以 logical_request_id + attempt_index 哈希去重，缺少逻辑 ID 时使用行 id 哈希；
继承记录只计一次、真正重试单独计数。跳过 running，完成 / 失败 / 取消的请求有真实
用量才导入；不把空用量写成请求。variant 仅接受明确的 effort 枚举，Fast 保持未知。
不读取对话、错误正文、raw_usage_json 或 provider_metadata_json。

路径支持 ZCODE_HOME、原生 ZCODE_DATA_BASE_DIR、ZCODE_SESSIONS_DB、
ZCODE_USAGE_CREDENTIALS_FILE。SQLite / WAL 签名及规范事件指纹与其他渠道共用持久
检查点机制；导入成功才提交，失败 / 数据库忙时保留历史并重试。变更库安全重读，
删除原会话不会删除已采集历史。

登录文件默认 v2/credentials.json；按安装包 credentialCipherProvider 的 AES-256-GCM
enc:v1 格式只读解密，尊重 ZCODE_CREDENTIAL_SECRET。原始密钥、身份和原响应不进入
事件、缓存、IPC 或前端。账号指纹使用供应商 / 用户 ID / 当前套餐范围，账号切换与
进行中的请求都隔离；过期缓存保留原采样时间、标记未知，不伪造新额度点。
不调用 POST 创建项目 token / key，不刷新 OAuth，不改写客户端文件。

个人 Coding Plan 查询仅允许固定 HTTPS 官方源 bigmodel.cn 或 api.z.ai，GET
/api/monitor/usage/quota/limit 和 /api/biz/subscription/list，15 秒超时并禁止重定向。
5h / 周必须以官方 type=TOKENS_LIMIT 或 CREDIT_LIMIT 以及 unit=3,number=5 /
unit=6 识别，不能只看 type；月度工具是 TIME_LIMIT,unit=5,number=1。
percentage 是已用百分比（0–100），nextResetTime 是毫秒；缺失 / 无限哨兵不当作 0。
本机已有 monitor 权限的凭据可由 ZCODE_USAGE_API_KEY 指定，供应商可由
ZCODE_USAGE_PROVIDER=bigmodel|zai 选择。不为了采集生成新密钥；OAuth 本身不保证
monitor 权限，付费接口未返回额度时显示未知。团队范围不冒用个人付费数据；团队、
Server MCP 独立额度和钱包余额尚不支持。付费套餐名只取官方 productName；
空付费列表不能证明没有体验或卡券权益，两套账本分别查询。

模型等值采用 [Z.ai 官方美元原价](https://docs.z.ai/guides/overview/pricing)，
GLM-5.3 / 5.2 / 5.1 的输入 / 缓存读 / 输出为 1.4 / 0.26 / 4.4 美元每百万 Token；
5.3-Flash 为 0.15 / 0.03 / 0.50，5.3-FlashX 为 0.37 / 0.075 / 1.25。
支持精确模型 ID，未知后缀和含未知写缓存费率的请求显示未计价。
目录每日 / 手动刷新，失败保留已有价表。官方 API 费用以美元保存，支持跨渠道比较。
实际账单与额度等效金额保持未知。

矩阵核验：统一历史 / 单源启动、总览与来源状态、模型三档 / 全部来源环图、趋势、
请求搜索 / 分页 / CSV / JSON、小票 Worker / PNG、价目、额度历史、告警、独立池 /
额度球、托盘与原生任务栏、后台文件监听、缓存启动、隐私和合成演示均有接入点。
无真实美元容量不合入总池；没有周期起点不画匀速参考线、不推算耗尽时间。
任务栏支持最多六行，ZCode 缺额度显示未知，深浅色六行渲染已检查。
未知 ZCode 水位不会自动切到其他渠道。npm run test:zcode-ui 使用合成付费三窗口样本，
样张在 out/zcode-ui；npm run test:taskbar-native 的六行样张在
out/native/taskbar-zcode-themes.png。

体验与 Token 卡补齐：上次读取的是 BigModel / Z.ai 付费 Coding Plan 账本，不能用其
空列表判断 ZCode 免费权益；独立余额接口还要求官方客户端已有的 X-Device-Mid，
遗漏时返回 HTTP 400 / code 3001。复用 v2/telemetry-state.json 中已有设备标识，
安装版本从本机 app.asar 的 package.json 读取，Electron 内使用 original-fs 绕过
虚拟目录；主进程与数据 Worker 均有合成运行时回归（npm run test:zcode-runtime）。调用固定官方 GET
https://zcode.z.ai/api/v1/zcode-plan/billing/balance?app_version=<实际安装版本>。
使用现有 zcodejwttoken，sub / user_id 必须与当前 OAuth 账号匹配。设备标识只发给
官方源，不进入事件、缓存或前端；无标识时提示先启动官方客户端，不伪造设备。
仅用 GET，不自动领取、激活卡券，不申请新密钥、不刷新或改写登录态。

已领取的体验套餐和活动卡在 plans / balances 中，按 user_plan_id + plan_id 严格
关联套餐实例，再匹配 entitlement_id；桶的标识只存哈希，避免两个同名赠送实例或
同模型的每日 / 一次性权益互相覆盖。各模型保留 total_units、used_units、
remaining_units、available_units、明确存在的 reserved_units；单位必须是 token，
缺字段 / 无限哨兵显示未知。remaining 含预占，available 是当前可用，两者分别展示，
不以差值猜测缺失的 reserved。0% / 100% 是实际边界，0/0 容量保持未知。
period=daily 与 one_time 分别标注每日刷新 / 一次性到期；时间只取服务端本桶
period_start / period_end / expires_at 与套餐结束时间，不硬编码活动截止日期或额度。
未生效、已过期的桶不作为当前可用额度，不告警为已耗尽，也不混入总美元等值池。
未领取的活动 preview 只代表活动配置，不能作为账号可用余额；本次只接入已领取权益。

每个桶可用于总览、独立池、额度球和水位历史；动态池描述与当前绝对 Token 量按账号
缓存在同一 SQLite，水位历史保存真实百分比与周期，不反推此前未保存的绝对 Token。
日额度刷新与一次性到期不混为同一循环；换账号、换设备或不同实例不混用缓存。
付费 / 免费查询独立退化，失败分支保留原采样时间，不把回放写成新点。
任务栏在无有效付费窗口时，以可显示的同模型 Token 桶汇总剩余和容量。已确认免费的体验和活动卡不计入任务栏，
来源未确认的卡仍保留。旧版额度行至多取两组，
不跨模型相加、缺任一必要量则保持未知；美元容量仍未知，时间参考线和预测不编造。

实现依据：[官方余额 schema](https://github.com/zai-org/ZCode/blob/main/packages/services/src/model-provider/zaiStartPlanBilling.ts)、
[官方客户端来源头](https://github.com/zai-org/ZCode/blob/main/packages/services/src/providers/sourceHeaders.ts)、
[官方多桶展示](https://github.com/zai-org/ZCode/blob/main/packages/ui/src/v4/startPlanQuotaBuckets.ts)。
合成 npm run test:zcode-ui -- --buckets 覆盖四桶、金额 / 到期说明、独立池 / 球、水位
以及迷你 / 全屏，样张在 out/zcode-ui/overview-buckets.png。
本机只读复核已成功读到 ZCode Start Plan 与 ZCode 1024 Dev Day 两项有效权益，
分别提供 GLM-5.3 / GLM-5.3-Flash 两个 Token 桶，共四桶，数值与到期字段完整；
未向模型发起测试任务，也未触发领取。检查只输出能力、权益名称与状态，不暴露身份或金额。


## Antigravity 本机订阅与 API 等值（2026-11-14）

统一口径：请求 Token 乘以官方模型标准 API 原价得到美元等值，不需要获得实收账单。
订阅额度使用官方真实百分比，两者独立；不以模型等值扣减免费额度或推算未知美元容量。

新版 Hub 数据根目录 `~/.gemini/antigravity`。`antigravity-usage.cjs` 只读 conversations 下的
SQLite `gen_metadata` 和 `steps.metadata`，逐字段解析官方 protobuf ModelUsageStats：
input_tokens 已是不含读 / 写缓存的普通输入，cache_read_tokens / cache_write_tokens 单列；
output_tokens 已包含 thinking_output_tokens，思考只作为输出子项保存，不重复相加。
这是 Hub 的规范化计数，不把原始 Google API 含缓存的 promptTokenCount 语义套到它上面。
实际检查的有缓存记录多数 input_tokens 小于 cache_read_tokens，输出与思考 / 回答拆分一致。
proto3 缺省数值按 schema 为零；损坏、溢出、非法拆分不会变成零费用。
不查询 step_payload、标题、工具正文；解析器跳过 system_prompt、message_prompts、工具定义、
prompt_debug_str 和 response_header，不将这些内容或原始 ID 保存到缓存、事件、IPC 或导出。
单条 gen_metadata 及其内层模型元数据支持到 32 MiB，跳过内嵌的大字段。步骤和计量子消息仍限 4 MiB。
超限或损坏时保留可读记录并报告扫描不完整，不推进失败文件的检查点。升级后自动重读此前失败的文件，
按原请求时间和响应标识补录，已有请求不会重复计数。

请求时间取关联 step 的 created_at，须存在 completed_at 或 finished_generating_at 才导入，
不把文件 mtime 或采样时间作为请求发生时间。读取 actual response_model_full / response_model，
不用会话最后选择覆盖历史请求。没有实际模型保留 unknown；不同模型的重试缺少实际型号时
保持未知，不套用最终模型。retry_infos 包含成功的最后一次尝试：逐尝试导入，并按响应 ID
去除顶层 usage 的重复副本。响应 ID 优先，其次 trace ID，再次执行 ID + generator 索引 +
尝试索引，全部只保存 SHA-256；没有可靠标识则不猜。真正重试保留，工具拆分和 fork 继承
按稳定 ID 去重。多尝试独立计数有合成回归，真实样本目前每次仅一份 attempt。
按用户确认，Antigravity 的 Gemini 请求记录为非 Fast，速度证据标为 `user-confirmed`。
其他模型仍按请求保存的明确 fast / standard / default 识别速度，未知速度按普通价计等值。
effort 缺少可核验证据时保持未知。

目录、DB 与 WAL 签名支持持久化增量检查点，刷新和重启不重复导入；签名变化重读元数据，
允许同 ID 的计数修正。先导入事件再提交检查点，失败保留已入库历史；原文件消失不删除历史。
支持 ANTIGRAVITY_HOME / ANTIGRAVITY_CONVERSATIONS_DIR 指定本机原目录，只读扫描无需客户端在线。
事件不回填为当前登录账号的历史，旧账号请求不会被冒充当前账号消费；额度另按账号隔离。

`antigravity-pricing.cjs` 注册独立精确模型目录，未知后缀不裁剪套价。当前本机使用的
Gemini 4 Hydrogen 采用 Google Global Standard：输入 $1.50、读缓存 $0.075、输出（含思考）
$7.50 / 百万 Token，不采用 Priority 的 $2.70 / $0.135 / $13.50。
[Gemini Helium](https://aistudio.google.com/docs/pricing#gemini-helium) 单独计价，每百万 Token 的输入、读缓存、输出（含思考）
分别为 $1.50 / $0.075 / $7.50。本机 agy 1.6.0 的 Hub 返回 `gemini-4-helium`，[agy CLI](https://antigravity.google/docs/models/#gemini-helium)
使用 `gemini-helium`。两种写法和明确的 low / medium / high / xhigh 后缀共用 Helium 价目。
请求和 JSON 保留原型号。图表和小票按 Gemini Helium 汇总，缺少档位时保持未知。
升级时离线补算未计价记录，保留已锁定费用。额度沿用官方 Gemini Models 共享组。
Gemini 4 Neon 同样采用 Global Standard，每百万 Token 的输入、读缓存、输出价格为
$3.00 / $0.15 / $15.00，适用于所有上下文长度。2027-01-12 起 Google 单列写缓存价，
Neon 为 $3.75，Helium 和 Hydrogen 各为 $1.875。在此之前按普通输入计缓存创建，缓存存储时长未知。
按用户确认的归类，`gemini-pro-orchestrator-neon`、`gemini-pro-orchestrator`、
`gemini-pro-orchestrator-argon` 分别归到 Gemini 4 Neon、Carbon、Argon，
`gemini-flash-worker-agy` 与 `gemini-4-hydrogen-tiered-*` 归到 Gemini 4 Hydrogen，`gemini-3.8-flash-tiered` 归到
Gemini 3.8 Flash。升级先备份历史库，再改归类与速度，
补算相应请求的标准 API 等值。请求键和 Token 计数保留。
`gemini-4-neon-b` 保留原请求型号以便请求明细页如实显示 Gemini 4 Neon B，其余汇总、图表、小票与计价按 Gemini 4 Neon 合并与折算。
Carbon / Argon 采用标准原价 $4 / $0.20 / $20，
保留模型原价。3.7 Flash 也保留完整标准原价。3.8 Flash 使用 Google 公布的 Standard API 付费价。
每百万 Token 输入、读缓存、输出在 2026-12-31 前（含当天）为 $0.75 / $0.075 / $3.75，
从 2027-01-01 起为 $1.50 / $0.15 / $7.50。
Gemini 3.1 Pro Preview 以含缓存的总输入 200k 为长上下文边界；Claude 复用已核验官方模型
目录，精确 dotted ID 别名只在计价时规范化，避免价目表重复卡片。
Hub 返回的 `claude-opus-5-5-medium` 按 `claude-opus-5-5` 计 API 等值，保留原请求型号。
每百万 Token 的标准输入、读缓存及输出（含思考）分别为 $4、$0.20 和 $20。
刷新时按同一映射补算之前未计价的记录。
Claude 缓存写入 TTL 未记录且写入量非零时不猜 5 分钟 / 1 小时价格，整笔保持未计价。
首次事件锁定价格快照；补充价格只填未计价事件，不改已有历史费用。
Google 目录每天 / 手动刷新，只解析第一个 Standard / Global 表，失败保留已核验内置价。
本机直连公开 Google 价页曾失败，内置价已通过官方网页核验，未调整代理或证书。
依据：[Google Cloud 模型原价](https://cloud.google.com/model-garden/pricing)、
[Gemini 4 Neon 官方 API 价目](https://aistudio.google.com/docs/pricing#gemini-4-neon)、
[Gemini 3.8 Flash 官方 API 价目](https://aistudio.google.com/docs/pricing#gemini-3.8-flash)、
[Antigravity 的 Orchestrator 模型分工](https://antigravity.google/docs/models/#orchestrator)、
[Hydrogen 模型与缓存说明](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/4-hydrogen)、
[Anthropic 官方原价](https://platform.claude.com/docs/en/about-claude/pricing)。

额度继续只读发现 daemon/hub_*.json，以文件内 PID 核验官方安装路径
resources/bin/language_server.exe 与监听端口所有权。只对 127.0.0.1 发
POST /exa.language_server_pb.LanguageServerService/GetUserStatus 读取身份 / 套餐，
POST /exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary 读取官方共享额度，
两者正文均仅为 {}；都是状态 RPC，不发送模型任务。5 秒期限、2 MiB 响应上限、每分钟最多查询一次，
选最新有效官方进程后不回退旧实例。CSRF 仅在采集器内存与本地官方进程间传递。
不启动代理或监听，不修改代理 / 证书 / hosts，不提取或刷新 Google OAuth。
套餐名来自 planInfo.planName；remainingFraction 明确 0 / 1 都有效；缺失与越界为未知。
resetTime 只取实际返回时间，过期即未知。采集记录的周期起点仍为未知。分组只取官方 groups.displayName，
窗口只取 buckets.window（weekly / 5h），池身份由 bucketId + window 哈希决定，不按模型名、
百分比或重置时间猜共池。不同 bucket 即使读数相同仍分开；相同 bucket 的冲突读数显示未知。
实际返回三个组、五个窗口：Gemini Models（周 / 5h）、Claude and GPT models（周 / 5h）、
Gemini 4 Argon（只有周）。未返回 Argon 5h，不补造。groups 外的官方 buckets 也按真实 ID 接入。
没有分组摘要时显示未知 / 同账号旧分组采样，绝不回退旧 clientModelConfigs[].quotaInfo。

水位历史用非零已用百分比与官方重置时间建立 Antigravity 周期。满额时 Hub 返回的滚动
预告合为一个「满额待使用」。提前结束需要观察到持续满额或随后出现不同的有效窗口。
有首次用量前的满额读数时，以真实采样时间标出。缺少该读数的周期标注「首个采样」。
原始采样照常保留。金额和模型条按所选 Antigravity 模型组汇总同期本机官方 API 等值。
Gemini Models 统计 Gemini 模型，三方池统计 Claude、GPT 等其余可识别模型，独立 Argon 池只统计 Argon。
模型未知时不归入任一组。
Antigravity 理论总额度按该模型组同期本机已计价 API 等值除以末次官方已用比例估算，两者均须大于 0。
估算受本机记录覆盖和账号归属影响，官方美元容量仍未知。Devin、Kimi Code 和 ZCode 的周期本机
API 消耗缺少同一池的模型组映射，理论额度保持未知。ZCode 的月度工具和单张 Token 卡按其独立计量展示。

此前逐模型额度口径有误，已停用。新增 official-groups-v1 缓存 schema 与 antigravity-quota-
池前缀，使旧逐模型订阅缓存 / 启动快照失效；旧额度历史不删除、不投射到新共享池，旧池定义
不再出现在水位选择器，已选择旧球的用户会看到需要重选官方共享组的提示。
缓存绑定本机登录标记、scope 与 Hub
会话指纹，登录 / 会话变化和进行中的切换不回放旧数据；失败保留原采样时间，不造新点。
支持 ANTIGRAVITY_APP_DATA / ANTIGRAVITY_BINARY 指定实际本机目录及官方安装文件，不能指定 URL。

矩阵：单源启动、总览 Token 与等值、全部 / 单源汇总、最近请求、53 周日历、三档模型统计、
模型环图、默认 / 自定义趋势、请求搜索 / 分页、完整 CSV / JSON、小票 / 高清 PNG Worker、
官方价目、额度历史 / 水位、独立池 / 球、托盘 / 任务栏额度环、来源设置 / 套餐 / 隐私、
后台 DB / WAL / 登录变化监听和启动缓存都已接通统一历史。无美元容量不合入美元总池；
水位页缺少周期起点时不画匀速线，耗尽预测仍需可靠起点。任务栏按官方共享组显示额度环，
用有效的官方重置时间向前倒推 5 小时或一周，标出匀速应余，悬停标注为约数。
缺少有效重置时间或窗口类型未知时，省略该窗口的匀速标记。旧 IDE / 云端请求、实际付款账单、AI credits 完整账本
未接入，不冒充已支持；官方 credits / Google One 活动页存在，但与 API 等值不是同一口径。

极简额度视图和用量池按官方模型组合显周和 5 小时窗口。青绿色代表同时在两个窗口内的当前可用额度，
从额度环的底端开始，在用量池中画为先消耗的底层。蓝紫色代表周内仍有余额、需等 5 小时重置的部分，
在用量池中画为上层。分层沿用 Codex 双窗口的视觉比例，两个窗口的官方剩余百分比分别列出。
任一窗口未知时用灰色标出已取得的读数，分层等待同步。水位历史及重置列表按窗口显示。

验证：npm test；npm run preview + 设置 G 盘 WIDGET_TEST_OUTPUT 后 npm run test:antigravity-ui，
合成检查覆盖 Token / API 等值、模型列表 / 环图、趋势、请求、价目、额度环 / 水位 / 独立池 /
球、迷你 / 全屏和小票 PNG；输出均在 G 盘诊断目录。真实扫描仅输出请求数量、模型与能力，
不输出身份、Token 数值或个人金额，不发起模型任务、不使用 Computer Use。

分组修正验证：单元回归覆盖三组五窗口、同数值不误合并、相同 ID 去重 / 冲突、未知窗口、
0 / 100%、过期 / 停用、切号及旧缓存升级保留历史。合成界面覆盖三组标题和 2 / 2 / 1 个环、
五个独立池、水位、旧球选择提示、Token / API 等值和小票 PNG，任务栏仍保留六行上限。
本机只读确认返回的组名、窗口种类和数量与用户截图一致；未通过 Computer Use 操作桌面。

Gemini Desktop 的浏览器额度同步和界面入口已停用。旧采样保留在 SQLite 中，额度球和水位页
保存的旧池选择恢复为默认值。Antigravity 的 Gemini Models 组继续使用 Hub 返回的共享额度。
