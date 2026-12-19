import { hash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { ModelDescriptor, ModelModality } from '../../shared/types.ts';

export const DEFAULT_AIBOOM_BASE_URL = 'https://aiboom.ai';

const CATALOG_TTL_MS = 15 * 60_000;
const TERMINAL_DONE = new Set(['done', 'completed', 'succeeded']);
const TERMINAL_FAILED = new Set(['failed', 'error', 'canceled', 'cancelled', 'expired']);
const AUDIO_REF_MODELS = new Set(['seedance25', 'seedance25_flash']);

let cachedAiboomModels: { key: string; fetchedAt: number; models: ModelDescriptor[] } | null = null;

export function clearAiboomModelsCache(): void {
  cachedAiboomModels = null;
}

export function normalizeAiboomBaseUrl(raw?: string): string {
  const trimmed = (raw || DEFAULT_AIBOOM_BASE_URL).trim().replace(/\/+$/, '');
  if (!trimmed) return DEFAULT_AIBOOM_BASE_URL;
  return trimmed.replace(/\/(?:api\/v1|mcp)$/i, '');
}

function aiboomHeaders(apiKey: string, extra?: Record<string, string>): Record<string, string> {
  return {
    Authorization: `Bearer ${apiKey}`,
    'User-Agent': 'OpenTV/1.0',
    ...extra,
  };
}

function combinedSignal(callerSignal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return callerSignal ? AbortSignal.any([callerSignal, timeout]) : timeout;
}

function parseJsonResult(text: string): { ok: true; value: unknown } | { ok: false; error?: unknown } {
  if (!text.trim()) return { ok: false };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (error) {
    return { ok: false, error };
  }
}

function sanitizeErrorBody(raw: string, apiKey: string): string {
  let out = raw.trim();
  if (apiKey) out = out.split(apiKey).join('[REDACTED]');
  out = out.replace(/mcp_[0-9a-fA-F]{16,}/g, '[REDACTED_TOKEN]');
  out = out.replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]');
  return out.slice(0, 300);
}

function extractApiErrorMessage(status: number, bodyText: string, apiKey: string): string {
  const parsedResult = parseJsonResult(bodyText);
  const parsed = parsedResult.ok ? parsedResult.value : null;
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const record = parsed as Record<string, unknown>;
    const err = record.error;
    if (err && typeof err === 'object' && !Array.isArray(err)) {
      const msg = (err as Record<string, unknown>).message;
      if (typeof msg === 'string' && msg.trim()) {
        return sanitizeErrorBody(msg, apiKey);
      }
    } else if (typeof err === 'string' && err.trim()) {
      return sanitizeErrorBody(err, apiKey);
    } else if (typeof record.message === 'string' && record.message.trim()) {
      return sanitizeErrorBody(record.message, apiKey);
    }
  }
  const fallback = sanitizeErrorBody(bodyText, apiKey);
  return fallback || `HTTP ${status}`;
}

function classifyAiboomModality(rawKind: string, rawCategory: string, id: string): ModelModality | null {
  const kind = rawKind.trim().toLowerCase();
  const category = rawCategory.trim().toLowerCase();
  const slug = id.trim().toLowerCase();
  if (kind === 'video' || category === 'video') return 'video';
  if (kind === 'audio' || slug.startsWith('suno') || slug.startsWith('seed_audio')) return 'audio';
  if (kind === 'image' || kind === 'photo' || category === 'photo' || slug === 'image_upscale') return 'image';
  if (kind === 'tool' && /upscale|image|photo/.test(slug)) return 'image';
  return null;
}

