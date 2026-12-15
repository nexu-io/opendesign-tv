import { getNodeOutputPorts } from './canvas-ports.ts';
import { getFrameReferenceConflictModel } from './model-capabilities.ts';
import { isSeedanceModel } from './compatible-provider.ts';
import { findCuratedModel, resolveModelAlias } from './model-presets.ts';
import type {
  AssetRef,
  AssetRole,
  CanvasDocument,
  CanvasNode,
  CanvasNodeData,
  ModelDescriptor,
  NodeType,
  StoryEntity,
} from './types.ts';

export type NormalizedImageMode = 'text-to-image' | 'image-to-image' | 'upscale';

export type NormalizedVideoMode =
  | 'text-to-video'
  | 'image-to-video'
  | 'first-last-frame'
  | 'reference-to-video'
  | 'video-extend'
  | 'video-to-video'
  | 'upscale'
  | 'lipsync';

export type NormalizedAudioMode =
  | 'text-to-speech'
  | 'text-to-sfx'
  | 'text-to-music';

export type NodeValidationLocale = 'zh-CN' | 'en-US';

export type NodeValidationReasonCode =
  | 'text_missing_input'
  | 'script_missing_input'
  | 'director_missing_input'
  | 'image_t2i_missing_prompt'
  | 'image_i2i_missing_source'
  | 'image_upscale_missing_source'
  | 'video_t2v_missing_prompt'
  | 'video_i2v_missing_first_frame'
  | 'video_frame_reference_conflict'
  | 'video_flf_missing_frames'
  | 'video_flf_missing_first_frame'
  | 'video_flf_missing_last_frame'
  | 'video_ref_missing_image'
  | 'video_extend_missing_video'
  | 'video_upscale_missing_video'
  | 'video_v2v_missing_video'
  | 'video_lipsync_missing_video_and_audio'
  | 'video_lipsync_missing_video'
  | 'video_lipsync_missing_audio'
  | 'audio_tts_missing_text'
  | 'audio_sfx_missing_prompt'
  | 'audio_bgm_missing_prompt'
  | 'editor_missing_media';

export interface NodeValidationIssue {
  code: NodeValidationReasonCode;
  message: string;
  nodeId: string;
  nodeType: NodeType;
  mode?: string;
}

export interface ResolvedNodeValidationInput {
  node: CanvasNode;
  videoMode?: NormalizedVideoMode;
  combinedPrompt: string;
  directImageCount: number;
  hasDirectFirstFrame: boolean;
  hasDirectLastFrame: boolean;
  hasExtraReference?: boolean;
  directVideoCount: number;
  directAudioCount: number;
}

const VALIDATION_MESSAGES: Record<
  NodeValidationReasonCode,
  { zh: string; en: string }
