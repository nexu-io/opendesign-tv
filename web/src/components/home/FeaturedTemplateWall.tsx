import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, Play, X } from 'lucide-react';
import { Button, buttonClasses, buttonSizes } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { useNavigate } from 'react-router';
import { FEATURED_CANVAS_CASES, type FeaturedCanvasCase, type FeaturedCategory } from '../../data/featuredCases';
import { buildWorkspacePath } from '../../router/paths';
import { useAppStore, useI18n } from '../../store/useAppStore';
import { tx } from '@/i18n/runtime';

interface FeaturedTemplateWallProps {
  variant?: 'home' | 'page';
  headerRight?: ReactNode;
  busy: boolean;
  openingCaseId: string | null;
  onOpeningChange: (id: string | null) => void;
}

const categories = [
  { id: 'recommended', zh: '推荐', en: 'Recommended' },
  { id: 'short-drama', zh: '竖屏短剧', en: 'Short Drama' },
  { id: 'comic-drama', zh: '国风漫剧', en: 'Motion Comic' },
  { id: 'workflow', zh: '进阶工作流', en: 'Workflows' },
] as const;

function SamplePlayer({ video, poster }: NonNullable<FeaturedCanvasCase['sample']>) {
  const locale = useAppStore((s) => s.locale);
  const zh = locale === 'zh-CN';
  const [src, setSrc] = useState<string>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    // The local static server returns whole files with no range support. Give
    // the player a seekable MP4 only while this preview is open.
    const controller = new AbortController();
    let url: string | undefined;
    async function load() {
      try {
        const response = await fetch(video, { signal: controller.signal });
        if (!response.ok) throw new Error(response.statusText);
        const file = await response.blob();
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(file.slice(0, file.size, 'video/mp4'));
        setSrc(url);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    }
    void load();
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [video]);

  if (failed) return <p role="alert">{tx('样片暂时无法播放，仍可使用模板。', 'Preview unavailable. You can still use this template.')}</p>;
  return <video src={src} poster={poster} autoPlay controls playsInline onError={() => setFailed(true)} />;
}