function assertPublicHttpsUrl(value: string | Buffer, label: string): string {
  if (typeof value !== 'string') {
    throw new Error(
      `aiboom requires public https:// URLs for ${label} (local files, Buffers, and data: URIs are not supported).`,
    );
  }
  const trimmed = value.trim();
  if (!trimmed || !/^https:\/\//i.test(trimmed)) {
    throw new Error(
      `aiboom requires public https:// URLs for ${label} (local files, Buffers, and data: URIs are not supported).`,
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid aiboom ${label} URL.`);
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new Error(`aiboom requires clean public https:// URLs for ${label}.`);
  }
  return trimmed;
}

function extractAiboomOutputs(payload: Record<string, unknown>): string[] {
  const rawUrls: string[] = [];
  for (const key of ['urls', 'resultUrls'] as const) {
    const val = payload[key];
    if (Array.isArray(val) && val.length > 0) {
      for (const item of val) {
        if (typeof item === 'string' && item.trim()) rawUrls.push(item.trim());
      }
      if (rawUrls.length > 0) break;
    }
  }
  if (rawUrls.length === 0 && Array.isArray(payload.tracks)) {
    for (const track of payload.tracks) {
      if (track && typeof track === 'object' && !Array.isArray(track)) {
        const rec = track as Record<string, unknown>;
        const audioUrl =
          typeof rec.audioUrl === 'string' && rec.audioUrl.trim()
            ? rec.audioUrl.trim()
            : typeof rec.streamAudioUrl === 'string' && rec.streamAudioUrl.trim()
              ? rec.streamAudioUrl.trim()
              : '';
        if (audioUrl) rawUrls.push(audioUrl);
      }
    }
  }
  if (rawUrls.length === 0) {
    for (const key of ['signedUrl', 'resultUrl', 'url'] as const) {
      const val = payload[key];
      if (typeof val === 'string' && val.trim()) {
        rawUrls.push(val.trim());
        break;
      }
    }
  }
  return rawUrls.filter((u) => /^https:\/\//i.test(u)).slice(0, 8);
}

function collectCatalogRows(body: unknown): Array<Record<string, unknown>> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return [];
  const root = body as Record<string, unknown>;
  const modelsField = root.models;
  const rows: unknown[] = [];
  if (Array.isArray(modelsField)) {
    rows.push(...modelsField);
  } else if (modelsField && typeof modelsField === 'object' && !Array.isArray(modelsField)) {
    const grouped = modelsField as Record<string, unknown>;
    if (Array.isArray(grouped.all)) rows.push(...grouped.all);
    if (Array.isArray(grouped.video)) rows.push(...grouped.video);
    if (Array.isArray(grouped.photo)) rows.push(...grouped.photo);
    if (Array.isArray(grouped.image)) rows.push(...grouped.image);
    if (Array.isArray(grouped.audio)) rows.push(...grouped.audio);
    if (Array.isArray(grouped.tools)) rows.push(...grouped.tools);
  }
  if (rows.length === 0 && Array.isArray(root.wholesale)) {
    rows.push(...root.wholesale);
  }
  return rows.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && !Array.isArray(item)));
}

export async function testAiboomConnection(options: {
  apiKey: string;
  baseUrl?: string;
  signal?: AbortSignal;
  fetcher?: typeof fetch;
}): Promise<{ ok: boolean; status: number; message?: string }> {
  const apiKey = options.apiKey.trim();
  if (!apiKey) return { ok: false, status: 401, message: 'aiboom API key is required.' };
  const baseUrl = normalizeAiboomBaseUrl(options.baseUrl);
  const fetcher = options.fetcher ?? globalThis.fetch;
  const res = await fetcher(`${baseUrl}/api/v1/ping`, {
    headers: aiboomHeaders(apiKey, { Accept: 'application/json' }),
    signal: combinedSignal(options.signal, 12_000),
  });
  const text = await res.text();
  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      message: `aiboom connection error (${res.status}): ${extractApiErrorMessage(res.status, text, apiKey)}`,
    };
  }
  return { ok: true, status: res.status };
}

export async function listAiboomModels(options: {
  apiKey?: string;
  baseUrl?: string;
  forceRefresh?: boolean;
  preview?: boolean;
  signal?: AbortSignal;
  onCatalogError?: (error: unknown) => void;
  fetcher?: typeof fetch;
} = {}): Promise<ModelDescriptor[]> {
  const apiKey = options.apiKey?.trim() || '';
  if (!apiKey) return [];
  const baseUrl = normalizeAiboomBaseUrl(options.baseUrl);
  const fetcher = options.fetcher ?? globalThis.fetch;
  const key = hash('sha256', JSON.stringify([baseUrl, apiKey]));
  const cached =
    !options.preview && !options.forceRefresh && cachedAiboomModels?.key === key ? cachedAiboomModels : null;
  if (cached && Date.now() - cached.fetchedAt < CATALOG_TTL_MS) return cached.models;

  try {
    const res = await fetcher(`${baseUrl}/api/v1/models`, {
      headers: aiboomHeaders(apiKey, { Accept: 'application/json' }),
      signal: combinedSignal(options.signal, 12_000),
    });
    const text = await res.text();
    if (!res.ok) {
      options.onCatalogError?.(
        new Error(`aiboom catalog HTTP ${res.status}: ${extractApiErrorMessage(res.status, text, apiKey)}`),
      );
      return [];
    }
    const parsedResult = parseJsonResult(text);
    const parsed = parsedResult.ok ? parsedResult.value : null;
    const rows = collectCatalogRows(parsed);
    const seen = new Set<string>();
    const models: ModelDescriptor[] = [];
    for (const row of rows) {
      const modelId = typeof row.id === 'string' ? row.id.trim() : '';
      if (!modelId || seen.has(modelId)) continue;
      if (row.available === false) continue;
      const modality = classifyAiboomModality(String(row.kind ?? ''), String(row.category ?? ''), modelId);
      if (!modality) continue;
      seen.add(modelId);
      const label = String(row.name || row.displayName || modelId);
      const categoryLabel = String(row.category || row.kind || modality).toUpperCase();
      models.push({
        id: `aiboom:${modelId}`,
        name: label,
        displayName: label,
        providerId: 'aiboom',
        providerKind: 'aiboom',
        modality,
        categories: [categoryLabel],
        costTier: 'standard',
        priceLabel: 'aiboom BYOK',
      });
    }
    if (!options.preview) {
      cachedAiboomModels = { key, fetchedAt: Date.now(), models };
    }
    return models;
  } catch (error) {
    options.onCatalogError?.(error);
    return cached?.models ?? [];
  }
}

