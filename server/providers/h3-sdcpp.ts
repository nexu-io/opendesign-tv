import { setTimeout as delay } from 'node:timers/promises';
import type { ProviderConfig, ProviderTestResult } from '../../shared/types.ts';
import { buildProviderConnectionFailure, extractSafeEndpointTarget } from '../../shared/provider-errors.ts';

export const DEFAULT_SDCPP_URL = 'http://127.0.0.1:1234';

export interface SdcppMediaInput {
  buffer: Buffer;
  filename: string;
  mimeType: string;
}

export interface SdcppMediaOutput {
  buffer: Buffer;
  mimeType: string;
  sourceUrl?: string;
}

export interface SdcppVideoGenerationOptions {
  baseUrl?: string;
  apiKey?: string;
  model: string;
  prompt: string;
  negativePrompt?: string;
  image?: string | Buffer;
  lastImage?: string | Buffer;
  referenceImages?: Array<string | Buffer>;
  duration?: number;
  width: number;
  height: number;
  seed?: number;
  signal?: AbortSignal;
  onProgress?: (status: string) => void | Promise<void>;
  resolveMedia: (
    input: string | Buffer,
    fallbackName: string,
    signal?: AbortSignal,
  ) => Promise<SdcppMediaInput>;
}

export interface SdcppImageGenerationOptions {
  baseUrl?: string;
  apiKey?: string;
  model: string;
  mode?: string;
  outscale?: number;
  prompt: string;
  negativePrompt?: string;
  width: number;
  height: number;
  referenceImages?: Array<string | Buffer>;
  seed?: number;
  signal?: AbortSignal;
  onProgress?: (status: string) => void | Promise<void>;
  resolveMedia: (
    input: string | Buffer,
    fallbackName: string,
    signal?: AbortSignal,
  ) => Promise<SdcppMediaInput>;
}

export interface SdcppGenerationResult {
  outputs: SdcppMediaOutput[];
  predictionId?: string;
}

interface SdcppCapabilitiesResponse {
  model?: { name?: string; architecture?: string; recipe?: string };
  runtime?: { recipe?: string; status?: string };
  generation_features?: Record<string, boolean>;
}

interface SdcppModelStatusResponse {
  status?: string;
  recipe?: string;
  origin?: string;
  components?: Record<string, string>;
}

interface SdcppJobProgress {
  stage?: string;
  detail?: string;
  completed?: number | null;
  total?: number | null;
  unit?: string | null;
}

interface SdcppJobResponse {
  id?: string;
  kind?: string;
  status?: string;
  poll_url?: string;
  progress?: SdcppJobProgress;
  result?: {
    output_format?: string;
    mime_type?: string;
    b64_json?: string;
    images?: Array<{ index?: number; b64_json?: string }>;
  } | null;
  error?: { code?: string; message?: string } | null;
}

function buildHeaders(apiKey?: string, extra: Record<string, string> = {}): Record<string, string> {
  const headers: Record<string, string> = {
    'User-Agent': 'OpenTV/1.0',
    ...extra,
  };
  if (apiKey?.trim()) {
    headers.Authorization = `Bearer ${apiKey.trim()}`;
  }
  return headers;
}

function withTimeout(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export function isSdcppEndpointUrl(rawUrl?: string): boolean {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    return parsed.pathname.toLowerCase().includes('/sdcpp/') || parsed.port === '1234';
  } catch {
    // fail-open: fall back to substring match for partial URL strings
    const lower = trimmed.toLowerCase();
    return lower.includes('/sdcpp/') || lower.includes(':1234');
  }
}

export function normalizeSdcppBaseUrl(baseUrl?: string): string {
  const trimmed = (baseUrl || DEFAULT_SDCPP_URL).trim().replace(/\/+$/, '') || DEFAULT_SDCPP_URL;
  return trimmed.replace(/\/(sdcpp\/v1|v1)$/i, '');
}

async function toDataUri(
  input: string | Buffer,
  fallbackName: string,
  resolveMedia: SdcppVideoGenerationOptions['resolveMedia'],
  signal?: AbortSignal,
): Promise<string> {
  const resolved = await resolveMedia(input, fallbackName, signal);
  return `data:${resolved.mimeType};base64,${resolved.buffer.toString('base64')}`;
}

