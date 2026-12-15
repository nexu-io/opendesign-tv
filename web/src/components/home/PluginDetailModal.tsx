import { useEffect, useState } from 'react';
import {
  ArrowRight,
  Check,
  Copy,
  RefreshCw,
  Settings2,
  Sparkles,
  Table2,
  Terminal,
  Wand2,
  X,
} from 'lucide-react';
import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import type {
  AgentPluginId,
  FeishuCheckResult,
  PluginCatalogItem,
} from '@shared/types';
import { useAppStore, useI18n } from '../../store/useAppStore';
import { PluginLogo } from './PluginLogo';

interface PluginTaskExample {
  id: string;
  labelZh: string;
  labelEn: string;
  promptZh: string;
  promptEn: string;
}

const FEISHU_TASK_EXAMPLES: PluginTaskExample[] = [
  {
    id: 'feishu-storyboard-table',
    labelZh: '读取飞书分镜表（多维表格 / 电子表格），先预览分镜再逐镜搭建画布',
    labelEn: 'Read a Feishu Bitable or Sheet storyboard table, preview shots, then build canvas nodes',
    promptZh:
      '请先读取下面这条飞书多维表格或电子表格分镜表链接，展示分镜概览后再帮我按镜号导入当前画布并准备分镜工作流（先不要自动触发付费生视频）：\n',
    promptEn:
      'Read this Feishu Bitable / Sheet storyboard link first, show me a shot overview, then help import it into the current canvas without triggering paid video generation yet:\n',
  },
  {
    id: 'feishu-doc-script',
    labelZh: '读取飞书云文档 / Wiki 剧本，总结剧情并导入当前画布剧本节点',
    labelEn: 'Fetch a Feishu Doc / Wiki script, summarize key beats, and import into the canvas',
    promptZh:
      '请先读取下面这条飞书云文档 / Wiki 链接，输出剧情与结构概况，并帮我把正文导入当前画布的剧本节点：\n',
    promptEn:
      'Fetch this Feishu Doc / Wiki link, summarize the story structure, and import it into a script node on the current canvas:\n',
  },
  {
    id: 'feishu-entities',
    labelZh: '从飞书文档剧本提取角色与场景设定集，生成人物设定节点',
    labelEn: 'Extract recurring characters, scenes, and props from a Feishu doc script',
    promptZh:
      '请读取下面这条飞书文档剧本，导入当前画布并自动提取角色、场景和道具设定集（为主要角色建立设定节点）：\n',
    promptEn:
      'Read this Feishu script doc, import it into the canvas, and extract character, scene, and prop entities:\n',
  },
];

const MARKDOWN_TASK_EXAMPLES: PluginTaskExample[] = [
  {
    id: 'md-storyboard',
    labelZh: '整理粘贴的 Markdown 剧本并拆解 9:16 分镜节点工作流',
    labelEn: 'Parse a pasted Markdown script into a 9:16 storyboard canvas workflow',
    promptZh:
      '请解析我下面粘贴的 Markdown 剧本，帮我在当前画布搭建分镜节点与 9:16 短剧工作流：\n',
    promptEn:
      'Parse the Markdown script below and build a 9:16 storyboard workflow on the current canvas:\n',
  },
  {
    id: 'md-entities',
    labelZh: '从本地 .md/.txt 剧本提取角色、场景与道具设定集',
    labelEn: 'Extract characters, scenes, and props from a local .md/.txt script',
    promptZh:
      '请阅读我上传或粘贴的 Markdown 剧本，提取所有主要角色（分配不同配音音色）、场景和关键道具到设定集：\n',
    promptEn:
      'Read the Markdown script below and extract characters (with distinct voiceIds), scenes, and key props:\n',
  },
  {
    id: 'md-lowcost-pipeline',
    labelZh: '按剧本分镜搭建 Nano Banana 3 + MiniMax H3 低成本样片流',
    labelEn: 'Wire Nano Banana 3 keyframes + MiniMax H3 ($0.015/s) clips from a script',
    promptZh:
      '请根据以下 Markdown 分镜脚本，使用 Nano Banana 3 生首帧 + MiniMax H3 ($0.015/s) 生视频 + FFmpeg 合成，在画布里搭建完整工作流（先仅改画布不自动运行）：\n',
    promptEn:
      'From the Markdown script below, wire Nano Banana 3 keyframes, MiniMax H3 ($0.015/s) video clips, and an FFmpeg editor node on the canvas (canvas-only first):\n',
  },
];

