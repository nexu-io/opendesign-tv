import { activeVisualTake, measuredSpecs } from '@/utils/takeSpecs';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { formatUserError } from '@/utils/errorDisplay';
import RiAddLine from 'open-design-ui/icons/add-line';
import RiArrowDownSLine from 'open-design-ui/icons/arrow-down-s-line';
import RiArrowLeftLine from 'open-design-ui/icons/arrow-left-line';
import RiArrowLeftSLine from 'open-design-ui/icons/arrow-left-s-line';
import RiArrowRightSLine from 'open-design-ui/icons/arrow-right-s-line';
import RiArrowUpDownLine from 'open-design-ui/icons/arrow-up-down-line';
import RiArrowUpSLine from 'open-design-ui/icons/arrow-up-s-line';
import RiChatNewLine from 'open-design-ui/icons/chat-new-line';
import RiCheckLine from 'open-design-ui/icons/check-line';
import RiCloseLine from 'open-design-ui/icons/close-line';
import RiCrosshair2Line from 'open-design-ui/icons/crosshair-2-line';
import RiDeleteBinLine from 'open-design-ui/icons/delete-bin-line';
import RiDownload2Line from 'open-design-ui/icons/download-2-line';
import RiExpandDiagonalLine from 'open-design-ui/icons/expand-diagonal-line';
import RiFileCopyLine from 'open-design-ui/icons/file-copy-line';
import RiFilmLine from 'open-design-ui/icons/film-line';
import RiGitBranchLine from 'open-design-ui/icons/git-branch-line';
import RiImageLine from 'open-design-ui/icons/image-line';
import RiLoader4Line from 'open-design-ui/icons/loader-4-line';
import RiMicLine from 'open-design-ui/icons/mic-line';
import RiMoreLine from 'open-design-ui/icons/more-line';
import RiMusic2Line from 'open-design-ui/icons/music-2-line';
import RiPlayLine from 'open-design-ui/icons/play-line';
import RiRhythmLine from 'open-design-ui/icons/rhythm-line';
import RiScissorsCutLine from 'open-design-ui/icons/scissors-cut-line';
import RiSearchLine from 'open-design-ui/icons/search-line';
import RiSparkling2Line from 'open-design-ui/icons/sparkling-2-line';
import RiTimeLine from 'open-design-ui/icons/time-line';
import RiUpload2Line from 'open-design-ui/icons/upload-2-line';
import RiVidiconLine from 'open-design-ui/icons/vidicon-line';
import { ASSET_UPLOAD_ACCEPT, inferAspectRatioFromDimensions } from '@shared/asset-drop';
import { Button, buttonClasses, buttonSizes } from 'open-design-ui/button';
import { cn } from 'open-design-ui/cn';
import { Divider } from 'open-design-ui/divider';
import { IconButton } from 'open-design-ui/icon-button';
import { Popover, PopoverContent, PopoverTrigger } from 'open-design-ui/popover';
import { SearchField } from '../common/SearchField';
import { useLocation, useNavigate } from 'react-router';
import { api } from '@/api/client';
import { MediaLightbox } from '@/components/canvas/MediaLightbox';
import { NodeParamDock } from '@/components/canvas/NodeParamDock';
import { buildWorkspacePath, storyboardAdaptReturnPath } from '@/router/paths';
import { useAppStore } from '@/store/useAppStore';
import { queueCopy } from '@/i18n/video-orders';
import { trackUiClick } from '@/tracking/tracert';
import { formatShortModelName, openMediaLightbox } from '@/utils/nodeVisuals';
import { AudioPreviewStage } from './AudioPreviewStage';
import {
  buildMediaBrowserItems,
  filterAndSortMediaItems,
  formatAudioClock,
  formatVideoDuration,
  type ImageCategoryFilter,
  type MediaBrowserItem,
  type MediaSortMode,
  type VideoCategoryFilter,
} from './storyboardItems';
import { LazyStyle } from '@/components/common/LazyStyle';
import storyboardCss from './storyboard-browser.css?inline';

