import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Box, Film, Image as ImageIcon, Music, Plus, Search, Upload, X } from 'lucide-react';
import { Button } from 'open-design-ui/button';
import { cn } from 'open-design-ui/cn';
import { IconButton } from 'open-design-ui/icon-button';
import { Tabs, TabsIndicator, TabsList, TabsTrigger } from 'open-design-ui/tabs';
import { isExternalAssetUrl } from '@shared/asset-urls';
import type { AssetItem } from '@shared/types';
import { api } from '@/api/client';
import { useAppStore } from '@/store/useAppStore';
import { tx } from '@/i18n/runtime';

type AssetDrawerTab = 'local' | 'history' | 'team' | 'upload';

export const AssetLibraryDrawer: React.FC = () => {
  const locale = useAppStore((s) => s.locale);
  const activeProjectId = useAppStore((s) => s.activeProjectId);
  const projectAssets = useAppStore((s) => s.projectAssets);
  const allAssets = useAppStore((s) => s.allAssets);
  const refreshProjectAssets = useAppStore((s) => s.refreshProjectAssets);
  const refreshAllAssets = useAppStore((s) => s.refreshAllAssets);
  const uploadAsset = useAppStore((s) => s.uploadAsset);
  const addNode = useAppStore((s) => s.addNode);
  const openModal = useAppStore((s) => s.openModal);
  const setActiveDrawer = useAppStore((s) => s.setActiveDrawer);
  const pushToast = useAppStore((s) => s.pushToast);

  const [tab, setTab] = useState<AssetDrawerTab>('local');
  const [scope, setScope] = useState<'project' | 'all'>('project');
  const [kindFilter, setKindFilter] = useState<'all' | 'image' | 'video' | 'audio' | 'model3d'>('all');
  const [query, setQuery] = useState('');
  const [uploading, setUploading] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const isZh = locale === 'zh-CN';

  useEffect(() => {
    if (scope === 'all') {
      void refreshAllAssets();
    } else if (activeProjectId) {
      void refreshProjectAssets(activeProjectId);
    }
  }, [scope, activeProjectId, refreshAllAssets, refreshProjectAssets]);

  const rawAssets: AssetItem[] = useMemo(() => {
    if (scope === 'all') return allAssets;
    if (!activeProjectId) return [];
    return projectAssets[activeProjectId] ?? [];
  }, [scope, allAssets, activeProjectId, projectAssets]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rawAssets.filter((a) => {
      if (tab === 'history' && a.source !== 'generated') return false;
      if (tab === 'upload' && a.source !== 'uploaded') return false;
      if (tab === 'team' && a.category !== 'character' && a.category !== 'scene' && a.category !== 'final') {
        return false;
      }
      if (kindFilter !== 'all' && a.kind !== kindFilter) return false;
      if (q && !a.name.toLowerCase().includes(q) && !a.relativePath.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [rawAssets, tab, kindFilter, query]);

  const handleUploadFiles = async (files: FileList | null) => {
    if (!files || files.length === 0 || !activeProjectId) return;
    setUploading(true);
    try {
      for (const file of Array.from(files)) {
        await uploadAsset(activeProjectId, file);
      }
      pushToast(tx('已上传 {0} 个本地素材', 'Uploaded {0} asset(s)', [files.length]), 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Upload failed', 'error');
    } finally {
      setUploading(false);
    }
  };

  const spawnAssetNode = async (source: AssetItem) => {
    if (!activeProjectId) return;
    let asset = source;
    if (source.projectId !== activeProjectId && !isExternalAssetUrl(source.url)) {
      const canvasId = useAppStore.getState().activeCanvasId;
      try {
        asset = await api.copyAsset(activeProjectId, source.projectId, source.relativePath);
      } catch (err) {
        pushToast(err instanceof Error ? err.message : 'Asset copy failed', 'error');
        return;
      }
      void refreshProjectAssets(activeProjectId);
      const current = useAppStore.getState();
      if (current.activeProjectId !== activeProjectId || current.activeCanvasId !== canvasId) return;
    }
    if (asset.kind === 'model3d') {
      openModal('sculta-3d', asset.relativePath);
      return;
    }
    const nodeType =
      asset.kind === 'video' ? 'video' : asset.kind === 'audio' ? 'audio' : asset.kind === 'script' ? 'script' : 'image';
    addNode(nodeType, {
      data: {
        label: asset.name,
        status: 'completed',
        outputAssets: [asset],
        prompt: asset.prompt,
        model: asset.model,
      },
    });
    pushToast(tx('已将「{0}」添加到画布', 'Added "{0}" to canvas', [asset.name]), 'success');
  };

  return (
    <aside className="otv-drawer" aria-label={tx('资产库', 'Asset Library')}>
      <div className="otv-drawer-header">
        <h3 className="otv-drawer-title">{tx('资产库', 'Asset Library')}</h3>
        <IconButton
          type="button"
          variant="ghost"
          size="xs"
          aria-label={tx('关闭抽屉', 'Close drawer')}
          icon={<X size={15} aria-hidden="true" />}
          onClick={() => setActiveDrawer(null)}
        />
      </div>

      <div className="otv-drawer-body">
        <div className="otv-chip-rail">
          {(
            [
              { id: 'local', label: tx('本地资产', 'Local') },
              { id: 'history', label: tx('生成历史', 'Generated') },
              { id: 'team', label: tx('团队保存', 'Saved') },
              { id: 'upload', label: tx('上传素材', 'Uploads') },
            ] as const
          ).map((item) => (
            <Button
              key={item.id}
              type="button"
              variant="plain"
              className={cn('otv-chip', tab === item.id && 'active')}
              onClick={() => setTab(item.id)}
            >
              {item.label}
            </Button>
          ))}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <Tabs
            variant="pill"
            size="sm"
            value={scope}
            onValueChange={(value) => setScope(value as 'project' | 'all')}
            style={{ flex: '1 1 auto' }}
          >
            <TabsList className="w-full" aria-label={tx('素材范围', 'Asset scope')}>
              <TabsIndicator />
              <TabsTrigger value="project" className="flex-1">
                {tx('本项目', 'Project')}
              </TabsTrigger>
              <TabsTrigger value="all" className="flex-1">
                {tx('全部项目', 'All Projects')}
              </TabsTrigger>
            </TabsList>
          </Tabs>

          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept="image/*,video/*,audio/*,.glb,.gltf,.obj,.stl"
            style={{ display: 'none' }}
            onChange={(e) => void handleUploadFiles(e.target.files)}
          />
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={!activeProjectId}
            icon={<Box size={13} aria-hidden="true" />}
            onClick={() => openModal('sculta-3d')}
            title={tx('用纯 Rust 引擎 Sculta 生成 3D 场景/道具并截机位图', 'Open Sculta 3D Studio')}
          >
            <span>3D</span>
          </Button>
          <Button
            type="button"
            variant="primary"
            size="sm"
            loading={uploading}
            disabled={!activeProjectId}
            icon={<Upload size={13} aria-hidden="true" />}
            onClick={() => fileInputRef.current?.click()}
          >
            <span>{uploading ? (tx('上传中', 'Uploading')) : tx('上传', 'Upload')}</span>
          </Button>
        </div>

        <div className="otv-search-wrap">
          <Search size={14} className="otv-subtle" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={tx('搜索本地图片、视频或音频...', 'Filter local assets...')}
          />
        </div>

        <div className="otv-chip-rail">
          {(
            [
              { id: 'all', label: tx('全部', 'All') },
              { id: 'image', label: tx('图片', 'Images') },
              { id: 'video', label: tx('视频', 'Videos') },
              { id: 'audio', label: tx('音频', 'Audio') },
              { id: 'model3d', label: tx('3D 模型', '3D') },
            ] as const
          ).map((k) => (
            <Button
              key={k.id}
              type="button"
              variant="plain"
              className={cn('otv-chip', kindFilter === k.id && 'active')}
              onClick={() => setKindFilter(k.id)}
            >
              {k.label}
            </Button>
          ))}
        </div>

        {filtered.length === 0 ? (
          <div className="otv-muted" style={{ fontSize: 12, padding: '20px 6px', textAlign: 'center' }}>
            {tx('暂无匹配素材。可点击上方“上传”导入本地文件，或在画布运行节点生成。', 'No matching assets yet. Upload local media or run canvas nodes.')}
          </div>
        ) : (
          <div className="otv-asset-grid-2">
            {filtered.map((asset) => {
              const src = api.getAssetFileUrl(asset.projectId, asset);
              return (
                <div
                  key={`${asset.projectId}:${asset.relativePath}`}
                  className="otv-asset-tile"
                  onClick={() => void spawnAssetNode(asset)}
                  title={tx('点击添加到画布', 'Click to add onto canvas')}
                >
                  <div className="otv-asset-thumb">
                    {asset.kind === 'image' && <img src={src} alt={asset.name} loading="lazy" />}
                    {asset.kind === 'video' && <video src={src} muted preload="metadata" />}
                    {asset.kind === 'audio' && <Music size={22} className="otv-subtle" />}
                    {asset.kind === 'model3d' && <Box size={22} className="otv-accent-text" />}
                    {asset.kind !== 'image' && asset.kind !== 'video' && asset.kind !== 'audio' && asset.kind !== 'model3d' && (
                      <ImageIcon size={20} className="otv-subtle" />
                    )}
                    <span
                      className="otv-badge"
                      style={{ position: 'absolute', left: 6, top: 6, height: 20, fontSize: 10 }}
                    >
                      {asset.kind === 'video' ? (
                        <Film size={10} />
                      ) : asset.kind === 'audio' ? (
                        <Music size={10} />
                      ) : asset.kind === 'model3d' ? (
                        <Box size={10} />
                      ) : (
                        <ImageIcon size={10} />
                      )}
                      {asset.kind === 'model3d' ? '3D GLB' : (asset.category ?? asset.kind)}
                    </span>
                  </div>
                  <div style={{ padding: '7px 8px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
                    <span
                      style={{
                        fontSize: 11.5,
                        fontWeight: 500,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {asset.name}
                    </span>
                    <Plus size={12} className="otv-subtle" style={{ flexShrink: 0 }} />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
};
