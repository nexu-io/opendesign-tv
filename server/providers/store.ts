import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  computeEstimatedCostUsd,
  CURATED_MODELS,
  DEFAULT_MODEL_BY_MODALITY,
  findCuratedModel,
  resolveModelAlias,
} from '../../shared/model-presets.ts';
import type {
  AccountStatus,
  FeishuApiBase,
  FeishuAuthMode,
  FeishuPluginPublicConfig,
  FeishuPluginStoredConfig,
  ModelDescriptor,
  ModelModality,
  ProviderConfig,
  ProviderKind,
  UserSettingsConfig,
} from '../../shared/types.ts';
import {
  DEFAULT_ATLASCLOUD_BASE_URL,
  downloadMediaOutput,
  fetchAtlasCloudModels,
  generateAtlasAudio,
  generateAtlasImage,
  generateAtlasText,
  generateAtlasVideo,
  testAtlasCloudConnection,
  type AtlasTextResponse,
  type ChatMessage,
  type ChatToolDefinition,
} from './atlascloud.ts';
import {
  generateCompatibleImage,
  generateCompatibleSpeech,
  generateCompatibleText,
  listCompatibleModels,
  testCompatibleConnection,
} from './compatible.ts';
import { DEFAULT_FAL_QUEUE_URL, generateFalMedia, listFalModels } from './fal.ts';
import {
  DEFAULT_LOCAL_H3_URL,
  generateLocalImage,
  generateLocalVideo,
  listLocalVideoModels,
  testLocalVideoConnection,
} from './local-video.ts';
import {
  generateOpenDesignAudio,
  generateOpenDesignImage,
  generateOpenDesignText,
  generateOpenDesignVideo,
  getAccountStatus as getOpenDesignAccountStatus,
  listOpenDesignModels,
  logoutOpenDesign,
  startLogin as startOpenDesignLogin,
} from './opendesign.ts';
import { DEFAULT_WAVESPEED_BASE_URL, generateWaveSpeedMedia, listWaveSpeedModels } from './wavespeed.ts';

export interface CustomAgentConfig {
  id: string;
  label: string;
  bin: string;
  argsTemplate?: string[];
  models?: string[];
  supportsMcp?: boolean;
  description?: string;
}

export interface OpenTvConfigFile {
  providers?: ProviderConfig[];
  customAgents?: CustomAgentConfig[];
  settings?: UserSettingsConfig;
  plugins?: {
    feishu?: FeishuPluginStoredConfig;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface TextGenerationRequest {
  model?: string;
  providerId?: string;
  messages: ChatMessage[];
  tools?: ChatToolDefinition[];
  temperature?: number;
  maxTokens?: number;
  stream?: boolean;
  responseFormat?: { type: 'json_object' | 'text' };
  onDelta?: (delta: string) => void | Promise<void>;
  signal?: AbortSignal;
}

export interface TextGenerationResult extends AtlasTextResponse {
  modelId: string;
  providerId: string;
  estimatedCostUsd: number;
}

export interface ImageGenerationRequest {
  model?: string;
  providerId?: string;
  prompt: string;
  negativePrompt?: string;
  aspectRatio?: string;
  resolution?: string;
  referenceImages?: Array<string | Buffer>;
  extraParams?: Record<string, unknown>;
  saveToPath?: string;
  onProgress?: (status: string) => void | Promise<void>;
  signal?: AbortSignal;
}

export interface VideoGenerationRequest {
  model?: string;
  providerId?: string;
  prompt: string;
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
  saveToPath?: string;
  onProgress?: (status: string) => void | Promise<void>;
  signal?: AbortSignal;
}

export interface AudioGenerationRequest {
  model?: string;
  providerId?: string;
  prompt: string;
  voice?: string;
  duration?: number;
  extraParams?: Record<string, unknown>;
  saveToPath?: string;
  onProgress?: (status: string) => void | Promise<void>;
  signal?: AbortSignal;
}

export interface MediaAssetBuffer {
  buffer: Buffer;
  mimeType: string;
  sourceUrl?: string;
  savedPath?: string;
}

export interface MediaGenerationResult {
  modelId: string;
  providerId: string;
  predictionId?: string;
  estimatedCostUsd: number;
  outputs: MediaAssetBuffer[];
}

export interface ProviderTestResult {
  ok: boolean;
  message: string;
  modelCount?: number;
  latencyMs?: number;
}

let envLoaded = false;

export function loadLocalEnvOnce(cwd = process.cwd()): void {
  if (envLoaded) return;
  envLoaded = true;
  for (const filename of ['.env.local', '.env']) {
    const filePath = path.join(cwd, filename);
    if (!existsSync(filePath)) continue;
    try {
      const content = readFileSync(filePath, 'utf8');
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const eq = line.indexOf('=');
        if (eq <= 0) continue;
        const key = line.slice(0, eq).trim();
        let val = line.slice(eq + 1).trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
          val = val.slice(1, -1);
        }
        if (key && process.env[key] === undefined) {
          process.env[key] = val;
        }
      }
    } catch {
      /* ignore unreadable env file */
    }
  }
}

export function getOpenTvConfigPath(): string {
  loadLocalEnvOnce();
  return process.env.OPENTV_CONFIG_PATH?.trim() || path.join(os.homedir(), '.opentv', 'config.json');
}

function maskApiKey(key?: string): string | undefined {
  const trimmed = key?.trim();
  if (!trimmed) return undefined;
  if (trimmed.length <= 12) return '••••••';
  return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
}

function sanitizeProviderForClient(provider: ProviderConfig): ProviderConfig {
  const { apiKey, ...rest } = provider;
  const hasApiKey = Boolean(apiKey?.trim());
  const apiKeyPreview = maskApiKey(apiKey);
  return {
    ...rest,
    hasApiKey,
    ...(apiKeyPreview ? { apiKeyPreview } : {}),
  };
}

