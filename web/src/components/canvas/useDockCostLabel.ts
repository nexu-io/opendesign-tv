import { useMediaQuote } from '../common/useMediaQuote';
import { computeEstimatedCostUsd, isLiteModelId, quoteModelGenerationCostUsd } from '@shared/model-presets';
import { normalizeImageMode, resolveCanvasVideoMode } from '@shared/node-validation';
import type { CanvasDocument, CanvasNode, ModelDescriptor } from '@shared/types';
import { useAppStore } from '@/store/useAppStore';
import { canQuoteAudioModel } from './nodeModelAvailability';

function estimateBody(node: CanvasNode, model: ModelDescriptor, canvas?: CanvasDocument, projectRatio?: string) {
  if (model.priceUnit || isLiteModelId(model.id)) return;
  const { resolution, durationSec, generateAudio, aspectRatio, mode, inputAssets } = node.data;
  if (!resolution) return;
  const hasMedia = inputAssets?.length || canvas?.edges.some(edge => edge.target === node.id &&
    canvas.nodes.some(source => source.id === edge.source && ['image', 'video', 'stage3d', 'editor'].includes(source.type)));
  if (hasMedia && !(node.type === 'video' && mode === 'text-to-video')) return;
  const spec = { model: model.id, resolution, aspectRatio: aspectRatio ?? projectRatio ?? '9:16' };
  if (node.type === 'video' && durationSec && resolveCanvasVideoMode(canvas, node) === 'text-to-video') {
    return JSON.stringify({ ...spec, duration: durationSec, generateAudio: generateAudio ?? false });
  }
  if (node.type === 'image' && normalizeImageMode(mode, model.id) === 'text-to-image') return JSON.stringify(spec);
}

function useMediaEstimate(node: CanvasNode, model: ModelDescriptor | undefined, canvas?: CanvasDocument) {
  const scope = useAppStore(state => state.accountStatus?.accountScope);
  const ratio = useAppStore(state => state.getActiveProject()?.aspectRatio);
  const body = model && estimateBody(node, model, canvas, ratio);
  return useMediaQuote(scope, body);
}

interface DockQuote {
  node: CanvasNode;
  canvas?: CanvasDocument;
  models: ModelDescriptor[];
  modelId?: string;
  model?: ModelDescriptor;
  promptLength: number;
  blocked: boolean;
  catalogReady: boolean;
  atlasHasApiKey: boolean;
}

export function useDockCostLabel({
  node, canvas, models, modelId, model, promptLength, blocked, catalogReady, atlasHasApiKey,
}: DockQuote) {
  const cloud = model?.providerKind === 'opendesign-account' || (!model && modelId?.startsWith('opendesign:'));
  const lite = isLiteModelId(modelId ?? '');
  const media = node.type === 'image' || node.type === 'video';
  const online = useMediaEstimate(node, media && cloud && !blocked && catalogReady && !lite ? model : undefined, canvas);
  if (blocked || node.type === 'editor') return '';
  const audio = node.type === 'audio';
  if (audio && (!promptLength || !model || !canQuoteAudioModel(node.data, model, models))) return '';
  if (media && !atlasHasApiKey && (!model || model.providerKind === 'atlascloud')) return '';
  if ((cloud && (!catalogReady || !model)) || (lite && model && !isLiteModelId(model.id))) return '';
  const { durationSec, resolution } = node.data;
  const cost = model
    ? online ?? quoteModelGenerationCostUsd(model, { durationSec, resolution, charCount: promptLength })
    : modelId && computeEstimatedCostUsd(modelId, { durationSec });
  if (cost) return `~$${cost < 0.001 ? Number(cost.toPrecision(3)) : cost.toFixed(3)}`;
  return '';
}
