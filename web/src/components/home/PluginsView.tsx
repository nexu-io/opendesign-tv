import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Bot,
  Check,
  Copy,
  Plug,
  RefreshCw,
  Settings2,
  Sparkles,
} from 'lucide-react';
import { Button, buttonClasses, buttonSizes } from 'open-design-ui/button';
import { Link, useNavigate } from 'react-router';
import type {
  AgentPluginId,
  FeishuCheckResult,
  FeishuPluginPublicConfig,
  PluginCatalogItem,
} from '@shared/types';
import { api } from '../../api/client';
import { buildWorkspacePath, homeTabToPath } from '../../router/paths';
import { useAppStore, useI18n } from '../../store/useAppStore';
import { trackUiClick } from '../../tracking/tracert';
import { PluginDetailModal } from './PluginDetailModal';
import { PluginImporterWorkbench, type ImporterTab } from './PluginImporterWorkbench';
import { PluginLogo } from './PluginLogo';

const BUILT_IN_SKILLS = [
  {
    id: 'opentv-director',
    name: 'opentv-director',
    titleZh: 'OpenTV 无限画布导演技能',
    titleEn: 'OpenTV Canvas Director Skill',
    descZh: '将自然语言创意直接转化为画布节点工作流（文本 -> 分镜 -> 关键帧 -> 视频 -> 配音 -> FFmpeg 合成）。',
    descEn: 'Convert natural language ideas into wired canvas DAG workflows and run generation via MCP.',
  },
  {
    id: 'opentv-short-drama',
    name: 'opentv-short-drama',
    titleZh: '9:16 竖屏短剧全流程技能',
    titleEn: '9:16 Vertical Short Drama Playbook',
    descZh: '3秒黄金钩子开场、角色一致性、H3/HappyWan 低成本生视频与竖屏字幕安全区排版。',
    descEn: 'End-to-end vertical short drama pipeline with 3s viral hooks, H3/HappyWan clips, and FFmpeg merge.',
  },
  {
    id: 'opentv-comic-drama',
    name: 'opentv-comic-drama',
    titleZh: '国风/二次元漫剧制作技能',
    titleEn: 'Motion Comic Production Playbook',
    descZh: '小说/脚本拆解 -> Nano Banana 3 / GPT Image 2.6 定妆与条漫帧 -> 动效视频与旁白成片。',
    descEn: 'Novel-to-comic pipeline using Nano Banana 3 character sheets, dynamic panels, and voiceover.',
  },
];

const FALLBACK_PLUGINS: PluginCatalogItem[] = [
  {
    id: 'local-folder-sync',
    status: 'active',
    category: 'workspace',
    version: '1.0.0',
    titleZh: '本地文件夹双向同步 & 项目包',
    titleEn: 'Local Folder Sync & .opentv.zip',
    descZh: '挂载任意本地目录并通过 fs.watch 实时双向同步画布 JSON、素材与会话，支持单文件 .opentv.zip 打包迁移。',
    descEn: 'Mount any local folder with live fs.watch canvas/asset sync and portable .opentv.zip archives.',
    capabilities: ['link-folder', 'fs-watch', 'zip-archive'],
  },
  {
    id: 'feishu-doc-importer',
    status: 'active',
    category: 'document',
    version: '1.1.0',
    skillName: 'feishu',
    titleZh: '飞书',
    titleEn: 'Feishu / Lark',
    descZh: '读取飞书云文档、Wiki、多维表格（Base）与电子表格（Sheets）分镜表，支持画布 Agent 对话按需授权与一键导入剧本/分镜节点和角色设定集。',
    descEn: 'Read Feishu / Lark Docs, Wiki, Bitable (/base/), and Spreadsheets (/sheets/) via local lark-cli or OpenAPI — use directly in Canvas Agent or structured importer.',
    capabilities: ['lark-cli', 'feishu-openapi', 'docx', 'wiki', 'base', 'sheets', 'agent-plugin', 'entity-extract'],
  },
  {
    id: 'web-markdown-importer',
    status: 'active',
    category: 'document',
    version: '1.0.0',
    skillName: 'markdown-script',
    titleZh: 'Markdown 剧本导入',
    titleEn: 'Markdown & Script Importer',
    descZh: '零凭据开箱即用：支持直接粘贴 Markdown 剧本、上传本地 .md/.txt 文件或挂载到画布 Agent，自动解析分镜结构与角色设定集。',
    descEn: 'Zero-config importer for pasted Markdown or local .md/.txt scripts — auto-extracts titles, shot sections, and story entities straight into a canvas.',
    capabilities: ['markdown-paste', 'file-upload', 'shot-parse', 'entity-extract', 'agent-plugin'],
  },
];

