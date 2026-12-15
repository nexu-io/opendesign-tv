# OpenTV Tracert 埋点上报文档

本文档为 `nexu-io/opentv` 仓库内 `@powerformer/tracert` 埋点集成的单一事实源，覆盖接入配置、隐私与环境门禁、跨端会话串联、事件总览、公参/私参字典及本地验收方式。事件命名参考公司《OpenDesign 埋点上报规范 v2》并与当前代码实现保持 1:1 一致。

---

## 1. 接入概览与上线配置

- **SDK**：`@powerformer/tracert@^0.10.1`
  - 浏览器 / Electron Renderer：`@powerformer/tracert`（原生单端模式，独立懒加载分包 `vendor-tracking`；未配置 `spmA` 时零下载、零初始化）
  - Node 服务端 / HTTP MCP / Stdio MCP：`@powerformer/tracert/node`（`TracertNode`）
- **默认采集入口**：`https://tracert-analytics.com/t/events`
- **基础配置文件**：[`shared/tracking-config.json`](../shared/tracking-config.json)

### 环境变量说明

| 环境变量 | 说明 | 生产建议值 | 测试建议值 |
| --- | --- | --- | --- |
| `OPENTV_TRACERT_SPM_A` | Tracert 站点标识（正整数或 1–256 字符非空串）；覆盖 `shared/tracking-config.json` 的 `spmA`。**留空且配置文件为 `null` 时安全关闭（0 上报）** | Prism 分配编号（待申请） | 同左 |
| `OPENTV_TRACERT_ENV` | 上报环境标签（`prod` / `production` 归一为 `prod`，`test` 为测试） | `prod` | `test`（必填，避免测试环境混入生产数仓） |
| `OPENTV_TRACERT_ENDPOINT` | 可选，覆盖采集地址（服务端仅允许绝对 `https://` 或 loopback `http://`；浏览器额外允许同源相对路径如 `/t/events`） | 留空（走默认地址） | 留空或指向本地 Mock Collector |
| `OPENTV_TELEMETRY` | 设为 `0` / `false` / `off` 时强制关闭全部端上报，并锁定设置页隐私开关 | 留空 | 留空 |
| `DO_NOT_TRACK` | 设为 `1` / `true` 时同 `OPENTV_TELEMETRY=0`，强制关闭并锁定开关 | 留空 | 留空 |

### 上线前 Prism 配置清单

当前线上 Prism `spm-a`（`v2.6.0`）已占用 `1–8`，尚未为 OpenTV 分配独立 `spmA`。正式开启上报前，需在 Prism `spm-a` 新增站点并更新 `shared/tracking-config.json`（或部署环境变量）：

- 建议 `app_name`：`open-tv`（下一空闲编号如 `9`）
- 建议 `allowed_origins`：`https://opendesign.tv`、`https://www.opendesign.tv`、`https://*.powerformer.net`、`http://localhost:*`、`http://[::1]:*`、`http://127.*.*.*:*` 及私网开发段

---

## 2. 身份模型、跨端串联与隐私红线

### 跨端身份与会话关联

| 端 | `surface` | `anonymous_id` / `device_id` | `session_id` | `user_id` | 持久化 / 队列 |
| --- | --- | --- | --- | --- | --- |
| Web 浏览器 | `web` | Tracert 浏览器匿名 ID | Tracert 浏览器 30 分钟跨 Tab 会话 | 登录 OpenDesign Go 后通过 `identify(userId)` 绑定，登出 `reset()` | `identity: localStorage`、`queueStorage: sessionStorage` |
| Electron 桌面壳 | `desktop`（检测到 `window.__OPENTV_DESKTOP__`） | 同上 | 同上 | 同上 | `identity: localStorage`、`queueStorage: localStorage`（支持关窗重开补报） |
| Node 服务端 API | `web` / `desktop`（读取 `X-OpenTV-Surface`） / `server` | 优先复用请求头 `X-Tracert-Anonymous-Id`；缺省回退 `~/.opentv/tracking-identity.json` 惰性生成的 `installation_id` | 优先复用请求头 `X-Tracert-Session-Id`；缺省回退进程会话 UUID | 同步读取 `getCachedAccountUserId()` | 内存队列；`server.close()` 优雅 `shutdown(3000)` 排空 |
| HTTP / Stdio MCP | `external_mcp` | HTTP 优先读请求头，否则回退 `installation_id`；Stdio 用 `installation_id` | HTTP 优先读请求头，否则进程会话 UUID | 同上 | 内存队列；退出时 `shutdown(3000)` 排空，零 `stdout` 输出 |