function formatSdcppProgress(job: SdcppJobResponse): string {
  const stage = job.progress?.stage || job.status || 'generating';
  const completed = job.progress?.completed;
  const total = job.progress?.total;
  const detail = job.progress?.detail ? ` (${job.progress.detail})` : '';
  if (typeof completed === 'number' && typeof total === 'number' && total > 0) {
    const pct = Math.min(100, Math.round((completed / total) * 100));
    return `sd.cpp ${stage}${detail}: ${completed}/${total} (${pct}%)`;
  }
  return `sd.cpp ${stage}${detail}...`;
}

async function cancelSdcppJob(rootUrl: string, jobId: string, apiKey?: string): Promise<void> {
  await fetch(`${rootUrl}/sdcpp/v1/jobs/${encodeURIComponent(jobId)}/cancel`, {
    method: 'POST',
    headers: buildHeaders(apiKey),
    signal: AbortSignal.timeout(5_000),
  }).catch(() => {
    // fail-open: remote cancellation is best-effort when caller aborts
    return undefined;
  });
}

async function pollSdcppJob(
  rootUrl: string,
  submitted: SdcppJobResponse,
  apiKey: string | undefined,
  signal: AbortSignal | undefined,
  onProgress: ((status: string) => void | Promise<void>) | undefined,
  timeoutMs: number,
): Promise<SdcppJobResponse> {
  const jobId = submitted.id;
  if (!jobId) {
    throw new Error('stable-diffusion.cpp server did not return a job id');
  }

  const pollPath = submitted.poll_url || `/sdcpp/v1/jobs/${encodeURIComponent(jobId)}`;
  const pollUrl = new URL(pollPath, `${rootUrl}/`).toString();
  let job = submitted;
  const deadline = Date.now() + timeoutMs;
  let pollDelayMs = 250;

  while (Date.now() < deadline) {
    if (signal?.aborted) {
      await cancelSdcppJob(rootUrl, jobId, apiKey);
      throw new Error('stable-diffusion.cpp generation cancelled');
    }

    const status = (job.status || '').toLowerCase();
    if (status === 'completed') {
      return job;
    }
    if (status === 'failed' || status === 'cancelled') {
      const msg = job.error?.message || job.error?.code || status;
      throw new Error(`stable-diffusion.cpp job ${jobId} ${status}: ${msg}`);
    }

    await onProgress?.(formatSdcppProgress(job));
    try {
      await delay(pollDelayMs, undefined, { signal });
    } catch {
      await cancelSdcppJob(rootUrl, jobId, apiKey);
      throw new Error('stable-diffusion.cpp generation cancelled');
    }
    pollDelayMs = Math.min(1_200, Math.round(pollDelayMs * 1.5));

    const pollRes = await fetch(pollUrl, {
      method: 'GET',
      headers: buildHeaders(apiKey, { Accept: 'application/json' }),
      signal: withTimeout(signal, 15_000),
    });
    if (!pollRes.ok) {
      throw new Error(`stable-diffusion.cpp poll failed (HTTP ${pollRes.status})`);
    }
    job = (await pollRes.json()) as SdcppJobResponse;
  }

  await cancelSdcppJob(rootUrl, jobId, apiKey);
  throw new Error(`stable-diffusion.cpp job ${jobId} timed out`);
}

