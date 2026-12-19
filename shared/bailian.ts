import type { ModelDescriptor } from './types.ts';

export type BailianVideoFamily = 'happywan' | 'happyhorse-t2v' | 'happyhorse-i2v' | 'happyhorse-r2v' | 'wan3';

export interface BailianVideoSpec {
  id: string;
  family: BailianVideoFamily;
  name: string;
  displayName: string;
  description: string;
  supportedModes: string[];
  categories: string[];
  aspectRatios: string[];
  defaultAspectRatio: string;
  resolutions: string[];
  defaultResolution: string;
  durations: number[];
  defaultDuration: number;
  supportsAudio: boolean;
  supportsFirstLastFrame: boolean;
  supportsReferenceImages: boolean;
}

const HAPPYWAN_MODES = [
  'text-to-video',
  'image-to-video',
  'first-last-frame',
  'reference-to-video',
];
const HAPPYWAN_CATEGORIES = [
  'TEXT-TO-VIDEO',
  'IMAGE-TO-VIDEO',
  'FIRST-LAST-FRAME',
  'REFERENCE-TO-VIDEO',
];
const HAPPYWAN_RATIOS = ['adaptive', '16:9', '9:16', '1:1', '4:3', '3:4', '21:9'];
const HAPPYWAN_DURATIONS = [2, 3, 4, 5, 6, 8, 10, 12, 15, 30, 45];
const HAPPYHORSE_SHORT_DURATIONS = [3, 4, 5, 6, 8, 10, 15];
const WAN3_DURATIONS = [2, 3, 4, 5, 6, 8, 10, 15, 30];
const VIDEO_RESOLUTIONS = ['480p', '720p', '1080p'];

const HAPPYWAN_SPEC: BailianVideoSpec = {
  id: 'happywan',
  family: 'happywan',
  name: 'HappyWan (Bailian)',
  displayName: 'HappyWan · Bailian',
  description:
    'All-in-one Bailian video model: text/image/first-last-frame/reference generation (2–45s, native audio).',
  supportedModes: HAPPYWAN_MODES,
  categories: HAPPYWAN_CATEGORIES,
  aspectRatios: HAPPYWAN_RATIOS,
  defaultAspectRatio: 'adaptive',
  resolutions: VIDEO_RESOLUTIONS,
  defaultResolution: '1080p',
  durations: HAPPYWAN_DURATIONS,
  defaultDuration: 5,
  supportsAudio: true,
  supportsFirstLastFrame: true,
  supportsReferenceImages: true,
};

const HAPPYHORSE_T2V_SPEC: BailianVideoSpec = {
  id: 'happyhorse-1.1-t2v',
  family: 'happyhorse-t2v',
  name: 'HappyHorse 1.1 T2V (Bailian)',
  displayName: 'HappyHorse 1.1 T2V · Bailian',
  description: 'Bailian HappyHorse 1.1 text-to-video (3–15s).',
  supportedModes: ['text-to-video'],
  categories: ['TEXT-TO-VIDEO'],
  aspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4', '4:5', '5:4', '9:21', '21:9'],
  defaultAspectRatio: '16:9',
  resolutions: VIDEO_RESOLUTIONS,
  defaultResolution: '1080p',
  durations: HAPPYHORSE_SHORT_DURATIONS,
  defaultDuration: 5,
  supportsAudio: false,
  supportsFirstLastFrame: false,
  supportsReferenceImages: false,
};

const HAPPYHORSE_I2V_SPEC: BailianVideoSpec = {
  id: 'happyhorse-1.1-i2v',
  family: 'happyhorse-i2v',
  name: 'HappyHorse 1.1 I2V (Bailian)',
  displayName: 'HappyHorse 1.1 I2V · Bailian',
  description: 'Bailian HappyHorse 1.1 first-frame image-to-video; the output follows the input image ratio (3–15s).',
  supportedModes: ['image-to-video'],
  categories: ['IMAGE-TO-VIDEO'],
  aspectRatios: ['adaptive'],
  defaultAspectRatio: 'adaptive',
  resolutions: VIDEO_RESOLUTIONS,
  defaultResolution: '1080p',
  durations: HAPPYHORSE_SHORT_DURATIONS,
  defaultDuration: 5,
  supportsAudio: false,
  supportsFirstLastFrame: false,
  supportsReferenceImages: false,
};