> = {
  text_missing_input: {
    zh: '文本节点缺少有效输入，请先填写正文/提示词、选择预设或连接有内容的上游节点。',
    en: 'Text node is missing valid input. Enter text/prompt, choose a preset, or connect an upstream node with content.',
  },
  script_missing_input: {
    zh: '剧本节点缺少有效输入，请先填写故事创意/提示词或连接有内容的上游节点。',
    en: 'Script node is missing valid input. Enter a story prompt or connect an upstream text node.',
  },
  director_missing_input: {
    zh: '导演节点缺少有效输入，请先填写剧情创意/提示词或连接有内容的上游节点。',
    en: 'Director node is missing valid input. Enter a story prompt or connect an upstream text node.',
  },
  image_t2i_missing_prompt: {
    zh: '文生图模式缺少有效提示词，请输入画面描述或连接上游文本节点。',
    en: 'Text-to-image requires a prompt or an upstream text node.',
  },
  image_i2i_missing_source: {
    zh: '图生图需要连接上游图片节点或上传原图。',
    en: 'Image-to-image requires an upstream image node or an uploaded source image.',
  },
  image_upscale_missing_source: {
    zh: '图片高清放大需要连接上游图片节点或上传原图。',
    en: 'Image upscale requires an upstream image node or an uploaded source image.',
  },
  video_t2v_missing_prompt: {
    zh: '文生视频模式缺少有效提示词，请输入画面描述或连接上游文本节点。',
    en: 'Text-to-video requires a prompt or an upstream text node.',
  },
  video_i2v_missing_first_frame: {
    zh: '首帧生视频需要连接上游图片节点或上传首帧图片。',
    en: 'Image-to-video requires an upstream image node or an uploaded first-frame image.',
  },
  video_frame_reference_conflict: {
    zh: '图生视频不支持首帧或尾帧与参考图混用。请移除多余参考图、关闭角色一致性参考，或切换到多参考图模式（如 Magi-2 的全能参考）。',
    en: 'cannot mix first or last frames with reference images. Remove extra images, disable character references, or use reference-to-video (e.g. Magi-2).',
  },
  video_flf_missing_frames: {
    zh: '首尾帧模式需要提供首帧和尾帧图片，请连接上游图片节点或上传首尾帧。',
    en: 'First-last-frame mode requires both first and last frame images.',
  },
  video_flf_missing_first_frame: {
    zh: '首尾帧模式缺少首帧图片，请补充连接或上传首帧图片。',
    en: 'First-last-frame mode is missing the first frame image.',
  },
  video_flf_missing_last_frame: {
    zh: '首尾帧模式缺少尾帧图片，请提供首帧和尾帧两张图片。',
    en: 'First-last-frame mode is missing the last frame image. Provide both first and last frames.',
  },
  video_ref_missing_image: {
    zh: '全能参考视频模式需要连接上游图片节点或上传参考图。',
    en: 'Reference-to-video requires an upstream image node or an uploaded reference image.',
  },
  video_extend_missing_video: {
    zh: '视频续写模式需要连接上游视频节点或上传源视频。',
    en: 'Video extend requires an upstream video node or an uploaded source video.',
  },
  video_upscale_missing_video: {
    zh: '视频超分模式需要连接上游视频节点或上传源视频。',
    en: 'Video upscale requires an upstream video node or an uploaded source video.',
  },
  video_v2v_missing_video: {
    zh: '视频重绘模式需要连接上游视频节点或上传源视频。',
    en: 'Video-to-video requires an upstream video node or an uploaded source video.',
  },
  video_lipsync_missing_video_and_audio: {
    zh: 'Lip-Sync 模式需要上游同时连接视频片段与音频/配音节点。',
    en: 'Lip-Sync requires both a source video and an audio track.',
  },
  video_lipsync_missing_video: {
    zh: 'Lip-Sync 模式缺少源视频，请连接上游视频节点或上传视频。',
    en: 'Lip-Sync is missing a source video.',
  },
  video_lipsync_missing_audio: {
    zh: 'Lip-Sync 模式缺少音频，请连接上游音频/配音节点或上传音频。',
    en: 'Lip-Sync is missing an audio track.',
  },
  audio_tts_missing_text: {
    zh: '配音模式缺少有效台词，请输入台词/提示词或连接上游文本节点。',
    en: 'Text-to-speech requires dialogue text, a prompt, or an upstream text node.',
  },
  audio_sfx_missing_prompt: {
    zh: '音效生成模式缺少有效描述，请输入音效提示词或连接上游文本节点。',
    en: 'SFX mode requires a sound effect prompt or an upstream text node.',
  },
  audio_bgm_missing_prompt: {
    zh: '背景音乐模式缺少有效描述，请输入音乐提示词或连接上游文本节点。',
    en: 'Music/BGM mode requires a music prompt or an upstream text node.',
  },
  editor_missing_media: {
    zh: '剪辑器节点缺少上游视频或图片片段。',
    en: 'Editor node requires at least one upstream video or image clip.',
  },
};

function validationMessage(
  code: NodeValidationReasonCode,
  locale: NodeValidationLocale,
): string {
  const entry = VALIDATION_MESSAGES[code];
  return locale === 'en-US' ? entry.en : entry.zh;
}

/** English sentence that follows the model name in `videoFrameReferenceError` (for UI translation). */
export const VIDEO_FRAME_REFERENCE_CONFLICT_EN = VALIDATION_MESSAGES.video_frame_reference_conflict.en;

export function videoFrameReferenceError(
  modelId?: string,
  model?: ModelDescriptor,
  locale: NodeValidationLocale = 'zh-CN',
): string | undefined {
  const name = getFrameReferenceConflictModel(resolveModelAlias(modelId ?? ''), model);
  if (name) return `${name} ${validationMessage('video_frame_reference_conflict', locale)}`;
}

