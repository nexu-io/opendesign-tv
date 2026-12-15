import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TracertNode, type FlushResult } from '@powerformer/tracert/node';
import packageJson from '../package.json' with { type: 'json' };
import defaultTrackingConfig from '../shared/tracking-config.json' with { type: 'json' };
import {
  classifyTrackingError,
  isAutomatedTestRuntime,
  isTelemetryForceDisabled,
  normalizeTracertEnvironment,
  OPENTV_PRODUCT,
  parseTracertEndpoint,
  parseTracertSpmA,
  sanitizeTrackingProperties,
  TRACERT_ANON_HEADER,
  TRACERT_SESSION_HEADER,
  type BrowserTrackingRuntimeConfig,
  type TracertEnvironment,
  type TrackingConfigFile,
  type TrackingLockReason,
  type TrackingSurface,
} from '../shared/tracking-config.ts';

const DEFAULT_TRACKING_CONFIG: TrackingConfigFile = defaultTrackingConfig;
const MAX_HEADER_ID_LENGTH = 256;
const MAX_APP_VERSION_LENGTH = 128;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface RequestTrackingContext {
  readonly sessionId?: string;
  readonly anonymousId?: string;
  readonly userId?: string | null;
  readonly surface?: TrackingSurface;
  readonly dnt?: boolean;
}

export interface OpenTvTrackerOptions {
  readonly configDir?: string;
  readonly configFilePath?: string;
  readonly appVersion?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly execArgv?: readonly string[];
  readonly spmA?: string | number | null;
  readonly endpoint?: string | null;
  readonly environment?: string | null;
  readonly forceAllowInTests?: boolean;
  readonly fetch?: typeof fetch;
  readonly flushIntervalMs?: number;
  readonly batchSize?: number;
  readonly sdkName?: string;
  readonly initialTelemetryEnabled?: boolean;
  readonly getUserId?: () => string | null;
}

interface ResolvedTrackerRuntime {
  readonly spmA: string | number | null;
  readonly browserEndpoint: string | null;
  readonly nodeEndpoint: string | null;
  readonly environment: TracertEnvironment | null;
  readonly appVersion: string;
  readonly locked: boolean;
  readonly reason: TrackingLockReason;
  readonly configured: boolean;
}

function readPackageVersion(): string {
  const pkg = packageJson as { version?: unknown };
  return typeof pkg?.version === 'string' && pkg.version.trim()
    ? pkg.version.trim()
    : '0.1.0';
}

function defaultTrackingConfigDir(): string {
  return process.env.OPENTV_CONFIG_DIR?.trim() || path.join(os.homedir(), '.opentv');
}

function loadOrCreateInstallationId(configDir: string): string {
  const filePath = path.join(configDir, 'tracking-identity.json');
  try {
    if (existsSync(filePath)) {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as {
        installation_id?: unknown;
      };
      if (typeof parsed?.installation_id === 'string' && UUID_RE.test(parsed.installation_id)) {
        return parsed.installation_id;
      }
    }
  } catch {
    // Fall through to regenerate.
  }

  const installationId = randomUUID();
  const tmpPath = `${filePath}.${randomUUID()}.tmp`;
  try {
    mkdirSync(configDir, { recursive: true, mode: 0o700 });
    writeFileSync(
      tmpPath,
      JSON.stringify(
        {
          installation_id: installationId,
          created_at: new Date().toISOString(),
        },
        null,
        2,
      ),
      { mode: 0o600 },
    );
    renameSync(tmpPath, filePath);
  } catch {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // Ignore cleanup failures.
    }
  }
  return installationId;
}

function sanitizeHeaderId(raw: string | null): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_HEADER_ID_LENGTH || /\s/.test(trimmed)) {
    return undefined;
  }
  return trimmed;
}

