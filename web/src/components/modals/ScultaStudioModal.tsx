import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Box,
  Camera,
  CheckCircle2,
  Cpu,
  Film,
  Grid3x3,
  Image as ImageIcon,
  Layers,
  Loader2,
  Play,
  Sparkles,
  Sun,
  X,
} from 'lucide-react';
import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import type {
  AssetItem,
  AssetRef,
  ScultaBuildResult,
  ScultaPreset,
  ScultaStatus,
} from '@shared/types';
import { api } from '@/api/client';
import {
  GlbViewport,
  type GlbCameraPreset,
  type GlbLightingPreset,
} from '@/components/canvas/GlbViewport';
import { SelectDropdown } from '@/components/common/SelectDropdown';
import { useAppStore } from '@/store/useAppStore';
import { tx, txLabel } from '@/i18n/runtime';

export interface ScultaStudioModalProps {
  initialAssetPath?: string;
}

type StudioViewOption = 'quad' | 'iso' | 'front' | 'back' | 'left' | 'right' | 'top';

function toAssetRef(item: AssetItem): AssetRef {
  return {
    id: item.id,
    relativePath: item.relativePath,
    url: item.url,
    kind: item.kind,
    category: item.category,
    role: item.role,
    mimeType: item.mimeType,
    name: item.name,
    width: item.width,
    height: item.height,
    durationSec: item.durationSec,
    sizeBytes: item.sizeBytes,
    createdAt: item.createdAt,
  };
}

