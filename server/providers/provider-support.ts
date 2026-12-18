import type { ModelModality, ProviderConfig } from '../../shared/types.ts';
import { isArkVideoModel } from '../../shared/compatible-provider.ts';
import { isBailianBaseUrl } from '../../shared/bailian.ts';
import { detectLocalVideoEngine } from './local-video.ts';
import { MissingProviderCredentialsError } from './errors.ts';

// Known incompatibilities are preflight failures. Marking a request as dispatched
// before these checks would leave the node waiting for a job that never existed.
export function checkProviderSupport(provider: ProviderConfig, modality: ModelModality, modelId = '') {
  const compatibleVideo =
    isArkVideoModel(provider.id, provider.baseUrl ?? '', modelId) ||
    isBailianBaseUrl(provider.baseUrl);
  const unsupported = provider.kind === 'local-video'
    ? modality === 'audio' || modality === 'text' || (modality === 'image' && detectLocalVideoEngine(provider) === 'h3c')
    : provider.kind === 'openai-compatible' && modality === 'video'
      && !compatibleVideo;
  if (unsupported) {
    throw new MissingProviderCredentialsError(`Provider "${provider.id}" does not support ${modality} generation.`);
  }
  if (provider.kind === 'openai-compatible' && !provider.baseUrl) {
    throw new MissingProviderCredentialsError(`Provider "${provider.id}" is missing baseUrl.`);
  }
}