function buildDefaultProviders(): ProviderConfig[] {
  loadLocalEnvOnce();
  const atlasKey = process.env.ATLASCLOUD_API_KEY?.trim() || '';
  const falKey = process.env.FAL_API_KEY?.trim() || '';
  const waveKey = process.env.WAVESPEED_API_KEY?.trim() || '';
  const openRouterKey = process.env.OPENROUTER_API_KEY?.trim() || '';
  const openAiKey = process.env.OPENAI_API_KEY?.trim() || '';
  const geminiKey = process.env.GEMINI_API_KEY?.trim() || '';
  const deepSeekKey = process.env.DEEPSEEK_API_KEY?.trim() || '';
  const compatUrl = process.env.OPENAI_COMPATIBLE_BASE_URL?.trim() || '';
  const compatKey = process.env.OPENAI_COMPATIBLE_API_KEY?.trim() || '';

  const now = new Date().toISOString();
  const list: ProviderConfig[] = [
    {
      id: 'opendesign-account',
      kind: 'opendesign-account',
      name: 'OpenDesign',
      enabled: true,
      notes: 'Official account · Uses @powerformer/vela-cli OAuth session when signed in.',
      updatedAt: now,
    },
    {
      id: 'atlascloud',
      kind: 'atlascloud',
      name: 'AtlasCloud',
      enabled: true,
      baseUrl: DEFAULT_ATLASCLOUD_BASE_URL,
      ...(atlasKey ? { apiKey: atlasKey } : {}),
      defaultTextModel: DEFAULT_MODEL_BY_MODALITY.text,
      defaultImageModel: DEFAULT_MODEL_BY_MODALITY.image,
      defaultVideoModel: DEFAULT_MODEL_BY_MODALITY.video,
      defaultAudioModel: DEFAULT_MODEL_BY_MODALITY.audio,
      notes: '1/10th cost video & image models (MiniMax H3, HappyWan, Kling, Magi-2, Seedance, Nano Banana).',
      updatedAt: now,
    },
    {
      id: 'fal',
      kind: 'fal',
      name: 'fal.ai',
      enabled: Boolean(falKey),
      baseUrl: DEFAULT_FAL_QUEUE_URL,
      ...(falKey ? { apiKey: falKey } : {}),
      notes: 'Serverless image & video generation queue (FLUX, Kling, Wan, Veo).',
      updatedAt: now,
    },
    {
      id: 'wavespeed',
      kind: 'wavespeed',
      name: 'WaveSpeedAI',
      enabled: Boolean(waveKey),
      baseUrl: DEFAULT_WAVESPEED_BASE_URL,
      ...(waveKey ? { apiKey: waveKey } : {}),
      notes: 'Ultra-fast Wan, Flux, and Seedance video/image inference.',
      updatedAt: now,
    },
    {
      id: 'openrouter',
      kind: 'openai-compatible',
      name: 'OpenRouter',
      enabled: Boolean(openRouterKey),
      baseUrl: 'https://openrouter.ai/api/v1',
      ...(openRouterKey ? { apiKey: openRouterKey } : {}),
      notes: 'Unified OpenAI-compatible gateway for Claude, GPT, Gemini, and DeepSeek.',
      updatedAt: now,
    },
    {
      id: 'new-api',
      kind: 'openai-compatible',
      name: 'New API',
      enabled: false,
      baseUrl: 'https://api.openai.com/v1',
      notes: 'Self-hosted New API / One API relay endpoint.',
      updatedAt: now,
    },
    {
      id: 'openai',
      kind: 'openai-compatible',
      name: 'OpenAI',
      enabled: Boolean(openAiKey),
      baseUrl: 'https://api.openai.com/v1',
      ...(openAiKey ? { apiKey: openAiKey } : {}),
      notes: 'GPT-5, GPT-4.1, gpt-image-1, and TTS models.',
      updatedAt: now,
    },
    {
      id: 'gemini',
      kind: 'openai-compatible',
      name: 'Gemini',
      enabled: Boolean(geminiKey),
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      ...(geminiKey ? { apiKey: geminiKey } : {}),
      notes: 'Google Gemini multimodal language models via OpenAI-compatible endpoint.',
      updatedAt: now,
    },
    {
      id: 'deepseek',
      kind: 'openai-compatible',
      name: 'DeepSeek',
      enabled: Boolean(deepSeekKey),
      baseUrl: 'https://api.deepseek.com/v1',
      ...(deepSeekKey ? { apiKey: deepSeekKey } : {}),
      notes: 'DeepSeek Chat & Reasoner for low-cost scriptwriting and storyboarding.',
      updatedAt: now,
    },
    {
      id: 'comfyui',
      kind: 'openai-compatible',
      name: 'ComfyUI',
      enabled: false,
      baseUrl: 'http://127.0.0.1:8188',
      notes: 'Local ComfyUI workflow server for custom checkpoints and LoRAs.',
      updatedAt: now,
    },
  ];

  if (compatUrl) {
    list.push({
      id: 'openai-compatible',
      kind: 'openai-compatible',
      name: 'Custom OpenAI-Compatible',
      enabled: true,
      baseUrl: compatUrl,
      ...(compatKey ? { apiKey: compatKey } : {}),
      updatedAt: now,
    });
  }
  return list;
}

async function saveOutputIfRequested(
  outputs: MediaAssetBuffer[],
  saveToPath?: string,
): Promise<MediaAssetBuffer[]> {
  if (!saveToPath || !outputs.length) return outputs;
  const dir = path.dirname(saveToPath);
  await mkdir(dir, { recursive: true });
  const ext = path.extname(saveToPath);
  const stem = ext ? saveToPath.slice(0, -ext.length) : saveToPath;
  const saved: MediaAssetBuffer[] = [];
  for (let i = 0; i < outputs.length; i++) {
    const target = i === 0 ? saveToPath : `${stem}-${i + 1}${ext}`;
    await writeFile(target, outputs[i].buffer);
    saved.push({ ...outputs[i], savedPath: target });
  }
  return saved;
}

export class ProviderService {
  readonly configPath: string;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(configPath?: string) {
    loadLocalEnvOnce();
    this.configPath = configPath || getOpenTvConfigPath();
  }

