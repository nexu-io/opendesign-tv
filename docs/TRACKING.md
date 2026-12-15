# OpenTV Tracert 埋点上报文档

本文档为 `nexu-io/opentv` 仓库内 `@powerformer/lens`（底层托管 `@powerformer/tracert`）埋点集成的单一事实源，覆盖接入配置、隐私与环境门禁、跨端会话串联、事件总览、公参/私参字典及本地验收方式。事件命名参考公司《OpenDesign 埋点上报规范 v2》并与当前代码实现保持 1:1 一致。

---

## 1. 接入概览与上线配置

- **SDK**：`@powerformer/lens@^0.1.7`（统一埋点 Facade，内部托管 `@powerformer/tracert@^0.10.1`）
  - 浏览器 / Electron Renderer：`@powerformer/lens/web`（`createWebLens`，独立懒加载分包 `vendor-tracking`；未配置 `spmA` 时零下载、零初始化；显式关闭 `fallbackSession` 与全量 DOM `autoClick`/`autoExpo`/`autoSubmit`/`autoChange`/`autoDeadClick` 以及 `webPerformance.resources`，通过 `tracker.extraConfig.beforeSend` 保障全事件 UTM 注入与脱敏兜底）
  - Node 服务端 / HTTP MCP / Stdio MCP：`@powerformer/lens/plugins/tracert/node`（`TracertNode`，避免污染 MCP stdio `stdout` 并完整保留 `context.attribution`）
- **默认采集入口**：`https://tracert-analytics.com/t/events`
- **基础配置文件**：[`shared/tracking-config.json`](../shared/tracking-config.json)

### 环境变量说明

| 环境变量 | 说明 | 生产建议值 | 测试建议值 |
| --- | --- | --- | --- |
| `OPENTV_TRACERT_SPM_A` | Tracert 站点标识（正整数或 1–256 字符非空串）；非空时覆盖 `shared/tracking-config.json`（默认 `9`）。留空沿用默认配置；如需停用请设 `OPENTV_TELEMETRY=0` 或 `DO_NOT_TRACK=1` | 留空（走默认 `9`） | 同左 |
| `OPENTV_TRACERT_ENV` | 上报环境标签（`prod` / `production` 归一为 `prod`，`test` 为测试） | `prod` | `test`（必填，避免测试环境混入生产数仓） |
| `OPENTV_TRACERT_ENDPOINT` | 可选，覆盖采集地址（服务端仅允许绝对 `https://` 或 loopback `http://`；浏览器额外允许同源相对路径如 `/t/events`） | 留空（走默认地址） | 留空或指向本地 Mock Collector |
| `OPENTV_TELEMETRY` | 设为 `0` / `false` / `off` 时强制关闭全部端上报，锁定设置页隐私开关，且禁止一切 UTM 落盘 | 留空 | 留空 |
| `DO_NOT_TRACK` | 设为 `1` / `true` 时同 `OPENTV_TELEMETRY=0`，强制关闭并锁定开关 | 留空 | 留空 |
| `OPENTV_UTM_SOURCE` | 可选，桌面端 / CLI 首次安装归因渠道（`[A-Za-z0-9_.-]{1,64}`）；另支持可选 `OPENTV_UTM_MEDIUM` / `OPENTV_UTM_CAMPAIGN` / `OPENTV_UTM_CONTENT` / `OPENTV_UTM_TERM` / `OPENTV_UTM_REF` | 留空或由分发渠道注入 | 留空 |
| `OPENTV_INSTALL_ATTRIBUTION_FILE` | 可选，指向安装归因标记 JSON 文件路径（优先级高于 `<configDir>/install-attribution.json` 与 `shared/install-attribution.json`） | 由桌面安装包自动传入（若打包） | 留空 |

### 站点配置

OpenTV 的默认站点标识为 `spmA=9`，配置见 [`shared/tracking-config.json`](../shared/tracking-config.json)。

---

## 2. 身份模型、跨端串联与隐私红线

### 跨端身份与会话关联