export function extractRequestTrackingContext(
  req: Request,
  fallbackSurface: TrackingSurface = 'web',
): RequestTrackingContext {
  const sessionId = sanitizeHeaderId(req.headers.get(TRACERT_SESSION_HEADER));
  const anonymousId = sanitizeHeaderId(req.headers.get(TRACERT_ANON_HEADER));
  const rawSurface = req.headers.get('x-opentv-surface')?.trim().toLowerCase();
  const surface: TrackingSurface =
    rawSurface === 'desktop' || rawSurface === 'web' || rawSurface === 'external_mcp'
      ? rawSurface
      : fallbackSurface;
  const dnt =
    req.headers.get('dnt')?.trim() === '1' ||
    req.headers.get('sec-gpc')?.trim() === '1' ||
    req.headers.get('x-opentv-dnt')?.trim() === '1';
  return {
    ...(sessionId ? { sessionId } : {}),
    ...(anonymousId ? { anonymousId } : {}),
    surface,
    ...(dnt ? { dnt: true } : {}),
  };
}

function resolveRuntime(options: OpenTvTrackerOptions): ResolvedTrackerRuntime {
  const env = options.env ?? process.env;
  const execArgv = options.execArgv ?? process.execArgv;
  const appVersion = (options.appVersion?.trim() || readPackageVersion()).slice(
    0,
    MAX_APP_VERSION_LENGTH,
  );

  if (isTelemetryForceDisabled(env)) {
    return {
      spmA: null,
      browserEndpoint: null,
      nodeEndpoint: null,
      environment: null,
      appVersion,
      locked: true,
      reason: 'environment',
      configured: false,
    };
  }

  const hasExplicitOverride = options.spmA !== undefined || options.forceAllowInTests === true;
  if (!hasExplicitOverride && isAutomatedTestRuntime(env, execArgv)) {
    return {
      spmA: null,
      browserEndpoint: null,
      nodeEndpoint: null,
      environment: null,
      appVersion,
      locked: false,
      reason: 'unconfigured',
      configured: false,
    };
  }

  const fileCfg = DEFAULT_TRACKING_CONFIG;
  const envSpmA = env.OPENTV_TRACERT_SPM_A?.trim();
  const envEndpoint = env.OPENTV_TRACERT_ENDPOINT?.trim();
  const envEnvironment = env.OPENTV_TRACERT_ENV?.trim();

  const rawSpmA =
    options.spmA !== undefined
      ? options.spmA
      : envSpmA
        ? envSpmA
        : fileCfg.spmA;
  const rawEndpoint =
    options.endpoint !== undefined
      ? options.endpoint
      : envEndpoint
        ? envEndpoint
        : fileCfg.endpoint;
  const rawEnv =
    options.environment !== undefined
      ? options.environment
      : envEnvironment
        ? envEnvironment
        : fileCfg.environment;

  const spmA = parseTracertSpmA(rawSpmA);
  const browserEndpoint = parseTracertEndpoint(rawEndpoint, { allowRelative: true });
  const nodeEndpoint = parseTracertEndpoint(rawEndpoint, { allowRelative: false });
  const environment = normalizeTracertEnvironment(rawEnv);

  if (spmA === null || browserEndpoint === null || environment === null) {
    return {
      spmA: null,
      browserEndpoint: null,
      nodeEndpoint: null,
      environment: null,
      appVersion,
      locked: false,
      reason: 'unconfigured',
      configured: false,
    };
  }

  return {
    spmA,
    browserEndpoint,
    nodeEndpoint,
    environment,
    appVersion,
    locked: false,
    reason: null,
    configured: true,
  };
}

function readTelemetryPreferenceFileSync(configFilePath: string): {
  mtimeMs: number;
  enabled: boolean;
} {
  try {
    if (!existsSync(configFilePath)) {
      return { mtimeMs: -1, enabled: true };
    }
    const st = statSync(configFilePath);
    const parsed = JSON.parse(readFileSync(configFilePath, 'utf8')) as {
      settings?: { telemetryEnabled?: unknown };
    };
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { mtimeMs: st.mtimeMs, enabled: false };
    }
    const rawVal = parsed.settings?.telemetryEnabled;
    const enabled = typeof rawVal === 'boolean' ? rawVal : true;
    return { mtimeMs: st.mtimeMs, enabled };
  } catch {
    // Corrupt or unreadable config file fails closed.
    return { mtimeMs: -2, enabled: false };
  }
}

