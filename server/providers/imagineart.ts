import { hash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { ModelDescriptor, ModelModality } from '../../shared/types.ts';

export const DEFAULT_IMAGINEART_BASE_URL = 'https://api.imagine.art/v1';

interface ImagineArtInputSpec {
  name: string;
  kind?: string;
  required?: boolean;
  values?: string[] | null;
}
interface ImagineArtModelRow { id?: string; type?: string; inputs?: ImagineArtInputSpec[] }

const CATALOG_TTL_MS = 15 * 60_000;
// Catalog + input schemas cached per connection, so a preview or a second
// instance cannot overwrite another connection's schemas. The API rejects
// unknown input fields with 400, so generation filters to these.
let cachedCatalog: {
  key: string;
  fetchedAt: number;
  models: ModelDescriptor[];
  specs: Map<string, ImagineArtInputSpec[]>;
} | null = null;
const specsByConnection = new Map<string, Map<string, ImagineArtInputSpec[]>>();

function headers(apiKey: string, extra: Record<string, string> = {}): Record<string, string> {
  return { Authorization: `Bearer ${apiKey}`, 'User-Agent': 'OpenTV/1.0', ...extra };
}

function base(baseUrl?: string): string {
  return (baseUrl || DEFAULT_IMAGINEART_BASE_URL).replace(/\/$/, '');
}

function connectionKey(baseUrl: string | undefined, apiKey: string | undefined): string {
  return hash('sha256', JSON.stringify([base(baseUrl), apiKey]));
}

function requestSignal(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

async function readJson(res: Response): Promise<any> {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`ImagineArt returned a non-JSON response (${res.status}): ${text.slice(0, 300)}`);
  }
}