function parseExplicitImageMode(mode?: string): NormalizedImageMode | undefined {
  const modeLower = (mode ?? '').trim().toLowerCase();
  if (!modeLower) return undefined;
  if (
    modeLower === 'upscale' ||
    modeLower === 'image-upscale' ||
    modeLower === 'image_upscale'
  ) {
    return 'upscale';
  }
  if (
    modeLower === 'image-to-image' ||
    modeLower === 'image_to_image' ||
    modeLower === 'edit' ||
    modeLower === 'multi_ref_i2i' ||
    modeLower === 'i2i' ||
    modeLower === 'inpaint'
  ) {
    return 'image-to-image';
  }
  if (
    modeLower === 'text-to-image' ||
    modeLower === 'text_to_image' ||
    modeLower === 't2i'
  ) {
    return 'text-to-image';
  }
  return undefined;
}

export function normalizeImageMode(
  mode?: string,
  model?: string,
): NormalizedImageMode {
  const explicitMode = parseExplicitImageMode(mode);
  const modelLower = resolveModelAlias(model ?? '').toLowerCase();

  // Specialized image models cannot be downgraded to text-to-image by a stale default mode.
  if (modelLower.includes('upscal')) {
    return explicitMode === 'image-to-image' ? 'image-to-image' : 'upscale';
  }
  if (
    modelLower.includes('/edit') ||
    modelLower.includes('image-to-image') ||
    modelLower.includes('image_to_image')
  ) {
    return explicitMode === 'upscale' ? 'upscale' : 'image-to-image';
  }

  return explicitMode ?? 'text-to-image';
}

function parseExplicitVideoMode(mode?: string): NormalizedVideoMode | undefined {
  const modeLower = (mode ?? '').trim().toLowerCase();
  if (!modeLower) return undefined;
  if (
    modeLower === 'lipsync' ||
    modeLower === 'lip-sync' ||
    modeLower === 'lip_sync'
  ) {
    return 'lipsync';
  }
  if (
    modeLower === 'upscale' ||
    modeLower === 'video-upscale' ||
    modeLower === 'video_upscale'
  ) {
    return 'upscale';
  }
  if (
    modeLower === 'extend' ||
    modeLower === 'video-extend' ||
    modeLower === 'video_extend'
  ) {
    return 'video-extend';
  }
  if (
    modeLower === 'video-to-video' ||
    modeLower === 'video_to_video' ||
    modeLower === 'v2v'
  ) {
    return 'video-to-video';
  }
  if (
    modeLower === 'first-last-frame' ||
    modeLower === 'first_last_frame' ||
    modeLower === 'first-last-frame-to-video' ||
    modeLower === 'first_last_frame_to_video' ||
    modeLower === 'flf'
  ) {
    return 'first-last-frame';
  }
  if (
    modeLower === 'reference-to-video' ||
    modeLower === 'reference_to_video' ||
    modeLower === 'ref2v'
  ) {
    return 'reference-to-video';
  }
  if (
    modeLower === 'image-to-video' ||
    modeLower === 'image_to_video' ||
    modeLower === 'i2v'
  ) {
    return 'image-to-video';
  }
  if (
    modeLower === 'text-to-video' ||
    modeLower === 'text_to_video' ||
    modeLower === 't2v'
  ) {
    return 'text-to-video';
  }
  return undefined;
}

export function normalizeVideoMode(
  mode?: string,
  model?: string,
  hasDirectImage?: boolean,
): NormalizedVideoMode {
  const explicitMode = parseExplicitVideoMode(mode);
  const resolvedModelId = resolveModelAlias(model ?? '');
  const modelLower = resolvedModelId.toLowerCase();
  const curated = resolvedModelId ? findCuratedModel(resolvedModelId) : undefined;
  const modelSupportsI2V =
    Boolean(curated?.supportedModes?.includes('image-to-video')) ||
    modelLower.includes('ref2va');

  // Unambiguous specialized models enforce their required mode even if node.data.mode holds a stale default.
  if (modelLower.includes('lipsync')) return 'lipsync';
  if (modelLower.includes('video-upscaler') || modelLower.includes('upscal')) {
    return 'upscale';
  }
  if (modelLower.includes('video-extend')) return 'video-extend';
  if (modelLower.includes('video-to-video')) return 'video-to-video';
  if (
    modelLower.includes('reference-to-video') ||
    modelLower.includes('ref2v')
  ) {
    return explicitMode === 'image-to-video' && modelSupportsI2V
      ? 'image-to-video'
      : 'reference-to-video';
  }
  if (modelLower.includes('first-last-frame')) {
    return explicitMode === 'image-to-video' && modelSupportsI2V
      ? 'image-to-video'
      : 'first-last-frame';
  }

  if (explicitMode) {
    // Default new video nodes start with mode='image-to-video'; if user picks a dedicated T2V model, honor T2V.
    if (explicitMode === 'image-to-video' && modelLower.includes('text-to-video')) {
      return 'text-to-video';
    }
    return explicitMode;
  }

  if (modelLower.includes('image-to-video')) return 'image-to-video';
  if (modelLower.includes('text-to-video')) return 'text-to-video';

  return hasDirectImage ? 'image-to-video' : 'text-to-video';
}

