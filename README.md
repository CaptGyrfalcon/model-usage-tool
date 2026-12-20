# AI 用量挂件（Cursor + Codex + Claude Code + DeepSeek Harness + Devin + Kimi Code + ZCode）

> **非官方 / Unofficial.** 本项目与 Cursor、Anysphere、OpenAI 均无隶属关系，也不是它们的官方产品。程序会读取本机 Cursor 登录态并调用未公开文档的账单接口，同时解析本机 Codex 与 Claude Code 会话文件。接口随时可能失效；使用本工具可能违反相关服务条款，账号存在被限制的风险。请自行判断后再使用。
>
> Windows widget licensed under [MIT + NO CLAUDE (MITNC-1.0)](LICENSE). Not affiliated with Cursor or OpenAI. It reads local session tokens and undocumented billing APIs. Use at your own risk.
>
> **AI 辅助开发。** 本项目绝大部分代码由 AI agent 生成或辅助完成，并经人工审阅与调整。

一个常驻 Windows 通知区域的 Cursor / Codex 用量小工具。窗口不会占用任务栏位置，点右上角 `×` 只会隐藏；单击通知区域三柱图标可再次显示，右键图标可完全退出。

## 系统要求

- Windows 10 / 11 x64（目前不支持 macOS / Linux）
- [Node.js 22](https://nodejs.org/) 或更高（`node:sqlite`）
- 本机已登录 [Cursor](https://cursor.com)；Codex / Claude Code 用量需要本机有过对应会话

## 启动

双击 `start-widget.bat` 或 `启动挂件.bat`，或在终端运行：

```bash
npm install
npm start
```

请先在 Cursor 中保持登录。Codex 只要在本机使用过即可自动发现。

## 隐私与数据

- **Cursor**：读取本机 `state.vscdb` 中的登录态，调用账单相关接口。刷新后的 access token 可能写入 `%APPDATA%\cursor-usage-widget\session.json`。
- **Codex**：解析 `.codex/sessions` 与 `.codex/archived_sessions` 中的 token 计数、模型、effort 与额度窗口；不读取或保存对话正文。
- **Claude Code**：与 ccusage 相同，只读本机 `~/.claude/projects` 与 `~/.config/claude/projects`（或 `CLAUDE_CONFIG_DIR` 中逗号分隔的目录）下的会话 JSONL，含子代理记录；不使用登录凭据，也不访问任何接口。
- **DeepSeek Harness**：只读本机 `.dsh/sessions` 中的 Token 元数据，以及 `.dsh/.credentials.yaml` 中的余额查询凭据。API Key 或账号登录凭据仅在后台用于请求 DeepSeek 官方余额接口，不写入本工具设置、不传给界面，不保存对话正文。
- **Devin**：只读本机 CLI 登录配置与 `sessions.db` 的请求元数据，查询官方服务的账号每日 / 每周额度。不读取对话正文，不修改 Devin 原文件，密钥与原响应不传给界面或保存到缓存。
- **ZCode**：只读 `.zcode/cli/db/db.sqlite` 的 `model_usage` 表和 `.zcode/v2/credentials.json` 中的现有登录态，支持客户端 `enc:v1` 加密格式。不创建 API Key、不续期或改写登录文件；不读取正文。模型统计、趋势、请求、导出、小票和总览共用历史库。GLM 费用用 Z.ai 官方美元费率计算，型号或写缓存费率未知的请求显示未计价。
- **本地历史**：事件去重后写入 `%APPDATA%\cursor-usage-widget\usage-history.sqlite`，不会主动删除。
- **网络**：请求 Cursor / OpenAI / Anthropic / DeepSeek 的官方接口与价目表；DeepSeek 美元换算另查询 Frankfurter 的 ECB 历史汇率，仅发送日期和币种，不发送凭据或用量。
- 界面可开隐私模式，只把邮箱显示成 `****`，套餐名称仍会显示。删除 `%APPDATA%\cursor-usage-widget` 即可清除本应用保存的数据。

漏洞报告方式见 [SECURITY.md](SECURITY.md)。请勿在 Issue 里粘贴 token 或账单截图。

ZCode 默认自动发现本机数据；支持 `ZCODE_HOME`、客户端原生 `ZCODE_DATA_BASE_DIR`、
`ZCODE_SESSIONS_DB`、`ZCODE_USAGE_CREDENTIALS_FILE`。已有专用只读用量凭据时可通过
`ZCODE_USAGE_API_KEY` 及 `ZCODE_USAGE_PROVIDER=bigmodel|zai` 指定，不需要为了本工具创建密钥。
个人 Coding Plan 的 5h / 周 / 月度工具额度仅采用服务端明确百分比和重置时间；
OAuth 登录可能没有 monitor 查询权限，此时付费额度保持未知。体验套餐与已领取的
Token 卡（包含 1024 Dev Day）通过 ZCode 独立账本读取，按权益实例及模型展示总量、
剩余量、当前可用量和到期时间；每日与一次性额度分别显示。复用本机已有设备标识
及安装版本，仅用于官方只读查询，不保存在缓存或前端。团队、Server MCP 和钱包余额
尚不支持。实际账单、美元容量未知，不按 Token 等值反扣额度，
也不画匀速参考线或给耗尽预测。完整依据及限制见[渠道接入指南](docs/channel-integration.md#zcode-实现依据2026-10-24)。
合成界面检查：`npm run preview`、`npm run test:zcode-ui`；体验与卡券场景用
`npm run test:zcode-ui -- --buckets`。

## 数据来源

- **DeepSeek Harness**：参考[官方 Token 累计实现](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/llm/token-meter/src/usage-projection.ts)，读取 `assistant/message`、`assistant/attempt` 的最终 usage（含流式 usage），输入、读缓存、写缓存、输出分别累计；同一步的重复结算替换、重试另计。分叉继承的历史不重复计入。每个会话只扫描最新格式代际；支持普通 JSONL 和 Zstandard 压缩，未完成的尾帧等待下次刷新。无法读取的会话保留历史，并提示错误。
- **DeepSeek 余额**：API Key 调用 `https://api.deepseek.com/user/balance`；账号登录沿用[Harness 官方钱包查询](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/credentials/deepseek-account-platform/src/details.ts)，调用 `https://platform.deepseek.com/api/v0/users/get_user_summary`，分别显示充值与赠送余额。失败保留最近成功余额及原采样时间，不写入虚假的零余额。余额按凭据指纹与 CNY / USD 隔离；更换凭据会开始一条独立历史，不混合不同账号或币种。

### DeepSeek Harness 接入

默认自动读取 `%USERPROFILE%\.dsh\sessions` 与 `%USERPROFILE%\.dsh\.credentials.yaml`，在 Harness 登录或设置 API Key 后刷新即可。自定义位置可设置 `DSH_HOME`；单独自定义会话目录可设置 `DSH_SESSIONS_DIR`。启动环境中的 `DEEPSEEK_API_KEY` 优先；否则优先读取官方平台账号登录记录，其次读取凭据文件中的 `DEEPSEEK_API_KEY` 和项目 / Harness 目录下 `.env`。只读原文件。

总览显示余额、充值 / 赠送构成、今日与近 30 天 Token。点余额旁的「趋势」，或在水位页选「DeepSeek CNY / USD 余额」，可切换日、周、月、年自然周期和历史周期，周从周一开始。实时余额从首次成功采样开始记录；变化包含充值、赠送及所有设备的账户消费，不能视作本机消费金额。

历史补录使用开放平台用量页的 `GET /api/v0/usage/by_api_key/amount`、`cost`、`usage/export` 和交易页的 `GET /auth-api/v0/users/get_all_invoice`，以官方 Harness 账号 grant 查询，按本地整日边界及显式时区逐月读取。补录前先用 SQLite `VACUUM INTO` 做一致性备份并校验，再在副本演练，最后以事务导入。`scripts/import-deepseek-history.cjs` 默认演练，`--apply` 导入已放在 `work/deepseek-history` 的核对资料，要求存在经哈希验证的备份记录。

平台记录是账户级模型 / API Key 日汇总，保留真实请求次数和 Token，界面明确标注“官方日汇总”；已覆盖历史日期不重复累计本机 Harness 请求，当前未结束的日期继续读取本机日志。只有日消费接口、按充值 / 赠送钱包拆分的导出账单、全部成功充值 / 赠送收入、当前两个钱包及平台累计消费全部对平，才回算已结束日期的每日余额。历史点带 `platform-ledger-daily` 来源，图表注明“官方日账单回算”，不代表当时实时采样或日内扣费时间；未对平、退款或赠送过期调整不猜测回填。重复导入不重复累计，历史点不能覆盖真实采样。

DeepSeek 同时接入模型统计、环状图、Token / 美元趋势、请求明细、小票及 CSV / JSON 导出。官方历史日账单保留实际原币金额，按消费日的 ECB CNY→USD 汇率折算美元；周末、汇率休市或当日尚未公布时使用最近已公布报价，保留消费日、汇率公布日及来源。逐 API Key / 模型 / 日期匹配实际费用，不把日账单分摊成逐对话实收。

Harness 日志只有 Token，没有逐请求实收金额。本机请求按[官方人民币单价](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)估算，再换算美元，明确标为「估算」。价格核验日期为 2026-10-05，区分输入、缓存命中、缓存写入和输出，以及北京时间高峰 / 空闲时段、2026 年中国节假日；未知年份的高峰节假日状态保留费用范围。单价与汇率随首次记录保存，后续 Token 更新沿用同一依据。更早且缺少历史价表的本机记录、未知模型或汇率不可用时保持未计价，原币金额仍保留。DeepSeek 不参与订阅额度百分比、重置倒计时和耗尽预测。

### Devin 接入

本机 Devin CLI 已登录后自动发现 `%APPDATA%\devin\credentials.toml` 与
`%APPDATA%\devin\cli\sessions.db`。支持 `DEVIN_HOME`、`DEVIN_USAGE_CREDENTIALS_FILE`、
`DEVIN_SESSIONS_DB` 自定义路径。复用 CLI 同款 `GetUserStatus` 查询，只读取订阅，
不发起 agent 请求。订阅最多每分钟查询一次，失败保留原采样时间及缓存；更换凭据
会隔离额度历史。窗口过期后显示待更新，不伪造 100%。

支持总览和剩余环、日 / 周水位与周期历史、重置倒计时、耗尽预测、极简额度球、
独立用量池、托盘和任务栏额度条，以及本机请求的模型统计 / 环状图、Token / 费用
趋势、搜索明细、CSV / JSON 导出、日 / 周 / 月 / 年小票及 PNG。任务栏有 Devin
数据时增加第四行，显示日 / 周剩余；没有可靠美元容量时不显示剩余美元。

模型费用与订阅扣费分别计算。[SWE-2 官方原价](https://docs.devin.ai/desktop/models)
为每百万 Token 输入 $3、输出 $15、缓存输入 $0.30；免费期的用量图表仍按原价
显示 API 等值费用。写缓存未单列官方费率，展示估算按输入价处理。额度水位直接
使用服务端实际百分比，免费使用不扣减，恢复收费后自动跟随服务端变化。原价
每日自动检查，也可在价目表手动更新；价格快照锁定，不随活动改写已采集历史。

Token 只包含本机 CLI 数据，按请求 ID 去重工具拆分与 fork 继承，模型使用当次
请求的 `generation_model`；速度没有可靠证据时保留未知。账号额度包含其他设备
与产品。尚未采集 Desktop / Cloud 的逐请求 Token；未知模型单价保留未计价。
美元容量未知时，Devin 日 / 周独立池显示百分比，不混入总美元容量。
参考[官方免费模型额度规则](https://docs.devin.ai/desktop/accounts/quota)。

只读接入检查（仅输出状态和能力，不输出凭据或账单）：`node scripts/check-devin.cjs`。

### Codex 临时调用

挂件在 Codex 刷新时检查本机测速和 CLI 用量。请求明细可以搜索“模型测速”“测速调度”“CLI Hub”“临时 CLI”，CSV 和 JSON 导出也包含调用来源。

- 在默认 Windows 配置下读取 `G:/Codex Workspace/Projects/ModelSpeed` 的 `runs`、`scheduler/jobs` 和 `AgentCLIHub/data/hub.sqlite`（相对于同一 Projects 目录）。可用 `WIDGET_MODEL_SPEED_HOME` 和 `WIDGET_CLI_HUB_DB` 指定位置。使用独立 `CODEX_HOME` 时要显式配置这两项。
- 同时读取 `CODEX_HOME/benchmarks`，默认根目录为 `~/.codex`。测速按独立样本统计，优先使用事件完成时间，缺失时取该轮结束时间。测速质量筛选不会排除已有明确消耗的样本。调度任务按 CLI 回合统计，Hub 按执行尝试统计，可能包含多次模型调用。常规会话已记录的任务不会重复补入。
- 其他临时脚本可以在 `WIDGET_CODEX_EXEC_DIR`（默认 `CODEX_HOME/exec-usage`）下为每次任务建立一个子目录，保存单回合 `codex exec --json` 的 UTF-8 输出为 `events.jsonl`，结束后写 `status.json`，包含实际 `model` 和带时区的 `finished_at`，可选 `reasoning_effort` 与 `service_tier`。原始 CLI 输出可能含正文，请只保存在受控本地目录。挂件只提取用量和必要元数据。没有持久化用量的临时调用无法恢复。
- 补录只影响本地统计，服务端额度和实际账单保持原有口径。未知费率显示未计价。增量扫描间隔至少 15 秒，读取失败保留已有记录。

### Cursor / Codex / Claude

- **Cursor**：读取本机 Cursor 登录态并调用账单页使用的接口，获得当前额度、逐模型事件、Token 与实际计费金额。
- **Cursor X 通用订阅**：从官方服务端读取共享周额度百分比和重置时间，从 dashboard v2 账单读取 Cursor 的 Token 和实收。额度和缓存按账号隔离。独立后台线程按连续的本机参数采样补充 Fast / non-fast 和 effort，证据不完整时保留未知。详见 [接入依据与限制](docs/channel-integration.md#cursor-x-通用订阅实现依据2026-10-14)。
- **Cursor 多账号历史累计**：不需要同时登录。当前登录哪个账号，就采集哪个账号的新请求和额度；两个账号已保存的 Token、模型费用、模型统计、趋势、请求、小票和导出都累计展示，切号不会隐藏另一账号的请求。仅额度水位、本账号计费周期和鉴权缓存分别隔离，不能把旧月度池与新共享周池混算。
- **Codex**：解析本机 `.codex/sessions` 和 `.codex/archived_sessions` 中的 `token_count`、模型、effort 与额度窗口元数据；若会话记录含服务端响应 `service_tier` 则优先持久化，否则回退到 `logs_2.sqlite` / 本地会话设置中的请求 tier。不读取或保存对话正文。
- **Claude Code**：读取 `type: "assistant"` 记录的 `message.usage`（输入、输出、读缓存、5 分钟 / 1 小时写缓存）、模型、`speed`（Fast）与 effort。同一响应会拆成多行并重复同一 usage，按 `message.id + requestId` 去重。费用按 Anthropic 官方标价计算（内置价表，写缓存区分 5 分钟 1.25× 与 1 小时 2×），与 Claude Code 自身 `cost-state` 记录逐位一致；Pro / Max 订阅不按此扣费。Claude Code 每轮还会发出少量不写入会话记录的后台请求，因此比其会话总额低约 1–5%（ccusage 同样如此）。
- **Claude 额度**：使用 Claude Code 状态栏或 Claude 桌面版记录的账号级 5 小时 / 7 天百分比，包含 Cowork、网页和其他设备的消耗。状态栏可返回官方重置时间。桌面版缺少重置时间时，以约数显示可推算的时间。
- **官方价目表**：OpenAI API 与 Cursor 模型价格每天最多自动检查一次，也可在价目表页点击「更新价格」手动更新。
- **Codex GPT-6.1 Sol 等效计价**：按官方 Standard API 普通 2×、Fast 5×；短上下文输入／缓存命中／缓存写入／输出分别为 $4／$0.20／$5／$20，Fast 为 $10／$0.50／$12.50／$50（每百万 tokens）。速度未知按普通；超过 272K 输入沿用官方长上下文比例。启动时先备份 SQLite，再仅重算本模型的历史费用，保留 token 与速度证据。此为用户指定的等效额度假设。升级后 Pro 10×（原 Pro Lite / Pro 5×）每周 $1000，Pro 20× 每周 $2000 且本次不翻倍，Pro 50× 每周 $5000。
- **Codex GPT-6.1 Terra 等效计价**：普通和 Fast 分别按官方 Standard API 的 2.8 倍和 7 倍估算，短上下文输入／缓存命中／缓存写入／输出为 $2.80／$0.14／$3.50／$14，Fast 为 $7／$0.35／$8.75／$35（每百万 tokens）；长上下文沿用原有比例，速度未知按普通。这是用户指定的额度等效假设，不是官方账单。历史 Terra 用量已按新假设重新计算，保留原始 Token 和速度证据。
- **Codex GPT-6.2 Astra / Sol** 的普通档按官方 Standard API 1.4× 算等效费用，Fast 按普通价 2×，速度未知按普通。按北京时间归档，2026-11-18 和 2026-11-19 的 Codex `gpt-6-astra` 请求归为 `gpt-6.2-astra`。升级先备份 SQLite，再补算这两款模型的历史费用，保留 Token、请求键和速度证据。Pro 10× 的周额度按 $1000 折算。
- **本地历史库**：各来源的事件都会规范化、去重后写入 `%APPDATA%\cursor-usage-widget\usage-history.sqlite`。历史事件不主动清理，远端以后缩短历史窗口也不会删除已采集的数据。

Codex 会优先采用服务端实际响应的 `service_tier`，本机当前版本未稳定落盘响应值时，使用 `priority`（Fast 请求）或 `default`（普通请求）的本地请求证据。展示和导出统一使用 OpenAI 官方 API 费率。已知 Fast 用官方 Fast 价，速度未知用 Standard 并保留原始证据。前述 Codex 额度折算规则和历史金额留在本地，供后续计算和回归使用。

[GPT-6.3 Astra](https://developers.openai.com/api/docs/models/gpt-6.3-astra) 按 [OpenAI API 价目表](https://developers.openai.com/api/docs/pricing) 计价。每百万 Token 的普通输入、缓存读取、30 分钟缓存写入、输出在 Standard 档分别为 $8、$0.40、$10、$40。总输入（含缓存读写）超过 272,000 Token 时，整笔请求分别按 $16、$0.80、$20、$60 计算。Fast 为同一上下文档的两倍。升级时自动补算未计价的请求，保留已确认费用。

Cursor 的模型池和第三方模型池各自显示服务端额度。第三方模型池有官方美元金额时可纳入总用量池。

Cursor 的逐事件账单有时将 Auto 记为 `default`。此时采用服务端返回的 `tokenUsage.totalCents`，费用标为“未拆分”，速度标为“未知”。若只有实收金额，API 费用显示未计价。实际路由模型以逐请求证据为准。

## 功能

- 账单小票：支持日、周（周一至周日）、月、年自然周期，选择周期内任一天和来源即可生成带供应商标志、模型名称、官方 API 费用、Token 和缓存命中率的纸质风格小票，一键保存高清 PNG。支持独立切换按思考程度、Fast / non-fast 分组。日账单默认启用两项，周账单默认区分速度，月和年账单默认关闭两项。Composer 不区分思考程度，Auto（含 default）不区分思考程度和速度。未知速度归入 non-fast，其他模型的未知思考程度单独标注。分组不改变总费用，未计价请求单独提示。缓存命中率为读缓存除以全部输入，小票显示请求数。

- **任务栏额度环**直接嵌入 Explorer 任务栏，背景透明，跟随 Windows 深浅色与高对比度模式。彩色弧线显示实际剩余，暖色细刻线标出按匀速使用时此刻应剩余的位置。周额度和 5 小时额度合用一环时，刻线对应周额度，环内的小圆点对应 5 小时额度。悬停可查看各窗口的实际剩余、可用的匀速参考和采样时间。已确认的免费额度不显示在任务栏。滚轮切换额度环，双击打开挂件，右键打开操作菜单。副屏横向任务栏默认也显示额度环，可在设置中关闭。空位不足时自动隐藏，支持 DPI 变化和 Explorer 重建后重新挂载。

- 总览展示今日 Token、官方 API 费用、24 小时分时柱、各来源占比和近 53 周活动。每个来源卡片单独显示套餐、官方剩余额度或余额、重置时间和计量摘要。
- 启动先显示上次成功的本地快照，再读取本机新增记录，最后后台同步价格、订阅、余额及汇率；联网等待不再挡住首页，缓存保留原采样时间，切号不复用旧账号额度。更新后的首次运行会建立快照和扫描检查点。
- Codex / Claude JSONL 的完整行读取位置与必要元数据保存在历史库中，重启续读新增内容，不保存正文或未完成行；文件替换、截断或改写时重新读取受影响文件。DeepSeek / Devin 保存文件或数据库变更状态，未变化时跳过扫描；已变化的压缩日志 / 会话库仍按原解析器安全重读、去重入库。
- 同步详情区分 Cursor / Codex 已同步、缓存和暂不可用，失败时保留历史，并提供加载、失败与导出结果提示
- 设置中支持开机启动、任务栏额度条、副屏任务栏和减少动态效果；默认跟随系统，隐藏窗口暂停绘制，水位过渡按实际帧间隔推进
- 请求明细支持按模型 / effort 搜索和完整 CSV / JSON 导出；导出遵循当前来源与搜索条件，没有 8,000 条上限，使用一致的数据库快照，失败时保留已有目标文件；CSV 防止文本字段被当作公式执行
- Cursor 模型 / 其他模型额度池、已用与套餐包含美元额度，以及 Codex 当前额度窗口
- 用量统计、热力图、小票和导出共用官方 API 费用。订阅额度取自各自服务端或客户端，实际账单采用独立字段。
- Cursor + Codex 今日总 Token、最近调用和本地历史数量
- 默认每 30 秒刷新，可选 15 秒、30 秒、45 秒、1 分钟或 2 分钟
- 首次扫描本地现有 Codex 历史，此后只读取新增日志片段
- 模型用量支持切换数据源和以下四种分组。
  - **供应商**可切换模型供应商或 Agent 供应商。模型供应商下，Cursor 和 Codex 的 GPT 都归入 OpenAI。Agent 供应商下，按 Cursor、Codex 等请求来源汇总。悬停可查看该组每个基础模型的总 Token 和 API 等值费用，合并速度和思考强度
  - **笼统**：只区分基础模型，合并 Fast 与 thinking effort
  - **速度**：区分标准 / Fast，合并 thinking effort
  - **精确**：标准 / Fast 和每一种 thinking effort 都分别统计
- 模型统计范围下拉菜单：全部历史、近 6 / 3 / 1 个月、近 14 / 7 / 1 天、近 12 / 6 / 1 小时；全部、Cursor、Codex 始终使用同一滚动时间范围
- 模型页顶部用品牌标志切换来源（选中项展开名称），分组方式、统计范围与列表 / 环状图收进一行工具栏。列表每行显示供应商标志、总 Token、官方 API 费用和输入 / 写缓存 / 读缓存 / 输出构成条，点击展开各部分 Token 与费用、推理 Token、缓存命中率（全屏时双列并全部展开）。切换视图时行依次浮现、构成条从左扫入，刷新不重播动画。
- 模型明细可切换列表 / 环状图，沿用来源、统计范围和分组方式。环状图支持总 Token、有效 Token 和官方 API 费用占比，Codex 速度未知仅在环状图中合入非 Fast，保留原始速度证据及费用。
- 额度水位叠加匀速参考虚线：完整参考从周期初 100% 到周期末 0%，绘制时仅截取现有横轴范围，不为参考线延长图表；悬停采样点可比较实际与参考水位。优先使用已记录的周期起点，旧历史缺少起点时会标明推算，缺少周期结束时间时不画参考线
- 持久化新增消耗柱状图：日档按小时，周档按最近 7 天，月档按最近 30 天
- 趋势按品牌标志切换来源，范围与指标收进一行工具栏。默认显示总 Token（含缓存），也可切换有效 Token 与官方 API 费用。图表上方显示合计、峰值时段和平均值，平均只计入已开始的时段。切换选项时柱子依次升起，刷新不重播。
- 柱状图卡片右上角的「叠加」小标签可开启输入 / 缓存输入 / 输出四色堆叠，也可同时叠 Fast / 非 Fast 比例（速度未知计入非 Fast），或按模型堆叠；Token 和美元费用视图都支持
- 水位页先按来源各放一个按钮，点开后再显示该来源可用的周期；选中周期后画出曲线，并显示周期起点、最新值和「匀速应剩」（最新采样时刻的匀速参考值，高于参考为绿、低于为黄；无周期参考时显示 “—”）；DeepSeek 余额显示已采样净变化。切换来源、周期或历史账期时曲线从左描出
- 水位页并排显示「周期 API 等效消耗」和「理论总额度」。总额度用所选周期内已计价的 API 费用除以末次官方采样的已用比例。模型条的彩色段按费用占比分割，有理论总额度时按已用比例填充。悬停可查看各模型金额。当前周期累计至今，提前重置的旧周期统计到重置点。费用覆盖不全或起点推算时标「≈」。X 共享周统计当前账号的 Cursor 模型订阅内用量。
- Claude Code 随 Codex、Cursor 显示周期金额、模型条和理论额度。Antigravity、Devin、Kimi Code 在周期边界有依据时显示「同期本机 API 消耗」与模型条。Antigravity 按 Gemini、三方或独立 Argon 模型组汇总，以该组同期本机已计价费用和官方已用比例估算理论总额度。ZCode 支持 5 小时和周 Token 窗口。Antigravity 满额空闲时归为一段「满额待使用」，保留有消耗证据的周期。
- 请求页按本地日期分组（今天 / 昨天 / 日期），每条显示模型标志、时间、来源、速度、官方 API 费用和输入 / 写缓存 / 读缓存 / 输出构成条。全屏时单行横排。
- 价目页按模型合并档位卡片，列头固定为输入 / 输出 / 写缓存 / 读缓存（美元 / 百万 Token），$0 以弱色显示，未知费率显示 “—”
- 每条事件的输入、缓存、输出费用和价目表版本在首次入库时锁定，之后模型降价不会改写历史成本
- 全屏仪表盘：点击标题栏 `⛶`、通知区域菜单或按 `F11` 进入，按 `Esc` / `F11` 退出；全屏会放大字体、并排展示额度池、展开模型 Token 构成并使用宽屏趋势图
- 全屏可在同步栏切换「按供应商」和「按功能」。在左侧选择供应商后，先查看套餐、额度或余额、近 7 天用量和最近调用，再用上方导航查看同一供应商的模型、趋势、水位、请求、价目和小票。全屏记住上次使用的导航方式和供应商。
- 极简额度球：额度与水位读取官方百分比，右侧显示各额度窗口的重置时间。已确认免费的套餐从额度球和用量池隐藏。Antigravity 按官方模型组显示周和 5 小时额度。用量池按消耗顺序分层，青绿色底层为当前可用，蓝紫色上层为待 5 小时重置的周额度。总用量池只汇总已知官方美元金额。
- 隐私模式：只把邮箱显示成 `****`，套餐名称正常显示；支持全局快捷键切换
- 普通/迷你窗口固定置顶并保留任务栏图标；极简额度球固定置顶但隐藏任务栏图标
- 自动识别 2K/4K 显示器并同步放大非全屏窗口与字体，移到不同 DPI 的屏幕时会重新适配
- 迷你模式、极简额度球、透明度、开机启动

## 操作

- 账单小票「排序」可选费用从高到低或供应商 / 模型顺序。模型顺序在各客户端内按供应商名称 A–Z、版本从新到旧、同代档位（如 Astra → Sol → Terra → Luna、Opus → Sonnet → Haiku）排列；开启细分时再按 Fast → non-fast、Ultra → Max → Xhigh → High → Medium → Low → Minimal → None → 未知排列。排序不改变分组合计，关闭的细分项不参与排序。

- 拖动顶栏移动窗口
- 点 `×`：隐藏到通知区域
- 单击通知区域图标：显示 / 隐藏窗口
- 右键窗口或通知区域图标：刷新、任务栏额度条、副屏任务栏也显示、置顶、迷你模式、开机启动、打开账单、完全退出
- 模型、趋势、请求、价目页：顶部品牌标志按钮切换全部 / Cursor / Codex / Claude Code / DeepSeek / Devin（选中项展开名称，悬停显示全名）
- 价目表页标题右侧的刷新按钮「更新价格」：立即拉取 OpenAI 与 Cursor 最新官方价目表
- 顶栏 `◉`：进入极简额度球；顶部切换额度 / 速度 / 用量池显示，左右箭头切换池子，`恢复窗口` 返回完整界面
- 顶栏设置按钮：隐私模式、动态效果、任务栏设置；「高级工具」中可展开 Codex 额度验证
- 全局快捷键：`Ctrl+Alt+U` 显示/隐藏、`Ctrl+Alt+O` 额度球、`Ctrl+Alt+M` 迷你模式、`Ctrl+Alt+P` 隐私模式
- 页面底部：调整自动刷新间隔和透明度

## 任务栏原生宿主

首次开启任务栏额度条时，会调用系统自带的 .NET Framework 4.x C# 编译器，将 `src/taskbar-native.cs` 与事件监听器编译到 `%APPDATA%\cursor-usage-widget\native`；后续按源码内容哈希复用。无需管理员权限、第三方任务栏补丁或 DLL 注入。Electron 仅通过本地管道发送额度行数据，原生进程负责绘制；关闭该功能或退出主程序会销毁子控件并退出原生进程。

任务栏布局变化通过窗口与按钮事件触发扫描，同一秒内合并事件；稳定布局每 30 秒做一次恢复检查。额度更新、过期检查与布局扫描独立，失败扫描会在 2 秒后重试，布局失效期间隐藏旧位置以避免覆盖任务按钮。后台采集仍按设置的刷新间隔运行；额度历史只转换、分池一次，模型统计仅在选中的不可变历史行完全一致时复用。新增、修正记录和滚动时间范围变化都会立即更新统计，不通过延长采集间隔降低 CPU 开销。

这是依赖 Explorer 窗口结构的兼容实现，并非 Windows 官方任务栏扩展接口。当前支持主屏及可选副屏横向任务栏；不会挤压或修改系统按钮布局，空位不足、UI Automation 布局暂不可读时会隐藏。Windows 更新改变任务栏内部结构后可能需要适配。

原生验证与深浅色绘制样张：

```bash
npm run test:taskbar-native
```

样张输出到 `out/native/taskbar-themes.png`。

## 测试

```bash
npm test
```

需要 Node.js 22+。Cursor 接口及 Codex 本地日志格式都可能随官方版本调整；采集器对缺失字段做了容错，并始终保留已经写入的历史事件。

界面开发可运行 `npm run preview`，打开 [本地演示](http://127.0.0.1:4173/?preview=1&tab=overview)。预览只绑定本机地址，使用虚构数据，不读取账号或历史；完整导出和系统窗口行为需要在桌面应用中使用。

开发说明见 [CONTRIBUTING.md](CONTRIBUTING.md)。
新渠道 / agent 接入说明见 [docs/channel-integration.md](docs/channel-integration.md)，
根目录 [AGENTS.md](AGENTS.md) 会引导后续智能体按功能矩阵检查。

## 许可证

本项目采用 [MIT + NO CLAUDE 许可证（MITNC-1.0）](LICENSE)。第 2 条排除对 Anthropic 及条款所列关联方等的授权。再分发和衍生作品须保留该限制。第三方依赖和[品牌图标](src/renderer/BRAND-ICONS-LICENSE.txt)沿用各自的许可。

Cursor、Codex、Windows 等名称属于各自权利人，本项目仅用于指代兼容的产品。
# Codex 额度区间估算

Codex 采样使用独立来源标识保存：会话 ID、原始记录行号及内容指纹，或 HTTP 日志行 ID。读数没变时按和其他额度池相同的间隔保留：5 小时及更短窗口约 5 分钟，每天窗口约 15 分钟，每周及更长窗口约 30 分钟。百分比、重置时间或已知套餐一变化就立即保留。保留下来的记录仍带有来源路径与质量标记；再次扫到同一条记录会更新路径和质量，不会另起一行。同一会话同一时间戳下出现不同用量内容，或采样时间落在对应周期外时，原记录继续保留，但不用于估算和趋势。显示用的合并快照不再写回历史，各窗口保留自己的采样时间。旧 `quota_samples` 表保留作为历史存档；启用新采样后，Codex 估算读取 `codex_quota_observations` 中质量有效的原始记录。

Codex 水位图使用服务端百分比和原采样时间。少量重置时间异常的采样，只有在被大量相近时间、相近水位的采样包围时才合并到对应周期；依据不足的周期仍分开展示，原始记录不改写。选择当前周期后会随重置自动切换，也可手动选择历史周期。

恢复工具为 `scripts/recover-codex-quota-samples.cjs --database <目标数据库> --backup <事先备份>`。恢复前退出挂件，使用 SQLite 一致性备份并在副本上验证。工具从本机会话文件和现存 HTTP 日志重建采样，不修改请求用量记录、不删除旧采样；原始日志中缺失的真实时间不会被编造。

Fast 状态未知的请求统一按 non-fast（普通模式）计价，已有记录的计价上下界也收敛到普通模式价格。原始 Fast 状态证据仍保留为未知，已确认的 Fast 请求继续按 Fast 计价。

## Codex 假设计价与验证（2026-09-27）

这是用户指定的工作假设，不是官方套餐美元余额或账单：

| 模型 | 输入 / 百万 token | 缓存输入 | 缓存写入 | 输出 | Fast 倍数 |
|---|---:|---:|---:|---:|---:|
| GPT-6.2 Astra | $11.20 | $0.56 | $14 | $56 | 2× |
| GPT-6.2 Sol | $2.80 | $0.14 | $3.50 | $14 | 2× |
| GPT-6 Astra | $15 | $1.5 | $18.75 | $75 | 2.5× |
| GPT-6 Sol | $3 | $0.3 | $3.75 | $15 | 2.5× |
| GPT-6 Luna | $0.25 | $0.025 | $0.3125 | $1.25 | 2.5× |
| GPT-5.6 Sol | $4.4 | $0.44 | $5.5 | $22 | 2.5× |
| GPT-5.6 Terra | $3.5 | $0.35 | $4.375 | $21 | 2× |
| GPT-5.6 Luna | $0.35 | $0.035 | $0.4375 | $2.1 | 2× |

GPT-6.2 Astra / Sol 超过 272K 输入时，按 Standard API 长上下文比例计算，输入和缓存为表中价格的 2×，输出为 1.5×。表中其余模型使用统一上下文价格。明确 Fast 使用表中固定倍率，未知档位按普通并保留原始证据。缓存写入沿用输入价 1.25 倍规则。官方价格刷新不会覆盖 Codex 假设；Cursor 继续使用自己的官方价格。计价版本更新时先备份 SQLite，再按新价重算受影响的 Codex 历史费用。

Auto-review 每个完整审查 turn 收取 $0.01。通过 session ID + turn ID 去重，在 task_complete 时写入独立计费事件；同一 turn 的多条 token_count 不重复收费。未能识别完整 turn 的旧 token 记录不猜测审查次数。首次启用会先备份 SQLite 再重算 Codex 历史价格，原始 token、Cursor 费用不变。Fork 使用首条 session_meta 确定所有者，继承的旧历史不会再次计费。

上表的美元计价用于用量统计和独立验证。实时剩余额度来自 Agent 或服务端的百分比、Token 或钱包余额。采样缺失或过期时显示未知。

### 独立查询与实验记录

设置面板里的“高级工具 · Codex 额度验证”提供查询一次、开始记录、结束记录和导出记录。它通过本机 Codex app-server 的 account/rateLimits/read 使用现有登录态，仅查询额度，不发起模型任务。每条查询保留请求起止时间、窗口/套餐/重置时间、整数百分比、失败状态和计价版本，不保存凭证、完整响应体或对话内容。

挂件启动后默认约每15秒主动查询 Codex 额度，无需开始实验；隐藏窗口也继续。“开始/结束记录”用于标记实验区间，结束实验不会停止后台查询。按查询开始时间安排间隔，请求不重叠；请求超时、电脑休眠或退出挂件期间会出现时间缺口，恢复后不补发积压请求。每次保留查询起止时间、成功/失败、触发来源与上次成功响应时间。15秒是目标采样间隔，并不保证服务端真实扣费时间误差小于15秒。结束记录时再查询一次；失败会保留失败状态，不伪造终点余额。近期成功主动查询优先用于展示，超过两分钟则退回明确标注的会话快照。

验证数据在 `%APPDATA%/cursor-usage-widget/codex-verification.jsonl`，状态在同目录 `codex-verification-state.json`。导出当前或最近一次实验的 JSON，包含独立额度查询、模型/token/成本明细、Fast未知数量、审批次数、失败查询和百分比变化；用量额外保留起止各120秒，以便重新调整边界。原始回退不做单调截断。输出版本号固定，可追溯假设；不会把这些新查询混入历史会话快照数据库。

推荐单一模型、Fast关闭、人工审批，开始/结束时等已有任务完成。多积累几个百分点后分析；整数取整、服务端结算延迟、其他设备消耗仍可能影响结果，采样不能获得小数精度后台余额。

### GPT-6 Sol / Luna 价格补全

已内置 2026-09-23 核对的官方价格；新模型也会从官方表自动发现。Codex 使用标准价作为等效费用基准，并沿用 Fast 2.5×、未知按普通的口径；旧模型自定义假设保持不变。已有未计价请求会自动补算，已锁定费用不随更新重算。顶栏 `$` 和价目表页「更新价格」均可手动更新；网络或解析失败会提示并保留可用价格。


## Kimi Code（2026-10-23）

自动发现本机 `%USERPROFILE%\.kimi-code`，复用 `credentials/kimi-code.json`
的登录态查询官方 `/coding/v1/usages`。访问令牌临近过期或查询返回 401 时，
通过官方本地 `/api/v1/oauth/usage` 交给 Kimi 自身续期和轮换凭据，再用最新令牌
查询额度；挂件不自行交换或改写刷新令牌，不发起模型请求或设备登录。
优先复用已运行的本机官方服务；没有服务时无窗口调用已有 `bin/kimi.exe web --no-open`
的临时本地服务，查询后只关闭自己启动的进程，不影响用户正在使用的 Kimi。
只有官方确认刷新凭据被撤销才提示重新登录；网络、客户端或服务异常会保留同账号
上次成功值和原采样时间，并自动重试。官方客户端换新令牌后立即解除错误退避。
可用 `KIMI_CODE_HOME` / `KIMI_HOME`、`KIMI_SESSIONS_DIR`、`KIMI_USAGE_CREDENTIALS_FILE`
覆盖路径。旧 CLI 可将 home 指向 `.kimi`，并指定它的 OAuth 凭据文件。
自动续期需要支持上述本地接口的新版官方 CLI，默认在同一 home 的 `bin/` 查找，
可用 `KIMI_USAGE_CLI` 指定已有可执行文件。临时服务的工作目录和临时文件默认复用
`G:\Codex Workspace\Projects\cursor-usage-widget\kimi-runtime`，可由
`KIMI_USAGE_WORK_DIR` 覆盖；G 盘不可用时保留缓存并报告自动续期暂不可用，不回退 C 盘。
自定义凭据路径需保持 `<home>/credentials/kimi-code.json` 布局才能委托该 home 的官方续期；
其他布局仍可直接查询有效访问令牌。

支持新版桌面端 wire 1.5 的请求与逐步响应元数据，以及旧 Python CLI
`StatusUpdate.token_usage`。重复响应和继承的 fork 日志按稳定请求标识去重；模型与
速度只采用请求证据，旧日志没有模型时保持未知，不从当前设置回填。
桌面端的 `agent-loop` 是内部包装器，实际模型 / effort 按该次 `llm.request`
与 `step.end` 的 ID 关联；不会重复累计包装消息与 `usage.record`。旧检查点会自动
重新导入，按原请求 ID 修正错误名称，Token 与价格快照保留。仅已写入最终日志
的本机请求进入统一 SQLite 历史，支持模型、环图、趋势、请求搜索、完整 CSV / JSON
导出和日 / 周 / 月 / 年 PNG 小票。变更文件会重新读取，未变化文件使用持久化签名跳过。

额度分开显示服务端实际返回的 5 小时、每周、月度总额度、月度 Code 窗口，支持历史水位、
独立池、额度球和托盘。任务栏 Kimi 环优先把月度总额度显示在中心，用短弧显示 5 小时额度，
悬停可查看已返回的月度 Code 和周额度。月度窗口不猜起点、容量或
匀速参考；5 小时 / 周起点若由重置时间推算会标明。已接 K3.1 Pro / Highspeed、K3、
K2.7 Code / HighSpeed、K2.6 官方 API 原价等值，不套用订阅额度倍率。K3.1 Pro
每百万 Token 输入 $2、读缓存 $0.20、输出 $10；Highspeed 输入 $4、读缓存 $0.20、
输出 $20。K3 输入 $3、读缓存 $0.30、输出 $15，写缓存 5min $3 / 1h $6。
请求只有总写缓存而无 TTL 证据、对应费率未知，或 Code K3 / K3.1 思考模式未知时
保留未计价。`kimi-for-coding`（K2.8 Preview）未找到独立官方 Token 价，继续未计价。
合计仅含已计价部分。每日读取官方完整表与中文站动态组件，失败保留原价，历史锁定价格快照。
套餐名、逐请求实收和美元额度容量仍显示未知，独立池不并入总美元池。额外 booster
钱包未接入。价格依据见下方接入指南中的官方链接。

合成界面验证：`npm run preview` 和 `npm run test:kimi-ui`，样张在 `out/kimi-ui/`。
完整接入约定与能力表见 [渠道接入指南](docs/channel-integration.md)。


### Antigravity 本机订阅与请求统计

新版 Antigravity Hub 已接入本机请求 Token × 模型标准 API 原价的美元等值，支持总览、模型、
趋势、请求搜索、CSV / JSON、小票 PNG 和 53 周日历。只读 conversation SQLite 的请求元数据，
不读取 / 输出会话正文或响应头；按实际响应模型计价，响应 ID 去除 fork / 重复副本并保留重试。
输入不含读 / 写缓存，输出已含思考；未知模型不套价，首次价格快照锁定不重算已计价历史。

Gemini Helium（氦）、Gemini 4 Hydrogen 和 Gemini 4 Neon 使用 [Google Global Standard 原价](https://cloud.google.com/model-garden/pricing)。
每百万 Token 的输入、读缓存、输出（含思考）分别为 Helium 和 Hydrogen 各 $1.50 / $0.075 / $7.50，
Neon $3.00 / $0.15 / $15.00。挂件将 agy 的 `gemini-4-helium` 和 `gemini-helium` 合并为
Gemini Helium，单独统计。请求页保留原型号，搜索 `helium` 可查看两种记录。
挂件把 Orchestrator 的请求归到对应的 Neon、Carbon 或 Argon，把 Gemini Flash Worker Agy
归到 Hydrogen，Gemini 3.8 Flash Tiered 归到 Gemini 3.8 Flash。3.8 Flash 按请求日期
适用的 Google Standard API 付费价计算。Antigravity 的 Gemini 请求按非 Fast 统计。价目页支持手动及每日刷新，
网络失败保留已核验价格。

订阅套餐和官方共享组的真实剩余百分比 / 重置时间，从已登录运行的官方本机进程只读获取；
可用于水位历史、独立池、额度球、托盘和任务栏。模型 API 等值独立于实际账单 / 额度扣费，
美元容量与周期起点未知，不合入美元总池、不推算耗尽时间。任务栏按共享组显示额度环，
用官方重置时间倒推 5 小时或一周来估算匀速应余，悬停显示约数；完整列表可在总览查看。
当前官方返回三组、五个窗口：Gemini Models（周 / 5h）、Claude and GPT models（周 / 5h）、
Gemini 4 Argon（周）。旧逐模型额度已停用；没有返回的窗口不补造，旧水位不迁移成共享额度。

接入不启动反代，不转发模型任务，不修改代理 / 证书 / 登录态，也不提取或刷新 Google OAuth。
支持 ANTIGRAVITY_HOME、ANTIGRAVITY_CONVERSATIONS_DIR、ANTIGRAVITY_APP_DATA、ANTIGRAVITY_BINARY
指定实际本机路径，不能配置远程接口。请求扫描不要求客户端在线；额度同步需要客户端运行。
旧 IDE / 云端请求和实际付款账单尚未接入。完整依据见 [渠道说明](docs/channel-integration.md)。

合成界面：npm run preview，设置 G 盘 WIDGET_TEST_OUTPUT，再 npm run test:antigravity-ui。
命令行退出 / 重启（新版本主进程）：electron . --quit-widget / electron . --restart-widget。