interface PluginDetailModalProps {
  plugin: PluginCatalogItem;
  feishuStatus: FeishuCheckResult | null;
  checkingFeishu: boolean;
  onClose: () => void;
  onRefreshFeishuCheck: () => Promise<FeishuCheckResult | null>;
  onLaunchInAgent: (pluginId: AgentPluginId, prompt?: string) => Promise<void>;
  onOpenWorkbench: (tab: 'feishu' | 'markdown', openConfig?: boolean) => void;
}

export function PluginDetailModal({
  plugin,
  feishuStatus,
  checkingFeishu,
  onClose,
  onRefreshFeishuCheck,
  onLaunchInAgent,
  onOpenWorkbench,
}: PluginDetailModalProps) {
  const t = useI18n();
  const locale = useAppStore((s) => s.locale);
  const isZh = locale === 'zh-CN';
  const [launching, setLaunching] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);

  const isFeishu = plugin.id === 'feishu-doc-importer';
  const agentPluginId: AgentPluginId = isFeishu ? 'feishu-doc-importer' : 'web-markdown-importer';
  const examples = isFeishu ? FEISHU_TASK_EXAMPLES : MARKDOWN_TASK_EXAMPLES;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handleLaunch = async (prompt?: string) => {
    if (launching) return;
    setLaunching(true);
    try {
      await onLaunchInAgent(agentPluginId, prompt);
    } finally {
      setLaunching(false);
    }
  };

  const copyCommand = async (cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedCmd(true);
      window.setTimeout(() => setCopiedCmd(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const setupState = feishuStatus?.larkCli.setupState;
  const cliReady = Boolean(
    feishuStatus?.larkCli.installed &&
      feishuStatus.larkCli.loggedIn &&
      setupState !== 'missing_scope',
  );
  const recommendedCmd = feishuStatus?.larkCli.recommendedCommand;

  const cliStateBadgeLabel = (() => {
    if (!feishuStatus) return t.plugins.checking;
    if (cliReady) return t.plugins.statusReady;
    if (setupState === 'not_configured') return t.plugins.statusNotConfigured;
    if (setupState === 'missing_scope') return t.plugins.statusMissingScope;
    if (feishuStatus.larkCli.installed) return t.plugins.statusNotSignedIn;
    return t.plugins.statusNotInstalled;
  })();

  const cliStateDescription = (() => {
    if (!feishuStatus) {
      return isZh ? '正在检测本机 lark-cli 与登录状态...' : 'Checking local lark-cli readiness...';
    }
    if (cliReady) {
      return isZh
        ? `已检测到本机 lark-cli${feishuStatus.larkCli.version ? ` v${feishuStatus.larkCli.version}` : ''}${feishuStatus.larkCli.userName ? `（${feishuStatus.larkCli.userName}）` : ''}，可零配置直读飞书云文档、Wiki、多维表格与电子表格。`
        : `Local lark-cli${feishuStatus.larkCli.version ? ` v${feishuStatus.larkCli.version}` : ''}${feishuStatus.larkCli.userName ? ` (${feishuStatus.larkCli.userName})` : ''} is ready for zero-config reading of Docs, Wiki, Bitable, and Sheets.`;
    }
    if (setupState === 'not_configured') {
      return isZh
        ? '已安装 lark-cli，但尚未绑定飞书应用。按需在终端运行下方命令初始化应用后即可使用浏览器 OAuth 登录。'
        : 'lark-cli is installed, but no Feishu app is configured yet. Run the command below to initialize, then sign in via browser OAuth.';
    }
    if (setupState === 'missing_scope') {
      return isZh
        ? '已登录 lark-cli，但缺少云文档读取权限。按需补充授权后刷新即可直读。'
        : 'Signed in to lark-cli, but document read scope is missing. Grant read scope below and re-check.';
    }
    if (feishuStatus.larkCli.installed) {
      return isZh
        ? '已安装 lark-cli，首次读取前请完成浏览器 OAuth 登录（复用系统凭据库，无需手填 App Secret）。'
        : 'lark-cli is installed. Complete browser OAuth login before first read (reuses OS keychain, no manual App Secret needed).';
    }
    if (feishuStatus.openApi.configured) {
      return isZh
        ? '未检测到本机 lark-cli，当前已通过高级 OpenAPI 凭据就绪；如需用户态零配置体验，可安装官方 lark-cli。'
        : 'lark-cli not found, falling back to configured OpenAPI credentials. Install lark-cli for zero-config user OAuth.';
    }
    return isZh
      ? '首次使用前安装官方 lark-cli 即可按需完成应用初始化与浏览器登录，或在下方「高级配置」填写 OpenAPI 凭据。'
      : 'Install official lark-cli for on-demand browser OAuth setup, or configure OpenAPI credentials under Advanced.';
  })();

  const toolTags = isFeishu
    ? ['feishu_check_status', 'feishu_fetch_doc', 'feishu_import_to_canvas', 'opentv_import_feishu_doc']
    : ['batch_build_workflow', 'extract_entities', 'add_node'];

  const featureTags = isFeishu
    ? isZh
      ? ['云文档 /docx/', '知识库 /wiki/', '多维表格 /base/', '电子表格 /sheets/', '按需浏览器 OAuth', '只读优先防误写']
      : ['Docs /docx/', 'Wiki /wiki/', 'Bitable /base/', 'Sheets /sheets/', 'On-demand OAuth', 'Read-first safety']
    : isZh
      ? ['粘贴 Markdown', '上传 .md/.txt', '自动解析分镜', '提取角色设定集', '零凭据可用']
      : ['Paste Markdown', 'Upload .md/.txt', 'Auto shot parsing', 'Entity extraction', 'Zero-config'];

  return (
    <div
      className="otv-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="plugin-detail-modal-title"
      data-testid="plugin-detail-modal"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="otv-modal" style={{ maxWidth: 640 }}>
        {/* Header matching LibTV Plugin Detail Modal */}
        <div className="otv-modal-header" style={{ padding: 'var(--od-space-16) var(--od-space-20)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-12)', minWidth: 0 }}>
            <PluginLogo pluginId={plugin.id} size={52} />
            <div style={{ minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-8)', flexWrap: 'wrap' }}>
                <h2 id="plugin-detail-modal-title" className="otv-modal-title" style={{ fontSize: 'var(--od-text-heading)' }}>
                  {isZh ? plugin.titleZh : plugin.titleEn}
                </h2>
                {plugin.version && (
                  <span className="otv-badge" style={{ fontSize: 'var(--od-text-xs)' }}>
                    v{plugin.version}
                  </span>
                )}
                {plugin.skillName && (
                  <span className="otv-badge otv-badge-cyan" style={{ fontSize: 'var(--od-text-xs)' }}>
                    {plugin.skillName}@opentv
                  </span>
                )}
              </div>
              <div className="otv-subtle" style={{ fontSize: 'var(--od-text-sm)', marginTop: 'var(--od-space-2)' }}>
                {isFeishu
                  ? isZh
                    ? '操作飞书云文档、Wiki、多维表格与电子表格分镜表'
                    : 'Read Feishu Docs, Wiki, Bitable & Sheets storyboards inside Canvas Agent'
                  : isZh
                    ? '零凭据解析 Markdown / 本地脚本文本并生成画布分镜'
                    : 'Parse pasted or local Markdown scripts into structured canvas workflows'}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-8)', flexShrink: 0 }}>
            <Button
              type="button"
              variant="primary"
              size="lg"
              loading={launching}
              icon={launching ? undefined : <Sparkles size={14} aria-hidden="true" />}
              onClick={() => void handleLaunch()}
              data-testid="plugin-detail-use-now"
            >
              <span>{t.plugins.useNow}</span>
            </Button>
            <IconButton
              type="button"
              variant="ghost"
              size="md"
              aria-label={t.app.close}
              title={t.app.close}
              icon={<X size={16} aria-hidden="true" />}
              onClick={onClose}
              data-testid="plugin-detail-close"
            />
          </div>
        </div>

        {/* Body */}
        <div className="otv-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--od-space-16)', padding: 'var(--od-space-20)' }}>
          {/* Highlighted Task Examples Card (LibTV-style accent callout) */}
          <div
            style={{
              padding: 'var(--od-space-14)',
              borderRadius: 'var(--otv-radius-md)',
              background: 'var(--otv-accent-soft)',
              border: '1px solid var(--otv-border)',
              display: 'flex',
              flexDirection: 'column',
              gap: 'var(--od-space-8)',
            }}
            data-testid="plugin-detail-examples"
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-6)', fontSize: 'var(--od-text-sm)', fontWeight: 600, color: 'var(--otv-accent-text)' }}>
              <Table2 size={14} aria-hidden="true" />
              <span>{t.plugins.detailExamplesTitle}</span>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--od-space-6)' }}>
              {examples.map((ex) => (
                <Button
                  key={ex.id}
                  type="button"
                  variant="plain"
                  disabled={launching}
                  style={{
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    textAlign: 'left',
                    padding: 'var(--od-space-10) var(--od-space-12)',
                    borderRadius: 'var(--otv-radius-sm)',
                    background: 'var(--otv-surface-1)',
                    border: '1px solid var(--otv-border-subtle)',
                    color: 'var(--otv-text-1)',
                    fontSize: 'var(--od-text-sm)',
                    fontWeight: 500,
                    gap: 'var(--od-space-10)',
                    cursor: launching ? 'not-allowed' : 'pointer',
                    opacity: launching ? 0.55 : 1,
                  }}
                  onClick={() => void handleLaunch(isZh ? ex.promptZh : ex.promptEn)}
                  data-testid={`plugin-example-${ex.id}`}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--od-space-8)', minWidth: 0, lineHeight: 1.4 }}>
                    <PluginLogo pluginId={plugin.id} size={18} />
                    <span className="otv-accent-text" style={{ fontWeight: 600, flexShrink: 0 }}>
                      {isFeishu ? (isZh ? '飞书' : 'Feishu') : 'Markdown'}
                    </span>
                    <span>{isZh ? ex.labelZh : ex.labelEn}</span>
                  </span>
                  <ArrowRight size={13} className="otv-subtle" style={{ flexShrink: 0 }} aria-hidden="true" />
                </Button>
              ))}
            </div>
          </div>

          {/* Feishu 4-State Connection & On-Demand Auth Guidance */}
          {isFeishu && (
            <div
              style={{
                padding: 'var(--od-space-14)',
                borderRadius: 'var(--otv-radius-md)',
                background: 'var(--otv-surface-2)',
                border: '1px solid var(--otv-border-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: 'var(--od-space-8)',
              }}
              data-testid="plugin-detail-auth-box"
            >
              <div className="otv-form-row" style={{ gap: 'var(--od-space-8)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-6)' }}>
                  <Terminal size={14} className="otv-accent-text" aria-hidden="true" />
                  <strong style={{ fontSize: 'var(--od-text-sm)' }}>{t.plugins.detailAuthTitle}</strong>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-6)' }}>
                  <span
                    className={`otv-badge ${
                      cliReady
                        ? 'otv-badge-success'
                        : setupState === 'missing_scope'
                          ? 'otv-badge-warning'
                          : feishuStatus?.ok
                            ? 'otv-badge-accent'
                            : 'otv-badge-warning'
                    }`}
                  >
                    {cliStateBadgeLabel}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    loading={checkingFeishu}
                    icon={checkingFeishu ? undefined : <RefreshCw size={12} aria-hidden="true" />}
                    onClick={() => void onRefreshFeishuCheck()}
                  >
                    <span>{t.plugins.checkStatus}</span>
                  </Button>
                </div>
              </div>

              <div className="otv-muted" style={{ fontSize: 'var(--od-text-sm)', lineHeight: 1.55 }}>
                {cliStateDescription}
              </div>

              {recommendedCmd && !cliReady && (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 'var(--od-space-8)',
                    padding: 'var(--od-space-6) var(--od-space-10)',
                    borderRadius: 'var(--otv-radius-xs)',
                    background: 'var(--otv-inset)',
                    border: '1px solid var(--otv-border-subtle)',
                  }}
                >
                  <code style={{ fontSize: 'var(--od-text-sm)', color: 'var(--otv-text-1)', wordBreak: 'break-all' }}>
                    {recommendedCmd}
                  </code>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    icon={copiedCmd ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                    onClick={() => void copyCommand(recommendedCmd)}
                  >
                    <span>{copiedCmd ? t.app.copied : t.app.copy}</span>
                  </Button>
                </div>
              )}
            </div>
          )}

          {/* Description & Capabilities */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--od-space-10)' }}>
            <div className="otv-muted" style={{ fontSize: 'var(--od-text-sm)', lineHeight: 1.6 }}>
              {isZh ? plugin.descZh : plugin.descEn}
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--od-space-6)' }}>
              <div className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)', fontWeight: 600 }}>
                {t.plugins.detailCapabilitiesTitle}
              </div>
              <div style={{ display: 'flex', gap: 'var(--od-space-6)', flexWrap: 'wrap' }}>
                {featureTags.map((tag) => (
                  <span key={tag} className="otv-badge">
                    {tag}
                  </span>
                ))}
              </div>
              <div style={{ display: 'flex', gap: 'var(--od-space-6)', flexWrap: 'wrap', marginTop: 'var(--od-space-2)' }}>
                {toolTags.map((tool) => (
                  <code
                    key={tool}
                    style={{
                      fontSize: 'var(--od-text-xs)',
                      padding: 'var(--od-space-2) var(--od-space-6)',
                      borderRadius: 'var(--otv-radius-xs)',
                      background: 'var(--otv-inset)',
                      color: 'var(--otv-text-2)',
                    }}
                  >
                    {tool}
                  </code>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="otv-modal-footer" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', gap: 'var(--od-space-8)', flexWrap: 'wrap' }}>
            <Button
              type="button"
              variant="secondary"
              size="md"
              icon={<Wand2 size={13} aria-hidden="true" />}
              onClick={() => {
                onClose();
                onOpenWorkbench(isFeishu ? 'feishu' : 'markdown', false);
              }}
              data-testid="plugin-detail-open-workbench"
            >
              <span>{t.plugins.detailOpenWorkbench}</span>
            </Button>
            {isFeishu && (
              <Button
                type="button"
                variant="ghost"
                size="md"
                icon={<Settings2 size={13} aria-hidden="true" />}
                onClick={() => {
                  onClose();
                  onOpenWorkbench('feishu', true);
                }}
                data-testid="plugin-detail-advanced-config"
              >
                <span>{t.plugins.detailAdvancedConfig}</span>
              </Button>
            )}
          </div>
          <Button type="button" variant="ghost" size="md" onClick={onClose}>
            <span>{t.app.close}</span>
          </Button>
        </div>
      </div>
    </div>
  );
}
