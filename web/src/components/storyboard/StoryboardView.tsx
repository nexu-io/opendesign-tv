import React, { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Captions,
  Check,
  Download,
  Film,
  Image as ImageIcon,
  Lock,
  Music,
  Play,
  Scissors,
  Sparkles,
  Unlock,
  Users,
} from 'lucide-react';
import { Badge } from 'open-design-ui/badge';
import { Button, buttonClasses, buttonSizes } from 'open-design-ui/button';
import { cn } from 'open-design-ui/cn';
import { IconButton } from 'open-design-ui/icon-button';
import { Tabs, TabsIndicator, TabsList, TabsTrigger } from 'open-design-ui/tabs';
import { useNavigate } from 'react-router';
import { OFFICIAL_MATERIAL_PRESETS } from '@shared/material-presets';
import type { AssetItem, AssetRef, CanvasNode, ScriptShot } from '@shared/types';
import { api } from '@/api/client';
import { buildWorkspacePath } from '@/router/paths';
import { useAppStore } from '@/store/useAppStore';
import { SelectDropdown } from '../common/SelectDropdown';
import { tx, txLabel } from '@/i18n/runtime';
import '../canvas/workspace-panels.css';

interface StoryboardRow {
  id: string;
  index: number;
  title: string;
  scene: string;
  camera?: string;
  dialogue?: string;
  durationSec: number;
  sourceScriptNodeId?: string;
  imageNode?: CanvasNode;
  videoNode?: CanvasNode;
  audioNode?: CanvasNode;
  imageAsset?: AssetRef;
  videoAsset?: AssetRef;
  audioAsset?: AssetRef;
}

type AssetTab = 'image' | 'video' | 'audio';
type ImageSubFilter = 'all' | 'character' | 'scene' | 'item';
type VideoSubFilter = 'all' | 'clip' | 'final';

const SPEAKER_VOICES = ['Zephyr', 'Puck', 'Kore', 'Fenrir', 'Aoede'] as const;

