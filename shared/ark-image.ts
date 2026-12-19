import { isArkProvider } from './compatible-provider.ts';
import { FIXED_IMAGE_RATIOS, imageSizeForRatio } from './image-ratios.ts';
import { canonicalizeImageMode } from './model-capabilities.ts';
import type { ModelDescriptor } from './types.ts';

const sizes: Record<string, Record<string, string>> = {
  '1K': { '1:1': '1024x1024', '16:9': '1280x720', '9:16': '720x1280', '4:3': '1152x864', '3:4': '864x1152' },
  '1.5K': { '1:1': '1536x1536', '16:9': '2048x1152', '9:16': '1152x2048', '4:3': '1792x1344', '3:4': '1344x1792' },
  '2K': { '1:1': '2048x2048', '16:9': '2816x1584', '9:16': '1584x2816', '4:3': '2368x1776', '3:4': '1776x2368' },
  '3K': { '1:1': '3072x3072', '16:9': '4096x2304', '9:16': '2304x4096', '4:3': '3456x2592', '3:4': '2592x3456' },
  '4K': { '1:1': '4096x4096', '16:9': '5376x3024', '9:16': '3024x5376', '4:3': '4608x3456', '3:4': '3456x4608' },
};

const imageTierEdges = new Map([
  ['1K', 1024], ['1.5K', 1536], ['2K', 2048], ['3K', 3072], ['4K', 4096],
]);

export function compatibleGptImageCapabilities(model: string) {
  if (!/^gpt-image-2\.[56](?:-(?:flare|sunburst))?$/.test(model)) return undefined;
  return { aspectRatios: ['auto', ...FIXED_IMAGE_RATIOS], resolutions: ['1K', '2K', '4K'] };
}

function compatibleGptImageSpec(model: string, params: { aspectRatio?: string; resolution?: string }) {
  const ratio = params.aspectRatio?.trim() || 'auto';
  if (ratio === 'auto' || ratio === 'adaptive' || !compatibleGptImageCapabilities(model)) return {};
  const resolution = params.resolution?.trim().toUpperCase() || '1K';
  const edge = imageTierEdges.get(resolution) ?? 1024;
  // Preserve existing compatible sizes where both dimensions fit the OpenAI limit.
  const previousSize = edge <= 2048 && FIXED_IMAGE_RATIOS.includes(ratio) ? sizes[resolution]?.[ratio] : undefined;
  const size = previousSize || imageSizeForRatio(ratio, Math.min(edge ** 2, 8_294_400), 16, 3840);
  return size ? { size } : { error: `${model} does not support the ${ratio} image aspect ratio.` };
}

function seedreamProfile(model: string) {
  const version = /^(?:doubao-)?seedream-(.+?)(?:-\d{6,8})?$/i.exec(model)?.[1].toLowerCase();
  switch (version) {
    case '5-5':
    case '5-0-pro':
    case '5-0-flash':
      return { resolutions: ['1K', '1.5K', '2K'], maxInputImages: 10 };
    case '5-0-lite':
      return { resolutions: ['2K', '3K', '4K'], maxInputImages: 14 };
    case '4-5':
      return { resolutions: ['2K', '4K'], maxInputImages: 14 };
    case '4-0':
      return { resolutions: ['1K', '2K', '4K'], maxInputImages: 14 };
    case '3-0-t2i':
      return { resolutions: ['1K'], maxInputImages: 0 };
  }
}

export function arkImageFeatures(model: string, custom?: ModelDescriptor) {
  const profile = seedreamProfile(model);
  if (!profile) return;
  const maxInputImages = custom?.supportsReferenceImages === false ? 0 :
    Math.min(profile.maxInputImages, custom?.capabilities?.maxInputImages ?? profile.maxInputImages);
  const requested = custom?.supportedModes?.map(canonicalizeImageMode);
  const modes = (['text-to-image', 'image-to-image', 'upscale'] as const).filter(mode =>
    (mode === 'text-to-image' || maxInputImages > 0) && (!requested?.length || requested.includes(mode)));
  return {
    categories: modes.map(mode => mode.toUpperCase()),
    supportedModes: modes,
    supportsReferenceImages: modes.some(mode => mode !== 'text-to-image'),
    capabilities: {
      ...custom?.capabilities, ...profile, maxInputImages, defaultResolution: profile.maxInputImages ? '2K' : '1K', strictImageSize: true,
      imageProfiles: undefined, imageEditProfiles: undefined,
      aspectRatios: ['auto', ...(profile.maxInputImages ? FIXED_IMAGE_RATIOS : Object.keys(sizes['1K']))],
    },
  };
}

export function compatibleImageSpec(
  providerId: string, baseUrl: string, entry: ModelDescriptor | string,
  params: { aspectRatio?: string; resolution?: string; mode?: string }, count?: number,
): { error?: string; size?: string } {
  const ark = isArkProvider(providerId, baseUrl);
  const model = typeof entry === 'string' ? entry : entry.id;
  const features = ark ? arkImageFeatures(model, typeof entry === 'string' ? undefined : entry) : undefined;
  const profile = features?.capabilities;
  const mode = canonicalizeImageMode(params.mode) ?? 'text-to-image';
  const required = mode === 'upscale' ? mode : count || mode === 'image-to-image' ? 'image-to-image' : 'text-to-image';
  if (required !== 'text-to-image' && !features?.supportedModes.includes(required)) {
    return { error: `${model} does not support image editing or upscale on this endpoint. 此渠道不支持参考编辑或高清放大。` };
  }
  if (!ark) return compatibleGptImageSpec(model, params);
  if (required === 'text-to-image' && features && !features.supportedModes.includes(required)) {
    return { error: `${model} does not support text-to-image. 当前模型不支持文生图。` };
  }
  if (params.mode?.trim() && !canonicalizeImageMode(params.mode)) {
    return { error: `Ark does not support image mode ${params.mode}.` };
  }
  if (mode !== 'text-to-image' && count === 0) return { error: `Ark ${mode} requires a source image. 请连接原图。` };
  if (mode === 'upscale' && count !== undefined && count !== 1) {
    return { error: 'Ark upscale requires exactly one source image. 高清放大仅支持一张原图。' };
  }
  if (profile && count && count > profile.maxInputImages) {
    return { error: `Ark ${model} supports at most ${profile.maxInputImages} images.` };
  }
  const ratio = params.aspectRatio?.trim() || 'auto';
  if (!profile) {
    if (params.resolution || ratio !== 'auto') return { error: `Ark ${model} does not support a verified output size. 请选择支持指定尺寸的 Seedream 模型。` };
    return {};
  }
  const resolution = params.resolution?.trim().toUpperCase() || profile.defaultResolution;
  const edge = imageTierEdges.get(resolution);
  const size = ratio === 'auto'
    ? (profile.defaultResolution === '1K' ? '1024x1024' : resolution)
    : sizes[resolution]?.[ratio] ??
      (profile.maxInputImages && edge ? imageSizeForRatio(ratio, edge ** 2, 1) : undefined);
  if (!profile.resolutions.includes(resolution) || typeof size !== 'string') {
    return { error: `Ark ${model} does not support ${ratio} ${resolution}. 请选择支持的画幅和分辨率（${profile.resolutions.join(' / ')}）。` };
  }
  return { size };
}