function parseExplicitAudioMode(mode?: string): NormalizedAudioMode | undefined {
  const modeLower = (mode ?? '').trim().toLowerCase();
  if (!modeLower) return undefined;
  if (
    modeLower === 'text-to-sfx' ||
    modeLower === 'text_to_sfx' ||
    modeLower === 'sfx' ||
    modeLower === 'text-to-sound-effects' ||
    modeLower === 'sound-effects'
  ) {
    return 'text-to-sfx';
  }
  if (
    modeLower === 'text-to-music' ||
    modeLower === 'text_to_music' ||
    modeLower === 'bgm' ||
    modeLower === 'music'
  ) {
    return 'text-to-music';
  }
  if (
    modeLower === 'text-to-speech' ||
    modeLower === 'text_to_speech' ||
    modeLower === 'tts' ||
    modeLower === 'voiceover'
  ) {
    return 'text-to-speech';
  }
  return undefined;
}

export function normalizeAudioMode(
  mode?: string,
  audioTrackKind?: CanvasNodeData['audioTrackKind'],
  model?: string,
): NormalizedAudioMode {
  const explicitMode = parseExplicitAudioMode(mode);
  const modelLower = resolveModelAlias(model ?? '').toLowerCase();

  if (modelLower.includes('sfx') || modelLower.includes('sound-effects')) {
    return 'text-to-sfx';
  }
  if (modelLower.includes('music')) {
    return 'text-to-music';
  }

  if (explicitMode) return explicitMode;

  if (audioTrackKind === 'sfx') return 'text-to-sfx';
  if (audioTrackKind === 'bgm') return 'text-to-music';
  if (audioTrackKind === 'voiceover') return 'text-to-speech';

  return 'text-to-speech';
}

export function applyNodeOverrides(
  node: CanvasNode,
  overrides?: Record<string, unknown>,
): CanvasNode {
  if (!overrides) return node;
  const definedPatch: Record<string, unknown> = {};
  let hasAny = false;
  for (const [key, value] of Object.entries(overrides)) {
    if (value !== undefined) {
      definedPatch[key] = value;
      hasAny = true;
    }
  }
  if (!hasAny) return node;
  return {
    ...node,
    data: {
      ...node.data,
      ...definedPatch,
    },
  };
}

export function resolveFirstLastFrameEntries<
  T extends { key: string; role?: AssetRole; targetHandle?: string },
>(entries: readonly T[]): { firstFrame?: T; lastFrame?: T } {
  if (entries.length === 0) return {};

  const handleFirst = entries.find((entry) => entry.targetHandle === 'first_frame');
  const handleLast = entries.find((entry) => entry.targetHandle === 'last_frame');

  // Only legacy handles (absent or 'in') and local inputAssets (no handle) participate in
  // implicit first/last frame fallback; semantic 'ref_image' and unknown handles never do.
  const legacyEntries = entries.filter(
    (entry) => !entry.targetHandle || entry.targetHandle === 'in',
  );

  const dedupeByKey = (list: readonly T[]): T[] => {
    const out: T[] = [];
    const seen = new Set<string>();
    for (const item of list) {
      if (!seen.has(item.key)) {
        seen.add(item.key);
        out.push(item);
      }
    }
    return out;
  };

  const uniqueLegacy = dedupeByKey(legacyEntries);

  const explicitRoleEnd = legacyEntries.find((entry) => entry.role === 'end_frame');
  const explicitRoleFirst = uniqueLegacy.find((entry) => entry.role === 'first_frame');

  const endBoundaryKey = (handleLast ?? explicitRoleEnd)?.key;
  const firstFrame =
    handleFirst ??
    explicitRoleFirst ??
    uniqueLegacy.find((entry) => entry.key !== endBoundaryKey);

  const roleEndAfterFirst = legacyEntries.find(
    (entry) =>
      entry.role === 'end_frame' &&
      entry !== firstFrame &&
      (entry.key !== firstFrame?.key || firstFrame?.role === 'first_frame'),
  );

  const lastFrame =
    handleLast ??
    roleEndAfterFirst ??
    (firstFrame
      ? uniqueLegacy.find((entry) => entry.key !== firstFrame.key)
      : undefined);

  return { firstFrame, lastFrame };
}

