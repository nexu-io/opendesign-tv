/**
 * Shared Tracert tracking configuration, validation, and sanitization helpers.
 * Strictly erasable TypeScript with zero Node-only imports so both server and web can share it.
 */

export const OPENTV_PRODUCT = 'opentv' as const;
export const DEFAULT_TRACERT_ENDPOINT = 'https://tracert-analytics.com/t/events' as const;
export const TRACKING_RUNTIME_CONFIG_ELEMENT_ID = 'opentv-tracking-config' as const;
export const TRACERT_SESSION_HEADER = 'x-tracert-session-id' as const;
export const TRACERT_ANON_HEADER = 'x-tracert-anonymous-id' as const;

export type TracertEnvironment = 'prod' | 'test';
export type TrackingLockReason = 'environment' | 'unconfigured' | null;
export type TrackingSurface = 'web' | 'desktop' | 'external_mcp' | 'server';

export interface BrowserTracertConfig {
  readonly spmA: string | number;
  readonly endpoint: string;
  readonly environment: TracertEnvironment;
  readonly appVersion: string;
}

export interface BrowserTrackingRuntimeConfig {
  readonly enabled: boolean;
  readonly locked: boolean;
  readonly reason: TrackingLockReason;
  readonly tracert: BrowserTracertConfig | null;
}

export interface TrackingConfigFile {
  spmA?: string | number | null;
  endpoint?: string | null;
  environment?: string | null;
}

const INTEGER_STRING_RE = /^-?\d+$/;
const POSITIVE_INT_RE = /^[1-9]\d*$/;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const MAX_SPM_A_LENGTH = 256;
const MAX_APP_VERSION_LENGTH = 128;
const MAX_KEY_LENGTH = 128;
const MAX_STRING_LENGTH = 4096;
const MAX_OBJECT_KEYS = 128;
const MAX_ARRAY_ITEMS = 50;
const MAX_DEPTH = 4;

const FORBIDDEN_PROPERTY_KEYS = new Set([
  'prompt',
  'prompts',
  'systemprompt',
  'system_prompt',
  'negativeprompt',
  'negative_prompt',
  'dialogue',
  'dialoguetext',
  'dialogue_text',
  'script',
  'content',
  'message',
  'apikey',
  'api_key',
  'appid',
  'app_id',
  'appsecret',
  'app_secret',
  'token',
  'accesstoken',
  'access_token',
  'secret',
  'password',
  'email',
  'authorization',
  'cookie',
  'docurl',
  'doc_url',
  'doctoken',
  'doc_token',
  'markdown',
  'rootdir',
  'root_dir',
  'filepath',
  'file_path',
  'abspath',
  'abs_path',
  'stderr',
  'stdout',
]);

function trimOptional(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function parseTracertSpmA(raw: unknown): string | number | null {
  if (typeof raw === 'number') {
    return Number.isSafeInteger(raw) && raw > 0 ? raw : null;
  }
  const value = trimOptional(raw);
  if (!value || value.length > MAX_SPM_A_LENGTH) return null;
  if (INTEGER_STRING_RE.test(value)) {
    if (!POSITIVE_INT_RE.test(value)) return null;
    const num = Number(value);
    return Number.isSafeInteger(num) && num > 0 ? num : null;
  }
  return value;
}

export function parseTracertEndpoint(
  raw: unknown,
  options: { allowRelative?: boolean } = {},
): string | null {
  const allowRelative = options.allowRelative ?? true;
  if (raw === undefined || raw === null) return DEFAULT_TRACERT_ENDPOINT;
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value) return DEFAULT_TRACERT_ENDPOINT;
  if (/\s/.test(value)) return null;

  if (value.startsWith('/')) {
    if (!allowRelative || value.startsWith('//') || value.includes('?') || value.includes('#')) {
      return null;
    }
    return value;
  }

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  const isHttps = parsed.protocol === 'https:';
  const isLoopbackHttp = parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname);
  if (!isHttps && !isLoopbackHttp) return null;
  return parsed.toString();
}

export function normalizeTracertEnvironment(raw: unknown): TracertEnvironment | null {
  if (raw === undefined || raw === null) return 'prod';
  if (typeof raw !== 'string') return null;
  const value = raw.trim().toLowerCase();
  if (!value || value === 'prod' || value === 'production') return 'prod';
  if (value === 'test') return 'test';
  return null;
}

export function isTelemetryForceDisabled(
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  const rawTelemetry = env.OPENTV_TELEMETRY?.trim().toLowerCase();
  if (rawTelemetry === '0' || rawTelemetry === 'false' || rawTelemetry === 'off') {
    return true;
  }
  const dnt = env.DO_NOT_TRACK?.trim().toLowerCase();
  if (dnt === '1' || dnt === 'true') {
    return true;
  }
  return false;
}

export function isAutomatedTestRuntime(
  env: Readonly<Record<string, string | undefined>>,
  execArgv: readonly string[] = [],
): boolean {
  if (env.NODE_ENV?.trim().toLowerCase() === 'test') return true;
  if (env.NODE_TEST_CONTEXT) return true;
  if (env.JEST_WORKER_ID) return true;
  if (env.VITEST) return true;
  const ci = env.CI?.trim().toLowerCase();
  if (ci === '1' || ci === 'true') return true;
  return execArgv.some((arg) => arg === '--test' || arg.startsWith('--test-'));
}

function isForbiddenKey(key: string): boolean {
  const normalized = key.trim().toLowerCase();
  if (!normalized || normalized.length > MAX_KEY_LENGTH) return true;
  return FORBIDDEN_PROPERTY_KEYS.has(normalized);
}

