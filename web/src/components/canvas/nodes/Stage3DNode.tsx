import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { NodeProps } from '@xyflow/react';
import {
  Camera,
  Code2,
  Eye,
  EyeOff,
  Film,
  Grid3x3,
  Layers,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Sparkles,
  Sun,
  Trash2,
  UserPlus,
  Users,
  Video,
} from 'lucide-react';
import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { Slider } from 'open-design-ui/slider';
import type {
  AssetItem,
  AssetRef,
  CanvasNodeData,
  ScultaPreset,
  Stage3DActor,
  Stage3DCameraPin,
  Stage3DState,
} from '@shared/types';
import { api } from '@/api/client';
import {
  GlbViewport,
  type GlbCameraController,
  type GlbLightingPreset,
} from '@/components/canvas/GlbViewport';
import { SelectDropdown } from '@/components/common/SelectDropdown';
import { useAppStore } from '@/store/useAppStore';
import { NodeFrame } from './NodeFrame';
import { tx, txLabel } from '@/i18n/runtime';

const STAGE3D_STYLE_ID = 'otv-stage3d-node-styles';

function ensureStage3DStyles(): void {
  if (typeof document === 'undefined') return;
  if (document.getElementById(STAGE3D_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STAGE3D_STYLE_ID;
  style.textContent = `
.otv-stage3d-wrap > .otv-node.wide {
  width: 424px;
}
.otv-stage3d-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 7px 8px;
  border-radius: var(--otv-radius-sm);
  background: var(--otv-inset);
  border: 1px solid var(--otv-border-subtle);
}
.otv-stage3d-row {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}
.otv-stage3d-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 8px;
  border-radius: var(--otv-radius-pill);
  background: var(--otv-surface-2);
  color: var(--otv-text-2);
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
  flex-shrink: 0;
  border: 1px solid transparent;
  transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
}
.otv-stage3d-chip:hover:not(:disabled) {
  background: var(--otv-hover);
  color: var(--otv-text-1);
}
.otv-stage3d-chip.active {
  background: var(--otv-accent-soft);
  color: var(--otv-accent-text);
  border-color: var(--otv-accent);
}
.otv-stage3d-mini-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 24px;
  padding: 0 7px;
  border-radius: var(--otv-radius-xs);
  background: var(--otv-surface-2);
  color: var(--otv-text-2);
  font-size: 10.5px;
  font-weight: 500;
  white-space: nowrap;
  flex-shrink: 0;
  transition: background 120ms ease, color 120ms ease;
}
.otv-stage3d-mini-btn:hover:not(:disabled) {
  background: var(--otv-hover);
  color: var(--otv-text-1);
}
.otv-stage3d-mini-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.otv-stage3d-slider-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
}
.otv-stage3d-slider-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.otv-stage3d-slider-item input[type="range"] {
  width: 100%;
  height: 14px;
  margin: 0;
  accent-color: var(--otv-accent);
  cursor: pointer;
}
.otv-stage3d-hud {
  position: absolute;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 8px;
  border-radius: var(--otv-radius-pill);
  background: rgba(11, 12, 18, 0.78);
  border: 1px solid rgba(255, 255, 255, 0.12);
  color: #f4f4f6;
  font-size: 10.5px;
  font-weight: 500;
  pointer-events: none;
  z-index: 3;
}
.otv-stage3d-actions {
  display: grid;
  grid-template-columns: auto 1fr 1.15fr;
  gap: 6px;
}
.otv-stage3d-cam-bar {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}
.otv-stage3d-cam-scroll {
  display: flex;
  align-items: center;
  gap: 5px;
  flex: 1;
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: none;
}
.otv-stage3d-cam-scroll::-webkit-scrollbar {
  display: none;
}
.otv-stage3d-tabs {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 4px;
  padding: 2px;
  border-radius: var(--otv-radius-sm);
  background: var(--otv-inset);
  border: 1px solid var(--otv-border-subtle);
}
.otv-stage3d-tab {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 24px;
  padding: 0 6px;
  border-radius: var(--otv-radius-xs);
  background: transparent;
  color: var(--otv-text-3);
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
  transition: background 120ms ease, color 120ms ease;
}
.otv-stage3d-tab:hover {
  color: var(--otv-text-1);
  background: var(--otv-hover);
}
.otv-stage3d-tab.active {
  background: var(--otv-surface-2);
  color: var(--otv-text-1);
  font-weight: 600;
}
.otv-stage3d-action-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 30px;
  padding: 0 8px;
  border-radius: var(--otv-radius-sm);
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  transition: background 120ms ease, opacity 120ms ease;
}
.otv-stage3d-action-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
`;
  document.head.appendChild(style);
}

const PRESET_SHORT_LABELS: Record<string, { zh: string; en: string }> = {
  'cyber-street-lamp': { zh: '赛博路灯', en: 'Cyber Lamp' },
  'tang-pavilion-base': { zh: '古风亭台', en: 'Tang Pavilion' },
  'scifi-airlock-door': { zh: '科幻舱门', en: 'Sci-Fi Airlock' },
  'interior-stage-room': { zh: '室内分镜房', en: 'Interior Room' },
  'hero-prop-pedestal': { zh: '悬疑道具台', en: 'Prop Pedestal' },
};

const ACTOR_COLORS = [
  '#22d3ee',
  '#fb7185',
  '#f5b942',
  '#a78bfa',
  '#34d399',
  '#fb923c',
];

const LIGHTING_ORDER: GlbLightingPreset[] = ['studio', 'cyber', 'golden'];

const LIGHTING_LABELS: Record<GlbLightingPreset, { zh: string; en: string }> = {
  studio: { zh: '棚拍', en: 'Studio' },
  cyber: { zh: '赛博', en: 'Cyber' },
  golden: { zh: '落日', en: 'Golden' },
};

let cachedPresetsPromise: Promise<ScultaPreset[]> | null = null;
function loadScultaPresetsOnce(): Promise<ScultaPreset[]> {
  if (!cachedPresetsPromise) {
    cachedPresetsPromise = api.listScultaPresets().catch(() => []);
  }
  return cachedPresetsPromise;
}

function makeDefaultCameras(isZh: boolean): Stage3DCameraPin[] {
  return [
    {
      id: 'cam-1',
      label: tx('Cam 1 全景', 'Cam 1 Wide'),
      position: [3.8, 2.4, 4.2],
      target: [0, 1.0, 0],
      fov: 45,
    },
    {
      id: 'cam-2',
      label: tx('Cam 2 过肩', 'Cam 2 OTS'),
      position: [-1.8, 1.65, 2.2],
      target: [0.6, 1.25, -0.3],
      fov: 40,
    },
    {
      id: 'cam-3',
      label: tx('Cam 3 低仰拍', 'Cam 3 Low'),
      position: [1.6, 0.55, 2.6],
      target: [0, 1.6, 0],
      fov: 42,
    },
    {
      id: 'cam-4',
      label: tx('Cam 4 俯拍', 'Cam 4 Top'),
      position: [0.2, 5.2, 1.8],
      target: [0, 0.5, 0],
      fov: 48,
    },
  ];
}

function makeDefaultActors(isZh: boolean): Stage3DActor[] {
  return [
    {
      id: 'actor-a',
      label: tx('主角 A', 'Hero A'),
      color: '#22d3ee',
      position: [-0.8, 0, 0.3],
      rotationY: 0.4,
      height: 1.72,
    },
    {
      id: 'actor-b',
      label: tx('角色 B', 'Actor B'),
      color: '#fb7185',
      position: [0.8, 0, -0.3],
      rotationY: -2.6,
      height: 1.7,
    },
  ];
}

function resolveStageState(raw: Stage3DState | undefined, isZh: boolean): Stage3DState {
  const cameras =
    raw?.cameras && raw.cameras.length > 0 ? raw.cameras : makeDefaultCameras(isZh);
  const actors =
    raw?.actors && raw.actors.length > 0 ? raw.actors : makeDefaultActors(isZh);
  const activeCameraId =
    raw?.activeCameraId && cameras.some((c) => c.id === raw.activeCameraId)
      ? raw.activeCameraId
      : cameras[0]?.id;
  const startCameraId =
    raw?.startCameraId && cameras.some((c) => c.id === raw.startCameraId)
      ? raw.startCameraId
      : cameras[0]?.id;
  const endCameraId =
    raw?.endCameraId && cameras.some((c) => c.id === raw.endCameraId)
      ? raw.endCameraId
      : (cameras[1]?.id ?? cameras[0]?.id);

  return {
    glbRelativePath: raw?.glbRelativePath,
    presetId: raw?.presetId ?? 'interior-stage-room',
    lightingPreset: raw?.lightingPreset ?? 'studio',
    showGrid: raw?.showGrid ?? true,
    activeCameraId,
    startCameraId,
    endCameraId,
    cameras,
    actors,
  };
}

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

function nextAnimationFrame(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });
}