export function validateResolvedNodeInputs(
  input: ResolvedNodeValidationInput,
  locale: NodeValidationLocale = 'zh-CN',
): NodeValidationIssue | null {
  const { node } = input;
  const trimmedPrompt = input.combinedPrompt.trim();

  const makeIssue = (
    code: NodeValidationReasonCode,
    mode?: string,
  ): NodeValidationIssue => ({
    code,
    message: validationMessage(code, locale),
    nodeId: node.id,
    nodeType: node.type,
    ...(mode ? { mode } : {}),
  });

  switch (node.type) {
    case 'text': {
      if (!trimmedPrompt) {
        return makeIssue('text_missing_input');
      }
      return null;
    }
    case 'script': {
      const modeLower = (node.data.mode ?? '').trim().toLowerCase();
      if (modeLower === 'manual' && (node.data.scriptShots?.length ?? 0) > 0) {
        return null;
      }
      if (!trimmedPrompt) {
        return makeIssue('script_missing_input', modeLower || undefined);
      }
      return null;
    }
    case 'director': {
      if (!trimmedPrompt) {
        return makeIssue('director_missing_input');
      }
      return null;
    }
    case 'image': {
      const imageMode = normalizeImageMode(node.data.mode, node.data.model);
      if (imageMode === 'text-to-image') {
        if (!trimmedPrompt) {
          return makeIssue('image_t2i_missing_prompt', imageMode);
        }
        return null;
      }
      if (imageMode === 'image-to-image') {
        if (input.directImageCount < 1) {
          return makeIssue('image_i2i_missing_source', imageMode);
        }
        return null;
      }
      if (imageMode === 'upscale') {
        if (input.directImageCount < 1) {
          return makeIssue('image_upscale_missing_source', imageMode);
        }
        return null;
      }
      return null;
    }
    case 'video': {
      const videoMode = input.videoMode ?? normalizeVideoMode(
        node.data.mode,
        node.data.model,
        input.directImageCount > 0,
      );
      if (videoMode === 'text-to-video') {
        if (!trimmedPrompt) {
          return makeIssue('video_t2v_missing_prompt', videoMode);
        }
        return null;
      }
      if (
        (videoMode === 'image-to-video' || videoMode === 'first-last-frame') &&
        input.hasDirectFirstFrame && input.hasExtraReference
      ) {
        const message = videoFrameReferenceError(node.data.model, undefined, locale);
        if (message) return { ...makeIssue('video_frame_reference_conflict', videoMode), message };
      }
      if (videoMode === 'image-to-video') {
        if (!input.hasDirectFirstFrame) {
          return makeIssue('video_i2v_missing_first_frame', videoMode);
        }
        return null;
      }
      if (videoMode === 'first-last-frame') {
        if (!input.hasDirectFirstFrame && !input.hasDirectLastFrame) {
          return makeIssue('video_flf_missing_frames', videoMode);
        }
        if (!input.hasDirectFirstFrame) {
          return makeIssue('video_flf_missing_first_frame', videoMode);
        }
        if (!input.hasDirectLastFrame) {
          return makeIssue('video_flf_missing_last_frame', videoMode);
        }
        return null;
      }
      if (videoMode === 'reference-to-video') {
        if (input.directImageCount < 1) {
          return makeIssue('video_ref_missing_image', videoMode);
        }
        return null;
      }
      if (videoMode === 'video-extend') {
        if (input.directVideoCount < 1) {
          return makeIssue('video_extend_missing_video', videoMode);
        }
        return null;
      }
      if (videoMode === 'upscale') {
        if (input.directVideoCount < 1) {
          return makeIssue('video_upscale_missing_video', videoMode);
        }
        return null;
      }
      if (videoMode === 'video-to-video') {
        if (input.directVideoCount < 1) {
          return makeIssue('video_v2v_missing_video', videoMode);
        }
        return null;
      }
      if (videoMode === 'lipsync') {
        if (input.directVideoCount < 1 && input.directAudioCount < 1) {
          return makeIssue('video_lipsync_missing_video_and_audio', videoMode);
        }
        if (input.directVideoCount < 1) {
          return makeIssue('video_lipsync_missing_video', videoMode);
        }
        if (input.directAudioCount < 1) {
          return makeIssue('video_lipsync_missing_audio', videoMode);
        }
        return null;
      }
      return null;
    }
    case 'audio': {
      const audioMode = normalizeAudioMode(
        node.data.mode,
        node.data.audioTrackKind,
        node.data.model,
      );
      if (audioMode === 'text-to-speech') {
        const dialogueText = (node.data.dialogueText ?? '').trim();
        if (!dialogueText && !trimmedPrompt) {
          return makeIssue('audio_tts_missing_text', audioMode);
        }
        return null;
      }
      if (audioMode === 'text-to-sfx') {
        if (!trimmedPrompt) {
          return makeIssue('audio_sfx_missing_prompt', audioMode);
        }
        return null;
      }
      if (audioMode === 'text-to-music') {
        if (!trimmedPrompt) {
          return makeIssue('audio_bgm_missing_prompt', audioMode);
        }
        return null;
      }
      return null;
    }
    case 'editor': {
      if (input.directVideoCount < 1 && input.directImageCount < 1) {
        return makeIssue('editor_missing_media');
      }
      return null;
    }
    case 'stage3d':
      return null;
  }
}