const HAPPYHORSE_R2V_SPEC: BailianVideoSpec = {
  id: 'happyhorse-1.1-r2v',
  family: 'happyhorse-r2v',
  name: 'HappyHorse 1.1 R2V (Bailian)',
  displayName: 'HappyHorse 1.1 R2V · Bailian',
  description: 'Bailian HappyHorse 1.1 reference-to-video with up to nine reference images (3–15s).',
  supportedModes: ['reference-to-video'],
  categories: ['REFERENCE-TO-VIDEO'],
  aspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4', '4:5', '5:4', '9:21', '21:9'],
  defaultAspectRatio: '16:9',
  resolutions: VIDEO_RESOLUTIONS,
  defaultResolution: '1080p',
  durations: HAPPYHORSE_SHORT_DURATIONS,
  defaultDuration: 5,
  supportsAudio: false,
  supportsFirstLastFrame: false,
  supportsReferenceImages: true,
};

const WAN3_SPEC: BailianVideoSpec = {
  id: 'wan3.0-video',
  family: 'wan3',
  name: 'Wan 3.0 Video (Bailian)',
  displayName: 'Wan 3.0 Video · Bailian',
  description:
    'All-in-one Bailian Wan 3.0 video model: text/image/first-last-frame/reference generation (2–30s).',
  supportedModes: HAPPYWAN_MODES,
  categories: HAPPYWAN_CATEGORIES,
  aspectRatios: HAPPYWAN_RATIOS,
  defaultAspectRatio: 'adaptive',
  resolutions: VIDEO_RESOLUTIONS,
  defaultResolution: '1080p',
  durations: WAN3_DURATIONS,
  defaultDuration: 5,
  supportsAudio: true,
  supportsFirstLastFrame: true,
  supportsReferenceImages: true,
};

/** Token Plan video models documented at help.aliyun.com/zh/model-studio/token-plan-video-generation. */
export const BAILIAN_VIDEO_SPECS: readonly BailianVideoSpec[] = [
  HAPPYWAN_SPEC,
  HAPPYHORSE_T2V_SPEC,
  HAPPYHORSE_I2V_SPEC,
  HAPPYHORSE_R2V_SPEC,
  WAN3_SPEC,
];

export function isBailianBaseUrl(baseUrl?: string): boolean {
  if (!baseUrl?.trim()) return false;
  let url: URL;
  try {
    url = new URL(baseUrl.trim());
  } catch (error) {
    if (error instanceof TypeError) return false;
    throw error;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  return /^(?:[a-z0-9-]+\.)*maas\.aliyuncs\.com$/.test(host);
}

export function bailianApiOrigin(baseUrl: string): string {
  return new URL(baseUrl.trim()).origin;
}

export function bailianVideoSpec(modelId: string): BailianVideoSpec | undefined {
  const id = modelId.trim();
  if (!id) return undefined;
  const exact = BAILIAN_VIDEO_SPECS.find((spec) => spec.id === id);
  if (exact) return exact;
  if (/^happywan(?:-prime(?:-us)?)?$/i.test(id)) return { ...HAPPYWAN_SPEC, id };
  if (/^wan3(?:\.\d+)?-video(?:[-_.]|$)/i.test(id)) return { ...WAN3_SPEC, id };
  const horse = /^happyhorse-([\d.]+)-(t2v|i2v|r2v)$/i.exec(id);
  if (horse) {
    const version = horse[1];
    const suffix = horse[2].toLowerCase();
    let spec = suffix === 't2v' ? HAPPYHORSE_T2V_SPEC : suffix === 'i2v' ? HAPPYHORSE_I2V_SPEC : HAPPYHORSE_R2V_SPEC;
    if (version === '1.0' && suffix === 'r2v') spec = { ...spec, resolutions: ['720p', '1080p'] };
    return { ...spec, id };
  }
  return undefined;
}

export function bailianVideoDescriptor(spec: BailianVideoSpec, providerId: string): ModelDescriptor {
  return {
    id: spec.id,
    name: spec.name,
    displayName: spec.displayName,
    providerId,
    providerKind: 'openai-compatible',
    modality: 'video',
    categories: [...spec.categories],
    description: spec.description,
    costTier: 'standard',
    supportedModes: [...spec.supportedModes],
    supportsAudioOutput: spec.supportsAudio,
    supportsFirstLastFrame: spec.supportsFirstLastFrame,
    supportsReferenceImages: spec.supportsReferenceImages,
    capabilities: {
      aspectRatios: [...spec.aspectRatios],
      defaultAspectRatio: spec.defaultAspectRatio,
      resolutions: [...spec.resolutions],
      defaultResolution: spec.defaultResolution,
      durations: [...spec.durations],
      defaultDuration: spec.defaultDuration,
    },
  };
}

export function listBailianVideoModels(providerId: string): ModelDescriptor[] {
  return BAILIAN_VIDEO_SPECS.map((spec) => bailianVideoDescriptor(spec, providerId));
}
