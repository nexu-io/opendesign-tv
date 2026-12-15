import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  CloudDownload,
  Copy,
  KeyRound,
  RefreshCw,
  Settings2,
  Sparkles,
  Table2,
  Trash2,
  Upload,
  Wand2,
} from 'lucide-react';
import { Button } from 'open-design-ui/button';
import { cn } from 'open-design-ui/cn';
import { useNavigate } from 'react-router';
import type {
  AspectRatio,
  FeishuApiBase,
  FeishuAuthMode,
  FeishuCheckResult,
  FeishuPluginPublicConfig,
  FetchedDocumentResult,
  ProjectMetadata,
} from '@shared/types';
import { api } from '../../api/client';
import { buildWorkspacePath } from '../../router/paths';
import { useAppStore, useI18n } from '../../store/useAppStore';
import { trackUiClick } from '../../tracking/tracert';
import { PluginLogo } from './PluginLogo';

export type ImporterTab = 'feishu' | 'markdown';

interface PluginImporterWorkbenchProps {
  activeTab: ImporterTab;
  onTabChange: (tab: ImporterTab) => void;
  feishuStatus: FeishuCheckResult | null;
  feishuConfig: FeishuPluginPublicConfig | null;
  checkingFeishu: boolean;
  onRefreshFeishuCheck: (verifyOpenApi?: boolean) => Promise<FeishuCheckResult | null>;
  onConfigSaved: (config: FeishuPluginPublicConfig) => void;
  showConfigPanel: boolean;
  onToggleConfigPanel: () => void;
}

const SAMPLE_SCRIPT_ZH = `# 霓虹雨夜：第1集 失窃芯片

## 角色设定
- **林夜**：前刑侦技术顾问，黑风衣，冷静敏锐。
- **苏岚**：神秘生物实验室研究员，携带加密芯片。

## 镜头 1 霓虹雨巷开场
- 场景：暴雨倾盆的赛博都市高架桥下，霓虹倒影在积水中闪烁。
- 景别：广角推进（Wide Push-In）
- 台词：三分钟前，这座城市最贵的一段记忆从高塔失踪了。
- 时长：5s

## 镜头 2 林夜接过暗号芯片
- 场景：林夜站在暗巷便利店檐下，苏岚匆匆塞给他一枚发光微芯片。
- 景别：中近景（Medium Close-Up）
- 台词：别回头，无人机已经在扫描整条街了。
- 时长：5s

## 镜头 3 警报红光与奔逃
- 场景：远处全息警笛亮起红蓝光束，林夜转身拉住苏岚冲入地铁暗道。
- 景别：手持跟拍（Tracking Shot）
- 台词：跟我走，十分钟内我们必须把真相放出来。
- 时长：5s
`;

const SAMPLE_SCRIPT_EN = `# Neon Rain: Episode 1 - The Stolen Core

## Characters
- **Lin Ye**: Former forensics analyst in a dark trench coat, sharp and composed.
- **Su Lan**: Biotech lab researcher carrying an encrypted memory core.

## Shot 1 Rainy Neon Alley Opening
- Scene: Torrential rain under a cyberpunk overpass with neon reflections rippling across puddles.
- Camera: Wide Push-In
- Dialogue: Three minutes ago, the most valuable memory in this city vanished from the tower.
- Duration: 5s

## Shot 2 Handoff Under the Awning
- Scene: Lin Ye waits beneath a glowing convenience store awning as Su Lan slips a luminous micro-chip into his palm.
- Camera: Medium Close-Up
- Dialogue: Do not look back. Recon drones are already sweeping the block.
- Duration: 5s

## Shot 3 Sirens & Subway Escape
- Scene: Red and blue holographic sirens sweep the street as Lin Ye pulls Su Lan down into a maintenance stairwell.
- Camera: Handheld Tracking Shot
- Dialogue: Stay close — we have ten minutes to broadcast the truth.
- Duration: 5s
`;

const MAX_UPLOAD_BYTES = 512 * 1024;

