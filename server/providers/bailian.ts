import { setTimeout as delay } from 'node:timers/promises';
import {
  bailianApiOrigin,
  bailianVideoSpec,
  type BailianVideoSpec,
} from '../../shared/bailian.ts';
import { normalizeVideoMode } from '../../shared/node-validation.ts';
import { resolveMediaBinaries, validateMp4Buffer } from '../media/ffmpeg.ts';
import { downloadMediaOutput, toAtlasMediaInput } from './atlascloud.ts';
import { compatibleFetch } from './compatible.ts';

export interface BailianVideoOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  prompt: string;
  mode?: string;
  nodeMode?: string;
  image?: string | Buffer;
  lastImage?: string | Buffer;
  referenceImages?: Array<string | Buffer>;
  video?: string | Buffer;
  audio?: string | Buffer;
  duration?: number;
  resolution?: string;
  aspectRatio?: string;
  generateAudio?: boolean;
  extraParams?: Record<string, unknown>;
  onProgress?: (status: string) => void | Promise<void>;
  signal?: AbortSignal;
}

export interface BailianVideoTuning {
  pollIntervalMs?: number;
  maxWaitMs?: number;
}

interface BailianMedia {
  type: 'first_frame' | 'last_frame' | 'reference_image' | 'reference_video' | 'reference_audio';
  url: string;
}

interface BailianEnvelope {
  output?: {
    task_id?: string;
    task_status?: string;
    video_url?: string;
    code?: string;
    message?: string;
  };
  code?: string;
  message?: string;
  request_id?: string;
}