export async function generateAiboomMedia(opts: {
  apiKey: string;
  model: string;
  modality: Exclude<ModelModality, 'text'>;
  prompt: string;
  image?: string | Buffer;
  lastImage?: string | Buffer;
  referenceImages?: Array<string | Buffer>;
  audio?: string | Buffer;
  aspectRatio?: string;
  resolution?: string;
  duration?: number;
  extraParams?: Record<string, unknown>;
  baseUrl?: string;
  timeoutMs?: number;
  pollIntervalMs?: number;
  signal?: AbortSignal;
  fetcher?: typeof fetch;
}): Promise<{ urls: string[]; predictionId: string }> {
  const apiKey = opts.apiKey.trim();
  if (!apiKey) throw new Error('aiboom API key is missing.');
  const baseUrl = normalizeAiboomBaseUrl(opts.baseUrl);
  const fetcher = opts.fetcher ?? globalThis.fetch;
  const modelId = opts.model.startsWith('aiboom:') ? opts.model.slice('aiboom:'.length).trim() : opts.model.trim();
  if (!modelId) throw new Error('aiboom model id is required.');

  const imageUrls: string[] = [];
  const pushImageRef = (value: string | Buffer | undefined, label: string) => {
    if (value === undefined) return;
    const validated = assertPublicHttpsUrl(value, label);
    if (!imageUrls.includes(validated)) imageUrls.push(validated);
  };
  pushImageRef(opts.image, 'reference image');
  if (opts.referenceImages?.length) {
    for (const ref of opts.referenceImages) {
      pushImageRef(ref, 'reference image');
    }
  }
  pushImageRef(opts.lastImage, 'end frame image');

  const audioUrls: string[] = [];
  if (opts.audio !== undefined) {
    if (!AUDIO_REF_MODELS.has(modelId.toLowerCase())) {
      throw new Error('aiboom audio reference inputs are only supported by seedance25 and seedance25_flash.');
    }
    audioUrls.push(assertPublicHttpsUrl(opts.audio, 'audio reference'));
  }

  const prompt = opts.prompt.trim() || (modelId === 'image_upscale' ? 'upscale' : '');
  if (!prompt) throw new Error('aiboom generation prompt must not be empty.');

  const quoteBody: Record<string, unknown> = {
    modelId,
    refCount: imageUrls.length,
  };
  if (opts.modality === 'video' && typeof opts.duration === 'number' && Number.isFinite(opts.duration) && opts.duration > 0) {
    quoteBody.seconds = Math.round(opts.duration);
  }
  if (opts.aspectRatio && opts.aspectRatio !== 'auto') {
    quoteBody.aspect = opts.aspectRatio;
  }
  if (opts.modality === 'video' && opts.resolution?.trim()) {
    quoteBody.resolution = opts.resolution.trim().toLowerCase();
  }

  const jsonHeaders = aiboomHeaders(apiKey, {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  });

  // Step 1: Server-signed quote before any credit spend.
  const quoteRes = await fetcher(`${baseUrl}/api/v1/quotes`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify(quoteBody),
    signal: combinedSignal(opts.signal, 30_000),
  });
  const quoteText = await quoteRes.text();
  if (!quoteRes.ok) {
    throw new Error(`aiboom quote error (${quoteRes.status}): ${extractApiErrorMessage(quoteRes.status, quoteText, apiKey)}`);
  }
  const quoteResult = parseJsonResult(quoteText);
  const quoteParsed = quoteResult.ok ? quoteResult.value : null;
  if (!quoteParsed || typeof quoteParsed !== 'object' || Array.isArray(quoteParsed)) {
    throw new Error('aiboom quote returned a non-JSON response.');
  }
  const quoteData = quoteParsed as Record<string, unknown>;
  const quoteToken = typeof quoteData.quoteToken === 'string' ? quoteData.quoteToken.trim() : '';
  const quotedCredits = quoteData.credits;
  if (!quoteToken) {
    throw new Error('aiboom quote response did not include quoteToken.');
  }
  if (typeof quotedCredits !== 'number' || !Number.isInteger(quotedCredits) || quotedCredits < 0) {
    throw new Error('aiboom quote response did not include a valid integer credits amount.');
  }

  opts.signal?.throwIfAborted();

  // Step 2: Submit generation using the signed quote token.
  const startBody: Record<string, unknown> = {
    ...opts.extraParams,
    quoteToken,
    prompt,
  };
  if (imageUrls.length > 0) startBody.imageUrls = imageUrls;
  if (audioUrls.length > 0) startBody.audioUrls = audioUrls;

  const submitRes = await fetcher(`${baseUrl}/api/v1/generations`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify(startBody),
    signal: combinedSignal(opts.signal, 60_000),
  });
  const submitText = await submitRes.text();
  if (!submitRes.ok) {
    throw new Error(`aiboom submit error (${submitRes.status}): ${extractApiErrorMessage(submitRes.status, submitText, apiKey)}`);
  }
  const submitResult = parseJsonResult(submitText);
  const submitParsed = submitResult.ok ? submitResult.value : null;
  if (!submitParsed || typeof submitParsed !== 'object' || Array.isArray(submitParsed)) {
    throw new Error('aiboom submit returned a non-JSON response.');
  }
  const submitData = submitParsed as Record<string, unknown>;
  const jobId = typeof submitData.jobId === 'string' ? submitData.jobId.trim() : '';
  if (!jobId) {
    throw new Error('aiboom did not return a jobId.');
  }

  // Step 3: Poll until terminal status.
  const pollIntervalMs = Math.max(100, opts.pollIntervalMs ?? (opts.modality === 'video' ? 4_000 : 2_000));
  const deadline = Date.now() + (opts.timeoutMs ?? (opts.modality === 'video' ? 300_000 : 180_000));
  let current: Record<string, unknown> = submitData;

  while (Date.now() < deadline) {
    const state = String(current.status ?? '').trim().toLowerCase();
    if (TERMINAL_DONE.has(state)) {
      const urls = extractAiboomOutputs(current);
      if (!urls.length) {
        throw new Error('aiboom completed without a valid https:// media output URL.');
      }
      return { urls, predictionId: jobId };
    }
    if (TERMINAL_FAILED.has(state)) {
      const errDetail = sanitizeErrorBody(String(current.error || current.errorCode || state), apiKey);
      const refundNote = current.refunded
        ? ' Credits were automatically refunded.'
        : current.refundPending
          ? ' Automatic credit refund is pending.'
          : '';
      throw new Error(`aiboom generation ${state}: ${errDetail}.${refundNote}`);
    }

    opts.signal?.throwIfAborted();
    const remainingBeforeWait = deadline - Date.now();
    if (remainingBeforeWait <= 0) break;
    await delay(Math.min(pollIntervalMs, remainingBeforeWait), undefined, { signal: opts.signal });

    const pollRes = await fetcher(`${baseUrl}/api/v1/generations/${encodeURIComponent(jobId)}`, {
      headers: aiboomHeaders(apiKey, { Accept: 'application/json' }),
      signal: combinedSignal(opts.signal, 30_000),
    });
    const pollText = await pollRes.text();
    if (!pollRes.ok) {
      if (pollRes.status >= 500 || pollRes.status === 429) {
        const retryAfter = Number.parseInt(pollRes.headers.get('retry-after') ?? '', 10);
        if (pollRes.status === 429 && Number.isFinite(retryAfter) && retryAfter > 0) {
          const waitLeft = deadline - Date.now();
          if (waitLeft > 0) {
            await delay(Math.min(retryAfter * 1000, waitLeft), undefined, { signal: opts.signal });
          }
        }
        continue;
      }
      throw new Error(`aiboom poll error (${pollRes.status}): ${extractApiErrorMessage(pollRes.status, pollText, apiKey)}`);
    }
    const pollResult = parseJsonResult(pollText);
    const pollParsed = pollResult.ok ? pollResult.value : null;
    if (!pollParsed || typeof pollParsed !== 'object' || Array.isArray(pollParsed)) {
      throw new Error('aiboom poll returned a non-JSON response.');
    }
    current = pollParsed as Record<string, unknown>;
  }

  throw new Error(`aiboom ${opts.modality} generation timed out (jobId: ${jobId}).`);
}
