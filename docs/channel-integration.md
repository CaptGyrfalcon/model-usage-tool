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
| 模型原价 / API 等值 | 模型统计、环状图、费用趋势、小票 | Token × 官方模型原价，保存价格快照；缺少请求标价时仍可按官方原价计算 |
| 实際账单 | 实收展示、余额、对账 | 明确来自账单的金额、原币、时间粒度、来源；不能拿订阅费或充值代替消费 |
| 订阅额度消耗 | 百分比、水位、额度球、耗尽预测、任务栏 | 优先使用服务端实际百分比 / 余额；免费或优惠请求按实际消耗，不能用原价等值扣减 |

免费活动：模型原价等值保持非零；实际额度在免费期间为零消耗。优惠结束后跟随
服务端实际数据，不靠在客户端硬编码一个截止日期切换水位。若确有逐请求实收或
额度费用证据，再保存相应字段；没有证据则保持未知。官方没有单列的缓存写入价格
如需估算，应标明采用的假设，不能冒充官方缓存写入费率。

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
- 价格由 `pricing.cjs` 处理，事件首次记录的价格快照锁定。新增未计价模型可补算；
  更改已锁定历史价格必须专门设计迁移、备份和回归，不能顺手整库重算。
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
| 汇总与最近请求 | `lib.cjs` 的 `combined`, `sources`, `lastEventFromHistory` | 新事件计入总量且只计一次，单源及全部总数一致，来源名称正确 |
| 模型笼统 / 速度 / 精确统计 | `lib.cjs` 的 `buildModelUsage`, `getModelUsage`, `sourceView`, `buildModelBreakdowns` | 各范围、来源过滤、模型 / effort 展示及三档分组保持总量 |
| 模型页来源切换与排行 | `index.html` 的 `.logo-switch`（模型、趋势、请求、价目四页共用，样式在 `renderer/views.css`）、`OVERVIEW_BRAND_ICONS`、`brand-icons.js`；`renderer/app.js` 的 `renderModels` / `modelRowHtml`；`renderer/models.css` | 来源按钮只用品牌标志（选中项展开名称，全屏常显），`title` / `aria-label` 写全名；模型行显示供应商标志、总 Token、美元等效（不可计价显示“未计价”，不能写 $0）和输入 / 写缓存 / 读缓存 / 输出构成条；展开明细刷新后保持 |
| 模型环状图 | `renderer/app.js`, `usage-charts.js`, `model-display.js` | 总 / 有效 Token、美元等值都支持；未计价不能当免费、未知速度保留证据；“全部”须包含新来源 |
| Token / 费用趋势 | `lib.cjs` 的 `getTrendUsage`, `buildTrendSeries`, `trendBundle`; `renderer/app.js` 的 `renderTrends`; `index.html` 趋势页 `.logo-switch`; `renderer/views.css` | 默认 / 自定义范围和来源过滤（品牌标志按钮），输入 / 缓存 / 输出及速度 / 模型拆分一致；合计 / 峰值 / 平均只按已开始的时段计算 |
| 请求明细与搜索 | `history.cjs`, `renderer/app.js` 的 `renderEvents`, `index.html` 的 `#eventSourceSwitch`; `renderer/views.css` | 来源标志按钮、模型 / effort 搜索、按本地日期分组、模型标志与四段构成条、分页、原单位 / 估算 / 官方汇总标签 |
| 完整 CSV / JSON 导出 | `main.cjs` 的来源白名单, `event-export.cjs`, `history.cjs` | 当前来源和搜索条件；全部记录、快照一致、CSV 公式防护、失败保留原文件 |
| 日 / 周 / 月 / 年账单小票与 PNG | `receipt.cjs`, `receipt-model.js`, `receipt.js`, `receipt-render-task.js`, `receipt-worker.js`, `brand-icons.js`, `index.html` | 来源白名单 / 选择器、来源与模型图标（Devin 使用官网符号）、分组 / 排序、Token / 费用合计、未计价提示、PNG 保存；CPU 绘制与高清 PNG 编码均在可取消 Worker 中执行，界面只接收有尺寸上限的预览，选项变化立即取消旧任务，仅展示最新结果 |
| 官方价目表与手动 / 自动刷新 | `pricing.cjs`, `pricing-table.cjs`, `lib.cjs`, `renderer/app.js` 的 `renderPricing`, `index.html` 的 `#pricingSourceSwitch` | 新来源目录（品牌标志按钮）、精确模型别名、原价 / 实收分开、更新失败保留价格、日期与来源；模型后缀不能错误映射；同模型档位合并为一张卡片，未知费率显示 “—” |
| 额度水位与历史周期 | `history.cjs`, `quota-timeline.cjs` 的 `QUOTA_POOLS`（`source` 决定池标签的品牌标志）, `lib.getQuotaTimeline`, `app.liveQuotaPoints`, `renderLevels` | 注册周期池，保存真实点、账户隔离、过期 / 提前重置、原采样时间；参考线起点推算需标明；“匀速应剩”仅在有周期参考时显示，否则为 “—”；余额池显示已采样净变化而非百分比 |
| 余额趋势（若是 API 钱包） | `balance-timeline.cjs`, `lib.getQuotaTimeline` | 币种和账号隔离，充值 / 赠送 / 消费标签；余额变化不冒充本机消费 |
| 耗尽预测和额度告警 | `quota-insights.cjs`, `main.cjs`, `renderer/app.js` | 用实际额度与周期；数据缺失或旧窗口无可靠预测，估计必须明确说明 |
| 极简额度球 / 速度模式 | `app.quotaPools`, `orbPools`, `selectedQuotaPool`, `renderOrb` | 新池可选择，百分比 / 未知速度 / 重置时间正确，不掉回其他来源 |
| 独立用量池 / 总用量池 | `app.usagePools`, `liquid-pool.js`, `renderUsagePoolGallery` | 独立池可见；未知美元容量不与美元池强行相加，提供解释；日 / 周窗口不冒充 5h |
| 托盘提示和原生任务栏 | `main.cjs` 的托盘提示, `taskbar-meters.cjs`, `taskbar-native.cs` | 新渠道实际百分比可见；过期为未知，缺少美元容量不伪造金额；检查宿主行数与布局限制 |
| 设置、来源状态与身份展示 | `lib.DEFAULT_SETTINGS`, `renderer/app.js`, `index.html` | 所有来源选择器、源数量、套餐行、同步详情 / 时间、隐私模式；不打印密钥 |
| 后台刷新和文件监听 | `main.cjs`, `data-worker.cjs` | 窗口隐藏时仍采样；SQLite WAL / 登录变化可刷新；网络请求不过度重复 |
| 演示、文档、回归 | `renderer/preview.js`, `test/`, `README.md`, 本文件 | 合成演示含新源，加入能力表和实际限制；测试不依赖个人账号或真实日志 |