| 端 | `surface` | `anonymous_id` / `device_id` | `session_id` | `user_id` | 持久化 / 队列 |
| --- | --- | --- | --- | --- | --- |
| Web 浏览器 | `web` | Tracert 浏览器匿名 ID | Tracert 浏览器 30 分钟跨 Tab 会话 | 登录 OpenDesign Go 后通过 `identify(userId)` 绑定，登出 `reset()` | `identity: localStorage`、`queueStorage: sessionStorage` |
| Electron 桌面壳 | `desktop`（检测到 `window.__OPENTV_DESKTOP__`） | 同上 | 同上 | 同上 | `identity: localStorage`、`queueStorage: localStorage`（支持关窗重开补报） |
| Node 服务端 API | `web` / `desktop`（读取 `X-OpenTV-Surface`） / `server` | 优先复用请求头 `X-Tracert-Anonymous-Id`；缺省回退 `~/.opentv/tracking-identity.json` 惰性生成的 `installation_id` | 优先复用请求头 `X-Tracert-Session-Id`；缺省回退进程会话 UUID | 同步读取 `getCachedAccountUserId()` | 内存队列；`server.close()` 优雅 `shutdown(3000)` 排空 |
| HTTP / Stdio MCP | `external_mcp` | HTTP 优先读请求头，否则回退 `installation_id`；Stdio 用 `installation_id` | HTTP 优先读请求头，否则进程会话 UUID | 同上 | 内存队列；退出时 `shutdown(3000)` 排空，零 `stdout` 输出 |

- 浏览器端启用 `httpPropagation` 插件（`targets: [window.location.origin]`，排除当前 API 前缀下的 `/events` SSE 与 `/tracking/config`，独立运行用 `/api`，平台挂载用 `/api/opentv`），自动向同源 `/api/*` 注入 `X-Tracert-Session-Id` 与 `X-Tracert-Anonymous-Id`；同时 [`web/src/api/client.ts`](../web/src/api/client.ts) 在允许采集时附带 `X-OpenTV-Utm-*` / `X-OpenTV-Ref` 请求头，使前端 `page_view` / `element_clicked` 与后端 `work_created` / `generation_finished` / `export_finished` / `account_sign_in_result` 共享同一会话与归因链路。

### 隐私开关与防漏门禁

1. **用户开关**：设置中心 `隐私与数据 → 帮助改进 OpenTV`（`userSettings.telemetryEnabled`，新安装默认 `true`，已有配置原值保留）。
   - 关闭后：浏览器立即调用 `lensClient.setConsent('denied')` 清空内存队列与 outbox，并**立即清除 `localStorage['opentv.tracking.first_touch']` 与 `sessionStorage['opentv.tracking.session_utm']`**，同时站内出站转化链接退化为不带 `od_entry_id` / `utm_*` 的干净 URL；服务端同步销毁 `TracertNode`；长驻 Stdio MCP 通过检测 `config.json` 的 `mtime` 自动停报。
   - 若启动期拉取 `/api/settings` 失败或本地 `config.json` 损坏，均 **fail-closed（不采集、不写 `localStorage`/`sessionStorage`/`tracking-identity.json`、不覆写已有 `denied` 决定）**。
2. **DNT / GPC 联动**：浏览器检测到 `navigator.doNotTrack === '1'` 或 `navigator.globalPrivacyControl === true` 时暂停前端采集、清除/禁写 UTM 存储、退化出站链接为干净 URL、锁定设置页开关，并向 API 附带 `X-OpenTV-DNT: 1`；服务端识别 `DNT: 1`、`Sec-GPC: 1`、`X-OpenTV-DNT: 1` 并跳过对应请求的上报。
3. **测试与 CI 隔离**：检测到 `NODE_ENV=test`、`NODE_TEST_CONTEXT`、`JEST_WORKER_ID`、`VITEST`、`CI=true|1` 或 `process.execArgv` 含 `--test` / `--test-*` 时自动关闭上报，且禁用/未配置状态下**不会向磁盘写入 `tracking-identity.json`**。本地 E2E/演示脚本（`scripts/browser-e2e.mjs`、`scripts/run-dramas.ts`）显式传入 `tracking: { spmA: null }`，防止本地脚本污染 `prod` 数仓。
4. **字段脱敏红线**：前后端统一经过 [`sanitizeTrackingProperties`](../shared/tracking-config.ts) 递归过滤，**严禁采集**以下敏感键名（忽略大小写）：
   `prompt`, `prompts`, `systemPrompt`, `negativePrompt`, `dialogue`, `dialogueText`, `script`, `content`, `message`, `apiKey`, `token`, `accessToken`, `secret`, `password`, `email`, `authorization`, `cookie`, `rootDir`, `filePath`, `absPath`, `stderr`, `stdout`。
   （注：UTM 字段 `utm_content` / `first_utm_content` / `session_utm_content` 使用独立前缀键名，均通过正则白名单校验且不会被 `content` 精确黑名单误删。）

