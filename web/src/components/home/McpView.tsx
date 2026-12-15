import { DEFAULT_MCP_URL, DEFAULT_OPENTV_PORT } from '@shared/ports';
import { useMemo, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Bot,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  Layers,
  Loader2,
  Plug,
  RefreshCw,
  Search,
  ShieldCheck,
  Terminal,
  Wrench,
} from 'lucide-react';
import { Alert } from 'open-design-ui/alert';
import { Button } from 'open-design-ui/button';
import { Tabs, TabsIndicator, TabsList, TabsTrigger } from 'open-design-ui/tabs';
import {
  api,
  type McpCheckResponse,
  type McpClientConfig,
  type McpToolCategory,
} from '../../api/client';
import { useAppStore, useI18n } from '../../store/useAppStore';

type ToolFilterCategory = 'all' | McpToolCategory;

const CATEGORY_LABELS: Record<ToolFilterCategory, { zh: string; en: string }> = {
  all: { zh: '全部工具', en: 'All Tools' },
  project: { zh: '项目与诊断', en: 'Project & Doctor' },
  canvas: { zh: '画布编排', en: 'Canvas Graph' },
  asset: { zh: '资源管理', en: 'Assets & Media' },
  execution: { zh: '执行与模型', en: 'Run, Jobs & Models' },
  export: { zh: '导出与模板', en: 'Export & Templates' },
};

const FALLBACK_RESOURCES = [
  {
    uri: 'opentv://skills/director',
    name: 'opentv-director',
    title: 'OpenTV Director Skill',
    description: 'How coding agents operate an OpenTV local folder & MCP tools to build infinite-canvas video workflows.',
  },
  {
    uri: 'opentv://skills/short-drama',
    name: 'opentv-short-drama',
    title: '9:16 Short Drama Skill',
    description: 'End-to-end 9:16 vertical short drama production playbook (script -> keyframes -> H3/HappyWan -> TTS/BGM -> FFmpeg).',
  },
  {
    uri: 'opentv://skills/comic-drama',
    name: 'opentv-comic-drama',
    title: 'Motion Comic Skill',
    description: 'End-to-end motion comic production playbook (novel -> character sheet -> panels -> motion video -> FFmpeg).',
  },
  {
    uri: 'opentv://project/current/canvas',
    name: 'current-canvas',
    title: 'Current Active Canvas JSON',
    description: 'Live JSON snapshot of the active or most recently updated OpenTV project and its active canvas.',
  },
];