遇到“该渠道不提供此数据”也要完成接入判断：相应 UI 提示未知，文档写明证据和
原因，最终交付说明限制。不得编造美元池容量、逐请求实收、日内历史或云端 Token。

## 当前渠道能力（2026-10-23）

| 来源 | 请求来源 | 展示费用 | 额度 / 余额 | 主要限制 |
|---|---|---|---|---|
| Cursor 旧订阅 | 原官方账单接口事件 | 模型等值 / 原事件金额 | 月度两个服务端额度池，保留原配置容量口径 | 接口非公开；Auto 路由和速度可能未知；当前采样与缓存按账号隔离 |
| Cursor X 通用订阅 | 新 dashboard v2 账单事件，只采集 product=cursor；本地实时参数采样补充档位 | 官方模型原价等值 / 独立的 contracted 实际计费 | 百分比与周重置取服务端；按用户选择主金额显示由 Included Cursor 模型等值反推的周总额 / 剩余 | 反推是假设共享消耗由已采集 Cursor 用量解释的估算；原始账本独立保留，不替代真实水位；有效等值容量可合入等值总池；未知速度仍按已有规则计价并注明 |
| Codex | 本机会话及归档、主动额度查询 | 用户指定假设价 | 服务端周 / 5h，加指定套餐美元口径 | 自定义假设不是官方实收；月度推算规则仅用于 Codex |
| Claude Code | 本地 JSONL | Anthropic 标价 | 桌面版账号采样及拟合 | 重置时间与美元容量为推算；任务栏暂未显示 Claude |
| DeepSeek Harness | 本地日志 + 已核验官方日账单 | 官方实收汇率换算或明确估算 | CNY / USD 账户余额 | 不参与订阅百分比；日汇总不拆成逐对话实收 |
| Kimi Code | 新版桌面端 wire 1.5 最终请求元数据 / 旧 Python CLI StatusUpdate | K3.1 Pro / Highspeed、K3、K2.7 Code / HighSpeed、K2.6 官方 API 原价等值；K2.8 Preview、未知 TTL / 费率 / 思考路由保持未计价；实收未知 | 本机 OAuth 查询官方服务端 5h / 周 / 月度总额 / 月度 Code；按账号隔离 | 本机登录后已核验 5h / 月度总额 / 月度 Code，未返回周限额；套餐名、美元容量与 booster 钱包未接入；旧日志未记录的模型保持未知 |
| Devin | CLI `sessions.db` 中请求元数据 | 模型官方原价等值；SWE-2 原价，不使用活动零价格 | CLI 登录态查询服务端每日 / 每周百分比与重置时间 | Token 只含本机 CLI；未接入 Desktop / Cloud 请求日志；未知美元容量不合入总美元池 |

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
| Codex | 持久化 JSONL 完整行字节位置、模型 / 档位上下文、额度原观测和 SQLite 日志游标 | 目录仍需枚举；替换 / 截断 / 改写的文件或日志库会安全重读 |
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