---

## 3. 事件总览

| 事件名 | 层 | 上报端 | 触发时机 | 代码位置 | 支撑指标 |
| --- | --- | --- | --- | --- | --- |
| `page_view` | 界面（SDK 自动） | Web / Desktop 前端 | History 路由首次到达及每次软路由切换（`/`, `/projects`, `/assets`, `/plugins`, `/usage`, `/academy`, `/featured`, `/challenge`, `/settings/:section`, `/projects/:id/canvas/:cid`, `/projects/:id/storyboard/:cid`） | [`web/src/tracking/tracert.ts`](../web/src/tracking/tracert.ts)（`pageViews({ mode: 'history' })`） | DAU / UV、页面到达与路由转化 |
| `page_engagement` | 界面（SDK 自动） | Web / Desktop 前端 | 前台活跃停留心跳（15s 间隔，分析侧按 `engagement_id` 取最大 `sample_seq`） | [`web/src/tracking/tracert.ts`](../web/src/tracking/tracert.ts)（`pageViews.engagement`） | 页面有效停留时长 |
| `page_performance` | 性能（SDK 自动） | Web / Desktop 前端 | 硬加载 Web Vitals（TTFB/FCP/LCP/CLS/INP）、软路由绘制耗时与长任务（`load+final` 两阶段快照） | [`web/src/tracking/tracert.ts`](../web/src/tracking/tracert.ts)（`webPerformance`） | 首屏与切页性能监控 |
| `element_clicked` | 界面交互 | Web / Desktop 前端 | 关键创作/配置/登录交互及出站 OpenDesign Go / Pricing / 升级 / 充值点击时（统一收口在 Zustand Store Action 与 `AttributedOutboundLink`） | [`web/src/store/useAppStore.ts`](../web/src/store/useAppStore.ts)、[`web/src/components/common/AttributedOutboundLink.tsx`](../web/src/components/common/AttributedOutboundLink.tsx) | 核心功能点击意图与转化漏斗起点 |
| `account_sign_in_result` | 业务事实 | Node 服务端 | `POST /api/account/login` 或 MCP `opentv_account_login` 启动的 OpenDesign (`vela`) 登录流程到达终态（`success` / `failure` / `cancelled`） | [`server/index.ts`](../server/index.ts)、[`server/mcp/account.ts`](../server/mcp/account.ts)、[`server/providers/opendesign.ts`](../server/providers/opendesign.ts) | 账号登录转化率、各触点 `hook_id` 归因与失败分布 |
| `work_created` | 业务事实 | Node 服务端 | 项目创建、模板实例化、本地目录关联或 `.opentv.zip` 导入成功 | [`server/index.ts`](../server/index.ts) | 发起创作数、入口来源分布、模板复用率 |
| `generation_finished` | 业务事实 | Node 服务端 | 单个画布节点执行到达终态（`success` / `failure` / `cancelled`） | [`server/index.ts`](../server/index.ts)（`POST .../nodes/:nid/run`） | 节点生成成功率、模型分布、耗时与估算成本 |
| `workflow_run_finished` | 业务事实 | Node 服务端 | 画布整条工作流批量执行到达终态（`success` / `failure` / `cancelled`） | [`server/index.ts`](../server/index.ts)（`POST .../canvases/:cid/run`） | 端到端批量出片成功率与耗时 |
| `export_finished` | 业务事实 | Node 服务端 | FFmpeg 成片拼接（`video_stitch`）或项目归档导出（`project_zip`）到达终态 | [`server/index.ts`](../server/index.ts)（`POST .../stitch`, `GET .../export`） | 成片导出成功率与交付转化 |
| `turn_finished` | 业务事实 | Node 服务端 | Agent 会话单轮对话到达终态（`success` / `failure`） | [`server/index.ts`](../server/index.ts)（`POST .../agent/sessions/:sid/messages`） | Agent 对话成功率与各 Agent/模式占比 |
| `tool_call_finished` | 业务事实 | Node 服务端 / Stdio MCP | 全部 MCP 工具任意一次调用返回（`success` / `failure`） | [`server/mcp/tools.ts`](../server/mcp/tools.ts)（`callOpenTvMcpTool`） | MCP 工具调用分布、成功率与外部 Agent 生态渗透 |