export const StoryboardView: React.FC = () => {
  const navigate = useNavigate();
  const locale = useAppStore((s) => s.locale);
  const activeProjectId = useAppStore((s) => s.activeProjectId);
  const activeCanvasId = useAppStore((s) => s.activeCanvasId);
  const project = useAppStore((s) => s.getActiveProject());
  const canvas = useAppStore((s) => s.getActiveCanvas());
  const projectAssets = useAppStore((s) => s.projectAssets);
  const userPresets = useAppStore((s) => s.userPresets);
  const setViewMode = useAppStore((s) => s.setViewMode);

  const returnToCanvas = () => {
    setViewMode('canvas');
    if (activeProjectId) {
      void navigate(buildWorkspacePath(activeProjectId, 'canvas', activeCanvasId));
    }
  };
  const updateNode = useAppStore((s) => s.updateNode);
  const runNode = useAppStore((s) => s.runNode);
  const selectNodeTake = useAppStore((s) => s.selectNodeTake);
  const stitchCanvas = useAppStore((s) => s.stitchCanvas);
  const selectNode = useAppStore((s) => s.selectNode);
  const extractEntities = useAppStore((s) => s.extractEntities);
  const updateCanvasConsistencyLock = useAppStore((s) => s.updateCanvasConsistencyLock);
  const pushToast = useAppStore((s) => s.pushToast);

  const [assetTab, setAssetTab] = useState<AssetTab>('image');
  const [imgSub, setImgSub] = useState<ImageSubFilter>('all');
  const [vidSub, setVidSub] = useState<VideoSubFilter>('all');
  const [stitching, setStitching] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [generateSrt, setGenerateSrt] = useState(true);

  const isZh = locale === 'zh-CN';
  const assets: AssetItem[] = activeProjectId ? projectAssets[activeProjectId] ?? [] : [];
  const nodes = canvas?.nodes ?? [];
  const edges = canvas?.edges ?? [];
  const entities = project?.entities ?? [];
  const consistencyLock = canvas?.consistencyLock;

  const allPresets = useMemo(() => [...userPresets, ...OFFICIAL_MATERIAL_PRESETS], [userPresets]);
  const stylePresets = useMemo(() => allPresets.filter((p) => p.category === 'style'), [allPresets]);
  const palettePresets = useMemo(() => allPresets.filter((p) => p.category === 'palette'), [allPresets]);

  const filteredAssets = useMemo(() => {
    return assets.filter((a) => {
      if (a.kind !== assetTab) return false;
      if (assetTab === 'image' && imgSub !== 'all') {
        if (imgSub === 'character') return a.category === 'character' || a.role === 'character';
        if (imgSub === 'scene') return a.category === 'scene' || a.role === 'scene';
        if (imgSub === 'item') return a.category === 'item';
      }
      if (assetTab === 'video' && vidSub !== 'all') {
        if (vidSub === 'final') return a.category === 'final' || a.role === 'final';
        if (vidSub === 'clip') return a.category !== 'final' && a.role !== 'final';
      }
      return true;
    });
  }, [assets, assetTab, imgSub, vidSub]);

  const audioBgmNodes = useMemo(
    () =>
      nodes.filter(
        (n) =>
          n.type === 'audio' &&
          (n.data.audioTrackKind === 'bgm' ||
            n.data.audioTrackKind === 'sfx' ||
            n.data.mode === 'text-to-music' ||
            n.data.mode === 'text-to-sfx'),
      ),
    [nodes],
  );

  // Derive shot-by-shot rows from script/director ScriptShot[] or connected canvas chains
  const shots: StoryboardRow[] = useMemo(() => {
    const nodeById = new Map(nodes.map((n) => [n.id, n]));
    const videoNodes = nodes.filter((n) => n.type === 'video');
    const imageNodes = nodes.filter((n) => n.type === 'image');
    const voiceNodes = nodes.filter(
      (n) =>
        n.type === 'audio' &&
        n.data.audioTrackKind !== 'bgm' &&
        n.data.audioTrackKind !== 'sfx' &&
        n.data.mode !== 'text-to-music' &&
        n.data.mode !== 'text-to-sfx',
    );
    const scriptContainers = nodes.filter((n) => (n.type === 'script' || n.type === 'director') && (n.data.scriptShots?.length ?? 0) > 0);
    const scriptShots: Array<{ shot: ScriptShot; ownerNodeId: string }> = scriptContainers.flatMap((n) =>
      (n.data.scriptShots ?? []).map((shot) => ({ shot, ownerNodeId: n.id })),
    );

    if (scriptShots.length > 0) {
      return scriptShots.map(({ shot: s, ownerNodeId }, idx) => {
        const imageNode = (s.imageNodeId ? nodeById.get(s.imageNodeId) : undefined) ?? imageNodes[idx];
        const videoNode = (s.videoNodeId ? nodeById.get(s.videoNodeId) : undefined) ?? videoNodes[idx];
        const audioNode = (s.audioNodeId ? nodeById.get(s.audioNodeId) : undefined) ?? voiceNodes[idx];
        return {
          id: s.id,
          index: s.index,
          title: s.title,
          scene: s.visualPrompt || s.scene,
          camera: s.camera,
          dialogue: s.dialogue ?? audioNode?.data.dialogueText ?? audioNode?.data.prompt,
          durationSec: s.durationSec,
          sourceScriptNodeId: ownerNodeId,
          imageNode,
          videoNode,
          audioNode,
          imageAsset: imageNode?.data.outputAssets?.[0],
          videoAsset: videoNode?.data.outputAssets?.[0],
          audioAsset: audioNode?.data.outputAssets?.[0],
        };
      });
    }

    if (videoNodes.length > 0) {
      return videoNodes.map((vn, idx) => {
        const upstreamImgId = edges.find((e) => e.target === vn.id && nodeById.get(e.source)?.type === 'image')?.source;
        const imgNode = upstreamImgId ? nodeById.get(upstreamImgId) : imageNodes[idx];
        const audNode = voiceNodes[idx];
        return {
          id: vn.id,
          index: idx + 1,
          title: vn.data.label,
          scene: vn.data.prompt || imgNode?.data.prompt || '',
          dialogue: audNode?.data.dialogueText || audNode?.data.prompt,
          durationSec: vn.data.durationSec ?? 5,
          imageNode: imgNode,
          videoNode: vn,
          audioNode: audNode,
          imageAsset: imgNode?.data.outputAssets?.[0],
          videoAsset: vn.data.outputAssets?.[0],
          audioAsset: audNode?.data.outputAssets?.[0],
        };
      });
    }

    return imageNodes.map((inNode, idx) => ({
      id: inNode.id,
      index: idx + 1,
      title: inNode.data.label,
      scene: inNode.data.prompt || '',
      durationSec: 5,
      imageNode: inNode,
      audioNode: voiceNodes[idx],
      imageAsset: inNode.data.outputAssets?.[0],
      audioAsset: voiceNodes[idx]?.data.outputAssets?.[0],
    }));
  }, [nodes, edges]);

  const editorOutput = useMemo(() => {
    const editorNodes = nodes.filter((n) => n.type === 'editor');
    for (const ed of editorNodes) {
      const out = ed.data.outputAssets?.[0];
      if (out) return out;
    }
    return assets.find((a) => a.category === 'final' || a.role === 'final');
  }, [nodes, assets]);

  const resolveUrl = (ref?: AssetRef) => {
    if (!ref) return '';
    return api.getAssetFileUrl(activeProjectId, ref);
  };

  const updateShotField = (row: StoryboardRow, patch: { scene?: string; dialogue?: string }) => {
    if (row.sourceScriptNodeId) {
      const owner = nodes.find((n) => n.id === row.sourceScriptNodeId);
      if (owner?.data.scriptShots) {
        const nextShots = owner.data.scriptShots.map((s) =>
          s.id === row.id
            ? {
                ...s,
                ...(patch.scene !== undefined ? { visualPrompt: patch.scene, scene: patch.scene } : {}),
                ...(patch.dialogue !== undefined ? { dialogue: patch.dialogue } : {}),
              }
            : s,
        );
        updateNode(owner.id, { scriptShots: nextShots });
      }
    }
    if (patch.scene !== undefined) {
      if (row.imageNode) updateNode(row.imageNode.id, { prompt: patch.scene });
      if (row.videoNode) updateNode(row.videoNode.id, { prompt: patch.scene });
    }
    if (patch.dialogue !== undefined && row.audioNode) {
      updateNode(row.audioNode.id, { dialogueText: patch.dialogue, prompt: patch.dialogue });
    }
  };

  const moveShot = (row: StoryboardRow, dir: -1 | 1) => {
    if (!row.sourceScriptNodeId) return;
    const owner = nodes.find((n) => n.id === row.sourceScriptNodeId);
    const list = owner?.data.scriptShots;
    if (!owner || !list) return;
    const idx = list.findIndex((s) => s.id === row.id);
    const targetIdx = idx + dir;
    if (idx < 0 || targetIdx < 0 || targetIdx >= list.length) return;
    const copy = [...list];
    const [item] = copy.splice(idx, 1);
    copy.splice(targetIdx, 0, item);
    const reindexed = copy.map((s, i) => ({ ...s, index: i + 1 }));
    updateNode(owner.id, { scriptShots: reindexed });
  };

  const handleToggleEntityLock = (entityId: string) => {
    const prevIds = consistencyLock?.characterIds ?? [];
    const nextIds = prevIds.includes(entityId)
      ? prevIds.filter((id) => id !== entityId)
      : [...prevIds, entityId];
    void updateCanvasConsistencyLock({ characterIds: nextIds });
  };

  const handleToggleLock = () => {
    const nextLocked = !(consistencyLock?.locked ?? false);
    const defaultChars =
      (consistencyLock?.characterIds?.length ?? 0) > 0
        ? consistencyLock!.characterIds
        : entities.filter((e) => e.kind === 'character').map((e) => e.id);
    const selectedStyle = stylePresets.find((s) => s.id === consistencyLock?.styleId);
    const selectedPalette = palettePresets.find((p) => p.id === consistencyLock?.paletteId);
    const stylePrompt = [selectedStyle?.promptSnippet, selectedPalette?.promptSnippet].filter(Boolean).join(', ');
    void updateCanvasConsistencyLock({
      locked: nextLocked,
      characterIds: defaultChars,
      stylePrompt: stylePrompt || consistencyLock?.stylePrompt,
    });
  };

  const handleExtractFromCanvas = async () => {
    const text =
      shots.map((s) => `${s.title}: ${s.scene} ${s.dialogue ?? ''}`).join('\n') ||
      nodes.map((n) => n.data.prompt ?? '').filter(Boolean).join('\n');
    if (!text.trim() || extracting) return;
    setExtracting(true);
    try {
      await extractEntities({ text, createCharacterNodes: true });
    } finally {
      setExtracting(false);
    }
  };

  const handleStitchAll = async () => {
    const clipPaths = shots
      .map((s) => s.videoAsset?.relativePath)
      .filter((p): p is string => Boolean(p));
    const voicePaths = shots
      .map((s) => s.audioAsset?.relativePath)
      .filter((p): p is string => Boolean(p));
    const bgmPaths = audioBgmNodes
      .flatMap((n) => n.data.outputAssets ?? [])
      .map((a) => a.relativePath);
    const audioPaths = [...voicePaths, ...bgmPaths];

    if (clipPaths.length === 0) {
      pushToast(tx('暂无已生成的分镜视频片段，请先运行视频节点', 'No video clips ready to stitch'), 'warning');
      return;
    }

    let cursor = 0;
    const subtitles = generateSrt
      ? shots
          .map((s) => {
            const dur = s.durationSec || 5;
            const entry = {
              startSec: cursor,
              endSec: cursor + dur,
              text: (s.dialogue ?? '').trim(),
            };
            cursor += dur;
            return entry;
          })
          .filter((sub) => sub.text.length > 0)
      : undefined;

    setStitching(true);
    try {
      await stitchCanvas({
        clipPaths,
        audioPaths,
        aspectRatio: project?.aspectRatio ?? '9:16',
        generateSrt,
        subtitles,
      });
    } finally {
      setStitching(false);
    }
  };

  const totalDuration = shots.reduce((acc, s) => acc + (s.durationSec || 5), 0);
  const finalUrl = resolveUrl(editorOutput);

  return (
    <div className="otv-storyboard">
      {/* Left Project Materials Panel */}
      <aside className="otv-storyboard-sidebar">
        <div className="otv-drawer-header">
          <h3 className="otv-drawer-title">{tx('项目素材', 'Project Media')}</h3>
          <Badge count={assets.length} showZero variant="neutral" size="sm" />
        </div>

        <div className="otv-drawer-body">
          <Tabs
            variant="pill"
            size="sm"
            value={assetTab}
            onValueChange={(value) => setAssetTab(value as 'image' | 'video' | 'audio')}
          >
            <TabsList className="w-full" aria-label={tx('项目素材分类', 'Project media categories')}>
              <TabsIndicator />
              {(
                [
                  { id: 'image', label: tx('图片', 'Images') },
                  { id: 'video', label: tx('视频', 'Videos') },
                  { id: 'audio', label: tx('音频', 'Audio') },
                ] as const
              ).map((t) => (
                <TabsTrigger key={t.id} value={t.id} className="flex-1">
                  {t.label}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>

          {assetTab === 'image' && (
            <div className="otv-chip-rail">
              {(
                [
                  { id: 'all', label: tx('全部', 'All') },
                  { id: 'character', label: tx('角色', 'Character') },
                  { id: 'scene', label: tx('场景', 'Scene') },
                  { id: 'item', label: tx('物品', 'Item') },
                ] as const
              ).map((s) => (
                <Button
                  key={s.id}
                  type="button"
                  variant="plain"
                  className={cn('otv-chip', imgSub === s.id && 'active')}
                  onClick={() => setImgSub(s.id)}
                >
                  {s.label}
                </Button>
              ))}
            </div>
          )}

          {assetTab === 'video' && (
            <div className="otv-chip-rail">
              {(
                [
                  { id: 'all', label: tx('全部', 'All') },
                  { id: 'clip', label: tx('视频片段', 'Clips') },
                  { id: 'final', label: tx('成片', 'Final') },
                ] as const
              ).map((s) => (
                <Button
                  key={s.id}
                  type="button"
                  variant="plain"
                  className={cn('otv-chip', vidSub === s.id && 'active')}
                  onClick={() => setVidSub(s.id)}
                >
                  {s.label}
                </Button>
              ))}
            </div>
          )}

          {filteredAssets.length === 0 ? (
            <div className="otv-muted" style={{ fontSize: 12, textAlign: 'center', padding: '16px 4px' }}>
              {tx('该分类暂无本地素材', 'No media in this category')}
            </div>
          ) : (
            <div className="otv-asset-grid-2">
              {filteredAssets.map((a) => {
                const src = resolveUrl(a);
                return (
                  <div key={a.relativePath} className="otv-asset-tile">
                    <div className="otv-asset-thumb">
                      {a.kind === 'image' && <img src={src} alt={a.name} />}
                      {a.kind === 'video' && <video src={src} muted preload="metadata" />}
                      {a.kind === 'audio' && <Music size={20} className="otv-subtle" />}
                    </div>
                    <div style={{ padding: '6px 8px', fontSize: 11, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {a.name}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div style={{ padding: '12px', borderTop: '1px solid var(--otv-border-subtle)' }}>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="w-full"
            icon={<ArrowLeft size={14} aria-hidden="true" />}
            onClick={returnToCanvas}
          >
            <span>{tx('返回节点画布', 'Back to Node Canvas')}</span>
          </Button>
        </div>
      </aside>

      {/* Right Main Storyboard Area */}
      <main className="otv-storyboard-main">
        {/* Top Header */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <h2 style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>
              {tx('分镜故事板', 'Storyboard')} · {canvas?.name ?? project?.name ?? 'Canvas'}
            </h2>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span className="otv-badge">{shots.length} {tx('个镜头', 'shots')}</span>
              <span className="otv-badge">{totalDuration}s</span>
              <span className="otv-badge otv-badge-accent">{project?.aspectRatio ?? '9:16'}</span>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <Button
              type="button"
              variant="plain"
              className={cn('otv-chip', generateSrt && 'active')}
              onClick={() => setGenerateSrt((v) => !v)}
              title={tx('合成时自动生成并封装 SRT 字幕轨', 'Generate & mux SRT subtitles')}
            >
              <Captions size={13} aria-hidden="true" />
              <span>{tx('生成并内嵌 SRT 字幕', 'Embed SRT Subtitles')}</span>
              {generateSrt && <Check size={12} aria-hidden="true" />}
            </Button>

            <Button
              type="button"
              variant="primary"
              size="sm"
              loading={stitching}
              icon={stitching ? undefined : <Scissors size={14} aria-hidden="true" />}
              onClick={() => void handleStitchAll()}
            >
              <span>{tx('一键合成成片 (FFmpeg)', 'Stitch Final MP4 (FFmpeg)')}</span>
            </Button>
          </div>
        </div>

        {/* Character & Style Consistency Lock Strip */}
        <div className="otv-consistency-strip">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 12.5, fontWeight: 600 }}>
                {tx('角色与画风一致性锁定', 'Character & Style Consistency Lock')}
              </span>
              <span className={`otv-badge ${consistencyLock?.locked ? 'otv-badge-success' : ''}`}>
                {consistencyLock?.locked ? (tx('已锁定注入下游节点', 'Locked')) : tx('未锁定', 'Unlocked')}
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <SelectDropdown
                size="sm"
                style={{ minWidth: 148, maxWidth: 200 }}
                value={consistencyLock?.styleId ?? ''}
                ariaLabel={tx('锁定画风', 'Lock Style')}
                onValueChange={(val) => {
                  const styleId = val || undefined;
                  const styleObj = stylePresets.find((s) => s.id === styleId);
                  const palObj = palettePresets.find((p) => p.id === consistencyLock?.paletteId);
                  void updateCanvasConsistencyLock({
                    styleId,
                    stylePrompt: [styleObj?.promptSnippet, palObj?.promptSnippet].filter(Boolean).join(', '),
                  });
                }}
                options={[
                  { value: '', label: tx('选择锁定画风...', 'Lock Style...') },
                  ...stylePresets.map((s) => ({
                    value: s.id,
                    label: txLabel(s),
                  })),
                ]}
              />

              <SelectDropdown
                size="sm"
                style={{ minWidth: 148, maxWidth: 200 }}
                value={consistencyLock?.paletteId ?? ''}
                ariaLabel={tx('锁定配色', 'Lock Palette')}
                onValueChange={(val) => {
                  const paletteId = val || undefined;
                  const styleObj = stylePresets.find((s) => s.id === consistencyLock?.styleId);
                  const palObj = palettePresets.find((p) => p.id === paletteId);
                  void updateCanvasConsistencyLock({
                    paletteId,
                    stylePrompt: [styleObj?.promptSnippet, palObj?.promptSnippet].filter(Boolean).join(', '),
                  });
                }}
                options={[
                  { value: '', label: tx('选择锁定配色...', 'Lock Palette...') },
                  ...palettePresets.map((p) => ({
                    value: p.id,
                    label: txLabel(p),
                  })),
                ]}
              />

              {entities.length === 0 && (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  loading={extracting}
                  icon={extracting ? undefined : <Users size={13} aria-hidden="true" />}
                  onClick={() => void handleExtractFromCanvas()}
                >
                  <span>{tx('提取角色与场景', 'Extract Entities')}</span>
                </Button>
              )}

              <Button
                type="button"
                variant={consistencyLock?.locked ? 'primary' : 'secondary'}
                size="sm"
                icon={
                  consistencyLock?.locked ? (
                    <Lock size={13} aria-hidden="true" />
                  ) : (
                    <Unlock size={13} aria-hidden="true" />
                  )
                }
                onClick={handleToggleLock}
              >
                <span>{tx('锁定一致性', 'Lock Consistency')}</span>
              </Button>
            </div>
          </div>

          {entities.length > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              {entities.map((ent) => {
                const active = consistencyLock?.characterIds?.includes(ent.id) ?? false;
                return (
                  <Button
                    key={ent.id}
                    type="button"
                    variant="plain"
                    className={cn('otv-chip', active && 'active')}
                    onClick={() => handleToggleEntityLock(ent.id)}
                    title={ent.visualPrompt || ent.description}
                  >
                    <span>{ent.name}</span>
                    <span className="otv-subtle" style={{ fontSize: 10 }}>
                      {ent.kind === 'character' ? (ent.voiceId ?? '角色') : ent.kind === 'scene' ? '场景' : '道具'}
                    </span>
                    {active && <Check size={11} aria-hidden="true" />}
                  </Button>
                );
              })}
            </div>
          )}
        </div>

        {/* Visual Multi-Track Timeline Bar */}
        {shots.length > 0 && (
          <div className="otv-timeline-panel">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontSize: 12, fontWeight: 600 }}>
                {tx('多轨时间线预览', 'Multi-Track Timeline')}
              </span>
              <span className="otv-subtle" style={{ fontSize: 11 }}>
                {totalDuration}s {tx('总时长', 'total')}
              </span>
            </div>

            <div className="otv-timeline-track">
              <span className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)' }}>{tx('视频片段', 'Video Clips')}</span>
              <div className="otv-timeline-lane">
                {shots.map((s) => (
                  <div
                    key={`v-${s.id}`}
                    className="otv-timeline-clip"
                    style={{ flex: `${Math.max(1, s.durationSec)} 1 0` }}
                    title={s.title}
                  >
                    <span>#{s.index} {s.title}</span>
                    <span>{s.durationSec}s</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="otv-timeline-track">
              <span className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)' }}>{tx('对白 TTS', 'Dialogue')}</span>
              <div className="otv-timeline-lane">
                {shots.map((s) => (
                  <div
                    key={`a-${s.id}`}
                    className="otv-timeline-clip audio"
                    style={{ flex: `${Math.max(1, s.durationSec)} 1 0`, opacity: s.dialogue || s.audioAsset ? 1 : 0.35 }}
                    title={s.dialogue || s.title}
                  >
                    <span>{s.audioNode?.data.voiceId ?? s.audioNode?.data.speakerVoice ?? 'TTS'}</span>
                    <span>{s.dialogue ? s.dialogue.slice(0, 12) : '—'}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="otv-timeline-track">
              <span className="otv-subtle" style={{ fontSize: 11 }}>BGM / SFX</span>
              <div className="otv-timeline-lane">
                {audioBgmNodes.length === 0 ? (
                  <span className="otv-subtle" style={{ fontSize: 11, padding: '0 6px' }}>
                    {tx('暂无独立 BGM/SFX 节点（可在画布添加音频节点并设为 BGM/SFX）', 'No BGM/SFX nodes')}
                  </span>
                ) : (
                  audioBgmNodes.map((n) => (
                    <div key={n.id} className="otv-timeline-clip bgm" style={{ flex: '1 1 0' }}>
                      <span>{n.data.label}</span>
                      <span>{(n.data.audioTrackKind ?? 'bgm').toUpperCase()}</span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}

        {/* Final Stitched MP4 Player */}
        {finalUrl && (
          <div className="otv-card otv-card-pad" style={{ gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span className="otv-badge otv-badge-success">{tx('成片已导出', 'Final Ready')}</span>
                <span style={{ fontWeight: 600 }}>{editorOutput?.name ?? 'final.mp4'}</span>
              </div>
              <a
                href={finalUrl}
                download={editorOutput?.name ?? 'final.mp4'}
                data-odui-component="button"
                className={buttonClasses('secondary', buttonSizes.sm)}
              >
                <Download size={13} aria-hidden="true" />
                <span>{tx('下载 MP4', 'Download MP4')}</span>
              </a>
            </div>
            <video
              src={finalUrl}
              controls
              playsInline
              style={{ width: '100%', maxHeight: 340, borderRadius: 'var(--otv-radius-sm)', background: 'var(--otv-inset)' }}
            />
          </div>
        )}

        {/* Shot List */}
        {shots.length === 0 ? (
          <div className="otv-card otv-card-pad" style={{ alignItems: 'center', textAlign: 'center', padding: 36, gap: 12 }}>
            <Sparkles size={28} className="otv-subtle" />
            <div style={{ fontSize: 14, fontWeight: 600 }}>
              {tx('当前画布暂无分镜镜头', 'No storyboard shots yet')}
            </div>
            <div className="otv-muted" style={{ fontSize: 12.5, maxWidth: 420 }}>
              {tx('返回节点画布，使用「导演台」或「短剧/漫剧一键成片」创建镜头节点后，此处将自动呈现分镜卡片与成片剪辑线。', 'Return to Node Canvas and add Director, Image, or Video nodes to populate this storyboard.')}
            </div>
            <Button
              type="button"
              variant="primary"
              size="sm"
              icon={<ArrowLeft size={14} aria-hidden="true" />}
              onClick={returnToCanvas}
            >
              <span>{tx('返回节点画布', 'Return to Node Canvas')}</span>
            </Button>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {shots.map((shot, idx) => {
              const imgUrl = resolveUrl(shot.imageAsset);
              const vidUrl = resolveUrl(shot.videoAsset);
              const audUrl = resolveUrl(shot.audioAsset);
              const imgTakes = shot.imageNode?.data.takeHistory ?? [];
              const vidTakes = shot.videoNode?.data.takeHistory ?? [];
              return (
                <div key={shot.id} className="otv-shot-card">
                  {/* Keyframe Preview */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div className="otv-shot-frame">
                      {imgUrl ? (
                        <img src={imgUrl} alt={shot.title} />
                      ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6 }}>
                          <ImageIcon size={20} className="otv-subtle" />
                          <span className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)' }}>{tx('待生成关键帧', 'No keyframe')}</span>
                        </div>
                      )}
                    </div>
                    {shot.imageNode && imgTakes.length > 1 && (
                      <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                        {imgTakes.map((tk, tIdx) => (
                          <Button
                            key={tk.id}
                            type="button"
                            variant="plain"
                            className={cn(
                              'otv-badge',
                              (shot.imageNode!.data.activeTakeIndex ?? imgTakes.length - 1) === tIdx && 'otv-badge-accent',
                            )}
                            style={{ cursor: 'pointer', height: 20, fontSize: 10 }}
                            onClick={() => void selectNodeTake(shot.imageNode!.id, tIdx)}
                          >
                            Img v{tIdx + 1}
                          </Button>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Generated Video Clip */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div className="otv-shot-frame">
                      {vidUrl ? (
                        <video src={vidUrl} controls playsInline preload="metadata" />
                      ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6 }}>
                          <Film size={20} className="otv-subtle" />
                          <span className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)' }}>{tx('待生成视频片段', 'No video clip')}</span>
                        </div>
                      )}
                    </div>
                    {shot.videoNode && vidTakes.length > 1 && (
                      <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                        {vidTakes.map((tk, tIdx) => (
                          <Button
                            key={tk.id}
                            type="button"
                            variant="plain"
                            className={cn(
                              'otv-badge',
                              (shot.videoNode!.data.activeTakeIndex ?? vidTakes.length - 1) === tIdx && 'otv-badge-accent',
                            )}
                            style={{ cursor: 'pointer', height: 20, fontSize: 10 }}
                            onClick={() => void selectNodeTake(shot.videoNode!.id, tIdx)}
                          >
                            Vid v{tIdx + 1}
                          </Button>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Details + Inline Edit + Audio + Actions */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0, overflow: 'hidden' }}>
                    <div className="otv-shot-head">
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: '1 1 160px' }}>
                        <span className="otv-badge otv-badge-accent">#{shot.index}</span>
                        <span style={{ fontSize: 13.5, fontWeight: 600, minWidth: 0, wordBreak: 'break-word' }}>
                          {shot.title}
                        </span>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                        <span className="otv-badge">{shot.durationSec}s</span>
                        {shot.sourceScriptNodeId && (
                          <>
                            <IconButton
                              type="button"
                              variant="ghost"
                              size="xs"
                              disabled={idx === 0}
                              title={tx('上移镜头', 'Move Up')}
                              aria-label={tx('上移镜头', 'Move Up')}
                              icon={<ArrowUp size={13} aria-hidden="true" />}
                              onClick={() => moveShot(shot, -1)}
                            />
                            <IconButton
                              type="button"
                              variant="ghost"
                              size="xs"
                              disabled={idx === shots.length - 1}
                              title={tx('下移镜头', 'Move Down')}
                              aria-label={tx('下移镜头', 'Move Down')}
                              icon={<ArrowDown size={13} aria-hidden="true" />}
                              onClick={() => moveShot(shot, 1)}
                            />
                          </>
                        )}
                      </div>
                    </div>

                    {shot.camera && (
                      <div className="otv-shot-camera">
                        {tx('运镜：', 'Camera: ')}
                        {shot.camera}
                      </div>
                    )}

                    <textarea
                      className="otv-textarea"
                      rows={2}
                      value={shot.scene}
                      onChange={(e) => updateShotField(shot, { scene: e.target.value })}
                      placeholder={tx('编辑镜头画面提示词...', 'Edit shot visual prompt...')}
                      style={{ fontSize: 12, padding: '6px 9px', minHeight: 46 }}
                    />

                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <input
                        type="text"
                        className="otv-input"
                        style={{ flex: '1 1 200px' }}
                        value={shot.dialogue ?? ''}
                        onChange={(e) => updateShotField(shot, { dialogue: e.target.value })}
                        placeholder={tx('台词 / 旁白（自动生成 TTS & SRT 字幕）...', 'Dialogue / voiceover...')}
                      />
                      {shot.audioNode && (
                        <SelectDropdown
                          size="sm"
                          placement="bottom-end"
                          style={{ minWidth: 112 }}
                          value={shot.audioNode.data.voiceId ?? shot.audioNode.data.speakerVoice ?? 'Zephyr'}
                          onValueChange={(val) =>
                            updateNode(shot.audioNode!.id, { voiceId: val, speakerVoice: val })
                          }
                          ariaLabel={tx('选择音色', 'Speaker Voice')}
                          options={SPEAKER_VOICES.map((v) => ({ value: v, label: v }))}
                        />
                      )}
                    </div>

                    {audUrl && <audio src={audUrl} controls preload="metadata" style={{ width: '100%', height: 32 }} />}

                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      {shot.imageNode && (
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          icon={<Play size={12} aria-hidden="true" />}
                          onClick={() => void runNode(shot.imageNode!.id)}
                        >
                          <span>{tx('重新生成分镜图', 'Regen Frame')}</span>
                        </Button>
                      )}
                      {shot.videoNode && (
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          icon={<Play size={12} aria-hidden="true" />}
                          onClick={() => void runNode(shot.videoNode!.id)}
                        >
                          <span>{tx('重新生成视频', 'Regen Video')}</span>
                        </Button>
                      )}
                      {shot.audioNode && (
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          icon={<Play size={12} aria-hidden="true" />}
                          onClick={() => void runNode(shot.audioNode!.id)}
                        >
                          <span>{tx('重新生成配音', 'Regen Audio')}</span>
                        </Button>
                      )}
                      {(shot.videoNode || shot.imageNode) && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            selectNode((shot.videoNode ?? shot.imageNode)!.id);
                            returnToCanvas();
                          }}
                        >
                          <span>{tx('定位节点', 'Locate')}</span>
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </main>
    </div>
  );
};