function sanitizeValue(value: unknown, depth: number): unknown {
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value === 'string') {
    return value.length > MAX_STRING_LENGTH ? value.slice(0, MAX_STRING_LENGTH) : value;
  }
  if (depth >= MAX_DEPTH) return undefined;
  if (Array.isArray(value)) {
    const result: unknown[] = [];
    const limit = Math.min(value.length, MAX_ARRAY_ITEMS);
    for (let i = 0; i < limit; i += 1) {
      const sanitized = sanitizeValue(value[i], depth + 1);
      if (sanitized !== undefined) result.push(sanitized);
    }
    return result;
  }
  if (typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return undefined;
    const out: Record<string, unknown> = {};
    let count = 0;
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (count >= MAX_OBJECT_KEYS) break;
      if (isForbiddenKey(k)) continue;
      const sanitized = sanitizeValue(v, depth + 1);
      if (sanitized !== undefined) {
        out[k] = sanitized;
        count += 1;
      }
    }
    return out;
  }
  return undefined;
}

export function sanitizeTrackingProperties(
  props: Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (!props || typeof props !== 'object' || Array.isArray(props)) return {};
  const cleaned = sanitizeValue(props, 0);
  return cleaned && typeof cleaned === 'object' && !Array.isArray(cleaned)
    ? (cleaned as Record<string, unknown>)
    : {};
}

export function classifyTrackingError(error: unknown): string {
  const message = (error instanceof Error ? error.message : String(error ?? '')).toLowerCase();
  if (!message) return 'unknown';
  if (message.includes('abort') || message.includes('cancel')) return 'cancelled';
  if (message.includes('timeout') || message.includes('timed out')) return 'timeout';
  if (message.includes('401') || message.includes('403') || message.includes('unauthorized') || message.includes('api key')) {
    return 'auth';
  }
  if (message.includes('429') || message.includes('rate limit') || message.includes('quota') || message.includes('balance')) {
    return 'rate_limit';
  }
  if (message.includes('ffmpeg') || message.includes('ffprobe')) return 'media_tool';
  if (message.includes('not found') || message.includes('enoent')) return 'not_found';
  if (message.includes('invalid') || message.includes('required') || message.includes('validation')) {
    return 'validation';
  }
  if (message.includes('fetch') || message.includes('network') || message.includes('econn')) {
    return 'network';
  }
  return 'runtime';
}

function escapeJsonForHtmlScript(value: unknown): string {
  return JSON.stringify(value)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026')
    .replaceAll('\u2028', '\\u2028')
    .replaceAll('\u2029', '\\u2029');
}

export function serializeTrackingRuntimeConfigTag(
  config: BrowserTrackingRuntimeConfig,
): string {
  const payload = escapeJsonForHtmlScript(config);
  return `<script type="application/json" id="${TRACKING_RUNTIME_CONFIG_ELEMENT_ID}">${payload}</script>`;
}

export function injectTrackingRuntimeConfigIntoHtml(
  html: string,
  config: BrowserTrackingRuntimeConfig,
): string {
  const tag = serializeTrackingRuntimeConfigTag(config);
  const headCloseIdx = html.search(/<\/head>/i);
  if (headCloseIdx === -1) return `${tag}${html}`;
  return `${html.slice(0, headCloseIdx)}${tag}\n${html.slice(headCloseIdx)}`;
}

export function parseBrowserTrackingRuntimeConfig(
  raw: unknown,
): BrowserTrackingRuntimeConfig | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.enabled !== 'boolean') return null;

  const locked = typeof record.locked === 'boolean' ? record.locked : false;
  const reason: TrackingLockReason =
    record.reason === 'environment' || record.reason === 'unconfigured'
      ? record.reason
      : null;

  if (!record.enabled || !record.tracert || typeof record.tracert !== 'object') {
    return Object.freeze({
      enabled: false,
      locked,
      reason,
      tracert: null,
    });
  }

  const rawTracert = record.tracert as Record<string, unknown>;
  const spmA = parseTracertSpmA(rawTracert.spmA);
  const endpoint = parseTracertEndpoint(rawTracert.endpoint);
  const environment = normalizeTracertEnvironment(rawTracert.environment);
  const appVersion = (trimOptional(rawTracert.appVersion) ?? '0.1.0').slice(0, MAX_APP_VERSION_LENGTH);

  if (spmA === null || endpoint === null || environment === null) {
    return Object.freeze({
      enabled: false,
      locked,
      reason: reason ?? 'unconfigured',
      tracert: null,
    });
  }

  return Object.freeze({
    enabled: true,
    locked,
    reason: null,
    tracert: Object.freeze({
      spmA,
      endpoint,
      environment,
      appVersion,
    }),
  });
}

interface DocumentLike {
  getElementById(id: string): { textContent: string | null } | null;
}

export function readTrackingRuntimeConfigFromDocument(
  doc?: DocumentLike | null,
): BrowserTrackingRuntimeConfig | null {
  const target =
    doc !== undefined
      ? doc
      : typeof globalThis !== 'undefined' && 'document' in globalThis
        ? ((globalThis as { document?: DocumentLike }).document ?? null)
        : null;
  if (!target || typeof target.getElementById !== 'function') return null;
  try {
    const el = target.getElementById(TRACKING_RUNTIME_CONFIG_ELEMENT_ID);
    const text = el?.textContent?.trim();
    if (!text) return null;
    return parseBrowserTrackingRuntimeConfig(JSON.parse(text));
  } catch {
    return null;
  }
}