---

## 4. 公参与私参字典

### 4.1 公共属性（所有业务事件自动附带）

| 字段 | 类型 | 枚举 / 说明 | 所在位置 |
| --- | --- | --- | --- |
| `product` | `string` | 固定 `'opentv'`（用于数仓与其他 OpenDesign 产品隔离） | `properties.product` / `context.runtime` |
| `surface` | `string` | `'web' \| 'desktop' \| 'external_mcp' \| 'server'` | `properties.surface` / `context.runtime` |
| `locale` | `string` | `'zh-CN' \| 'en-US' \| 'ja-JP' \| 'ko-KR' \| 'de-DE' \| 'fr-FR' \| 'ru-RU' \| 'es-ES' \| 'pt-BR' \| 'it-IT' \| 'tr-TR'`（仅浏览器端） | `context.browser.locale` |
| `environment` | `string` | `'prod' \| 'test'` | `context.environment` |
| `app_version` | `string` | 来自 `package.json`（上限 128 字符） | `context.app_version` |
| `sdk.name` | `string` | `'tracert-browser'` / `'tracert-node'` / `'tracert-mcp-stdio'` | `context.sdk.name` |

### 4.2 `element_clicked` 点位清单

| `area` | `element` | 额外维度字段 | 触发入口 |
| --- | --- | --- | --- |
| `project_create` | `create_blank` | `project_kind`、`aspect_ratio`、`has_initial_prompt`（boolean） | 项目页、工作区顶部栏或嵌入模式首页新建空白项目 |
| `project_create` | `create_from_template` | `template_id` | 模板/社区一键创建项目 |
| `workspace_chrome` | `switch_view_mode` | `view_mode`（`'canvas' \| 'storyboard'`） | 切换无限画布 / 故事板视图 |
| `overlay` | `open_modal` | `modal_kind`（`'pricing' \| 'export' \| 'shortcuts' \| 'help' \| 'link-folder' \| 'settings' \| 'provider-setup'`）、`trigger`（仅配置引导，`run_node` 或 `run_workflow`，不含节点标题或提示词）、`hook_id`（可选，如 `'home_banner_pricing' \| 'sidebar_pricing' \| 'canvas_header_pricing' \| 'settings_usage_pricing'`） | 打开弹窗或设置中心 |
| `settings_providers` | `save_provider` | `provider_kind`、`enabled`（boolean） | 保存模型供应商配置（不含 API Key） |
| `settings_providers` | `test_provider` | `provider_id` | 测试模型供应商连通性 |
| `account` | `signin_click` | `hook_id`、`entry_id`（UUID）、`entry_occurred_at`（ISO UTC） | 点击登录 OpenDesign Go（任意触点，与服务端 `account_sign_in_result` 共用 `entry_id`） |
| `account` | `signout_click` | — | 点击退出登录 |
| `pricing_modal` | `open_pricing` / `open_upgrade` / `open_recharge` | `target`、`source_product`（`'opentv'`）、`hook_id`、`entry_id`、`entry_occurred_at`、`od_entry_source`、`outbound_utm_source`、`outbound_utm_medium`、`outbound_utm_campaign` | Pricing 弹窗跳转官网套餐 / 升级订阅 / 积分充值 |
| `settings_account` | `open_go` / `open_console` | 同上 | 设置中心 → 账号页跳转 OpenDesign Go / 账号账单控制台 |
| `settings_usage` | `manage_subscription` / `open_recharge` | 同上 | 设置中心 → 订阅与用量页跳转官网套餐 / 订阅管理 / 积分充值 |