- 浏览器端启用 `httpPropagation` 插件（`targets: [window.location.origin]`，排除 `/api/events` SSE 与 `/api/tracking/config`），自动向同源 `/api/*` 注入 `X-Tracert-Session-Id` 与 `X-Tracert-Anonymous-Id`，使前端 `page_view` / `element_clicked` 与后端 `work_created` / `generation_finished` / `export_finished` 共享同一会话链路。

### 隐私开关与防漏门禁

1. **用户开关**：设置中心 `隐私与数据 → 帮助改进 OpenTV`（`userSettings.telemetryEnabled`，新安装默认 `true`，已有配置原值保留）。
   - 关闭后：浏览器立即调用 `tracert.setConsent('denied')` 清空内存队列与 outbox；服务端同步销毁 `TracertNode`；长驻 Stdio MCP 通过检测 `config.json` 的 `mtime` 自动停报。
   - 若启动期拉取 `/api/settings` 失败或本地 `config.json` 损坏，均 **fail-closed（不采集、不覆写已有 `denied` 决定）**。
2. **DNT / GPC 联动**：浏览器检测到 `navigator.doNotTrack === '1'` 时暂停前端采集、锁定设置页开关，并向 API 附带 `X-OpenTV-DNT: 1`；服务端识别 `DNT: 1`、`Sec-GPC: 1`、`X-OpenTV-DNT: 1` 并跳过对应请求的上报。
3. **测试与 CI 隔离**：检测到 `NODE_ENV=test`、`NODE_TEST_CONTEXT`、`JEST_WORKER_ID`、`VITEST`、`CI=true|1` 或 `process.execArgv` 含 `--test` / `--test-*` 时自动关闭上报，且禁用/未配置状态下**不会向磁盘写入 `tracking-identity.json`**。
4. **字段脱敏红线**：前后端统一经过 [`sanitizeTrackingProperties`](../shared/tracking-config.ts) 递归过滤，**严禁采集**以下敏感键名（忽略大小写）：
   `prompt`, `prompts`, `systemPrompt`, `negativePrompt`, `dialogue`, `dialogueText`, `script`, `content`, `message`, `apiKey`, `token`, `accessToken`, `secret`, `password`, `email`, `authorization`, `cookie`, `rootDir`, `filePath`, `absPath`, `stderr`, `stdout`。

---

## 3. 事件总览

