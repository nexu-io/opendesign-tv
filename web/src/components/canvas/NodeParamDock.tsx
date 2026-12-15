import { compatibleMediaFallback, isArkVideoModel } from '@shared/compatible-provider';
import { missingAccountModelMessage } from '@shared/account-models';
import { useMissingAccountModel } from './useMissingAccountModel';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowUpRight,
  AtSign,
  Check,
  ChevronDown,
  Link2,
  Lock,
  LogIn,
  MoreHorizontal,
  Palette,
  Plus,
  Search,
  SlidersHorizontal,
  Sparkles,
  Upload,
  Volume2,
  VolumeX,
  X,
  Zap,
} from 'lucide-react';
import { Button } from 'open-design-ui/button';
import { cn } from 'open-design-ui/cn';
import { IconButton } from 'open-design-ui/icon-button';
import { MATERIAL_CATEGORY_TABS, OFFICIAL_MATERIAL_PRESETS, QUICK_PROMPT_TEMPLATES } from '@shared/material-presets';
import {
  computeEstimatedCostUsd,
  DEFAULT_MODEL_BY_MODALITY,
  getCostSavingsBadge,
} from '@shared/model-presets';
import {
  normalizeAudioMode,
  normalizeImageMode,
  normalizeVideoMode,
  resolveCanvasVideoMode,
} from '@shared/node-validation';
import {
  getAllowedAspectRatios,
  getAllowedDurations,
  getAllowedResolutions,
  isModelAvailable,
  matchOpenDesignModel,
  reconcileNodeParamsForModel,
} from '@shared/model-capabilities';
import {
  computeVisiblePromptLength,
  formatFallbackMentionLabel,
  formatSlotLabel,
  type PromptMentionKind,
  type PromptMentionRef,
} from '@shared/prompt-mentions';
import type {
  AspectRatio,
  AssetItem,
  AssetRef,
  CanvasNode,
  MaterialCategory,
  MaterialPreset,
  ModelDescriptor,
  ModelModality,
  NodeStylePresets,
} from '@shared/types';
import { api } from '@/api/client';
import { useAgentTextModels, useAppStore, useI18n } from '@/store/useAppStore';
import { hasConfiguredByokProvider, isPaidMultimodalPlan } from '@/utils/monetization';
import { formatShortModelName } from '@/utils/nodeVisuals';
import { AttributedOutboundLink } from '../common/AttributedOutboundLink';
import { SelectDropdown } from '../common/SelectDropdown';
import {
  computeDockPopoverLayout,
  type DockPopoverAlign,
  type DockPopoverLayoutResult,
} from './dockPopoverPosition';
import {
  PromptMentionEditor,
  type PromptMentionEditorHandle,
} from './PromptMentionEditor';
import { tx, txLabel } from '@/i18n/runtime';

type DockPopover =
  | null
  | { kind: 'add-ref' }
  | { kind: 'presets'; tab: MaterialCategory | 'quick' }
  | { kind: 'more' }
  | { kind: 'models' }
  | { kind: 'modes' }
  | { kind: 'params' }
  | { kind: 'at-ref' };

type DockPopoverKind = NonNullable<DockPopover>['kind'];

const POPOVER_ALIGN: Record<DockPopoverKind, DockPopoverAlign> = {
  'add-ref': 'start',
  presets: 'end',
  'at-ref': 'end',
  more: 'end',
  models: 'start',
  modes: 'start',
  params: 'end',
};

const TOP_ROW_POPOVERS = new Set<DockPopoverKind>(['add-ref', 'presets', 'at-ref', 'more']);

interface DockPopoverPortalProps {
  kind: DockPopoverKind;
  triggerRefs: React.RefObject<Partial<Record<DockPopoverKind, HTMLElement | null>>>;
  dockRef: React.RefObject<HTMLDivElement | null>;
  popoverRef: React.RefObject<HTMLDivElement | null>;
  anchorStyle?: React.CSSProperties;
  repositionKey?: string;
  className?: string;
  dataTestId: string;
  children: React.ReactNode;
}

const DockPopoverPortal: React.FC<DockPopoverPortalProps> = ({
  kind,
  triggerRefs,
  dockRef,
  popoverRef,
  anchorStyle,
  repositionKey,
  className,
  dataTestId,
  children,
}) => {
  const localRef = useRef<HTMLDivElement | null>(null);
  const placementRef = useRef<'top' | 'bottom' | undefined>(undefined);
  const [layout, setLayout] = useState<DockPopoverLayoutResult | null>(null);

  const setRef = useCallback(
    (el: HTMLDivElement | null) => {
      const prev = localRef.current;
      localRef.current = el;
      if (el) {
        popoverRef.current = el;
      } else if (popoverRef.current === prev) {
        popoverRef.current = null;
      }
    },
    [popoverRef],
  );

  const updateLayout = useCallback(() => {
    const triggerEl = triggerRefs.current[kind] ?? null;
    const popEl = localRef.current;
    if (!triggerEl || !popEl) return;

    const rawTriggerRect = triggerEl.getBoundingClientRect();
    const dockRect = dockRef.current?.getBoundingClientRect();
    // Top-row triggers sit directly above the prompt editor; when a top-row popover
    // flips downward, anchor it below the dock frame so it never covers the prompt editor.
    const triggerRect =
      TOP_ROW_POPOVERS.has(kind) && dockRect && dockRect.bottom > rawTriggerRect.bottom
        ? {
            top: rawTriggerRect.top,
            bottom: dockRect.bottom,
            left: rawTriggerRect.left,
            right: rawTriggerRect.right,
            width: rawTriggerRect.width,
            height: dockRect.bottom - rawTriggerRect.top,
          }
        : rawTriggerRect;
    const borderY = Math.max(0, popEl.offsetHeight - popEl.clientHeight);
    const naturalWidth = Math.max(popEl.offsetWidth, 160);
    const naturalHeight = Math.max(popEl.scrollHeight + borderY, popEl.offsetHeight, 48);

    const next = computeDockPopoverLayout({
      triggerRect,
      popoverSize: { width: naturalWidth, height: naturalHeight },
      viewport: { width: window.innerWidth, height: window.innerHeight },
      align: POPOVER_ALIGN[kind],
      preferredPlacement: placementRef.current,
    });
    placementRef.current = next.placement;

    setLayout((prev) => {
      if (
        prev &&
        prev.placement === next.placement &&
        prev.left === next.left &&
        prev.top === next.top &&
        prev.bottom === next.bottom &&
        prev.maxWidth === next.maxWidth &&
        prev.maxHeight === next.maxHeight
      ) {
        return prev;
      }
      return next;
    });
  }, [triggerRefs, dockRef, kind]);

  useLayoutEffect(() => {
    const onResize = () => updateLayout();
    const onScroll = (e: Event) => {
      if (e.target instanceof Node && localRef.current?.contains(e.target)) return;
      updateLayout();
    };
    window.addEventListener('resize', onResize);
    window.addEventListener('scroll', onScroll, true);

    let ro: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => updateLayout());
      if (localRef.current) ro.observe(localRef.current);
      if (dockRef.current) ro.observe(dockRef.current);
    }

    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', onScroll, true);
      ro?.disconnect();
    };
  }, [dockRef, updateLayout]);

  useLayoutEffect(() => {
    updateLayout();
  }, [anchorStyle, repositionKey, updateLayout]);

  if (typeof document === 'undefined') return null;

  const portalStyle: React.CSSProperties = layout
    ? {
        left: layout.left,
        top: layout.top,
        bottom: layout.bottom,
        maxWidth: layout.maxWidth,
        maxHeight: layout.maxHeight,
      }
    : {
        left: 0,
        top: 0,
        visibility: 'hidden',
      };

  return createPortal(
    <div
      ref={setRef}
      className={cn('otv-popover otv-dock-popover nowheel', className)}
      style={portalStyle}
      data-popover-kind={kind}
      data-popover-placement={layout?.placement}
      data-testid={dataTestId}
      onMouseDown={(e) => {
        if (kind === 'at-ref' && !(e.target as HTMLElement).closest('button, input')) {
          e.preventDefault();
        }
      }}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {children}
    </div>,
    document.body,
  );
};

interface NodeParamDockProps {
  node: CanvasNode;
  anchorStyle?: React.CSSProperties;
  placement?: 'bottom' | 'top';
  popoverDirection?: 'up' | 'down';
}

function getModalityForNode(type: CanvasNode['type']): ModelModality {
  if (type === 'image') return 'image';
  if (type === 'video') return 'video';
  if (type === 'audio') return 'audio';
  return 'text';
}