export const ScultaStudioModal: React.FC<ScultaStudioModalProps> = ({
  initialAssetPath,
}) => {
  const locale = useAppStore((s) => s.locale);
  const project = useAppStore((s) => s.getActiveProject());
  const activeCanvasId = useAppStore((s) => s.activeCanvasId);
  const projectAssets = useAppStore((s) => s.projectAssets);
  const refreshProjectAssets = useAppStore((s) => s.refreshProjectAssets);
  const addNode = useAppStore((s) => s.addNode);
  const closeModal = useAppStore((s) => s.closeModal);
  const pushToast = useAppStore((s) => s.pushToast);

  const isZh = locale === 'zh-CN';

  const [status, setStatus] = useState<ScultaStatus | null>(null);
  const [presets, setPresets] = useState<ScultaPreset[]>([]);
  const [selectedPresetId, setSelectedPresetId] = useState<string>('');

  const [modelName, setModelName] = useState('cyber-street-lamp');
  const [code, setCode] = useState('');
  const [unit, setUnit] = useState<'m' | 'mm'>('m');
  const [renderView, setRenderView] = useState<StudioViewOption>('quad');
  const [drawBlueprint, setDrawBlueprint] = useState(false);

  const [building, setBuilding] = useState(false);
  const [capturing, setCapturing] = useState<null | 'image' | 'video' | 'sheet'>(null);
  const [buildError, setBuildError] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<ScultaBuildResult | null>(null);

  const [activeGlbPath, setActiveGlbPath] = useState<string | null>(
    initialAssetPath ?? null,
  );
  const [lightingPreset, setLightingPreset] = useState<GlbLightingPreset>('studio');
  const [showGrid, setShowGrid] = useState(true);
  const [activeCameraLabel, setActiveCameraLabel] = useState<GlbCameraPreset>('iso');
  const [meshStats, setMeshStats] = useState<{ meshes: number; triangles: number }>({
    meshes: 0,
    triangles: 0,
  });

  const captureRef = useRef<(() => Promise<Blob | null>) | null>(null);
  const cameraPresetRef = useRef<((preset: GlbCameraPreset) => void) | null>(null);

  const glbAssets = useMemo(() => {
    if (!project) return [];
    const list = projectAssets[project.id] ?? [];
    return list.filter(
      (a) =>
        a.kind === 'model3d' ||
        a.relativePath.toLowerCase().endsWith('.glb'),
    );
  }, [project, projectAssets]);

  // Escape key closes modal
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeModal();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [closeModal]);

  // Fetch Sculta status + presets + project assets on open
  useEffect(() => {
    let cancelled = false;

    void (async () => {
      try {
        const [st, presetList] = await Promise.all([
          api.getScultaStatus().catch(() => null),
          api.listScultaPresets().catch(() => []),
        ]);
        if (cancelled) return;
        if (st) setStatus(st);
        if (presetList.length > 0) {
          setPresets(presetList);
          const first = presetList[0];
          setSelectedPresetId(first.id);
          setModelName(first.id);
          setUnit(first.unit ?? 'm');
          setCode(first.code);
        }
      } catch {
        // Ignore initial load errors; status badge will reflect state
      }
    })();

    if (project) {
      void refreshProjectAssets(project.id);
    }

    return () => {
      cancelled = true;
    };
  }, [project, refreshProjectAssets]);

  // Auto-select initialAssetPath or latest existing GLB if none selected yet
  useEffect(() => {
    if (initialAssetPath) {
      setActiveGlbPath(initialAssetPath);
      return;
    }
    if (!activeGlbPath && glbAssets.length > 0) {
      setActiveGlbPath(glbAssets[0].relativePath);
    }
  }, [initialAssetPath, glbAssets, activeGlbPath]);

  const activeGlbUrl = useMemo(() => {
    if (!project || !activeGlbPath) return null;
    const matched = glbAssets.find((a) => a.relativePath === activeGlbPath);
    return api.getAssetFileUrl(project.id, matched ?? activeGlbPath);
  }, [project, activeGlbPath, glbAssets]);

  const handleSelectPreset = (preset: ScultaPreset) => {
    setSelectedPresetId(preset.id);
    setModelName(preset.id);
    setUnit(preset.unit ?? 'm');
    setCode(preset.code);
    setBuildError(null);
  };

  const handleBuild = async () => {
    if (!project) {
      pushToast(
        tx('请先打开一个项目', 'Open a project first'),
        'warning',
      );
      return;
    }
    if (!code.trim()) {
      setBuildError(tx('请输入 Sculta-Pipe 建模代码', 'Enter Sculta-Pipe code'));
      return;
    }

    setBuilding(true);
    setBuildError(null);
    try {
      const result = await api.buildSculta3d(project.id, {
        name: modelName.trim() || 'sculta-scene',
        code,
        unit,
        views: renderView,
        strict: true,
        drawBlueprint,
        canvasId: activeCanvasId ?? undefined,
      });
      setLastResult(result);
      setActiveGlbPath(result.glbAsset.relativePath);
      await refreshProjectAssets(project.id);
      pushToast(
        tx('3D 模型已生成（{0}ms）', '3D model built in {0}ms', [result.durationMs]),
        'success',
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setBuildError(msg);
      pushToast(msg, 'error');
    } finally {
      setBuilding(false);
    }
  };

  const triggerCameraPreset = (preset: GlbCameraPreset) => {
    setActiveCameraLabel(preset);
    cameraPresetRef.current?.(preset);
  };

  const captureCurrentAngleAsset = async (): Promise<AssetItem | null> => {
    if (!project) {
      pushToast(tx('请先打开一个项目', 'Open a project first'), 'warning');
      return null;
    }
    if (!activeGlbUrl || !captureRef.current) {
      pushToast(
        tx('请先生成或选择一个 3D 模型', 'Build or select a 3D model first'),
        'warning',
      );
      return null;
    }

    const blob = await captureRef.current();
    if (!blob) {
      throw new Error(
        tx('无法截取 3D 画布，请检查 WebGL 状态', 'Failed to capture 3D viewport'),
      );
    }

    const stem = (modelName.trim() || '3d-shot').replace(/[^a-zA-Z0-9_-]/g, '-');
    const filename = `${stem}-${activeCameraLabel}-${lightingPreset}.png`;
    const file = new File([blob], filename, { type: 'image/png' });
    const uploaded = await api.uploadAsset(project.id, file, {
      category: 'scene',
      role: 'reference',
    });
    await refreshProjectAssets(project.id);
    return uploaded;
  };

  const handleCaptureToImageNode = async () => {
    setCapturing('image');
    try {
      const asset = await captureCurrentAngleAsset();
      if (!asset) return;

      const labelBase = modelName.trim() || '3D 机位';
      addNode('image', {
        data: {
          label: tx('3D 机位 · {0} ({1})', '3D Angle · {0} ({1})', [labelBase, activeCameraLabel]),
          status: 'completed',
          mode: 'image-to-image',
          outputAssets: [toAssetRef(asset)],
          prompt: tx('保持 3D 白模机位与空间透视（{0}, {1} 视角），精绘为电影级质感关键帧', 'Keep exact 3D camera perspective ({0}, {1} view), render as cinematic stylized keyframe', [labelBase, activeCameraLabel]),
        },
      });
      pushToast(
        tx('已截取当前机位并创建图片节点（可继续旋转截取多机位）', 'Captured camera angle to ImageNode (orbit to capture more angles)'),
        'success',
      );
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setCapturing(null);
    }
  };

  const handleCaptureAndWireVideo = async () => {
    setCapturing('video');
    try {
      const asset = await captureCurrentAngleAsset();
      if (!asset) return;

      const labelBase = modelName.trim() || '3D 场景';
      const imgNode = addNode('image', {
        data: {
          label: tx('3D 首帧 · {0} ({1})', '3D Keyframe · {0} ({1})', [labelBase, activeCameraLabel]),
          status: 'completed',
          mode: 'image-to-image',
          outputAssets: [toAssetRef(asset)],
          prompt: tx('基于 3D 白模构图（{0}, {1}），保留建筑结构与透视，电影光影渲染', 'Stylize 3D blocking ({0}, {1}), preserve exact spatial geometry and lighting', [labelBase, activeCameraLabel]),
        },
      });

      if (imgNode) {
        addNode('video', {
          connectFromId: imgNode.id,
          position: {
            x: imgNode.position.x + 360,
            y: imgNode.position.y,
          },
          data: {
            label: tx('3D 运镜视频 · {0}', '3D Shot Video · {0}', [labelBase]),
            mode: 'image-to-video',
            durationSec: 5,
            prompt: tx('从当前 3D 机位缓慢推进镜头，保持空间透视与结构稳定，电影感微动态与光影流动', 'Slow cinematic dolly push-in from this exact 3D framing, locked spatial geometry, atmospheric light'),
          },
        });
      }

      pushToast(
        tx('已创建「3D 机位图片 → 视频节点」连线（可直接运行 HappyWan / Magi2 / H3）', 'Created wired ImageNode -> VideoNode ready for HappyWan / Magi2 / H3'),
        'success',
      );
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setCapturing(null);
    }
  };

  const handleAddStudioSheet = async () => {
    if (!project) {
      pushToast(tx('请先打开一个项目', 'Open a project first'), 'warning');
      return;
    }

    setCapturing('sheet');
    try {
      let sheetAsset = lastResult?.previewAsset;

      // If viewing an existing GLB without a freshly built previewAsset, render quad view via Sculta
      if (!sheetAsset && activeGlbPath) {
        const rendered = await api.renderScultaViews(project.id, {
          glbRelativePath: activeGlbPath,
          views: 'quad',
          canvasId: activeCanvasId ?? undefined,
        });
        sheetAsset = rendered.previewAsset;
        await refreshProjectAssets(project.id);
      }

      if (!sheetAsset) {
        pushToast(
          tx('请先生成 3D 模型后再加入 4 视角图', 'Build a 3D model first'),
          'warning',
        );
        return;
      }

      const labelBase = modelName.trim() || '3D 白模';
      addNode('image', {
        data: {
          label: tx('3D 多视角参考 · {0}', '3D Multi-View Sheet · {0}', [labelBase]),
          status: 'completed',
          mode: 'image-to-image',
          outputAssets: [toAssetRef(sheetAsset)],
          prompt: tx('3D 空间一致性参考图（{0}），可连线到多图生视频 (Ref2VA) 锁定场景结构', '3D spatial consistency sheet ({0}) for multi-reference Ref2VA video generation', [labelBase]),
        },
      });
      pushToast(
        tx('4 视角白模图已加入画布', 'Studio multi-view sheet added to canvas'),
        'success',
      );
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setCapturing(null);
    }
  };

  const cameraButtons: Array<{ id: GlbCameraPreset; zh: string; en: string }> = [
    { id: 'front', zh: '正面', en: 'Front' },
    { id: 'iso', zh: '等轴', en: 'Iso' },
    { id: 'low', zh: '低机位', en: 'Low' },
    { id: 'left', zh: '左侧', en: 'Left' },
    { id: 'right', zh: '右侧', en: 'Right' },
    { id: 'top', zh: '俯拍', en: 'Top' },
  ];

  const lightingButtons: Array<{ id: GlbLightingPreset; zh: string; en: string }> = [
    { id: 'studio', zh: '棚拍 Studio', en: 'Studio' },
    { id: 'cyber', zh: '赛博 Cyber', en: 'Cyber' },
    { id: 'golden', zh: '落日 Golden', en: 'Golden' },
  ];

  return (
    <div
      className="otv-modal-backdrop"
      onClick={closeModal}
      data-testid="sculta-studio-modal"
    >
      <div
        className="otv-modal"
        style={{
          maxWidth: 1120,
          width: '96vw',
          height: '86vh',
          maxHeight: 820,
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="otv-modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-10)', minWidth: 0 }}>
            <span className="otv-brand-icon" style={{ width: 26, height: 26 }}>
              <Box size={15} />
            </span>
            <div style={{ minWidth: 0 }}>
              <h2 className="otv-modal-title" style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-8)' }}>
                <span>
                  {tx('Sculta 3D 场景白模工作室', 'Sculta 3D Blocking Studio')}
                </span>
                {status && (
                  <span
                    className={`otv-badge ${
                      status.mode === 'native'
                        ? 'otv-badge-success'
                        : status.mode === 'npx'
                          ? 'otv-badge-cyan'
                          : 'otv-badge-warning'
                    }`}
                    title={status.hint}
                  >
                    <Cpu size={11} />
                    <span>
                      {status.mode === 'native'
                        ? `Native ${status.version ?? 'sculta'}`
                        : status.mode === 'npx'
                          ? `npx sculta-3d (WASM)`
                          : tx('未检测到 Sculta', 'Sculta missing')}
                    </span>
                  </span>
                )}
              </h2>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-8)' }}>
            {glbAssets.length > 0 && (
              <SelectDropdown
                size="md"
                style={{ maxWidth: 230 }}
                value={activeGlbPath ?? ''}
                ariaLabel={tx('切换项目内已有 3D GLB 模型', 'Open existing project GLB')}
                onValueChange={(val) => {
                  const next = val || null;
                  setActiveGlbPath(next);
                  if (next) {
                    const matched = glbAssets.find((a) => a.relativePath === next);
                    if (matched) {
                      setModelName(matched.name.replace(/\.glb$/i, ''));
                    }
                  }
                }}
                options={[
                  {
                    value: '',
                    label: tx('已有 GLB 模型 ({0})', 'Project GLBs ({0})', [glbAssets.length]),
                  },
                  ...glbAssets.map((asset) => ({ value: asset.relativePath, label: asset.name })),
                ]}
              />
            )}
            <IconButton
              type="button"
              variant="ghost"
              size="md"
              onClick={closeModal}
              aria-label={tx('关闭', 'Close')}
              icon={<X size={16} aria-hidden="true" />}
            />
          </div>
        </div>

        {/* 2-Column Studio Body */}
        <div
          className="otv-modal-body"
          style={{
            display: 'grid',
            gridTemplateColumns: 'minmax(350px, 430px) minmax(0, 1fr)',
            gap: 'var(--od-space-16)',
            overflow: 'hidden',
            padding: 'var(--od-space-16)',
          }}
        >
          {/* Left Column: Presets + Sculta-Pipe Editor + Build Controls */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 'var(--od-space-10)',
              minHeight: 0,
              overflowY: 'auto',
              paddingRight: 'var(--od-space-2)',
            }}
          >
            {/* Preset Chips */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--od-space-6)' }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  fontSize: 'var(--od-text-xs)',
                  color: 'var(--otv-text-2)',
                  fontWeight: 600,
                }}
              >
                <span>{tx('短剧 / 漫剧一键 3D 预设', '1-Click 3D Scene Presets')}</span>
                <span className="otv-subtle" style={{ fontWeight: 400 }}>
                  Sculta-Pipe
                </span>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--od-space-6)' }}>
                {presets.map((preset) => {
                  const active = selectedPresetId === preset.id;
                  return (
                    <Button
                      key={preset.id}
                      type="button"
                      variant="plain"
                      className={`otv-pill ${active ? 'active' : ''}`}
                      style={{ height: 28, padding: '0 var(--od-space-10)', fontSize: 'var(--od-text-xs)' }}
                      onClick={() => handleSelectPreset(preset)}
                      title={preset.description}
                    >
                      <Sparkles size={11} aria-hidden="true" />
                      <span>{txLabel(preset)}</span>
                    </Button>
                  );
                })}
              </div>
            </div>

            {/* Name, Unit, Render View */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '1fr 68px 104px',
                gap: 'var(--od-space-8)',
              }}
            >
              <input
                type="text"
                className="otv-input"
                value={modelName}
                onChange={(e) => setModelName(e.target.value)}
                placeholder={tx('模型名称 (如 cyber-street)', 'Model name')}
              />
              <SelectDropdown
                size="md"
                style={{ width: '100%' }}
                value={unit}
                ariaLabel={tx('建模单位', 'Model unit')}
                onValueChange={(val) => setUnit(val as 'm' | 'mm')}
                options={[
                  { value: 'm', label: 'm' },
                  { value: 'mm', label: 'mm' },
                ]}
              />
              <SelectDropdown
                size="md"
                style={{ width: '100%' }}
                value={renderView}
                ariaLabel={tx('零 GPU 棚拍预览图视角', 'Studio render view')}
                onValueChange={(val) => setRenderView(val as StudioViewOption)}
                options={[
                  { value: 'quad', label: tx('4 视角 Quad', 'Quad (4-view)') },
                  { value: 'iso', label: tx('等轴 Iso', 'Iso') },
                  { value: 'front', label: tx('正面 Front', 'Front') },
                  { value: 'back', label: tx('背面 Back', 'Back', undefined, 'Back (camera angle)') },
                  { value: 'left', label: tx('左侧 Left', 'Left') },
                  { value: 'right', label: tx('右侧 Right', 'Right') },
                  { value: 'top', label: tx('俯视 Top', 'Top') },
                ]}
              />
            </div>

            {/* Code Editor */}
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                flex: '1 1 200px',
                minHeight: 190,
                gap: 'var(--od-space-6)',
              }}
            >
              <textarea
                className="otv-textarea"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                spellCheck={false}
                placeholder={`# Sculta-Pipe (Z-up, default m)\nbase = box(1.2, 0.8, 0.2, at=(0,0,0.1)) | mat("primary", color=(0.3,0.34,0.4))`}
                style={{
                  flex: '1 1 auto',
                  minHeight: 180,
                  resize: 'none',
                  fontFamily: 'var(--otv-font-mono)',
                  fontSize: 'var(--od-text-xs)',
                  lineHeight: 1.5,
                  whiteSpace: 'pre',
                  overflowWrap: 'normal',
                  overflowX: 'auto',
                }}
              />

              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 'var(--od-space-8)',
                }}
              >
                <label
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 'var(--od-space-6)',
                    fontSize: 'var(--od-text-xs)',
                    color: 'var(--otv-text-2)',
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={drawBlueprint}
                    onChange={(e) => setDrawBlueprint(e.target.checked)}
                  />
                  <span>{tx('同时导出三视图蓝图 SVG', 'Export 3-view SVG blueprint')}</span>
                </label>

                <Button
                  type="button"
                  variant="primary"
                  size="md"
                  disabled={building || !project || status?.mode === 'missing'}
                  icon={
                    building ? (
                      <Loader2 size={14} className="otv-spin" aria-hidden="true" />
                    ) : (
                      <Play size={13} aria-hidden="true" />
                    )
                  }
                  onClick={() => void handleBuild()}
                  data-testid="sculta-build-btn"
                >
                  <span>
                    {building
                      ? tx('正在生成 3D...', 'Building 3D...')
                      : tx('生成 3D 并预览', 'Build 3D')}
                  </span>
                </Button>
              </div>
            </div>

            {/* Build Error */}
            {buildError && (
              <div
                style={{
                  padding: 'var(--od-space-8) var(--od-space-10)',
                  borderRadius: 'var(--otv-radius-sm)',
                  background: 'var(--otv-danger-soft)',
                  color: 'var(--otv-danger)',
                  fontSize: 'var(--od-text-xs)',
                  lineHeight: 1.45,
                  wordBreak: 'break-word',
                }}
              >
                {buildError}
              </div>
            )}

            {/* Build Result & Studio Preview Thumbnail */}
            {lastResult && (
              <div
                className="otv-card"
                style={{
                  background: 'var(--otv-surface-2)',
                  border: '1px solid var(--otv-border-subtle)',
                  padding: 'var(--od-space-10)',
                  gap: 'var(--od-space-8)',
                  flexShrink: 0,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 'var(--od-space-8)',
                  }}
                >
                  <span className="otv-badge otv-badge-success">
                    <CheckCircle2 size={11} />
                    <span>{lastResult.durationMs}ms</span>
                  </span>
                  {lastResult.lintSummary && (
                    <span
                      className="otv-subtle"
                      style={{
                        fontSize: 'var(--od-text-xs)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                      title={lastResult.lintSummary}
                    >
                      {lastResult.lintSummary}
                    </span>
                  )}
                </div>

                {lastResult.previewAsset && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-10)' }}>
                    <img
                      src={api.getAssetFileUrl(lastResult.previewAsset.projectId, lastResult.previewAsset)}
                      alt={lastResult.previewAsset.name}
                      style={{
                        width: 72,
                        height: 72,
                        objectFit: 'cover',
                        borderRadius: 'var(--otv-radius-xs)',
                        border: '1px solid var(--otv-border)',
                        background: 'var(--od-inset)',
                        flexShrink: 0,
                      }}
                    />
                    <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 'var(--od-space-3)' }}>
                      <div
                        style={{
                          fontSize: 'var(--od-text-sm)',
                          fontWeight: 600,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {lastResult.glbAsset.name}
                      </div>
                      <div className="otv-muted" style={{ fontSize: 'var(--od-text-xs)' }}>
                        {tx('已保存到项目 assets/3d/ 并渲染棚拍预览图', 'Saved to assets/3d/ with studio preview PNG')}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Right Column: Live Interactive 3D Viewport + Camera & Lighting Controls + Canvas Actions */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 'var(--od-space-10)',
              minHeight: 0,
              minWidth: 0,
            }}
          >
            {/* Camera & Lighting Toolbar */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 'var(--od-space-6)',
              }}
            >
              {/* Camera Presets */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-4)', flexWrap: 'wrap' }}>
                {cameraButtons.map((cam) => (
                  <Button
                    key={cam.id}
                    type="button"
                    variant="plain"
                    className={`otv-pill ${activeCameraLabel === cam.id ? 'active' : ''}`}
                    style={{ height: 26, padding: '0 var(--od-space-8)', fontSize: 'var(--od-text-xs)' }}
                    onClick={() => triggerCameraPreset(cam.id)}
                    disabled={!activeGlbUrl}
                  >
                    {tx(`${cam.zh} ${cam.en}`, cam.en)}
                  </Button>
                ))}
              </div>

              {/* Lighting + Grid + Stats */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-5)', flexWrap: 'wrap' }}>
                {lightingButtons.map((lt) => (
                  <Button
                    key={lt.id}
                    type="button"
                    variant="plain"
                    className={`otv-pill ${lightingPreset === lt.id ? 'active' : ''}`}
                    style={{ height: 26, padding: '0 var(--od-space-8)', fontSize: 'var(--od-text-xs)' }}
                    onClick={() => setLightingPreset(lt.id)}
                  >
                    <Sun size={11} aria-hidden="true" />
                    <span>{tx(lt.zh, lt.en)}</span>
                  </Button>
                ))}
                <Button
                  type="button"
                  variant="plain"
                  className={`otv-pill ${showGrid ? 'active' : ''}`}
                  style={{ height: 26, padding: '0 var(--od-space-8)', fontSize: 'var(--od-text-xs)' }}
                  onClick={() => setShowGrid((v) => !v)}
                  title={tx('显示/隐藏地面网格', 'Toggle ground grid')}
                >
                  <Grid3x3 size={11} aria-hidden="true" />
                  <span>{tx('网格', 'Grid')}</span>
                </Button>
                {meshStats.triangles > 0 && (
                  <span className="otv-badge otv-badge-accent">
                    <Layers size={11} />
                    <span>
                      {meshStats.meshes}m · {meshStats.triangles.toLocaleString()} tris
                    </span>
                  </span>
                )}
              </div>
            </div>

            {/* Interactive Three.js GLB Viewport */}
            <div style={{ flex: '1 1 auto', minHeight: 0, position: 'relative' }}>
              <GlbViewport
                url={activeGlbUrl}
                lightingPreset={lightingPreset}
                showGrid={showGrid}
                onCaptureRef={captureRef}
                cameraPresetRef={cameraPresetRef}
                onLoadStats={setMeshStats}
              />
              {activeGlbUrl && (
                <div
                  style={{
                    position: 'absolute',
                    left: 10,
                    bottom: 10,
                    padding: 'var(--od-space-4) var(--od-space-8)',
                    borderRadius: 'var(--otv-radius-xs)',
                    background: 'var(--od-panel)',
                    color: 'var(--otv-text-2)',
                    fontSize: 'var(--od-text-xs)',
                    pointerEvents: 'none',
                  }}
                >
                  {tx('左键自由旋转机位 · 滚轮推拉景别 · 右键平移构图', 'Left-drag orbit · Scroll zoom · Right-drag pan')}
                </div>
              )}
            </div>

            {/* 3 Crisp 1-Click Canvas Actions */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 'var(--od-space-8)',
                paddingTop: 'var(--od-space-2)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-8)', flexWrap: 'wrap' }}>
                <Button
                  type="button"
                  variant="primary"
                  size="md"
                  disabled={!activeGlbUrl || capturing !== null}
                  icon={
                    capturing === 'image' ? (
                      <Loader2 size={13} className="otv-spin" aria-hidden="true" />
                    ) : (
                      <Camera size={13} aria-hidden="true" />
                    )
                  }
                  onClick={() => void handleCaptureToImageNode()}
                  data-testid="sculta-capture-image-btn"
                >
                  <span>
                    {tx('截取当前机位 → 图片节点', 'Capture Angle → Image')}
                  </span>
                </Button>

                <Button
                  type="button"
                  variant="secondary"
                  size="md"
                  style={{
                    background: 'var(--otv-cyan-soft)',
                    color: 'var(--otv-cyan)',
                  }}
                  disabled={!activeGlbUrl || capturing !== null}
                  icon={
                    capturing === 'video' ? (
                      <Loader2 size={13} className="otv-spin" aria-hidden="true" />
                    ) : (
                      <Film size={13} aria-hidden="true" />
                    )
                  }
                  onClick={() => void handleCaptureAndWireVideo()}
                  data-testid="sculta-capture-video-btn"
                >
                  <span>
                    {tx('截机位 + 连线生视频', 'Capture + Wire Video')}
                  </span>
                </Button>

                <Button
                  type="button"
                  variant="secondary"
                  size="md"
                  disabled={(!lastResult?.previewAsset && !activeGlbPath) || capturing !== null}
                  icon={
                    capturing === 'sheet' ? (
                      <Loader2 size={13} className="otv-spin" aria-hidden="true" />
                    ) : (
                      <ImageIcon size={13} aria-hidden="true" />
                    )
                  }
                  onClick={() => void handleAddStudioSheet()}
                  data-testid="sculta-add-sheet-btn"
                >
                  <span>
                    {tx('4 视角图加入画布', 'Add 4-View Sheet')}
                  </span>
                </Button>
              </div>

              <Button
                type="button"
                variant="ghost"
                size="md"
                onClick={closeModal}
              >
                {tx('完成返回画布', 'Done')}
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