| 事件名 | 层 | 上报端 | 触发时机 | 代码位置 | 支撑指标 |
| --- | --- | --- | --- | --- | --- |
| `page_view` | 界面（SDK 自动） | Web / Desktop 前端 | History 路由首次到达及每次软路由切换（`/`, `/projects`, `/assets`, `/skills`, `/mcp-hub`, `/plugins`, `/usage`, `/academy`, `/featured`, `/challenge`, `/settings/:section`, `/projects/:id/canvas/:cid`, `/projects/:id/storyboard/:cid`） | [`web/src/tracking/tracert.ts`](../web/src/tracking/tracert.ts)（`pageViews({ mode: 'history' })`） | DAU / UV、页面到达与路由转化 |
| `page_engagement` | 界面（SDK 自动） | Web / Desktop 前端 | 前台活跃停留心跳（15s 间隔，分析侧按 `engagement_id` 取最大 `sample_seq`） | [`web/src/tracking/tracert.ts`](../web/src/tracking/tracert.ts)（`pageViews.engagement`） | 页面有效停留时长 |
| `page_performance` | 性能（SDK 自动） | Web / Desktop 前端 | 硬加载 Web Vitals（TTFB/FCP/LCP/CLS/INP）、软路由绘制耗时与长任务（`load+final` 两阶段快照） | [`web/src/tracking/tracert.ts`](../web/src/tracking/tracert.ts)（`webPerformance`） | 首屏与切页性能监控 |
| `element_clicked` | 界面交互 | Web / Desktop 前端 | 关键创作/配置/登录交互触发时（统一收口在 Zustand Store Action 入口，避免多按钮重复上报） | [`web/src/store/useAppStore.ts`](../web/src/store/useAppStore.ts) | 核心功能点击意图与漏斗起点 |
| `work_created` | 业务事实 | Node 服务端 | 项目创建、模板实例化、本地目录关联或 `.opentv.zip` 导入成功 | [`server/index.ts`](../server/index.ts) | 发起创作数、入口来源分布、模板复用率 |
| `generation_finished` | 业务事实 | Node 服务端 | 单个画布节点执行到达终态（`success` / `failure` / `cancelled`） | [`server/index.ts`](../server/index.ts)（`POST .../nodes/:nid/run`） | 节点生成成功率、模型分布、耗时与估算成本 |
| `workflow_run_finished` | 业务事实 | Node 服务端 | 画布整条工作流批量执行到达终态（`success` / `failure` / `cancelled`） | [`server/index.ts`](../server/index.ts)（`POST .../canvases/:cid/run`） | 端到端批量出片成功率与耗时 |
| `export_finished` | 业务事实 | Node 服务端 | FFmpeg 成片拼接（`video_stitch`）或项目归档导出（`project_zip`）到达终态 | [`server/index.ts`](../server/index.ts)（`POST .../stitch`, `GET .../export`） | 成片导出成功率与交付转化 |
| `turn_finished` | 业务事实 | Node 服务端 | Agent 会话单轮对话到达终态（`success` / `failure`） | [`server/index.ts`](../server/index.ts)（`POST .../agent/sessions/:sid/messages`） | Agent 对话成功率与各 Agent/模式占比 |
| `tool_call_finished` | 业务事实 | Node 服务端 / Stdio MCP | 28 个 MCP 工具任意一次调用返回（`success` / `failure`） | [`server/mcp/tools.ts`](../server/mcp/tools.ts)（`callOpenTvMcpTool`） | MCP 工具调用分布、成功率与外部 Agent 生态渗透 |

---

## 4. 公参与私参字典

### 4.1 公共属性（所有业务事件自动附带）

| 字段 | 类型 | 枚举 / 说明 | 所在位置 |
| --- | --- | --- | --- |
| `product` | `string` | 固定 `'opentv'`（用于数仓与其他 OpenDesign 产品隔离） | `properties.product` / `context.runtime` |
| `surface` | `string` | `'web' \| 'desktop' \| 'external_mcp' \| 'server'` | `properties.surface` / `context.runtime` |
| `locale` | `string` | `'zh-CN' \| 'en-US'`（仅浏览器端） | `context.browser.locale` |
| `environment` | `string` | `'prod' \| 'test'` | `context.environment` |
| `app_version` | `string` | 来自 `package.json`（上限 128 字符） | `context.app_version` |
| `sdk.name` | `string` | `'tracert-browser'` / `'tracert-node'` / `'tracert-mcp-stdio'` | `context.sdk.name` |

### 4.2 `element_clicked` 点位清单