function hasAnyVisualPreset(node: CanvasNode): boolean {
  const presets = node.data.presets;
  if (!presets) return false;
  return Boolean(
    presets.styleId ||
      presets.paletteId ||
      presets.compositionId ||
      presets.rhythmId ||
      presets.cameraId ||
      (presets.characterIds && presets.characterIds.length > 0),
  );
}

function hasConsistencyPrompt(
  canvas: CanvasDocument | undefined,
  node: CanvasNode,
  entities?: readonly StoryEntity[],
): boolean {
  const lock = canvas?.consistencyLock;
  if (!lock?.locked || (node.type !== 'image' && node.type !== 'video')) {
    return false;
  }
  if (lock.stylePrompt?.trim() || lock.styleId || lock.paletteId) {
    return true;
  }
  const characterIds = lock.characterIds ?? [];
  if (characterIds.length === 0) return false;
  if (!entities) return true;
  const entityById = new Map(entities.map((entity) => [entity.id, entity]));
  return characterIds.some((charId) => {
    const entity = entityById.get(charId);
    if (entity) return Boolean(entity.visualPrompt?.trim());
    // Non-entity IDs may reference a MaterialPreset character snippet.
    return true;
  });
}

function getOrderedIncomingEntries(
  canvas: CanvasDocument | undefined,
  nodeId: string,
): Array<{ edge: CanvasDocument['edges'][number]; source: CanvasNode }> {
  if (!canvas) return [];
  const byId = new Map(canvas.nodes.map((n) => [n.id, n]));
  return canvas.edges
    .filter((edge) => edge.target === nodeId)
    .map((edge) => ({ edge, source: byId.get(edge.source) }))
    .filter(
      (entry): entry is { edge: CanvasDocument['edges'][number]; source: CanvasNode } =>
        Boolean(entry.source),
    )
    .sort((a, b) => {
      const dy = a.source.position.y - b.source.position.y;
      if (Math.abs(dy) > 20) return dy;
      const dx = a.source.position.x - b.source.position.x;
      if (dx !== 0) return dx;
      return a.edge.id.localeCompare(b.edge.id);
    });
}

function assetEntryKey(ref: AssetRef): string {
  return ref.relativePath?.trim() || '';
}

function isFramePort(handle?: string | null): boolean {
  return handle === 'first_frame' || handle === 'last_frame';
}

export function connectedImageAssets(source: CanvasNode, targetType: NodeType, handle?: string): AssetRef[] | undefined {
  const { outputAssets, inputAssets, stage3d } = source.data;
  if (source.type === 'image') {
    if (outputAssets?.length) return outputAssets;
    const inputs = inputAssets ?? [];
    return targetType === 'video' && isFramePort(handle) ? inputs.filter(ref => ref.role !== 'reference') : inputs;
  }
  if (source.type !== 'stage3d' || targetType !== 'video') return;
  if (outputAssets?.length) return outputAssets;
  const cameras = stage3d?.cameras ?? [];
  const camera = cameras.find(pin => pin.id === stage3d?.activeCameraId) ?? cameras[0];
  if (camera?.lastCapturePath) {
    return [{ id: camera.id, kind: 'image', name: camera.label, relativePath: camera.lastCapturePath, createdAt: '' }];
  }
}