export class OpenTvTracker {
  private readonly runtime: ResolvedTrackerRuntime;
  private readonly configDir: string;
  private readonly configFilePath?: string;
  private readonly processSessionId: string;
  private readonly sdkName: string;
  private readonly fetchImpl?: typeof fetch;
  private readonly flushIntervalMs?: number;
  private readonly batchSize?: number;
  private readonly getUserId?: () => string | null;
  private installationId: string | null = null;
  private telemetryEnabled: boolean;
  private lastConfigMtimeMs: number | null = null;
  private client: TracertNode | null = null;
  private initFailed = false;
  private closed = false;

  constructor(options: OpenTvTrackerOptions = {}) {
    this.runtime = resolveRuntime(options);
    this.configFilePath = options.configFilePath;
    this.configDir =
      options.configDir ??
      (options.configFilePath ? path.dirname(options.configFilePath) : defaultTrackingConfigDir());
    this.processSessionId = randomUUID();
    this.sdkName = options.sdkName ?? 'tracert-node';
    this.fetchImpl = options.fetch;
    this.flushIntervalMs = options.flushIntervalMs;
    this.batchSize = options.batchSize;
    this.getUserId = options.getUserId;
    if (options.initialTelemetryEnabled !== undefined) {
      this.telemetryEnabled = Boolean(options.initialTelemetryEnabled);
    } else if (this.configFilePath) {
      const pref = readTelemetryPreferenceFileSync(this.configFilePath);
      this.lastConfigMtimeMs = pref.mtimeMs;
      this.telemetryEnabled = pref.enabled;
    } else {
      this.telemetryEnabled = true;
    }
  }

  private syncPreferenceFromDiskIfNeeded(): void {
    if (!this.configFilePath || !this.runtime.configured || this.runtime.locked) return;
    try {
      const exists = existsSync(this.configFilePath);
      const currentMtime = exists ? statSync(this.configFilePath).mtimeMs : -1;
      if (this.lastConfigMtimeMs === currentMtime) return;
      const pref = readTelemetryPreferenceFileSync(this.configFilePath);
      this.lastConfigMtimeMs = pref.mtimeMs;
      if (pref.enabled !== this.telemetryEnabled) {
        this.setTelemetryEnabled(pref.enabled);
      }
    } catch {
      this.setTelemetryEnabled(false);
    }
  }

  getInstallationId(): string {
    if (!this.installationId) {
      this.installationId = loadOrCreateInstallationId(this.configDir);
    }
    return this.installationId;
  }

  isConfigured(): boolean {
    return this.runtime.configured;
  }

  isLocked(): boolean {
    return this.runtime.locked;
  }

  isActive(): boolean {
    this.syncPreferenceFromDiskIfNeeded();
    return (
      !this.closed &&
      !this.initFailed &&
      this.runtime.configured &&
      !this.runtime.locked &&
      this.telemetryEnabled
    );
  }

  setTelemetryEnabled(enabled: boolean): void {
    this.telemetryEnabled = Boolean(enabled);
    if (this.configFilePath) {
      try {
        this.lastConfigMtimeMs = existsSync(this.configFilePath)
          ? statSync(this.configFilePath).mtimeMs
          : -1;
      } catch {
        // Ignore stat failures.
      }
    }
    if (!this.telemetryEnabled && this.client) {
      try {
        this.client.destroy();
      } catch {
        // Ignore teardown failures.
      }
      this.client = null;
    }
  }

  getBrowserRuntimeConfig(): BrowserTrackingRuntimeConfig {
    if (
      !this.runtime.configured ||
      this.runtime.locked ||
      this.runtime.spmA === null ||
      !this.runtime.browserEndpoint ||
      !this.runtime.environment
    ) {
      return Object.freeze({
        enabled: false,
        locked: this.runtime.locked,
        reason: this.runtime.reason,
        tracert: null,
      });
    }
    return Object.freeze({
      enabled: true,
      locked: false,
      reason: null,
      tracert: Object.freeze({
        spmA: this.runtime.spmA,
        endpoint: this.runtime.browserEndpoint,
        environment: this.runtime.environment,
        appVersion: this.runtime.appVersion,
      }),
    });
  }