export const NodeParamDock: React.FC<NodeParamDockProps> = ({
  node,
  anchorStyle,
  placement = 'bottom',
  popoverDirection,
}) => {
  const locale = useAppStore((s) => s.locale);
  const translations = useI18n();
  const activeProjectId = useAppStore((s) => s.activeProjectId);
  const canvas = useAppStore((s) => s.getActiveCanvas());
  const models = useAppStore((s) => s.models);
  const providers = useAppStore((s) => s.providers);
  const accountStatus = useAppStore((s) => s.accountStatus);
  const loginOpenDesign = useAppStore((s) => s.loginOpenDesign);
  const openSettings = useAppStore((s) => s.openSettings);
  const userPresets = useAppStore((s) => s.userPresets);
  const projectAssets = useAppStore((s) => s.projectAssets);
  const selectNodeTake = useAppStore((s) => s.selectNodeTake);
  const takes = node.data.takeHistory ?? [];
  const currentTake = node.data.activeTakeIndex ?? takes.length - 1;
  const cost = takes[currentTake]?.costUsd ?? node.data.lastCostUsd;
  const updateNode = useAppStore((s) => s.updateNode);
  const connectNodes = useAppStore((s) => s.connectNodes);
  const runNode = useAppStore((s) => s.runNode);
  const stitchCanvas = useAppStore((s) => s.stitchCanvas);
  const uploadAsset = useAppStore((s) => s.uploadAsset);
  const pushToast = useAppStore((s) => s.pushToast);

  const [openPop, setOpenPop] = useState<DockPopover>(null);
  const [showNegative, setShowNegative] = useState(Boolean(node.data.negativePrompt));
  const [modelTab, setModelTab] = useState<ModelModality>(() => getModalityForNode(node.type));
  const [modelSearch, setModelSearch] = useState('');
  const [atQuery, setAtQuery] = useState('');

  const uploadRef = useRef<HTMLInputElement>(null);
  const promptEditorRef = useRef<PromptMentionEditorHandle>(null);
  const atTriggerActiveRef = useRef(false);
  const dockRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const triggerRefs = useRef<Partial<Record<DockPopoverKind, HTMLElement | null>>>({});
  const runInFlightRef = useRef(false);

  const triggerRefHandlers = useMemo<Record<DockPopoverKind, (el: HTMLElement | null) => void>>(
    () => ({
      'add-ref': (el) => {
        triggerRefs.current['add-ref'] = el;
      },
      presets: (el) => {
        triggerRefs.current.presets = el;
      },
      'at-ref': (el) => {
        triggerRefs.current['at-ref'] = el;
      },
      more: (el) => {
        triggerRefs.current.more = el;
      },
      models: (el) => {
        triggerRefs.current.models = el;
      },
      modes: (el) => {
        triggerRefs.current.modes = el;
      },
      params: (el) => {
        triggerRefs.current.params = el;
      },
    }),
    [],
  );

  const openPopKind = openPop?.kind ?? null;

  useEffect(() => {
    if (openPopKind !== 'models') {
      setModelSearch('');
    }
  }, [openPopKind]);

  useEffect(() => {
    if (!openPopKind) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (e.isComposing || e.keyCode === 229) return;
      if (
        useAppStore.getState().modal !== null ||
        Boolean(document.querySelector('.otv-modal-backdrop, .otv-lightbox-backdrop, .otv-od-positioner'))
      ) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      atTriggerActiveRef.current = false;
      setOpenPop(null);
    };
    const onOutsidePointer = (e: Event) => {
      const target = e.target;
      if (!(target instanceof Node)) return;
      if (popoverRef.current?.contains(target)) return;
      const targetEl = target instanceof Element ? target : target.parentElement;
      if (targetEl?.closest('.otv-od-positioner')) return;
      if (openPopKind === 'at-ref' && targetEl?.closest('.otv-dock-prompt-rich')) return;
      const activeTrigger = triggerRefs.current[openPopKind];
      if (activeTrigger?.contains(target)) return;
      atTriggerActiveRef.current = false;
      setOpenPop(null);
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('pointerdown', onOutsidePointer, true);
    window.addEventListener('mousedown', onOutsidePointer, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('pointerdown', onOutsidePointer, true);
      window.removeEventListener('mousedown', onOutsidePointer, true);
    };
  }, [openPopKind]);

  const isZh = locale === 'zh-CN';
  const allPresets = useMemo(() => [...userPresets, ...OFFICIAL_MATERIAL_PRESETS], [userPresets]);
  const isRunning = node.data.status === 'running' || node.data.status === 'queued';

  const { textModels, selectedModelId } = useAgentTextModels('opentv-native', node.data.model);
  const nodeModality = getModalityForNode(node.type);
  const boundTextModel = useMemo(
    () => (nodeModality === 'text' && node.data.model ? models.find((m) => m.id === node.data.model) : undefined),
    [nodeModality, node.data.model, models],
  );
  const modelId =
    nodeModality === 'text'
      ? boundTextModel && !isModelAvailable(boundTextModel)
        ? node.data.model
        : selectedModelId
      : node.data.model;
  const currentModel = useMemo(() => {
    const candidates = models.filter(model => model.modality === nodeModality &&
      (!node.data.providerId || model.providerId === node.data.providerId));
    return candidates.find(model => model.id === modelId) ??
      candidates.find(model => model.aliases?.some(alias => alias.toLowerCase() === modelId?.toLowerCase())) ??
      models.find(model => model.id === modelId && model.modality === nodeModality);
  }, [models, modelId, nodeModality, node.data.providerId]);
  const atlasHasApiKey = useMemo(
    () => providers.some((p) => p.kind === 'atlascloud' && p.enabled && p.hasApiKey),
    [providers],
  );
  const odModelsForModality = useMemo(
    () =>
      models.filter(
        (m) => m.providerKind === 'opendesign-account' && m.modality === nodeModality && isModelAvailable(m),
      ),
    [models, nodeModality],
  );
  const mappedOpenDesignModel = useMemo(() => {
    if (!accountStatus?.signedIn || atlasHasApiKey || !modelId || nodeModality === 'text') return undefined;
    if (currentModel?.providerKind === 'openai-compatible') return undefined;
    if (modelId.startsWith('opendesign:')) return currentModel;
    return matchOpenDesignModel(modelId, modelId, nodeModality, odModelsForModality);
  }, [accountStatus?.signedIn, atlasHasApiKey, modelId, nodeModality, currentModel, odModelsForModality]);

  const effectiveModel = mappedOpenDesignModel ?? currentModel;
  const allowedAspectRatios = useMemo(
    () => getAllowedAspectRatios(node.type, effectiveModel, node.data.mode),
    [node.type, effectiveModel, node.data.mode],
  );
  const allowedResolutions = useMemo(
    () => getAllowedResolutions(node.type, effectiveModel, node.data.aspectRatio, node.data.mode),
    [node.type, effectiveModel, node.data.aspectRatio, node.data.mode],
  );
  const allowedDurations = useMemo(
    () => getAllowedDurations(effectiveModel),
    [effectiveModel],
  );

  useEffect(() => {
    if (node.type !== 'image' && node.type !== 'video') return;
    if (node.type === 'video' && modelId && !effectiveModel) return;
    const patch = reconcileNodeParamsForModel(node.type, node.data, effectiveModel);
    if (Object.keys(patch).length > 0) {
      updateNode(node.id, patch);
    }
  }, [
    node.id,
    node.type,
    modelId,
    node.data.mode,
    node.data.aspectRatio,
    node.data.resolution,
    node.data.durationSec,
    effectiveModel,
    updateNode,
  ]);

  const missingModality = useMissingAccountModel()(node);
  const nodeModelCheck = useMemo(() => {
    if (missingModality) {
      return { ready: false as const, reason: missingAccountModelMessage(missingModality, isZh) };
    }
    if (accountStatus?.signedIn && nodeModality === 'text' && node.data.model?.startsWith('opendesign:') &&
        node.data.model !== selectedModelId && odModelsForModality.length && !boundTextModel) {
      return {
        ready: false as const,
        suggestedModel: odModelsForModality[0],
        reason: tx('此文本模型已不在账号目录中。', 'This text model is no longer in your account catalog.'),
      };
    }
    if (node.type === 'editor' || node.type === 'stage3d' || !modelId) {
      return { ready: true as const };
    }
    if (modelId.startsWith('local/')) return { ready: true as const };
    if (currentModel && !isModelAvailable(currentModel)) {
      const suggested =
        nodeModality === 'text'
          ? (textModels.find((m) => m.id === selectedModelId && isModelAvailable(m)) ??
              textModels.find(isModelAvailable))
          : odModelsForModality[0];
      return {
        ready: false as const,
        suggestedModel: suggested,
        reason: tx('当前模型「{0}」暂不可用{2}，请切换为其他可用模型。', 'Model "{0}" is currently unavailable{1}. Switch to an available model.', [currentModel.displayName, currentModel.disabledReason ? ` (${currentModel.disabledReason})` : '', currentModel.disabledReason ? `（${currentModel.disabledReason}）` : '']),
      };
    }
    if (modelId.startsWith('opendesign:')) {
      if (accountStatus?.signedIn) return { ready: true as const };
      return {
        ready: false as const,
        reason: tx('当前模型「{0}」需要登录 OpenDesign 账号后才能运行。', 'Model "{0}" requires signing in to OpenDesign first.', [currentModel?.displayName ?? modelId]),
      };
    }
    const providerId = node.data.providerId || currentModel?.providerId || 'atlascloud';
    const provider = providers.find((p) => p.id === providerId);
    if (!provider || provider.kind === 'local-video' || provider.kind === 'openai-compatible') {
      return { ready: true as const };
    }
    const missingKey =
      ['atlascloud', 'fal', 'wavespeed'].includes(provider.kind) &&
      (!provider.enabled || !provider.hasApiKey);
    if (!missingKey) return { ready: true as const };
    if (accountStatus?.signedIn) {
      if (!odModelsForModality.length && compatibleMediaFallback(providers, nodeModality, modelId, node.data.providerId)) {
        return { ready: true as const };
      }
      if (nodeModality === 'text' && odModelsForModality.length > 0) {
        return { ready: true as const };
      }
      if (mappedOpenDesignModel) {
        return { ready: true as const };
      }
      const suggested = odModelsForModality[0];
      const modelLabel = currentModel?.displayName ?? modelId;
      return {
        ready: false as const,
        suggestedModel: suggested,
        reason: tx('当前模型「{0}」不在已登录的 OpenDesign 目录中，且尚未配置 {1} API Key。', 'Model "{0}" is not available in your OpenDesign catalog and {1} has no API key configured.', [modelLabel, provider.name]),
      };
    }
    return { ready: true as const };
  }, [
    node.type,
    missingModality,
    boundTextModel,
    node.data.model,
    node.data.providerId,
    modelId,
    currentModel,
    providers,
    accountStatus?.signedIn,
    nodeModality,
    odModelsForModality,
    textModels,
    selectedModelId,
    mappedOpenDesignModel,
    locale,
  ]);

  const shortModelLabel = formatShortModelName(modelId, models) || (tx('选择模型', 'Model'));

  const filteredModels = useMemo(() => {
    const q = modelSearch.trim().toLowerCase();
    const list = (modelTab === 'text' ? textModels : models).filter((m) => {
      if (m.modality !== modelTab) return false;
      if (!q) return true;
      return (
        m.displayName.toLowerCase().includes(q) ||
        m.id.toLowerCase().includes(q) ||
        (m.description ?? '').toLowerCase().includes(q)
      );
    });
    return [...list].sort((a, b) => {
      const availDiff = Number(!isModelAvailable(a)) - Number(!isModelAvailable(b));
      if (availDiff !== 0) return availDiff;
      if (accountStatus?.signedIn && !atlasHasApiKey) {
        const aOd = a.providerKind === 'opendesign-account' ? 0 : 1;
        const bOd = b.providerKind === 'opendesign-account' ? 0 : 1;
        return aOd - bOd;
      }
      return 0;
    });
  }, [models, textModels, modelTab, modelSearch, accountStatus?.signedIn, atlasHasApiKey]);

  const modeOptions = useMemo(() => {
    if (node.type === 'video') {
      return [
        { id: 'text-to-video', label: tx('文生视频', 'Text to Video') },
        { id: 'image-to-video', label: tx('首帧生视频', 'First Frame') },
        { id: 'first-last-frame', label: tx('首尾帧', 'First & Last') },
        { id: 'reference-to-video', label: tx('全能参考', 'Reference') },
        { id: 'lipsync', label: tx('唇形同步', 'Lip-Sync') },
        { id: 'video-extend', label: tx('视频续写', 'Extend') },
        { id: 'upscale', label: tx('高清放大', 'Upscale') },
      ];
    }
    if (node.type === 'image') {
      return [
        { id: 'text-to-image', label: tx('文生图', 'Text to Image') },
        { id: 'image-to-image', label: tx('参考编辑', 'Image Edit') },
        { id: 'upscale', label: tx('高清放大', 'Upscale') },
      ];
    }
    if (node.type === 'audio') {
      return [
        { id: 'text-to-speech', label: tx('语音配音', 'Voiceover') },
        { id: 'text-to-sfx', label: tx('场景音效', 'SFX') },
        { id: 'text-to-music', label: tx('背景音乐', 'BGM') },
      ];
    }
    return [
      { id: 'chat', label: tx('文本生成', 'Text Gen') },
      { id: 'director', label: tx('分镜导演', 'Director') },
    ];
  }, [node.type, locale]);

  const handleSelectMode = (modeId: string) => {
    const patch: Partial<CanvasNode['data']> = { mode: modeId };
    const normalizedSupported = (currentModel?.supportedModes ?? []).map((m) =>
      node.type === 'image'
        ? normalizeImageMode(m)
        : node.type === 'video'
          ? normalizeVideoMode(m)
          : node.type === 'audio'
            ? normalizeAudioMode(m)
            : m,
    );
    const supportsMode = normalizedSupported.includes(modeId);
    if (!supportsMode) {
      if (modeId === 'text-to-video') patch.model = 'minimax/h3-developer/text-to-video';
      else if (modeId === 'image-to-video') patch.model = DEFAULT_MODEL_BY_MODALITY.video;
      else if (modeId === 'text-to-image') patch.model = DEFAULT_MODEL_BY_MODALITY.image;
      else if (modeId === 'image-to-image') patch.model = 'google/nano-banana-3/edit';
      else if (modeId === 'lipsync') patch.model = 'veed/lipsync';
      else if (modeId === 'video-extend') patch.model = 'alibaba/happywan/video-extend';
      else if (modeId === 'reference-to-video') patch.model = 'minimax/h3-fast/reference-to-video';
      else if (modeId === 'first-last-frame') patch.model = 'black-forest-labs/flux-3/first-last-frame-to-video';
      else if (modeId === 'text-to-video') patch.model = 'minimax/h3-developer/text-to-video';
      else if (modeId === 'image-to-video') patch.model = DEFAULT_MODEL_BY_MODALITY.video;
      else if (modeId === 'text-to-image') patch.model = DEFAULT_MODEL_BY_MODALITY.image;
      else if (modeId === 'image-to-image') patch.model = 'google/nano-banana-3/edit';
      else if (modeId === 'upscale') {
        patch.model = node.type === 'image' ? 'atlascloud/image-upscaler' : 'atlascloud/video-upscaler';
      } else if (modeId === 'text-to-sfx') {
        patch.model = 'elevenlabs/sfx-v3/text-to-sound-effects';
        patch.audioTrackKind = 'sfx';
      } else if (modeId === 'text-to-music') {
        patch.model = 'minimax/music-3.0';
        patch.audioTrackKind = 'bgm';
      } else if (modeId === 'text-to-speech') {
        patch.model = 'google/gemini-2.5-flash-tts';
        patch.audioTrackKind = 'voiceover';
      }
    }
    updateNode(node.id, patch);
    setOpenPop(null);
  };

  const estimatedCost = useMemo(() => {
    if (!modelId) return 0;
    return computeEstimatedCostUsd(modelId, { durationSec: node.data.durationSec ?? 5 });
  }, [modelId, node.data.durationSec]);

  const activePresetCount = useMemo(() => {
    const p = node.data.presets;
    if (!p) return 0;
    return [p.styleId, p.paletteId, p.compositionId, p.rhythmId, p.cameraId].filter(Boolean).length +
      (p.characterIds?.length ?? 0);
  }, [node.data.presets]);

  const isPresetSelected = (preset: MaterialPreset): boolean => {
    const p = node.data.presets;
    if (!p) return false;
    if (preset.category === 'style') return p.styleId === preset.id;
    if (preset.category === 'palette') return p.paletteId === preset.id;
    if (preset.category === 'composition') return p.compositionId === preset.id;
    if (preset.category === 'rhythm') return p.rhythmId === preset.id;
    if (preset.category === 'camera') return p.cameraId === preset.id;
    if (preset.category === 'character') return Boolean(p.characterIds?.includes(preset.id));
    return false;
  };

  const applyMaterialPreset = (preset: MaterialPreset) => {
    const nextPresets: NodeStylePresets = { ...(node.data.presets ?? {}) };
    if (preset.category === 'style') nextPresets.styleId = preset.id;
    if (preset.category === 'palette') nextPresets.paletteId = preset.id;
    if (preset.category === 'composition') nextPresets.compositionId = preset.id;
    if (preset.category === 'rhythm') nextPresets.rhythmId = preset.id;
    if (preset.category === 'camera') nextPresets.cameraId = preset.id;
    if (preset.category === 'character') {
      const prev = nextPresets.characterIds ?? [];
      nextPresets.characterIds = prev.includes(preset.id)
        ? prev.filter((id) => id !== preset.id)
        : [...prev, preset.id];
    }

    const prevPrompt = (node.data.prompt ?? '').trim();
    const nextPrompt = prevPrompt.includes(preset.promptSnippet)
      ? prevPrompt
      : prevPrompt
        ? `${prevPrompt}, ${preset.promptSnippet}`
        : preset.promptSnippet;

    updateNode(node.id, {
      presets: nextPresets,
      prompt: nextPrompt,
      ...(preset.aspectHint ? { aspectRatio: preset.aspectHint } : {}),
    });
    setOpenPop(null);
  };

  const handleUploadToNode = async (files: FileList | null) => {
    if (!files || files.length === 0 || !activeProjectId) return;
    try {
      const uploaded = [];
      for (const f of Array.from(files)) {
        const asset = await uploadAsset(activeProjectId, f, { role: 'reference' });
        uploaded.push(asset);
      }
      const prevInputs = node.data.inputAssets ?? [];
      updateNode(node.id, { inputAssets: [...prevInputs, ...uploaded] });
      pushToast(tx('已添加 {0} 个参考素材', 'Attached {0} asset(s)', [uploaded.length]), 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Upload failed', 'error');
    }
  };

  const insertReference = (
    token: string,
    opts?: { connectNodeId?: string; attachAsset?: AssetItem },
  ) => {
    if (opts?.connectNodeId && opts.connectNodeId !== node.id) {
      connectNodes(opts.connectNodeId, node.id);
    }
    if (
      opts?.attachAsset &&
      (opts.attachAsset.kind === 'image' ||
        opts.attachAsset.kind === 'video' ||
        opts.attachAsset.kind === 'audio')
    ) {
      const a = opts.attachAsset;
      const alreadyAttached =
        (node.data.inputAssets ?? []).some(
          (item) => item.id === a.id || item.relativePath === a.relativePath,
        ) ||
        upstreamThumbs.some(
          (item) => item.relativePath === a.relativePath || item.assetId === a.id,
        );
      if (!alreadyAttached) {
        const assetRef: AssetRef = {
          id: a.id,
          relativePath: a.relativePath,
          url: a.url,
          kind: a.kind,
          category: a.category,
          role: a.role ?? 'reference',
          mimeType: a.mimeType,
          name: a.name,
          width: a.width,
          height: a.height,
          durationSec: a.durationSec,
          sizeBytes: a.sizeBytes,
          createdAt: a.createdAt,
        };
        updateNode(node.id, { inputAssets: [...(node.data.inputAssets ?? []), assetRef] });
      }
    }

    const replaceTriggerQuery = atTriggerActiveRef.current ? atQuery : null;
    if (promptEditorRef.current) {
      promptEditorRef.current.insertMention(token, { replaceTriggerQuery });
    } else {
      const prev = node.data.prompt ?? '';
      const cleaned =
        replaceTriggerQuery !== null && prev.endsWith(`@${replaceTriggerQuery}`)
          ? prev.slice(0, prev.length - (`@${replaceTriggerQuery}`).length)
          : prev;
      const spacer = cleaned && !cleaned.endsWith(' ') ? ' ' : '';
      updateNode(
        node.id,
        node.type === 'audio'
          ? { prompt: `${cleaned}${spacer}@[${token}] `, dialogueText: `${cleaned}${spacer}@[${token}] ` }
          : { prompt: `${cleaned}${spacer}@[${token}] ` },
      );
    }

    atTriggerActiveRef.current = false;
    setOpenPop(null);
    setAtQuery('');
  };

  const handlePromptChange = (val: string) => {
    updateNode(node.id, node.type === 'audio' ? { prompt: val, dialogueText: val } : { prompt: val });
  };

  const handleAtTrigger = (query: string | null) => {
    if (query !== null) {
      atTriggerActiveRef.current = true;
      setAtQuery(query);
      setOpenPop({ kind: 'at-ref' });
    } else if (atTriggerActiveRef.current) {
      atTriggerActiveRef.current = false;
      setAtQuery('');
      setOpenPop((prev) => (prev?.kind === 'at-ref' ? null : prev));
    }
  };

  const handleRun = () => {
    setOpenPop(null);
    if (isRunning || runInFlightRef.current) return;
    runInFlightRef.current = true;
    const task =
      node.type === 'editor'
        ? stitchCanvas({ nodeId: node.id, aspectRatio: node.data.aspectRatio ?? '9:16' })
        : runNode(node.id);
    void Promise.resolve(task).finally(() => {
      runInFlightRef.current = false;
    });
  };

  const isAudioNode = node.type === 'audio';
  const audioMode =
    node.data.mode === 'text-to-sfx' || node.data.mode === 'text-to-music'
      ? node.data.mode
      : 'text-to-speech';
  const supportsTtsVoice =
    isAudioNode &&
    audioMode === 'text-to-speech' &&
    (!currentModel?.supportedModes?.length ||
      currentModel.supportedModes.includes('text-to-speech'));
  const audioTrackRoleLabel =
    (node.data.audioTrackKind ?? (audioMode === 'text-to-music' ? 'bgm' : audioMode === 'text-to-sfx' ? 'sfx' : 'voiceover')) ===
    'bgm'
      ? tx('背景音乐轨', 'BGM Track')
      : (node.data.audioTrackKind ?? (audioMode === 'text-to-sfx' ? 'sfx' : 'voiceover')) === 'sfx'
        ? tx('音效轨', 'SFX Track')
        : tx('人声对白轨', 'Voiceover Track');

  const otherNodes = useMemo(
    () => (canvas?.nodes ?? []).filter((n) => n.id !== node.id),
    [canvas?.nodes, node.id],
  );
  const incomingNodeIds = useMemo(
    () =>
      new Set((canvas?.edges ?? []).filter((e) => e.target === node.id).map((e) => e.source)),
    [canvas?.edges, node.id],
  );
  const videoProvider = node.type === 'video'
    ? providers.find((provider) => provider.id === (node.data.providerId || currentModel?.providerId))
    : undefined;
  const arkMode = videoProvider?.kind === 'openai-compatible' && modelId &&
    isArkVideoModel(videoProvider.id, videoProvider.baseUrl ?? '', currentModel?.id ?? modelId)
    ? resolveCanvasVideoMode(canvas, node)
    : undefined;
  const selectedMode = arkMode ?? node.data.mode;
  const currentModeLabel = modeOptions.find((mode) => mode.id === selectedMode)?.label ?? modeOptions[0]?.label ?? '';
  const followsFirstFrame = arkMode === 'image-to-video' || arkMode === 'first-last-frame';
  const aspectLabel = followsFirstFrame ? translations.workspace.matchFirstFrame : node.data.aspectRatio ?? '9:16';
  const assets = activeProjectId ? projectAssets[activeProjectId] ?? [] : [];
  const filteredRefAssets = useMemo(
    () =>
      assets
        .filter((a) => !atQuery || a.name.toLowerCase().includes(atQuery.toLowerCase()))
        .slice(0, 6),
    [assets, atQuery],
  );

  // Unified unique-token & upstream reference model shared across top reference strip,
  // @ mention picker, + link-node menu, and PromptMentionEditor resolution.
  const {
    upstreamThumbs,
    nodeMentionMeta,
    attachedThumbNodeIds,
    attachedAssetPaths,
    promptMentionRefs,
  } = useMemo(() => {
    const rawItems: Array<{
      id: string;
      label: string;
      slotIndex: number;
      slotLabel: string;
      altSlotLabel: string;
      url?: string;
      kind: PromptMentionKind;
      nodeId?: string;
      relativePath?: string;
      assetId?: string;
      removableIndex?: number;
    }> = [];

    for (const n of canvas?.nodes ?? []) {
      if (!incomingNodeIds.has(n.id)) continue;
      const out = n.data.outputAssets?.[0];
      if (!out) continue;
      const url = api.getAssetFileUrl(activeProjectId, out);
      const kind: PromptMentionKind =
        out.kind === 'image' || out.kind === 'video' || out.kind === 'audio' ? out.kind : 'other';
      const slotIndex = rawItems.length + 1;
      rawItems.push({
        id: `up-${n.id}`,
        label: n.data.label,
        slotIndex,
        slotLabel: formatSlotLabel(kind, slotIndex, isZh),
        altSlotLabel: formatSlotLabel(kind, slotIndex, !isZh),
        url,
        kind,
        nodeId: n.id,
        relativePath: out.relativePath,
        assetId: out.id,
      });
    }

    (node.data.inputAssets ?? []).forEach((a, idx) => {
      const url = api.getAssetFileUrl(activeProjectId, a);
      const kind: PromptMentionKind =
        a.kind === 'image' || a.kind === 'video' || a.kind === 'audio' ? a.kind : 'other';
      const slotIndex = rawItems.length + 1;
      rawItems.push({
        id: `in-${a.id}-${idx}`,
        label: a.name,
        slotIndex,
        slotLabel: formatSlotLabel(kind, slotIndex, isZh),
        altSlotLabel: formatSlotLabel(kind, slotIndex, !isZh),
        url,
        kind,
        relativePath: a.relativePath,
        assetId: a.id,
        removableIndex: idx,
      });
    });

    // Count raw labels across ALL canvas nodes + attached inputAssets so duplicates never collide
    const rawLabelCounts = new Map<string, number>();
    for (const n of otherNodes) {
      const key = n.data.label.trim().toLowerCase();
      rawLabelCounts.set(key, (rawLabelCounts.get(key) ?? 0) + 1);
    }
    for (const a of node.data.inputAssets ?? []) {
      const key = a.name.trim().toLowerCase();
      rawLabelCounts.set(key, (rawLabelCounts.get(key) ?? 0) + 1);
    }

    const reservedSlotLabels = new Set<string>();
    for (const item of rawItems) {
      reservedSlotLabels.add(item.slotLabel.trim().toLowerCase());
      reservedSlotLabels.add(item.altSlotLabel.trim().toLowerCase());
    }

    // Reserve all slot labels and non-colliding raw labels before allocating disambiguated tokens
    const usedTokensLower = new Set<string>(reservedSlotLabels);
    for (const [labelKey, count] of rawLabelCounts.entries()) {
      if (count === 1 && !reservedSlotLabels.has(labelKey)) {
        usedTokensLower.add(labelKey);
      }
    }

    const metaMap = new Map<
      string,
      { token: string; displayLabel: string; hasDuplicateLabel: boolean }
    >();
    const dupSeq = new Map<string, number>();
    for (const n of otherNodes) {
      const norm = n.data.label.trim().toLowerCase();
      const isDup = (rawLabelCounts.get(norm) ?? 0) > 1 || reservedSlotLabels.has(norm);
      if (!isDup) {
        metaMap.set(n.id, {
          token: n.data.label,
          displayLabel: n.data.label,
          hasDuplicateLabel: false,
        });
      } else {
        let seq = (dupSeq.get(norm) ?? 0) + 1;
        let candidate = `${n.data.label} #${seq}`;
        while (usedTokensLower.has(candidate.trim().toLowerCase())) {
          seq += 1;
          candidate = `${n.data.label} #${seq}`;
        }
        dupSeq.set(norm, seq);
        usedTokensLower.add(candidate.trim().toLowerCase());
        metaMap.set(n.id, {
          token: candidate,
          displayLabel: candidate,
          hasDuplicateLabel: true,
        });
      }
    }

    const thumbs = rawItems.map((item) => {
      const norm = item.label.trim().toLowerCase();
      const nodeMeta = item.nodeId ? metaMap.get(item.nodeId) : undefined;
      const isDup =
        nodeMeta?.hasDuplicateLabel ??
        ((rawLabelCounts.get(norm) ?? 0) > 1 || reservedSlotLabels.has(norm));
      return {
        ...item,
        token: isDup ? item.slotLabel : item.label,
        hasDuplicateLabel: isDup,
        nodeUniqueToken: nodeMeta?.token,
      };
    });

    const thumbNodeIds = new Set(
      thumbs.map((item) => item.nodeId).filter((id): id is string => Boolean(id)),
    );
    const assetPathSet = new Set(
      thumbs.map((item) => item.relativePath).filter((p): p is string => Boolean(p)),
    );

    const refs: PromptMentionRef[] = [];
    const seenTokens = new Set<string>();

    for (const item of thumbs) {
      const aliases = [
        item.slotLabel,
        item.altSlotLabel,
        item.hasDuplicateLabel ? item.nodeUniqueToken : item.label,
        item.nodeId,
        item.relativePath,
        item.assetId,
      ].filter((v): v is string => Boolean(v));
      refs.push({
        token: item.token,
        aliases,
        displayLabel: item.slotLabel,
        fullTitle: `${item.slotLabel} · ${item.label}`,
        kind: item.kind,
        thumbUrl: item.kind === 'image' ? item.url : undefined,
        slotIndex: item.slotIndex,
      });
      seenTokens.add(item.token.trim().toLowerCase());
      if (item.nodeUniqueToken) {
        seenTokens.add(item.nodeUniqueToken.trim().toLowerCase());
      }
      if (!item.hasDuplicateLabel) {
        seenTokens.add(item.label.trim().toLowerCase());
      }
    }

    for (const n of otherNodes) {
      if (thumbNodeIds.has(n.id)) continue;
      const meta = metaMap.get(n.id);
      if (!meta) continue;
      const tokenKey = meta.token.trim().toLowerCase();
      if (seenTokens.has(tokenKey)) continue;
      const out = n.data.outputAssets?.[0];
      const thumbUrl = out?.kind === 'image' ? api.getAssetFileUrl(activeProjectId, out) : undefined;
      refs.push({
        token: meta.token,
        aliases: [n.id],
        displayLabel: meta.displayLabel,
        fullTitle: meta.displayLabel,
        kind: n.type,
        thumbUrl,
      });
      seenTokens.add(tokenKey);
    }

    for (const a of assets) {
      if (assetPathSet.has(a.relativePath)) continue;
      const nameKey = a.name.trim().toLowerCase();
      if (seenTokens.has(nameKey) || (rawLabelCounts.get(nameKey) ?? 0) > 1) continue;
      const kind: PromptMentionKind =
        a.kind === 'image' || a.kind === 'video' || a.kind === 'audio' ? a.kind : 'other';
      refs.push({
        token: a.name,
        aliases: [a.relativePath, a.id],
        displayLabel: formatFallbackMentionLabel(a.name, kind, isZh),
        fullTitle: a.name,
        kind,
        thumbUrl: a.kind === 'image' ? api.getAssetFileUrl(activeProjectId, a) : undefined,
      });
      seenTokens.add(nameKey);
    }

    return {
      upstreamThumbs: thumbs,
      nodeMentionMeta: metaMap,
      attachedThumbNodeIds: thumbNodeIds,
      attachedAssetPaths: assetPathSet,
      promptMentionRefs: refs,
    };
  }, [canvas?.nodes, incomingNodeIds, node.data.inputAssets, otherNodes, assets, activeProjectId, isZh]);

  const linkableRefNodes = useMemo(
    () => otherNodes.filter((n) => !incomingNodeIds.has(n.id)),
    [otherNodes, incomingNodeIds],
  );

  const filteredRefNodes = useMemo(() => {
    const q = atQuery.trim().toLowerCase();
    return otherNodes.filter((n) => {
      if (attachedThumbNodeIds.has(n.id)) return false;
      if (!q) return true;
      const meta = nodeMentionMeta.get(n.id);
      return (
        n.data.label.toLowerCase().includes(q) ||
        Boolean(meta?.displayLabel.toLowerCase().includes(q))
      );
    });
  }, [otherNodes, attachedThumbNodeIds, nodeMentionMeta, atQuery]);

  const filteredAttachedThumbs = useMemo(() => {
    const q = atQuery.trim().toLowerCase();
    if (!q) return upstreamThumbs;
    return upstreamThumbs.filter(
      (item) =>
        item.slotLabel.toLowerCase().includes(q) ||
        item.label.toLowerCase().includes(q) ||
        String(item.slotIndex).includes(q),
    );
  }, [upstreamThumbs, atQuery]);

  const filteredUnattachedAssets = useMemo(
    () => filteredRefAssets.filter((a) => !attachedAssetPaths.has(a.relativePath)),
    [filteredRefAssets, attachedAssetPaths],
  );

  const promptValue = isAudioNode
    ? (node.data.prompt ?? node.data.dialogueText ?? '')
    : (node.data.prompt ?? '');
  const promptLength = useMemo(
    () => computeVisiblePromptLength(promptValue, promptMentionRefs, isZh),
    [promptValue, promptMentionRefs, isZh],
  );
  const resolvedPopoverDirection = popoverDirection ?? (placement === 'top' ? 'down' : 'up');

  return (
    <div
      ref={dockRef}
      className="otv-param-dock-wrap nowheel"
      data-placement={placement}
      data-popover-direction={resolvedPopoverDirection}
      style={anchorStyle}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="otv-param-dock otv-param-dock-slim">
        <input
          ref={uploadRef}
          type="file"
          multiple
          accept="image/*,video/*,audio/*"
          style={{ display: 'none' }}
          onChange={(e) => void handleUploadToNode(e.target.files)}
        />

        {/* Row 1 (LibTV-style compact reference slots + unified presets/more triggers) */}
        <div className="otv-dock-top-strip">
          <div className="otv-dock-ref-slots">
            {upstreamThumbs.slice(0, 12).map((refItem) => (
              <div
                key={refItem.id}
                className="otv-dock-ref-thumb otv-dock-ref-thumb-clickable"
                title={
                  tx('点击插入「{0}」（{1}）', 'Click to insert "{0}" ({1})', [refItem.slotLabel, refItem.label])
                }
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => insertReference(refItem.token)}
              >
                {refItem.kind === 'image' && refItem.url ? (
                  <img src={refItem.url} alt={refItem.slotLabel} />
                ) : (
                  <span className="otv-dock-ref-fallback">{refItem.slotIndex}</span>
                )}
                <span className="otv-dock-ref-index">{refItem.slotIndex}</span>
                {typeof refItem.removableIndex === 'number' && (
                  <Button
                    type="button"
                    variant="plain"
                    className="otv-dock-ref-remove"
                    aria-label={tx('移除参考素材', 'Remove reference')}
                    onClick={(e) => {
                      e.stopPropagation();
                      const next = (node.data.inputAssets ?? []).filter((_, i) => i !== refItem.removableIndex);
                      updateNode(node.id, { inputAssets: next });
                    }}
                  >
                    <X size={9} aria-hidden="true" />
                  </Button>
                )}
              </div>
            ))}

            {/* + Add reference (Upload or Canvas node) */}
            <div className="otv-popover-anchor">
              <Button
                ref={triggerRefHandlers['add-ref']}
                type="button"
                variant="plain"
                className="otv-dock-add-ref-btn"
                aria-expanded={openPop?.kind === 'add-ref'}
                data-testid="dock-add-ref-btn"
                aria-label={tx('添加参考图或连接画布节点', 'Upload or link canvas reference')}
                onClick={() =>
                  setOpenPop((prev) => (prev?.kind === 'add-ref' ? null : { kind: 'add-ref' }))
                }
              >
                <Plus size={13} aria-hidden="true" />
                {upstreamThumbs.length === 0 && (
                  <span>{tx('参考素材', 'Ref')}</span>
                )}
              </Button>

              {openPop?.kind === 'add-ref' && (
                <DockPopoverPortal
                  kind="add-ref"
                  triggerRefs={triggerRefs}
                  dockRef={dockRef}
                  popoverRef={popoverRef}
                  anchorStyle={anchorStyle}
                  className="otv-dock-popover-add-ref"
                  dataTestId="dock-add-ref-popover"
                >
                  <Button
                    type="button"
                    variant="plain"
                    className="otv-mention-item"
                    onClick={() => {
                      setOpenPop(null);
                      uploadRef.current?.click();
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--od-space-6)' }}>
                      <Upload size={13} aria-hidden="true" />
                      <span>{tx('上传本地图片 / 音视频', 'Upload local file')}</span>
                    </span>
                  </Button>
                  <div className="otv-divider" style={{ margin: 'var(--od-space-4) 0' }} />
                  <div className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)', padding: 'var(--od-space-2) var(--od-space-6)' }}>
                    {tx('连接画布节点', 'Link Canvas Node')}
                  </div>
                  {linkableRefNodes.length > 0 ? (
                    linkableRefNodes.slice(0, 8).map((n) => {
                      const meta = nodeMentionMeta.get(n.id);
                      const mentionToken = meta?.token ?? n.data.label;
                      const displayLabel = meta?.displayLabel ?? n.data.label;
                      return (
                        <Button
                          key={n.id}
                          type="button"
                          variant="plain"
                          className="otv-mention-item"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => insertReference(mentionToken, { connectNodeId: n.id })}
                        >
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--od-space-6)', minWidth: 0 }}>
                            <Link2 size={12} className="otv-subtle" aria-hidden="true" />
                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{displayLabel}</span>
                          </span>
                          <span className="otv-badge">{n.type}</span>
                        </Button>
                      );
                    })
                  ) : (
                    <div className="otv-dock-popover-empty">
                      {tx('画布暂无其他可连接节点', 'No other canvas nodes to link')}
                    </div>
                  )}
                </DockPopoverPortal>
              )}
            </div>
          </div>

          <div className="otv-dock-mini-tools">
            {/* Unified Visual Presets (hidden for audio nodes so visual styles never pollute TTS/audio) */}
            {!isAudioNode && (
              <div className="otv-popover-anchor">
                <Button
                  ref={triggerRefHandlers.presets}
                  type="button"
                  variant="plain"
                  className={cn('otv-dock-ghost-pill', (activePresetCount > 0 || openPop?.kind === 'presets') && 'active')}
                  aria-expanded={openPop?.kind === 'presets'}
                  data-testid="dock-presets-btn"
                  onClick={() =>
                    setOpenPop((prev) => (prev?.kind === 'presets' ? null : { kind: 'presets', tab: 'style' }))
                  }
                >
                  <Palette size={12} aria-hidden="true" />
                  <span>{tx('风格预设', 'Presets')}</span>
                  {activePresetCount > 0 && <span className="otv-dock-count-dot">{activePresetCount}</span>}
                </Button>

                {openPop?.kind === 'presets' && (
                  <DockPopoverPortal
                    kind="presets"
                    triggerRefs={triggerRefs}
                    dockRef={dockRef}
                    popoverRef={popoverRef}
                    anchorStyle={anchorStyle}
                    repositionKey={openPop.tab}
                    className="otv-dock-popover-presets"
                    dataTestId="dock-presets-popover"
                  >
                    <div className="otv-dock-preset-tabs">
                      {MATERIAL_CATEGORY_TABS.map((tab) => (
                        <Button
                          key={tab.id}
                          type="button"
                          variant="plain"
                          className={cn('otv-chip otv-dock-popover-preset-chip', openPop.tab === tab.id && 'active')}
                          data-testid={`dock-preset-tab-${tab.id}`}
                          onClick={() => setOpenPop({ kind: 'presets', tab: tab.id })}
                        >
                          {tx(tab.label, tab.labelEn)}
                        </Button>
                      ))}
                      <Button
                        type="button"
                        variant="plain"
                        className={cn('otv-chip otv-dock-popover-preset-chip', openPop.tab === 'quick' && 'active')}
                        data-testid="dock-preset-tab-quick"
                        onClick={() => setOpenPop({ kind: 'presets', tab: 'quick' })}
                      >
                        {tx('提示词', 'Prompts')}
                      </Button>
                    </div>

                    <div className="otv-dock-popover-scroll">
                      {openPop.tab === 'quick' ? (
                        QUICK_PROMPT_TEMPLATES.length > 0 ? (
                          QUICK_PROMPT_TEMPLATES.map((tpl) => (
                            <Button
                              key={tpl.id}
                              type="button"
                              variant="plain"
                              className="otv-mention-item"
                              onClick={() => {
                                updateNode(node.id, { prompt: tpl.prompt });
                                setOpenPop(null);
                              }}
                            >
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--od-space-2)', minWidth: 0 }}>
                                <span style={{ fontWeight: 600 }}>{tpl.label}</span>
                                <span className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)' }}>{tpl.prompt.slice(0, 56)}…</span>
                              </div>
                            </Button>
                          ))
                        ) : (
                          <div className="otv-dock-popover-empty">
                            {tx('暂无可用预设提示词', 'No prompt templates available')}
                          </div>
                        )
                      ) : (() => {
                        const tabPresets = allPresets.filter((p) => p.category === openPop.tab);
                        if (tabPresets.length === 0) {
                          return (
                            <div className="otv-dock-popover-empty">
                              {tx('该分类暂无可用预设', 'No presets available in this category')}
                            </div>
                          );
                        }
                        return tabPresets.map((preset) => {
                          const selected = isPresetSelected(preset);
                          return (
                            <Button
                              key={preset.id}
                              type="button"
                              variant="plain"
                              className={cn('otv-mention-item', selected && 'active')}
                              onClick={() => applyMaterialPreset(preset)}
                            >
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--od-space-2)', minWidth: 0 }}>
                                <span style={{ fontWeight: 600 }}>{txLabel(preset)}</span>
                                <span className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)' }}>{preset.description}</span>
                              </div>
                              {selected && <Check size={13} aria-hidden="true" style={{ flexShrink: 0 }} />}
                            </Button>
                          );
                        });
                      })()}
                    </div>
                  </DockPopoverPortal>
                )}
              </div>
            )}

            <div className="otv-popover-anchor">
              <Button
                ref={triggerRefHandlers['at-ref']}
                type="button"
                variant="plain"
                className={cn('otv-dock-ghost-pill', openPop?.kind === 'at-ref' && 'active')}
                aria-expanded={openPop?.kind === 'at-ref'}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  atTriggerActiveRef.current = false;
                  setAtQuery('');
                  setOpenPop((prev) => (prev?.kind === 'at-ref' ? null : { kind: 'at-ref' }));
                }}
                aria-label={tx('插入 @ 引用', 'Insert @ reference')}
                data-testid="dock-at-ref-btn"
              >
                <AtSign size={12} aria-hidden="true" />
              </Button>
              {openPop?.kind === 'at-ref' && (
                <DockPopoverPortal
                  kind="at-ref"
                  triggerRefs={triggerRefs}
                  dockRef={dockRef}
                  popoverRef={popoverRef}
                  anchorStyle={anchorStyle}
                  repositionKey={atQuery}
                  className="otv-dock-popover-at-ref"
                  dataTestId="dock-at-ref-popover"
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 'var(--od-space-6)',
                      padding: 'var(--od-space-2) var(--od-space-4)',
                      marginBottom: 'var(--od-space-4)',
                    }}
                  >
                    <span className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)', fontWeight: 600 }}>
                      {tx('画布节点 & 本地资产引用', 'Canvas Nodes & Assets')}
                    </span>
                    <IconButton
                      type="button"
                      variant="ghost"
                      size="xs"
                      aria-label={tx('关闭引用浮层', 'Close reference menu')}
                      icon={<X size={12} aria-hidden="true" />}
                      onClick={() => {
                        atTriggerActiveRef.current = false;
                        setOpenPop(null);
                      }}
                    />
                  </div>
                  {filteredAttachedThumbs.length === 0 &&
                  filteredRefNodes.length === 0 &&
                  filteredUnattachedAssets.length === 0 ? (
                    <div className="otv-dock-popover-empty">
                      {tx('暂无可引用的节点或资产', 'No nodes or assets available to reference')}
                    </div>
                  ) : (
                    <div className="otv-dock-popover-scroll-tight">
                      {filteredAttachedThumbs.length > 0 && (
                        <>
                          <div className="otv-mention-section-label">
                            {tx('当前参考素材', 'Attached Refs')}
                          </div>
                          {filteredAttachedThumbs.map((item) => (
                            <Button
                              key={item.id}
                              type="button"
                              variant="plain"
                              className="otv-mention-item"
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => insertReference(item.token)}
                            >
                              <span className="otv-mention-option-main">
                                {item.kind === 'image' && item.url ? (
                                  <img
                                    src={item.url}
                                    alt={item.slotLabel}
                                    className="otv-mention-option-thumb"
                                  />
                                ) : null}
                                <span className="otv-mention-option-text">
                                  <span className="otv-mention-option-title">{item.slotLabel}</span>
                                  <span className="otv-mention-option-sub">{item.label}</span>
                                </span>
                              </span>
                              <span className="otv-badge otv-badge-accent">#{item.slotIndex}</span>
                            </Button>
                          ))}
                        </>
                      )}
                      {filteredRefNodes.length > 0 && (
                        <>
                          <div className="otv-mention-section-label">
                            {tx('画布节点', 'Canvas Nodes')}
                          </div>
                          {filteredRefNodes.map((n) => {
                            const out = n.data.outputAssets?.[0];
                            const thumbUrl =
                              out?.kind === 'image'
                                ? api.getAssetFileUrl(activeProjectId, out)
                                : undefined;
                            const meta = nodeMentionMeta.get(n.id);
                            const mentionToken = meta?.token ?? n.data.label;
                            const displayLabel = meta?.displayLabel ?? n.data.label;
                            return (
                              <Button
                                key={n.id}
                                type="button"
                                variant="plain"
                                className="otv-mention-item"
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => insertReference(mentionToken, { connectNodeId: n.id })}
                              >
                                <span className="otv-mention-option-main">
                                  {thumbUrl ? (
                                    <img
                                      src={thumbUrl}
                                      alt={displayLabel}
                                      className="otv-mention-option-thumb"
                                    />
                                  ) : null}
                                  <span className="otv-mention-option-title">{displayLabel}</span>
                                </span>
                                <span className="otv-badge">{n.type}</span>
                              </Button>
                            );
                          })}
                        </>
                      )}
                      {filteredUnattachedAssets.length > 0 && (
                        <>
                          <div className="otv-mention-section-label">
                            {tx('项目素材库', 'Project Assets')}
                          </div>
                          {filteredUnattachedAssets.map((a) => {
                            const thumbUrl =
                              a.kind === 'image'
                                ? api.getAssetFileUrl(activeProjectId, a)
                                : undefined;
                            const kind: PromptMentionKind =
                              a.kind === 'image' || a.kind === 'video' || a.kind === 'audio'
                                ? a.kind
                                : 'other';
                            const cleanTitle = formatFallbackMentionLabel(a.name, kind, isZh);
                            return (
                              <Button
                                key={a.relativePath}
                                type="button"
                                variant="plain"
                                className="otv-mention-item"
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => insertReference(a.name, { attachAsset: a })}
                              >
                                <span className="otv-mention-option-main">
                                  {thumbUrl ? (
                                    <img
                                      src={thumbUrl}
                                      alt={cleanTitle}
                                      className="otv-mention-option-thumb"
                                    />
                                  ) : null}
                                  <span className="otv-mention-option-text">
                                    <span className="otv-mention-option-title">{cleanTitle}</span>
                                    {cleanTitle !== a.name && (
                                      <span className="otv-mention-option-sub">{a.name}</span>
                                    )}
                                  </span>
                                </span>
                                <span className="otv-badge otv-badge-cyan">{a.kind}</span>
                              </Button>
                            );
                          })}
                        </>
                      )}
                    </div>
                  )}
                </DockPopoverPortal>
              )}
            </div>

            <div className="otv-popover-anchor">
              <Button
                ref={triggerRefHandlers.more}
                type="button"
                variant="plain"
                className={cn('otv-dock-ghost-pill', openPop?.kind === 'more' && 'active')}
                aria-expanded={openPop?.kind === 'more'}
                data-testid="dock-more-btn"
                onClick={() =>
                  setOpenPop((prev) => (prev?.kind === 'more' ? null : { kind: 'more' }))
                }
                aria-label={tx('负向词与随机种子', 'Negative prompt & seed')}
              >
                <MoreHorizontal size={13} aria-hidden="true" />
              </Button>
              {openPop?.kind === 'more' && (
                <DockPopoverPortal
                  kind="more"
                  triggerRefs={triggerRefs}
                  dockRef={dockRef}
                  popoverRef={popoverRef}
                  anchorStyle={anchorStyle}
                  className="otv-dock-popover-more"
                  dataTestId="dock-more-popover"
                >
                  <div className="otv-form-stack" style={{ gap: 'var(--od-space-8)' }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-6)', fontSize: 'var(--od-text-sm)', cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={showNegative}
                        onChange={(e) => setShowNegative(e.target.checked)}
                      />
                      <span>{tx('显示负向提示词', 'Show Negative Prompt')}</span>
                    </label>
                    <div className="otv-form-row">
                      <span className="otv-muted" style={{ fontSize: 'var(--od-text-xs)' }}>{tx('随机种子', 'Seed')}</span>
                      <input
                        type="number"
                        className="otv-input"
                        style={{ width: 116 }}
                        placeholder="Auto"
                        value={node.data.seed ?? ''}
                        onChange={(e) =>
                          updateNode(node.id, { seed: e.target.value ? Number(e.target.value) : undefined })
                        }
                      />
                    </div>
                  </div>
                </DockPopoverPortal>
              )}
            </div>
          </div>
        </div>

        {/* Row 2: LibTV-style Inline Mention Prompt Area */}
        <div style={{ position: 'relative' }}>
          <PromptMentionEditor
            ref={promptEditorRef}
            value={promptValue}
            refs={promptMentionRefs}
            isZh={isZh}
            ariaLabel={isAudioNode ? (tx('音频脚本与描述', 'Audio prompt')) : tx('节点提示词', 'Node prompt')}
            onChange={handlePromptChange}
            onAtTrigger={handleAtTrigger}
            onSubmit={handleRun}
            onEditorMouseDown={() => {
              if (openPop && openPop.kind !== 'at-ref') {
                setOpenPop(null);
              } else if (openPop?.kind === 'at-ref' && !atTriggerActiveRef.current) {
                setOpenPop(null);
              }
            }}
            placeholder={
              isAudioNode
                ? tx('输入角色对白、旁白台词，或描述场景音效 / 背景音乐（Cmd/Ctrl+Enter 运行）…', 'Enter dialogue, voiceover script, or SFX/BGM description (Cmd/Ctrl+Enter to run)…')
                : tx('描述你想生成的画面、运镜或对白，输入 @ 引用画布节点或参考素材（Cmd/Ctrl+Enter 运行）…', 'Describe frame, motion, or dialogue, type @ to reference nodes or assets (Cmd/Ctrl+Enter to run)…')
            }
          />
          {promptLength > 0 && (
            <span className="otv-dock-char-count">
              {tx('字数 {0}', '{0} chars', [promptLength])}
            </span>
          )}
        </div>

        {showNegative && (
          <input
            type="text"
            className="otv-input"
            style={{ height: 28, fontSize: 'var(--od-text-xs)' }}
            value={node.data.negativePrompt ?? ''}
            onChange={(e) => updateNode(node.id, { negativePrompt: e.target.value })}
            placeholder={tx('负向提示词（例如：低画质、畸形手指、水印）…', 'Negative prompt (e.g. blurry, watermark)…')}
          />
        )}

        {!nodeModelCheck.ready && (
          <div
            data-testid="dock-model-unavailable-banner"
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 'var(--od-space-6)',
              padding: 'var(--od-space-8) var(--od-space-10)',
              borderRadius: 'var(--od-radius-md)',
              background: 'var(--otv-surface-2)',
              border: '1px solid var(--otv-border)',
              fontSize: 'var(--od-text-xs)',
              lineHeight: 1.45,
            }}
          >
            <div className="otv-muted">{nodeModelCheck.reason}</div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-6)', flexWrap: 'wrap' }}>
              {nodeModelCheck.suggestedModel ? (
                <Button
                  type="button"
                  variant="primary"
                  size="xs"
                  onClick={() => {
                    const target = nodeModelCheck.suggestedModel!;
                    const reconciled = reconcileNodeParamsForModel(node.type, node.data, target);
                    updateNode(node.id, {
                      model: target.id,
                      providerId: target.providerId,
                      ...reconciled,
                    });
                  }}
                >
                  {tx('切换为 {0}', 'Switch to {0}', [nodeModelCheck.suggestedModel.displayName])}
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="primary"
                  size="xs"
                  onClick={() => {
                    setModelTab(nodeModality);
                    setOpenPop({ kind: 'models' });
                  }}
                >
                  {tx('换一个可用模型', 'Switch to an available model')}
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => openSettings('providers')}
              >
                {tx('配置自带 Key', 'Configure your own API key')}
              </Button>
            </div>
          </div>
        )}

        {/* Row 3: LibTV-style Single-Line Compact Footer (Model | Mode | Params + Generate CTA) */}
        <div className="otv-dock-footer-bar">
          <div className="otv-dock-footer-controls">
            {/* Model Picker */}
            <div className="otv-popover-anchor">
              <Button
                ref={triggerRefHandlers.models}
                type="button"
                variant="plain"
                className="otv-dock-inline-btn"
                aria-expanded={openPop?.kind === 'models'}
                data-testid="dock-models-btn"
                onClick={() => {
                  setModelTab(getModalityForNode(node.type));
                  setOpenPop((prev) => (prev?.kind === 'models' ? null : { kind: 'models' }));
                }}
              >
                <Sparkles size={12} aria-hidden="true" />
                <span className="otv-dock-inline-label">{shortModelLabel}</span>
                <ChevronDown size={11} className="otv-subtle" aria-hidden="true" />
              </Button>

              {openPop?.kind === 'models' && (
                <DockPopoverPortal
                  kind="models"
                  triggerRefs={triggerRefs}
                  dockRef={dockRef}
                  popoverRef={popoverRef}
                  anchorStyle={anchorStyle}
                  repositionKey={`${modelTab}:${modelSearch}`}
                  className="otv-dock-popover-models"
                  dataTestId="dock-models-popover"
                >
                  <div className="otv-seg-tabs" style={{ marginBottom: 'var(--od-space-8)' }}>
                    {(
                      [
                        { id: 'text', label: tx('文本', 'Text') },
                        { id: 'image', label: tx('图片', 'Image') },
                        { id: 'video', label: tx('视频', 'Video') },
                        { id: 'audio', label: tx('音频', 'Audio') },
                      ] as const
                    ).map((m) => (
                      <Button
                        key={m.id}
                        type="button"
                        variant="plain"
                        className={cn('otv-seg-tab', modelTab === m.id && 'active')}
                        onClick={() => setModelTab(m.id)}
                      >
                        {m.label}
                      </Button>
                    ))}
                  </div>

                  <div className="otv-search-wrap" style={{ marginBottom: 'var(--od-space-8)' }}>
                    <Search size={13} className="otv-subtle" />
                    <input
                      type="text"
                      value={modelSearch}
                      onChange={(e) => setModelSearch(e.target.value)}
                      placeholder={tx('搜索 H3 / HappyWan / Seedance…', 'Search models…')}
                    />
                  </div>

                  {!hasConfiguredByokProvider(providers) && !accountStatus?.signedIn && (
                    <div
                      style={{
                        marginBottom: 'var(--od-space-8)',
                        padding: 'var(--od-space-8) var(--od-space-10)',
                        borderRadius: 'var(--otv-radius-sm)',
                        background: 'var(--otv-grad-banner)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 'var(--od-space-8)',
                      }}
                      data-testid="model-picker-signin-banner"
                    >
                      <span style={{ fontSize: 'var(--od-text-xs)', fontWeight: 500 }}>
                        {tx('免配 Key 一键直连多模态托管模型', 'Zero-key hosted multimodal models')}
                      </span>
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        icon={<LogIn size={11} aria-hidden="true" />}
                        onClick={() => {
                          setOpenPop(null);
                          void loginOpenDesign({ hookId: 'model_manager_signin' });
                        }}
                      >
                        <span>{tx('登录 OpenDesign', 'Sign in')}</span>
                      </Button>
                    </div>
                  )}

                  {!hasConfiguredByokProvider(providers) &&
                    accountStatus?.signedIn &&
                    modelTab !== 'text' &&
                    !isPaidMultimodalPlan(accountStatus.plan) && (
                      <div
                        style={{
                          marginBottom: 'var(--od-space-8)',
                          padding: 'var(--od-space-8) var(--od-space-10)',
                          borderRadius: 'var(--otv-radius-sm)',
                          background: 'var(--otv-surface-2)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 'var(--od-space-8)',
                        }}
                        data-testid="model-picker-upgrade-banner"
                      >
                        <span
                          className="otv-muted"
                          style={{
                            fontSize: 'var(--od-text-xs)',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 'var(--od-space-4)',
                          }}
                        >
                          <Lock size={11} aria-hidden="true" />
                          <span>
                            {tx('托管图/视/音模型需 Go Plus 起解锁', 'Hosted multimodal models require Go Plus+')}
                          </span>
                        </span>
                        <AttributedOutboundLink
                          targetKind="billing_plan"
                          hookId="model_picker_upgrade"
                          area="model_picker"
                          element="model_picker_upgrade"
                          recommendedPlan="plus"
                          variant="primary"
                          size="sm"
                          icon={<ArrowUpRight size={11} aria-hidden="true" />}
                        >
                          <span>{tx('升级 Plus', 'Upgrade')}</span>
                        </AttributedOutboundLink>
                      </div>
                    )}

                  <div className="otv-dock-popover-scroll">
                    {filteredModels.length > 0 ? (
                      filteredModels.map((m: ModelDescriptor) => {
                        const available = isModelAvailable(m);
                        const savings = getCostSavingsBadge(m.costTier, m.priceUsd, m.modality);
                        const active = available && m.id === currentModel?.id && m.providerId === currentModel?.providerId;
                        return (
                          <Button
                            key={`${m.providerId}:${m.id}`}
                            type="button"
                            variant="plain"
                            disabled={!available}
                            data-available={available ? 'true' : 'false'}
                            title={!available ? (m.disabledReason || (tx('当前不可用', 'Unavailable'))) : undefined}
                            className={cn(
                              'otv-mention-item',
                              active && 'active',
                              !available && 'otv-mention-item--disabled',
                            )}
                            onClick={() => {
                              if (!available) return;
                              const nextPatch: Partial<CanvasNode['data']> = {
                                model: m.id,
                                providerId: m.providerId,
                              };
                              if (node.type === 'audio' && m.supportedModes?.length) {
                                const normalizedModes = m.supportedModes.map((sm) => normalizeAudioMode(sm));
                                const currentAudioMode = node.data.mode
                                  ? normalizeAudioMode(node.data.mode, node.data.audioTrackKind)
                                  : undefined;
                                if (normalizedModes.length === 1 || !currentAudioMode || !normalizedModes.includes(currentAudioMode)) {
                                  const nextMode = normalizedModes[0];
                                  nextPatch.mode = nextMode;
                                  if (nextMode === 'text-to-speech') nextPatch.audioTrackKind = 'voiceover';
                                  else if (nextMode === 'text-to-sfx') nextPatch.audioTrackKind = 'sfx';
                                  else if (nextMode === 'text-to-music') nextPatch.audioTrackKind = 'bgm';
                                }
                              } else if (node.type === 'image' && m.supportedModes?.length) {
                                const normalizedModes = m.supportedModes.map((sm) => normalizeImageMode(sm));
                                const currentImageMode = node.data.mode ? normalizeImageMode(node.data.mode) : undefined;
                                if (normalizedModes.length === 1 || !currentImageMode || !normalizedModes.includes(currentImageMode)) {
                                  nextPatch.mode = normalizedModes[0];
                                }
                              } else if (node.type === 'video' && m.supportedModes?.length) {
                                const normalizedModes = m.supportedModes.map((sm) => normalizeVideoMode(sm));
                                const currentVideoMode = node.data.mode ? normalizeVideoMode(node.data.mode) : undefined;
                                if (normalizedModes.length === 1 || !currentVideoMode || !normalizedModes.includes(currentVideoMode)) {
                                  nextPatch.mode = normalizedModes[0];
                                }
                              }
                              if (node.type === 'image' || node.type === 'video') {
                                Object.assign(
                                  nextPatch,
                                  reconcileNodeParamsForModel(node.type, { ...node.data, ...nextPatch }, m),
                                );
                              }
                              updateNode(node.id, nextPatch);
                              setOpenPop(null);
                            }}
                          >
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--od-space-2)', minWidth: 0 }}>
                              <span style={{ fontWeight: 600 }}>{m.displayName}</span>
                              <span className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)' }}>
                                {m.id}
                                {!available && m.disabledReason ? ` · ${m.disabledReason}` : ''}
                              </span>
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-4)', flexShrink: 0 }}>
                              {!available ? (
                                <span className="otv-badge" style={{ height: 18, fontSize: 'var(--od-text-xs)' }}>
                                  {tx('不可用', 'Unavailable')}
                                </span>
                              ) : (
                                <>
                                  {savings && (
                                    <span className="otv-badge otv-badge-success" style={{ height: 18, fontSize: 'var(--od-text-xs)' }}>
                                      {savings}
                                    </span>
                                  )}
                                  {m.priceLabel && (
                                    <span className="otv-badge otv-badge-gold" style={{ height: 18, fontSize: 'var(--od-text-xs)' }}>
                                      {m.priceLabel}
                                    </span>
                                  )}
                                </>
                              )}
                            </div>
                          </Button>
                        );
                      })
                    ) : (
                      <div className="otv-dock-popover-empty">
                        {modelSearch.trim()
                          ? tx('未找到匹配「{0}」的模型', 'No models matching "{0}"', [modelSearch.trim()])
                          : tx('当前分类暂无可用模型', 'No models available in this category')}
                      </div>
                    )}
                  </div>
                  {modelTab === 'video' && !filteredModels.some((m) => m.providerId === 'local-minimax-h3') && (
                    <div
                      style={{
                        marginTop: 'var(--od-space-8)',
                        paddingTop: 'var(--od-space-8)',
                        borderTop: '1px solid var(--otv-border-subtle)',
                      }}
                    >
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        style={{ width: '100%', justifyContent: 'space-between', fontSize: 'var(--od-text-xs)' }}
                        onClick={() => {
                          setOpenPop(null);
                          useAppStore.getState().openSettings('local-h3');
                        }}
                      >
                        <span>
                          {tx('本地免费 MiniMax H3 ($0/s)', 'Local Free MiniMax H3 ($0/s)')}
                        </span>
                        <span style={{ opacity: 0.75 }}>
                          {tx('去启动 / 查看进度 →', 'Setup / Status →')}
                        </span>
                      </Button>
                    </div>
                  )}
                </DockPopoverPortal>
              )}
            </div>

            <span className="otv-dock-sep" aria-hidden="true" />

            {/* Mode Picker */}
            <div className="otv-popover-anchor" style={{ flexShrink: 0 }}>
              <Button
                ref={triggerRefHandlers.modes}
                type="button"
                variant="plain"
                className="otv-dock-inline-btn"
                aria-expanded={openPop?.kind === 'modes'}
                data-testid="dock-modes-btn"
                onClick={() =>
                  setOpenPop((prev) => (prev?.kind === 'modes' ? null : { kind: 'modes' }))
                }
              >
                <span>{currentModeLabel}</span>
                <ChevronDown size={11} className="otv-subtle" aria-hidden="true" />
              </Button>
              {openPop?.kind === 'modes' && (
                <DockPopoverPortal
                  kind="modes"
                  triggerRefs={triggerRefs}
                  dockRef={dockRef}
                  popoverRef={popoverRef}
                  anchorStyle={anchorStyle}
                  className="otv-dock-popover-modes"
                  dataTestId="dock-modes-popover"
                >
                  {modeOptions.length > 0 ? (
                    modeOptions.map((m) => (
                      <Button
                        key={m.id}
                        type="button"
                        variant="plain"
                        className={cn('otv-mention-item', selectedMode === m.id && 'active')}
                        onClick={() => handleSelectMode(m.id)}
                      >
                        <span>{m.label}</span>
                        {selectedMode === m.id && <Check size={13} aria-hidden="true" />}
                      </Button>
                    ))
                  ) : (
                    <div className="otv-dock-popover-empty">
                      {tx('暂无可用模式', 'No modes available')}
                    </div>
                  )}
                </DockPopoverPortal>
              )}
            </div>

            <span className="otv-dock-sep" aria-hidden="true" />

            {/* Aspect / Resolution / Duration / Audio Popover */}
            <div className="otv-popover-anchor" style={{ flexShrink: 0 }}>
              <Button
                ref={triggerRefHandlers.params}
                type="button"
                variant="plain"
                className="otv-dock-inline-btn"
                aria-expanded={openPop?.kind === 'params'}
                onClick={() =>
                  setOpenPop((prev) => (prev?.kind === 'params' ? null : { kind: 'params' }))
                }
                data-testid="dock-params-btn"
              >
                <SlidersHorizontal size={12} aria-hidden="true" />
                <span>
                  {isAudioNode
                    ? supportsTtsVoice
                      ? `${node.data.voiceId ?? node.data.speakerVoice ?? 'Zephyr'} · ${audioTrackRoleLabel}`
                      : `${audioTrackRoleLabel}${node.data.durationSec ? ` · ${node.data.durationSec}s` : ''}`
                    : `${aspectLabel}${node.type === 'video' || node.type === 'image' ? ` · ${(node.data.resolution ?? allowedResolutions[0] ?? (node.type === 'image' ? '1K' : '720p')).toUpperCase()}` : ''}${node.type === 'video' ? ` · ${node.data.durationSec ?? allowedDurations[0] ?? 5}s` : ''}`}
                </span>
              </Button>

              {openPop?.kind === 'params' && (
                <DockPopoverPortal
                  kind="params"
                  triggerRefs={triggerRefs}
                  dockRef={dockRef}
                  popoverRef={popoverRef}
                  anchorStyle={anchorStyle}
                  className="otv-dock-popover-params"
                  dataTestId="dock-params-popover"
                >
                  <div className="otv-form-stack" style={{ gap: 'var(--od-space-10)' }}>
                    {takes.length > 1 && (
                      <div className="otv-form-row">
                        <span>{tx('生成版本', 'Takes')}</span>
                        <div className="otv-node-takes">
                          {takes.map((take, index) => (
                            <Button
                              key={take.id}
                              type="button"
                              variant="plain"
                              className={cn('otv-chip', currentTake === index && 'active')}
                              aria-pressed={currentTake === index}
                              disabled={isRunning}
                              onClick={() => void selectNodeTake(node.id, index)}
                            >
                              v{index + 1}
                            </Button>
                          ))}
                        </div>
                      </div>
                    )}
                    {cost != null && cost > 0 && (
                      <div className="otv-form-row">
                        <span>{tx('当前版本费用', 'Current take cost')}</span>
                        <span>${cost.toFixed(4)}</span>
                      </div>
                    )}
                    {!isAudioNode && (
                      <div>
                        <div className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)', marginBottom: 'var(--od-space-4)' }}>
                          {tx('画幅比例', 'Aspect Ratio')}
                        </div>
                        <div style={{ display: 'flex', gap: 'var(--od-space-4)', flexWrap: 'wrap' }}>
                          {followsFirstFrame ? (
                            <span>{translations.workspace.firstFrameRatioHint}</span>
                          ) : allowedAspectRatios.map((ar) => (
                            <Button
                              key={ar}
                              type="button"
                              variant="plain"
                              className={cn('otv-chip', node.data.aspectRatio === ar && 'active')}
                              onClick={() => {
                                const nextAspect = ar as AspectRatio;
                                const reconciled = reconcileNodeParamsForModel(
                                  node.type,
                                  { ...node.data, aspectRatio: nextAspect },
                                  effectiveModel,
                                );
                                updateNode(node.id, { aspectRatio: nextAspect, ...reconciled });
                              }}
                            >
                              {ar === 'auto' ? (tx('自适应', 'Auto')) : ar}
                            </Button>
                          ))}
                        </div>
                      </div>
                    )}

                    {(node.type === 'image' || node.type === 'video') && allowedResolutions.length > 0 && (
                      <div>
                        <div className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)', marginBottom: 'var(--od-space-4)' }}>
                          {tx('输出分辨率', 'Resolution')}
                        </div>
                        <div style={{ display: 'flex', gap: 'var(--od-space-4)', flexWrap: 'wrap' }}>
                          {allowedResolutions.map((res) => (
                            <Button
                              key={res}
                              type="button"
                              variant="plain"
                              className={cn(
                                'otv-chip',
                                (node.data.resolution ?? '').toLowerCase() === res.toLowerCase() && 'active',
                              )}
                              onClick={() => updateNode(node.id, { resolution: res })}
                            >
                              {res.toUpperCase()}
                            </Button>
                          ))}
                        </div>
                      </div>
                    )}

                    {node.type === 'video' && (
                      <>
                        <div>
                          <div className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)', marginBottom: 'var(--od-space-4)' }}>
                            {tx('片段时长', 'Duration')}
                          </div>
                          {allowedDurations.length <= 8 ? (
                            <div style={{ display: 'flex', gap: 'var(--od-space-4)', flexWrap: 'wrap' }}>
                              {allowedDurations.map((sec) => (
                                <Button
                                  key={sec}
                                  type="button"
                                  variant="plain"
                                  className={cn('otv-chip', (node.data.durationSec ?? allowedDurations[0] ?? 5) === sec && 'active')}
                                  onClick={() => updateNode(node.id, { durationSec: sec })}
                                >
                                  {sec}s
                                </Button>
                              ))}
                            </div>
                          ) : (
                            <SelectDropdown
                              size="xs"
                              value={String(node.data.durationSec ?? effectiveModel?.capabilities?.defaultDuration ?? allowedDurations[0])}
                              onValueChange={(val) => updateNode(node.id, { durationSec: Number(val) })}
                              ariaLabel={tx('片段时长', 'Duration')}
                              options={allowedDurations.map((sec) => ({ value: String(sec), label: `${sec}s` }))}
                            />
                          )}
                        </div>

                        <div className="otv-form-row">
                          <span style={{ fontSize: 'var(--od-text-sm)' }}>{tx('生成原生声音', 'Generate Audio')}</span>
                          <Button
                            type="button"
                            variant="plain"
                            className={cn('otv-chip', node.data.generateAudio && 'active')}
                            onClick={() => updateNode(node.id, { generateAudio: !node.data.generateAudio })}
                          >
                            {node.data.generateAudio ? (
                              <Volume2 size={12} aria-hidden="true" />
                            ) : (
                              <VolumeX size={12} aria-hidden="true" />
                            )}
                            <span>{node.data.generateAudio ? (tx('开启', 'On')) : tx('关闭', 'Off')}</span>
                          </Button>
                        </div>
                      </>
                    )}

                    {node.type === 'audio' && (
                      <>
                        {supportsTtsVoice ? (
                          <div>
                            <div className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)', marginBottom: 'var(--od-space-4)' }}>
                              {tx('配音音色', 'Speaker Voice')}
                            </div>
                            <div style={{ display: 'flex', gap: 'var(--od-space-4)', flexWrap: 'wrap' }}>
                              {['Zephyr', 'Puck', 'Kore', 'Fenrir', 'Aoede'].map((v) => (
                                <Button
                                  key={v}
                                  type="button"
                                  variant="plain"
                                  className={cn('otv-chip', (node.data.voiceId ?? node.data.speakerVoice ?? 'Zephyr') === v && 'active')}
                                  onClick={() => updateNode(node.id, { voiceId: v, speakerVoice: v })}
                                >
                                  {v}
                                </Button>
                              ))}
                            </div>
                          </div>
                        ) : (
                          <div>
                            <div className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)', marginBottom: 'var(--od-space-4)' }}>
                              {tx('音频时长', 'Audio Duration')}
                            </div>
                            <div style={{ display: 'flex', gap: 'var(--od-space-4)', flexWrap: 'wrap' }}>
                              {[3, 5, 10, 15].map((sec) => (
                                <Button
                                  key={sec}
                                  type="button"
                                  variant="plain"
                                  className={cn('otv-chip', (node.data.durationSec ?? 5) === sec && 'active')}
                                  onClick={() => updateNode(node.id, { durationSec: sec })}
                                >
                                  {sec}s
                                </Button>
                              ))}
                            </div>
                          </div>
                        )}

                        <div>
                          <div className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)', marginBottom: 'var(--od-space-2)' }}>
                            {tx('剪辑音轨用途', 'Timeline Track Role')}
                          </div>
                          <div className="otv-muted" style={{ fontSize: 'var(--od-text-xs)', marginBottom: 'var(--od-space-6)' }}>
                            {tx('仅用于成片剪辑混音归类，切换生成能力请使用上方模式菜单', 'Controls stitch track mixing only; use Mode above to switch TTS/SFX/BGM')}
                          </div>
                          <div style={{ display: 'flex', gap: 'var(--od-space-4)', flexWrap: 'wrap' }}>
                            {(
                              [
                                { id: 'voiceover', label: tx('人声对白轨', 'Voiceover') },
                                { id: 'bgm', label: tx('背景音乐轨', 'BGM') },
                                { id: 'sfx', label: tx('场景音效轨', 'SFX') },
                              ] as const
                            ).map((tk) => (
                              <Button
                                key={tk.id}
                                type="button"
                                variant="plain"
                                className={cn('otv-chip', (node.data.audioTrackKind ?? 'voiceover') === tk.id && 'active')}
                                onClick={() => updateNode(node.id, { audioTrackKind: tk.id })}
                              >
                                {tk.label}
                              </Button>
                            ))}
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                </DockPopoverPortal>
              )}
            </div>
          </div>

          <span className={cn('otv-dock-run-wrap', isRunning && 'is-running')}>
            <Button
              type="button"
              variant="primary"
              size="xs"
              className="otv-dock-run-btn"
              data-testid="dock-run-btn"
              loading={isRunning}
              icon={isRunning ? undefined : <Zap size={13} aria-hidden="true" />}
              onClick={handleRun}
            >
              <span>
                {node.type === 'editor'
                  ? tx('合并导出', 'Stitch')
                  : tx('生成', 'Generate')}
                {estimatedCost > 0 ? ` ~$${estimatedCost.toFixed(3)}` : ''}
              </span>
            </Button>
          </span>
        </div>
      </div>
    </div>
  );
};
