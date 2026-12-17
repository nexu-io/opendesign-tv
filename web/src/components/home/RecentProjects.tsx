import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import RiArrowLeftSLine from 'open-design-ui/icons/arrow-left-s-line';
import RiArrowRightSLine from 'open-design-ui/icons/arrow-right-s-line';
import RiFileCopyLine from 'open-design-ui/icons/file-copy-line';
import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import type { ProjectMetadata } from '@shared/types';
import { buildWorkspacePath } from '../../router/paths';
import { useAppStore } from '../../store/useAppStore';
import { useI18n } from '../../store/useI18n';
import { ProjectCover, useProjectCovers } from './CardCover';

export function RecentProjects({ projects }: { projects: ProjectMetadata[] }) {
  const navigate = useNavigate();
  const duplicateProject = useAppStore((s) => s.duplicateProject);
  const covers = useProjectCovers(projects);
  const [duplicatingId, setDuplicatingId] = useState<string | null>(null);
  const recent = useMemo(() => [...projects]
    .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))
    .slice(0, 8), [projects]);
  return (
    <RecentProjectTrack items={recent.map(project => ({
      id: project.id,
      name: project.name,
      updatedAt: project.updatedAt,
      sources: covers.get(project.id)!,
      to: buildWorkspacePath(project.id, 'canvas', project.activeCanvasId ?? project.canvases?.[0]?.id),
      duplicating: duplicatingId === project.id,
      onDuplicate: () => void (async () => {
        setDuplicatingId(project.id);
        try {
          const copy = await duplicateProject(project.id);
          if (copy) {
            void navigate(buildWorkspacePath(copy.id, 'canvas', copy.activeCanvasId));
          }
        } finally {
          setDuplicatingId((curr) => (curr === project.id ? null : curr));
        }
      })(),
    }))} />
  );
}

type RecentItem = {
  id: string;
  name: string;
  updatedAt: string;
  sources: string[];
  duplicating?: boolean;
  onDuplicate?: () => void;
} & (
  | { to: string }
  | { onOpen: () => void; details: string; disabled: boolean; loading: boolean; testId: string }
);

export function RecentProjectTrack({ items }: { items: RecentItem[] }) {
  const t = useI18n();
  const locale = useAppStore((s) => s.locale);
  const date = useMemo(() => new Intl.DateTimeFormat(locale, {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
  }), [locale]);
  const track = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });

  useEffect(() => {
    const el = track.current!;
    const update = () => {
      const left = el.scrollLeft > 1;
      const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
      setEdges(prev => prev.left === left && prev.right === right ? prev : { left, right });
    };
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    if (!observer) update();
    observer?.observe(el);
    if (el.firstElementChild) observer?.observe(el.firstElementChild);
    el.addEventListener('scroll', update, { passive: true });
    return () => {
      observer?.disconnect();
      el.removeEventListener('scroll', update);
    };
  }, [items.length]);

  function scroll(direction: number) {
    const el = track.current!;
    const [first, second] = el.children;
    if (second) {
      const step = second.getBoundingClientRect().left - first.getBoundingClientRect().left;
      const index = direction > 0 ? Math.floor((el.scrollLeft + 1) / step) + 1 : Math.ceil((el.scrollLeft - 1) / step) - 1;
      el.scrollTo({ left: index * step });
    }
  }

  return (
    <div className="otv-recent-projects" role="group" aria-label={t.home.recentProjects}>
      <div className="otv-recent-track" ref={track} data-fade-right={edges.right || undefined}>
        {items.map(item => {
          const updated = Date.parse(item.updatedAt);
          const timestamp = Number.isFinite(updated) ? date.format(updated) : '';
          const zh = locale === 'zh-CN';
          const label = `${t.app.open} ${item.name} ${timestamp}`;
          const content = (
            <>
              <ProjectCover sources={item.sources} />
              <span className="otv-recent-copy">
                <strong className="otv-truncate">{item.name}</strong>
                {timestamp && <time dateTime={item.updatedAt}>{timestamp}</time>}
              </span>
            </>
          );
          const trigger = 'to' in item ? (
            <Link key={item.id} className="otv-recent-project" to={item.to} title={item.name} aria-label={label}>
              {content}
            </Link>
          ) : (
            <Button
              key={item.id}
              type="button"
              variant="plain"
              className="otv-recent-project"
              title={`${item.name}\n${item.details}`}
              aria-label={`${label} · ${item.details}`}
              disabled={item.disabled}
              loading={item.loading}
              data-testid={item.testId}
              onClick={item.onOpen}
            >
              {content}
            </Button>
          );
          if (!item.onDuplicate) return trigger;
          return (
            <div key={item.id} className="otv-recent-project-wrap">
              {trigger}
              <IconButton
                type="button"
                variant="plain"
                size="xs"
                className="otv-recent-duplicate-btn"
                data-testid={`duplicate-recent-project-${item.id}`}
                title={zh ? '复制项目' : 'Duplicate project'}
                aria-label={zh ? `复制项目 ${item.name}` : `Duplicate project ${item.name}`}
                disabled={item.duplicating}
                icon={<RiFileCopyLine size={13} aria-hidden="true" />}
                onClick={item.onDuplicate}
              />
            </div>
          );
        })}
      </div>
      {edges.left && (
        <IconButton type="button" variant="plain" className="otv-recent-arrow is-left"
          aria-label={t.home.scrollLeft} icon={<RiArrowLeftSLine size={16} />} onClick={() => scroll(-1)} />
      )}
      {edges.right && (
        <IconButton type="button" variant="plain" className="otv-recent-arrow is-right"
          aria-label={t.home.scrollRight} icon={<RiArrowRightSLine size={16} />} onClick={() => scroll(1)} />
      )}
    </div>
  );
}