export async function testSdcppConnection(
  provider: ProviderConfig,
  modelCount: number,
  startedAt: number,
): Promise<ProviderTestResult> {
  const rootUrl = normalizeSdcppBaseUrl(provider.baseUrl);
  const safeTarget = extractSafeEndpointTarget(rootUrl);
  const targetSuffix = safeTarget ? ` (${safeTarget})` : '';

  try {
    const [capRes, statusRes] = await Promise.all([
      fetch(`${rootUrl}/sdcpp/v1/capabilities`, {
        method: 'GET',
        headers: buildHeaders(provider.apiKey, { Accept: 'application/json' }),
        signal: AbortSignal.timeout(5_000),
      }),
      fetch(`${rootUrl}/sdcpp/v1/models/status`, {
        method: 'GET',
        headers: buildHeaders(provider.apiKey, { Accept: 'application/json' }),
        signal: AbortSignal.timeout(5_000),
      }).catch(() => {
        // fail-open: /sdcpp/v1/models/status is optional metadata on older sd-server builds
        return null;
      }),
    ]);

    if (capRes.status === 401 || capRes.status === 403) {
      return {
        ok: false,
        message: `stable-diffusion.cpp server requires a valid Bearer API key${targetSuffix}`,
        latencyMs: Date.now() - startedAt,
      };
    }

    if (!capRes.ok) {
      return {
        ok: false,
        message: `stable-diffusion.cpp endpoint returned HTTP ${capRes.status}${targetSuffix}`,
        latencyMs: Date.now() - startedAt,
      };
    }

    const capJson = (await capRes.json().catch(() => {
      // fail-open: unreadable capabilities body still indicates a reachable sd-server
      return null;
    })) as SdcppCapabilitiesResponse | null;
    const statusJson = statusRes?.ok
      ? ((await statusRes.json().catch(() => {
          // fail-open: unreadable models/status body is optional
          return null;
        })) as SdcppModelStatusResponse | null)
      : null;

    const loadedLabel =
      statusJson?.recipe ||
      capJson?.runtime?.recipe ||
      capJson?.model?.name ||
      capJson?.model?.architecture;

    return {
      ok: true,
      message: loadedLabel
        ? `Connected to stable-diffusion.cpp (${loadedLabel})`
        : 'Connected to stable-diffusion.cpp server (GGUF)',
      modelCount,
      latencyMs: Date.now() - startedAt,
    };
  } catch (err) {
    return buildProviderConnectionFailure(err, {
      providerKind: 'local-video',
      baseUrl: rootUrl,
      apiKey: provider.apiKey,
      latencyMs: Date.now() - startedAt,
    });
  }
}