### 4.3 服务端与 MCP 终态事件私参

- **`account_sign_in_result`**
  - `source_product`: 固定 `'opentv'`
  - `source_detail`: 固定 `'opentv_studio_login'`
  - `hook_id`: 白名单触点 ID（见第 5 节，缺省回退 `'settings_account_signin'`）
  - `entry_id`: 由 MCP 生成或与前端 `account.signin_click` 共用的 UUID（单次登录尝试唯一关联键）
  - `entry_occurred_at`: ISO-8601 UTC 时间戳
  - `outcome`: `'success' | 'failure' | 'cancelled'`（必填）
  - `duration_ms`: `number`（必填，整数毫秒）
  - `error_category`: `string`（仅非 `success` 时上报）

- **`work_created`**
  - `source`: `'blank' | 'template' | 'link_folder' | 'import_zip'`（必填）
  - `project_kind`: `string`（可选，如 `'short-drama' | 'comic-drama'`）
  - `template_id`: `string`（可选，仅 `source='template'`）
  - `aspect_ratio`: `string`（可选，如 `'9:16' | '16:9'`）
- **`generation_finished`**
  - `node_type`: `string`（可选，`'text' | 'script' | 'director' | 'image' | 'video' | 'audio' | 'editor'`）
  - `model`: `string`（可选，实际执行模型 ID）
  - `duration_ms`: `number`（必填，整数毫秒）
  - `estimated_cost_usd`: `number`（可选，保留最多 6 位小数）
  - `outcome`: `'success' | 'failure' | 'cancelled'`（必填）
  - `error_category`: `string`（仅非 `success` 时上报；归一化枚举：`cancelled | timeout | auth | rate_limit | media_tool | not_found | validation | network | runtime | unknown`，不传原始异常文本）
- **`workflow_run_finished`**
  - `total_nodes`: `number`（必填）
  - `duration_ms`: `number`（必填）
  - `outcome`: `'success' | 'failure' | 'cancelled'`（必填）
  - `error_category`: `string`（可选，同上）
- **`export_finished`**
  - `export_kind`: `'video_stitch' | 'project_zip'`（必填）
  - `duration_ms`: `number`（必填）
  - `outcome`: `'success' | 'failure'`（必填）
  - `clip_count`: `number`（可选，仅 `video_stitch`）
  - `has_subtitles`: `boolean`（可选，仅 `video_stitch`）
  - `error_category`: `string`（可选，同上）
- **`turn_finished`**
  - `agent_id`: `string`（必填，默认 `'opentv-native'` 或本地 CLI ID 如 `'codex'` / `'claude'`）
  - `agent_mode`: `string`（可选，`'auto' | 'plan' | 'canvas-only'`）
  - `duration_ms`: `number`（必填）
  - `outcome`: `'success' | 'failure'`（必填）
  - `error_category`: `string`（可选，同上）
- **`tool_call_finished`**
  - `tool_name`: `string`（必填，全部 `opentv_*` MCP 工具名）
  - `transport`: `'http' | 'stdio'`（必填）
  - `duration_ms`: `number`（必填）
  - `outcome`: `'success' | 'failure'`（必填）
  - `error_category`: `string`（可选，同上）

---

## 5. UTM 归因与出站转化链路（对齐公司 OpenDesign / AMR 数仓规范）

### 5.1 入站 UTM 采集、白名单校验与双层持久化