export async function listImagineArtModels(options: {
  apiKey?: string;
  baseUrl?: string;
  forceRefresh?: boolean;
  preview?: boolean;
  signal?: AbortSignal;
  fetcher?: typeof fetch;
  onCatalogError?: (error: unknown) => void;
} = {}): Promise<ModelDescriptor[]> {
  if (!options.apiKey) return [];
  const fetcher = options.fetcher ?? globalThis.fetch;
  const key = connectionKey(options.baseUrl, options.apiKey);
  const cached = !options.preview && !options.forceRefresh && cachedCatalog?.key === key ? cachedCatalog : null;
  if (cached && Date.now() - cached.fetchedAt < CATALOG_TTL_MS) return cached.models;

  const models: ModelDescriptor[] = [];
  const specs = new Map<string, ImagineArtInputSpec[]>();
  try {
    let cursor: string | null = null;
    for (let page = 0; page < 10; page++) {
      const url = `${base(options.baseUrl)}/models?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
      const res = await fetcher(url, {
        headers: headers(options.apiKey, { Accept: 'application/json' }),
        signal: requestSignal(options.signal, 12_000),
      });
      if (!res.ok) throw new Error(`ImagineArt catalog HTTP ${res.status}`);
      const json = (await readJson(res)) as { data?: ImagineArtModelRow[]; pagination?: { has_more?: boolean; next_cursor?: string | null } };
      for (const row of Array.isArray(json?.data) ? json.data : []) {
        if (!row?.id || (row.type !== 'image' && row.type !== 'video')) continue;
        if (Array.isArray(row.inputs)) specs.set(row.id, row.inputs);
        models.push({
          id: `imagineart:${row.id}`,
          name: row.id,
          displayName: row.id,
          providerId: 'imagineart',
          providerKind: 'imagineart',
          modality: row.type,
          categories: [row.type.toUpperCase()],
          costTier: 'standard',
          priceLabel: 'ImagineArt BYOK',
        });
      }
      cursor = json?.pagination?.has_more ? json.pagination.next_cursor ?? null : null;
      if (!cursor) break;
    }
  } catch (error) {
    // A failure on a later page must not look like a complete catalog.
    options.onCatalogError?.(error);
    return cached?.models ?? [];
  }
  specsByConnection.set(key, specs);
  if (!options.preview) cachedCatalog = { key, fetchedAt: Date.now(), models, specs };
  return models;
}

function extractOutputs(data: any, modality: ModelModality): string[] {
  const raw = modality === 'image' ? data?.images : data?.videos;
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return list
    .flatMap((item) =>
      typeof item === 'string'
        ? [item]
        : item && typeof item === 'object' && typeof (item as { url?: unknown }).url === 'string'
          ? [(item as { url: string }).url]
          : [],
    )
    .slice(0, 8);
}

const TERMINAL_FAILURES = ['failed', 'cancelled', 'canceled', 'error', 'expired'];
// Fields a cold start (no catalog schema cached yet) may send. The same set
// the warm path keeps for the avatar model, so both paths filter alike.
const COLD_FIELDS = [
  'prompt', 'aspect_ratio', 'resolution', 'duration', 'generate_audio',
  'image_url', 'image_urls', 'reference_image_urls', 'end_image_url', 'audio_url',
];

function requireHttpsUrl(value: unknown, field: string): string {
  if (typeof value === 'string' && /^https:\/\//i.test(value.trim())) return value.trim();
  throw new Error(
    `ImagineArt ${field} needs a public https:// URL. Local files and data: URIs are not supported by its API.`,
  );
}

export async function generateImagineArtMedia(opts: {
  apiKey: string;
  model: string;
  modality: 'image' | 'video';
  prompt: string;
  image?: string | Buffer;
  lastImage?: string | Buffer;
  audio?: string | Buffer;
  aspectRatio?: string;
  resolution?: string;
  duration?: number;
  generateAudio?: boolean;
  extraParams?: Record<string, unknown>;
  baseUrl?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  pollMs?: number;
  fetcher?: typeof fetch;
}): Promise<{ urls: string[]; predictionId: string }> {
  const fetcher = opts.fetcher ?? globalThis.fetch;
  const modelId = opts.model.startsWith('imagineart:') ? opts.model.slice('imagineart:'.length) : opts.model;
  const candidate: Record<string, unknown> = { ...opts.extraParams, prompt: opts.prompt };
  if (opts.aspectRatio !== undefined) candidate.aspect_ratio = opts.aspectRatio;
  if (opts.resolution !== undefined) candidate.resolution = opts.resolution;
  if (opts.duration !== undefined) candidate.duration = opts.duration;
  if (opts.generateAudio !== undefined) candidate.generate_audio = opts.generateAudio;
  // Reference media must never be dropped silently: the API only accepts
  // public URLs, so local paths, Buffers and data: URIs fail up front
  // instead of quietly generating (and billing) a text-only result.
  if (opts.image !== undefined) candidate.image_url = requireHttpsUrl(opts.image, 'image_url');
  if (opts.lastImage !== undefined) candidate.end_image_url = requireHttpsUrl(opts.lastImage, 'end_image_url');
  if (opts.audio !== undefined) candidate.audio_url = requireHttpsUrl(opts.audio, 'audio_url');
  for (const field of ['image_url', 'end_image_url', 'audio_url']) {
    if (candidate[field] !== undefined) candidate[field] = requireHttpsUrl(candidate[field], field);
  }
  for (const field of ['image_urls', 'reference_image_urls', 'reference_audio_urls', 'reference_video_urls']) {
    if (Array.isArray(candidate[field])) {
      candidate[field] = (candidate[field] as unknown[]).map((value) => requireHttpsUrl(value, field));
    }
  }

  const specs = specsByConnection.get(connectionKey(opts.baseUrl, opts.apiKey))?.get(modelId);
  let input: Record<string, unknown>;
  if (specs?.length) {
    const allowed = new Map(specs.map((spec) => [spec.name, spec]));
    // Edit/reference models take a URL list instead of a single image_url.
    for (const listField of ['image_urls', 'reference_image_urls']) {
      if (allowed.has(listField) && !allowed.has('image_url') && candidate.image_url && !candidate[listField]) {
        candidate[listField] = [candidate.image_url];
      }
    }
    input = {};
    for (const [key, value] of Object.entries(candidate)) {
      const spec = allowed.get(key);
      if (!spec || value === undefined) continue;
      if (spec.values?.length) {
        // Canvas values differ in case/type from the catalog enum
        // ("720p" vs "720P", duration 5 vs "5"); send the catalog's form.
        const match = spec.values.find((v) => String(v).toLowerCase() === String(value).toLowerCase());
        if (match === undefined) continue;
        input[key] = match;
      } else if (spec.kind === 'int' && typeof value !== 'number') {
        const num = Number(value);
        if (Number.isFinite(num)) input[key] = num;
      } else {
        input[key] = value;
      }
    }
    const missing = specs.filter((spec) => spec.required && (input[spec.name] === undefined || input[spec.name] === ''));
    if (missing.length) {
      throw new Error(`ImagineArt model "${modelId}" requires input(s): ${missing.map((spec) => spec.name).join(', ')}`);
    }
  } else {
    input = Object.fromEntries(
      Object.entries(candidate).filter(([key, value]) => COLD_FIELDS.includes(key) && value !== undefined),
    );
    if (modelId === 'imagineart-frame-1.0') {
      // Avatar model: a photo and a voice clip become a talking video.
      input.resolution ??= '720p';
      const missing = ['image_url', 'audio_url'].filter((key) => !input[key]);
      if (missing.length) throw new Error(`ImagineArt model "${modelId}" requires input(s): ${missing.join(', ')}`);
    }
  }

  const submitRes = await fetcher(`${base(opts.baseUrl)}/${opts.modality}/generate`, {
    method: 'POST',
    headers: headers(opts.apiKey, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ model: modelId, input }),
    signal: requestSignal(opts.signal, 90_000),
  });
  const submitText = await submitRes.text();
  let submitJson: { data?: any; message?: string } | null = null;
  try {
    submitJson = JSON.parse(submitText);
  } catch {
    if (!submitRes.ok) {
      throw new Error(`ImagineArt submit error (${submitRes.status}): ${submitText.slice(0, 300)}`);
    }
    throw new Error(`ImagineArt returned a non-JSON response (${submitRes.status}): ${submitText.slice(0, 300)}`);
  }
  if (!submitRes.ok) {
    throw new Error(
      `ImagineArt submit error (${submitRes.status}): ${(submitJson?.message || JSON.stringify(submitJson ?? {})).slice(0, 300)}`,
    );
  }
  let data = submitJson?.data ?? submitJson;
  const taskId = String(data?.id || '');
  if (!taskId) throw new Error('ImagineArt did not return a generation id');

  const deadline = Date.now() + (opts.timeoutMs ?? 600_000);
  while (Date.now() < deadline) {
    if (data?.status === 'completed') {
      const urls = extractOutputs(data, opts.modality);
      if (!urls.length) throw new Error('ImagineArt completed without media output');
      return { urls, predictionId: taskId };
    }
    if (TERMINAL_FAILURES.includes(String(data?.status))) {
      throw new Error(`ImagineArt generation ${data.status}`);
    }
    opts.signal?.throwIfAborted();
    await delay(opts.pollMs ?? (opts.modality === 'video' ? 5_000 : 3_000), undefined, { signal: opts.signal });
    const pollRes = await fetcher(`${base(opts.baseUrl)}/generations/${encodeURIComponent(taskId)}/status`, {
      headers: headers(opts.apiKey),
      signal: requestSignal(opts.signal, 30_000),
    });
    if (!pollRes.ok) {
      if (pollRes.status >= 500 || pollRes.status === 429) continue;
      const body = await pollRes.text();
      throw new Error(`ImagineArt poll HTTP ${pollRes.status}: ${body.slice(0, 300)}`);
    }
    const pollJson = await readJson(pollRes);
    data = pollJson?.data ?? pollJson;
  }
  throw new Error(`ImagineArt ${opts.modality} generation timed out`);
}