export function PluginsView() {
  const t = useI18n();
  const navigate = useNavigate();
  const locale = useAppStore((s) => s.locale);
  const isZh = locale === 'zh-CN';
  const mcpConfig = useAppStore((s) => s.mcpConfig);
  const refreshAgents = useAppStore((s) => s.refreshAgents);
  const refreshMcpConfig = useAppStore((s) => s.refreshMcpConfig);
  const openModal = useAppStore((s) => s.openModal);
  const launchPluginInAgent = useAppStore((s) => s.launchPluginInAgent);
  const pushToast = useAppStore((s) => s.pushToast);

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [plugins, setPlugins] = useState<PluginCatalogItem[]>(FALLBACK_PLUGINS);
  const [feishuConfig, setFeishuConfig] = useState<FeishuPluginPublicConfig | null>(null);
  const [feishuStatus, setFeishuStatus] = useState<FeishuCheckResult | null>(null);
  const [checkingFeishu, setCheckingFeishu] = useState(false);
  const [activeTab, setActiveTab] = useState<ImporterTab>('feishu');
  const [showConfigPanel, setShowConfigPanel] = useState(false);
  const [detailPluginId, setDetailPluginId] = useState<AgentPluginId | null>(null);
  const workbenchRef = useRef<HTMLDivElement | null>(null);

  const loadPlugins = useCallback(async (includeCheck = true) => {
    setCheckingFeishu(includeCheck);
    try {
      const list = await api.listPlugins(includeCheck);
      if (Array.isArray(list) && list.length > 0) {
        setPlugins(list);
        const feishu = list.find((p) => p.id === 'feishu-doc-importer');
        if (feishu?.config) setFeishuConfig(feishu.config);
        if (feishu?.feishuStatus) setFeishuStatus(feishu.feishuStatus);
      }
    } catch {
      // Fall back to static catalog on offline/error
    } finally {
      setCheckingFeishu(false);
    }
  }, []);

  useEffect(() => {
    void loadPlugins(true);
  }, [loadPlugins]);

  const refreshFeishuCheck = useCallback(async (verifyOpenApi = false): Promise<FeishuCheckResult | null> => {
    setCheckingFeishu(true);
    try {
      const status = await api.checkFeishuPlugin(verifyOpenApi);
      setFeishuStatus(status);
      return status;
    } catch {
      return null;
    } finally {
      setCheckingFeishu(false);
    }
  }, []);

  const focusWorkbench = (tab: ImporterTab, openConfig = false) => {
    setActiveTab(tab);
    if (openConfig) setShowConfigPanel(true);
    trackUiClick('plugins', 'open_importer', {
      plugin_id: tab === 'feishu' ? 'feishu-doc-importer' : 'web-markdown-importer',
    });
    workbenchRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };

  const copyText = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1800);
    } catch {
      // ignore
    }
  };

  const openPluginDetail = (pluginId: AgentPluginId) => {
    setDetailPluginId(pluginId);
    trackUiClick('plugins', 'open_plugin_detail', { plugin_id: pluginId });
  };

  const handleLaunchInAgent = async (pluginId: AgentPluginId, prompt?: string) => {
    try {
      const { projectId, canvasId } = await launchPluginInAgent({
        pluginId,
        prompt,
      });
      setDetailPluginId(null);
      void navigate(buildWorkspacePath(projectId, 'canvas', canvasId));
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Failed to open canvas', 'error');
    }
  };

  const detailPlugin = detailPluginId
    ? plugins.find((p) => p.id === detailPluginId) ??
      FALLBACK_PLUGINS.find((p) => p.id === detailPluginId) ??
      null
    : null;

  const toolCount = mcpConfig?.tools?.length ?? 33;
  const hostCount = mcpConfig?.clients?.length ?? 8;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }} data-testid="plugins-view">
      <div className="otv-page-header">
        <div>
          <h1 className="otv-page-title">{t.plugins.title}</h1>
          <div className="otv-page-subtitle">{t.plugins.subtitle}</div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexShrink: 0, flexWrap: 'wrap' }}>
          <Button
            type="button"
            variant="secondary"
            size="lg"
            icon={<RefreshCw size={14} aria-hidden="true" />}
            onClick={() => {
              void refreshAgents();
              void refreshMcpConfig();
              void loadPlugins(true);
            }}
          >
            <span>{t.app.refresh}</span>
          </Button>
          <Button
            type="button"
            variant="primary"
            size="lg"
            icon={<Bot size={14} aria-hidden="true" />}
            onClick={() => openModal('settings', 'agents')}
          >
            <span>{t.settings.creativeAgent}</span>
          </Button>
        </div>
      </div>

      {/* Dedicated MCP Hub Cross-Link Banner */}
      <section className="otv-card otv-card-pad" style={{ gap: 12 }}>
        <div className="otv-form-row" style={{ flexWrap: 'wrap', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <Plug size={18} className="otv-accent-text" />
            <div>
              <div style={{ fontWeight: 600, fontSize: 14 }}>
                {isZh ? 'MCP 无头接入中心已独立升级' : 'Dedicated Headless MCP Hub'}
              </div>
              <div className="otv-subtle" style={{ fontSize: 12, marginTop: 2 }}>
                {isZh
                  ? `含 ${toolCount} 个 Headless MCP 工具全景（含飞书文档直读导入）、${hostCount} 个外部 Agent 宿主一键写入与实时握手自检。`
                  : `Explore all ${toolCount} headless MCP tools (including Feishu doc import), ${hostCount} agent host configs, and real-time handshake checks.`}
              </div>
            </div>
          </div>
          <Link
            to={homeTabToPath('mcp')}
            data-odui-component="button"
            className={buttonClasses('primary', buttonSizes.lg)}
            data-testid="goto-mcp-hub"
          >
            <span>{isZh ? '前往 MCP 页面' : 'Open MCP Hub'}</span>
            <ArrowRight size={14} aria-hidden="true" />
          </Link>
        </div>
      </section>

      {/* Workspace & Document Plugins */}
      <section style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>
          {t.plugins.workspaceSection}
        </h2>
        <div className="otv-grid-3">
          {plugins.map((plugin) => {
            const isActive = plugin.status === 'active';
            const isFeishu = plugin.id === 'feishu-doc-importer';
            const isMarkdown = plugin.id === 'web-markdown-importer';
            const isFolderSync = plugin.id === 'local-folder-sync';

            const feishuReadyLabel =
              isFeishu && feishuStatus
                ? feishuStatus.recommendedMode === 'lark-cli'
                  ? 'lark-cli'
                  : feishuStatus.recommendedMode === 'openapi'
                    ? 'OpenAPI'
                    : isZh
                      ? '待配置'
                      : 'Setup'
                : null;

            return (
              <div
                key={plugin.id}
                className="otv-card otv-card-pad"
                style={{ gap: 'var(--od-space-10)', justifyContent: 'space-between' }}
                data-testid={`plugin-card-${plugin.id}`}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--od-space-10)' }}>
                  <div className="otv-form-row" style={{ gap: 'var(--od-space-10)', alignItems: 'flex-start' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-10)', minWidth: 0 }}>
                      <PluginLogo pluginId={plugin.id} size={40} />
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--od-space-2)', minWidth: 0 }}>
                        <strong style={{ fontSize: 'var(--od-text-md)', lineHeight: 1.3 }}>
                          {isZh ? plugin.titleZh : plugin.titleEn}
                        </strong>
                        {plugin.version && (
                          <span className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)' }}>
                            v{plugin.version}
                            {plugin.skillName ? ` · ${plugin.skillName}` : ''}
                          </span>
                        )}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 'var(--od-space-4)', alignItems: 'center', flexShrink: 0 }}>
                      {feishuReadyLabel && (
                        <span
                          className={`otv-badge ${
                            feishuStatus?.ok ? 'otv-badge-accent' : 'otv-badge-warning'
                          }`}
                        >
                          {feishuReadyLabel}
                        </span>
                      )}
                      <span
                        className={`otv-badge ${isActive ? 'otv-badge-success' : ''}`}
                        data-testid={`plugin-status-${plugin.id}`}
                      >
                        {isActive ? t.plugins.activeBadge : t.plugins.plannedBadge}
                      </span>
                    </div>
                  </div>
                  <div className="otv-muted" style={{ fontSize: 'var(--od-text-sm)', lineHeight: 1.55 }}>
                    {isZh ? plugin.descZh : plugin.descEn}
                  </div>
                </div>

                <div style={{ display: 'flex', gap: 'var(--od-space-8)', flexWrap: 'wrap', marginTop: 'var(--od-space-4)' }}>
                  {isFolderSync && (
                    <Button
                      type="button"
                      variant="secondary"
                      size="md"
                      onClick={() => openModal('link-folder')}
                    >
                      <span>{t.plugins.openFolderSync}</span>
                    </Button>
                  )}
                  {isFeishu && (
                    <>
                      <Button
                        type="button"
                        variant="primary"
                        size="md"
                        onClick={() => openPluginDetail('feishu-doc-importer')}
                        data-testid="plugin-action-feishu-use"
                      >
                        <span>{t.plugins.usePlugin}</span>
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        size="md"
                        onClick={() => focusWorkbench('feishu', false)}
                        data-testid="plugin-action-feishu-import"
                      >
                        <span>{t.plugins.openFeishuImporter}</span>
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="md"
                        icon={<Settings2 size={12} aria-hidden="true" />}
                        onClick={() => focusWorkbench('feishu', true)}
                        data-testid="plugin-action-feishu-config"
                      >
                        <span>{t.plugins.configureFeishu}</span>
                      </Button>
                    </>
                  )}
                  {isMarkdown && (
                    <>
                      <Button
                        type="button"
                        variant="primary"
                        size="md"
                        onClick={() => openPluginDetail('web-markdown-importer')}
                        data-testid="plugin-action-markdown-use"
                      >
                        <span>{t.plugins.usePlugin}</span>
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        size="md"
                        onClick={() => focusWorkbench('markdown', false)}
                        data-testid="plugin-action-markdown-import"
                      >
                        <span>{t.plugins.openMarkdownImporter}</span>
                      </Button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Interactive Script Importer Workbench */}
      <div ref={workbenchRef}>
        <PluginImporterWorkbench
          activeTab={activeTab}
          onTabChange={(tab) => {
            if (tab !== activeTab) {
              setActiveTab(tab);
              trackUiClick('plugins', 'open_importer', {
                plugin_id: tab === 'feishu' ? 'feishu-doc-importer' : 'web-markdown-importer',
              });
            }
          }}
          feishuStatus={feishuStatus}
          feishuConfig={feishuConfig}
          checkingFeishu={checkingFeishu}
          onRefreshFeishuCheck={refreshFeishuCheck}
          onConfigSaved={(saved) => setFeishuConfig(saved)}
          showConfigPanel={showConfigPanel}
          onToggleConfigPanel={() => setShowConfigPanel((prev) => !prev)}
        />
      </div>

      {/* Built-in Skills */}
      <section style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>{t.plugins.builtInSkills}</h2>
        <div className="otv-grid-3">
          {BUILT_IN_SKILLS.map((skill) => {
            const uri = `opentv://skills/${skill.id.replace('opentv-', '')}`;
            return (
              <div key={skill.id} className="otv-card otv-card-pad" style={{ gap: 8 }}>
                <div className="otv-form-row">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Sparkles size={15} className="otv-accent-text" />
                    <strong style={{ fontSize: 13 }}>{isZh ? skill.titleZh : skill.titleEn}</strong>
                  </div>
                  <span className="otv-badge otv-badge-accent">SKILL.md</span>
                </div>
                <div className="otv-muted" style={{ fontSize: 12, lineHeight: 1.55 }}>
                  {isZh ? skill.descZh : skill.descEn}
                </div>
                <div className="otv-form-row" style={{ marginTop: 'var(--od-space-2)' }}>
                  <code style={{ fontSize: 'var(--od-text-xs)', color: 'var(--otv-text-3)' }}>{uri}</code>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    icon={copiedId === uri ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                    onClick={() => void copyText(uri, uri)}
                  >
                    <span>{copiedId === uri ? t.app.copied : t.app.copy}</span>
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {detailPlugin && (
        <PluginDetailModal
          plugin={detailPlugin}
          feishuStatus={feishuStatus}
          checkingFeishu={checkingFeishu}
          onClose={() => setDetailPluginId(null)}
          onRefreshFeishuCheck={() => refreshFeishuCheck(false)}
          onLaunchInAgent={handleLaunchInAgent}
          onOpenWorkbench={(tab, openConfig) => focusWorkbench(tab, Boolean(openConfig))}
        />
      )}
    </div>
  );
}