  private async readConfigFileState(): Promise<{ config: OpenTvConfigFile; unreadable: boolean }> {
    try {
      const raw = await readFile(this.configPath, 'utf8');
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { config: {}, unreadable: true };
      }
      return { config: parsed as OpenTvConfigFile, unreadable: false };
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return { config: {}, unreadable: false };
      }
      return { config: {}, unreadable: true };
    }
  }

  private async readConfigFile(): Promise<OpenTvConfigFile> {
    const { config } = await this.readConfigFileState();
    return config;
  }

  private async writeConfigFile(
    mutator: (current: OpenTvConfigFile, state: { unreadable: boolean }) => OpenTvConfigFile,
  ): Promise<OpenTvConfigFile> {
    const run = this.writeQueue.then(async () => {
      const { config: current, unreadable } = await this.readConfigFileState();
      const next = mutator(current, { unreadable });
      await mkdir(path.dirname(this.configPath), { recursive: true });
      const tmp = `${this.configPath}.${process.pid}.${Date.now()}.tmp`;
      await writeFile(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
      await rename(tmp, this.configPath);
      return next;
    });
    this.writeQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async loadInternalProviders(): Promise<ProviderConfig[]> {
    loadLocalEnvOnce();
    const cfg = await this.readConfigFile();
    const defaults = buildDefaultProviders();
    const stored = Array.isArray(cfg.providers) ? cfg.providers : [];

    if (!stored.length) {
      return defaults;
    }

    const byId = new Map<string, ProviderConfig>();
    for (const p of stored) {
      if (p && typeof p.id === 'string') {
        byId.set(p.id, { ...p });
      }
    }

    // Merge env defaults if not already persisted (and hydrate ATLASCLOUD_API_KEY if stored entry has no key).
    for (const def of defaults) {
      const existing = byId.get(def.id);
      if (!existing) {
        byId.set(def.id, def);
      } else if (!existing.apiKey && def.apiKey) {
        byId.set(def.id, { ...existing, apiKey: def.apiKey });
      }
    }

    return [...byId.values()];
  }

  async listProviders(): Promise<ProviderConfig[]> {
    const providers = await this.loadInternalProviders();
    return providers.map(sanitizeProviderForClient);
  }

  async getCustomAgents(): Promise<CustomAgentConfig[]> {
    const cfg = await this.readConfigFile();
    return Array.isArray(cfg.customAgents) ? cfg.customAgents : [];
  }

  async saveCustomAgent(agent: CustomAgentConfig): Promise<CustomAgentConfig[]> {
    const id = agent.id?.trim();
    const bin = agent.bin?.trim();
    if (!id || !bin) throw new Error('Custom agent id and bin are required');
    let nextList: CustomAgentConfig[] = [];
    await this.writeConfigFile((cfg) => {
      const existing = Array.isArray(cfg.customAgents) ? [...cfg.customAgents] : [];
      const idx = existing.findIndex((a) => a.id === id);
      const record: CustomAgentConfig = {
        id,
        label: agent.label?.trim() || id,
        bin,
        ...(agent.argsTemplate?.length ? { argsTemplate: agent.argsTemplate } : {}),
        ...(agent.models?.length ? { models: agent.models } : {}),
        supportsMcp: agent.supportsMcp ?? false,
        ...(agent.description ? { description: agent.description } : {}),
      };
      if (idx >= 0) existing[idx] = record;
      else existing.push(record);
      nextList = existing;
      return { ...cfg, customAgents: existing };
    });
    return nextList;
  }

  async deleteCustomAgent(id: string): Promise<boolean> {
    let removed = false;
    await this.writeConfigFile((cfg) => {
      const existing = Array.isArray(cfg.customAgents) ? cfg.customAgents : [];
      const filtered = existing.filter((a) => a.id !== id);
      removed = filtered.length !== existing.length;
      return { ...cfg, customAgents: filtered };
    });
    return removed;
  }

  async getUserSettings(): Promise<UserSettingsConfig> {
    const { config: cfg, unreadable } = await this.readConfigFileState();
    const s = cfg.settings ?? {};
    const telemetryEnabled = unreadable
      ? false
      : typeof s.telemetryEnabled === 'boolean'
        ? s.telemetryEnabled
        : true;
    return {
      defaultAgent: s.defaultAgent ?? { agentId: 'builtin' },
      defaultModels: {
        text: s.defaultModels?.text ?? DEFAULT_MODEL_BY_MODALITY.text,
        image: s.defaultModels?.image ?? DEFAULT_MODEL_BY_MODALITY.image,
        video: s.defaultModels?.video ?? DEFAULT_MODEL_BY_MODALITY.video,
        audio: s.defaultModels?.audio ?? DEFAULT_MODEL_BY_MODALITY.audio,
      },
      followUpBehavior: s.followUpBehavior ?? 'steer',
      autoGenerateMultimodal: s.autoGenerateMultimodal ?? true,
      telemetryEnabled,
      defaultAspectRatio: s.defaultAspectRatio ?? '9:16',
      defaultResolution: s.defaultResolution ?? '720p',
      customAgentModels: s.customAgentModels ?? {},
    };
  }

  async updateUserSettings(patch: Partial<UserSettingsConfig>): Promise<UserSettingsConfig> {
    let nextSettings: UserSettingsConfig = await this.getUserSettings();
    await this.writeConfigFile((cfg, { unreadable }) => {
      const prev = cfg.settings ?? {};
      const fallbackTelemetryEnabled = unreadable
        ? false
        : typeof prev.telemetryEnabled === 'boolean'
          ? prev.telemetryEnabled
          : true;
      const merged: UserSettingsConfig = {
        defaultAgent:
          patch.defaultAgent !== undefined
            ? patch.defaultAgent
            : (prev.defaultAgent ?? { agentId: 'builtin' }),
        defaultModels: {
          text: patch.defaultModels?.text ?? prev.defaultModels?.text ?? DEFAULT_MODEL_BY_MODALITY.text,
          image: patch.defaultModels?.image ?? prev.defaultModels?.image ?? DEFAULT_MODEL_BY_MODALITY.image,
          video: patch.defaultModels?.video ?? prev.defaultModels?.video ?? DEFAULT_MODEL_BY_MODALITY.video,
          audio: patch.defaultModels?.audio ?? prev.defaultModels?.audio ?? DEFAULT_MODEL_BY_MODALITY.audio,
        },
        followUpBehavior: patch.followUpBehavior ?? prev.followUpBehavior ?? 'steer',
        autoGenerateMultimodal:
          patch.autoGenerateMultimodal !== undefined
            ? patch.autoGenerateMultimodal
            : (prev.autoGenerateMultimodal ?? true),
        telemetryEnabled:
          patch.telemetryEnabled !== undefined ? patch.telemetryEnabled : fallbackTelemetryEnabled,
        defaultAspectRatio: patch.defaultAspectRatio ?? prev.defaultAspectRatio ?? '9:16',
        defaultResolution: patch.defaultResolution ?? prev.defaultResolution ?? '720p',
        customAgentModels:
          patch.customAgentModels !== undefined
            ? { ...(prev.customAgentModels ?? {}), ...patch.customAgentModels }
            : (prev.customAgentModels ?? {}),
      };
      nextSettings = merged;
      return { ...cfg, settings: merged };
    });
    return nextSettings;
  }

  async getFeishuPluginConfigInternal(
    env: Readonly<Record<string, string | undefined>> = process.env,
  ): Promise<{
    appId?: string;
    appSecret?: string;
    apiBase: FeishuApiBase;
    preferredMode: FeishuAuthMode;
    source: 'config' | 'env' | 'none';
    updatedAt?: string;
  }> {
    const cfg = await this.readConfigFile();
    const stored = cfg.plugins?.feishu;
    const storedAppId = typeof stored?.appId === 'string' ? stored.appId.trim() || undefined : undefined;
    const storedSecret =
      typeof stored?.appSecret === 'string' ? stored.appSecret.trim() || undefined : undefined;
    const envAppId = env.FEISHU_APP_ID?.trim() || env.LARK_APP_ID?.trim() || undefined;
    const envSecret = env.FEISHU_APP_SECRET?.trim() || env.LARK_APP_SECRET?.trim() || undefined;

    // Resolve credentials per source without mixing stored appId with unrelated env appSecret.
    const hasAnyStoredCred = Boolean(storedAppId || storedSecret);
    let appId: string | undefined;
    let appSecret: string | undefined;
    let source: 'config' | 'env' | 'none' = 'none';

    if (hasAnyStoredCred) {
      appId = storedAppId;
      appSecret = storedSecret;
      source = 'config';
    } else if (envAppId || envSecret) {
      appId = envAppId;
      appSecret = envSecret;
      source = 'env';
    }

    const apiBase: FeishuApiBase = stored?.apiBase === 'lark' ? 'lark' : 'feishu';
    const preferredMode: FeishuAuthMode =
      stored?.preferredMode === 'lark-cli' || stored?.preferredMode === 'openapi'
        ? stored.preferredMode
        : 'auto';

    return {
      ...(appId ? { appId } : {}),
      ...(appSecret ? { appSecret } : {}),
      apiBase,
      preferredMode,
      source,
      ...(stored?.updatedAt ? { updatedAt: stored.updatedAt } : {}),
    };
  }

  async getFeishuPluginConfigPublic(
    env: Readonly<Record<string, string | undefined>> = process.env,
  ): Promise<FeishuPluginPublicConfig> {
    const resolved = await this.getFeishuPluginConfigInternal(env);
    const hasAppSecret = Boolean(resolved.appSecret);
    const appSecretPreview = maskApiKey(resolved.appSecret);
    return {
      configured: Boolean(resolved.appId && resolved.appSecret),
      ...(resolved.appId ? { appId: resolved.appId } : {}),
      hasAppSecret,
      ...(appSecretPreview ? { appSecretPreview } : {}),
      apiBase: resolved.apiBase,
      preferredMode: resolved.preferredMode,
      source: resolved.source,
      ...(resolved.updatedAt ? { updatedAt: resolved.updatedAt } : {}),
    };
  }

  async updateFeishuPluginConfig(
    patch: {
      appId?: string;
      appSecret?: string;
      clearAppSecret?: boolean;
      apiBase?: FeishuApiBase;
      preferredMode?: FeishuAuthMode;
    },
    env: Readonly<Record<string, string | undefined>> = process.env,
  ): Promise<FeishuPluginPublicConfig> {
    await this.writeConfigFile((cfg) => {
      const prev = cfg.plugins?.feishu ?? {};
      const nextAppId =
        patch.appId !== undefined ? patch.appId.trim() || undefined : prev.appId;
      let nextAppSecret = prev.appSecret;
      if (patch.clearAppSecret) {
        nextAppSecret = undefined;
      } else if (patch.appSecret !== undefined) {
        const trimmed = patch.appSecret.trim();
        nextAppSecret = trimmed || undefined;
      }
      const nextApiBase: FeishuApiBase =
        patch.apiBase === 'lark' || patch.apiBase === 'feishu'
          ? patch.apiBase
          : prev.apiBase === 'lark'
            ? 'lark'
            : 'feishu';
      const nextPreferredMode: FeishuAuthMode =
        patch.preferredMode === 'auto' ||
        patch.preferredMode === 'lark-cli' ||
        patch.preferredMode === 'openapi'
          ? patch.preferredMode
          : prev.preferredMode ?? 'auto';

      const nextFeishu: FeishuPluginStoredConfig = {
        ...(nextAppId ? { appId: nextAppId } : {}),
        ...(nextAppSecret ? { appSecret: nextAppSecret } : {}),
        apiBase: nextApiBase,
        preferredMode: nextPreferredMode,
        updatedAt: new Date().toISOString(),
      };

      return {
        ...cfg,
        plugins: {
          ...(cfg.plugins ?? {}),
          feishu: nextFeishu,
        },
      };
    });
    return this.getFeishuPluginConfigPublic(env);
  }

  async upsertProvider(
    input: Partial<ProviderConfig> & { id: string; kind?: ProviderKind },
  ): Promise<ProviderConfig> {
    const id = input.id.trim();
    if (!id) throw new Error('Provider id is required');

    let updatedRecord: ProviderConfig | null = null;
    await this.writeConfigFile((cfg) => {
      const existingList = Array.isArray(cfg.providers) ? [...cfg.providers] : buildDefaultProviders();
      const idx = existingList.findIndex((p) => p.id === id);
      const prev = idx >= 0 ? existingList[idx] : undefined;

      const kind: ProviderKind =
        input.kind ??
        prev?.kind ??
        (id === 'opendesign-account'
          ? 'opendesign-account'
          : id === 'atlascloud'
            ? 'atlascloud'
            : id === 'fal'
              ? 'fal'
              : id === 'wavespeed'
                ? 'wavespeed'
                : id === 'local-minimax-h3' || id.startsWith('local-')
                  ? 'local-video'
                  : 'openai-compatible');

      const nextApiKey =
        input.apiKey !== undefined
          ? input.apiKey.trim() || undefined
          : prev?.apiKey;

      const next: ProviderConfig = {
        id,
        kind,
        name: input.name?.trim() || prev?.name || id,
        enabled: input.enabled ?? prev?.enabled ?? true,
        ...(input.baseUrl !== undefined ? { baseUrl: input.baseUrl.trim() || undefined } : prev?.baseUrl ? { baseUrl: prev.baseUrl } : {}),
        ...(nextApiKey ? { apiKey: nextApiKey } : {}),
        ...(input.defaultTextModel !== undefined ? { defaultTextModel: input.defaultTextModel } : prev?.defaultTextModel ? { defaultTextModel: prev.defaultTextModel } : {}),
        ...(input.defaultImageModel !== undefined ? { defaultImageModel: input.defaultImageModel } : prev?.defaultImageModel ? { defaultImageModel: prev.defaultImageModel } : {}),
        ...(input.defaultVideoModel !== undefined ? { defaultVideoModel: input.defaultVideoModel } : prev?.defaultVideoModel ? { defaultVideoModel: prev.defaultVideoModel } : {}),
        ...(input.defaultAudioModel !== undefined ? { defaultAudioModel: input.defaultAudioModel } : prev?.defaultAudioModel ? { defaultAudioModel: prev.defaultAudioModel } : {}),
        ...(input.customModels !== undefined ? { customModels: input.customModels } : prev?.customModels ? { customModels: prev.customModels } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : prev?.notes ? { notes: prev.notes } : {}),
        updatedAt: new Date().toISOString(),
      };

      if (idx >= 0) existingList[idx] = next;
      else existingList.push(next);

      updatedRecord = next;
      return { ...cfg, providers: existingList };
    });

    return sanitizeProviderForClient(updatedRecord!);
  }

  async deleteProvider(id: string): Promise<boolean> {
    let removed = false;
    await this.writeConfigFile((cfg) => {
      const existingList = Array.isArray(cfg.providers) ? cfg.providers : buildDefaultProviders();
      const filtered = existingList.filter((p) => p.id !== id);
      removed = filtered.length !== existingList.length;
      return { ...cfg, providers: filtered };
    });
    return removed;
  }

  async getAccountStatus(refresh = false): Promise<AccountStatus> {
    const status = await getOpenDesignAccountStatus(refresh);
    const providers = await this.loadInternalProviders();
    const hasByokKey = providers.some((p) => p.kind !== 'opendesign-account' && p.enabled && Boolean(p.apiKey?.trim() || p.baseUrl?.trim()));
    return {
      ...status,
      mode: status.signedIn && hasByokKey ? 'hybrid' : status.signedIn ? 'opendesign' : 'byok',
    };
  }

  async startAccountLogin(): Promise<AccountStatus> {
    const status = await startOpenDesignLogin();
    const providers = await this.loadInternalProviders();
    const hasByokKey = providers.some((p) => p.kind !== 'opendesign-account' && p.enabled && Boolean(p.apiKey?.trim() || p.baseUrl?.trim()));
    return {
      ...status,
      mode: status.signedIn && hasByokKey ? 'hybrid' : status.signedIn ? 'opendesign' : 'byok',
    };
  }

  async logoutAccount(): Promise<AccountStatus> {
    return logoutOpenDesign();
  }

  async testProvider(id: string): Promise<ProviderTestResult> {
    const providers = await this.loadInternalProviders();
    const provider = providers.find((p) => p.id === id);
    if (!provider) {
      return { ok: false, message: `Provider "${id}" not found.` };
    }
    if (provider.kind === 'opendesign-account') {
      const started = Date.now();
      const status = await this.getAccountStatus(true);
      if (!status.signedIn) {
        return {
          ok: false,
          message: status.connectorInstalled
            ? 'OpenDesign account is not signed in. Click Sign In to authenticate via Vela.'
            : 'Vela CLI connector is not installed.',
          latencyMs: Date.now() - started,
        };
      }
      const models = await listOpenDesignModels(true);
      return {
        ok: true,
        message: `Signed in as ${status.email || status.userId} (${models.length} OpenDesign models available).`,
        modelCount: models.length,
        latencyMs: Date.now() - started,
      };
    }
    if (provider.kind === 'atlascloud') {
      return testAtlasCloudConnection({ baseUrl: provider.baseUrl, apiKey: provider.apiKey });
    }
    if (provider.kind === 'openai-compatible') {
      if (!provider.baseUrl) return { ok: false, message: 'Base URL is required.' };
      return testCompatibleConnection({ baseUrl: provider.baseUrl, apiKey: provider.apiKey });
    }
    if (provider.kind === 'fal') {
      const started = Date.now();
      if (!provider.apiKey) return { ok: false, message: 'fal API key is required.' };
      const models = await listFalModels({ apiKey: provider.apiKey, forceRefresh: true });
      return {
        ok: models.length > 0,
        message: models.length > 0 ? `Connected to fal.ai (${models.length} models).` : 'fal.ai catalog check returned 0 models.',
        modelCount: models.length,
        latencyMs: Date.now() - started,
      };
    }
    if (provider.kind === 'wavespeed') {
      const started = Date.now();
      if (!provider.apiKey) return { ok: false, message: 'WaveSpeed API key is required.' };
      const models = await listWaveSpeedModels({ apiKey: provider.apiKey, baseUrl: provider.baseUrl, forceRefresh: true });
      return {
        ok: models.length > 0,
        message: models.length > 0 ? `Connected to WaveSpeedAI (${models.length} models).` : 'WaveSpeedAI returned 0 models or rejected API key.',
        modelCount: models.length,
        latencyMs: Date.now() - started,
      };
    }
    if (provider.kind === 'local-video') {
      return testLocalVideoConnection(provider);
    }
    return { ok: false, message: `Unsupported provider kind: ${provider.kind}` };
  }

  async listModels(opts: {
    modality?: ModelModality;
    providerId?: string;
    query?: string;
    refresh?: boolean;
  } = {}): Promise<ModelDescriptor[]> {
    const providers = await this.loadInternalProviders();
    const enabledProviders = providers.filter((p) => p.enabled && (!opts.providerId || p.id === opts.providerId));

    const lists = await Promise.all(
      enabledProviders.map(async (p): Promise<ModelDescriptor[]> => {
        if (p.kind === 'opendesign-account') {
          const status = await getOpenDesignAccountStatus(false);
          if (!status.signedIn) return [];
          return listOpenDesignModels(opts.refresh);
        }
        if (p.kind === 'atlascloud') {
          return fetchAtlasCloudModels({
            baseUrl: p.baseUrl,
            apiKey: p.apiKey,
            forceRefresh: opts.refresh,
          });
        }
        if (p.kind === 'openai-compatible' && p.baseUrl) {
          return listCompatibleModels({
            providerId: p.id,
            baseUrl: p.baseUrl,
            apiKey: p.apiKey,
            customModels: p.customModels,
          });
        }
        if (p.kind === 'fal' && p.apiKey) {
          return listFalModels({ apiKey: p.apiKey, forceRefresh: opts.refresh });
        }
        if (p.kind === 'wavespeed' && p.apiKey) {
          return listWaveSpeedModels({ apiKey: p.apiKey, baseUrl: p.baseUrl, forceRefresh: opts.refresh });
        }
        if (p.kind === 'local-video') {
          return listLocalVideoModels(p);
        }
        return [];
      }),
    );

    const seen = new Set<string>();
    let combined: ModelDescriptor[] = [];
    for (const group of lists) {
      for (const m of group) {
        const key = `${m.providerId}::${m.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        combined.push(m);
      }
    }

    if (opts.modality) {
      combined = combined.filter((m) => m.modality === opts.modality);
    }
    if (opts.query?.trim()) {
      const q = opts.query.trim().toLowerCase();
      combined = combined.filter(
        (m) =>
          m.id.toLowerCase().includes(q) ||
          m.displayName.toLowerCase().includes(q) ||
          m.name.toLowerCase().includes(q) ||
          m.categories.some((c) => c.toLowerCase().includes(q)) ||
          m.aliases?.some((a) => a.toLowerCase().includes(q)) ||
          (m.description?.toLowerCase().includes(q) ?? false),
      );
    }
    return combined;
  }

  async resolveModel(
    modelIdOrAlias?: string,
    fallbackModality: ModelModality = 'text',
    explicitProviderId?: string,
  ): Promise<{ model: ModelDescriptor; provider: ProviderConfig }> {
    const providers = await this.loadInternalProviders();
    const enabled = providers.filter((p) => p.enabled);

    const pickProvider = (providerId?: string, kind?: ProviderKind): ProviderConfig | undefined => {
      if (providerId) {
        const found = enabled.find((p) => p.id === providerId);
        if (found) return found;
      }
      if (kind) {
        const found = enabled.find((p) => p.kind === kind);
        if (found) return found;
      }
      return undefined;
    };

    const rawId = modelIdOrAlias?.trim() || '';
    const resolvedId = rawId ? resolveModelAlias(rawId) : DEFAULT_MODEL_BY_MODALITY[fallbackModality];

    const allModels = await this.listModels({
      ...(explicitProviderId ? { providerId: explicitProviderId } : {}),
    });

    const exact =
      allModels.find((m) => m.id === resolvedId && (!explicitProviderId || m.providerId === explicitProviderId)) ??
      allModels.find((m) => m.id === rawId && (!explicitProviderId || m.providerId === explicitProviderId)) ??
      allModels.find((m) => m.aliases?.some((a) => a.toLowerCase() === rawId.toLowerCase()));

    if (exact) {
      const provider = pickProvider(exact.providerId, exact.providerKind);
      if (provider) return { model: exact, provider };
    }

    // Explicit provider prefix routing (e.g. `fal:...`, `wavespeed:...`, `opendesign:...`).
    if (resolvedId.startsWith('opendesign:')) {
      const provider = pickProvider('opendesign-account', 'opendesign-account');
      if (provider) {
        return {
          model: {
            id: resolvedId,
            name: resolvedId,
            displayName: resolvedId,
            providerId: provider.id,
            providerKind: 'opendesign-account',
            modality: fallbackModality,
            categories: [],
            costTier: 'standard',
          },
          provider,
        };
      }
    }
    if (resolvedId.startsWith('fal:')) {
      const provider = pickProvider('fal', 'fal');
      if (provider) {
        return {
          model: {
            id: resolvedId,
            name: resolvedId,
            displayName: resolvedId,
            providerId: provider.id,
            providerKind: 'fal',
            modality: fallbackModality,
            categories: [],
            costTier: 'standard',
          },
          provider,
        };
      }
    }
    if (resolvedId.startsWith('wavespeed:')) {
      const provider = pickProvider('wavespeed', 'wavespeed');
      if (provider) {
        return {
          model: {
            id: resolvedId,
            name: resolvedId,
            displayName: resolvedId,
            providerId: provider.id,
            providerKind: 'wavespeed',
            modality: fallbackModality,
            categories: [],
            costTier: 'standard',
          },
          provider,
        };
      }
    }

    if (resolvedId.startsWith('local/')) {
      const provider = pickProvider('local-minimax-h3', 'local-video');
      if (provider) {
        return {
          model: {
            id: resolvedId,
            name: resolvedId,
            displayName: `${resolvedId} (Local · Free)`,
            providerId: provider.id,
            providerKind: 'local-video',
            modality: fallbackModality,
            categories: ['local', 'free'],
            costTier: 'budget-10x',
            priceUsd: 0,
            priceLabel: 'Local · Free',
          },
          provider,
        };
      }
    }

    // Explicit openai-compatible provider fallback if requested or if AtlasCloud key is absent.
    if (explicitProviderId) {
      const customProvider = pickProvider(explicitProviderId);
      if (customProvider) {
        return {
          model: {
            id: resolvedId,
            name: resolvedId,
            displayName: resolvedId,
            providerId: customProvider.id,
            providerKind: customProvider.kind,
            modality: fallbackModality,
            categories: [],
            costTier: 'standard',
          },
          provider: customProvider,
        };
      }
    }

    const curated = findCuratedModel(resolvedId) ?? CURATED_MODELS.find((m) => m.modality === fallbackModality);
    const atlas = pickProvider('atlascloud', 'atlascloud');
    if (atlas && atlas.apiKey) {
      const model = curated && rawId === '' ? curated : curated && curated.id === resolvedId ? curated : {
        id: resolvedId,
        name: resolvedId,
        displayName: resolvedId,
        providerId: atlas.id,
        providerKind: 'atlascloud' as const,
        modality: fallbackModality,
        categories: [],
        costTier: 'standard' as const,
      };
      return { model, provider: atlas };
    }

    // If AtlasCloud has no key, try OpenDesign account or OpenAI-compatible provider automatically.
    const opendesign = pickProvider('opendesign-account', 'opendesign-account');
    if (opendesign) {
      const odStatus = await getOpenDesignAccountStatus(false);
      if (odStatus.signedIn) {
        const odModels = allModels.filter((m) => m.providerId === opendesign.id && m.modality === fallbackModality);
        if (odModels.length > 0) {
          return { model: odModels[0], provider: opendesign };
        }
      }
    }

    const compat = enabled.find((p) => p.kind === 'openai-compatible' && p.baseUrl);
    if (compat) {
      const compatDefault =
        fallbackModality === 'text'
          ? compat.defaultTextModel || resolvedId
          : fallbackModality === 'image'
            ? compat.defaultImageModel || resolvedId
            : compat.defaultAudioModel || resolvedId;
      return {
        model: {
          id: compatDefault,
          name: compatDefault,
          displayName: compatDefault,
          providerId: compat.id,
          providerKind: 'openai-compatible',
          modality: fallbackModality,
          categories: [],
          costTier: 'standard',
        },
        provider: compat,
      };
    }

    if (atlas) {
      return {
        model: curated ?? {
          id: resolvedId,
          name: resolvedId,
          displayName: resolvedId,
          providerId: atlas.id,
          providerKind: 'atlascloud',
          modality: fallbackModality,
          categories: [],
          costTier: 'standard',
        },
        provider: atlas,
      };
    }

    throw new Error(`No enabled provider available for model "${rawId || fallbackModality}". Configure AtlasCloud API key or sign in to OpenDesign in Settings.`);
  }

  async generateText(req: TextGenerationRequest): Promise<TextGenerationResult> {
    const { model, provider } = await this.resolveModel(req.model, 'text', req.providerId);

    if (provider.kind === 'atlascloud') {
      if (!provider.apiKey) throw new Error('AtlasCloud API key is missing. Set ATLASCLOUD_API_KEY or configure it in Settings.');
      const res = await generateAtlasText({
        baseUrl: provider.baseUrl,
        apiKey: provider.apiKey,
        model: model.id,
        messages: req.messages,
        tools: req.tools,
        temperature: req.temperature,
        maxTokens: req.maxTokens,
        stream: req.stream,
        responseFormat: req.responseFormat,
        onDelta: req.onDelta,
        signal: req.signal,
      });
      return {
        ...res,
        modelId: model.id,
        providerId: provider.id,
        estimatedCostUsd: computeEstimatedCostUsd(model.id),
      };
    }

    if (provider.kind === 'openai-compatible') {
      if (!provider.baseUrl) throw new Error(`Provider "${provider.id}" is missing baseUrl.`);
      const res = await generateCompatibleText({
        baseUrl: provider.baseUrl,
        apiKey: provider.apiKey,
        model: model.id,
        messages: req.messages,
        tools: req.tools,
        temperature: req.temperature,
        maxTokens: req.maxTokens,
        stream: req.stream,
        responseFormat: req.responseFormat,
        onDelta: req.onDelta,
        signal: req.signal,
      });
      return {
        ...res,
        modelId: model.id,
        providerId: provider.id,
        estimatedCostUsd: 0,
      };
    }

    if (provider.kind === 'opendesign-account') {
      const res = await generateOpenDesignText({
        model: model.id,
        messages: req.messages,
        tools: req.tools,
        temperature: req.temperature,
        maxTokens: req.maxTokens,
        signal: req.signal,
      });
      return {
        ...res,
        modelId: model.id,
        providerId: provider.id,
        estimatedCostUsd: 0,
      };
    }

    throw new Error(`Provider "${provider.id}" (${provider.kind}) does not support text generation.`);
  }

  async generateImage(req: ImageGenerationRequest): Promise<MediaGenerationResult> {
    const { model, provider } = await this.resolveModel(req.model, 'image', req.providerId);

    if (provider.kind === 'atlascloud') {
      if (!provider.apiKey) throw new Error('AtlasCloud API key is missing.');
      const res = await generateAtlasImage({
        baseUrl: provider.baseUrl,
        apiKey: provider.apiKey,
        model: model.id,
        prompt: req.prompt,
        negativePrompt: req.negativePrompt,
        aspectRatio: req.aspectRatio,
        resolution: req.resolution,
        referenceImages: req.referenceImages,
        extraParams: req.extraParams,
        onProgress: req.onProgress,
        signal: req.signal,
      });
      const downloaded = await Promise.all(res.urls.map((u) => downloadMediaOutput(u, { signal: req.signal })));
      const outputs = await saveOutputIfRequested(downloaded, req.saveToPath);
      return {
        modelId: model.id,
        providerId: provider.id,
        predictionId: res.predictionId,
        estimatedCostUsd: computeEstimatedCostUsd(model.id, { count: outputs.length }),
        outputs,
      };
    }

    if (provider.kind === 'opendesign-account') {
      const res = await generateOpenDesignImage({
        model: model.id,
        prompt: req.prompt,
        aspectRatio: req.aspectRatio,
        resolution: req.resolution,
        referenceImages: req.referenceImages,
        signal: req.signal,
      });
      const downloaded = await Promise.all(res.urls.map((u) => downloadMediaOutput(u, { signal: req.signal })));
      const outputs = await saveOutputIfRequested(downloaded, req.saveToPath);
      return {
        modelId: model.id,
        providerId: provider.id,
        predictionId: res.taskId,
        estimatedCostUsd: 0,
        outputs,
      };
    }

    if (provider.kind === 'openai-compatible') {
      if (!provider.baseUrl) throw new Error(`Provider "${provider.id}" is missing baseUrl.`);
      const imgs = await generateCompatibleImage({
        baseUrl: provider.baseUrl,
        apiKey: provider.apiKey,
        model: model.id,
        prompt: req.prompt,
        signal: req.signal,
      });
      const outputs = await saveOutputIfRequested(imgs, req.saveToPath);
      return {
        modelId: model.id,
        providerId: provider.id,
        estimatedCostUsd: 0,
        outputs,
      };
    }

    if (provider.kind === 'fal') {
      if (!provider.apiKey) throw new Error('fal API key is missing.');
      const res = await generateFalMedia({
        apiKey: provider.apiKey,
        model: model.id,
        modality: 'image',
        prompt: req.prompt,
        image: req.referenceImages?.[0],
        extraParams: req.extraParams,
        baseUrl: provider.baseUrl,
        signal: req.signal,
      });
      const downloaded = await Promise.all(res.urls.map((u) => downloadMediaOutput(u, { signal: req.signal })));
      const outputs = await saveOutputIfRequested(downloaded, req.saveToPath);
      return {
        modelId: model.id,
        providerId: provider.id,
        predictionId: res.requestId,
        estimatedCostUsd: 0,
        outputs,
      };
    }

    if (provider.kind === 'wavespeed') {
      if (!provider.apiKey) throw new Error('WaveSpeed API key is missing.');
      const res = await generateWaveSpeedMedia({
        apiKey: provider.apiKey,
        model: model.id,
        modality: 'image',
        prompt: req.prompt,
        image: req.referenceImages?.[0],
        extraParams: req.extraParams,
        baseUrl: provider.baseUrl,
        signal: req.signal,
      });
      const downloaded = await Promise.all(res.urls.map((u) => downloadMediaOutput(u, { signal: req.signal })));
      const outputs = await saveOutputIfRequested(downloaded, req.saveToPath);
      return {
        modelId: model.id,
        providerId: provider.id,
        predictionId: res.predictionId,
        estimatedCostUsd: 0,
        outputs,
      };
    }

    if (provider.kind === 'local-video') {
      const res = await generateLocalImage({
        baseUrl: provider.baseUrl || DEFAULT_LOCAL_H3_URL,
        apiKey: provider.apiKey,
        notes: provider.notes,
        model: model.id,
        prompt: req.prompt,
        aspectRatio: req.aspectRatio,
        resolution: req.resolution,
        signal: req.signal,
        onProgress: req.onProgress,
      });
      const outputs = await saveOutputIfRequested(res.outputs, req.saveToPath);
      return {
        modelId: model.id,
        providerId: provider.id,
        predictionId: res.predictionId,
        estimatedCostUsd: 0,
        outputs,
      };
    }

    throw new Error(`Provider "${provider.id}" does not support image generation.`);
  }

  async generateVideo(req: VideoGenerationRequest): Promise<MediaGenerationResult> {
    const { model, provider } = await this.resolveModel(req.model, 'video', req.providerId);

    if (provider.kind === 'atlascloud') {
      if (!provider.apiKey) throw new Error('AtlasCloud API key is missing.');
      const res = await generateAtlasVideo({
        baseUrl: provider.baseUrl,
        apiKey: provider.apiKey,
        model: model.id,
        prompt: req.prompt,
        image: req.image,
        lastImage: req.lastImage,
        referenceImages: req.referenceImages,
        video: req.video,
        audio: req.audio,
        duration: req.duration,
        resolution: req.resolution,
        aspectRatio: req.aspectRatio,
        generateAudio: req.generateAudio,
        extraParams: req.extraParams,
        onProgress: req.onProgress,
        signal: req.signal,
      });
      const downloaded = await Promise.all(res.urls.map((u) => downloadMediaOutput(u, { signal: req.signal })));
      const outputs = await saveOutputIfRequested(downloaded, req.saveToPath);
      return {
        modelId: model.id,
        providerId: provider.id,
        predictionId: res.predictionId,
        estimatedCostUsd: computeEstimatedCostUsd(model.id, { durationSec: req.duration ?? 5 }),
        outputs,
      };
    }

    if (provider.kind === 'opendesign-account') {
      const res = await generateOpenDesignVideo({
        model: model.id,
        prompt: req.prompt,
        image: req.image,
        lastImage: req.lastImage,
        duration: req.duration,
        resolution: req.resolution,
        aspectRatio: req.aspectRatio,
        generateAudio: req.generateAudio,
        signal: req.signal,
      });
      const outputs = await saveOutputIfRequested(
        res.buffers.map((buffer) => ({ buffer, mimeType: 'video/mp4' })),
        req.saveToPath,
      );
      return {
        modelId: model.id,
        providerId: provider.id,
        predictionId: res.taskId,
        estimatedCostUsd: 0,
        outputs,
      };
    }

    if (provider.kind === 'fal') {
      if (!provider.apiKey) throw new Error('fal API key is missing.');
      const res = await generateFalMedia({
        apiKey: provider.apiKey,
        model: model.id,
        modality: 'video',
        prompt: req.prompt,
        image: req.image,
        extraParams: req.extraParams,
        baseUrl: provider.baseUrl,
        signal: req.signal,
      });
      const downloaded = await Promise.all(res.urls.map((u) => downloadMediaOutput(u, { signal: req.signal })));
      const outputs = await saveOutputIfRequested(downloaded, req.saveToPath);
      return {
        modelId: model.id,
        providerId: provider.id,
        predictionId: res.requestId,
        estimatedCostUsd: 0,
        outputs,
      };
    }

    if (provider.kind === 'wavespeed') {
      if (!provider.apiKey) throw new Error('WaveSpeed API key is missing.');
      const res = await generateWaveSpeedMedia({
        apiKey: provider.apiKey,
        model: model.id,
        modality: 'video',
        prompt: req.prompt,
        image: req.image,
        extraParams: req.extraParams,
        baseUrl: provider.baseUrl,
        signal: req.signal,
      });
      const downloaded = await Promise.all(res.urls.map((u) => downloadMediaOutput(u, { signal: req.signal })));
      const outputs = await saveOutputIfRequested(downloaded, req.saveToPath);
      return {
        modelId: model.id,
        providerId: provider.id,
        predictionId: res.predictionId,
        estimatedCostUsd: 0,
        outputs,
      };
    }

    if (provider.kind === 'local-video') {
      const res = await generateLocalVideo({
        baseUrl: provider.baseUrl || DEFAULT_LOCAL_H3_URL,
        apiKey: provider.apiKey,
        notes: provider.notes,
        model: model.id,
        prompt: req.prompt,
        image: req.image,
        lastImage: req.lastImage,
        referenceImages: req.referenceImages,
        duration: req.duration,
        resolution: req.resolution,
        aspectRatio: req.aspectRatio,
        seed: typeof req.extraParams?.seed === 'number' ? req.extraParams.seed : undefined,
        signal: req.signal,
        onProgress: req.onProgress,
      });
      const outputs = await saveOutputIfRequested(res.outputs, req.saveToPath);
      return {
        modelId: model.id,
        providerId: provider.id,
        predictionId: res.predictionId,
        estimatedCostUsd: 0,
        outputs,
      };
    }

    throw new Error(`Provider "${provider.id}" does not support video generation.`);
  }

  async generateAudio(req: AudioGenerationRequest): Promise<MediaGenerationResult> {
    const { model, provider } = await this.resolveModel(req.model, 'audio', req.providerId);

    if (provider.kind === 'atlascloud') {
      if (!provider.apiKey) throw new Error('AtlasCloud API key is missing.');
      const res = await generateAtlasAudio({
        baseUrl: provider.baseUrl,
        apiKey: provider.apiKey,
        model: model.id,
        prompt: req.prompt,
        voice: req.voice,
        duration: req.duration,
        categories: model.categories,
        extraParams: req.extraParams,
        onProgress: req.onProgress,
        signal: req.signal,
      });
      const downloaded = await Promise.all(res.urls.map((u) => downloadMediaOutput(u, { signal: req.signal })));
      const outputs = await saveOutputIfRequested(downloaded, req.saveToPath);
      return {
        modelId: model.id,
        providerId: provider.id,
        predictionId: res.predictionId,
        estimatedCostUsd: computeEstimatedCostUsd(model.id, { count: outputs.length }),
        outputs,
      };
    }

    if (provider.kind === 'opendesign-account') {
      const res = await generateOpenDesignAudio({
        model: model.id,
        prompt: req.prompt,
        voice: req.voice,
        duration: req.duration,
        categories: model.categories,
        signal: req.signal,
      });
      const downloaded = await Promise.all(res.urls.map((u) => downloadMediaOutput(u, { signal: req.signal })));
      const outputs = await saveOutputIfRequested(downloaded, req.saveToPath);
      return {
        modelId: model.id,
        providerId: provider.id,
        predictionId: res.taskId,
        estimatedCostUsd: 0,
        outputs,
      };
    }

    if (provider.kind === 'openai-compatible') {
      if (!provider.baseUrl) throw new Error(`Provider "${provider.id}" is missing baseUrl.`);
      const speech = await generateCompatibleSpeech({
        baseUrl: provider.baseUrl,
        apiKey: provider.apiKey,
        model: model.id,
        input: req.prompt,
        voice: req.voice,
        signal: req.signal,
      });
      const outputs = await saveOutputIfRequested([speech], req.saveToPath);
      return {
        modelId: model.id,
        providerId: provider.id,
        estimatedCostUsd: 0,
        outputs,
      };
    }

    if (provider.kind === 'fal') {
      if (!provider.apiKey) throw new Error('fal API key is missing.');
      const res = await generateFalMedia({
        apiKey: provider.apiKey,
        model: model.id,
        modality: 'audio',
        prompt: req.prompt,
        extraParams: req.extraParams,
        baseUrl: provider.baseUrl,
        signal: req.signal,
      });
      const downloaded = await Promise.all(res.urls.map((u) => downloadMediaOutput(u, { signal: req.signal })));
      const outputs = await saveOutputIfRequested(downloaded, req.saveToPath);
      return {
        modelId: model.id,
        providerId: provider.id,
        predictionId: res.requestId,
        estimatedCostUsd: 0,
        outputs,
      };
    }

    if (provider.kind === 'wavespeed') {
      if (!provider.apiKey) throw new Error('WaveSpeed API key is missing.');
      const res = await generateWaveSpeedMedia({
        apiKey: provider.apiKey,
        model: model.id,
        modality: 'audio',
        prompt: req.prompt,
        extraParams: req.extraParams,
        baseUrl: provider.baseUrl,
        signal: req.signal,
      });
      const downloaded = await Promise.all(res.urls.map((u) => downloadMediaOutput(u, { signal: req.signal })));
      const outputs = await saveOutputIfRequested(downloaded, req.saveToPath);
      return {
        modelId: model.id,
        providerId: provider.id,
        predictionId: res.predictionId,
        estimatedCostUsd: 0,
        outputs,
      };
    }

    throw new Error(`Provider "${provider.id}" does not support audio generation.`);
  }
}

let defaultProviderService: ProviderService | null = null;

export function getProviderService(): ProviderService {
  if (!defaultProviderService) {
    defaultProviderService = new ProviderService();
  }
  return defaultProviderService;
}

/**
 * Adapts `ProviderService` to `WorkflowExecutor`'s `ProviderGatewayLike` interface.
 */
export function createWorkflowProviderAdapter(service: ProviderService = getProviderService()) {
  return {
    async generateText(input: {
      model?: string;
      providerId?: string;
      prompt: string;
      systemPrompt?: string;
      temperature?: number;
      maxTokens?: number;
      responseFormatJson?: boolean;
      signal?: AbortSignal;
    }) {
      const messages: ChatMessage[] = [];
      if (input.systemPrompt?.trim()) {
        messages.push({ role: 'system', content: input.systemPrompt });
      }
      messages.push({ role: 'user', content: input.prompt });
      const res = await service.generateText({
        model: input.model,
        providerId: input.providerId,
        messages,
        temperature: input.temperature,
        maxTokens: input.maxTokens,
        signal: input.signal,
        ...(input.responseFormatJson ? { responseFormat: { type: 'json_object' } } : {}),
      });
      return {
        text: res.content,
        model: res.modelId,
        costUsd: res.estimatedCostUsd,
      };
    },

    async generateImage(input: {
      model?: string;
      providerId?: string;
      prompt: string;
      negativePrompt?: string;
      aspectRatio?: string;
      resolution?: string;
      imagePaths?: string[];
      seed?: number;
      mode?: string;
      signal?: AbortSignal;
    }) {
      const res = await service.generateImage({
        model: input.model,
        providerId: input.providerId,
        prompt: input.prompt,
        negativePrompt: input.negativePrompt,
        aspectRatio: input.aspectRatio,
        resolution: input.resolution,
        referenceImages: input.imagePaths,
        extraParams: input.seed !== undefined ? { seed: input.seed } : undefined,
        signal: input.signal,
      });
      return {
        outputs: res.outputs.map((o) => ({
          buffer: o.buffer,
          mimeType: o.mimeType,
          url: o.sourceUrl,
        })),
        model: res.modelId,
        costUsd: res.estimatedCostUsd,
      };
    },

    async generateVideo(input: {
      model?: string;
      providerId?: string;
      prompt: string;
      negativePrompt?: string;
      aspectRatio?: string;
      resolution?: string;
      durationSec?: number;
      generateAudio?: boolean;
      firstFramePath?: string;
      lastFramePath?: string;
      referenceImagePaths?: string[];
      videoPath?: string;
      audioPath?: string;
      mode?: string;
      seed?: number;
      signal?: AbortSignal;
    }) {
      const res = await service.generateVideo({
        model: input.model,
        providerId: input.providerId,
        prompt: input.prompt,
        image: input.firstFramePath,
        lastImage: input.lastFramePath,
        referenceImages: input.referenceImagePaths,
        video: input.videoPath,
        audio: input.audioPath,
        duration: input.durationSec,
        resolution: input.resolution,
        aspectRatio: input.aspectRatio,
        generateAudio: input.generateAudio,
        extraParams: {
          ...(input.negativePrompt ? { negative_prompt: input.negativePrompt } : {}),
          ...(input.seed !== undefined ? { seed: input.seed } : {}),
        },
        signal: input.signal,
      });
      return {
        outputs: res.outputs.map((o) => ({
          buffer: o.buffer,
          mimeType: o.mimeType,
          url: o.sourceUrl,
        })),
        model: res.modelId,
        costUsd: res.estimatedCostUsd,
      };
    },

    async generateAudio(input: {
      model?: string;
      providerId?: string;
      prompt?: string;
      text?: string;
      voiceId?: string;
      mode?: string;
      durationSec?: number;
      signal?: AbortSignal;
    }) {
      const promptText = (input.text || input.prompt || '').trim();
      const res = await service.generateAudio({
        model: input.model,
        providerId: input.providerId,
        prompt: promptText,
        voice: input.voiceId,
        duration: input.durationSec,
        signal: input.signal,
      });
      return {
        outputs: res.outputs.map((o) => ({
          buffer: o.buffer,
          mimeType: o.mimeType,
          url: o.sourceUrl,
        })),
        model: res.modelId,
        costUsd: res.estimatedCostUsd,
      };
    },
  };
}