1. **支持参数与字符白名单**（实现见 [`shared/tracking-config.ts`](../shared/tracking-config.ts)）：
   - `utm_source`：`^[A-Za-z0-9_.-]{1,64}$`
   - `utm_medium` / `utm_campaign` / `utm_content` / `utm_term` / `ref`：`^[A-Za-z0-9_.-]{1,128}$`
   - `referring_domain`：自动解析外部 HTTP(S) `document.referrer` 的纯域名（同源忽略、丢弃路径与 query，防 PII 泄露）
   - 任何含空白、邮箱、路径斜杠、HTML/脚本字符或超长字符串的参数都会被直接丢弃，绝不落盘也不上报。
2. **Web / Electron Renderer 双层存储**（实现见 [`web/src/tracking/tracert.ts`](../web/src/tracking/tracert.ts)）：
   - 首次触达 `first_touch`：`localStorage['opentv.tracking.first_touch']` — 仅在首次携带合法 UTM/外部 referrer 或服务端下发 `installUtm` 时写入一次，后续访问**永不覆写**。
   - 当前会话 `session_utm`：`sessionStorage['opentv.tracking.session_utm']` — 当前访问 URL 携带任一合法 UTM 参数时覆盖刷新（且遵循不混拼原则：局部会话 UTM 不会用旧 `first_touch` 的子字段补齐，避免跨活动串味）。
   - **严格 fail-closed 门禁**：模块加载期仅在内存暂存首次到达 URL，在 `/api/settings` 确认 `telemetryEnabled === true` 且未触发 DNT / `OPENTV_TELEMETRY=0` / 未配置 `spmA` 之前**零读取、零写入 `localStorage`/`sessionStorage`**；若仅因 `/api/settings` 首屏请求瞬时失败而暂缓初始化，不清空已有 `localStorage` 且保留内存中未消费的首访着陆快照，避免恢复前的 SPA 跳转丢失首访 UTM；用户显式关闭隐私开关或检测到 DNT 时立刻清除两条存储键与内存快照。
3. **Desktop / CLI 安装与首次启动归因**（实现见 [`server/tracking.ts`](../server/tracking.ts)、[`desktop/src/sidecar.ts`](../desktop/src/sidecar.ts)、[`scripts/setup-mcp.ts`](../scripts/setup-mcp.ts)）：
   - `tracking-identity.json` 结构（位于 `~/.opentv/tracking-identity.json`，权限 `0600`，原子写入）：
     ```json
     {
       "installation_id": "<uuid>",
       "utm_source": "producthunt",
       "utm_medium": "launch",
       "created_at": "2026-12-15T00:00:00.000Z"
     }
     ```
   - 首次启动来源优先级：`OPENTV_UTM_SOURCE`（及可选 `OPENTV_UTM_*`）环境变量 → `OPENTV_INSTALL_ATTRIBUTION_FILE` → `~/.opentv/install-attribution.json` → `shared/install-attribution.json`（Electron 桌面端自动探测包内 `install-attribution.json`）。
   - **普通启动永不覆写已有首次归因**（与 OpenGame/OpenMotion `tracking/node.ts` 100% 一致）；仅显式执行 `npm run setup -- --host <host> --utm-source <channel>` 且遥测开启时才创建/更新 `utm_source` 并保留原 `installation_id`（缺少 `utm_source` 的局部参数不创建空 `utm_source` 身份，也不覆写已有值；归因路径固定对齐运行时 `getOpenTvConfigPath()`，不随 `--home` 偏移）。
   - 服务端通过 `BrowserTrackingRuntimeConfig.installUtm`（仅在遥测开启时只读透传，不触发磁盘写入）为桌面端 / 本地 Web 首访兜底 `first_touch`。
   - Web API 请求头透传：`web/src/api/client.ts` 在遥测激活且非 DNT 时通过独立头同时透传首访快照（`X-OpenTV-First-Utm-*` / `X-OpenTV-First-Referring-Domain`）与当前会话快照（`X-OpenTV-Utm-*` / `X-OpenTV-Referring-Domain` + `X-OpenTV-Utm-Scope: session`），服务端 `extractRequestTrackingContext()` 将两者合并写入后端业务事件（直接回访仅传 `X-OpenTV-First-*`，不误标 `session_utm_*`；会话切换时后端仍保留不可变的 `first_touch_source` / `first_utm_*`）。