export function PluginImporterWorkbench({
  activeTab,
  onTabChange,
  feishuStatus,
  feishuConfig,
  checkingFeishu,
  onRefreshFeishuCheck,
  onConfigSaved,
  showConfigPanel,
  onToggleConfigPanel,
}: PluginImporterWorkbenchProps) {
  const t = useI18n();
  const navigate = useNavigate();
  const locale = useAppStore((s) => s.locale);
  const isZh = locale === 'zh-CN';
  const projects = useAppStore((s) => s.projects);
  const defaultAspectRatio = useAppStore((s) => s.defaultAspectRatio);
  const refreshProjects = useAppStore((s) => s.refreshProjects);
  const openProject = useAppStore((s) => s.openProject);
  const pushToast = useAppStore((s) => s.pushToast);

  // Feishu OpenAPI config form state
  const [cfgAppId, setCfgAppId] = useState('');
  const [cfgAppSecret, setCfgAppSecret] = useState('');
  const [cfgApiBase, setCfgApiBase] = useState<FeishuApiBase>('feishu');
  const [cfgPreferredMode, setCfgPreferredMode] = useState<FeishuAuthMode>('auto');
  const [savingConfig, setSavingConfig] = useState(false);

  // Feishu fetch & preview state
  const [feishuUrl, setFeishuUrl] = useState('');
  const [fetchedInputUrl, setFetchedInputUrl] = useState('');
  const [feishuFetchMode, setFeishuFetchMode] = useState<FeishuAuthMode>('auto');
  const [fetchingFeishu, setFetchingFeishu] = useState(false);
  const [feishuError, setFeishuError] = useState<string | null>(null);
  const [fetchedDoc, setFetchedDoc] = useState<FetchedDocumentResult | null>(null);
  const [feishuDraftTitle, setFeishuDraftTitle] = useState('');
  const [feishuDraftMarkdown, setFeishuDraftMarkdown] = useState('');
  const [copiedCliCmd, setCopiedCliCmd] = useState(false);

  // Markdown import state
  const [mdTitle, setMdTitle] = useState('');
  const [mdContent, setMdContent] = useState('');
  const [mdFilename, setMdFilename] = useState<string | undefined>(undefined);
  const [mdInputMode, setMdInputMode] = useState<'paste' | 'file'>('paste');
  const [mdError, setMdError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Shared import target configuration
  const [importTarget, setImportTarget] = useState<'new-project' | 'existing-project'>('new-project');
  const [projectName, setProjectName] = useState('');
  const [projectKind, setProjectKind] = useState<ProjectMetadata['kind']>('short-drama');
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>(
    defaultAspectRatio && defaultAspectRatio !== 'auto' ? defaultAspectRatio : '9:16',
  );
  const [selectedProjectId, setSelectedProjectId] = useState<string>('');
  const [nodeType, setNodeType] = useState<'script' | 'text'>('script');
  const [extractEntities, setExtractEntities] = useState(true);
  const [downloadImages, setDownloadImages] = useState(false);
  const [importing, setImporting] = useState(false);

  useEffect(() => {
    if (!feishuConfig) return;
    setCfgAppId(feishuConfig.appId ?? '');
    setCfgApiBase(feishuConfig.apiBase ?? 'feishu');
    setCfgPreferredMode(feishuConfig.preferredMode ?? 'auto');
    setFeishuFetchMode(feishuConfig.preferredMode ?? 'auto');
  }, [feishuConfig]);

  useEffect(() => {
    if (projects.length === 0) {
      if (selectedProjectId) setSelectedProjectId('');
      return;
    }
    if (!projects.some((p) => p.id === selectedProjectId)) {
      setSelectedProjectId(projects[0].id);
    }
  }, [projects, selectedProjectId]);

  const handleSaveFeishuConfig = async (verifyAfterSave: boolean) => {
    setSavingConfig(true);
    setFeishuError(null);
    try {
      const saved = await api.saveFeishuPluginConfig({
        appId: cfgAppId.trim(),
        ...(cfgAppSecret.trim() ? { appSecret: cfgAppSecret.trim() } : {}),
        apiBase: cfgApiBase,
        preferredMode: cfgPreferredMode,
      });
      setCfgAppSecret('');
      onConfigSaved(saved);
      trackUiClick('plugins', 'save_feishu_config', {
        preferred_mode: saved.preferredMode,
        api_base: saved.apiBase,
        configured: saved.configured,
      });
      const checkRes = await onRefreshFeishuCheck(verifyAfterSave);
      if (verifyAfterSave) {
        if (!saved.configured) {
          const msg = isZh
            ? '配置已保存，但尚未填写完整的 App ID 与 App Secret'
            : 'Config saved, but App ID and App Secret are required for verification';
          pushToast(msg, 'warning');
        } else if (checkRes?.openApi.verified === true) {
          pushToast(
            isZh ? '飞书 OpenAPI 配置已保存并校验通过' : 'Feishu OpenAPI config saved and verified',
            'success',
          );
        } else {
          const reason = checkRes?.openApi.error;
          const msg = isZh
            ? `配置已保存，但 OpenAPI 校验失败${reason ? `：${reason}` : ''}`
            : `Config saved, but OpenAPI verification failed${reason ? `: ${reason}` : ''}`;
          setFeishuError(msg);
          pushToast(msg, 'error');
        }
      } else {
        pushToast(
          isZh ? '飞书 OpenAPI 配置已保存' : 'Feishu OpenAPI config saved',
          'success',
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setFeishuError(msg);
      pushToast(msg, 'error');
    } finally {
      setSavingConfig(false);
    }
  };

  const handleClearFeishuSecret = async () => {
    setSavingConfig(true);
    try {
      const saved = await api.saveFeishuPluginConfig({ clearAppSecret: true });
      setCfgAppSecret('');
      onConfigSaved(saved);
      await onRefreshFeishuCheck(false);
      pushToast(isZh ? '已清除保存的 App Secret' : 'Saved App Secret cleared', 'info');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setSavingConfig(false);
    }
  };

  const handleFeishuUrlChange = (nextUrl: string) => {
    setFeishuUrl(nextUrl);
    if (fetchedDoc && nextUrl.trim() !== fetchedInputUrl) {
      setFetchedDoc(null);
      setFetchedInputUrl('');
      setFeishuDraftTitle('');
      setFeishuDraftMarkdown('');
      setDownloadImages(false);
    }
  };

  const handleFetchFeishu = async () => {
    const trimmedUrl = feishuUrl.trim();
    if (!trimmedUrl || fetchingFeishu) return;
    setFetchingFeishu(true);
    setFeishuError(null);
    trackUiClick('plugins', 'fetch_feishu_doc', { mode: feishuFetchMode });
    try {
      const doc = await api.fetchFeishuDoc({
        docUrl: trimmedUrl,
        mode: feishuFetchMode,
      });
      setFetchedDoc(doc);
      setFetchedInputUrl(trimmedUrl);
      setFeishuDraftTitle(doc.title);
      setFeishuDraftMarkdown(doc.markdown);
      pushToast(
        isZh
          ? `已读取飞书文档（${doc.mode === 'lark-cli' ? 'lark-cli' : 'OpenAPI'}，${doc.charCount} 字）`
          : `Fetched Feishu doc (${doc.mode}, ${doc.charCount} chars)`,
        'success',
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setFeishuError(msg);
      pushToast(msg, 'error');
    } finally {
      setFetchingFeishu(false);
    }
  };

  const handleFileSelected = async (file: File | undefined) => {
    if (!file) return;
    setMdError(null);
    if (file.size > MAX_UPLOAD_BYTES) {
      const msg = isZh ? '脚本文件超过 512 KB 上限' : 'Script file exceeds 512 KB limit';
      setMdError(msg);
      pushToast(msg, 'error');
      return;
    }
    try {
      const text = await file.text();
      setMdContent(text);
      setMdFilename(file.name);
      setMdInputMode('file');
      const stem = file.name.replace(/\.[^.]+$/, '');
      setMdTitle(stem);
      pushToast(
        isZh ? `已载入本地剧本文件：${file.name}` : `Loaded local script: ${file.name}`,
        'success',
      );
    } catch (err) {
      setMdError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleLoadSample = () => {
    const sample = isZh ? SAMPLE_SCRIPT_ZH : SAMPLE_SCRIPT_EN;
    const sampleTitle = isZh ? '霓虹雨夜：第1集 失窃芯片' : 'Neon Rain: Episode 1 - The Stolen Core';
    setMdTitle(sampleTitle);
    setMdContent(sample);
    setMdFilename(undefined);
    setMdInputMode('paste');
    setMdError(null);
  };

  const hasMatchingFeishuDraft = Boolean(
    fetchedDoc && feishuDraftMarkdown.trim() && feishuUrl.trim() === fetchedInputUrl,
  );

  const canSubmitImport =
    !importing &&
    (importTarget === 'new-project' || Boolean(selectedProjectId)) &&
    (activeTab === 'feishu'
      ? Boolean(hasMatchingFeishuDraft || feishuUrl.trim())
      : Boolean(mdContent.trim()));

  const handleImportToCanvas = async () => {
    if (!canSubmitImport) return;
    setImporting(true);
    setFeishuError(null);
    setMdError(null);

    try {
      const payload =
        activeTab === 'feishu'
          ? {
              source: 'feishu' as const,
              ...(hasMatchingFeishuDraft && fetchedDoc
                ? {
                    docUrl: fetchedDoc.sourceUrl ?? (feishuUrl.trim() || undefined),
                    title: feishuDraftTitle.trim() || fetchedDoc.title,
                    markdown: feishuDraftMarkdown,
                    feishuMode:
                      fetchedDoc.mode === 'openapi'
                        ? ('openapi' as const)
                        : fetchedDoc.mode === 'lark-cli'
                          ? ('lark-cli' as const)
                          : feishuFetchMode,
                    ...(fetchedDoc.apiBase ? { feishuApiBase: fetchedDoc.apiBase } : {}),
                    imageTokens: fetchedDoc.imageTokens,
                  }
                : {
                    docUrl: feishuUrl.trim(),
                    feishuMode: feishuFetchMode,
                  }),
              target: importTarget,
              ...(importTarget === 'existing-project'
                ? { projectId: selectedProjectId }
                : {
                    projectName:
                      projectName.trim() ||
                      (hasMatchingFeishuDraft ? feishuDraftTitle.trim() || fetchedDoc?.title : undefined) ||
                      undefined,
                    projectKind,
                    aspectRatio,
                  }),
              nodeType,
              extractEntities,
              createCharacterNodes: extractEntities,
              downloadImages: Boolean(
                downloadImages && (hasMatchingFeishuDraft ? fetchedDoc?.imageTokens?.length : true),
              ),
            }
          : {
              source: 'markdown' as const,
              title: mdTitle.trim() || undefined,
              markdown: mdContent,
              filename: mdFilename,
              inputMode: mdInputMode,
              target: importTarget,
              ...(importTarget === 'existing-project'
                ? { projectId: selectedProjectId }
                : {
                    projectName: projectName.trim() || mdTitle.trim() || undefined,
                    projectKind,
                    aspectRatio,
                  }),
              nodeType,
              extractEntities,
              createCharacterNodes: extractEntities,
            };

      const result = await api.importDocumentToProject(payload);
      await refreshProjects();
      const opened = await openProject(result.project.id, result.canvas.id);
      const targetCanvasId = opened.canvasId ?? result.canvas.id;
      pushToast(
        isZh
          ? `已导入「${result.document.title}」到画布${result.entities.length > 0 ? `（提取 ${result.entities.length} 个设定实体）` : ''}`
          : `Imported "${result.document.title}" to canvas${result.entities.length > 0 ? ` (${result.entities.length} entities extracted)` : ''}`,
        'success',
      );
      void navigate(buildWorkspacePath(result.project.id, 'canvas', targetCanvasId));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (activeTab === 'feishu') setFeishuError(msg);
      else setMdError(msg);
      pushToast(msg, 'error');
    } finally {
      setImporting(false);
    }
  };

  const cliSetupState = feishuStatus?.larkCli.setupState;
  const cliReady = Boolean(
    feishuStatus?.larkCli.installed &&
      feishuStatus.larkCli.loggedIn &&
      cliSetupState !== 'missing_scope',
  );
  const cliRecommendedCmd = feishuStatus?.larkCli.recommendedCommand;
  const openApiConfigured = Boolean(feishuStatus?.openApi.configured || feishuConfig?.configured);
  const openApiVerified = feishuStatus?.openApi.verified;
  const activeError = activeTab === 'feishu' ? feishuError : mdError;
  const detectedImagesCount = fetchedDoc?.imageTokens?.length ?? 0;

  const handleCopyCliCmd = async (cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedCliCmd(true);
      window.setTimeout(() => setCopiedCliCmd(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <section
      className="otv-card otv-card-pad"
      style={{ gap: 'var(--od-space-16)' }}
      data-testid="plugin-importer-workbench"
    >
      {/* Header & Source Tabs */}
      <div className="otv-form-row" style={{ flexWrap: 'wrap', gap: 'var(--od-space-10)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-8)', minWidth: 0 }}>
          <Wand2 size={16} className="otv-accent-text" />
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 600, fontSize: 'var(--od-text-body)' }}>{t.plugins.workbenchTitle}</div>
            <div className="otv-subtle" style={{ fontSize: 'var(--od-text-sm)', marginTop: 'var(--od-space-2)' }}>
              {t.plugins.workbenchSubtitle}
            </div>
          </div>
        </div>

        <div className="otv-seg-tabs" role="tablist" aria-label={t.plugins.workbenchTitle}>
          <Button
            type="button"
            variant="plain"
            role="tab"
            aria-selected={activeTab === 'feishu'}
            className={cn('otv-seg-tab', activeTab === 'feishu' && 'active')}
            onClick={() => onTabChange('feishu')}
            data-testid="importer-tab-feishu"
          >
            <PluginLogo pluginId="feishu-doc-importer" size={16} />
            <span>{t.plugins.tabFeishu}</span>
          </Button>
          <Button
            type="button"
            variant="plain"
            role="tab"
            aria-selected={activeTab === 'markdown'}
            className={cn('otv-seg-tab', activeTab === 'markdown' && 'active')}
            onClick={() => onTabChange('markdown')}
            data-testid="importer-tab-markdown"
          >
            <PluginLogo pluginId="web-markdown-importer" size={16} />
            <span>{t.plugins.tabMarkdown}</span>
          </Button>
        </div>
      </div>

      {/* FEISHU TAB */}
      {activeTab === 'feishu' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--od-space-14)' }} data-testid="feishu-importer-panel">
          {/* Dual-Mode Readiness Strip */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
              gap: 'var(--od-space-10)',
            }}
          >
            <div
              style={{
                padding: 'var(--od-space-12)',
                borderRadius: 'var(--otv-radius-sm)',
                background: 'var(--otv-surface-2)',
                border: '1px solid var(--otv-border-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: 'var(--od-space-6)',
              }}
              data-testid="feishu-cli-status-card"
            >
              <div className="otv-form-row">
                <strong style={{ fontSize: 'var(--od-text-sm)' }}>{t.plugins.feishuCliLabel}</strong>
                <span
                  className={`otv-badge ${
                    cliReady
                      ? 'otv-badge-success'
                      : feishuStatus?.larkCli.installed
                        ? 'otv-badge-warning'
                        : ''
                  }`}
                >
                  {cliReady
                    ? t.plugins.statusReady
                    : cliSetupState === 'not_configured'
                      ? t.plugins.statusNotConfigured
                      : cliSetupState === 'missing_scope'
                        ? t.plugins.statusMissingScope
                        : feishuStatus?.larkCli.installed
                          ? t.plugins.statusNotSignedIn
                          : t.plugins.statusNotInstalled}
                </span>
              </div>
              <div className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)', lineHeight: 1.45 }}>
                {cliReady
                  ? isZh
                    ? `已登录${feishuStatus?.larkCli.userName ? `（${feishuStatus.larkCli.userName}）` : ''}${feishuStatus?.larkCli.version ? ` · v${feishuStatus.larkCli.version}` : ''}，支持零配置直读飞书云文档、Wiki、多维表格与电子表格。`
                    : `Signed in${feishuStatus?.larkCli.userName ? ` (${feishuStatus.larkCli.userName})` : ''}${feishuStatus?.larkCli.version ? ` · v${feishuStatus.larkCli.version}` : ''}. Zero-config Docs, Wiki, Bitable & Sheets ready.`
                  : cliSetupState === 'not_configured'
                    ? isZh
                      ? '已检测到 lark-cli，但尚未初始化飞书应用；按需运行下方命令绑定应用后再登录。'
                      : 'lark-cli detected without an app config. Run the command below to initialize, then sign in.'
                    : cliSetupState === 'missing_scope'
                      ? isZh
                        ? '已登录 lark-cli，但缺少文档读取权限；运行下方命令补充授权后刷新。'
                        : 'Signed in to lark-cli, but docs read scope is missing. Grant scope below and re-check.'
                      : feishuStatus?.larkCli.installed
                        ? isZh
                          ? '已检测到 lark-cli，但尚未登录；按需运行下方命令完成浏览器 OAuth，或展开高级配置填 OpenAPI。'
                          : 'lark-cli detected but not signed in. Run browser OAuth below or expand Advanced OpenAPI config.'
                        : isZh
                          ? '未检测到本机 lark-cli；运行下方命令安装官方 CLI，或展开高级配置 / 切换 Markdown 导入。'
                          : 'lark-cli not found in PATH. Install official CLI below, expand Advanced OpenAPI config, or use Markdown.'}
              </div>
              {cliRecommendedCmd && !cliReady && (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 'var(--od-space-6)',
                    marginTop: 'var(--od-space-2)',
                    padding: 'var(--od-space-5) var(--od-space-8)',
                    borderRadius: 'var(--otv-radius-xs)',
                    background: 'var(--otv-inset)',
                  }}
                >
                  <code style={{ fontSize: 'var(--od-text-xs)', color: 'var(--otv-text-1)', wordBreak: 'break-all' }}>
                    {cliRecommendedCmd}
                  </code>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    icon={copiedCliCmd ? <Check size={11} aria-hidden="true" /> : <Copy size={11} aria-hidden="true" />}
                    onClick={() => void handleCopyCliCmd(cliRecommendedCmd)}
                  >
                    <span>{copiedCliCmd ? t.app.copied : t.app.copy}</span>
                  </Button>
                </div>
              )}
            </div>

            <div
              style={{
                padding: 'var(--od-space-12)',
                borderRadius: 'var(--otv-radius-sm)',
                background: 'var(--otv-surface-2)',
                border: '1px solid var(--otv-border-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: 'var(--od-space-6)',
              }}
              data-testid="feishu-openapi-status-card"
            >
              <div className="otv-form-row">
                <strong style={{ fontSize: 'var(--od-text-sm)' }}>{t.plugins.feishuOpenApiLabel}</strong>
                <span
                  className={`otv-badge ${
                    openApiVerified === false
                      ? 'otv-badge-danger'
                      : openApiConfigured
                        ? 'otv-badge-success'
                        : ''
                  }`}
                >
                  {openApiVerified === false
                    ? isZh
                      ? '校验失败'
                      : 'Auth Failed'
                    : openApiConfigured
                      ? t.plugins.statusConfigured
                      : t.plugins.statusOptional}
                </span>
              </div>
              <div className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)', lineHeight: 1.45 }}>
                {openApiConfigured
                  ? `App ID: ${feishuStatus?.openApi.appId ?? feishuConfig?.appId ?? '—'} · Secret: ${feishuStatus?.openApi.appSecretPreview ?? feishuConfig?.appSecretPreview ?? '******'} (${(feishuStatus?.openApi.apiBase ?? feishuConfig?.apiBase) === 'lark' ? 'open.larksuite.com' : 'open.feishu.cn'})`
                  : isZh
                    ? '可选：配置飞书自建应用 App ID / App Secret（0600 安全落盘，接口绝不回显明文），无 CLI 环境亦可读取文档。'
                    : 'Optional: configure Feishu App ID & Secret (stored locally with 0600 permissions, never echoed in responses).'}
              </div>
              {feishuStatus?.openApi.error && (
                <div style={{ fontSize: 'var(--od-text-xs)', color: 'var(--otv-danger)', wordBreak: 'break-word' }}>
                  {feishuStatus.openApi.error}
                </div>
              )}
            </div>
          </div>

          {/* Action toolbar for Check + Toggle OpenAPI Config */}
          <div className="otv-form-row" style={{ flexWrap: 'wrap', gap: 'var(--od-space-8)' }}>
            <div style={{ display: 'flex', gap: 'var(--od-space-8)', flexWrap: 'wrap' }}>
              <Button
                type="button"
                variant="secondary"
                size="md"
                loading={checkingFeishu}
                icon={checkingFeishu ? undefined : <RefreshCw size={13} aria-hidden="true" />}
                onClick={() => void onRefreshFeishuCheck(openApiConfigured)}
                data-testid="feishu-check-btn"
              >
                <span>{checkingFeishu ? t.plugins.checking : t.plugins.checkStatus}</span>
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="md"
                icon={<Settings2 size={13} aria-hidden="true" />}
                onClick={onToggleConfigPanel}
                data-testid="feishu-toggle-config-btn"
              >
                <span>{t.plugins.toggleConfig}</span>
              </Button>
            </div>
            {feishuStatus && (
              <span className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)' }}>
                {isZh ? '当前推荐通道：' : 'Recommended channel: '}
                <strong style={{ color: 'var(--otv-text-1)' }}>
                  {feishuStatus.recommendedMode === 'lark-cli'
                    ? 'lark-cli'
                    : feishuStatus.recommendedMode === 'openapi'
                      ? 'Feishu OpenAPI'
                      : isZh
                        ? '尚未就绪（可使用 Markdown 兜底）'
                        : 'Not ready (use Markdown fallback)'}
                </strong>
              </span>
            )}
          </div>

          {/* Collapsible OpenAPI Credentials Panel */}
          {showConfigPanel && (
            <div
              style={{
                padding: 'var(--od-space-14)',
                borderRadius: 'var(--otv-radius-md)',
                background: 'var(--otv-surface-2)',
                border: '1px solid var(--otv-border)',
                display: 'flex',
                flexDirection: 'column',
                gap: 'var(--od-space-12)',
              }}
              data-testid="feishu-config-panel"
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-6)', fontWeight: 600, fontSize: 'var(--od-text-md)' }}>
                <KeyRound size={14} className="otv-accent-text" />
                <span>{t.plugins.toggleConfig}</span>
              </div>

              <div className="otv-grid-2">
                <div className="otv-form-stack">
                  <label className="otv-muted" style={{ fontSize: 'var(--od-text-sm)' }}>
                    {t.plugins.preferredMode}
                  </label>
                  <select
                    className="otv-select"
                    value={cfgPreferredMode}
                    onChange={(e) => setCfgPreferredMode(e.target.value as FeishuAuthMode)}
                    data-testid="feishu-preferred-mode-select"
                  >
                    <option value="auto">{t.plugins.modeAuto}</option>
                    <option value="lark-cli">{t.plugins.modeCli}</option>
                    <option value="openapi">{t.plugins.modeOpenApi}</option>
                  </select>
                </div>

                <div className="otv-form-stack">
                  <label className="otv-muted" style={{ fontSize: 'var(--od-text-sm)' }}>
                    {t.plugins.apiRegion}
                  </label>
                  <select
                    className="otv-select"
                    value={cfgApiBase}
                    onChange={(e) => setCfgApiBase(e.target.value as FeishuApiBase)}
                    data-testid="feishu-api-base-select"
                  >
                    <option value="feishu">{t.plugins.regionFeishu}</option>
                    <option value="lark">{t.plugins.regionLark}</option>
                  </select>
                </div>

                <div className="otv-form-stack">
                  <label className="otv-muted" style={{ fontSize: 'var(--od-text-sm)' }}>
                    {t.plugins.appIdLabel}
                  </label>
                  <input
                    type="text"
                    className="otv-input"
                    value={cfgAppId}
                    onChange={(e) => setCfgAppId(e.target.value)}
                    placeholder="cli_a1b2c3d4e5f6"
                    autoComplete="off"
                    data-testid="feishu-app-id-input"
                  />
                </div>

                <div className="otv-form-stack">
                  <label className="otv-muted" style={{ fontSize: 'var(--od-text-sm)' }}>
                    {t.plugins.appSecretLabel}
                  </label>
                  <input
                    type="password"
                    className="otv-input"
                    value={cfgAppSecret}
                    onChange={(e) => setCfgAppSecret(e.target.value)}
                    placeholder={
                      feishuConfig?.hasAppSecret
                        ? t.plugins.appSecretSavedPlaceholder
                        : t.plugins.appSecretPlaceholder
                    }
                    autoComplete="new-password"
                    data-testid="feishu-app-secret-input"
                  />
                </div>
              </div>

              <div className="otv-form-row" style={{ flexWrap: 'wrap', gap: 'var(--od-space-8)' }}>
                <div style={{ display: 'flex', gap: 'var(--od-space-8)', flexWrap: 'wrap' }}>
                  <Button
                    type="button"
                    variant="primary"
                    size="md"
                    loading={savingConfig}
                    onClick={() => void handleSaveFeishuConfig(true)}
                    data-testid="feishu-save-verify-btn"
                  >
                    <span>{t.plugins.saveAndVerify}</span>
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="md"
                    disabled={savingConfig}
                    onClick={() => void handleSaveFeishuConfig(false)}
                    data-testid="feishu-save-config-btn"
                  >
                    <span>{t.plugins.saveConfig}</span>
                  </Button>
                </div>
                {feishuConfig?.hasAppSecret && feishuConfig.source === 'config' && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="md"
                    disabled={savingConfig}
                    icon={<Trash2 size={13} aria-hidden="true" />}
                    onClick={() => void handleClearFeishuSecret()}
                    data-testid="feishu-clear-secret-btn"
                  >
                    <span>{t.plugins.clearSecret}</span>
                  </Button>
                )}
                {feishuConfig?.hasAppSecret && feishuConfig.source === 'env' && (
                  <span className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)' }}>
                    {isZh
                      ? '当前凭据来自环境变量（FEISHU_APP_ID / FEISHU_APP_SECRET）'
                      : 'Active credentials loaded from environment variables (FEISHU_APP_ID / FEISHU_APP_SECRET)'}
                  </span>
                )}
              </div>
            </div>
          )}

          {/* Feishu Doc URL Fetch Bar */}
          <div className="otv-form-stack">
            <label className="otv-muted" style={{ fontSize: 'var(--od-text-sm)' }}>
              {t.plugins.feishuUrlLabel}
            </label>
            <div style={{ display: 'flex', gap: 'var(--od-space-8)', flexWrap: 'wrap' }}>
              <input
                type="text"
                className="otv-input"
                style={{ flex: '1 1 320px' }}
                value={feishuUrl}
                onChange={(e) => handleFeishuUrlChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleFetchFeishu();
                  }
                }}
                placeholder={t.plugins.feishuUrlPlaceholder}
                data-testid="feishu-doc-url-input"
              />
              <select
                className="otv-select"
                style={{ width: 170 }}
                value={feishuFetchMode}
                onChange={(e) => setFeishuFetchMode(e.target.value as FeishuAuthMode)}
                aria-label={t.plugins.preferredMode}
              >
                <option value="auto">{t.plugins.modeAuto}</option>
                <option value="lark-cli">{t.plugins.modeCli}</option>
                <option value="openapi">{t.plugins.modeOpenApi}</option>
              </select>
              <Button
                type="button"
                variant="primary"
                size="lg"
                loading={fetchingFeishu}
                disabled={!feishuUrl.trim() || fetchingFeishu}
                icon={fetchingFeishu ? undefined : <CloudDownload size={14} aria-hidden="true" />}
                onClick={() => void handleFetchFeishu()}
                data-testid="feishu-fetch-btn"
              >
                <span>{fetchingFeishu ? t.plugins.fetching : t.plugins.fetchPreview}</span>
              </Button>
            </div>
          </div>

          {/* Fetched Preview */}
          {fetchedDoc && (
            <div
              style={{
                padding: 'var(--od-space-14)',
                borderRadius: 'var(--otv-radius-md)',
                background: 'var(--otv-surface-2)',
                border: '1px solid var(--otv-border)',
                display: 'flex',
                flexDirection: 'column',
                gap: 'var(--od-space-10)',
              }}
              data-testid="feishu-doc-preview"
            >
              <div className="otv-form-row" style={{ flexWrap: 'wrap', gap: 'var(--od-space-8)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-6)' }}>
                  <CheckCircle2 size={14} style={{ color: 'var(--otv-success)' }} />
                  <strong style={{ fontSize: 'var(--od-text-md)' }}>{t.plugins.previewHeading}</strong>
                </div>
                <div style={{ display: 'flex', gap: 'var(--od-space-6)', flexWrap: 'wrap' }}>
                  <span className="otv-badge otv-badge-accent">{fetchedDoc.mode}</span>
                  {fetchedDoc.docType && fetchedDoc.docType !== 'unknown' && (
                    <span className="otv-badge">{fetchedDoc.docType}</span>
                  )}
                  <span className="otv-badge">
                    {feishuDraftMarkdown.length} {t.plugins.charsUnit} ·{' '}
                    {feishuDraftMarkdown ? feishuDraftMarkdown.split('\n').length : 0} {t.plugins.linesUnit}
                  </span>
                  {detectedImagesCount > 0 && (
                    <span className="otv-badge otv-badge-cyan">
                      {detectedImagesCount} {t.plugins.imagesUnit}
                    </span>
                  )}
                  {(fetchedDoc.shotsPreviewCount ?? 0) > 0 && (
                    <span className="otv-badge otv-badge-success">
                      {fetchedDoc.shotsPreviewCount} {t.plugins.shotsDetectedUnit}
                    </span>
                  )}
                </div>
              </div>

              {fetchedDoc.tablePreview && (
                <div
                  style={{
                    padding: 'var(--od-space-10) var(--od-space-12)',
                    borderRadius: 'var(--otv-radius-xs)',
                    background: 'var(--otv-inset)',
                    border: '1px solid var(--otv-border-subtle)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 'var(--od-space-6)',
                  }}
                  data-testid="feishu-table-preview"
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-8)', flexWrap: 'wrap', fontSize: 'var(--od-text-sm)' }}>
                    <Table2 size={13} className="otv-accent-text" aria-hidden="true" />
                    <strong>
                      {fetchedDoc.tablePreview.tableName ||
                        (fetchedDoc.tablePreview.kind === 'base'
                          ? isZh
                            ? '多维表格数据表'
                            : 'Bitable Table'
                          : isZh
                            ? '电子表格子表'
                            : 'Worksheet')}
                    </strong>
                    <span className="otv-badge">
                      {fetchedDoc.tablePreview.rowCount}
                      {fetchedDoc.tablePreview.totalRows ? `/${fetchedDoc.tablePreview.totalRows}` : ''}{' '}
                      {t.plugins.tableRowsUnit}
                    </span>
                    <span className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)' }}>
                      {isZh ? '已按行解析为可编辑分镜 / 表格 Markdown' : 'Parsed row-by-row into editable Markdown'}
                    </span>
                  </div>
                  <div style={{ display: 'flex', gap: 'var(--od-space-4)', flexWrap: 'wrap' }}>
                    {fetchedDoc.tablePreview.columns.map((col) => (
                      <span key={col} className="otv-badge" style={{ fontSize: 'var(--od-text-xs)' }}>
                        {col}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {fetchedDoc.warnings && fetchedDoc.warnings.length > 0 && (
                <div
                  style={{
                    padding: 'var(--od-space-8) var(--od-space-10)',
                    borderRadius: 'var(--otv-radius-xs)',
                    background: 'var(--otv-warning-soft)',
                    color: 'var(--otv-warning)',
                    fontSize: 'var(--od-text-sm)',
                  }}
                >
                  {fetchedDoc.warnings.join(' · ')}
                </div>
              )}

              <div className="otv-form-stack">
                <label className="otv-muted" style={{ fontSize: 'var(--od-text-sm)' }}>
                  {t.plugins.docTitleLabel}
                </label>
                <input
                  type="text"
                  className="otv-input"
                  value={feishuDraftTitle}
                  onChange={(e) => setFeishuDraftTitle(e.target.value)}
                  data-testid="feishu-preview-title"
                />
              </div>

              <div className="otv-form-stack">
                <label className="otv-muted" style={{ fontSize: 'var(--od-text-sm)' }}>
                  {t.plugins.docContentLabel}
                </label>
                <textarea
                  className="otv-textarea"
                  rows={8}
                  value={feishuDraftMarkdown}
                  onChange={(e) => setFeishuDraftMarkdown(e.target.value)}
                  style={{ fontFamily: 'var(--otv-font-mono)', fontSize: 'var(--od-text-sm)' }}
                  data-testid="feishu-preview-markdown"
                />
              </div>
            </div>
          )}
        </div>
      )}

      {/* MARKDOWN TAB */}
      {activeTab === 'markdown' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--od-space-12)' }} data-testid="markdown-importer-panel">
          <div className="otv-form-row" style={{ flexWrap: 'wrap', gap: 'var(--od-space-8)' }}>
            <div style={{ display: 'flex', gap: 'var(--od-space-8)', flexWrap: 'wrap' }}>
              <input
                ref={fileInputRef}
                type="file"
                accept=".md,.markdown,.txt,text/markdown,text/plain"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  void handleFileSelected(file);
                  e.target.value = '';
                }}
              />
              <Button
                type="button"
                variant="secondary"
                size="md"
                icon={<Upload size={13} aria-hidden="true" />}
                onClick={() => fileInputRef.current?.click()}
                data-testid="markdown-upload-btn"
              >
                <span>{t.plugins.uploadMarkdownFile}</span>
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="md"
                icon={<Sparkles size={13} aria-hidden="true" />}
                onClick={handleLoadSample}
                data-testid="markdown-sample-btn"
              >
                <span>{t.plugins.loadSampleScript}</span>
              </Button>
            </div>
            {mdContent && (
              <span className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)' }}>
                {mdFilename ? `${mdFilename} · ` : ''}
                {mdContent.length} {t.plugins.charsUnit} · {mdContent.split('\n').length} {t.plugins.linesUnit}
              </span>
            )}
          </div>

          <div className="otv-form-stack">
            <label className="otv-muted" style={{ fontSize: 'var(--od-text-sm)' }}>
              {t.plugins.docTitleLabel}
            </label>
            <input
              type="text"
              className="otv-input"
              value={mdTitle}
              onChange={(e) => setMdTitle(e.target.value)}
              placeholder={isZh ? '可选，留空自动从 Markdown 首个标题提取' : 'Optional — auto-extracted from first # heading'}
              data-testid="markdown-title-input"
            />
          </div>

          <div className="otv-form-stack">
            <label className="otv-muted" style={{ fontSize: 'var(--od-text-sm)' }}>
              {t.plugins.docContentLabel}
            </label>
            <textarea
              className="otv-textarea"
              rows={9}
              value={mdContent}
              onChange={(e) => {
                setMdContent(e.target.value);
                setMdInputMode('paste');
              }}
              placeholder={t.plugins.markdownPlaceholder}
              style={{ fontFamily: 'var(--otv-font-mono)', fontSize: 'var(--od-text-sm)' }}
              data-testid="markdown-content-input"
            />
          </div>
        </div>
      )}

      {/* Error Message */}
      {activeError && (
        <div
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            gap: 'var(--od-space-8)',
            padding: 'var(--od-space-10) var(--od-space-12)',
            borderRadius: 'var(--otv-radius-sm)',
            background: 'var(--otv-danger-soft)',
            color: 'var(--otv-danger)',
            fontSize: 'var(--od-text-sm)',
            wordBreak: 'break-word',
          }}
          data-testid="plugin-importer-error"
        >
          <AlertCircle size={14} style={{ flexShrink: 0, marginTop: 'var(--od-space-2)' }} />
          <span>{activeError}</span>
        </div>
      )}

      {/* Unified Import Destination & Canvas Generation Bar */}
      <div
        style={{
          padding: 'var(--od-space-14)',
          borderRadius: 'var(--otv-radius-md)',
          background: 'var(--otv-inset)',
          border: '1px solid var(--otv-border-subtle)',
          display: 'flex',
          flexDirection: 'column',
          gap: 'var(--od-space-12)',
        }}
      >
        <div className="otv-form-row" style={{ flexWrap: 'wrap', gap: 'var(--od-space-10)' }}>
          <strong style={{ fontSize: 'var(--od-text-sm)' }}>{t.plugins.importTargetLabel}</strong>
          <div className="otv-seg-tabs" role="group" aria-label={t.plugins.importTargetLabel}>
            <Button
              type="button"
              variant="plain"
              className={cn('otv-seg-tab', importTarget === 'new-project' && 'active')}
              onClick={() => setImportTarget('new-project')}
              data-testid="import-target-new"
            >
              {t.plugins.targetNewProject}
            </Button>
            <Button
              type="button"
              variant="plain"
              className={cn('otv-seg-tab', importTarget === 'existing-project' && 'active')}
              onClick={() => setImportTarget('existing-project')}
              data-testid="import-target-existing"
            >
              {t.plugins.targetExistingProject}
            </Button>
          </div>
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
            gap: 'var(--od-space-10)',
          }}
        >
          {importTarget === 'new-project' ? (
            <>
              <div className="otv-form-stack">
                <label className="otv-muted" style={{ fontSize: 'var(--od-text-xs)' }}>
                  {t.plugins.projectNameLabel}
                </label>
                <input
                  type="text"
                  className="otv-input"
                  value={projectName}
                  onChange={(e) => setProjectName(e.target.value)}
                  placeholder={t.plugins.projectNamePlaceholder}
                  data-testid="import-project-name-input"
                />
              </div>

              <div className="otv-form-stack">
                <label className="otv-muted" style={{ fontSize: 'var(--od-text-xs)' }}>
                  {t.plugins.projectKindLabel}
                </label>
                <select
                  className="otv-select"
                  value={projectKind}
                  onChange={(e) => setProjectKind(e.target.value as ProjectMetadata['kind'])}
                >
                  <option value="short-drama">{t.plugins.kindShortDrama}</option>
                  <option value="comic-drama">{t.plugins.kindComicDrama}</option>
                  <option value="video">{t.plugins.kindVideo}</option>
                  <option value="custom">{t.plugins.kindCustom}</option>
                </select>
              </div>

              <div className="otv-form-stack">
                <label className="otv-muted" style={{ fontSize: 'var(--od-text-xs)' }}>
                  {t.plugins.aspectRatioLabel}
                </label>
                <select
                  className="otv-select"
                  value={aspectRatio}
                  onChange={(e) => setAspectRatio(e.target.value as AspectRatio)}
                >
                  <option value="9:16">9:16</option>
                  <option value="16:9">16:9</option>
                  <option value="1:1">1:1</option>
                  <option value="4:3">4:3</option>
                  <option value="3:4">3:4</option>
                </select>
              </div>
            </>
          ) : (
            <div className="otv-form-stack">
              <label className="otv-muted" style={{ fontSize: 'var(--od-text-xs)' }}>
                {t.plugins.existingProjectLabel}
              </label>
              <select
                className="otv-select"
                value={selectedProjectId}
                onChange={(e) => setSelectedProjectId(e.target.value)}
                disabled={projects.length === 0}
                data-testid="import-existing-project-select"
              >
                {projects.length === 0 ? (
                  <option value="">{t.plugins.noExistingProjects}</option>
                ) : (
                  projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.aspectRatio})
                    </option>
                  ))
                )}
              </select>
            </div>
          )}

          <div className="otv-form-stack">
            <label className="otv-muted" style={{ fontSize: 'var(--od-text-xs)' }}>
              {t.plugins.nodeTypeLabel}
            </label>
            <select
              className="otv-select"
              value={nodeType}
              onChange={(e) => setNodeType(e.target.value as 'script' | 'text')}
              data-testid="import-node-type-select"
            >
              <option value="script">{t.plugins.nodeTypeScript}</option>
              <option value="text">{t.plugins.nodeTypeText}</option>
            </select>
          </div>
        </div>

        <div className="otv-form-row" style={{ flexWrap: 'wrap', gap: 'var(--od-space-12)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-16)', flexWrap: 'wrap' }}>
            <label
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 'var(--od-space-6)',
                fontSize: 'var(--od-text-sm)',
                color: 'var(--otv-text-2)',
                cursor: 'pointer',
              }}
            >
              <input
                type="checkbox"
                checked={extractEntities}
                onChange={(e) => setExtractEntities(e.target.checked)}
                data-testid="import-extract-entities-checkbox"
              />
              <span>{t.plugins.extractEntitiesLabel}</span>
            </label>

            {activeTab === 'feishu' && detectedImagesCount > 0 && (
              <label
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 'var(--od-space-6)',
                  fontSize: 'var(--od-text-sm)',
                  color: 'var(--otv-text-2)',
                  cursor: 'pointer',
                }}
              >
                <input
                  type="checkbox"
                  checked={downloadImages}
                  onChange={(e) => setDownloadImages(e.target.checked)}
                  data-testid="import-download-images-checkbox"
                />
                <span>
                  {t.plugins.downloadImagesLabel} ({detectedImagesCount})
                </span>
              </label>
            )}
          </div>

          <Button
            type="button"
            variant="primary"
            size="lg"
            loading={importing}
            disabled={!canSubmitImport}
            icon={importing ? undefined : <Wand2 size={14} aria-hidden="true" />}
            onClick={() => void handleImportToCanvas()}
            data-testid="plugin-import-submit-btn"
          >
            <span>{importing ? t.plugins.importing : t.plugins.importAction}</span>
          </Button>
        </div>
      </div>
    </section>
  );
}
