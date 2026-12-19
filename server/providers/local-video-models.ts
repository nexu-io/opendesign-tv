import type { ModelDescriptor, ProviderConfig } from '../../shared/types.ts';
import type { LocalVideoEngine } from './local-video.ts';

export function buildLocalVideoModels(
  provider: ProviderConfig,
  engine: LocalVideoEngine,
): ModelDescriptor[] {
  const providerId = provider.id || 'local-minimax-h3';
  const isNcnn = engine === 'h3-ncnn';
  const isTela = engine === 'tela';
  const isSdcpp = engine === 'sdcpp';

  const curated: ModelDescriptor[] = [
    {
      id: 'local/minimax-h3-fl2va',
      name: isNcnn
        ? 'MiniMax H3 Local · Vulkan ncnn (FL2VA)'
        : isTela
          ? 'MiniMax H3 Local · Tela CUDA (FL2VA)'
          : isSdcpp
            ? 'MiniMax H3 / LTX-2.5 / Wan 2.2 · sd.cpp GGUF'
            : 'MiniMax H3 Local (FL2VA)',
      displayName: isSdcpp ? 'Local GGUF Video · sd.cpp (H3 / LTX-2.5 / Wan)' : 'MiniMax H3 · Local Free (FL2VA)',
      providerId,
      providerKind: 'local-video',
      modality: 'video',
      categories: ['TEXT-TO-VIDEO', 'IMAGE-TO-VIDEO', 'FIRST-LAST-FRAME', 'AUDIO-VIDEO', 'LOCAL'],
      description: isNcnn
        ? 'Locally hosted unquantized BF16 MiniMax H3 via h3-ncnn-vulkan (4 GB RAM + 6 GB VRAM friendly, video + stereo audio). $0 cloud cost.'
        : isTela
          ? 'Locally hosted MiniMax H3 via your BYO Tela CUDA server (video + stereo audio, INT8/INT4/NVFP4). $0 cloud cost.'
          : isSdcpp
            ? 'Locally hosted GGUF video via stable-diffusion.cpp (MiniMax-H3, LTX-2.5, Wan 2.2 on Metal/CUDA/Vulkan, ~20–30 GB quantized). $0 cloud cost.'
            : 'Locally hosted MiniMax H3 video+audio generation (Text-to-Video, Image-to-Video & First/Last Frame). $0 cloud cost.',
      costTier: 'budget-10x',
      priceUsd: 0,
      priceUnit: 'second',
      priceLabel: 'Local · Free',
      supportedModes: ['text-to-video', 'image-to-video', 'first-last-frame'],
      defaultParams: { duration: 5, resolution: isNcnn ? '480p' : '720p' },
      aliases: ['local-h3', 'local/h3', 'minimax-h3-local'],
      supportsAudioOutput: true,
      supportsFirstLastFrame: true,
      featured: true,
    },
    {
      id: 'local/minimax-h3-ref2va',
      name: isNcnn
        ? 'MiniMax H3 Local · Vulkan ncnn (Ref2VA)'
        : isTela
          ? 'MiniMax H3 Local · Tela CUDA (Ref2VA)'
          : isSdcpp
            ? 'MiniMax H3 Ref2VA · sd.cpp GGUF'
            : 'MiniMax H3 Local (Ref2VA)',
      displayName: 'MiniMax H3 Ref2VA · Local Free',
      providerId,
      providerKind: 'local-video',
      modality: 'video',
      categories: ['REFERENCE-TO-VIDEO', 'CHARACTER-CONSISTENCY', 'AUDIO-VIDEO', 'LOCAL'],
      description: isNcnn
        ? 'Locally hosted MiniMax H3 Ref2VA via h3-ncnn-vulkan for multi-image character and scene consistency. $0 cloud cost.'
        : isTela
          ? 'Locally hosted MiniMax H3 Ref2VA via your BYO Tela CUDA server for multi-image character and scene consistency. $0 cloud cost.'
          : isSdcpp
            ? 'Locally hosted GGUF MiniMax H3 Ref2VA via stable-diffusion.cpp for multi-image character consistency. $0 cloud cost.'
            : 'Locally hosted MiniMax H3 reference-to-video model for multi-image character and scene consistency. $0 cloud cost.',
      costTier: 'budget-10x',
      priceUsd: 0,
      priceUnit: 'second',
      priceLabel: 'Local · Free',
      supportedModes: ['reference-to-video', 'image-to-video'],
      defaultParams: { duration: 5, resolution: isNcnn ? '480p' : '720p' },
      aliases: ['local-h3-ref', 'local/h3-ref2va'],
      supportsAudioOutput: true,
      supportsReferenceImages: true,
      featured: true,
    },
    {
      id: 'local/minimax-h3-image',
      name: isTela
        ? 'MiniMax H3 / Ideogram 4.6 · Tela CUDA'
        : isSdcpp
          ? 'Ideogram 4.6 / H3-Image / FLUX · sd.cpp GGUF'
          : 'MiniMax H3 Local Image',
      displayName: isSdcpp
        ? 'Local GGUF Image · sd.cpp (Ideogram 4.6 / FLUX)'
        : 'MiniMax H3 Image · Local Free',
      providerId,
      providerKind: 'local-video',
      modality: 'image',
      categories: ['TEXT-TO-IMAGE', 'IMAGE-TO-IMAGE', 'LOCAL'],
      description: isTela
        ? 'Locally hosted still image generation & multi-ref editing (MiniMax-H3-Image / Ideogram 4.6) via your BYO Tela server. $0 cloud cost.'
        : isSdcpp
          ? 'Locally hosted GGUF image generation & multi-ref editing via stable-diffusion.cpp (Ideogram 4.6 dev, MiniMax-H3-Image, FLUX.3, Qwen-Image). $0 cloud cost.'
          : 'Locally hosted MiniMax H3 still image generation. $0 cloud cost.',
      costTier: 'budget-10x',
      priceUsd: 0,
      priceUnit: 'image',
      priceLabel: 'Local · Free',
      supportedModes: isTela || isSdcpp ? ['text-to-image', 'image-to-image'] : ['text-to-image'],
      aliases: ['local-h3-image', 'local/h3-image', 'local/ideogram-4.6', 'local/sdcpp-image'],
    },
  ];

  if (isTela) {
    curated.push(
      {
        id: 'local/relayvsr-video-upscaler',
        name: 'RelayVSR 2x/4x · Local Video Upscaler (Tela)',
        displayName: 'RelayVSR · Local Video Upscale ($0)',
        providerId,
        providerKind: 'local-video',
        modality: 'video',
        categories: ['VIDEO-UPSCALE', 'LOCAL'],
        description:
          'Fast low-VRAM 2x/4x local video super-resolution via RelayVSR (preserves native FPS & audio, fits in <3 GB VRAM). $0 cloud cost.',
        costTier: 'budget-10x',
        priceUsd: 0,
        priceUnit: 'second',
        priceLabel: 'Local · Free',
        supportedModes: ['upscale'],
        aliases: ['local/relayvsr', 'relayvsr-video'],
        featured: true,
      },
      {
        id: 'local/seedvr2-video-upscaler',
        name: 'SeedVR2 3B/7B · Local Video Upscaler (Tela)',
        displayName: 'SeedVR2 · Local Video Upscale ($0)',
        providerId,
        providerKind: 'local-video',
        modality: 'video',
        categories: ['VIDEO-UPSCALE', 'LOCAL'],
        description:
          'Studio-grade temporal-consistent 2x local video restoration & upscaling via SeedVR2 (preserves natural faces & audio). $0 cloud cost.',
        costTier: 'budget-10x',
        priceUsd: 0,
        priceUnit: 'second',
        priceLabel: 'Local · Free',
        supportedModes: ['upscale'],
        aliases: ['local/seedvr2', 'seedvr2-video'],
      },
      {
        id: 'local/relayvsr-image-upscaler',
        name: 'RelayVSR 2x/4x · Local Image Upscaler (Tela)',
        displayName: 'RelayVSR · Local Image Upscale ($0)',
        providerId,
        providerKind: 'local-video',
        modality: 'image',
        categories: ['IMAGE-UPSCALE', 'LOCAL'],
        description: 'Fast 2x/4x local image super-resolution via RelayVSR. $0 cloud cost.',
        costTier: 'budget-10x',
        priceUsd: 0,
        priceUnit: 'image',
        priceLabel: 'Local · Free',
        supportedModes: ['upscale'],
        aliases: ['relayvsr-image'],
      },
      {
        id: 'local/seedvr2-image-upscaler',
        name: 'SeedVR2 3B/7B · Local Image Upscaler (Tela)',
        displayName: 'SeedVR2 · Local Image Upscale ($0)',
        providerId,
        providerKind: 'local-video',
        modality: 'image',
        categories: ['IMAGE-UPSCALE', 'LOCAL'],
        description: 'High-fidelity 2x local portrait & frame restoration via SeedVR2. $0 cloud cost.',
        costTier: 'budget-10x',
        priceUsd: 0,
        priceUnit: 'image',
        priceLabel: 'Local · Free',
        supportedModes: ['upscale'],
        aliases: ['seedvr2-image'],
      },
    );
  }

  if (isSdcpp) {
    curated.push({
      id: 'local/sdcpp-image-upscaler',
      name: 'sd.cpp Hires 2x/4x · Local Image Upscaler',
      displayName: 'sd.cpp Hires · Local Image Upscale ($0)',
      providerId,
      providerKind: 'local-video',
      modality: 'image',
      categories: ['IMAGE-UPSCALE', 'LOCAL'],
      description: 'Local 2x/4x hires image upscaling via stable-diffusion.cpp (GGUF). $0 cloud cost.',
      costTier: 'budget-10x',
      priceUsd: 0,
      priceUnit: 'image',
      priceLabel: 'Local · Free',
      supportedModes: ['upscale'],
      aliases: ['sdcpp-upscaler'],
    });
  }

  const seen = new Set(curated.map((m) => m.id));
  for (const custom of provider.customModels ?? []) {
    if (!custom?.id || seen.has(custom.id)) continue;
    seen.add(custom.id);
    curated.push({
      ...custom,
      providerId,
      providerKind: 'local-video',
      priceUsd: custom.priceUsd ?? 0,
      priceLabel: custom.priceLabel ?? 'Local · Free',
      costTier: custom.costTier ?? 'budget-10x',
    });
  }
  return curated;
}