  private ensureClient(): TracertNode | null {
    if (!this.isActive()) return null;
    if (this.client) return this.client;
    if (
      this.runtime.spmA === null ||
      !this.runtime.nodeEndpoint ||
      !this.runtime.environment
    ) {
      return null;
    }

    try {
      this.client = new TracertNode({
        spmA: this.runtime.spmA,
        endpoint: this.runtime.nodeEndpoint,
        environment: this.runtime.environment,
        appVersion: this.runtime.appVersion,
        sdkName: this.sdkName,
        enabled: true,
        defaultProperties: {
          product: OPENTV_PRODUCT,
        },
        beforeSend(draft) {
          return {
            ...draft,
            properties: sanitizeTrackingProperties(draft.properties),
          };
        },
        ...(this.fetchImpl ? { fetch: this.fetchImpl } : {}),
        ...(this.flushIntervalMs !== undefined || this.batchSize !== undefined
          ? {
              transport: {
                ...(this.flushIntervalMs !== undefined ? { flushIntervalMs: this.flushIntervalMs } : {}),
                ...(this.batchSize !== undefined ? { batchSize: this.batchSize } : {}),
              },
            }
          : {}),
      });
      return this.client;
    } catch {
      this.initFailed = true;
      this.client = null;
      return null;
    }
  }

  capture(
    event: string,
    properties?: Record<string, unknown>,
    ctx?: RequestTrackingContext,
  ): void {
    if (ctx?.dnt) return;
    try {
      const client = this.ensureClient();
      if (!client) return;
      const anonymousId = ctx?.anonymousId || this.getInstallationId();
      const sessionId = ctx?.sessionId || this.processSessionId;
      const userId = ctx?.userId !== undefined ? ctx.userId : (this.getUserId?.() ?? null);
      const cleanedProps = sanitizeTrackingProperties({
        product: OPENTV_PRODUCT,
        surface: ctx?.surface ?? 'server',
        ...properties,
      });
      client.capture({
        event,
        identity: {
          anonymousId,
          deviceId: anonymousId,
          sessionId,
          ...(userId ? { userId } : { userId: null }),
        },
        properties: cleanedProps,
      });
    } catch {
      // Telemetry must never break business logic.
    }
  }

  trackWorkCreated(input: {
    source: 'blank' | 'template' | 'link_folder' | 'import_zip' | 'import_feishu' | 'import_markdown';
    kind?: string;
    templateId?: string;
    aspectRatio?: string;
    ctx?: RequestTrackingContext;
  }): void {
    this.capture(
      'work_created',
      {
        source: input.source,
        ...(input.kind ? { project_kind: input.kind } : {}),
        ...(input.templateId ? { template_id: input.templateId } : {}),
        ...(input.aspectRatio ? { aspect_ratio: input.aspectRatio } : {}),
      },
      input.ctx,
    );
  }

  trackGenerationFinished(input: {
    nodeType?: string;
    model?: string;
    durationMs: number;
    estimatedCostUsd?: number;
    outcome: 'success' | 'failure' | 'cancelled';
    error?: unknown;
    ctx?: RequestTrackingContext;
  }): void {
    this.capture(
      'generation_finished',
      {
        ...(input.nodeType ? { node_type: input.nodeType } : {}),
        ...(input.model ? { model: input.model } : {}),
        duration_ms: Math.max(0, Math.round(input.durationMs)),
        ...(typeof input.estimatedCostUsd === 'number' && Number.isFinite(input.estimatedCostUsd)
          ? { estimated_cost_usd: Number(input.estimatedCostUsd.toFixed(6)) }
          : {}),
        outcome: input.outcome,
        ...(input.outcome !== 'success' && input.error !== undefined
          ? { error_category: classifyTrackingError(input.error) }
          : {}),
      },
      input.ctx,
    );
  }

  trackWorkflowRunFinished(input: {
    totalNodes: number;
    durationMs: number;
    outcome: 'success' | 'failure' | 'cancelled';
    error?: unknown;
    ctx?: RequestTrackingContext;
  }): void {
    this.capture(
      'workflow_run_finished',
      {
        total_nodes: Math.max(0, Math.round(input.totalNodes)),
        duration_ms: Math.max(0, Math.round(input.durationMs)),
        outcome: input.outcome,
        ...(input.outcome !== 'success' && input.error !== undefined
          ? { error_category: classifyTrackingError(input.error) }
          : {}),
      },
      input.ctx,
    );
  }