function requestSignal(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function sanitizeBailianError(body: unknown, rawText: string, apiKey: string): string {
  const envelope = (body ?? {}) as BailianEnvelope;
  const code = envelope.output?.code ?? envelope.code;
  const message = envelope.output?.message ?? envelope.message ?? rawText;
  let text = [code, message].filter((value) => typeof value === 'string' && value.trim()).join(': ');
  if (!text) text = rawText.trim();
  if (apiKey) text = text.replaceAll(apiKey, '***');
  return text.replace(/Bearer\s+\S+|https?:\/\/\S+/gi, '***').slice(0, 400);
}

async function readEnvelope(response: Response): Promise<{ body: BailianEnvelope | null; raw: string }> {
  const raw = await response.text().catch(() => {
    // fail-open: an unreadable error body still leaves the HTTP status available.
    return '';
  });
  if (!raw) return { body: null, raw: '' };
  try {
    return { body: JSON.parse(raw) as BailianEnvelope, raw };
  } catch {
    return { body: null, raw };
  }
}

function imageHint(input: string | Buffer): string | undefined {
  if (Buffer.isBuffer(input)) {
    if (input[0] === 0xff && input[1] === 0xd8) return 'image/jpeg';
    if (input.subarray(0, 4).toString('ascii') === 'RIFF' && input.subarray(8, 12).toString('ascii') === 'WEBP') {
      return 'image/webp';
    }
    return 'image/png';
  }
  const lower = input.toLowerCase().split(/[?#]/, 1)[0];
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.png')) return 'image/png';
  return undefined;
}

function audioHint(input: string | Buffer): string {
  if (typeof input === 'string' && input.toLowerCase().split(/[?#]/, 1)[0].endsWith('.wav')) return 'audio/wav';
  return 'audio/mpeg';
}

async function imageMediaUrl(input: string | Buffer): Promise<string> {
  return toAtlasMediaInput(input, imageHint(input));
}

async function audioMediaUrl(input: string | Buffer): Promise<string> {
  return toAtlasMediaInput(input, audioHint(input));
}

async function videoMediaUrl(input: string | Buffer): Promise<string> {
  if (typeof input === 'string' && /^(?:https?|oss):\/\//i.test(input.trim())) return input.trim();
  // The DashScope video-reference schema accepts a public HTTP(S) URL or an
  // oss:// temporary URL, not Base64. Do not silently upload a local file.
  throw new Error(
    'Bailian reference_video requires a public http(s) URL (or an oss:// temporary URL). Local video files are not supported by this endpoint.',
  );
}

function resolutionForApi(value: string | undefined, spec: BailianVideoSpec): string | undefined {
  if (!value?.trim()) return undefined;
  const normalized = value.trim().toLowerCase();
  if (!spec.resolutions.includes(normalized)) {
    throw new Error(`Resolution "${value}" is not supported by ${spec.id} (supported: ${spec.resolutions.join(', ')}).`);
  }
  return normalized.toUpperCase();
}

function durationForApi(value: number | undefined, spec: BailianVideoSpec, mode: string): number | undefined {
  if (mode === 'video-to-video' && spec.family === 'happywan') return -1;
  if (value === undefined || !Number.isFinite(value)) return undefined;
  if (!Number.isInteger(value)) throw new Error(`Duration for ${spec.id} must be an integer number of seconds.`);
  if (spec.family === 'happywan' && !(value === -1 || (value >= 2 && value <= 45))) {
    throw new Error('HappyWan duration must be -1 or an integer between 2 and 45 seconds.');
  }
  if (spec.family === 'wan3' && !(value === -1 || (value >= 2 && value <= 30))) {
    throw new Error('Wan 3.0 Video duration must be -1 or an integer between 2 and 30 seconds.');
  }
  if (spec.family.startsWith('happyhorse') && !(value >= 3 && value <= 15)) {
    throw new Error('HappyHorse duration must be an integer between 3 and 15 seconds.');
  }
  return value;
}

function ratioForApi(
  value: string | undefined,
  spec: BailianVideoSpec,
  mode: string,
): string | undefined {
  if (spec.family === 'happyhorse-i2v') return undefined;
  if (mode === 'video-to-video' || mode === 'video-extend') return 'adaptive';
  if (!value?.trim()) return undefined;
  const normalized = value.trim().toLowerCase();
  if (normalized === 'auto') {
    return spec.family === 'happyhorse-t2v' || spec.family === 'happyhorse-r2v' ? undefined : 'adaptive';
  }
  if (normalized === 'adaptive') {
    return spec.family === 'happyhorse-t2v' || spec.family === 'happyhorse-r2v' ? undefined : 'adaptive';
  }
  if (!spec.aspectRatios.includes(normalized)) {
    throw new Error(`Aspect ratio "${value}" is not supported by ${spec.id} (supported: ${spec.aspectRatios.join(', ')}).`);
  }
  return normalized;
}

function wantsAudio(spec: BailianVideoSpec, mode: string): boolean {
  return spec.supportsAudio && mode !== 'video-to-video' && mode !== 'video-extend';
}

function buildMode(opts: BailianVideoOptions, spec: BailianVideoSpec): string {
  const hasImage = Boolean(opts.image || opts.lastImage);
  let mode = normalizeVideoMode(opts.mode ?? opts.nodeMode, spec.id, hasImage);
  const allInOne = spec.family === 'happywan' || spec.family === 'wan3';
  if (allInOne && mode === 'text-to-video') {
    // Nodes created before a model switch can still carry text-to-video while
    // media is wired. An all-in-one model can use the evidence to pick a mode.
    if (opts.video) mode = 'video-to-video';
    else if (opts.lastImage) mode = 'first-last-frame';
    else if ((opts.referenceImages?.length ?? 0) > 0 && !opts.image) mode = 'reference-to-video';
    else if (opts.image) mode = 'image-to-video';
  }
  if (mode === 'image-to-video' && opts.lastImage && allInOne) mode = 'first-last-frame';
  if (!spec.supportedModes.includes(mode)) {
    throw new Error(`Model "${spec.id}" does not support "${mode}" (supported: ${spec.supportedModes.join(', ')}).`);
  }
  return mode;
}

async function buildMedia(opts: BailianVideoOptions, spec: BailianVideoSpec, mode: string): Promise<BailianMedia[]> {
  const media: BailianMedia[] = [];
  const seen = new Set<string>();
  const push = (type: BailianMedia['type'], url: string) => {
    const key = `${type}:${url}`;
    if (seen.has(key)) return;
    seen.add(key);
    media.push({ type, url });
  };
  const allInOne = spec.family === 'happywan' || spec.family === 'wan3';
  const hasUnexpectedVideoInput = Boolean(opts.video || opts.audio);

  if (mode === 'text-to-video') {
    if (hasUnexpectedVideoInput || opts.image || opts.lastImage || opts.referenceImages?.length) {
      throw new Error(`Model "${spec.id}" uses text-to-video, so no media input may be supplied. Select an image/reference model mode instead.`);
    }
    return media;
  }

  if (mode === 'reference-to-video') {
    const refs: Array<string | Buffer> = [];
    if (opts.image) refs.push(opts.image);
    if (opts.lastImage) refs.push(opts.lastImage);
    refs.push(...(opts.referenceImages ?? []));
    if (!refs.length && !opts.video && !opts.audio) {
      throw new Error(`Model "${spec.id}" reference-to-video requires at least one reference input.`);
    }
    for (const ref of refs) push('reference_image', await imageMediaUrl(ref));
    if (spec.family === 'happyhorse-r2v') {
      if (hasUnexpectedVideoInput) throw new Error('HappyHorse R2V supports reference images only (no video/audio reference).');
    } else if (allInOne) {
      if (opts.video) push('reference_video', await videoMediaUrl(opts.video));
      if (opts.audio) push('reference_audio', await audioMediaUrl(opts.audio));
    }
    return media;
  }

  if (mode === 'image-to-video' || mode === 'first-last-frame') {
    const first = opts.image ?? opts.referenceImages?.[0];
    if (!first) throw new Error(`Model "${spec.id}" ${mode} requires a first-frame image.`);
    if (mode === 'first-last-frame' && !opts.lastImage) {
      throw new Error(`Model "${spec.id}" first-last-frame requires both a first-frame and a last-frame image.`);
    }
    if (mode === 'first-last-frame' && !spec.supportsFirstLastFrame) {
      throw new Error(`Model "${spec.id}" does not accept a last-frame image.`);
    }
    if (hasUnexpectedVideoInput) throw new Error(`Model "${spec.id}" ${mode} accepts images only.`);
    push('first_frame', await imageMediaUrl(first));
    if (mode === 'first-last-frame' && opts.lastImage) push('last_frame', await imageMediaUrl(opts.lastImage));
    return media;
  }

  if (mode === 'video-to-video' || mode === 'video-extend') {
    if (!opts.video) throw new Error(`Model "${spec.id}" ${mode} requires a source video.`);
    push('reference_video', await videoMediaUrl(opts.video));
    return media;
  }

  return media;
}

function buildPayload(opts: BailianVideoOptions, spec: BailianVideoSpec, mode: string, media: BailianMedia[]): Record<string, unknown> {
  const prompt = opts.prompt.trim();
  if (!prompt && !media.length) throw new Error('Bailian video generation requires a prompt or a media input.');
  if (!prompt && spec.family === 'happyhorse-r2v') throw new Error('HappyHorse R2V requires a prompt.');
  if (!prompt && mode === 'text-to-video') throw new Error('Bailian text-to-video requires a prompt.');

  const input: Record<string, unknown> = {};
  if (prompt) input.prompt = prompt;
  if (media.length) input.media = media;

  const parameters: Record<string, unknown> = {};
  if (spec.family === 'happywan') {
    parameters.reference_task_type =
      mode === 'reference-to-video' ? 'reference' : mode === 'video-to-video' ? 'edit' : mode === 'video-extend' ? 'extend' : 'auto';
  }
  const resolution = resolutionForApi(opts.resolution, spec);
  if (resolution) parameters.resolution = resolution;
  const ratio = ratioForApi(opts.aspectRatio, spec, mode);
  if (ratio) parameters.ratio = ratio;
  const duration = durationForApi(opts.duration, spec, mode);
  if (duration !== undefined) parameters.duration = duration;
  if (wantsAudio(spec, mode) && typeof opts.generateAudio === 'boolean') parameters.audio = opts.generateAudio;

  const extra = opts.extraParams ?? {};
  // Match OpenTV's other video providers: clean output unless the caller asks
  // for a watermark explicitly.
  parameters.watermark = typeof extra.watermark === 'boolean' ? extra.watermark : false;
  if (typeof extra.seed === 'number' && Number.isFinite(extra.seed)) parameters.seed = extra.seed;
  if (spec.family === 'wan3' && typeof extra.prompt_extend === 'boolean') parameters.prompt_extend = extra.prompt_extend;
  return { model: spec.id, input, parameters };
}

async function downloadBailianVideo(url: string, signal: AbortSignal | undefined): Promise<Buffer> {
  const parsed = URL.parse(url);
  if (!parsed || !['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error('Bailian video task succeeded without a valid video_url.');
  }
  const { buffer } = await downloadMediaOutput(parsed.href, {
    signal: requestSignal(signal, 180_000),
  });
  const { ffmpeg } = await resolveMediaBinaries();
  if (!ffmpeg) throw new Error('Install FFmpeg before downloading Bailian videos.');
  await validateMp4Buffer(buffer, ffmpeg, requestSignal(signal, 60_000));
  return buffer;
}

export async function generateBailianVideo(
  opts: BailianVideoOptions,
  tuning: BailianVideoTuning = {},
): Promise<{ predictionId: string; outputs: Array<{ buffer: Buffer; mimeType: string }> }> {
  const spec = bailianVideoSpec(opts.model);
  if (!spec) throw new Error(`Unsupported Bailian video model "${opts.model}".`);
  if (!opts.apiKey.trim()) throw new Error('Bailian API key is missing.');
  if (!opts.baseUrl.trim()) throw new Error('Bailian Base URL is missing.');
  const origin = bailianApiOrigin(opts.baseUrl);

  const mode = buildMode(opts, spec);
  const media = await buildMedia(opts, spec, mode);
  const payload = buildPayload(opts, spec, mode, media);
  const headers = {
    Authorization: `Bearer ${opts.apiKey.trim()}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'X-DashScope-Async': 'enable',
  };

  const submit = await compatibleFetch(`${origin}/api/v1/services/aigc/video-generation/video-synthesis`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    redirect: 'error',
    signal: requestSignal(opts.signal, 120_000),
  });
  const submitted = await readEnvelope(submit);
  if (!submit.ok) {
    throw new Error(`Bailian video submission failed (HTTP ${submit.status})${submitted.raw ? `: ${sanitizeBailianError(submitted.body, submitted.raw, opts.apiKey)}` : ''}`);
  }
  const taskId = typeof submitted.body?.output?.task_id === 'string' ? submitted.body.output.task_id.trim() : '';
  if (!taskId) {
    throw new Error(`Bailian video submission returned no task_id${submitted.raw ? `: ${sanitizeBailianError(submitted.body, submitted.raw, opts.apiKey)}` : ''}`);
  }

  const maxWaitMs = tuning.maxWaitMs ?? 60 * 60_000;
  const pollIntervalMs = tuning.pollIntervalMs ?? 5_000;
  const deadline = Date.now() + maxWaitMs;
  const pollHeaders = { Authorization: `Bearer ${opts.apiKey.trim()}`, Accept: 'application/json' };
  for (;;) {
    opts.signal?.throwIfAborted();
    if (Date.now() > deadline) throw new Error(`Bailian video task ${taskId} timed out.`);
    const poll = await compatibleFetch(`${origin}/api/v1/tasks/${encodeURIComponent(taskId)}`, {
      method: 'GET',
      headers: pollHeaders,
      redirect: 'error',
      signal: requestSignal(opts.signal, 60_000),
    });
    const result = await readEnvelope(poll);
    if (!poll.ok) {
      throw new Error(`Bailian video task lookup failed (HTTP ${poll.status})${result.raw ? `: ${sanitizeBailianError(result.body, result.raw, opts.apiKey)}` : ''}`);
    }
    const output = result.body?.output;
    if (!output || typeof output.task_status !== 'string') {
      throw new Error(`Bailian returned an invalid video task response${result.raw ? `: ${sanitizeBailianError(result.body, result.raw, opts.apiKey)}` : ''}`);
    }
    const status = output.task_status.toUpperCase();
    if (status === 'SUCCEEDED') {
      const videoUrl = typeof output.video_url === 'string' ? output.video_url : '';
      if (!videoUrl) throw new Error(`Bailian video task ${taskId} succeeded without a video_url.`);
      const buffer = await downloadBailianVideo(videoUrl, opts.signal);
      return { predictionId: taskId, outputs: [{ buffer, mimeType: 'video/mp4' }] };
    }
    if (status === 'FAILED' || status === 'CANCELED' || status === 'UNKNOWN') {
      const reason = sanitizeBailianError(result.body, result.raw, opts.apiKey);
      throw new Error(`Bailian video task ${taskId} ${status.toLowerCase()}${reason ? `: ${reason}` : ''}`);
    }
    if (status !== 'PENDING' && status !== 'RUNNING') {
      throw new Error(`Bailian video task ${taskId} returned unknown status "${output.task_status}".`);
    }
    await opts.onProgress?.(status.toLowerCase());
    await delay(pollIntervalMs, undefined, opts.signal ? { signal: opts.signal } : {});
  }
}