### 5.2 事件公参归因字段字典

所有前后端与 MCP 事件（`page_view` / `element_clicked` / `work_created` / `generation_finished` / `workflow_run_finished` / `export_finished` / `turn_finished` / `tool_call_finished` / `account_sign_in_result`）在存在合法归因时自动附带以下字段（同时写入 `properties` 与标准 `context.attribution`）：

| 字段 | 来源 | 说明 |
| --- | --- | --- |
| `utm_source` | 生效归因（会话优先，否则首次） | 标准渠道标识，与数仓通用字段对齐 |
| `od_utm_source` | 同 `utm_source` | 公司 OpenDesign / OpenGame 数仓兼容字段 |
| `utm_medium` / `utm_campaign` / `utm_content` / `utm_term` | 生效归因 | 标准广告/活动维度（仅在当前生效触达中存在时上报） |
| `utm_ref` | 生效归因的 `ref` | 推荐人/分销标识 |
| `first_touch_source` / `first_utm_source` / `first_utm_medium` / `first_utm_campaign` / `first_utm_content` / `first_utm_term` / `first_utm_ref` | `first_touch` | 首次获客归因快照（长期不变） |
| `session_source` / `session_utm_source` / `session_utm_medium` / `session_utm_campaign` / `session_utm_content` / `session_utm_term` / `session_utm_ref` | `session_utm` | 当前会话归因快照 |
| `context.attribution` | Tracert 标准上下文 | 结构化归因对象（含 `utm_*`、`od_utm_source`、`referring_domain`、`first_touch`、`session`） |

### 5.3 出站转化链接与 `entry_id` 闭环串联

所有站内指向 OpenDesign Go / 官网套餐 / 订阅升级 / 积分充值的外链统一由 [`buildOpenDesignOutboundUrl`](../shared/tracking-config.ts) 与 [`AttributedOutboundLink`](../web/src/components/common/AttributedOutboundLink.tsx) 生成：

| URL 参数 | 值规范 | 用途 |
| --- | --- | --- |
| `od_origin` | 固定 `opentv` | 对齐 AMR `openDesignAmrSourceProductSchema` |
| `od_entry_source` | `opentv_<hook_id>` | 对齐 AMR `openDesignAmrEntrySourceSchema` |
| `od_entry_id` | 每次点击独立生成的 UUID v4 | 与 `element_clicked.properties.entry_id` **精确一致**，点击后自动轮换新 UUID |
| `od_entry_at` | 点击时刻 ISO-8601 UTC | 跨端点击-到达时间窗口校验 |
| `hook_id` | 闭集白名单 `OPENTV_HOOK_IDS` | 精确归因到具体页面与按钮位置 |
| `utm_source` | 固定 `opentv` | 客户端引流来源 |
| `utm_medium` | `pricing_modal` / `settings_account` / `settings_usage` 等 | 站内触点模块 |
| `utm_campaign` | `pricing` / `opendesign_go` / `billing_upgrade` / `billing_recharge` | 转化目标分类 |
| `od_placement_id` | 当前项目的模板 ID（可选） | 关闭归因时省略 |
| `plan` | 推荐套餐（可选，当前为 `plus`） | 关闭归因时省略 |
| `utm_content` | 同 `hook_id` | 细粒度按钮位 |