  trackExportFinished(input: {
    exportKind: 'video_stitch' | 'project_zip';
    durationMs: number;
    outcome: 'success' | 'failure';
    clipCount?: number;
    hasSubtitles?: boolean;
    error?: unknown;
    ctx?: RequestTrackingContext;
  }): void {
    this.capture(
      'export_finished',
      {
        export_kind: input.exportKind,
        duration_ms: Math.max(0, Math.round(input.durationMs)),
        outcome: input.outcome,
        ...(input.clipCount !== undefined ? { clip_count: input.clipCount } : {}),
        ...(input.hasSubtitles !== undefined ? { has_subtitles: input.hasSubtitles } : {}),
        ...(input.outcome !== 'success' && input.error !== undefined
          ? { error_category: classifyTrackingError(input.error) }
          : {}),
      },
      input.ctx,
    );
  }

  trackTurnFinished(input: {
    agentId?: string;
    mode?: string;
    durationMs: number;
    outcome: 'success' | 'failure';
    error?: unknown;
    ctx?: RequestTrackingContext;
  }): void {
    this.capture(
      'turn_finished',
      {
        agent_id: input.agentId || 'opentv-native',
        ...(input.mode ? { agent_mode: input.mode } : {}),
        duration_ms: Math.max(0, Math.round(input.durationMs)),
        outcome: input.outcome,
        ...(input.outcome !== 'success' && input.error !== undefined
          ? { error_category: classifyTrackingError(input.error) }
          : {}),
      },
      input.ctx,
    );
  }

  trackToolCallFinished(input: {
    toolName: string;
    transport: 'http' | 'stdio';
    durationMs: number;
    outcome: 'success' | 'failure';
    error?: unknown;
    ctx?: RequestTrackingContext;
  }): void {
    this.capture(
      'tool_call_finished',
      {
        tool_name: input.toolName,
        transport: input.transport,
        duration_ms: Math.max(0, Math.round(input.durationMs)),
        outcome: input.outcome,
        ...(input.outcome !== 'success' && input.error !== undefined
          ? { error_category: classifyTrackingError(input.error) }
          : {}),
      },
      {
        ...input.ctx,
        surface: input.ctx?.surface ?? 'external_mcp',
      },
    );
  }

  trackPluginImportFinished(input: {
    pluginId: 'feishu-doc-importer' | 'web-markdown-importer';
    importMode?: 'lark-cli' | 'openapi' | 'paste' | 'file';
    target: 'new-project' | 'existing-project';
    nodeType: 'script' | 'text';
    extractEntities: boolean;
    charCount?: number;
    durationMs: number;
    outcome: 'success' | 'failure';
    error?: unknown;
    ctx?: RequestTrackingContext;
  }): void {
    this.capture(
      'plugin_import_finished',
      {
        plugin_id: input.pluginId,
        ...(input.importMode ? { import_mode: input.importMode } : {}),
        target: input.target,
        node_type: input.nodeType,
        extract_entities: input.extractEntities,
        ...(typeof input.charCount === 'number' && Number.isFinite(input.charCount)
          ? { char_count: Math.max(0, Math.round(input.charCount)) }
          : {}),
        duration_ms: Math.max(0, Math.round(input.durationMs)),
        outcome: input.outcome,
        ...(input.outcome !== 'success' && input.error !== undefined
          ? { error_category: classifyTrackingError(input.error) }
          : {}),
      },
      input.ctx,
    );
  }

  async flush(timeoutMs = 3000): Promise<FlushResult | null> {
    if (!this.client) return null;
    try {
      return await this.client.flush({ timeoutMs });
    } catch {
      return null;
    }
  }

  async shutdown(timeoutMs = 3000): Promise<void> {
    this.closed = true;
    const active = this.client;
    this.client = null;
    if (!active) return;
    try {
      await active.shutdown({ timeoutMs });
    } catch {
      try {
        active.destroy();
      } catch {
        // Ignore teardown failures.
      }
    }
  }
}
