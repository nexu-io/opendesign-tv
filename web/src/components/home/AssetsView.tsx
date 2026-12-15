import { useEffect, useState } from 'react';
import {
  ArrowUpRight,
  FileText,
  Film,
  Image as ImageIcon,
  Music,
  RefreshCw,
  Search,
} from 'lucide-react';
import { Button } from 'open-design-ui/button';
import { Tabs, TabsIndicator, TabsList, TabsTrigger } from 'open-design-ui/tabs';
import { useNavigate } from 'react-router';
import { api } from '../../api/client';
import { buildWorkspacePath } from '../../router/paths';
import { useAppStore, useI18n } from '../../store/useAppStore';
import { tx } from '@/i18n/runtime';

const WAVE_HEIGHTS = [12, 22, 16, 30, 20, 34, 18, 28, 14, 26, 20, 32, 16, 24, 12];

export function AssetsView() {
  const t = useI18n();
  const navigate = useNavigate();
  const locale = useAppStore((s) => s.locale);
  const allAssets = useAppStore((s) => s.allAssets);
  const refreshAllAssets = useAppStore((s) => s.refreshAllAssets);

  const [kindFilter, setKindFilter] = useState<'all' | 'image' | 'video' | 'audio' | 'script'>('all');
  const [query, setQuery] = useState('');

  useEffect(() => {
    void refreshAllAssets();
  }, [refreshAllAssets]);

  const counts = {
    all: allAssets.length,
    image: allAssets.filter((a) => a.kind === 'image').length,
    video: allAssets.filter((a) => a.kind === 'video').length,
    audio: allAssets.filter((a) => a.kind === 'audio').length,
    script: allAssets.filter((a) => a.kind === 'script').length,
  };

  const filtered = allAssets.filter((a) => {
    if (kindFilter !== 'all' && a.kind !== kindFilter) return false;
    if (!query.trim()) return true;
    const q = query.toLowerCase();
    return (
      a.name.toLowerCase().includes(q) ||
      (a.projectName ?? '').toLowerCase().includes(q) ||
      (a.prompt ?? '').toLowerCase().includes(q)
    );
  });

  const badgeLabel = (kind: string, category?: string) => {
    if (locale === 'zh-CN') {
      if (category === 'final') return '成片';
      if (kind === 'image') return '图片';
      if (kind === 'video') return '视频';
      if (kind === 'audio') return '音频';
      if (kind === 'script') return '脚本';
    }
    return category ?? kind;
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }} data-testid="assets-view">
      <div className="otv-page-header">
        <div>
          <h1 className="otv-page-title">{t.app.assets}</h1>
          <div className="otv-page-subtitle">
            {tx('跨项目浏览所有本地生成的图片、视频片段、配音与成片 MP4', 'Browse all locally generated images, clips, audio stems, and stitched finals')}
          </div>
        </div>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          icon={<RefreshCw size={14} aria-hidden="true" />}
          onClick={() => void refreshAllAssets()}
        >
          <span>{t.app.refresh}</span>
        </Button>
      </div>

      <div className="otv-filter-bar">
        <Tabs
          variant="pill"
          size="sm"
          value={kindFilter}
          onValueChange={(value) => setKindFilter(value as typeof kindFilter)}
          className="otv-od-tabs-scroll"
        >
          <TabsList aria-label={t.app.assets}>
            <TabsIndicator />
            {(
              [
                { id: 'all', label: t.assets.all, count: counts.all },
                { id: 'image', label: t.assets.images, count: counts.image },
                { id: 'video', label: t.assets.videos, count: counts.video },
                { id: 'audio', label: t.assets.audio, count: counts.audio },
                { id: 'script', label: t.assets.scripts, count: counts.script },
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
            placeholder={t.app.search}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="otv-card otv-card-pad" style={{ padding: 48, alignItems: 'center', gap: 10 }}>
          <ImageIcon size={24} className="otv-subtle" />
          <p className="otv-muted" style={{ margin: 0 }}>{t.assets.empty}</p>
        </div>
      ) : (
        <div className="otv-grid-4">
          {filtered.map((asset) => {
            const mediaUrl = api.getAssetFileUrl(asset.projectId, asset);
            return (
              <div key={`${asset.projectId}:${asset.id}`} className="otv-card">
                <div className="otv-media-stage">
                  {asset.kind === 'image' && <img src={mediaUrl} alt={asset.name} />}
                  {asset.kind === 'video' && <video src={mediaUrl} controls preload="metadata" />}
                  {asset.kind === 'audio' && (
                    <div className="otv-audio-stage">
                      <div className="otv-audio-waves" aria-hidden="true">
                        {WAVE_HEIGHTS.map((h, idx) => (
                          <span key={idx} style={{ height: h }} />
                        ))}
                      </div>
                      <audio src={mediaUrl} controls />
                    </div>
                  )}
                  {asset.kind !== 'image' && asset.kind !== 'video' && asset.kind !== 'audio' && (
                    <div className="otv-script-stage">
                      <FileText size={20} className="otv-muted" />
                      <div className="otv-script-lines" aria-hidden="true">
                        <span style={{ width: '82%' }} />
                        <span style={{ width: '64%' }} />
                        <span style={{ width: '74%' }} />
                      </div>
                    </div>
                  )}

                  <span className="otv-media-badge">
                    {asset.kind === 'image' && <ImageIcon size={11} />}
                    {asset.kind === 'video' && <Film size={11} />}
                    {asset.kind === 'audio' && <Music size={11} />}
                    {asset.kind !== 'image' && asset.kind !== 'video' && asset.kind !== 'audio' && (
                      <FileText size={11} />
                    )}
                    <span>{badgeLabel(asset.kind, asset.category)}</span>
                  </span>
                </div>

                <div className="otv-asset-body">
                  <div
                    style={{
                      fontWeight: 600,
                      fontSize: 12.5,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                    title={asset.name}
                  >
                    {asset.name}
                  </div>
                  <div className="otv-form-row" style={{ gap: 6 }}>
                    <span
                      className="otv-subtle"
                      style={{
                        fontSize: 11.5,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                      title={asset.projectName ?? asset.projectId}
                    >
                      {asset.projectName ?? asset.projectId}
                    </span>
                    <Button
                      type="button"
                      variant="plain"
                      className="otv-link-action"
                      onClick={() =>
                        void navigate(buildWorkspacePath(asset.projectId, 'canvas', asset.canvasId))
                      }
                    >
                      <span>{tx('打开项目', 'Open')}</span>
                      <ArrowUpRight size={12} aria-hidden="true" />
                    </Button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