export function McpView() {
  const t = useI18n();
  const locale = useAppStore((s) => s.locale);
  const isZh = locale === 'zh-CN';
  const mcpConfig = useAppStore((s) => s.mcpConfig);
  const localAgents = useAppStore((s) => s.localAgents);
  const refreshAgents = useAppStore((s) => s.refreshAgents);
  const refreshMcpConfig = useAppStore((s) => s.refreshMcpConfig);
  const openModal = useAppStore((s) => s.openModal);

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [checkingMcp, setCheckingMcp] = useState(false);
  const [mcpCheck, setMcpCheck] = useState<McpCheckResponse | null>(null);
  const [mcpCheckError, setMcpCheckError] = useState<string | null>(null);
  const [setupTransport, setSetupTransport] = useState<'stdio' | 'http'>('stdio');
  const [installingHostId, setInstallingHostId] = useState<string | null>(null);
  const [hostInstallStatus, setHostInstallStatus] = useState<
    Record<string, { ok: boolean; message: string }>
  >({});
  const [toolCategory, setToolCategory] = useState<ToolFilterCategory>('all');
  const [toolSearch, setToolSearch] = useState('');

  const copyText = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1800);
    } catch {
      // ignore
    }
  };

  const runMcpSelfCheck = async () => {
    setCheckingMcp(true);
    setMcpCheckError(null);
    try {
      const result = await api.checkMcpConnection('both');
      setMcpCheck(result);
    } catch (error) {
      setMcpCheckError(error instanceof Error ? error.message : String(error));
    } finally {
      setCheckingMcp(false);
    }
  };

  const installToHost = async (client: McpClientConfig) => {
    const hostId = client.hostId ?? client.id;
    setInstallingHostId(client.id);
    try {
      const res = await api.setupMcpHost({
        host: hostId,
        transport: setupTransport,
        installSkills: true,
        verify: true,
      });
      const verified = res.verification?.ok;
      const toolCount = res.verification?.toolCount ?? mcpConfig?.tools?.length ?? 33;
      const target = res.setup.configFile ?? res.setup.launcherPath;
      const isHandoff = res.setup.registrationMode === 'agent-handoff';
      setHostInstallStatus((prev) => ({
        ...prev,
        [client.id]: {
          ok: res.setup.ok && verified !== false,
          message: isZh
            ? isHandoff
              ? verified
                ? `已生成受管启动器 ${res.setup.launcherPath}（握手通过，${toolCount} 个工具），请复制下方配置粘贴到 ${client.name}`
                : `已生成受管启动器 ${res.setup.launcherPath}${res.verification?.error ? `；握手提示：${res.verification.error}` : '（请复制下方配置粘贴到客户端）'}`
              : verified
                ? `已写入 ${target}（真实握手通过，${toolCount} 个工具）`
                : `已写入 ${target}${res.verification?.error ? `；握手提示：${res.verification.error}` : ''}`
            : isHandoff
              ? verified
                ? `Generated managed launcher ${res.setup.launcherPath} (${toolCount} tools verified). Paste the snippet below into ${client.name}.`
                : `Generated managed launcher ${res.setup.launcherPath}${res.verification?.error ? `; probe: ${res.verification.error}` : ''}. Paste the snippet below into ${client.name}.`
              : verified
                ? `Configured ${target} (handshake verified, ${toolCount} tools)`
                : `Configured ${target}${res.verification?.error ? `; probe: ${res.verification.error}` : ''}`,
        },
      }));
    } catch (error) {
      setHostInstallStatus((prev) => ({
        ...prev,
        [client.id]: {
          ok: false,
          message: error instanceof Error ? error.message : String(error),
        },
      }));
    } finally {
      setInstallingHostId(null);
    }
  };

  const endpointUrl = mcpConfig?.endpoint ?? DEFAULT_MCP_URL;
  const endpointPort = useMemo(() => {
    try {
      const parsed = new URL(endpointUrl);
      return parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
    } catch {
      return String(DEFAULT_OPENTV_PORT);
    }
  }, [endpointUrl]);
  const stdioCmd = mcpConfig?.stdioCommand ?? 'npm run mcp --silent';
  const timeoutSec = mcpConfig?.recommendedTimeoutSec ?? 1200;

  const clients: McpClientConfig[] = mcpConfig?.clients ?? [
    {
      id: 'claude-code',
      hostId: 'claude',
      name: 'Claude Code',
      format: 'json',
      pathHint: '~/.claude.json',
      setupCommand: 'npm run setup -- --host claude',
      supportsOneClickSetup: true,
      configText: JSON.stringify(
        { mcpServers: { opentv: { type: 'http', url: endpointUrl } } },
        null,
        2,
      ),
    },
    {
      id: 'codex',
      hostId: 'codex',
      name: 'Codex CLI',
      format: 'toml',
      pathHint: '~/.codex/config.toml',
      setupCommand: 'npm run setup -- --host codex',
      supportsOneClickSetup: true,
      configText: `[mcp_servers.opentv]\nurl = "${endpointUrl}"\ntool_timeout_sec = ${timeoutSec}`,
    },
    {
      id: 'antigravity',
      hostId: 'agy',
      name: 'Antigravity',
      format: 'json',
      pathHint: '~/.gemini/config/mcp_config.json',
      setupCommand: 'npm run setup -- --host agy',
      supportsOneClickSetup: true,
      configText: JSON.stringify(
        { mcpServers: { opentv: { url: endpointUrl, timeoutSeconds: timeoutSec } } },
        null,
        2,
      ),
    },
    {
      id: 'cursor',
      hostId: 'cursor',
      name: 'Cursor',
      format: 'json',
      pathHint: '~/.cursor/mcp.json',
      setupCommand: 'npm run setup -- --host cursor',
      supportsOneClickSetup: true,
      configText: JSON.stringify(
        { mcpServers: { opentv: { url: endpointUrl } } },
        null,
        2,
      ),
    },
  ];

  const [activeClientId, setActiveClientId] = useState<string>(clients[0]?.id ?? 'claude-code');
  const activeClient = clients.find((c) => c.id === activeClientId) ?? clients[0];
  const activeConfigText = activeClient
    ? setupTransport === 'http'
      ? activeClient.httpConfigText ?? activeClient.configText
      : activeClient.stdioConfigText ?? activeClient.configText
    : '';
  const activeSetupCommand = activeClient
    ? setupTransport === 'http'
      ? activeClient.httpSetupCommand ??
        (activeClient.setupCommand ? `${activeClient.setupCommand} --transport http` : undefined)
      : activeClient.stdioSetupCommand ?? activeClient.setupCommand
    : undefined;

  const tools = mcpConfig?.tools ?? [];
  const resources = mcpConfig?.resources?.length ? mcpConfig.resources : FALLBACK_RESOURCES;

  const categoryCounts = useMemo(() => {
    const counts: Record<ToolFilterCategory, number> = {
      all: tools.length,
      project: 0,
      canvas: 0,
      asset: 0,
      execution: 0,
      export: 0,
    };
    for (const tool of tools) {
      const cat = tool.category ?? 'canvas';
      counts[cat] = (counts[cat] ?? 0) + 1;
    }
    return counts;
  }, [tools]);

  const filteredTools = useMemo(() => {
    const q = toolSearch.trim().toLowerCase();
    return tools.filter((tool) => {
      if (toolCategory !== 'all' && (tool.category ?? 'canvas') !== toolCategory) {
        return false;
      }
      if (!q) return true;
      return (
        tool.name.toLowerCase().includes(q) ||
        (tool.title?.toLowerCase().includes(q) ?? false) ||
        (tool.description?.toLowerCase().includes(q) ?? false) ||
        (tool.params?.some((p) => p.toLowerCase().includes(q)) ?? false)
      );
    });
  }, [tools, toolCategory, toolSearch]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }} data-testid="mcp-hub-view">
      {/* Page Header */}
      <div className="otv-page-header">
        <div>
          <h1 className="otv-page-title">
            {isZh ? 'MCP · Headless 无头创作接入' : 'MCP · Headless Studio Hub'}
          </h1>
          <div className="otv-page-subtitle">
            {isZh
              ? '零扫码本地直连，将项目管理、无限画布编排、本地资源导入、异步任务监控与 FFmpeg 合成导出完整开放给外部 Agent（支持本地无并发限制）。'
              : 'Zero-OAuth local MCP server exposing full headless control over projects, infinite-canvas DAGs, asset imports, job tracking, and local FFmpeg exports.'}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexShrink: 0, flexWrap: 'wrap' }}>
          <Button
            type="button"
            variant="primary"
            size="lg"
            loading={checkingMcp}
            icon={checkingMcp ? undefined : <ShieldCheck size={14} aria-hidden="true" />}
            onClick={() => void runMcpSelfCheck()}
            data-testid="mcp-self-check-btn"
          >
            <span>
              {isZh
                ? checkingMcp
                  ? '握手中...'
                  : '真实握手自检'
                : checkingMcp
                  ? 'Checking...'
                  : 'Verify MCP'}
            </span>
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="lg"
            icon={<RefreshCw size={14} aria-hidden="true" />}
            onClick={() => {
              void refreshAgents();
              void refreshMcpConfig();
            }}
          >
            <span>{t.app.refresh}</span>
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="lg"
            icon={<Bot size={14} aria-hidden="true" />}
            onClick={() => openModal('settings', 'agents')}
          >
            <span>{t.settings.creativeAgent}</span>
          </Button>
        </div>
      </div>

      {/* Real Handshake Self-Check Result */}
      {(mcpCheck || mcpCheckError) && (
        <div className="otv-card otv-card-pad" style={{ gap: 10 }} data-testid="mcp-self-check-result">
          <div className="otv-form-row">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {mcpCheck?.ok && !mcpCheckError ? (
                <CheckCircle2 size={15} style={{ color: 'var(--otv-success)' }} />
              ) : (
                <AlertCircle size={15} style={{ color: 'var(--otv-danger)' }} />
              )}
              <strong>
                {isZh
                  ? mcpCheck?.ok && !mcpCheckError
                    ? 'MCP 真实协议握手自检通过（initialize → tools/list → resources/list → probe）'
                    : 'MCP 自检发现异常（敏感凭据已自动脱敏）'
                  : mcpCheck?.ok && !mcpCheckError
                    ? 'MCP Real Handshake Passed (initialize → tools/list → resources/list → probe)'
                    : 'MCP Self-Check Failed (secrets redacted)'}
              </strong>
            </div>
            {mcpCheck?.checkedAt && (
              <span className="otv-subtle" style={{ fontSize: 11 }}>
                {new Date(mcpCheck.checkedAt).toLocaleTimeString()}
              </span>
            )}
          </div>
          {mcpCheckError && (
            <Alert variant="error" className="w-full" description={mcpCheckError} />
          )}
          {mcpCheck && (
            <div className="otv-grid-2">
              {(['http', 'stdio'] as const).map((kind) => {
                const probe = mcpCheck[kind];
                if (!probe) return null;
                return (
                  <div
                    key={kind}
                    style={{
                      padding: 10,
                      borderRadius: 8,
                      background: 'var(--otv-surface-2)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                      fontSize: 12,
                    }}
                  >
                    <div className="otv-form-row">
                      <strong>{kind === 'http' ? 'Streamable HTTP (/mcp)' : 'Stdio MCP (mcp/index.ts)'}</strong>
                      <span className={`otv-badge ${probe.ok ? 'otv-badge-success' : ''}`}>
                        {probe.ok
                          ? `${probe.toolCount ?? 0} tools · ${probe.latencyMs}ms`
                          : probe.code ?? 'FAILED'}
                      </span>
                    </div>
                    {probe.ok ? (
                      <div className="otv-subtle" style={{ fontSize: 11 }}>
                        {probe.serverName} {probe.serverVersion ?? ''} · {probe.resourceCount ?? 0} resources
                        {typeof probe.projectCount === 'number' ? ` · ${probe.projectCount} projects` : ''}
                      </div>
                    ) : (
                      <div style={{ fontSize: 11, color: 'var(--otv-danger)', wordBreak: 'break-word' }}>
                        {probe.error}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Compact Headless Highlights Strip */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
          gap: 12,
        }}
      >
        <div className="otv-card otv-card-pad" style={{ gap: 4 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }} className="otv-subtle">
            <Wrench size={13} />
            <span>{isZh ? 'Headless 工具覆盖' : 'Headless Tool Surface'}</span>
          </div>
          <div style={{ fontSize: 'var(--od-text-title)', fontWeight: 700 }}>{tools.length || 33} Tools</div>
          <div className="otv-subtle" style={{ fontSize: 11.5 }}>
            {isZh ? '项目 · 节点 · 资源导入 · 任务 · FFmpeg 导出' : 'Projects · Nodes · Assets · Jobs · FFmpeg'}
          </div>
        </div>
        <div className="otv-card otv-card-pad" style={{ gap: 4 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }} className="otv-subtle">
            <Layers size={13} />
            <span>{isZh ? '兼容外部 Agent 宿主' : 'Supported Agent Hosts'}</span>
          </div>
          <div style={{ fontSize: 20, fontWeight: 700 }}>{clients.length}+ Hosts</div>
          <div className="otv-subtle" style={{ fontSize: 11.5 }}>
            Codex · Claude · Agy · Cursor · WorkBuddy · DeepSeek
          </div>
        </div>
        <div className="otv-card otv-card-pad" style={{ gap: 4 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }} className="otv-subtle">
            <Clock size={13} />
            <span>{isZh ? '长视频超时 & 并发保护' : 'Long Render & Safety'}</span>
          </div>
          <div style={{ fontSize: 20, fontWeight: 700 }}>{Math.round(timeoutSec / 60)} min</div>
          <div className="otv-subtle" style={{ fontSize: 11.5 }}>
            {isZh ? '零扫码 · 本地无并发限制 · SHA-256 乐观锁' : 'Zero OAuth · Local concurrency · SHA-256 CAS'}
          </div>
        </div>
        <div className="otv-card otv-card-pad" style={{ gap: 4 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }} className="otv-subtle">
            <BookOpen size={13} />
            <span>{isZh ? '内置 MCP 资源' : 'Built-In MCP Resources'}</span>
          </div>
          <div style={{ fontSize: 20, fontWeight: 700 }}>{resources.length} Resources</div>
          <div className="otv-subtle" style={{ fontSize: 11.5 }}>
            {isZh ? '导演 / 短剧 / 漫剧剧本与实时画布快照' : 'Director / Drama / Comic playbooks + live canvas'}
          </div>
        </div>
      </div>

      {/* Endpoint & Stdio Bar */}
      <div className="otv-grid-2">
        <div className="otv-card otv-card-pad" style={{ gap: 10 }}>
          <div style={{ fontWeight: 600, fontSize: 13 }}>{t.plugins.mcpEndpoint}</div>
          <div className="otv-kv-copy">
            <code title={endpointUrl}>{endpointUrl}</code>
            <Button
              type="button"
              variant="secondary"
              size="lg"
              icon={copiedId === 'endpoint' ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
              onClick={() => void copyText('endpoint', endpointUrl)}
            >
              <span>{copiedId === 'endpoint' ? t.app.copied : t.app.copy}</span>
            </Button>
          </div>
        </div>

        <div className="otv-card otv-card-pad" style={{ gap: 10 }}>
          <div style={{ fontWeight: 600, fontSize: 13 }}>{t.plugins.stdioCommand}</div>
          <div className="otv-kv-copy">
            <code title={stdioCmd}>{stdioCmd}</code>
            <Button
              type="button"
              variant="secondary"
              size="lg"
              icon={copiedId === 'stdio' ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
              onClick={() => void copyText('stdio', stdioCmd)}
            >
              <span>{copiedId === 'stdio' ? t.app.copied : t.app.copy}</span>
            </Button>
          </div>
        </div>
      </div>

      {/* Unified Tabbed MCP Client Setup Card */}
      {activeClient && (
        <section className="otv-card otv-card-pad" style={{ gap: 14 }}>
          <div className="otv-form-row" style={{ flexWrap: 'wrap', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
              <Plug size={15} className="otv-accent-text" />
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 600, fontSize: 14 }}>
                  {isZh ? '一键接入外部编码 Agent（MCP）' : 'Connect External Coding Agents (MCP)'}
                </div>
                {activeClient.pathHint && (
                  <div className="otv-subtle" style={{ fontSize: 11.5, marginTop: 1 }}>
                    {isZh ? '配置位置：' : 'Config target: '}
                    <span style={{ fontFamily: 'var(--otv-font-mono)' }}>{activeClient.pathHint}</span>
                  </div>
                )}
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <Tabs
                variant="pill"
                size="sm"
                value={setupTransport}
                onValueChange={(value) => setSetupTransport(value as 'stdio' | 'http')}
              >
                <TabsList aria-label="MCP Transport">
                  <TabsIndicator />
                  <TabsTrigger value="stdio">
                    {isZh ? '受管 Stdio' : 'Managed Stdio'}
                  </TabsTrigger>
                  <TabsTrigger value="http">HTTP (:{endpointPort})</TabsTrigger>
                </TabsList>
              </Tabs>
              <Button
                type="button"
                variant="primary"
                size="lg"
                loading={installingHostId === activeClient.id}
                disabled={installingHostId !== null}
                icon={installingHostId === activeClient.id ? undefined : <Download size={13} aria-hidden="true" />}
                onClick={() => void installToHost(activeClient)}
                data-testid="mcp-install-host-btn"
              >
                <span>
                  {isZh
                    ? installingHostId === activeClient.id
                      ? '写入中...'
                      : activeClient.supportsOneClickSetup === false
                        ? '生成受管启动器'
                        : '一键写入配置'
                    : installingHostId === activeClient.id
                      ? 'Installing...'
                      : activeClient.supportsOneClickSetup === false
                        ? 'Prepare Launcher'
                        : 'One-Click Install'}
                </span>
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="lg"
                icon={copiedId === activeClient.id ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                onClick={() => void copyText(activeClient.id, activeConfigText)}
              >
                <span>{copiedId === activeClient.id ? t.app.copied : t.plugins.copyConfig}</span>
              </Button>
            </div>
          </div>

          <Tabs
            variant="pill"
            size="sm"
            value={activeClient.id}
            onValueChange={(value) => setActiveClientId(String(value))}
            className="otv-od-tabs-wrap"
          >
            <TabsList aria-label="MCP Clients">
              {clients.map((client) => (
                <TabsTrigger key={client.id} value={client.id}>
                  {client.name}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>

          {activeSetupCommand && (
            <div className="otv-kv-copy">
              <code title={activeSetupCommand}>{activeSetupCommand}</code>
              <Button
                type="button"
                variant="secondary"
                size="lg"
                icon={copiedId === `cmd-${activeClient.id}` ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                onClick={() => void copyText(`cmd-${activeClient.id}`, activeSetupCommand)}
              >
                <span>{copiedId === `cmd-${activeClient.id}` ? t.app.copied : isZh ? '复制命令' : 'Copy CLI'}</span>
              </Button>
            </div>
          )}

          {hostInstallStatus[activeClient.id] && (
            <Alert
              variant={hostInstallStatus[activeClient.id]!.ok ? 'success' : 'error'}
              className="w-full"
              description={hostInstallStatus[activeClient.id]!.message}
            />
          )}

          <pre className="otv-code-block">{activeConfigText}</pre>
        </section>
      )}

      {/* Full Headless MCP Tool & Resource Catalog */}
      <section className="otv-card otv-card-pad" style={{ gap: 14 }} data-testid="mcp-tools-catalog">
        <div className="otv-form-row" style={{ flexWrap: 'wrap', gap: 10 }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>
              {isZh
                ? `Headless MCP 能力全景（${tools.length} Tools · ${resources.length} Resources）`
                : `Headless MCP Tool & Resource Catalog (${tools.length} Tools · ${resources.length} Resources)`}
            </h2>
            <div className="otv-subtle" style={{ fontSize: 12, marginTop: 2 }}>
              {isZh
                ? '覆盖建项目、导入本地素材、原子批量搭画布、执行与任务恢复、FFprobe 媒体验收与成片导出全流程。'
                : 'Complete programmable control across projects, local asset import, atomic canvas DAG authoring, job status, FFprobe checks, and MP4 export.'}
            </div>
          </div>
          <div style={{ position: 'relative', width: 280, maxWidth: '100%' }}>
            <Search
              size={13}
              style={{
                position: 'absolute',
                left: 10,
                top: '50%',
                transform: 'translateY(-50%)',
                color: 'var(--otv-text-subtle)',
                pointerEvents: 'none',
              }}
            />
            <input
              type="text"
              className="otv-input"
              style={{ width: '100%', paddingLeft: 28, fontSize: 12, height: 32 }}
              value={toolSearch}
              onChange={(e) => setToolSearch(e.target.value)}
              placeholder={isZh ? '筛选工具（如 doctor / import / stitch）...' : 'Filter tools (doctor, import, stitch)...'}
              data-testid="mcp-tool-search"
            />
          </div>
        </div>

        <Tabs
          variant="pill"
          size="sm"
          value={toolCategory}
          onValueChange={(value) => setToolCategory(value as ToolFilterCategory)}
          className="otv-od-tabs-wrap"
        >
          <TabsList aria-label="MCP Tool Categories">
            {(Object.keys(CATEGORY_LABELS) as ToolFilterCategory[]).map((cat) => (
              <TabsTrigger key={cat} value={cat}>
                {isZh ? CATEGORY_LABELS[cat].zh : CATEGORY_LABELS[cat].en} ({categoryCounts[cat]})
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>

        <div className="otv-grid-2">
          {filteredTools.map((tool) => (
            <div
              key={tool.name}
              style={{
                padding: 12,
                borderRadius: 10,
                background: 'var(--otv-surface-2)',
                border: '1px solid var(--otv-border)',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <div className="otv-form-row" style={{ gap: 8 }}>
                <code style={{ fontSize: 'var(--od-text-md)', fontWeight: 600, color: 'var(--otv-text-1)' }}>
                  {tool.name}
                </code>
                <span
                  className={`otv-badge ${
                    tool.destructive
                      ? ''
                      : tool.readOnly
                        ? 'otv-badge-success'
                        : 'otv-badge-accent'
                  }`}
                  style={
                    tool.destructive
                      ? { background: 'var(--otv-danger-soft)', color: 'var(--otv-danger)' }
                      : undefined
                  }
                >
                  {tool.destructive
                    ? isZh
                      ? '删除'
                      : 'Destructive'
                    : tool.readOnly
                      ? isZh
                        ? '只读'
                        : 'Read'
                      : isZh
                        ? '读写'
                        : 'Write'}
                </span>
              </div>
              {tool.description && (
                <div className="otv-muted" style={{ fontSize: 12, lineHeight: 1.5 }}>
                  {tool.description}
                </div>
              )}
              {tool.params && tool.params.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 2 }}>
                  {tool.params.slice(0, 6).map((param) => (
                    <span
                      key={param}
                      style={{
                        fontSize: 10.5,
                        fontFamily: 'var(--otv-font-mono)',
                        padding: '1px 6px',
                        borderRadius: 4,
                        background: 'var(--otv-surface-1)',
                        color: 'var(--otv-text-subtle)',
                        border: '1px solid var(--otv-border)',
                      }}
                    >
                      {param}
                    </span>
                  ))}
                  {tool.params.length > 6 && (
                    <span className="otv-subtle" style={{ fontSize: 10.5 }}>
                      +{tool.params.length - 6}
                    </span>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>

        {/* MCP Resources Strip */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 4 }}>
          <div style={{ fontWeight: 600, fontSize: 13 }}>
            {isZh ? `MCP 内置资源（${resources.length}）` : `MCP Resources (${resources.length})`}
          </div>
          <div className="otv-grid-2">
            {resources.map((res) => (
              <div
                key={res.uri}
                style={{
                  padding: 10,
                  borderRadius: 8,
                  background: 'var(--otv-surface-2)',
                  border: '1px solid var(--otv-border)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                }}
              >
                <div className="otv-form-row">
                  <code style={{ fontSize: 12, fontWeight: 600 }}>{res.uri}</code>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    icon={copiedId === res.uri ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                    onClick={() => void copyText(res.uri, res.uri)}
                  >
                    <span>{copiedId === res.uri ? t.app.copied : t.app.copy}</span>
                  </Button>
                </div>
                {res.description && (
                  <div className="otv-subtle" style={{ fontSize: 11.5, lineHeight: 1.45 }}>
                    {res.description}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Local Agent CLI Status */}
      <section style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>{t.plugins.localAgents}</h2>
        <div className="otv-grid-3">
          {localAgents.map((agent) => (
            <div key={agent.id} className="otv-card otv-card-pad" style={{ gap: 8 }}>
              <div className="otv-form-row">
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  <Terminal size={14} className="otv-accent-text" />
                  <span style={{ fontWeight: 600 }}>{agent.label}</span>
                </div>
                <span className={`otv-badge ${agent.installed ? 'otv-badge-success' : ''}`}>
                  {agent.installed ? t.plugins.installed : t.plugins.notInstalled}
                </span>
              </div>
              <div className="otv-subtle" style={{ fontSize: 11, fontFamily: 'var(--otv-font-mono)' }}>
                {agent.bin} {agent.version ? `· ${agent.version}` : ''}
              </div>
              <div className="otv-muted" style={{ fontSize: 12, lineHeight: 1.5 }}>
                {agent.description}
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