- **隐私退化规则**：当用户关闭遥测开关、开启 DNT/GPC、或环境强制关闭遥测时，`AttributedOutboundLink` 响应退化为干净目标 URL（不附带任何 `od_*` / `utm_*` 追踪参数），且点击不发送任何埋点。
- **闭集 `OPENTV_HOOK_IDS` 清单**：
  - 定价入口：`home_banner_pricing`、`sidebar_pricing`、`canvas_header_pricing`、`settings_usage_pricing`
  - 定价弹窗转化：`pricing_modal_plans`、`pricing_modal_upgrade`、`pricing_modal_recharge`、`pricing_modal_signin`
  - 设置中心账号与订阅：`settings_account_signin`、`settings_account_console`、`settings_subscription_manage`、`settings_subscription_recharge`
  - MCP 登录入口：`mcp_account_signin`（`surface=external_mcp`）。`opentv_account_login` 和 `opentv_account_status` 每次调用各记录一次 `tool_call_finished`。仅发起登录的调用绑定 `account_sign_in_result`，已登录、复用流程及轮询不重复计数。授权链接、凭据和 vela 输出不得上报。
  - 其他登录入口：`sidebar_signin`、`canvas_avatar_signin`、`model_manager_signin`、`session_expired_401`（节点或恢复条，复用 `account/signin_click`）
  - 多模态转化的 area / element（element 与 hook_id 相同）为 `canvas_node_error/node_402_topup`、`canvas_node_error/node_403_upgrade`、`model_picker/model_picker_upgrade`、`export_modal/export_first_upgrade`

### 5.4 仓库 README 与宣发外链规范

仓库文档中指向 `https://go.open-design.ai/` 的引流链接统一采用以下规范（已有自动化回归测试防漂移）：

- `README.md`：`https://go.open-design.ai/?utm_source=github&utm_medium=referral&utm_campaign=opentv&utm_content=readme_en`
- `README.zh-CN.md`：`https://go.open-design.ai/?utm_source=github&utm_medium=referral&utm_campaign=opentv&utm_content=readme_zh`
- `README.ja.md`：`https://go.open-design.ai/?utm_source=github&utm_medium=referral&utm_campaign=opentv&utm_content=readme_ja`
- `README.ko.md`：`https://go.open-design.ai/?utm_source=github&utm_medium=referral&utm_campaign=opentv&utm_content=readme_ko`
- `install.md`：`https://go.open-design.ai/?utm_source=github&utm_medium=referral&utm_campaign=opentv&utm_content=install_md`

---

## 6. 本地验证与联调

### 自动化验证（零线上污染）

```bash
npm run typecheck
npm run build
node --experimental-strip-types --test --test-reporter=spec tests/tracert-tracking.test.ts
```

[`tests/tracert-tracking.test.ts`](../tests/tracert-tracking.test.ts) 使用本地临时 Mock Collector（完整校验 Collector v1 `schema_version: 1` + `request_id` ACK 协议），覆盖：

1. 配置解析、敏感字段脱敏（含 `null`-prototype 对象）、HTML 注入转义与 `NODE_TEST_CONTEXT` 静默门禁；
2. 默认 `spmA: 9` 配置加载、空白 `.env` 占位符回退，以及显式未配置 / 环境变量锁定 / 自动化测试环境 / 磁盘配置损坏时的 fail-closed 与零磁盘身份写入；
3. 入站 UTM 白名单解析与 PII 清洗、首次/会话归因不串味、`tracking-identity.json` 首次留存与普通启动不覆写、显式安装写入及关闭遥测下零写盘；
4. 服务端 & MCP 上报、跨端 `X-Tracert-*` + `X-OpenTV-Utm-*` 透传、DNT 请求头拦截、`account_sign_in_result` `entry_id` 串联与 `/api/settings` 开关动态启停；
5. 出站 Pricing / Go / 升级 / 充值链接归因参数、关闭遥测退化为干净 URL、以及 `README.md` / `README.zh-CN.md` / `install.md` 外链规范检查；
6. Headless Chrome 实测未配置时零加载 `vendor-tracking` chunk、入站 UTM 落盘与二次访问 `first_touch` 保持不变、Pricing 链接 `od_entry_id` 与 `element_clicked.entry_id` 严格一致并自动轮换、关闭开关后清除 UTM 存储且链接退化为干净 URL。

### 手动联调（使用默认 `spmA=9`）

```bash
OPENTV_TRACERT_ENV=test npm run dev
```

打开 DevTools Network 过滤 `/t/events`（确认发往 `spmA: 9`、`environment: "test"`），确认返回 HTTP `200` 且 `results[].status === "accepted"`，再从数仓回读 `context.environment = 'test'`、`properties.product = 'opentv'` 与 `properties.utm_source` / `properties.od_utm_source` 的入库记录。