export function resolveCanvasVideoMode(canvas: CanvasDocument | undefined, node: CanvasNode, hasImage = false) {
  const { mode, model, inputAssets } = node.data;
  const seedance = isSeedanceModel(model ?? '');
  const expectsFrame = !hasImage && !parseExplicitVideoMode(mode) && (
    (seedance && inputAssets?.some(asset => asset.kind === 'image')) ||
    getOrderedIncomingEntries(canvas, node.id).some(({ source, edge }) =>
      isFramePort(edge.targetHandle) || (seedance && getNodeOutputPorts(source.type).some(port => port.channel === 'image')))
  );
  return normalizeVideoMode(mode, model, hasImage || expectsFrame);
}

export function validateCanvasNodeInputs(
  canvas: CanvasDocument | undefined,
  node: CanvasNode,
  options: {
    overrides?: Record<string, unknown>;
    locale?: NodeValidationLocale;
    plannedUpstreamNodeIds?: ReadonlySet<string>;
    entities?: readonly StoryEntity[];
  } = {},
): NodeValidationIssue | null {
  const effectiveNode = applyNodeOverrides(node, options.overrides);

  const incomingEntries = getOrderedIncomingEntries(canvas, effectiveNode.id);
  const planned = options.plannedUpstreamNodeIds;

  const promptParts: string[] = [];
  if (effectiveNode.data.prompt?.trim()) {
    promptParts.push(effectiveNode.data.prompt.trim());
  }

  const imageEntries: Array<{ key: string; role?: AssetRole; targetHandle?: string }> = [];
  const seenTextNodeIds = new Set<string>();
  const seenVideoKeys = new Set<string>();
  const seenAudioKeys = new Set<string>();
  let directVideoCount = 0;
  let directAudioCount = 0;

  for (const { edge, source: up } of incomingEntries) {
    const targetHandle = edge.targetHandle?.trim() || undefined;
    const willRunUpstream = Boolean(planned?.has(up.id));
    if (up.type === 'text' || up.type === 'script' || up.type === 'director') {
      if (!seenTextNodeIds.has(up.id)) {
        seenTextNodeIds.add(up.id);
        const txt = (up.data.outputText || up.data.prompt || '').trim();
        if (txt) {
          promptParts.push(txt);
        } else if (willRunUpstream) {
          promptParts.push(`__planned_text__:${up.id}`);
        }
      }
    }
    const imageAssets = connectedImageAssets(up, effectiveNode.type, targetHandle);
    if (imageAssets) {
      if (willRunUpstream) {
        imageEntries.push({ key: `__planned_image__:${up.id}`, targetHandle });
      } else {
        for (const ref of imageAssets) {
          if (ref.kind !== 'image' || !assetEntryKey(ref)) continue;
          imageEntries.push({ key: assetEntryKey(ref), role: ref.role, targetHandle });
        }
      }
    }
    if (up.type === 'video' || up.type === 'editor') {
      if (willRunUpstream) {
        const key = `__planned_video__:${up.id}`;
        if (!seenVideoKeys.has(key)) {
          seenVideoKeys.add(key);
          directVideoCount += 1;
        }
      } else {
        const refs = (
          up.data.outputAssets?.length
            ? up.data.outputAssets
            : up.data.inputAssets ?? []
        ).filter((r) => r.kind === 'video' && Boolean(assetEntryKey(r)));
        for (const ref of refs) {
          const key = `${up.id}:${ref.id}:${ref.relativePath}`;
          if (!seenVideoKeys.has(key)) {
            seenVideoKeys.add(key);
            directVideoCount += 1;
          }
        }
      }
    }
    if (up.type === 'audio') {
      if (willRunUpstream) {
        const key = `__planned_audio__:${up.id}`;
        if (!seenAudioKeys.has(key)) {
          seenAudioKeys.add(key);
          directAudioCount += 1;
        }
      } else {
        const refs = (
          up.data.outputAssets?.length
            ? up.data.outputAssets
            : up.data.inputAssets ?? []
        ).filter((r) => r.kind === 'audio' && Boolean(assetEntryKey(r)));
        for (const ref of refs) {
          const key = `${up.id}:${ref.id}:${ref.relativePath}`;
          if (!seenAudioKeys.has(key)) {
            seenAudioKeys.add(key);
            directAudioCount += 1;
          }
        }
      }
    }
  }

  for (const ownRef of effectiveNode.data.inputAssets ?? []) {
    const key = assetEntryKey(ownRef);
    if (!key) continue;
    if (ownRef.kind === 'image') {
      imageEntries.push({ key, role: ownRef.role });
    } else if (ownRef.kind === 'video') {
      directVideoCount += 1;
    } else if (ownRef.kind === 'audio') {
      directAudioCount += 1;
    }
  }

  if (effectiveNode.type !== 'audio' && hasAnyVisualPreset(effectiveNode)) {
    promptParts.push('__preset__');
  }
  if (hasConsistencyPrompt(canvas, effectiveNode, options.entities)) {
    promptParts.push('__consistency__');
  }

  const { firstFrame, lastFrame } = resolveFirstLastFrameEntries(imageEntries);
  const videoMode = effectiveNode.type === 'video'
    ? resolveCanvasVideoMode(canvas, effectiveNode, imageEntries.length > 0) : undefined;

  return validateResolvedNodeInputs(
    {
      node: effectiveNode,
      videoMode,
      combinedPrompt: promptParts.join('\n\n'),
      directImageCount: imageEntries.length,
      hasDirectFirstFrame: Boolean(firstFrame),
      hasDirectLastFrame: Boolean(lastFrame),
      hasExtraReference: imageEntries.some(({ key }) =>
        key !== firstFrame?.key && (videoMode !== 'first-last-frame' || key !== lastFrame?.key)),
      directVideoCount,
      directAudioCount,
    },
    options.locale ?? 'zh-CN',
  );
}