function radToDeg(rad: number): number {
  let deg = Math.round((rad * 180) / Math.PI);
  while (deg > 180) deg -= 360;
  while (deg < -180) deg += 360;
  return deg;
}

function degToRad(deg: number): number {
  return Math.round(((deg * Math.PI) / 180) * 1000) / 1000;
}

type FormationId = 'dialogue' | 'chase' | 'standoff';

function applyFormation(actors: Stage3DActor[], formation: FormationId): Stage3DActor[] {
  const templates: Record<
    FormationId,
    Array<{ position: [number, number, number]; rotationY: number }>
  > = {
    dialogue: [
      { position: [-0.8, 0, 0.3], rotationY: 0.4 },
      { position: [0.8, 0, -0.3], rotationY: -2.6 },
    ],
    chase: [
      { position: [-1.2, 0, 0.55], rotationY: 0.35 },
      { position: [0.95, 0, -0.35], rotationY: 0.35 },
    ],
    standoff: [
      { position: [-1.5, 0, 0], rotationY: 0 },
      { position: [1.5, 0, 0], rotationY: Math.PI },
    ],
  };

  const slots = templates[formation];
  return actors.map((actor, idx) => {
    if (idx < slots.length) {
      return {
        ...actor,
        position: [...slots[idx].position] as [number, number, number],
        rotationY: slots[idx].rotationY,
      };
    }
    const extraOffset = idx - slots.length + 1;
    return {
      ...actor,
      position: [0, 0, -1.2 - extraOffset * 0.7] as [number, number, number],
      rotationY: -Math.PI / 2,
    };
  });
}