export const StoryboardView: React.FC = () => {
  const navigate = useNavigate();
  const locale = useAppStore((s) => s.locale);
  const activeProjectId = useAppStore((s) => s.activeProjectId);
  const activeCanvasId = useAppStore((s) => s.activeCanvasId);
  const project = useAppStore((s) => s.getActiveProject());
  const { search } = useLocation();
  const adaptPath = storyboardAdaptReturnPath(search, activeCanvasId, project?.adaptationMeta);
  const canvas = useAppStore((s) => s.getActiveCanvas());
  const projectAssets = useAppStore((s) => s.projectAssets);
  const models = useAppStore((s) => s.models);

  const setViewMode = useAppStore((s) => s.setViewMode);
  const refreshProjectAssets = useAppStore((s) => s.refreshProjectAssets);
  const uploadAsset = useAppStore((s) => s.uploadAsset);
  const addNode = useAppStore((s) => s.addNode);
  const updateNode = useAppStore((s) => s.updateNode);
  const deleteNode = useAppStore((s) => s.deleteNode);
  const duplicateNode = useAppStore((s) => s.duplicateNode);
  const branchNode = useAppStore((s) => s.branchNode);
  const selectNode = useAppStore((s) => s.selectNode);
  const selectNodeTake = useAppStore((s) => s.selectNodeTake);
  const stitchCanvas = useAppStore((s) => s.stitchCanvas);
  const queueAgentMention = useAppStore((s) => s.queueAgentMention);
  const pushToast = useAppStore((s) => s.pushToast);

  const isZh = locale === 'zh-CN';
  const qCopy = queueCopy[locale];
  const assets = activeProjectId ? projectAssets[activeProjectId] ?? [] : [];
  const nodes = canvas?.nodes ?? [];
  const entities = project?.entities ?? [];

  const [rootEl, setRootEl] = useState<HTMLDivElement | null>(null);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [history, setHistory] = useState<Array<string | null>>([null]);
  const [historyIdx, setHistoryIdx] = useState(0);

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<MediaSortMode>('order');
  const [imageFilter, setImageFilter] = useState<ImageCategoryFilter>('all');
  const [videoFilter, setVideoFilter] = useState<VideoCategoryFilter>('all');

  const [audioExpanded, setAudioExpanded] = useState(true);
  const [imagesExpanded, setImagesExpanded] = useState(true);
  const [videosExpanded, setVideosExpanded] = useState(true);

  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [sortMenuOpen, setSortMenuOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [stitching, setStitching] = useState(false);
  const [uploading, setUploading] = useState(false);

  const [titleDraft, setTitleDraft] = useState('');
  const [takesOverflow, setTakesOverflow] = useState({ left: false, right: false });
  const fileInputRef = useRef<HTMLInputElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const takesRowRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (activeProjectId) {
      void refreshProjectAssets(activeProjectId);
    }
  }, [activeProjectId, refreshProjectAssets]);

  useEffect(() => {
    setSelectedItemId(null);
    setHistory([null]);
    setHistoryIdx(0);
    setMoreMenuOpen(false);
  }, [activeProjectId, activeCanvasId]);

  const allItems = useMemo(
    () => buildMediaBrowserItems({ nodes, assets, entities }),
    [nodes, assets, entities],
  );

  const { audio, images, videos, totalAudio, totalImages, totalVideos } = useMemo(
    () =>
      filterAndSortMediaItems(allItems, {
        query: searchQuery,
        sortBy,
        imageFilter,
        videoFilter,
      }),
    [allItems, searchQuery, sortBy, imageFilter, videoFilter],
  );

  const selectedItem = useMemo(
    () => (selectedItemId ? allItems.find((item) => item.id === selectedItemId) ?? null : null),
    [allItems, selectedItemId],
  );

  useEffect(() => {
    setTitleDraft(selectedItem?.title ?? '');
    setMoreMenuOpen(false);
  }, [selectedItem?.id, selectedItem?.title]);

  useEffect(() => {
    if (!selectedItem) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (e.isComposing || e.keyCode === 229) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }
      if (document.querySelector('.otv-lightbox-backdrop, .otv-modal-backdrop, .otv-od-positioner')) {
        return;
      }
      e.preventDefault();
      closeDetail();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const navigateSelection = (nextId: string | null) => {
    if (nextId === selectedItemId) return;
    const nextHistory = history.slice(0, historyIdx + 1);
    nextHistory.push(nextId);
    setHistory(nextHistory);
    setHistoryIdx(nextHistory.length - 1);
    setSelectedItemId(nextId);
  };

  const closeDetail = () => {
    navigateSelection(null);
  };

  const canGoBack = historyIdx > 0;
  const canGoForward = historyIdx < history.length - 1;

  const goBack = () => {
    if (!canGoBack) return;
    const nextIdx = historyIdx - 1;
    setHistoryIdx(nextIdx);
    setSelectedItemId(history[nextIdx] ?? null);
  };

  const goForward = () => {
    if (!canGoForward) return;
    const nextIdx = historyIdx + 1;
    setHistoryIdx(nextIdx);
    setSelectedItemId(history[nextIdx] ?? null);
  };

  const returnToCanvas = () => {
    setViewMode('canvas');
    if (activeProjectId) {
      void navigate(buildWorkspacePath(activeProjectId, 'canvas', activeCanvasId));
    }
  };

  const locateNodeOnCanvas = (nodeId: string) => {
    selectNode(nodeId);
    setViewMode('canvas');
    if (activeProjectId) {
      void navigate(buildWorkspacePath(activeProjectId, 'canvas', activeCanvasId));
      window.setTimeout(() => {
        window.dispatchEvent(new CustomEvent('opentv:focus-node', { detail: { nodeId } }));
      }, 120);
    }
  };

  const resolveUrl = (item: MediaBrowserItem): string => {
    if (!item.asset) return '';
    return api.getAssetFileUrl(activeProjectId, item.asset);
  };

  const handleQuoteItem = (item: MediaBrowserItem) => {
    if (item.node) {
      queueAgentMention({
        kind: 'node',
        id: item.node.id,
        label: item.title,
        sublabel: item.node.type,
        value: `@node:${item.node.id}`,
        nodeType: item.node.type,
      });
      return;
    }
    if (item.asset) {
      queueAgentMention({
        kind: 'file',
        id: item.asset.relativePath || item.asset.id,
        label: item.asset.name || item.title,
        sublabel: item.asset.relativePath,
        value: item.asset.relativePath || item.title,
        relativePath: item.asset.relativePath,
      });
    }
  };

  const handleUploadFiles = async (files: FileList | null) => {
    if (!files || files.length === 0 || !activeProjectId) return;
    setUploading(true);
    try {
      let lastAsset = null;
      for (const file of Array.from(files)) {
        lastAsset = await uploadAsset(activeProjectId, file);
      }
      pushToast(isZh ? `已上传 ${files.length} 个项目素材` : `Uploaded ${files.length} media file(s)`, 'success');
      if (lastAsset && (lastAsset.kind === 'audio' || lastAsset.kind === 'image' || lastAsset.kind === 'video')) {
        navigateSelection(`asset:${lastAsset.relativePath || lastAsset.id}`);
      }
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Upload failed', 'error');
    } finally {
      setUploading(false);
    }
  };

  const handleCreateMediaNode = (kind: 'image' | 'video' | 'audio') => {
    setAddMenuOpen(false);
    const created = addNode(kind, {
      data: {
        label:
          kind === 'image'
            ? isZh
              ? '新建图片节点'
              : 'New Image'
            : kind === 'video'
              ? isZh
                ? '新建视频节点'
                : 'New Video'
              : isZh
                ? '新建音频节点'
                : 'New Audio',
      },
    });
    if (created) {
      selectNode(created.id);
      navigateSelection(`node:${created.id}`);
    }
  };

  const handleConvertAssetToNode = (item: MediaBrowserItem, asVideoFirstFrame = false) => {
    if (!item.asset) return;
    const asset = item.asset;
    const inferredAr = inferAspectRatioFromDimensions(asset.width, asset.height);
    if (asVideoFirstFrame && item.kind === 'image') {
      const created = addNode('video', {
        data: {
          label: `${item.title} · ${isZh ? '视频' : 'Video'}`,
          mode: 'image-to-video',
          inputAssets: [{ ...asset, role: 'first_frame' }],
          ...(inferredAr ? { aspectRatio: inferredAr } : {}),
        },
      });
      if (created) {
        selectNode(created.id);
        navigateSelection(`node:${created.id}`);
      }
      return;
    }

    const nodeType = item.kind;
    const created = addNode(nodeType, {
      data: {
        label: item.title,
        status: 'completed',
        outputAssets: [asset],
        ...(inferredAr ? { aspectRatio: inferredAr } : {}),
        ...(asset.durationSec ? { durationSec: asset.durationSec } : {}),
        ...(item.prompt ? { prompt: item.prompt } : {}),
      },
    });
    if (created) {
      selectNode(created.id);
      navigateSelection(`node:${created.id}`);
      pushToast(isZh ? `已转为画布节点「${created.data.label}」` : `Converted "${created.data.label}" to node`, 'success');
    }
  };

  const handleDeleteSelected = async () => {
    if (!selectedItem || !activeProjectId) return;
    setMoreMenuOpen(false);
    if (selectedItem.node) {
      deleteNode(selectedItem.node.id);
      closeDetail();
      pushToast(isZh ? `已删除节点「${selectedItem.title}」` : `Deleted node "${selectedItem.title}"`, 'info');
      return;
    }
    if (selectedItem.asset?.relativePath) {
      try {
        await api.deleteAsset(activeProjectId, selectedItem.asset.relativePath);
        await refreshProjectAssets(activeProjectId);
        closeDetail();
        pushToast(isZh ? `已删除本地素材「${selectedItem.title}」` : `Deleted asset "${selectedItem.title}"`, 'info');
      } catch (err) {
        pushToast(err instanceof Error ? err.message : 'Delete failed', 'error');
      }
    }
  };

  const handleStitchAll = async () => {
    setAddMenuOpen(false);
    const clipPaths = nodes
      .filter((n) => n.type === 'video')
      .map((n) => n.data.outputAssets?.[0]?.relativePath)
      .filter((p): p is string => Boolean(p));
    const audioPaths = nodes
      .filter((n) => n.type === 'audio')
      .flatMap((n) => n.data.outputAssets ?? [])
      .map((a) => a.relativePath)
      .filter(Boolean);

    if (clipPaths.length === 0) {
      pushToast(isZh ? '暂无已生成的视频片段，请先运行视频节点' : 'No generated video clips ready to stitch', 'warning');
      return;
    }

    setStitching(true);
    try {
      const stitched = await stitchCanvas({
        clipPaths,
        audioPaths,
        aspectRatio: project?.aspectRatio ?? '9:16',
        generateSrt: true,
      });
      if (stitched) {
        navigateSelection(`asset:${stitched.relativePath || stitched.id}`);
      }
    } finally {
      setStitching(false);
    }
  };

  const commitTitle = () => {
    if (!selectedItem?.node) return;
    const trimmed = titleDraft.trim();
    if (trimmed && trimmed !== selectedItem.node.data.label) {
      updateNode(selectedItem.node.id, { label: trimmed });
    } else {
      setTitleDraft(selectedItem.node.data.label);
    }
  };

  const renderAudioIcon = (role?: MediaBrowserItem['audioRole']) => {
    if (role === 'bgm') return <RiMusic2Line size={13} className="otv-subtle" aria-hidden="true" />;
    if (role === 'sfx') return <RiRhythmLine size={13} className="otv-subtle" aria-hidden="true" />;
    if (role === 'voiceover') return <RiMicLine size={13} className="otv-subtle" aria-hidden="true" />;
    return <RiMusic2Line size={13} className="otv-subtle" aria-hidden="true" />;
  };

  const renderAudioSection = (compact: boolean) => (
    <section className="otv-sb-section" aria-label={isZh ? '音频' : 'Audio'}>
      <div className="otv-sb-section-head">
        <div className="otv-sb-section-left">
          <span className="otv-sb-section-title">
            <span>{isZh ? '音频' : 'Audio'}</span>
            <span className="otv-sb-section-count">{totalAudio}</span>
          </span>
        </div>
        <IconButton
          type="button"
          variant="ghost"
          size="xs"
          aria-expanded={audioExpanded}
          aria-label={audioExpanded ? (isZh ? '收起音频' : 'Collapse audio') : isZh ? '展开音频' : 'Expand audio'}
          icon={audioExpanded ? <RiArrowDownSLine size={14} aria-hidden="true" /> : <RiArrowUpSLine size={14} aria-hidden="true" />}
          onClick={() => setAudioExpanded((v) => !v)}
        />
      </div>

      {audioExpanded && (
        audio.length === 0 ? (
          <div className="otv-sb-empty-section">
            {searchQuery.trim()
              ? isZh
                ? '没有匹配的音频'
                : 'No matching audio'
              : isZh
                ? '暂无音频素材'
                : 'No audio yet'}
          </div>
        ) : (
          <div className="otv-sb-audio-list">
            {audio.map((item) => {
              const isSelected = selectedItem?.id === item.id;
              const isQueued = item.status === 'queued';
              const isActive = item.status === 'running';
              return (
                <div key={item.id} className={cn('otv-sb-audio-row', !compact && 'has-chat-action', isSelected && 'active')}>
                  <Button
                    type="button"
                    variant="plain"
                    className="otv-sb-audio-row-hit"
                    onClick={() => navigateSelection(item.id)}
                  >
                    <span className="otv-sb-audio-row-main">
                      {isActive ? (
                        <RiLoader4Line size={13} className="otv-spin" aria-hidden="true" />
                      ) : isQueued ? (
                        <RiTimeLine size={13} className="otv-subtle" aria-hidden="true" />
                      ) : (
                        renderAudioIcon(item.audioRole)
                      )}
                      <span className="otv-sb-audio-row-title" title={item.title}>{item.title}</span>
                    </span>
                    <span className="otv-sb-audio-row-dur">{formatAudioClock(item.durationSec)}</span>
                  </Button>
                  {!compact && (
                    <Button
                      type="button"
                      variant="plain"
                      className="otv-sb-row-chat-btn"
                      onClick={() => handleQuoteItem(item)}
                      title={isZh ? '引用到右侧对话' : 'Quote in Agent chat'}
                    >
                      {isZh ? '对话' : 'Chat'}
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        )
      )}
    </section>
  );

  const renderImagesSection = (compact: boolean) => (
    <section className="otv-sb-section" aria-label={isZh ? '图片' : 'Images'}>
      <div className="otv-sb-section-head">
        <div className="otv-sb-section-left">
          <span className="otv-sb-section-title">
            <span>{isZh ? '图片' : 'Images'}</span>
            <span className="otv-sb-section-count">{totalImages}</span>
          </span>
          <div className="otv-sb-filter-pills" role="group" aria-label={isZh ? '图片筛选' : 'Image filters'}>
            {(
              [
                { id: 'all', label: isZh ? '全部' : 'All' },
                { id: 'character', label: isZh ? '角色' : 'Character' },
                { id: 'scene', label: isZh ? '场景' : 'Scene' },
                { id: 'item', label: isZh ? '物品' : 'Item' },
                { id: 'other', label: isZh ? '其他' : 'Other' },
              ] as const
            ).map((f) => (
              <Button
                key={f.id}
                type="button"
                variant="plain"
                className={cn('otv-sb-filter-pill', imageFilter === f.id && 'active')}
                onClick={() => setImageFilter(f.id)}
              >
                {f.label}
              </Button>
            ))}
          </div>
        </div>
        <IconButton
          type="button"
          variant="ghost"
          size="xs"
          aria-expanded={imagesExpanded}
          aria-label={imagesExpanded ? (isZh ? '收起图片' : 'Collapse images') : isZh ? '展开图片' : 'Expand images'}
          icon={imagesExpanded ? <RiArrowDownSLine size={14} aria-hidden="true" /> : <RiArrowUpSLine size={14} aria-hidden="true" />}
          onClick={() => setImagesExpanded((v) => !v)}
        />
      </div>

      {imagesExpanded && (
        images.length === 0 ? (
          <div className="otv-sb-empty-section">
            {searchQuery.trim() || imageFilter !== 'all'
              ? isZh
                ? '没有符合条件的图片'
                : 'No matching images'
              : isZh
                ? '暂无图片素材'
                : 'No images yet'}
          </div>
        ) : (
          <div className={cn('otv-sb-image-grid', compact && 'compact')}>
            {images.map((item) => {
              const url = resolveUrl(item);
              const isSelected = selectedItem?.id === item.id;
              const isQueued = item.status === 'queued';
              const isActive = item.status === 'running';
              const isBusy = isActive || isQueued;
              return (
                <div key={item.id} className={cn('otv-sb-tile', isSelected && 'active')}>
                  <Button
                    type="button"
                    variant="plain"
                    className="otv-sb-tile-hit"
                    onClick={() => navigateSelection(item.id)}
                  >
                    <div className="otv-sb-thumb-box">
                      {url ? (
                        <img src={url} alt={item.title} loading="lazy" />
                      ) : isActive ? (
                        <RiLoader4Line size={18} className="otv-spin" aria-hidden="true" />
                      ) : isQueued ? (
                        <RiTimeLine size={18} className="otv-subtle" aria-hidden="true" />
                      ) : (
                        <RiImageLine size={18} className="otv-subtle" aria-hidden="true" />
                      )}
                      {isBusy && url && (
                        <span className="otv-sb-media-pill-tl">
                          {isQueued ? (
                            <RiTimeLine size={11} aria-hidden="true" />
                          ) : (
                            <RiLoader4Line size={11} className="otv-spin" aria-hidden="true" />
                          )}
                        </span>
                      )}
                    </div>
                    <span className="otv-sb-tile-title" title={item.title}>{item.title}</span>
                  </Button>
                  <Button
                    type="button"
                    variant="plain"
                    className="otv-sb-card-chat-pill"
                    onClick={() => handleQuoteItem(item)}
                  >
                    {isZh ? '对话' : 'Chat'}
                  </Button>
                </div>
              );
            })}
          </div>
        )
      )}
    </section>
  );

  const renderVideosSection = (compact: boolean) => (
    <section className="otv-sb-section" aria-label={isZh ? '视频' : 'Videos'}>
      <div className="otv-sb-section-head">
        <div className="otv-sb-section-left">
          <span className="otv-sb-section-title">
            <span>{isZh ? '视频' : 'Videos'}</span>
            <span className="otv-sb-section-count">{totalVideos}</span>
          </span>
          <div className="otv-sb-filter-pills" role="group" aria-label={isZh ? '视频筛选' : 'Video filters'}>
            {(
              [
                { id: 'all', label: isZh ? '全部' : 'All' },
                { id: 'clip', label: isZh ? '视频片段' : 'Clips' },
                { id: 'final', label: isZh ? '成片' : 'Final' },
              ] as const
            ).map((f) => (
              <Button
                key={f.id}
                type="button"
                variant="plain"
                className={cn('otv-sb-filter-pill', videoFilter === f.id && 'active')}
                onClick={() => setVideoFilter(f.id)}
              >
                {f.label}
              </Button>
            ))}
          </div>
        </div>
        <IconButton
          type="button"
          variant="ghost"
          size="xs"
          aria-expanded={videosExpanded}
          aria-label={videosExpanded ? (isZh ? '收起视频' : 'Collapse videos') : isZh ? '展开视频' : 'Expand videos'}
          icon={videosExpanded ? <RiArrowDownSLine size={14} aria-hidden="true" /> : <RiArrowUpSLine size={14} aria-hidden="true" />}
          onClick={() => setVideosExpanded((v) => !v)}
        />
      </div>

      {videosExpanded && (
        videos.length === 0 ? (
          <div className="otv-sb-empty-section">
            {searchQuery.trim() || videoFilter !== 'all'
              ? isZh
                ? '没有符合条件的视频'
                : 'No matching videos'
              : isZh
                ? '暂无视频片段'
                : 'No videos yet'}
          </div>
        ) : (
          <div className={cn('otv-sb-video-grid', compact && 'compact')}>
            {videos.map((item) => {
              const url = resolveUrl(item);
              const isSelected = selectedItem?.id === item.id;
              const isQueued = item.status === 'queued';
              const isActive = item.status === 'running';
              const durLabel = formatVideoDuration(item.durationSec, isZh);
              const resLabel = item.width && item.height ? `${item.width} × ${item.height}` : '';
              return (
                <div key={item.id} className={cn('otv-sb-video-card', isSelected && 'active')}>
                  <Button
                    type="button"
                    variant="plain"
                    className="otv-sb-tile-hit"
                    onClick={() => navigateSelection(item.id)}
                  >
                    <div className="otv-sb-video-thumb-box">
                      {url ? (
                        <>
                          <video src={url} muted preload="metadata" playsInline />
                          <span className="otv-sb-play-badge" aria-hidden="true">
                            <RiPlayLine size={14} />
                          </span>
                        </>
                      ) : isActive ? (
                        <RiLoader4Line size={20} className="otv-spin" aria-hidden="true" />
                      ) : isQueued ? (
                        <RiTimeLine size={20} className="otv-subtle" aria-hidden="true" />
                      ) : (
                        <RiFilmLine size={20} className="otv-subtle" aria-hidden="true" />
                      )}
                      {item.videoCategory === 'final' && (
                        <span className="otv-sb-media-pill-tl">{isZh ? '成片' : 'Final'}</span>
                      )}
                      {durLabel && <span className="otv-sb-media-pill-tr">{durLabel}</span>}
                      {resLabel && !compact && <span className="otv-sb-media-pill-bl">{resLabel}</span>}
                    </div>
                    <span className="otv-sb-tile-title" title={item.title}>{item.title}</span>
                  </Button>
                  <Button
                    type="button"
                    variant="plain"
                    className="otv-sb-card-chat-pill"
                    onClick={() => handleQuoteItem(item)}
                  >
                    {isZh ? '对话' : 'Chat'}
                  </Button>
                </div>
              );
            })}
          </div>
        )
      )}
    </section>
  );

  const selectedUrl = selectedItem ? resolveUrl(selectedItem) : '';
  const selectedTakes = selectedItem?.node?.data.takeHistory ?? [];
  const selectedTakeIndex =
    selectedItem?.node?.data.activeTakeIndex ?? Math.max(0, selectedTakes.length - 1);
  const selectedIsQueued = selectedItem?.status === 'queued';
  const selectedIsBusy =
    selectedItem?.status === 'running' || selectedIsQueued;
  const selectedTake = selectedItem?.node && activeVisualTake(selectedItem.node.data);
  const selectedSubtitle = selectedItem && selectedItem.kind !== 'audio' ? [
    formatShortModelName(selectedTake?.modelId, models),
    measuredSpecs(selectedItem.kind, isZh, selectedItem.width, selectedItem.height, selectedItem.durationSec),
  ].filter(Boolean).join(' · ') : '';

  const updateTakesOverflow = () => {
    const el = takesRowRef.current;
    if (!el) {
      setTakesOverflow((prev) => (prev.left || prev.right ? { left: false, right: false } : prev));
      return;
    }
    const left = el.scrollLeft > 1;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setTakesOverflow((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
  };

  useEffect(() => {
    const el = takesRowRef.current;
    if (!el) {
      setTakesOverflow((prev) => (prev.left || prev.right ? { left: false, right: false } : prev));
      return;
    }
    const activePill = el.querySelector<HTMLElement>('.otv-sb-take-pill.active');
    activePill?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    updateTakesOverflow();
    const frame = window.requestAnimationFrame(updateTakesOverflow);
    const ro = new ResizeObserver(updateTakesOverflow);
    ro.observe(el);
    const onWheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth + 1) return;
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        el.scrollLeft += e.deltaY;
        e.preventDefault();
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      window.cancelAnimationFrame(frame);
      ro.disconnect();
      el.removeEventListener('wheel', onWheel);
    };
  }, [selectedItem?.id, selectedTakes.length, selectedTakeIndex]);

  const backToCanvasButton = (
    <Button
      type="button"
      variant="secondary"
      size="sm"
      className="otv-sb-back-pill gap-1"
      icon={<RiArrowLeftLine size={13} aria-hidden="true" />}
      onClick={returnToCanvas}
    >
      <span>{isZh ? '返回节点画布' : 'Back to Canvas'}</span>
    </Button>
  );

  return (
    <div ref={setRootEl} className="otv-storyboard" data-testid="storyboard-browser">
      <LazyStyle id="storyboard" css={storyboardCss} />
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept={ASSET_UPLOAD_ACCEPT}
        className="hidden"
        onChange={(e) => {
          void handleUploadFiles(e.target.files);
          e.currentTarget.value = '';
        }}
      />

      {/* Top Bar */}
      <header className="otv-sb-topbar">
        <div className="otv-sb-topbar-left">
          {adaptPath && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              data-testid="storyboard-back-to-adapt"
              icon={<RiArrowLeftLine size={14} aria-hidden="true" />}
              onClick={() => void navigate(adaptPath)}
            >
              {isZh ? '返回改编' : 'Back to Adaptation'}
            </Button>
          )}
          <IconButton
            type="button"
            variant="ghost"
            size="xs"
            disabled={!canGoBack}
            onClick={goBack}
            title={isZh ? '后退' : 'Back'}
            aria-label={isZh ? '后退' : 'Back'}
            icon={<RiArrowLeftSLine size={15} aria-hidden="true" />}
          />
          <IconButton
            type="button"
            variant="ghost"
            size="xs"
            disabled={!canGoForward}
            onClick={goForward}
            title={isZh ? '前进' : 'Forward'}
            aria-label={isZh ? '前进' : 'Forward'}
            icon={<RiArrowRightSLine size={15} aria-hidden="true" />}
          />
          <h2 className="otv-sb-topbar-title">{isZh ? '项目素材' : 'Project Media'}</h2>
        </div>

        <div className="otv-sb-topbar-right">
          {searchOpen || searchQuery ? (
            <SearchField className="otv-sb-search-box">
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setSearchQuery('');
                    setSearchOpen(false);
                  }
                }}
                placeholder={isZh ? '搜索素材或节点…' : 'Search media or nodes…'}
                aria-label={isZh ? '搜索项目素材' : 'Search project media'}
              />
              <IconButton
                type="button"
                variant="ghost"
                size="xs"
                aria-label={isZh ? '清除搜索' : 'Clear search'}
                icon={<RiCloseLine size={12} aria-hidden="true" />}
                onClick={() => {
                  setSearchQuery('');
                  setSearchOpen(false);
                }}
              />
            </SearchField>
          ) : (
            <IconButton
              type="button"
              variant="ghost"
              size="xs"
              title={isZh ? '搜索素材' : 'Search media'}
              aria-label={isZh ? '搜索素材' : 'Search media'}
              icon={<RiSearchLine size={14} aria-hidden="true" />}
              onClick={() => {
                setSearchOpen(true);
                window.setTimeout(() => searchInputRef.current?.focus(), 20);
              }}
            />
          )}

          <Popover open={addMenuOpen} onOpenChange={setAddMenuOpen}>
            <PopoverTrigger
              render={
                <IconButton
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={uploading || stitching}
                  title={isZh ? '新建节点或上传素材' : 'Create node or upload'}
                  aria-label={isZh ? '新建节点或上传素材' : 'Create node or upload'}
                  icon={
                    uploading || stitching ? (
                      <RiLoader4Line size={15} className="otv-spin" aria-hidden="true" />
                    ) : (
                      <RiAddLine size={15} aria-hidden="true" />
                    )
                  }
                />
              }
            />
            <PopoverContent
              placement="bottom-end"
              arrow={false}
              sideOffset={6}
              container={rootEl}
              positionerClassName="otv-od-positioner"
              className="otv-popover otv-sb-popover-menu"
            >
              <Button
                type="button"
                variant="plain"
                className="otv-sb-menu-item"
                onClick={() => {
                  setAddMenuOpen(false);
                  fileInputRef.current?.click();
                }}
              >
                <span className="otv-sb-menu-item-main">
                  <RiUpload2Line size={13} aria-hidden="true" />
                  <span>{isZh ? '上传本地音视频/图片' : 'Upload local media'}</span>
                </span>
              </Button>
              <Divider hairline="subtle" className="my-1" />
              <Button
                type="button"
                variant="plain"
                className="otv-sb-menu-item"
                onClick={() => handleCreateMediaNode('image')}
              >
                <span className="otv-sb-menu-item-main">
                  <RiImageLine size={13} aria-hidden="true" />
                  <span>{isZh ? '新建图片节点' : 'New Image Node'}</span>
                </span>
              </Button>
              <Button
                type="button"
                variant="plain"
                className="otv-sb-menu-item"
                onClick={() => handleCreateMediaNode('video')}
              >
                <span className="otv-sb-menu-item-main">
                  <RiVidiconLine size={13} aria-hidden="true" />
                  <span>{isZh ? '新建视频节点' : 'New Video Node'}</span>
                </span>
              </Button>
              <Button
                type="button"
                variant="plain"
                className="otv-sb-menu-item"
                onClick={() => handleCreateMediaNode('audio')}
              >
                <span className="otv-sb-menu-item-main">
                  <RiMicLine size={13} aria-hidden="true" />
                  <span>{isZh ? '新建音频节点' : 'New Audio Node'}</span>
                </span>
              </Button>
              <Divider hairline="subtle" className="my-1" />
              <Button
                type="button"
                variant="plain"
                className="otv-sb-menu-item"
                disabled={stitching}
                onClick={() => {
                  const pid = useAppStore.getState().activeProjectId;
                  trackUiClick('storyboard', 'stitch_all', { ...(pid ? { work_id: pid } : {}) });
                  void handleStitchAll();
                }}
              >
                <span className="otv-sb-menu-item-main">
                  <RiScissorsCutLine size={13} aria-hidden="true" />
                  <span>{isZh ? '一键合成' : 'Stitch Final MP4'}</span>
                </span>
              </Button>
            </PopoverContent>
          </Popover>

          <Popover open={sortMenuOpen} onOpenChange={setSortMenuOpen}>
            <PopoverTrigger
              render={
                <IconButton
                  type="button"
                  variant="ghost"
                  size="xs"
                  title={isZh ? '排序方式' : 'Sort media'}
                  aria-label={isZh ? '排序方式' : 'Sort media'}
                  icon={<RiArrowUpDownLine size={14} aria-hidden="true" />}
                />
              }
            />
            <PopoverContent
              placement="bottom-end"
              arrow={false}
              sideOffset={6}
              container={rootEl}
              positionerClassName="otv-od-positioner"
              className="otv-popover otv-sb-popover-menu"
            >
              {(
                [
                  { id: 'order', label: isZh ? '画布默认顺序' : 'Canvas Order' },
                  { id: 'newest', label: isZh ? '最新生成优先' : 'Newest First' },
                  { id: 'name', label: isZh ? '按名称排序' : 'By Name' },
                ] as const
              ).map((opt) => (
                <Button
                  key={opt.id}
                  type="button"
                  variant="plain"
                  className="otv-sb-menu-item"
                  onClick={() => {
                    setSortBy(opt.id);
                    setSortMenuOpen(false);
                  }}
                >
                  <span>{opt.label}</span>
                  {sortBy === opt.id && <RiCheckLine size={13} aria-hidden="true" />}
                </Button>
              ))}
            </PopoverContent>
          </Popover>
        </div>
      </header>

      {/* Main Content: Overview Mode vs Master-Detail Mode */}
      {selectedItem === null ? (
        <div className="otv-sb-overview">
          <aside className="otv-sb-overview-audio">{renderAudioSection(false)}</aside>
          <main className="otv-sb-overview-media">
            {renderImagesSection(false)}
            {renderVideosSection(false)}
          </main>
          <div className="otv-sb-overview-footer">{backToCanvasButton}</div>
        </div>
      ) : (
        <div className="otv-sb-split">
          <aside className="otv-sb-rail">
            <div className="otv-sb-rail-scroll">
              {renderAudioSection(true)}
              {renderImagesSection(true)}
              {renderVideosSection(true)}
            </div>
            <div className="otv-sb-rail-footer">{backToCanvasButton}</div>
          </aside>

          <main className="otv-sb-detail">
            {/* Detail Header */}
            <div className="otv-sb-detail-header">
              <div className="otv-sb-detail-title-wrap">
                {selectedItem.node ? (
                  <input
                    type="text"
                    className="otv-sb-detail-title-input"
                    value={titleDraft}
                    onChange={(e) => setTitleDraft(e.target.value)}
                    onBlur={commitTitle}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') e.currentTarget.blur();
                    }}
                    aria-label={isZh ? '节点名称' : 'Node title'}
                  />
                ) : (
                  <span className="otv-sb-detail-title-text" title={selectedItem.title}>{selectedItem.title}</span>
                )}

                {selectedItem.node && selectedTakes.length > 1 && (
                  <div
                    className="otv-sb-takes-scroll-wrap"
                    data-overflow-left={takesOverflow.left ? 'true' : undefined}
                    data-overflow-right={takesOverflow.right ? 'true' : undefined}
                  >
                    <div
                      ref={takesRowRef}
                      className="otv-sb-takes-row"
                      role="group"
                      aria-label={isZh ? '生成版本' : 'Takes'}
                      onScroll={updateTakesOverflow}
                    >
                      {selectedTakes.map((tk, idx) => (
                        <Button
                          key={tk.id}
                          type="button"
                          variant="plain"
                          className={cn('otv-sb-take-pill', selectedTakeIndex === idx && 'active')}
                          disabled={selectedIsBusy}
                          onClick={() => void selectNodeTake(selectedItem.node!.id, idx)}
                        >
                          v{idx + 1}
                        </Button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div className="otv-sb-detail-actions">
                <IconButton
                  type="button"
                  variant="ghost"
                  size="xs"
                  title={isZh ? '引用到右侧对话' : 'Quote in Agent chat'}
                  aria-label={isZh ? '引用到右侧对话' : 'Quote in Agent chat'}
                  icon={<RiChatNewLine size={15} aria-hidden="true" />}
                  onClick={() => handleQuoteItem(selectedItem)}
                />

                {selectedUrl && selectedItem.kind !== 'audio' && (
                  <IconButton
                    type="button"
                    variant="ghost"
                    size="xs"
                    title={isZh ? '放大预览' : 'Expand preview'}
                    aria-label={isZh ? '放大预览' : 'Expand preview'}
                    icon={<RiExpandDiagonalLine size={14} aria-hidden="true" />}
                    onClick={() =>
                      openMediaLightbox({
                        kind: selectedItem.kind === 'video' ? 'video' : 'image',
                        url: selectedUrl,
                        title: selectedItem.title,
                        subtitle: selectedSubtitle || undefined,
                      })
                    }
                  />
                )}

                {selectedUrl && (
                  <a
                    href={selectedUrl}
                    download={selectedItem.asset?.name ?? selectedItem.title}
                    data-odui-component="button"
                    className={buttonClasses('ghost', buttonSizes.xs)}
                    title={isZh ? '下载素材' : 'Download'}
                    aria-label={isZh ? '下载素材' : 'Download'}
                  >
                    <RiDownload2Line size={14} aria-hidden="true" />
                  </a>
                )}

                <Popover open={moreMenuOpen} onOpenChange={setMoreMenuOpen}>
                  <PopoverTrigger
                    render={
                      <IconButton
                        type="button"
                        variant="ghost"
                        size="xs"
                        title={isZh ? '更多操作' : 'More actions'}
                        aria-label={isZh ? '更多操作' : 'More actions'}
                        icon={<RiMoreLine size={15} aria-hidden="true" />}
                      />
                    }
                  />
                  <PopoverContent
                    placement="bottom-end"
                    arrow={false}
                    sideOffset={6}
                    container={rootEl}
                    positionerClassName="otv-od-positioner"
                    className="otv-popover otv-sb-popover-menu"
                  >
                    {selectedItem.node ? (
                      <>
                        <Button
                          type="button"
                          variant="plain"
                          className="otv-sb-menu-item"
                          onClick={() => {
                            setMoreMenuOpen(false);
                            locateNodeOnCanvas(selectedItem.node!.id);
                          }}
                        >
                          <span className="otv-sb-menu-item-main">
                            <RiCrosshair2Line size={13} aria-hidden="true" />
                            <span>{isZh ? '在画布中定位节点' : 'Locate on Canvas'}</span>
                          </span>
                        </Button>
                        <Button
                          type="button"
                          variant="plain"
                          className="otv-sb-menu-item"
                          onClick={() => {
                            setMoreMenuOpen(false);
                            const dup = duplicateNode(selectedItem.node!.id);
                            if (dup) {
                              selectNode(dup.id);
                              navigateSelection(`node:${dup.id}`);
                            }
                          }}
                        >
                          <span className="otv-sb-menu-item-main">
                            <RiFileCopyLine size={13} aria-hidden="true" />
                            <span>{isZh ? '复制节点' : 'Duplicate Node'}</span>
                          </span>
                        </Button>
                        <Button
                          type="button"
                          variant="plain"
                          className="otv-sb-menu-item"
                          onClick={() => {
                            setMoreMenuOpen(false);
                            const branched = branchNode(selectedItem.node!.id);
                            if (branched) {
                              selectNode(branched.id);
                              navigateSelection(`node:${branched.id}`);
                            }
                          }}
                        >
                          <span className="otv-sb-menu-item-main">
                            <RiGitBranchLine size={13} aria-hidden="true" />
                            <span>{isZh ? 'A/B 分支对比' : 'Branch A/B'}</span>
                          </span>
                        </Button>
                        <Divider hairline="subtle" className="my-1" />
                        <Button
                          type="button"
                          variant="plain"
                          className="otv-sb-menu-item danger"
                          onClick={() => void handleDeleteSelected()}
                        >
                          <span className="otv-sb-menu-item-main">
                            <RiDeleteBinLine size={13} aria-hidden="true" />
                            <span>{isZh ? '删除节点' : 'Delete Node'}</span>
                          </span>
                        </Button>
                      </>
                    ) : (
                      <>
                        <Button
                          type="button"
                          variant="plain"
                          className="otv-sb-menu-item"
                          onClick={() => {
                            setMoreMenuOpen(false);
                            handleConvertAssetToNode(selectedItem, false);
                          }}
                        >
                          <span className="otv-sb-menu-item-main">
                            <RiSparkling2Line size={13} aria-hidden="true" />
                            <span>{isZh ? '转为可编辑节点' : 'Convert to Node'}</span>
                          </span>
                        </Button>
                        <Divider hairline="subtle" className="my-1" />
                        <Button
                          type="button"
                          variant="plain"
                          className="otv-sb-menu-item danger"
                          onClick={() => void handleDeleteSelected()}
                        >
                          <span className="otv-sb-menu-item-main">
                            <RiDeleteBinLine size={13} aria-hidden="true" />
                            <span>{isZh ? '删除本地素材' : 'Delete Asset'}</span>
                          </span>
                        </Button>
                      </>
                    )}
                  </PopoverContent>
                </Popover>

                <IconButton
                  type="button"
                  variant="ghost"
                  size="xs"
                  title={isZh ? '关闭预览' : 'Close preview'}
                  aria-label={isZh ? '关闭预览' : 'Close preview'}
                  icon={<RiCloseLine size={15} aria-hidden="true" />}
                  onClick={closeDetail}
                />
              </div>
            </div>

            {/* Detail Body: Preview Stage + Embedded Single-Node Composer */}
            <div className="otv-sb-detail-body">
              <div className="otv-sb-preview-stage">
                {selectedItem.kind === 'audio' ? (
                  <AudioPreviewStage
                    audioUrl={selectedUrl}
                    title={selectedItem.title}
                    durationHint={selectedItem.durationSec}
                    status={selectedItem.status}
                    audioRole={selectedItem.audioRole}
                    isZh={isZh}
                  />
                ) : (
                  <div className="otv-sb-visual-stage">
                    {selectedItem.kind === 'video' ? (
                      selectedUrl ? (
                        <video
                          key={selectedUrl}
                          src={selectedUrl}
                          controls
                          playsInline
                          preload="metadata"
                          className="otv-sb-visual-video"
                        />
                      ) : (
                        <div className="otv-sb-visual-empty">
                          {selectedIsQueued ? (
                            <RiTimeLine size={24} className="otv-subtle" aria-hidden="true" />
                          ) : selectedIsBusy ? (
                            <RiLoader4Line size={24} className="otv-spin" aria-hidden="true" />
                          ) : (
                            <RiFilmLine size={24} className="otv-subtle" aria-hidden="true" />
                          )}
                          <span>
                            {selectedIsQueued
                              ? qCopy.videoQueued
                              : selectedIsBusy
                                ? isZh
                                  ? '正在生成视频片段…'
                                  : 'Generating video clip…'
                                : isZh
                                  ? '暂无视频画面，可在下方输入提示词或参考素材后生成'
                                  : 'No video output yet — configure prompt below and click Generate'}
                          </span>
                        </div>
                      )
                    ) : selectedUrl ? (
                      <img
                        src={selectedUrl}
                        alt={selectedItem.title}
                        className="otv-sb-visual-img"
                        onClick={() =>
                          openMediaLightbox({
                            kind: 'image',
                            url: selectedUrl,
                            title: selectedItem.title,
                            subtitle: selectedSubtitle || undefined,
                          })
                        }
                      />
                    ) : (
                      <div className="otv-sb-visual-empty">
                        {selectedIsQueued ? (
                          <RiTimeLine size={24} className="otv-subtle" aria-hidden="true" />
                        ) : selectedIsBusy ? (
                          <RiLoader4Line size={24} className="otv-spin" aria-hidden="true" />
                        ) : (
                          <RiImageLine size={24} className="otv-subtle" aria-hidden="true" />
                        )}
                        <span>
                          {selectedIsQueued
                            ? qCopy.imageQueued
                            : selectedIsBusy
                              ? isZh
                                ? '正在生成图片…'
                                : 'Generating image…'
                              : isZh
                                ? '暂无图片画面，可在下方输入提示词后生成'
                                : 'No image output yet — enter a prompt below and click Generate'}
                        </span>
                      </div>
                    )}

                    {selectedIsBusy && selectedUrl && (
                      <div className="otv-sb-generating-overlay" role="status">
                        {selectedIsQueued ? (
                          <>
                            <RiTimeLine size={12} aria-hidden="true" />
                            <span>{qCopy.queuedEllipsis}</span>
                          </>
                        ) : (
                          <>
                            <RiLoader4Line size={12} className="otv-spin" aria-hidden="true" />
                            <span>{isZh ? '生成中…' : 'Generating…'}</span>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {selectedItem.node?.data.status === 'error' && selectedItem.node.data.errorMessage && (
                <div className="otv-sb-status-banner" role="alert">
                  {formatUserError(selectedItem.node.data.errorMessage, isZh ? 'zh-CN' : 'en-US', {
                    errorCode: selectedItem.node.data.errorCode,
                    context: 'node',
                  })}
                </div>
              )}

              <div className="otv-sb-composer-wrap">
                {selectedItem.node ? (
                  <NodeParamDock key={selectedItem.node.id} node={selectedItem.node} embedded />
                ) : (
                  <div className="otv-sb-asset-convert-card">
                    <div className="otv-sb-asset-convert-copy">
                      <span className="otv-sb-asset-convert-title">
                        {isZh ? '将该本地素材加入画布以继续编辑生成' : 'Add to Canvas to Edit & Regenerate'}
                      </span>
                      <span className="otv-sb-asset-convert-desc">
                        {isZh
                          ? '转为画布节点后，可直接修改提示词、更换模型参数并保留历史版本。'
                          : 'Convert this file into an editable node to tweak prompts, models, and keep takes.'}
                      </span>
                    </div>
                    <div className="otv-sb-asset-convert-actions">
                      {selectedItem.kind === 'image' && (
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          icon={<RiVidiconLine size={13} aria-hidden="true" />}
                          onClick={() => handleConvertAssetToNode(selectedItem, true)}
                        >
                          <span>{isZh ? '作为首帧新建视频节点' : 'Use as Video First Frame'}</span>
                        </Button>
                      )}
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        icon={<RiSparkling2Line size={13} aria-hidden="true" />}
                        onClick={() => handleConvertAssetToNode(selectedItem, false)}
                      >
                        <span>{isZh ? '转为可编辑节点并继续生成' : 'Convert to Editable Node'}</span>
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </main>
        </div>
      )}

      <MediaLightbox />
    </div>
  );
};
