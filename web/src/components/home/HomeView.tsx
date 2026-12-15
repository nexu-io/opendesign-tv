import { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  ArrowUp,
  Bot,
  Clapperboard,
  Clock,
  FolderOpen,
  Plus,
  Search,
  Slash,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { Badge } from 'open-design-ui/badge';
import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { useNavigate } from 'react-router';
import { buildWorkspacePath } from '../../router/paths';
import { useAppStore, useI18n } from '../../store/useAppStore';
import { SelectDropdown } from '../common/SelectDropdown';

export function HomeView() {
  const t = useI18n();
  const navigate = useNavigate();
  const locale = useAppStore((s) => s.locale);
  const projects = useAppStore((s) => s.projects);
  const projectsLoaded = useAppStore((s) => s.projectsLoaded);
  const models = useAppStore((s) => s.models);
  const localAgents = useAppStore((s) => s.localAgents);
  const skills = useAppStore((s) => s.skills);
  const pendingSkillIds = useAppStore((s) => s.pendingSkillIds);
  const mountSkillForComposer = useAppStore((s) => s.mountSkillForComposer);
  const unmountSkillForComposer = useAppStore((s) => s.unmountSkillForComposer);
  const clearPendingSkills = useAppStore((s) => s.clearPendingSkills);
  const announcementDismissed = useAppStore((s) => s.announcementDismissed);
  const dismissAnnouncement = useAppStore((s) => s.dismissAnnouncement);
  const createProject = useAppStore((s) => s.createProject);
  const deleteProject = useAppStore((s) => s.deleteProject);
  const importProjectZip = useAppStore((s) => s.importProjectZip);
  const openModal = useAppStore((s) => s.openModal);
  const pushToast = useAppStore((s) => s.pushToast);

  const textModels = models.filter((m) => m.modality === 'text');
  const [prompt, setPrompt] = useState('');
  const [selectedAgentId, setSelectedAgentId] = useState('opentv-native');
  const [selectedModelId, setSelectedModelId] = useState(
    textModels[0]?.id ?? 'deepseek-ai/deepseek-v4.1-flash',
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [creating, setCreating] = useState(false);
  const [slashOpen, setSlashOpen] = useState(false);
  const [slashQuery, setSlashQuery] = useState('');
  const composerBoxRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const isZh = locale === 'zh-CN';
  const enabledSkills = skills.filter((s) => s.enabled);
  const mountedSkills = pendingSkillIds
    .map((id) => enabledSkills.find((s) => s.id === id))
    .filter((s): s is NonNullable<typeof s> => Boolean(s));
  const filteredSlashSkills = enabledSkills
    .filter((s) => {
      const q = slashQuery.trim().toLowerCase();
      if (!q) return true;
      return (
        s.slashCommand.toLowerCase().includes(q) ||
        s.id.toLowerCase().includes(q) ||
        s.titleZh.toLowerCase().includes(q) ||
        s.titleEn.toLowerCase().includes(q) ||
        s.tags.some((tag) => tag.toLowerCase().includes(q))
      );
    })
    .slice(0, 10);

  useEffect(() => {
    if (!slashOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (composerBoxRef.current && !composerBoxRef.current.contains(e.target as Node)) {
        setSlashOpen(false);
      }
    };
    window.addEventListener('mousedown', onOutside);
    return () => window.removeEventListener('mousedown', onOutside);
  }, [slashOpen]);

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

  const handlePromptChange = (val: string) => {
    setPrompt(val);
    const slashMatch = val.match(/(?:^|\s)\/([^\s/]{0,32})$/);
    if (slashMatch) {
      setSlashQuery(slashMatch[1]);
      setSlashOpen(true);
    } else {
      setSlashOpen(false);
      setSlashQuery('');
    }
  };

  const handlePickHomeSkill = (skillId: string) => {
    const skill = enabledSkills.find((s) => s.id === skillId);
    if (!skill) return;
    mountSkillForComposer(skill.id, 'home_slash');
    const cleaned = prompt.replace(/(?:^|\s)\/([^\s/]{0,32})$/, '').trim();
    if (!cleaned) {
      setPrompt(isZh ? skill.starterPromptZh : skill.starterPromptEn);
    } else {
      setPrompt(`${cleaned} `);
    }
    setSlashOpen(false);
    setSlashQuery('');
    textareaRef.current?.focus();
  };

  const handleComposerLaunch = async (overridePrompt?: string, kind: 'short-drama' | 'comic-drama' | 'video' = 'short-drama') => {
    const finalPrompt = (overridePrompt ?? prompt).trim();
    if (!finalPrompt) return;
    setCreating(true);
    try {
      const shortTitle = finalPrompt.replace(/\s+/g, ' ').slice(0, 18);
      const launchSkillIds = overridePrompt ? [] : mountedSkills.map((s) => s.id);
      const created = await createProject({
        name: shortTitle || (locale === 'zh-CN' ? 'AI 创作项目' : 'AI Studio Project'),
        kind,
        aspectRatio: '9:16',
        description: finalPrompt,
        initialPrompt: finalPrompt,
        launchAgent: true,
        agentId: selectedAgentId,
        modelId: selectedModelId,
        ...(launchSkillIds.length > 0 ? { skillIds: launchSkillIds } : {}),
      });
      setPrompt('');
      if (launchSkillIds.length > 0) {
        clearPendingSkills();
      }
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

  const filteredProjects = projects.filter((p) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return p.name.toLowerCase().includes(q) || p.rootDir.toLowerCase().includes(q);
  });

  const quickPills: Array<{
    label: string;
    onClick: () => void;
  }> = [
    {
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
        <div ref={composerBoxRef} className="otv-composer-inner" style={{ position: 'relative' }}>
          {mountedSkills.length > 0 && (
            <div className="otv-slash-chips-row">
              {mountedSkills.map((sk) => (
                <span key={sk.id} className="otv-badge otv-badge-gold" data-testid={`home-mounted-skill-${sk.id}`}>
                  <Sparkles size={11} />
                  <span>
                    {sk.slashCommand} · {isZh ? sk.titleZh : sk.titleEn}
                  </span>
                  <Button
                    type="button"
                    variant="plain"
                    style={{ display: 'inline-flex', padding: 0, color: 'inherit', cursor: 'pointer' }}
                    aria-label={isZh ? '移除技能' : 'Remove skill'}
                    onClick={() => unmountSkillForComposer(sk.id)}
                  >
                    <X size={11} aria-hidden="true" />
                  </Button>
                </span>
              ))}
            </div>
          )}

          {slashOpen && filteredSlashSkills.length > 0 && (
            <div
              className="otv-popover otv-slash-popover-home"
              data-testid="home-slash-popover"
            >
              <div className="otv-subtle otv-slash-popover-title">
                {isZh ? '输入 / 唤起 OpenTV 技能市场（支持挂载多个技能）' : 'Type / to mount OpenTV Skills'}
              </div>
              {filteredSlashSkills.map((skill) => (
                <Button
                  key={skill.id}
                  type="button"
                  variant="plain"
                  className="otv-mention-item"
                  onClick={() => handlePickHomeSkill(skill.id)}
                  data-testid={`home-slash-skill-${skill.id}`}
                >
                  <div className="otv-slash-item-body">
                    <span className="font-semibold">
                      {skill.slashCommand}{' '}
                      <span className="otv-muted font-medium">
                        {isZh ? skill.titleZh : skill.titleEn}
                      </span>
                    </span>
                    <span className="otv-subtle otv-slash-item-summary">
                      {isZh ? skill.summaryZh : skill.summaryEn}
                    </span>
                  </div>
                  <span
                    className={`otv-badge otv-slash-item-badge ${
                      skill.triggersGenerationCost ? 'otv-badge-gold' : 'otv-badge-success'
                    }`}
                  >
                    {skill.triggersGenerationCost ? (isZh ? '确认后生成' : 'Confirm Spend') : isZh ? '0 消耗' : '$0'}
                  </span>
                </Button>
              ))}
            </div>
          )}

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
            <IconButton
              type="button"
              variant="ghost"
              size="md"
              className="rounded-full"
              title={isZh ? '/ 选择创作技能' : '/ Pick a skill'}
              aria-label={isZh ? '/ 选择创作技能' : '/ Pick a skill'}
              icon={<Slash size={14} strokeWidth={1.8} aria-hidden="true" />}
              onClick={() => setSlashOpen((v) => !v)}
              data-testid="home-composer-slash-btn"
            />

            <textarea
              ref={textareaRef}
              rows={1}
              placeholder={t.home.composerPlaceholder}
              value={prompt}
              onChange={(e) => handlePromptChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && slashOpen) {
                  e.preventDefault();
                  setSlashOpen(false);
                  return;
                }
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
              <Button key={pill.label} type="button" variant="plain" className="otv-pill" onClick={pill.onClick}>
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

      {/* Recent Projects Grid (Frameless LibTV Cards) */}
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

        {!projectsLoaded && projects.length === 0 ? (
          <div className="otv-grid-4" aria-busy="true">
            {[0, 1].map((idx) => (
              <div key={idx} className="otv-project-skeleton">
                <div className="otv-project-skeleton-thumb" />
                <div className="otv-project-skeleton-line" style={{ width: '64%' }} />
                <div className="otv-project-skeleton-line" style={{ width: '40%', height: 10 }} />
              </div>
            ))}
          </div>
        ) : filteredProjects.length === 0 ? (
          <div
            className="otv-card otv-card-pad"
            style={{ alignItems: 'center', padding: '36px 20px', textAlign: 'center' }}
          >
            <Clapperboard size={28} className="otv-subtle" />
            <p className="otv-muted" style={{ margin: '10px 0 0' }}>
              {t.home.noProjects}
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
                      src={`/api/projects/${encodeURIComponent(p.id)}/assets/file?path=${encodeURIComponent(p.coverAssetPath)}`}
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
    </div>
  );
}