周水位使用服务端额度账本 usedCents/budgetCents；它是共享订阅消耗口径，不能称为
本机 API 等值或银行卡实收。按用户于 2026-10-14 的选择，显示金额另用
`cursorModels.equivalentQuota`：本周期、当前账号的 Included Cursor Models 请求
按原官方价格快照累计等值，再除以服务端已用比例，得到条件等效容量；剩余为
条件容量减该等值。Fast 使用已确认档位，未知速度沿用普通价并给出数量提示。
服务端账本仍保存在 `quotaEstimate`，不改事件价格、实际账单或既有额度采样。
总览、独立池、总池和原生任务栏使用等效金额，加“反推”“≈”或估算说明；
百分比、重置、告警、预测与水位图仍使用服务端真实值，旧订阅显示不改。
0%、无可用样本、未计价、未知 / 过期窗口不反推容量；不拿服务端账本金额填空。
新账单采集同时检测当前周可见的其它产品 Included 用量，只保留布尔标记，不存
其它产品请求；已发现其它共享产品时容量保持未知。模型构成、速度、其它设备及
结算延迟均可能影响反推，不能视为官方固定美元容量。金额失败回放只采用同账号、
同周起止的上次成功估算，保留原 sampledAt、注明滞后；提前重置不会借旧容量。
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
月汇总来自 monthlyUsage，钱包余额尚未接入。原周账本与模型等值采用不同口径；
总美元等值池只纳入有有效反推等值容量的 X 周池，未知容量及原账本金额均排除。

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
官方未单列写缓存价，展示估算采用普通输入价并明确标注。原价自动更新只解析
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
Code K3 关闭思考会路由 K2.8，故 Code K3 / K3.1 仅在逐请求 effort 明确时计价。
[缓存文档](https://platform.kimi.ai/docs/guide/context-caching) 明确 K3 5min / 1h 分档，
K2 系列没有单独写缓存。请求只有总写缓存而无 TTL 拆分时保留未计价，不猜默认 TTL。
`cacheWrite1h=0` 必须是明确证据；K3.1 正数 1h 写缓存仍未计价，目录未知值显示 “—”。

`kimi-for-coding` 当前文档对应 K2.8 Preview；本次中文 / 英文官网、开放平台完整价格表
和 Code 文档均未找到它的独立官方 Token 单价，继续未计价，不使用第三方转售价格。
K2.5、K2 旧版和 Moonshot v1 已列为停用，不借当前版本价格补算旧请求。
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
未能关联时保持模型未知；直接包含真实模型的旧元数据仍兼容。
只导入 assistant 最终记录；不叠加 streaming 事件，不读取 context 汇总作为第二份用量。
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
无起点时不画匀速线或给耗尽预测。任务栏显示 5h / 周，月度在总览、历史与独立池中查看。
原生宿主支持五行，已检查深浅色五行样张。服务端套餐名没有可核验证据，显示套餐未知。
模型原价等值接入见上文；未知模型不借用 Cursor 价目、不将未计价当作免费，也不按
Token 等值反扣服务端额度；总美元池排除该源。booster 钱包尚未接入。

鉴权只读 `%USERPROFILE%\.kimi-code/credentials/kimi-code.json` 的现存 access token，
仅访问固定官方 HTTPS `https://api.kimi.com/coding/v1/usages`，15 秒超时且禁止重定向。
不会刷新 / 改写 OAuth 凭据，避免与官方客户端的刷新轮换竞态；401 / 403 提示在官方
客户端登录。缓存一分钟，错误退避一分钟；仅白名单额度入缓存，原采样时间不变。
JWT 按 issuer / sub 哈希隔离，opaque token 则按 token 哈希失效；轮换可能产生独立历史
是保守限制。主快照缓存、当前额度历史及进行中切号均隔离，不输出账号、凭据或正文。

功能矩阵：主快照和单源启动、总览卡片 / 四窗口环、统一历史 / 汇总 / 最近请求、
模型三档 / 环图 / 趋势、请求搜索 / 导出、小票 Worker / PNG、官方价目与未计价说明、历史水位 /
周期 / 预测、额度球 / 独立池 / 总池排除、托盘 / 原生任务栏、状态 / 隐私、后台刷新 /
凭据及会话监听、启动缓存 / 扫描签名、合成预览均已接入。官方未提供的数据按上述限制处理。

真实只读检查：用户重新登录后，官方查询成功返回 5h / 月度总额度 / 月度 Code，
当前账号未返回周限额，重启后的挂件快照已核验这三个有效窗口。已产生本机会话 wire。
后续用户发起的两条真实请求已核验 Token，分别对应 `kimi-for-coding` 和 `k3-256k`，
二者 effort 均为 max；请求后的设置切换不会回填到先前调用。
首次费用接入只计价 `k3-256k`；重新核实中文官网后也支持 `k3.1-pro`，
`kimi-for-coding` 继续未计价。旧请求与 Token 保留，已计价行有独立的持久化
官方价格快照，总览 / 模型汇总与库内金额一致，实收和额度等值字段仍为空。
自动测试只用合成凭据和日志，`test/kimi*.test.cjs` 覆盖两种协议、重复 / fork /
重试 / 模型切换 / 缓存 / 过期 / 切号 / 全链路汇总与导出；`npm run test:kimi-ui`
覆盖所有页面来源、四环、月度无匀速线、迷你 / 全屏、额度球 / 独立池及小票。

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