export async function generateViaSdcppImage(
  opts: SdcppImageGenerationOptions,
): Promise<SdcppGenerationResult> {
  const rootUrl = normalizeSdcppBaseUrl(opts.baseUrl);
  const isUpscale = opts.mode === 'upscale' || opts.model.toLowerCase().includes('upscal');

  const payload: Record<string, unknown> = {
    prompt: opts.prompt || (isUpscale ? 'high resolution sharp detail restoration' : ''),
    negative_prompt: opts.negativePrompt || '',
    width: opts.width,
    height: opts.height,
    batch_count: 1,
    output_format: 'png',
    ...(opts.seed !== undefined ? { seed: opts.seed } : {}),
  };

  if (isUpscale) {
    const source = opts.referenceImages?.[0];
    if (!source) {
      throw new Error('Local image upscale requires a source image.');
    }
    const scale = opts.outscale && Number.isFinite(opts.outscale) ? Math.min(4, Math.max(1.5, opts.outscale)) : 2;
    payload.init_image = await toDataUri(source, 'source.png', opts.resolveMedia, opts.signal);
    payload.strength = 0.35;
    payload.hires = {
      enabled: true,
      upscaler: 'Latent (bicubic antialiased)',
      scale,
      denoising_strength: 0.35,
    };
  } else if (opts.referenceImages?.length) {
    const refs: string[] = [];
    for (let i = 0; i < opts.referenceImages.length; i++) {
      refs.push(
        await toDataUri(opts.referenceImages[i], `ref_${i + 1}.png`, opts.resolveMedia, opts.signal),
      );
    }
    payload.ref_images = refs;
  }

  await opts.onProgress?.(
    isUpscale ? 'Submitting image upscale job to sd.cpp...' : 'Submitting image job to sd.cpp...',
  );
  const res = await fetch(`${rootUrl}/sdcpp/v1/img_gen`, {
    method: 'POST',
    headers: buildHeaders(opts.apiKey, { 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
    signal: withTimeout(opts.signal, 60_000),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => {
      // fail-open: response body is diagnostic-only when throwing HTTP error
      return '';
    });
    throw new Error(`sd.cpp /sdcpp/v1/img_gen failed (HTTP ${res.status}): ${errText.slice(0, 300)}`);
  }

  const submitted = (await res.json()) as SdcppJobResponse;
  const completed = await pollSdcppJob(
    rootUrl,
    submitted,
    opts.apiKey,
    opts.signal,
    opts.onProgress,
    10 * 60_000,
  );

  const fmt = (completed.result?.output_format || 'png').toLowerCase();
  const mimeType = fmt === 'jpeg' || fmt === 'jpg' ? 'image/jpeg' : fmt === 'webp' ? 'image/webp' : 'image/png';
  const outputs: SdcppMediaOutput[] = [];
  for (const item of completed.result?.images ?? []) {
    if (item.b64_json) {
      outputs.push({ buffer: Buffer.from(item.b64_json, 'base64'), mimeType });
    }
  }
  if (!outputs.length && completed.result?.b64_json) {
    outputs.push({ buffer: Buffer.from(completed.result.b64_json, 'base64'), mimeType });
  }
  if (!outputs.length) {
    throw new Error('stable-diffusion.cpp img_gen completed without image outputs');
  }
  return { outputs, predictionId: completed.id };
}

export async function generateViaSdcppVideo(
  opts: SdcppVideoGenerationOptions,
): Promise<SdcppGenerationResult> {
  const rootUrl = normalizeSdcppBaseUrl(opts.baseUrl);
  const duration = opts.duration ?? 5;
  const fps = 24;
  const videoFrames = Math.min(241, Math.max(9, Math.round(duration * fps)));

  const payload: Record<string, unknown> = {
    prompt: opts.prompt,
    negative_prompt: opts.negativePrompt || '',
    width: opts.width,
    height: opts.height,
    video_frames: videoFrames,
    fps,
    output_format: 'mp4',
    ...(opts.seed !== undefined ? { seed: opts.seed } : {}),
  };

  if (opts.image) {
    payload.init_image = await toDataUri(opts.image, 'first_frame.png', opts.resolveMedia, opts.signal);
  }
  if (opts.lastImage) {
    payload.end_image = await toDataUri(opts.lastImage, 'last_frame.png', opts.resolveMedia, opts.signal);
  }
  if (!opts.image && !opts.lastImage && opts.referenceImages?.length) {
    const refs: string[] = [];
    for (let i = 0; i < opts.referenceImages.length; i++) {
      refs.push(
        await toDataUri(opts.referenceImages[i], `ref_${i + 1}.png`, opts.resolveMedia, opts.signal),
      );
    }
    payload.ref_images = refs;
  }

  await opts.onProgress?.('Submitting GGUF video job to sd.cpp...');
  const res = await fetch(`${rootUrl}/sdcpp/v1/vid_gen`, {
    method: 'POST',
    headers: buildHeaders(opts.apiKey, { 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
    signal: withTimeout(opts.signal, 60_000),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => {
      // fail-open: response body is diagnostic-only when throwing HTTP error
      return '';
    });
    throw new Error(`sd.cpp /sdcpp/v1/vid_gen failed (HTTP ${res.status}): ${errText.slice(0, 400)}`);
  }

  const submitted = (await res.json()) as SdcppJobResponse;
  const completed = await pollSdcppJob(
    rootUrl,
    submitted,
    opts.apiKey,
    opts.signal,
    opts.onProgress,
    20 * 60_000,
  );

  const rawB64 = completed.result?.b64_json;
  if (!rawB64) {
    throw new Error('stable-diffusion.cpp vid_gen completed without video output');
  }
  const fmt = (completed.result?.output_format || 'mp4').toLowerCase();
  const mimeType =
    completed.result?.mime_type ||
    (fmt === 'webm' ? 'video/webm' : fmt === 'webp' ? 'image/webp' : fmt === 'avi' ? 'video/x-msvideo' : 'video/mp4');

  return {
    outputs: [{ buffer: Buffer.from(rawB64, 'base64'), mimeType }],
    predictionId: completed.id,
  };
}