| `area` | `element` | 额外维度字段 | 触发入口 |
| --- | --- | --- | --- |
| `project_create` | `create_blank` | `project_kind`、`aspect_ratio`、`has_initial_prompt`（boolean） | 首页/顶部栏新建空白项目 |
| `project_create` | `create_from_template` | `template_id` | 模板/社区一键创建项目 |
| `workspace_chrome` | `switch_view_mode` | `view_mode`（`'canvas' \| 'storyboard'`） | 切换无限画布 / 故事板视图 |
| `overlay` | `open_modal` | `modal_kind`（`'pricing' \| 'export' \| 'shortcuts' \| 'help' \| 'link-folder' \| 'settings'`） | 打开弹窗或设置中心 |
| `settings_providers` | `save_provider` | `provider_kind`、`enabled`（boolean） | 保存模型供应商配置（不含 API Key） |
| `settings_providers` | `test_provider` | `provider_id` | 测试模型供应商连通性 |
| `account` | `signin_click` | — | 点击登录 OpenDesign Go |
| `account` | `signout_click` | — | 点击退出登录 |
| `skill_marketplace` | `filter_category` | `category`（`'all'` 或 7 大赛道 ID） | 技能市场切换赛道分类筛选 |
| `skill_marketplace` | `view_detail` | `skill_id`（自定义本地导入技能统一脱敏为 `'custom'`）、`category`、`origin`（`'official' \| 'hosted' \| 'custom'`） | 打开技能详情与源码预览弹窗 |
| `skill_marketplace` | `install_skill` | `skill_id`（官方 ID、`'all'` 或 `'custom'`）、`host`、`scope`（`'single' \| 'all'`） | 一键安装单个或全部技能到本机 Agent 目录 |
| `skill_marketplace` | `toggle_skill` | `skill_id`（自定义技能脱敏为 `'custom'`）、`enabled`（boolean） | 启用或停用技能对 MCP 与 `/` 入口的开放 |
| `skill_marketplace` | `import_custom_skill` | `category`、`file_count`（不含本地路径与自定义目录名） | 导入本地自定义 Skill 目录成功 |
| `skill_marketplace` | `mount_skill` | `skill_id`（自定义技能脱敏为 `'custom'`）、`source`（`'marketplace' \| 'home_slash' \| 'agent_slash'`） | 将技能挂载到首页或画布 Agent 对话框 |

### 4.3 服务端与 MCP 终态事件私参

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
  - `tool_name`: `string`（必填，22 个 `opentv_*` MCP 工具名）
  - `transport`: `'http' | 'stdio'`（必填）
  - `duration_ms`: `number`（必填）
  - `outcome`: `'success' | 'failure'`（必填）
  - `error_category`: `string`（可选，同上）

---

## 5. 本地验证与联调

### 自动化验证（零线上污染）

```bash
npm run typecheck
npm run build
node --experimental-strip-types --test --test-reporter=spec tests/tracert-tracking.test.ts
```

[`tests/tracert-tracking.test.ts`](../tests/tracert-tracking.test.ts) 使用本地临时 Mock Collector（完整校验 Collector v1 `schema_version: 1` + `request_id` ACK 协议），覆盖：

1. 配置解析、敏感字段脱敏（含 `null`-prototype 对象）、HTML 注入转义与 `NODE_TEST_CONTEXT` 静默门禁；
2. 未配置 `spmA` / 环境变量锁定 / 磁盘配置损坏时的 fail-closed 与零磁盘身份写入；
3. 服务端 & MCP 上报、跨端 `X-Tracert-*` 会话关联、DNT 请求头拦截与 `/api/settings` 开关动态启停；
4. Headless Chrome 实测未配置时零加载 `vendor-tracking` chunk、配置后自动上报 `page_view`、前后端会话 ID 一致及设置页关闭开关后零上报。

### 手动联调（分配 `spmA` 后）

```bash
OPENTV_TRACERT_SPM_A=<分配的编号> OPENTV_TRACERT_ENV=test npm run dev
```

打开 DevTools Network 过滤 `/t/events`，确认返回 HTTP `200` 且 `results[].status === "accepted"`，再从数仓回读 `context.environment = 'test'` 与 `properties.product = 'opentv'` 的入库记录。
