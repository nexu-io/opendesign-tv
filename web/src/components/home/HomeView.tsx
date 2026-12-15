import { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  ArrowUp,
  Bot,
  Clapperboard,
  Clock,
  FolderOpen,
  GitBranch,
  Loader2,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { Badge } from 'open-design-ui/badge';
import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { useNavigate } from 'react-router';
import { api } from '../../api/client';
import { FEATURED_CANVAS_CASES, type FeaturedCanvasCase, type FeaturedCategory } from '../../data/featuredCases';
import { buildWorkspacePath } from '../../router/paths';
import { useAppStore, useI18n } from '../../store/useAppStore';
import { SelectDropdown } from '../common/SelectDropdown';
import { PluginLogo } from './PluginLogo';

export function HomeView() {
  const t = useI18n();
  const navigate = useNavigate();
  const locale = useAppStore((s) => s.locale);
  const projects = useAppStore((s) => s.projects);
  const projectsLoaded = useAppStore((s) => s.projectsLoaded);
  const models = useAppStore((s) => s.models);
  const localAgents = useAppStore((s) => s.localAgents);
  const announcementDismissed = useAppStore((s) => s.announcementDismissed);
  const dismissAnnouncement = useAppStore((s) => s.dismissAnnouncement);
  const createProject = useAppStore((s) => s.createProject);
  const createProjectFromTemplate = useAppStore((s) => s.createProjectFromTemplate);
  const setNodes = useAppStore((s) => s.setNodes);
  const setEdges = useAppStore((s) => s.setEdges);
  const deleteProject = useAppStore((s) => s.deleteProject);
  const importProjectZip = useAppStore((s) => s.importProjectZip);
  const launchPluginInAgent = useAppStore((s) => s.launchPluginInAgent);
  const openModal = useAppStore((s) => s.openModal);
  const pushToast = useAppStore((s) => s.pushToast);

  const textModels = models.filter((m) => m.modality === 'text');
  const [prompt, setPrompt] = useState('');
  const [selectedAgentId, setSelectedAgentId] = useState('opentv-native');
  const [selectedModelId, setSelectedModelId] = useState(
    textModels[0]?.id ?? 'deepseek-ai/deepseek-v4.1-flash',
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [featuredCategory, setFeaturedCategory] = useState<FeaturedCategory>('all');
  const [openingCaseId, setOpeningCaseId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    if (textModels.length > 0 && !textModels.some((m) => m.id === selectedModelId)) {
      setSelectedModelId(textModels[0].id);
    }
  }, [textModels, selectedModelId]);

  const zipInputRef = useRef<HTMLInputElement | null>(null);

  const handleNewCanvas = async () => {
    setCreating(true);
    try {
      const idx = projects.length + 1;
      const created = await createProject({
        name: locale === 'zh-CN' ? `新建短剧画布 ${idx}` : `New Canvas ${idx}`,
        kind: 'short-drama',
        aspectRatio: '9:16',
      });
      const cid = useAppStore.getState().activeCanvasId ?? created.activeCanvasId ?? created.canvases?.[0]?.id;
      void navigate(buildWorkspacePath(created.id, 'canvas', cid));
    } finally {
      setCreating(false);
    }
  };

  const handleComposerLaunch = async (overridePrompt?: string, kind: 'short-drama' | 'comic-drama' | 'video' = 'short-drama') => {
    const finalPrompt = (overridePrompt ?? prompt).trim();
    if (!finalPrompt || creating) return;
    setCreating(true);
    try {
      const shortTitle = finalPrompt.replace(/\s+/g, ' ').slice(0, 18);
      const created = await createProject({
        name: shortTitle || (locale === 'zh-CN' ? 'AI 创作项目' : 'AI Studio Project'),
        kind,
        aspectRatio: '9:16',
        description: finalPrompt,
        initialPrompt: finalPrompt,
        launchAgent: true,
        agentId: selectedAgentId,
        modelId: selectedModelId,
      });
      setPrompt('');
      const cid = useAppStore.getState().activeCanvasId ?? created.activeCanvasId ?? created.canvases?.[0]?.id;
      void navigate(buildWorkspacePath(created.id, 'canvas', cid));
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Failed to launch project', 'error');
    } finally {
      setCreating(false);
    }
  };

  const handleZipChange = async (file: File | undefined) => {
    if (!file) return;
    try {
      const imported = await importProjectZip(file);
      pushToast(locale === 'zh-CN' ? '项目包导入成功' : 'Project imported', 'success');
      const cid = useAppStore.getState().activeCanvasId ?? imported.activeCanvasId ?? imported.canvases?.[0]?.id;
      void navigate(buildWorkspacePath(imported.id, 'canvas', cid));
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Import failed', 'error');
    }
  };

  const handleOpenFeaturedCase = async (item: FeaturedCanvasCase) => {
    if (openingCaseId) return;
    setOpeningCaseId(item.id);
    try {
      const title = locale === 'zh-CN' ? item.titleZh : item.titleEn;
      let created;
      if (item.serverTemplateId) {
        created = await createProjectFromTemplate(item.serverTemplateId, title);
      } else {
        created = await createProject({
          name: title,
          kind: item.kind,
          aspectRatio: item.aspectRatio,
          description: locale === 'zh-CN' ? item.subtitleZh : item.subtitleEn,
        });
        if (item.buildGraph) {
          const graph = item.buildGraph();
          setNodes(graph.nodes, false);
          setEdges(graph.edges, true);
        }
      }
      const cid = useAppStore.getState().activeCanvasId ?? created.activeCanvasId ?? created.canvases?.[0]?.id;
      void navigate(buildWorkspacePath(created.id, 'canvas', cid));
      pushToast(
        locale === 'zh-CN' ? `已打开「${title}」，可直接微调或运行` : `Opened "${title}" in canvas`,
        'success',
      );
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Failed to open template', 'error');
    } finally {
      setOpeningCaseId(null);
    }
  };

  const visibleFeaturedCases = FEATURED_CANVAS_CASES.filter(
    (c) => featuredCategory === 'all' || c.category === featuredCategory,
  );

  const filteredProjects = projects.filter((p) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return p.name.toLowerCase().includes(q) || p.rootDir.toLowerCase().includes(q);
  });

  const quickPills: Array<{
    id: string;
    label: string;
    icon?: React.ReactNode;
    onClick: () => void;
  }> = [
    {
      id: 'feishu',
      label: t.home.quickPills.feishuDoc,
      icon: <PluginLogo pluginId="feishu-doc-importer" size={16} />,
      onClick: () => {
        if (creating) return;
        setCreating(true);
        void launchPluginInAgent({
          pluginId: 'feishu-doc-importer',
          prompt:
            locale === 'zh-CN'
              ? '请帮我读取下面这条飞书文档或分镜表链接，先预览内容再决定拆解分镜与导入画布：\n'
              : 'Read this Feishu Doc / Bitable / Sheet link first, preview the content, then help import it to the canvas:\n',
          preferNewCanvas: true,
        })
          .then(({ projectId, canvasId }) => {
            void navigate(buildWorkspacePath(projectId, 'canvas', canvasId));
          })
          .catch((err) => {
            pushToast(err instanceof Error ? err.message : 'Failed to open Feishu canvas', 'error');
          })
          .finally(() => setCreating(false));
      },
    },
    {
      id: 'shortDrama',
      label: t.home.quickPills.shortDrama,
      onClick: () =>
        void handleComposerLaunch(
          locale === 'zh-CN'
            ? '创作一部 9:16 赛博雨夜都市悬疑短剧《霓虹雨夜》，拆解 3 个分镜，用 Nano Banana 3 生成首帧，MiniMax H3 生视频，Gemini TTS 配音并合成成片。'
            : 'Create a 9:16 neon rain detective short drama with 3 shots using Nano Banana 3 keyframes, MiniMax H3 video, Gemini TTS, and FFmpeg stitch.',
          'short-drama',
        ),
    },
    {
      id: 'comicDrama',
      label: t.home.quickPills.comicDrama,
      onClick: () =>
        void handleComposerLaunch(
          locale === 'zh-CN'
            ? '制作一部国风赛博漫剧《赛博长安》，玄墨金纹唐装剑客在朱雀大街全息灯笼下对峙，生成角色定妆、3张漫剧分镜与动态视频并合成。'
            : 'Build a Cyber Guofeng motion comic in ChangAn with consistent hero sheet, 3 illustrated panels, dynamic video clips, voiceover, and FFmpeg final cut.',
          'comic-drama',
        ),
    },
    {
      id: 'lowCostVideo',
      label: t.home.quickPills.lowCostVideo,
      onClick: () =>
        void handleComposerLaunch(
          locale === 'zh-CN'
            ? '使用 1/10 成本视频模型 @model:minimax/h3-developer/image-to-video 和 @model:alibaba/happywan/image-to-video 搭建双片段对比测试工作流。'
            : 'Create a 1/10-cost comparison workflow using MiniMax H3 Developer ($0.015/s) and HappyWan ($0.045/s) with FFmpeg merge.',
          'video',
        ),
    },
    {
      id: 'linkLocal',
      label: t.home.quickPills.linkLocal,
      onClick: () => openModal('link-folder'),
    },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }} data-testid="home-view">
      {!announcementDismissed && (
        <div className="otv-announcement">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: '1 1 220px' }}>
            <span className="otv-badge otv-badge-cyan">1/10 COST</span>
            <span style={{ fontSize: 13, fontWeight: 500, wordBreak: 'break-word' }}>{t.home.announcement}</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0, flexWrap: 'wrap' }}>
            <Button
              type="button"
              variant="primary"
              size="md"
              onClick={() => openModal('pricing')}
            >
              <span>{t.home.viewModels}</span>
              <ArrowRight size={13} aria-hidden="true" />
            </Button>
            <IconButton
              type="button"
              variant="ghost"
              size="sm"
              onClick={dismissAnnouncement}
              aria-label="Dismiss banner"
              icon={<X size={14} aria-hidden="true" />}
            />
          </div>
        </div>
      )}

      {/* LibTV-style 3:1 Asymmetric Dotted-Matrix Hero Cards */}
      <div className="otv-action-grid-2">
        <Button
          type="button"
          variant="plain"
          className="otv-hero-card"
          onClick={() => void handleNewCanvas()}
          disabled={creating}
          data-testid="new-canvas-card"
        >
          <span className="otv-hero-plus-tile">
            <Plus size={22} strokeWidth={2.2} aria-hidden="true" />
          </span>
          <div style={{ fontSize: 14, fontWeight: 600 }}>{t.home.newCanvasTitle}</div>
        </Button>

        <div className="otv-hero-card" style={{ cursor: 'default' }}>
          <FolderOpen size={36} strokeWidth={1.4} className="otv-subtle" aria-hidden="true" />
          <div style={{ fontSize: 14, fontWeight: 600 }}>{t.home.importLocalTitle}</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', justifyContent: 'center' }}>
            <Button
              type="button"
              variant="secondary"
              size="md"
              icon={<FolderOpen size={12} aria-hidden="true" />}
              onClick={() => openModal('link-folder')}
              data-testid="link-folder-btn"
            >
              <span>{t.home.linkFolder}</span>
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="md"
              onClick={() => zipInputRef.current?.click()}
            >
              <span>ZIP</span>
            </Button>
            <input
              ref={zipInputRef}
              type="file"
              accept=".zip,.opentv.zip"
              style={{ display: 'none' }}
              onChange={(e) => {
                void handleZipChange(e.target.files?.[0]);
                e.currentTarget.value = '';
              }}
            />
          </div>
        </div>
      </div>

      {/* Central LibTV-style Capsule Agent Creation Composer */}
      <section className="otv-composer-card">
        <div className="otv-composer-inner">
          <div className="otv-composer-pill-bar">
            <IconButton
              type="button"
              variant="ghost"
              size="md"
              className="rounded-full"
              title={t.home.linkFolder}
              aria-label={t.home.linkFolder}
              icon={<Plus size={16} strokeWidth={1.8} aria-hidden="true" />}
              onClick={() => openModal('link-folder')}
            />

            <textarea
              rows={1}
              placeholder={t.home.composerPlaceholder}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey || !e.shiftKey) && e.key === 'Enter') {
                  if (prompt.trim()) {
                    e.preventDefault();
                    void handleComposerLaunch();
                  }
                }
              }}
              data-testid="home-composer-input"
            />

            <IconButton
              type="button"
              variant="plain"
              className="otv-composer-send-circle"
              disabled={creating || !prompt.trim()}
              onClick={() => void handleComposerLaunch()}
              title={t.home.composerLaunch}
              aria-label={t.home.composerLaunch}
              icon={<ArrowUp size={16} strokeWidth={2.2} aria-hidden="true" />}
              data-testid="home-composer-launch"
            />
          </div>

          <div className="otv-composer-pills">
            {quickPills.map((pill) => (
              <Button
                key={pill.id}
                type="button"
                variant="plain"
                className="otv-pill"
                disabled={creating}
                onClick={pill.onClick}
                data-testid={`home-pill-${pill.id}`}
              >
                {pill.icon}
                <span>{pill.label}</span>
              </Button>
            ))}
          </div>

          <div className="otv-composer-meta-row">
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, maxWidth: '100%' }}>
              <Bot size={14} className="otv-subtle" style={{ flexShrink: 0 }} />
              <SelectDropdown
                size="lg"
                className="otv-composer-select-agent"
                value={selectedAgentId}
                onValueChange={setSelectedAgentId}
                ariaLabel="Select Agent"
                options={[
                  {
                    value: 'opentv-native',
                    label: locale === 'zh-CN' ? 'OpenTV 内置创作 Agent' : 'OpenTV Built-in Agent',
                  },
                  ...localAgents
                    .filter((a) => a.installed)
                    .map((a) => ({
                      value: a.id,
                      label: `${a.label} (${a.version ?? 'CLI'})`,
                    })),
                ]}
              />
            </div>

            <SelectDropdown
              size="lg"
              className="otv-composer-select-model"
              value={selectedModelId}
              onValueChange={setSelectedModelId}
              ariaLabel="Select Model"
              options={textModels.map((m) => ({
                value: m.id,
                label: m.priceLabel ? `${m.displayName} (${m.priceLabel})` : m.displayName,
              }))}
            />
          </div>
        </div>
      </section>

      {/* Recent Projects Grid (Shown when user has projects or is searching) */}
      {(projects.length > 0 || searchQuery.trim().length > 0) && (
      <section style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div className="otv-form-row" style={{ flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <h2 style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>{t.home.recentProjects}</h2>
            {projectsLoaded && (
              <Badge count={projects.length} showZero variant="neutral" size="sm" />
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', maxWidth: '100%' }}>
            <div className="otv-search-wrap" style={{ width: 220, maxWidth: '100%' }}>
              <Search size={14} className="otv-subtle" />
              <input
                type="text"
                placeholder={t.home.searchProjects}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>
            {projects.length > 8 && (
              <Button type="button" variant="secondary" size="lg" onClick={() => void navigate('/projects')}>
                <span>{t.home.allProjects}</span>
              </Button>
            )}
          </div>
        </div>

        {filteredProjects.length === 0 ? (
          <div
            className="otv-card otv-card-pad"
            style={{ alignItems: 'center', padding: 'var(--od-space-24) var(--od-space-16)', textAlign: 'center' }}
          >
            <p className="otv-muted" style={{ margin: 0, fontSize: 'var(--od-text-sm)' }}>
              {locale === 'zh-CN' ? '没有匹配的本地项目' : 'No matching local projects'}
            </p>
          </div>
        ) : (
          <div className="otv-grid-4">
            {filteredProjects.slice(0, 8).map((p) => (
              <div
                key={p.id}
                className="otv-project-card"
                style={{ cursor: 'pointer' }}
                onClick={() =>
                  void navigate(
                    buildWorkspacePath(p.id, 'canvas', p.activeCanvasId ?? p.canvases?.[0]?.id),
                  )
                }
                data-testid={`project-card-${p.id}`}
              >
                <div className="otv-project-thumb">
                  {p.coverAssetPath ? (
                    <img
                      src={api.getAssetFileUrl(p.id, p.coverAssetPath)}
                      alt={p.name}
                    />
                  ) : (
                    <Clapperboard size={26} strokeWidth={1.4} className="otv-subtle" />
                  )}
                  <span
                    className="otv-badge otv-project-thumb-overlay"
                    style={{ position: 'absolute', top: 8, left: 8 }}
                  >
                    {p.aspectRatio}
                  </span>
                  <IconButton
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="otv-project-thumb-overlay"
                    style={{
                      position: 'absolute',
                      top: 6,
                      right: 6,
                      background: 'var(--otv-elevated)',
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      void deleteProject(p.id);
                    }}
                    title={t.app.delete}
                    aria-label={t.app.delete}
                    icon={<Trash2 size={13} aria-hidden="true" />}
                  />
                </div>
                <div className="otv-project-body">
                  <div
                    style={{
                      fontWeight: 500,
                      fontSize: 13,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {p.name}
                  </div>
                  <div className="otv-form-row">
                    <span className="otv-subtle" style={{ fontSize: 11, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <Clock size={11} />
                      {new Date(p.updatedAt).toLocaleDateString()}
                    </span>
                    {(p.totalCostUsd ?? 0) > 0 && (
                      <span className="otv-subtle" style={{ fontSize: 11 }}>
                        ${(p.totalCostUsd ?? 0).toFixed(3)}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
      )}

      {/* LibTV-style Featured Short-Drama & Motion-Comic Canvas Wall */}
      <section style={{ display: 'flex', flexDirection: 'column', gap: 'var(--od-space-12)' }} data-testid="home-featured-wall">
        <div className="otv-form-row" style={{ flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-14)', flexWrap: 'wrap' }}>
            <h2 style={{ margin: 0, fontSize: 'var(--od-text-body)', fontWeight: 600 }}>
              {locale === 'zh-CN' ? '创作精选 · 一键试跑短漫剧画布' : 'Featured · One-Click Short Drama & Comic Canvases'}
            </h2>
            <div className="otv-featured-tabs">
              {(
                [
                  { id: 'all', zh: '全部 (8)', en: 'All (8)' },
                  { id: 'short-drama', zh: '竖屏短剧', en: 'Short Drama' },
                  { id: 'comic-drama', zh: '国风漫剧', en: 'Motion Comic' },
                  { id: 'workflow', zh: '进阶工作流', en: 'Workflows' },
                ] as const
              ).map((tab) => (
                <Button
                  key={tab.id}
                  type="button"
                  variant="plain"
                  className={`otv-featured-tab ${featuredCategory === tab.id ? 'active' : ''}`}
                  onClick={() => setFeaturedCategory(tab.id)}
                >
                  {locale === 'zh-CN' ? tab.zh : tab.en}
                </Button>
              ))}
            </div>
          </div>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => void navigate('/featured')}
          >
            <span>{locale === 'zh-CN' ? '全部模板' : 'All Templates'}</span>
            <ArrowRight size={13} aria-hidden="true" />
          </Button>
        </div>

        <div className="otv-grid-4">
          {visibleFeaturedCases.map((item) => {
            const isOpening = openingCaseId === item.id;
            const title = locale === 'zh-CN' ? item.titleZh : item.titleEn;
            const subtitle = locale === 'zh-CN' ? item.subtitleZh : item.subtitleEn;
            return (
              <Button
                key={item.id}
                type="button"
                variant="plain"
                className="otv-featured-card"
                disabled={Boolean(openingCaseId)}
                onClick={() => void handleOpenFeaturedCase(item)}
                data-testid={`featured-case-${item.id}`}
              >
                <div className="otv-featured-poster" style={{ background: item.posterGradient }}>
                  <div
                    className="otv-featured-poster-glow"
                    style={{ background: `radial-gradient(circle at 78% 28%, ${item.posterAccent}55 0%, transparent 62%)` }}
                  />
                  <div className="otv-featured-poster-top">
                    <span className="otv-featured-pill-dark">{item.aspectRatio}</span>
                    <span className="otv-featured-pill-dark">
                      {locale === 'zh-CN' ? item.badgeZh : item.badgeEn}
                    </span>
                  </div>
                  <div className="otv-featured-poster-center">
                    <span className="otv-featured-poster-kicker" style={{ color: item.posterAccent }}>
                      {locale === 'zh-CN' ? item.posterTagZh : item.posterTagEn}
                    </span>
                    <span className="otv-featured-poster-title">{title.split('·')[0].trim()}</span>
                  </div>
                  <div className="otv-featured-poster-cta">
                    {isOpening ? <Loader2 size={13} className="otv-spin" /> : <GitBranch size={13} />}
                    <span>{isOpening ? (locale === 'zh-CN' ? '创建中…' : 'Opening…') : locale === 'zh-CN' ? '打开画布' : 'Open Canvas'}</span>
                  </div>
                </div>

                <div className="otv-featured-meta">
                  <div className="otv-featured-title">{title}</div>
                  <div className="otv-featured-sub" title={subtitle}>
                    <span>{item.nodeCount} {locale === 'zh-CN' ? '节点' : 'nodes'}</span>
                    <span>·</span>
                    <span>{item.estCost}</span>
                    <span>·</span>
                    <span className="otv-featured-sub-desc">{subtitle}</span>
                  </div>
                </div>
              </Button>
            );
          })}
        </div>
      </section>
    </div>
  );
}