export const Stage3DNode: React.FC<NodeProps> = ({ id, data, selected }) => {
  const nodeData = data as CanvasNodeData;
  const locale = useAppStore((s) => s.locale);
  const project = useAppStore((s) => s.getActiveProject());
  const activeCanvasId = useAppStore((s) => s.activeCanvasId);
  const projectAssets = useAppStore((s) => s.projectAssets);
  const updateNode = useAppStore((s) => s.updateNode);
  const addNode = useAppStore((s) => s.addNode);
  const connectNodes = useAppStore((s) => s.connectNodes);
  const refreshProjectAssets = useAppStore((s) => s.refreshProjectAssets);
  const openModal = useAppStore((s) => s.openModal);
  const pushToast = useAppStore((s) => s.pushToast);

  const isZh = locale === 'zh-CN';

  useEffect(() => {
    ensureStage3DStyles();
  }, []);

  const stage = useMemo(
    () => resolveStageState(nodeData.stage3d, isZh),
    [nodeData.stage3d, isZh, locale],
  );

  const [presets, setPresets] = useState<ScultaPreset[]>([]);
  const [selectedPresetId, setSelectedPresetId] = useState<string>(
    stage.presetId || 'interior-stage-room',
  );
  const [selectedActorId, setSelectedActorId] = useState<string>(
    stage.actors[0]?.id ?? 'actor-a',
  );
  const [actorsVisible, setActorsVisible] = useState(true);
  const [activeDrawer, setActiveDrawer] = useState<'cameras' | 'actors' | 'move' | null>(null);
  const [building, setBuilding] = useState(false);
  const [syncingCams, setSyncingCams] = useState(false);
  const [playingMove, setPlayingMove] = useState(false);
  const [recordingMove, setRecordingMove] = useState(false);
  const [buildingVideo, setBuildingVideo] = useState(false);
  const [meshStats, setMeshStats] = useState<{ meshes: number; triangles: number }>({
    meshes: 0,
    triangles: 0,
  });

  const captureRef = useRef<(() => Promise<Blob | null>) | null>(null);
  const cameraControlRef = useRef<GlbCameraController | null>(null);
  const mountedCameraRef = useRef(false);
  const busyCameraRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    void loadScultaPresetsOnce().then((list) => {
      if (!cancelled && list.length > 0) {
        setPresets(list);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Keep selectedPresetId synced if stage3d.presetId changes externally (e.g. MCP SSE)
  useEffect(() => {
    if (stage.presetId) {
      setSelectedPresetId(stage.presetId);
    }
  }, [stage.presetId]);

  // Keep selectedActorId valid
  useEffect(() => {
    if (stage.actors.length > 0 && !stage.actors.some((a) => a.id === selectedActorId)) {
      setSelectedActorId(stage.actors[0].id);
    }
  }, [stage.actors, selectedActorId]);

  const activeGlbUrl = useMemo(() => {
    if (!project || !stage.glbRelativePath) return null;
    const assets = projectAssets[project.id] ?? [];
    const matched = assets.find((a) => a.relativePath === stage.glbRelativePath);
    return api.getAssetFileUrl(project.id, matched ?? stage.glbRelativePath);
  }, [project, stage.glbRelativePath, projectAssets]);

  const activeCamera = useMemo(
    () =>
      stage.cameras.find((c) => c.id === stage.activeCameraId) ?? stage.cameras[0],
    [stage.cameras, stage.activeCameraId],
  );

  const startCamera = useMemo(
    () =>
      stage.cameras.find((c) => c.id === stage.startCameraId) ?? stage.cameras[0],
    [stage.cameras, stage.startCameraId],
  );

  const endCamera = useMemo(
    () =>
      stage.cameras.find((c) => c.id === stage.endCameraId) ??
      stage.cameras[1] ??
      stage.cameras[0],
    [stage.cameras, stage.endCameraId],
  );

  const selectedActor = useMemo(
    () => stage.actors.find((a) => a.id === selectedActorId) ?? stage.actors[0],
    [stage.actors, selectedActorId],
  );

  const activeCamSignature = activeCamera
    ? `${activeCamera.id}|${activeCamera.position.join(',')}|${activeCamera.target.join(',')}|${activeCamera.fov ?? 45}`
    : '';

  // Glide live 3D camera whenever activeCameraId or its pose updates (including external MCP SSE updates!)
  useEffect(() => {
    if (!activeCamera || !cameraControlRef.current || busyCameraRef.current) return;
    const animate = mountedCameraRef.current;
    mountedCameraRef.current = true;
    cameraControlRef.current.setPose(
      {
        position: activeCamera.position,
        target: activeCamera.target,
        fov: activeCamera.fov,
      },
      animate,
    );
  }, [activeCamSignature]);

  const patchStage = (
    patch: Partial<Stage3DState>,
    extraData?: Partial<CanvasNodeData>,
  ) => {
    const next: Stage3DState = {
      ...stage,
      ...patch,
    };
    updateNode(id, { ...(extraData ?? {}), stage3d: next });
  };

  const handleBuildPreset = async () => {
    if (!project) {
      pushToast(tx('请先打开一个项目', 'Open a project first'), 'warning');
      return;
    }
    const list = presets.length > 0 ? presets : await loadScultaPresetsOnce();
    if (list.length > 0 && presets.length === 0) {
      setPresets(list);
    }
    const preset = list.find((p) => p.id === selectedPresetId) ?? list[0];
    if (!preset) {
      pushToast(
        tx('无法加载 Sculta 预设，请打开 3D 工作室检查', 'Sculta presets unavailable'),
        'error',
      );
      return;
    }

    setBuilding(true);
    try {
      const result = await api.buildSculta3d(project.id, {
        name: preset.id,
        code: preset.code,
        unit: preset.unit ?? 'm',
        views: 'quad',
        strict: true,
        canvasId: activeCanvasId ?? undefined,
      });
      patchStage(
        {
          presetId: preset.id,
          glbRelativePath: result.glbAsset.relativePath,
        },
        { status: 'completed' },
      );
      await refreshProjectAssets(project.id);
      pushToast(
        tx('3D 白模已加载：{2}（{1}ms）', 'Loaded 3D set: {0} ({1}ms)', [txLabel(preset), result.durationMs, preset.name]),
        'success',
      );
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBuilding(false);
    }
  };

  const handleCycleLighting = () => {
    const current = stage.lightingPreset ?? 'studio';
    const idx = LIGHTING_ORDER.indexOf(current);
    const next = LIGHTING_ORDER[(idx + 1) % LIGHTING_ORDER.length];
    patchStage({ lightingPreset: next });
  };

  const handleSelectCamera = (pin: Stage3DCameraPin) => {
    patchStage({ activeCameraId: pin.id });
    cameraControlRef.current?.setPose(
      {
        position: pin.position,
        target: pin.target,
        fov: pin.fov,
      },
      true,
    );
  };

  const handleSaveCurrentCamera = () => {
    const pose = cameraControlRef.current?.getPose();
    if (!pose) return;
    const nextIndex = stage.cameras.length + 1;
    const newPin: Stage3DCameraPin = {
      id: `cam-${Date.now().toString(36)}`,
      label: tx('Cam {0} 机位', 'Cam {0}', [nextIndex]),
      position: pose.position,
      target: pose.target,
      fov: pose.fov,
    };
    patchStage({
      cameras: [...stage.cameras, newPin],
      activeCameraId: newPin.id,
    });
    pushToast(
      tx('已保存新机位：{0}', 'Saved camera pin: {0}', [newPin.label]),
      'success',
    );
  };

  const handleUpdateActiveCamera = () => {
    if (!activeCamera) return;
    const pose = cameraControlRef.current?.getPose();
    if (!pose) return;
    const nextCameras = stage.cameras.map((c) =>
      c.id === activeCamera.id
        ? {
            ...c,
            position: pose.position,
            target: pose.target,
            fov: pose.fov,
          }
        : c,
    );
    patchStage({ cameras: nextCameras });
    pushToast(
      tx('已更新「{0}」机位视角', 'Updated {0} pose', [activeCamera.label]),
      'info',
    );
  };

  const handleDeleteActiveCamera = () => {
    if (!activeCamera || stage.cameras.length <= 2) return;
    const remaining = stage.cameras.filter((c) => c.id !== activeCamera.id);
    patchStage({
      cameras: remaining,
      activeCameraId: remaining[0].id,
      startCameraId:
        stage.startCameraId === activeCamera.id ? remaining[0].id : stage.startCameraId,
      endCameraId:
        stage.endCameraId === activeCamera.id
          ? (remaining[1]?.id ?? remaining[0].id)
          : stage.endCameraId,
    });
  };

  const handleUpdateSelectedActor = (patch: Partial<Stage3DActor>) => {
    if (!selectedActor) return;
    const nextActors = stage.actors.map((a) =>
      a.id === selectedActor.id ? { ...a, ...patch } : a,
    );
    patchStage({ actors: nextActors });
  };

  const handleAddActor = () => {
    if (stage.actors.length >= 6) {
      pushToast(tx('最多支持 6 名站位角色', 'Maximum 6 blocking actors'), 'info');
      return;
    }
    const idx = stage.actors.length;
    const letter = String.fromCharCode(65 + idx);
    const newActor: Stage3DActor = {
      id: `actor-${Date.now().toString(36)}`,
      label: tx('角色 {0}', 'Actor {0}', [letter]),
      color: ACTOR_COLORS[idx % ACTOR_COLORS.length],
      position: [((idx % 3) - 1) * 1.1, 0, -0.9 - Math.floor(idx / 3) * 0.8],
      rotationY: -Math.PI / 2,
      height: 1.7,
    };
    patchStage({ actors: [...stage.actors, newActor] });
    setSelectedActorId(newActor.id);
    setActorsVisible(true);
  };

  const handleDeleteSelectedActor = () => {
    if (!selectedActor || stage.actors.length <= 1) return;
    const remaining = stage.actors.filter((a) => a.id !== selectedActor.id);
    patchStage({ actors: remaining });
    setSelectedActorId(remaining[0].id);
  };

  const handleApplyFormation = (formation: FormationId) => {
    setActorsVisible(true);
    patchStage({ actors: applyFormation(stage.actors, formation) });
  };

  const capturePinPng = async (
    pin: Stage3DCameraPin,
    role: AssetRef['role'],
  ): Promise<AssetItem> => {
    if (!project) {
      throw new Error(tx('请先打开一个项目', 'Open a project first'));
    }
    if (!cameraControlRef.current || !captureRef.current) {
      throw new Error(tx('3D 视口尚未就绪', '3D viewport is not ready'));
    }
    cameraControlRef.current.setPose(
      {
        position: pin.position,
        target: pin.target,
        fov: pin.fov,
      },
      false,
    );
    await nextAnimationFrame();
    const blob = await captureRef.current();
    if (!blob) {
      throw new Error(tx('无法截取 3D 视口画面', 'Failed to capture 3D viewport'));
    }
    const stem = (stage.presetId || 'stage3d').replace(/[^a-zA-Z0-9_-]/g, '-');
    const pinSlug = pin.id.replace(/[^a-zA-Z0-9_-]/g, '-');
    const file = new File(
      [blob],
      `${stem}-${pinSlug}-${stage.lightingPreset ?? 'studio'}.png`,
      { type: 'image/png' },
    );
    return api.uploadAsset(project.id, file, {
      category: 'scene',
      role,
    });
  };

  const getStageNodePosition = () => {
    const canvas = useAppStore.getState().getActiveCanvas();
    const self = canvas?.nodes.find((n) => n.id === id);
    return self?.position ?? { x: 140, y: 120 };
  };

  // Action 1: Sync ALL saved cameras -> connected ImageNodes (create or update in-place!)
  const handleSyncAllCameras = async () => {
    if (!project) {
      pushToast(tx('请先打开一个项目', 'Open a project first'), 'warning');
      return;
    }
    if (syncingCams || buildingVideo || playingMove) return;
    if (!cameraControlRef.current || !captureRef.current) return;

    const savedLivePose = cameraControlRef.current.getPose();
    setSyncingCams(true);
    busyCameraRef.current = true;

    try {
      const originPos = getStageNodePosition();
      const updatedCameras: Stage3DCameraPin[] = [];
      let createdCount = 0;
      let updatedCount = 0;
      const actorSummary = actorsVisible
        ? stage.actors.map((a) => a.label).join('、')
        : '';

      for (let i = 0; i < stage.cameras.length; i += 1) {
        const pin = stage.cameras[i];
        const uploaded = await capturePinPng(pin, 'reference');
        const assetRef = toAssetRef(uploaded);

        const promptText = tx('严格保持 3D 片场「{0}」机位构图、空间透视与人物站位{2}，精绘为电影级质感分镜画面', 'Preserve exact 3D stage "{0}" camera framing, spatial geometry and actor blocking{1}, render as cinematic film keyframe', [pin.label, actorSummary ? ` (${actorSummary})` : '', actorSummary ? `（${actorSummary}）` : '']);

        const activeCanvas = useAppStore.getState().getActiveCanvas();
        const existingLinked =
          pin.linkedNodeId &&
          activeCanvas?.nodes.some((n) => n.id === pin.linkedNodeId)
            ? pin.linkedNodeId
            : undefined;

        let linkedNodeId = existingLinked;
        if (existingLinked) {
          updateNode(existingLinked, {
            label: `${pin.label} · 3D`,
            status: 'completed',
            inputAssets: [assetRef],
            outputAssets: [assetRef],
            prompt: promptText,
          });
          updatedCount += 1;
        } else {
          const created = addNode('image', {
            connectFromId: id,
            position: {
              x: originPos.x + 480,
              y: originPos.y + i * 255,
            },
            data: {
              label: `${pin.label} · 3D`,
              status: 'completed',
              mode: 'image-to-image',
              inputAssets: [assetRef],
              outputAssets: [assetRef],
              prompt: promptText,
            },
          });
          linkedNodeId = created?.id;
          createdCount += 1;
        }

        updatedCameras.push({
          ...pin,
          linkedNodeId,
          lastCaptureUrl: undefined,
          lastCapturePath: uploaded.relativePath,
        });
      }

      patchStage({ cameras: updatedCameras }, { status: 'completed' });
      await refreshProjectAssets(project.id);

      pushToast(
        tx('已同步 {0} 个机位到画布（新建 {1} / 刷新 {2}）', 'Synced {0} cameras to canvas ({1} new, {2} updated)', [updatedCameras.length, createdCount, updatedCount]),
        'success',
      );
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      cameraControlRef.current?.setPose(savedLivePose, false);
      busyCameraRef.current = false;
      setSyncingCams(false);
    }
  };

  // Action 2: Live A -> B camera animatic preview directly inside the node
  const handlePreviewMove = async () => {
    if (!cameraControlRef.current || !startCamera || !endCamera) return;
    if (playingMove || syncingCams || buildingVideo) return;

    setPlayingMove(true);
    busyCameraRef.current = true;
    try {
      await cameraControlRef.current.playTransition(
        {
          position: startCamera.position,
          target: startCamera.target,
          fov: startCamera.fov,
        },
        {
          position: endCamera.position,
          target: endCamera.target,
          fov: endCamera.fov,
        },
        1800,
      );
      patchStage({ activeCameraId: endCamera.id });
    } finally {
      busyCameraRef.current = false;
      setPlayingMove(false);
    }
  };

  // Action 2b: Record live A -> B 3D camera blocking video (WebM -> MP4) and attach connected VideoNode
  const handleRecordMove = async () => {
    if (!project) {
      pushToast(tx('请先打开一个项目', 'Open a project first'), 'warning');
      return;
    }
    if (!cameraControlRef.current || !startCamera || !endCamera) return;
    if (recordingMove || playingMove || syncingCams || buildingVideo) return;

    const savedLivePose = cameraControlRef.current.getPose();
    setRecordingMove(true);
    busyCameraRef.current = true;
    try {
      const recorded = await cameraControlRef.current.recordTransition(
        {
          position: startCamera.position,
          target: startCamera.target,
          fov: startCamera.fov,
        },
        {
          position: endCamera.position,
          target: endCamera.target,
          fov: endCamera.fov,
        },
        2800,
      );
      if (!recorded) {
        pushToast(
          tx('当前浏览器不支持 Canvas 视频录制', 'Canvas video recording is unavailable in this browser'),
          'error',
        );
        return;
      }
      const isMp4 = recorded.mimeType.includes('mp4');
      const ext = isMp4 ? 'mp4' : 'webm';
      const file = new File(
        [recorded.blob],
        `stage3d-move-${Date.now()}.${ext}`,
        { type: recorded.mimeType || `video/${ext}` },
      );
      const asset = await api.uploadAsset(project.id, file, {
        category: 'video',
        role: 'reference',
        // Always normalize through FFmpeg to >=1280px 24fps CFR yuv420p H.264 so V2V models accept it directly.
        transcodeToMp4: true,
      });

      const videoRef: AssetRef = {
        id: asset.id,
        kind: 'video',
        category: 'video',
        role: 'reference',
        relativePath: asset.relativePath,
        url: asset.url,
        name: asset.name,
        mimeType: asset.mimeType,
        createdAt: asset.createdAt || new Date().toISOString(),
      };

      const originPos = getStageNodePosition();
      const blockingNode = addNode('video', {
        connectFromId: id,
        position: { x: originPos.x + 480, y: originPos.y + 40 },
        data: {
          label: tx('3D 运镜白模 · {0} → {1}', '3D Blocking Move · {0} → {1}', [startCamera.label, endCamera.label]),
          status: 'completed',
          aspectRatio: '16:9',
          durationSec: 3,
          outputAssets: [videoRef],
          prompt: tx('3D 白模实拍运镜参考：{0} → {1}', '3D blocking camera move reference: {0} -> {1}', [startCamera.label, endCamera.label]),
        },
      });
      addNode('video', {
        connectFromId: blockingNode?.id ?? id,
        position: { x: originPos.x + 920, y: originPos.y + 40 },
        data: {
          label: tx('AI 白模视频重绘 · {0} → {1}', 'AI V2V Restyle · {0} → {1}', [startCamera.label, endCamera.label]),
          model: 'opendesign:happywan',
          mode: 'video-to-video',
          aspectRatio: '16:9',
          resolution: '720p',
          durationSec: 5,
          prompt: tx('严格跟随上游 3D 白模参考视频的镜头推轨与空间构图，将其重绘为电影级写实质感画面，保留场景建筑结构与人物相对站位，光影自然流动，24fps 电影胶片感', 'Follow the exact camera trajectory and spatial framing of the upstream 3D whitebox reference video. Restyle into photorealistic cinema lighting and rich textures while preserving exact geometry and blocking, 24fps film look.'),
        },
      });
      await refreshProjectAssets(project.id);
      pushToast(
        tx('已录制 3D 运镜白模并自动连线「AI 白模视频重绘 (HappyWan V2V)」，可再连风格参考图或直接点击生成', 'Recorded 3D blocking move and auto-wired AI V2V Restyle (HappyWan) node — click Generate to restyle'),
        'success',
      );
    } catch (err) {
      pushToast(
        err instanceof Error
          ? err.message
          : tx('录制 3D 运镜白模失败', 'Failed to record 3D camera move'),
        'error',
      );
    } finally {
      cameraControlRef.current?.setPose(savedLivePose, false);
      busyCameraRef.current = false;
      setRecordingMove(false);
    }
  };

  // Action 3: Capture Start A + End B -> wire Start ImageNode + End ImageNode -> First-Last-Frame VideoNode
  const handleFirstLastToVideo = async () => {
    if (!project) {
      pushToast(tx('请先打开一个项目', 'Open a project first'), 'warning');
      return;
    }
    if (!startCamera || !endCamera || !cameraControlRef.current || !captureRef.current) {
      return;
    }
    if (buildingVideo || syncingCams || playingMove) return;

    const savedLivePose = cameraControlRef.current.getPose();
    setBuildingVideo(true);
    busyCameraRef.current = true;

    try {
      const originPos = getStageNodePosition();
      const startAsset = await capturePinPng(startCamera, 'first_frame');
      const endAsset = await capturePinPng(endCamera, 'end_frame');
      const startRef = toAssetRef(startAsset);
      const endRef = toAssetRef(endAsset);

      const startNode = addNode('image', {
        connectFromId: id,
        position: { x: originPos.x + 480, y: originPos.y },
        data: {
          label: tx('首帧 A · {0}', 'Start A · {0}', [startCamera.label]),
          status: 'completed',
          mode: 'image-to-image',
          inputAssets: [startRef],
          outputAssets: [startRef],
          prompt: tx('3D 片场起幅关键帧（{0}），锁定空间透视与人物站位，电影质感渲染', '3D stage start keyframe ({0}), locked spatial perspective and blocking', [startCamera.label]),
        },
      });

      const endNode = addNode('image', {
        connectFromId: id,
        position: { x: originPos.x + 480, y: originPos.y + 265 },
        data: {
          label: tx('尾帧 B · {0}', 'End B · {0}', [endCamera.label]),
          status: 'completed',
          mode: 'image-to-image',
          inputAssets: [endRef],
          outputAssets: [endRef],
          prompt: tx('3D 片场落幅关键帧（{0}），与首帧同一 3D 空间连续机位', '3D stage end keyframe ({0}), spatially consistent with start frame', [endCamera.label]),
        },
      });

      const videoNode = addNode('video', {
        connectFromId: startNode?.id,
        position: { x: originPos.x + 830, y: originPos.y + 120 },
        data: {
          label: tx('3D 运镜视频 · {0} → {1}', '3D Move Video · {0} → {1}', [startCamera.label, endCamera.label]),
          mode: 'first-last-frame',
          model: 'black-forest-labs/flux-3/first-last-frame-to-video',
          durationSec: 5,
          inputAssets: [startRef, endRef],
          prompt: tx('电影感一镜到底运镜：从「{0}」平滑过渡到「{1}」，严格保持 3D 场景建筑结构、空间景深与人物相对站位一致，光影自然流动', 'Smooth cinematic single-take camera move from "{0}" to "{1}", strictly preserving 3D spatial geometry, depth, and actor blocking', [startCamera.label, endCamera.label]),
        },
      });

      if (endNode && videoNode) {
        connectNodes(endNode.id, videoNode.id);
      }

      const nextCameras = stage.cameras.map((c) => {
        if (c.id === startCamera.id) {
          return {
            ...c,
            lastCaptureUrl: undefined,
            lastCapturePath: startAsset.relativePath,
          };
        }
        if (c.id === endCamera.id) {
          return {
            ...c,
            lastCaptureUrl: undefined,
            lastCapturePath: endAsset.relativePath,
          };
        }
        return c;
      });
      patchStage({ cameras: nextCameras }, { status: 'completed' });
      await refreshProjectAssets(project.id);

      pushToast(
        tx('已生成「首帧 A + 尾帧 B → 首尾帧视频节点」连线（可直接运行 FLUX-3 / H3 / HappyWan）', 'Wired Start A + End B ImageNodes -> First-Last-Frame VideoNode'),
        'success',
      );
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      cameraControlRef.current?.setPose(savedLivePose, false);
      busyCameraRef.current = false;
      setBuildingVideo(false);
    }
  };

  const presetOptions = useMemo(() => {
    if (presets.length > 0) {
      return presets.map((p) => ({
        id: p.id,
        label: PRESET_SHORT_LABELS[p.id]
          ? tx(PRESET_SHORT_LABELS[p.id].zh, PRESET_SHORT_LABELS[p.id].en)
          : txLabel(p),
      }));
    }
    return Object.entries(PRESET_SHORT_LABELS).map(([pid, labels]) => ({
      id: pid,
      label: tx(labels.zh, labels.en),
    }));
  }, [presets, locale]);

  const activeCanvasNodes = useAppStore((s) => s.getActiveCanvas()?.nodes);
  const existingNodeIds = useMemo(
    () => new Set((activeCanvasNodes ?? []).map((n) => n.id)),
    [activeCanvasNodes],
  );

  const currentLighting = stage.lightingPreset ?? 'studio';
  const busyAny = building || syncingCams || playingMove || recordingMove || buildingVideo;

  return (
    <div className="otv-stage3d-wrap">
      <NodeFrame id={id} nodeType="stage3d" data={nodeData} selected={selected} wide>
        {/* Top Bar: Sculta Preset + Build 3D + Lighting Cycle + Full Sculta Studio */}
        <div className="otv-stage3d-row nodrag nopan nowheel">
          <SelectDropdown
            size="xs"
            style={{ flex: '1 1 0', minWidth: 0 }}
            value={selectedPresetId}
            ariaLabel={tx('选择 Sculta 3D 场景白模预设', 'Select Sculta 3D preset')}
            onValueChange={(val) => {
              setSelectedPresetId(val);
              patchStage({ presetId: val });
            }}
            options={presetOptions.map((opt) => ({ value: opt.id, label: opt.label }))}
          />

          <Button
            type="button"
            variant="primary"
            size="xs"
            disabled={building || !project}
            icon={
              building ? (
                <Loader2 size={12} className="otv-spin" aria-hidden="true" />
              ) : (
                <Sparkles size={12} aria-hidden="true" />
              )
            }
            onClick={() => void handleBuildPreset()}
            title={tx('零 GPU 一键生成并加载 3D 场景白模', 'Build & load Sculta 3D set')}
          >
            <span>{building ? (tx('生成中', 'Building')) : tx('生成白模', 'Build 3D')}</span>
          </Button>

          <Button
            type="button"
            variant="secondary"
            size="xs"
            icon={<Sun size={12} aria-hidden="true" />}
            onClick={handleCycleLighting}
            title={
              tx('切换片场布光（当前：{1}）', 'Cycle lighting ({0})', [LIGHTING_LABELS[currentLighting].en, LIGHTING_LABELS[currentLighting].zh])
            }
          >
            <span>{tx(LIGHTING_LABELS[currentLighting].zh, LIGHTING_LABELS[currentLighting].en)}</span>
          </Button>

          <IconButton
            type="button"
            variant="secondary"
            size="xs"
            onClick={() => openModal('sculta-3d', stage.glbRelativePath)}
            title={tx('打开 Sculta 3D 代码工作室编辑模型', 'Open Sculta 3D Code Studio')}
            aria-label={tx('打开 Sculta 3D 工作室', 'Open Sculta Studio')}
            icon={<Code2 size={13} aria-hidden="true" />}
          />
        </div>

        {/* Live 3D Director Stage Viewport */}
        <div
          className="nodrag nopan nowheel"
          onPointerDown={(e) => e.stopPropagation()}
          onWheel={(e) => e.stopPropagation()}
          style={{ position: 'relative' }}
        >
          <GlbViewport
            url={activeGlbUrl}
            lightingPreset={currentLighting}
            showGrid={stage.showGrid !== false}
            actors={actorsVisible ? stage.actors : []}
            height={220}
            compact
            autoFrameOnLoad={false}
            onCaptureRef={captureRef}
            cameraControlRef={cameraControlRef}
            onLoadStats={setMeshStats}
          />

          {/* Top-left Active Camera / Playback HUD */}
          <div className="otv-stage3d-hud" style={{ top: 8, left: 8 }}>
            <span
              style={{
                width: 6,
                height: 6,
                borderRadius: 'var(--r5)',
                background: playingMove ? 'var(--otv-cyan)' : 'var(--otv-success)',
              }}
            />
            <span>
              {playingMove
                ? tx('运镜预演 {0} → {1}', 'Move {0} → {1}', [startCamera?.label ?? 'A', endCamera?.label ?? 'B'])
                : activeCamera?.label ?? 'Cam 1'}
            </span>
          </div>

          {/* Top-right Scene Status & Grid Toggle */}
          <div
            style={{
              position: 'absolute',
              top: 8,
              right: 8,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 'var(--od-space-4)',
              zIndex: 3,
            }}
          >
            <span
              className="otv-stage3d-hud"
              style={{ position: 'static', color: 'var(--otv-accent-text)' }}
            >
              {stage.glbRelativePath && meshStats.meshes > 0
                ? `${meshStats.meshes}m · ${meshStats.triangles.toLocaleString()}Δ`
                : tx('3D 走位舞台', 'Blocking Stage')}
            </span>
            <IconButton
              type="button"
              variant="plain"
              size="sm"
              onClick={() => patchStage({ showGrid: stage.showGrid === false })}
              title={tx('显示/隐藏地格', 'Toggle ground grid')}
              aria-label={tx('显示/隐藏地格', 'Toggle ground grid')}
              style={{
                width: 22,
                height: 22,
                borderRadius: 'var(--r5)',
                background: 'var(--od-panel)',
                border: '1px solid var(--otv-border-subtle)',
                color: stage.showGrid !== false ? 'var(--otv-cyan)' : 'var(--otv-text-3)',
              }}
              icon={<Grid3x3 size={11} aria-hidden="true" />}
            />
          </div>

          {/* Bottom-left Micro Hint */}
          <div
            className="otv-stage3d-hud"
            style={{
              bottom: 7,
              left: 8,
              fontSize: 'var(--od-text-xs)',
              color: 'var(--otv-text-2)',
              padding: 'var(--od-space-2) var(--od-space-6)',
            }}
          >
            {tx('左键旋转 · 右键平移 · 滚轮缩放', 'Drag orbit · Right pan · Scroll zoom')}
          </div>
        </div>

        {/* Compact Single-Row Camera Pins Strip */}
        <div className="otv-stage3d-cam-bar nodrag nopan nowheel">
          <div className="otv-stage3d-cam-scroll">
            {stage.cameras.map((pin) => {
              const isActive = pin.id === activeCamera?.id;
              const isLinked = Boolean(
                pin.linkedNodeId && existingNodeIds.has(pin.linkedNodeId),
              );
              const isStart = pin.id === startCamera?.id;
              const isEnd = pin.id === endCamera?.id;

              return (
                <Button
                  key={pin.id}
                  type="button"
                  variant="plain"
                  className={`otv-stage3d-chip ${isActive ? 'active' : ''}`}
                  onClick={() => handleSelectCamera(pin)}
                  title={
                    isLinked
                      ? tx('{0}（已联动分镜节点，点同步可原地刷新）', '{0} (linked to canvas ImageNode)', [pin.label])
                      : pin.label
                  }
                >
                  {isLinked && (
                    <span
                      style={{
                        width: 5,
                        height: 5,
                        borderRadius: 'var(--r5)',
                        background: 'var(--otv-success)',
                        flexShrink: 0,
                      }}
                    />
                  )}
                  <span>{pin.label}</span>
                  {(isStart || isEnd) && (
                    <span
                      style={{
                        fontSize: 'var(--od-text-xs)',
                        fontWeight: 700,
                        padding: '0 var(--od-space-4)',
                        borderRadius: 'var(--od-radius-sm)',
                        background: isStart
                          ? 'var(--otv-cyan-soft)'
                          : 'var(--otv-gold-soft)',
                        color: isStart ? 'var(--otv-cyan)' : 'var(--otv-gold)',
                      }}
                    >
                      {isStart && isEnd ? 'A/B' : isStart ? 'A' : 'B'}
                    </span>
                  )}
                </Button>
              );
            })}
          </div>
          <Button
            type="button"
            variant="plain"
            className="otv-stage3d-mini-btn"
            style={{ padding: '0 var(--od-space-6)' }}
            onClick={handleSaveCurrentCamera}
            title={tx('将当前 3D 镜头视角存为新机位', 'Save current 3D view as a new pin')}
            aria-label={tx('存当前机位', 'Pin current camera')}
          >
            <Plus size={11} aria-hidden="true" />
          </Button>
        </div>

        {/* Progressive-Disclosure Inspector Tabs (Collapsed by default to keep canvas clean) */}
        <div className="otv-stage3d-tabs nodrag nopan nowheel">
          <Button
            type="button"
            variant="plain"
            className={`otv-stage3d-tab ${activeDrawer === 'cameras' ? 'active' : ''}`}
            onClick={() => setActiveDrawer((prev) => (prev === 'cameras' ? null : 'cameras'))}
            data-testid="stage3d-tab-cameras"
          >
            <Camera size={11} aria-hidden="true" />
            <span>{tx('机位 ({0})', 'Cams ({0})', [stage.cameras.length])}</span>
          </Button>
          <Button
            type="button"
            variant="plain"
            className={`otv-stage3d-tab ${activeDrawer === 'actors' ? 'active' : ''}`}
            onClick={() => setActiveDrawer((prev) => (prev === 'actors' ? null : 'actors'))}
            data-testid="stage3d-tab-actors"
          >
            <Users size={11} aria-hidden="true" />
            <span>{tx('走位 ({0})', 'Actors ({0})', [stage.actors.length])}</span>
          </Button>
          <Button
            type="button"
            variant="plain"
            className={`otv-stage3d-tab ${activeDrawer === 'move' ? 'active' : ''}`}
            onClick={() => setActiveDrawer((prev) => (prev === 'move' ? null : 'move'))}
            data-testid="stage3d-tab-move"
          >
            <Film size={11} aria-hidden="true" />
            <span>{tx('运镜 A→B', 'Move A→B')}</span>
          </Button>
        </div>

        {/* Expandable Drawer: Camera Pin Management */}
        {activeDrawer === 'cameras' && (
          <div className="otv-stage3d-section nodrag nopan nowheel">
            <div className="otv-stage3d-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
              <div className="otv-stage3d-row">
                <Button
                  type="button"
                  variant="plain"
                  className="otv-stage3d-mini-btn"
                  onClick={handleSaveCurrentCamera}
                  title={tx('将当前 3D 镜头视角存为新机位', 'Save current 3D view as a new pin')}
                >
                  <Plus size={11} aria-hidden="true" />
                  <span>{tx('存当前机位', 'Pin Cam')}</span>
                </Button>
                <Button
                  type="button"
                  variant="plain"
                  className="otv-stage3d-mini-btn"
                  onClick={handleUpdateActiveCamera}
                  disabled={!activeCamera}
                  title={tx('用当前 3D 视角覆盖选中机位', 'Overwrite selected pin with current view')}
                >
                  <RefreshCw size={10} aria-hidden="true" />
                  <span>{tx('重拍此机位', 'Update')}</span>
                </Button>
              </div>
              {stage.cameras.length > 2 && (
                <Button
                  type="button"
                  variant="plain"
                  className="otv-stage3d-mini-btn"
                  onClick={handleDeleteActiveCamera}
                  title={tx('删除当前机位', 'Remove selected pin')}
                  aria-label={tx('删除当前机位', 'Remove selected pin')}
                  style={{ padding: '0 var(--od-space-6)' }}
                >
                  <Trash2 size={10} aria-hidden="true" />
                  <span>{tx('删除', 'Delete')}</span>
                </Button>
              )}
            </div>
          </div>
        )}

        {/* Expandable Drawer: Actor Blocking & Sliders */}
        {activeDrawer === 'actors' && (
          <div className="otv-stage3d-section nodrag nopan nowheel">
            <div className="otv-stage3d-row" style={{ justifyContent: 'space-between' }}>
              <div className="otv-stage3d-row">
                <Button
                  type="button"
                  variant="plain"
                  className="otv-stage3d-mini-btn"
                  onClick={() => handleApplyFormation('dialogue')}
                  title={tx('正反打对话站位', 'Over-the-shoulder dialogue blocking')}
                >
                  {tx('正反打', 'OTS')}
                </Button>
                <Button
                  type="button"
                  variant="plain"
                  className="otv-stage3d-mini-btn"
                  onClick={() => handleApplyFormation('chase')}
                  title={tx('前后追逐站位', 'Chase blocking')}
                >
                  {tx('追逐', 'Chase')}
                </Button>
                <Button
                  type="button"
                  variant="plain"
                  className="otv-stage3d-mini-btn"
                  onClick={() => handleApplyFormation('standoff')}
                  title={tx('双人对峙站位', 'Face-off standoff blocking')}
                >
                  {tx('对峙', 'Standoff')}
                </Button>
              </div>

              <div className="otv-stage3d-row">
                <Button
                  type="button"
                  variant="plain"
                  className="otv-stage3d-mini-btn"
                  style={{ padding: '0 var(--od-space-5)' }}
                  onClick={() => setActorsVisible((v) => !v)}
                  title={tx('显示/隐藏人物白模', 'Toggle actor pawns')}
                  aria-label={tx('显示/隐藏人物白模', 'Toggle actor pawns')}
                >
                  {actorsVisible ? <Eye size={11} aria-hidden="true" /> : <EyeOff size={11} aria-hidden="true" />}
                </Button>
                <Button
                  type="button"
                  variant="plain"
                  className="otv-stage3d-mini-btn"
                  style={{ padding: '0 var(--od-space-5)' }}
                  onClick={handleAddActor}
                  title={tx('新增站位人物', 'Add blocking actor')}
                  aria-label={tx('新增站位人物', 'Add blocking actor')}
                >
                  <UserPlus size={11} aria-hidden="true" />
                </Button>
                {selectedActor && stage.actors.length > 1 && (
                  <Button
                    type="button"
                    variant="plain"
                    className="otv-stage3d-mini-btn"
                    style={{ padding: '0 var(--od-space-5)' }}
                    onClick={handleDeleteSelectedActor}
                    title={tx('移除选中角色', 'Remove selected actor')}
                    aria-label={tx('移除选中角色', 'Remove selected actor')}
                  >
                    <Trash2 size={10} aria-hidden="true" />
                  </Button>
                )}
              </div>
            </div>

            <div className="otv-stage3d-row" style={{ flexWrap: 'wrap' }}>
              {stage.actors.map((actor) => {
                const isSel = actor.id === selectedActor?.id;
                return (
                  <Button
                    key={actor.id}
                    type="button"
                    variant="plain"
                    className={`otv-stage3d-chip ${isSel ? 'active' : ''}`}
                    onClick={() => setSelectedActorId(actor.id)}
                  >
                    <span
                      style={{
                        width: 7,
                        height: 7,
                        borderRadius: 'var(--r5)',
                        background: actor.color,
                        flexShrink: 0,
                      }}
                    />
                    <span>{actor.label}</span>
                  </Button>
                );
              })}
            </div>

            {actorsVisible && selectedActor && (
              <div className="otv-stage3d-slider-grid">
                <div className="otv-stage3d-slider-item">
                  <div
                    className="otv-stage3d-row"
                    style={{
                      justifyContent: 'space-between',
                      fontSize: 'var(--od-text-xs)',
                      color: 'var(--otv-text-3)',
                    }}
                  >
                    <span>X</span>
                    <span style={{ fontFamily: 'var(--otv-font-mono)' }}>
                      {selectedActor.position[0].toFixed(1)}m
                    </span>
                  </div>
                  <Slider
                    label="Actor X position"
                    min={-3.5}
                    max={3.5}
                    step={0.1}
                    value={selectedActor.position[0]}
                    onPreview={(nextX) =>
                      handleUpdateSelectedActor({
                        position: [nextX, selectedActor.position[1], selectedActor.position[2]],
                      })
                    }
                    onCommit={(nextX) =>
                      handleUpdateSelectedActor({
                        position: [nextX, selectedActor.position[1], selectedActor.position[2]],
                      })
                    }
                  />
                </div>

                <div className="otv-stage3d-slider-item">
                  <div
                    className="otv-stage3d-row"
                    style={{
                      justifyContent: 'space-between',
                      fontSize: 'var(--od-text-xs)',
                      color: 'var(--otv-text-3)',
                    }}
                  >
                    <span>Z</span>
                    <span style={{ fontFamily: 'var(--otv-font-mono)' }}>
                      {selectedActor.position[2].toFixed(1)}m
                    </span>
                  </div>
                  <Slider
                    label="Actor Z position"
                    min={-3.5}
                    max={3.5}
                    step={0.1}
                    value={selectedActor.position[2]}
                    onPreview={(nextZ) =>
                      handleUpdateSelectedActor({
                        position: [selectedActor.position[0], selectedActor.position[1], nextZ],
                      })
                    }
                    onCommit={(nextZ) =>
                      handleUpdateSelectedActor({
                        position: [selectedActor.position[0], selectedActor.position[1], nextZ],
                      })
                    }
                  />
                </div>

                <div className="otv-stage3d-slider-item">
                  <div
                    className="otv-stage3d-row"
                    style={{
                      justifyContent: 'space-between',
                      fontSize: 'var(--od-text-xs)',
                      color: 'var(--otv-text-3)',
                    }}
                  >
                    <span>{tx('朝向', 'Yaw')}</span>
                    <span style={{ fontFamily: 'var(--otv-font-mono)' }}>
                      {radToDeg(selectedActor.rotationY ?? 0)}°
                    </span>
                  </div>
                  <Slider
                    label="Actor facing yaw"
                    min={-180}
                    max={180}
                    step={5}
                    value={radToDeg(selectedActor.rotationY ?? 0)}
                    onPreview={(deg) =>
                      handleUpdateSelectedActor({
                        rotationY: degToRad(deg),
                      })
                    }
                    onCommit={(deg) =>
                      handleUpdateSelectedActor({
                        rotationY: degToRad(deg),
                      })
                    }
                  />
                </div>
              </div>
            )}
          </div>
        )}

        {/* Expandable Drawer: A -> B Camera Move Pair */}
        {activeDrawer === 'move' && (
          <div className="otv-stage3d-section nodrag nopan nowheel">
            <div className="otv-stage3d-row" style={{ justifyContent: 'space-between', gap: 'var(--od-space-6)' }}>
              <SelectDropdown
                size="xs"
                style={{ flex: 1, minWidth: 0 }}
                value={startCamera?.id ?? ''}
                ariaLabel={tx('选择运镜起点机位 A', 'Start camera A')}
                onValueChange={(val) => patchStage({ startCameraId: val })}
                options={stage.cameras.map((pin) => ({ value: pin.id, label: pin.label }))}
              />
              <span style={{ color: 'var(--otv-text-3)', fontSize: 'var(--od-text-xs)' }}>→</span>
              <SelectDropdown
                size="xs"
                style={{ flex: 1, minWidth: 0 }}
                value={endCamera?.id ?? ''}
                ariaLabel={tx('选择运镜终点机位 B', 'End camera B')}
                onValueChange={(val) => patchStage({ endCameraId: val })}
                options={stage.cameras.map((pin) => ({ value: pin.id, label: pin.label }))}
              />
            </div>
            <div className="otv-stage3d-row" style={{ justifyContent: 'space-between' }}>
              <Button
                type="button"
                variant="plain"
                className="otv-stage3d-mini-btn"
                disabled={busyAny || stage.cameras.length < 2}
                onClick={() => void handlePreviewMove()}
              >
                {playingMove ? (
                  <Loader2 size={11} className="otv-spin" aria-hidden="true" />
                ) : (
                  <Play size={11} aria-hidden="true" />
                )}
                <span>{tx('A→B 预演', 'Preview')}</span>
              </Button>
              <Button
                type="button"
                variant="plain"
                className="otv-stage3d-mini-btn"
                disabled={busyAny || !project || stage.cameras.length < 2}
                onClick={() => void handleRecordMove()}
                data-testid="stage3d-record-move-btn"
              >
                {recordingMove ? (
                  <Loader2 size={11} className="otv-spin" aria-hidden="true" />
                ) : (
                  <Film size={11} aria-hidden="true" />
                )}
                <span>{recordingMove ? (tx('录制中...', 'Recording...')) : tx('录运镜白模 MP4', 'Record MP4')}</span>
              </Button>
            </div>
          </div>
        )}

        {/* Clean Action Footer */}
        <div className="otv-stage3d-actions nodrag nopan nowheel">
          <Button
            type="button"
            variant="plain"
            className="otv-stage3d-action-btn"
            style={{
              background: 'var(--otv-surface-2)',
              color: 'var(--otv-text-2)',
              padding: '0 var(--od-space-8)',
            }}
            disabled={busyAny || !project}
            onClick={() => void handleSyncAllCameras()}
            title={
              tx('批量截取所有机位并创建或原地刷新下游分镜图片节点', 'Capture all camera pins and create/update linked canvas ImageNodes')
            }
            aria-label={tx('同步全机位', 'Sync All Cams')}
          >
            {syncingCams ? (
              <Loader2 size={12} className="otv-spin" aria-hidden="true" />
            ) : (
              <Layers size={12} aria-hidden="true" />
            )}
          </Button>

          <Button
            type="button"
            variant="plain"
            className="otv-stage3d-action-btn"
            style={{
              background: 'var(--otv-surface-2)',
              color: 'var(--otv-text-1)',
            }}
            disabled={busyAny || !project || stage.cameras.length < 2}
            onClick={() => void handleRecordMove()}
            title={
              tx('录制 A → B 3D 相机移动白模视频 MP4 并连线到画布', 'Record A -> B 3D camera-move blocking MP4 video onto canvas')
            }
            data-testid="stage3d-record-move-footer-btn"
          >
            {recordingMove ? (
              <Loader2 size={12} className="otv-spin" aria-hidden="true" />
            ) : (
              <Film size={12} aria-hidden="true" />
            )}
            <span>{recordingMove ? (tx('录制白模...', 'Recording...')) : tx('录运镜白模', 'Record Move')}</span>
          </Button>

          <Button
            type="button"
            variant="plain"
            className="otv-stage3d-action-btn otv-btn-primary"
            disabled={busyAny || !project || stage.cameras.length < 2}
            onClick={() => void handleFirstLastToVideo()}
            title={
              tx('一键截取首尾帧 A/B 并连线创建首尾帧视频节点', 'Capture Start A + End B frames and wire a First-Last-Frame VideoNode')
            }
          >
            {buildingVideo ? (
              <Loader2 size={12} className="otv-spin" aria-hidden="true" />
            ) : (
              <Video size={12} aria-hidden="true" />
            )}
            <span>{tx('首尾帧→视频', 'A→B Video')}</span>
          </Button>
        </div>
      </NodeFrame>
    </div>
  );
};