export function formatWorkflowValidationIssue(
  issue: NodeValidationIssue,
  node: CanvasNode,
  totalNodes: number,
  locale: NodeValidationLocale = 'zh-CN',
): NodeValidationIssue {
  if (totalNodes <= 1) return issue;
  const label = node.data.label?.trim() || node.id;
  return {
    ...issue,
    message:
      locale === 'en-US'
        ? `Node "${label}": ${issue.message}`
        : `节点「${label}」：${issue.message}`,
  };
}

export function validateCanvasWorkflowInputs(
  canvas: CanvasDocument | undefined,
  nodeIds?: readonly string[],
  locale: NodeValidationLocale = 'zh-CN',
  entities?: readonly StoryEntity[],
): NodeValidationIssue | null {
  if (!canvas) return null;
  const targetSet = nodeIds && nodeIds.length > 0 ? new Set(nodeIds) : undefined;
  const nodes = targetSet
    ? canvas.nodes.filter((n) => targetSet.has(n.id))
    : canvas.nodes;
  if (nodes.length === 0) return null;

  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const inDegree = new Map<string, number>();
  const outgoing = new Map<string, string[]>();
  for (const n of nodes) {
    inDegree.set(n.id, 0);
    outgoing.set(n.id, []);
  }
  for (const edge of canvas.edges) {
    if (!nodeMap.has(edge.source) || !nodeMap.has(edge.target)) continue;
    outgoing.get(edge.source)!.push(edge.target);
    inDegree.set(edge.target, (inDegree.get(edge.target) ?? 0) + 1);
  }

  const levels: CanvasNode[][] = [];
  let queue = nodes.filter((n) => (inDegree.get(n.id) ?? 0) === 0);
  let visited = 0;
  while (queue.length > 0) {
    levels.push(queue);
    visited += queue.length;
    const nextQueue: CanvasNode[] = [];
    for (const n of queue) {
      for (const targetId of outgoing.get(n.id) ?? []) {
        const deg = (inDegree.get(targetId) ?? 1) - 1;
        inDegree.set(targetId, deg);
        if (deg === 0) {
          const target = nodeMap.get(targetId);
          if (target) nextQueue.push(target);
        }
      }
    }
    queue = nextQueue;
  }

  if (visited < nodes.length) {
    // Let backend cycle check report the graph cycle error.
    return null;
  }

  const completedInEarlierLevels = new Set<string>();
  for (const level of levels) {
    for (const node of level) {
      const issue = validateCanvasNodeInputs(canvas, node, {
        locale,
        plannedUpstreamNodeIds: completedInEarlierLevels,
        entities,
      });
      if (issue) {
        return formatWorkflowValidationIssue(issue, node, nodes.length, locale);
      }
    }
    for (const node of level) {
      completedInEarlierLevels.add(node.id);
    }
  }
  return null;
}