export function FeaturedTemplateWall({
  variant = 'home',
  headerRight,
  busy,
  openingCaseId,
  onOpeningChange,
}: FeaturedTemplateWallProps) {
  const t = useI18n();
  const navigate = useNavigate();
  const locale = useAppStore((s) => s.locale);
  const templates = useAppStore((s) => s.templates);
  const createProject = useAppStore((s) => s.createProject);
  const createProjectFromTemplate = useAppStore((s) => s.createProjectFromTemplate);
  const setNodes = useAppStore((s) => s.setNodes);
  const setEdges = useAppStore((s) => s.setEdges);
  const pushToast = useAppStore((s) => s.pushToast);

  const zh = locale === 'zh-CN';
  const [category, setCategory] = useState<FeaturedCategory>('recommended');
  const [preview, setPreview] = useState<FeaturedCanvasCase | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const featuredItems = useMemo<FeaturedCanvasCase[]>(() => {
    const serverById = new Map(templates.map((tpl) => [tpl.id, tpl]));
    const fallbackIds = new Set(
      FEATURED_CANVAS_CASES.map((item) => item.serverTemplateId).filter(Boolean),
    );
    const toFeaturedCase = (tpl: (typeof templates)[number]): FeaturedCanvasCase => {
      const local = FEATURED_CANVAS_CASES.find((item) => item.serverTemplateId === tpl.id);
      const en = tpl.i18n?.['en-US'];
      const cn = tpl.i18n?.['zh-CN'];
      const category: FeaturedCanvasCase['category'] =
        tpl.category === 'short-drama' || tpl.category === 'comic-drama'
          ? tpl.category
          : 'workflow';
      const kind: FeaturedCanvasCase['kind'] =
        tpl.kind ??
        (tpl.category === 'comic-drama'
          ? 'comic-drama'
          : tpl.category === 'short-drama'
            ? 'short-drama'
            : 'video');
      return {
        id: local?.id ?? tpl.id,
        sample: local?.sample,
        serverTemplateId: tpl.id,
        category,
        kind,
        aspectRatio: tpl.aspectRatio,
        titleZh: cn?.name?.trim() || tpl.name,
        titleEn: en?.name?.trim() || local?.titleEn || tpl.name,
        subtitleZh: cn?.description?.trim() || tpl.description,
        subtitleEn: en?.description?.trim() || local?.subtitleEn || tpl.description,
        badgeZh: cn?.badge || tpl.badge || '官方模板',
        badgeEn: en?.badge?.trim() || local?.badgeEn || tpl.badge || 'Featured',
        nodeCount: tpl.nodeCount ?? tpl.nodes.length,
        estCost: tpl.estCost ?? '~$0.25',
        posterGradient: tpl.posterGradient ?? 'var(--otv-elevated)',
        posterAccent: tpl.posterAccent ?? 'var(--od-brand-primary)',
        posterTagZh: cn?.posterTag || tpl.posterTag || tpl.tags[0] || '模板',
        posterTagEn: en?.posterTag?.trim() || local?.posterTagEn || tpl.posterTag || 'TEMPLATE',
        coverImage: tpl.coverImageUrl ?? local?.coverImage,
        coverPosition: tpl.coverImageUrl ? undefined : local?.coverPosition,
      };
    };

    const mappedPrism: FeaturedCanvasCase[] = templates
      .filter((tpl) => tpl.source === 'prism')
      .map(toFeaturedCase);

    const prismIds = new Set(mappedPrism.map((item) => item.serverTemplateId));
    const mappedRepoNew: FeaturedCanvasCase[] = templates
      .filter(
        (tpl) =>
          tpl.source === 'repository' && !prismIds.has(tpl.id) && !fallbackIds.has(tpl.id),
      )
      .map(toFeaturedCase);

    const fallbackItems = FEATURED_CANVAS_CASES.filter(
      (item) => !item.serverTemplateId || !prismIds.has(item.serverTemplateId),
    ).map((item) => {
      const matched = item.serverTemplateId ? serverById.get(item.serverTemplateId) : undefined;
      if (!matched?.coverImageUrl) return item;
      return {
        ...item,
        coverImage: matched.coverImageUrl,
      };
    });

    return [...mappedPrism, ...mappedRepoNew, ...fallbackItems];
  }, [templates]);

  const items = useMemo(() => {
    const visible = featuredItems.filter(item => category === 'recommended' || item.category === category);
    const title = (item: FeaturedCanvasCase) => (tx(item.titleZh, item.titleEn)).trim().toLowerCase();
    // Only move a nearby alternative forward. Small catalogs can still show repeats.
    for (let i = 1; i < visible.length; i++) {
      const previous = visible[i - 1];
      const different = (item: FeaturedCanvasCase) =>
        (!previous.coverImage || previous.coverImage !== item.coverImage) && title(previous) !== title(item);
      if (different(visible[i])) continue;
      const offset = visible.slice(i + 1, i + 4).findIndex(different);
      if (offset >= 0) visible.splice(i, 0, ...visible.splice(i + 1 + offset, 1));
    }
    return visible;
  }, [category, featuredItems, zh]);

  const onUse = async (item: FeaturedCanvasCase) => {
    if (busy) return;
    onOpeningChange(item.id);
    try {
      const title = tx(item.titleZh, item.titleEn);
      let created;
      if (item.serverTemplateId) {
        created = await createProjectFromTemplate(item.serverTemplateId, title);
      } else {
        created = await createProject({
          name: title,
          kind: item.kind,
          aspectRatio: item.aspectRatio,
          description: tx(item.subtitleZh, item.subtitleEn),
        });
        if (item.buildGraph) {
          const graph = item.buildGraph();
          setNodes(graph.nodes, false);
          setEdges(graph.edges, true);
        }
      }
      const cid = useAppStore.getState().activeCanvasId ?? created.activeCanvasId ?? created.canvases?.[0]?.id;
      void navigate(buildWorkspacePath(created.id, 'canvas', cid), {
        state: { remixedTemplateId: item.serverTemplateId },
      });
      pushToast(
        tx('已打开「{0}」，可直接微调或运行', 'Opened "{0}" in canvas', [title]),
        'success',
      );
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Failed to open template', 'error');
    } finally {
      onOpeningChange(null);
    }
  };

  return (
    <section className={variant === 'home' ? 'otv-home-templates' : 'otv-featured-section'}
      data-testid={variant === 'home' ? 'home-featured-wall' : 'featured-wall'}>
      {variant === 'page' ? (
        <div className="otv-featured-page-header">
          <div>
            <h1 className="otv-page-title">{t.community.featuredTitle}</h1>
            <div className="otv-muted otv-featured-page-subtitle">{t.community.featuredSubtitle}</div>
          </div>
          {headerRight}
        </div>
      ) : (
        <div className="otv-featured-header">
          <h2>{t.home.featuredTemplates}</h2>
          <Button type="button" variant="ghost" size="md" onClick={() => void navigate('/featured')}>
            {tx('全部模板', 'All templates')} <ArrowRight size={13} aria-hidden="true" />
          </Button>
        </div>
      )}
      <div className="otv-featured-tabs">
        {categories.map(tab => (
          <Button key={tab.id} type="button" variant="plain"
            className={`otv-featured-tab ${category === tab.id ? 'active' : ''}`}
            aria-pressed={category === tab.id} onClick={() => setCategory(tab.id)}>
            {tx(tab.zh, tab.en)}
          </Button>
        ))}
      </div>
      <div className="otv-featured-grid" data-category={category}>
        {items.map(item => {
          const title = tx(item.titleZh, item.titleEn);
          const subtitle = tx(item.subtitleZh, item.subtitleEn);
          const sample = item.sample;
          return (
            <article key={item.id} className="otv-featured-card" data-has-sample={!!sample}>
              <div className="otv-featured-cover" style={{ background: item.posterGradient }}>
                {item.coverImage ? (
                  <img src={item.coverImage} style={{ objectPosition: item.coverPosition }} alt="" loading="lazy" />
                ) : (
                  <span className="otv-featured-fallback" aria-hidden="true">
                    {title}
                  </span>
                )}
                {sample && (
                  <Button type="button" variant="plain" className="otv-featured-poster"
                    data-testid={`home-poster-${item.id}`}
                    aria-label={`${t.home.previewSample} ${title}`}
                    onClick={() => {
                      setPreview(item);
                      dialog.current?.showModal();
                    }}>
                    <span className="otv-featured-play" aria-hidden="true">
                      <Play size={18} fill="currentColor" />
                    </span>
                  </Button>
                )}
                <Button type="button" variant="plain" className="otv-featured-use"
                  data-testid={variant === 'page' && item.serverTemplateId
                    ? `remix-template-${item.serverTemplateId}`
                    : `featured-case-${item.id}`}
                  aria-label={`${t.home.useTemplate} ${title}`}
                  disabled={busy} loading={openingCaseId === item.id}
                  onClick={() => onUse(item)}>
                  <span className={buttonClasses('primary', buttonSizes.lg)}>{t.home.useTemplate}</span>
                </Button>
              </div>
              <div className="otv-featured-copy">
                <h3 title={title}>{title}</h3>
                <span title={subtitle}>{item.nodeCount} {tx('节点', 'nodes')} · {item.estCost} · {subtitle}</span>
              </div>
            </article>
          );
        })}
      </div>
      <dialog ref={dialog} className="otv-sample-dialog" aria-labelledby="sample-title"
        onClose={() => setPreview(null)}
        onClick={e => { if (e.target === e.currentTarget) dialog.current?.close(); }}>
        {preview?.sample && (
          <div>
            <div className="otv-modal-header">
              <h2 className="otv-modal-title" id="sample-title">{tx(preview.titleZh, preview.titleEn)}</h2>
              <IconButton type="button" variant="ghost" size="md" aria-label={t.app.close}
                icon={<X size={16} />} onClick={() => dialog.current?.close()} />
            </div>
            <SamplePlayer key={preview.id} {...preview.sample} />
            <div className="otv-modal-footer">
              <span className="otv-muted">{tx('使用模板会创建可编辑的画布，不会自动生成视频。', 'Opens an editable canvas without generating video.')}</span>
              <Button type="button" variant="primary" size="lg" disabled={busy} data-testid="use-preview-template"
                onClick={() => {
                  dialog.current?.close();
                  onUse(preview);
                }}>
                {t.home.useTemplate}
              </Button>
            </div>
          </div>
        )}
      </dialog>
    </section>
  );
}
