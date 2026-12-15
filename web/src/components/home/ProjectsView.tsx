import { useRef, useState } from 'react';
import {
  Clapperboard,
  Download,
  FolderOpen,
  Layers,
  Plus,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import { Button, buttonClasses } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { Tabs, TabsIndicator, TabsList, TabsTrigger } from 'open-design-ui/tabs';
import { Link, useNavigate } from 'react-router';
import { useProjectActions } from '../chrome/ProjectSwitcher';
import { api } from '../../api/client';
import { buildWorkspacePath } from '../../router/paths';
import { useAppStore, useI18n } from '../../store/useAppStore';
import { ProjectCover, useProjectCovers } from './CardCover';

import { tx } from '@/i18n/runtime';
export function ProjectsView() {
  const t = useI18n();
  const navigate = useNavigate();
  const locale = useAppStore((s) => s.locale);
  const { projects, busy, handleQuickNew } = useProjectActions();
  const projectsLoaded = useAppStore((s) => s.projectsLoaded);
  const deleteProject = useAppStore((s) => s.deleteProject);
  const importProjectZip = useAppStore((s) => s.importProjectZip);
  const openModal = useAppStore((s) => s.openModal);
  const pushToast = useAppStore((s) => s.pushToast);

  const [query, setQuery] = useState('');
  const [kindFilter, setKindFilter] = useState<string>('all');
  const fileRef = useRef<HTMLInputElement | null>(null);

  const covers = useProjectCovers(projects);
  const dateFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', hour12: false });

  const counts = {
    all: projects.length,
    'short-drama': projects.filter((p) => p.kind === 'short-drama').length,
    'comic-drama': projects.filter((p) => p.kind === 'comic-drama').length,
    video: projects.filter((p) => p.kind === 'video').length,
  };

  const filtered = projects.filter((p) => {
    if (kindFilter !== 'all' && p.kind !== kindFilter) return false;
    if (!query.trim()) return true;
    const q = query.toLowerCase();
    return p.name.toLowerCase().includes(q) || p.rootDir.toLowerCase().includes(q);
  });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }} data-testid="projects-view">
      <div className="otv-page-header">
        <h1 className="otv-page-title">{t.home.allProjects}</h1>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            icon={<FolderOpen size={14} aria-hidden="true" />}
            onClick={() => openModal('link-folder')}
          >
            <span>{t.home.linkFolder}</span>
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            icon={<Upload size={14} aria-hidden="true" />}
            onClick={() => fileRef.current?.click()}
          >
            <span>{t.home.importZip}</span>
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept=".zip,.opentv.zip"
            style={{ display: 'none' }}
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.currentTarget.value = '';
              if (!f) return;
              try {
                const imported = await importProjectZip(f);
                const cid =
                  useAppStore.getState().activeCanvasId ??
                  imported.activeCanvasId ??
                  imported.canvases?.[0]?.id;
                void navigate(buildWorkspacePath(imported.id, 'canvas', cid));
              } catch (err) {
                pushToast(err instanceof Error ? err.message : 'Import failed', 'error');
              }
            }}
          />
          <Button
            type="button"
            variant="primary"
            size="sm"
            data-testid="projects-new-btn"
            icon={<Plus size={14} aria-hidden="true" />}
            disabled={busy}
            onClick={() => void handleQuickNew()}
          >
            <span>{t.app.newProject}</span>
          </Button>
        </div>
      </div>

      <div className="otv-filter-bar">
        <Tabs
          variant="pill"
          size="sm"
          value={kindFilter}
          onValueChange={(value) => setKindFilter(String(value))}
          className="otv-od-tabs-scroll"
        >
          <TabsList aria-label={t.home.allProjects}>
            <TabsIndicator />
            {(
              [
                { id: 'all', label: t.assets.all, count: counts.all },
                { id: 'short-drama', label: t.home.shortDrama, count: counts['short-drama'] },
                { id: 'comic-drama', label: t.home.comicDrama, count: counts['comic-drama'] },
                { id: 'video', label: t.home.video, count: counts.video },
              ] as const
            ).map((tab) => (
              <TabsTrigger key={tab.id} value={tab.id}>
                <span>{tab.label}</span>
                <span className="otv-pill-count">{tab.count}</span>
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>

        <div className="otv-search-wrap" style={{ width: 'min(240px, 100%)', maxWidth: '100%' }}>
          <Search size={14} className="otv-subtle" />
          <input
            type="text"
            placeholder={t.home.searchProjects}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      </div>

      {!projectsLoaded && projects.length === 0 ? (
        <div className="otv-grid-3" aria-busy="true">
          {[0, 1, 2].map((idx) => (
            <div key={idx} className="otv-project-skeleton">
              <div className="otv-project-skeleton-thumb" />
              <div className="otv-project-skeleton-line" style={{ width: '62%' }} />
              <div className="otv-project-skeleton-line" style={{ width: '38%', height: 10 }} />
            </div>
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="otv-card otv-card-pad" style={{ padding: 48, alignItems: 'center', gap: 10 }}>
          <Clapperboard size={24} className="otv-subtle" />
          <p className="otv-muted" style={{ margin: 0 }}>{projects.length ? t.home.noMatches : t.home.noProjects}</p>
        </div>
      ) : (
        <div className="otv-grid-3">
          {filtered.map((p) => {
            const timestamp = dateFormat.format(new Date(p.updatedAt));
            const label = `${p.name} · ${timestamp}`;
            return (
              <article key={p.id} data-testid={`project-card-${p.id}`} className="otv-card otv-project-card">
                <Link
                  className="otv-project-open"
                  to={buildWorkspacePath(p.id, 'canvas', p.activeCanvasId ?? p.canvases?.[0]?.id)}
                  title={`${p.name}\n${p.rootDir}`}
                  aria-label={`${t.app.open} ${label}`}
                >
                  <div className="otv-media-stage">
                    <ProjectCover sources={covers.get(p.id)!} />
                    <span className="otv-media-badge">{p.aspectRatio}</span>
                  </div>
                  <div className="otv-asset-body">
                    <div className="otv-project-title">
                      <strong>{p.name}</strong>
                      {p.totalCostUsd > 0 && <span className="otv-project-cost">${p.totalCostUsd.toFixed(3)}</span>}
                    </div>
                    <div className="otv-project-meta">
                      <time dateTime={p.updatedAt} title={p.rootDir}>
                        {tx('更新于', 'Updated')} {timestamp}
                      </time>
                      {p.canvases?.length > 1 && (
                        <span><Layers size={12} aria-hidden="true" /> {p.canvases.length} {tx('个画布', 'canvases')}</span>
                      )}
                    </div>
                  </div>
                </Link>
                <div className="otv-project-actions">
                  <a
                    data-odui-component="icon-button"
                    className={buttonClasses('ghost', 'size-ctl')}
                    href={api.getExportProjectUrl(p.id)}
                    download
                    title={t.home.exportProject}
                    aria-label={`${t.home.exportProject} ${label}`}
                  >
                    <Download size={13} aria-hidden="true" />
                  </a>
                  <IconButton
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => void deleteProject(p.id)}
                    title={t.app.delete}
                    aria-label={`${t.app.delete} ${label}`}
                    icon={<Trash2 size={13} aria-hidden="true" />}
                  />
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
