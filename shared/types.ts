export type NodeType =
  | 'text'
  | 'script'
  | 'image'
  | 'video'
  | 'director'
  | 'editor'
  | 'audio';

export type NodeStatus = 'idle' | 'queued' | 'running' | 'completed' | 'error';

export type ModelModality = 'text' | 'image' | 'video' | 'audio';

export type CostTier = 'budget-10x' | 'standard' | 'flagship';

export type AspectRatio = 'auto' | '9:16' | '16:9' | '1:1' | '4:3' | '3:4';

export type AssetKind = 'image' | 'video' | 'audio' | 'script' | 'other';

export type AssetCategory =
  | 'character'
  | 'scene'
  | 'item'
  | 'image'
  | 'video'
  | 'final'
  | 'audio'
  | 'script'
  | 'other';

export type AssetRole =
  | 'first_frame'
  | 'end_frame'
  | 'reference'
  | 'character'
  | 'scene'
  | 'clip'
  | 'final'
  | 'voiceover'
  | 'bgm'
  | 'sfx'
  | 'output';

export interface CanvasRef {
  id: string;
  name: string;
  file: string;
  order: number;
  nodeCount?: number;
  updatedAt: string;
}

export interface ProjectMetadata {
  id: string;
  name: string;
  description?: string;
  kind: 'short-drama' | 'comic-drama' | 'video' | 'custom';
  rootDir: string;
  linkedExternal?: boolean;
  aspectRatio: AspectRatio;
  activeCanvasId: string;
  canvases: CanvasRef[];
  coverAssetPath?: string;
  totalCostUsd: number;
  entities?: StoryEntity[];
  tags?: string[];
  createdAt: string;
  updatedAt: string;
}

export interface StoryEntity {
  id: string;
  name: string;
  kind: 'character' | 'scene' | 'prop';
  description: string;
  visualPrompt: string;
  voiceId?: string;
  refAssetPath?: string;
  refNodeId?: string;
}

export interface ConsistencyLock {
  locked: boolean;
  characterIds: string[];
  styleId?: string;
  paletteId?: string;
  stylePrompt?: string;
}

export interface NodeTake {
  id: string;
  createdAt: string;
  modelId?: string;
  providerId?: string;
  prompt: string;
  costUsd?: number;
  durationMs?: number;
  textContent?: string;
  outputAssets?: AssetRef[];
}

export interface ScriptShot {
  id: string;
  index: number;
  title: string;
  scene: string;
  camera?: string;
  lighting?: string;
  characters?: string[];
  visualPrompt: string;
  motionPrompt?: string;
  dialogue?: string;
  sfxPrompt?: string;
  durationSec: number;
  imageNodeId?: string;
  videoNodeId?: string;
  audioNodeId?: string;
}

export interface AssetRef {
  id: string;
  relativePath: string;
  url: string;
  kind: AssetKind;
  category?: AssetCategory;
  role?: AssetRole;
  mimeType?: string;
  name: string;
  width?: number;
  height?: number;
  durationSec?: number;
  sizeBytes?: number;
  createdAt: string;
}

export interface NodeStylePresets {
  styleId?: string;
  paletteId?: string;
  compositionId?: string;
  rhythmId?: string;
  cameraId?: string;
  characterIds?: string[];
}

export interface CanvasNodeData extends Record<string, unknown> {
  label: string;
  nodeType: NodeType;
  status: NodeStatus;
  prompt?: string;
  negativePrompt?: string;
  dialogueText?: string;
  model?: string;
  providerId?: string;
  mode?: string;
  aspectRatio?: AspectRatio;
  resolution?: '480p' | '720p' | '1080p' | '2k' | '4k';
  durationSec?: number;
  generateAudio?: boolean;
  voiceId?: string;
  seed?: number;
  fps?: number;
  width?: number;
  height?: number;
  presets?: NodeStylePresets;
  scriptShots?: ScriptShot[];
  inputAssets?: AssetRef[];
  outputAssets?: AssetRef[];
  outputText?: string;
  lastJobId?: string;
  lastCostUsd?: number;
  lastDurationMs?: number;
  errorMessage?: string;
  autoCreateWorkflow?: boolean;
  takeHistory?: NodeTake[];
  activeTakeIndex?: number;
  speakerVoice?: string;
  audioTrackKind?: 'voiceover' | 'bgm' | 'sfx';
}

export interface CanvasNode {
  id: string;
  type: NodeType;
  position: { x: number; y: number };
  width?: number;
  height?: number;
  data: CanvasNodeData;
}

export interface CanvasEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
  animated?: boolean;
  label?: string;
}

export interface CanvasViewport {
  x: number;
  y: number;
  zoom: number;
}

export interface CanvasDocument {
  id: string;
  projectId: string;
  name: string;
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  viewport?: CanvasViewport;
  consistencyLock?: ConsistencyLock;
  revision?: string;
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowTemplate {
  id: string;
  name: string;
  description: string;
  category: 'short-drama' | 'comic-drama' | 'lipsync' | 'commercial' | 'custom';
  aspectRatio: AspectRatio;
  tags: string[];
  builtin?: boolean;
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  createdAt: string;
}

export interface UsageAnalyticsSummary {
  totalCostUsd: number;
  totalGenerations: number;
  estimatedSeedanceBaselineUsd: number;
  totalSavingsUsd: number;
  savingsPercent: number;
  byProject: Array<{
    projectId: string;
    projectName: string;
    costUsd: number;
    generations: number;
  }>;
  byModality: Record<string, { costUsd: number; count: number }>;
  byModel: Array<{
    modelId: string;
    costUsd: number;
    count: number;
  }>;
}

export interface AssetItem extends AssetRef {
  projectId: string;
  projectName?: string;
  canvasId?: string;
  nodeId?: string;
  model?: string;
  prompt?: string;
  source: 'generated' | 'uploaded' | 'local';
}

export type ProviderKind =
  | 'opendesign-account'
  | 'atlascloud'
  | 'openai-compatible'
  | 'fal'
  | 'wavespeed';

export interface ProviderConfig {
  id: string;
  kind: ProviderKind;
  name: string;
  enabled: boolean;
  baseUrl?: string;
  apiKey?: string;
  hasApiKey?: boolean;
  apiKeyPreview?: string;
  defaultTextModel?: string;
  defaultImageModel?: string;
  defaultVideoModel?: string;
  defaultAudioModel?: string;
  customModels?: ModelDescriptor[];
  notes?: string;
  updatedAt?: string;
}

export interface ModelParamSpec {
  key: string;
  label: string;
  type: 'string' | 'number' | 'boolean' | 'select';
  options?: Array<string | number>;
  defaultValue?: string | number | boolean;
  min?: number;
  max?: number;
  step?: number;
  description?: string;
}

export interface ModelDescriptor {
  id: string;
  name: string;
  displayName: string;
  providerId: string;
  providerKind: ProviderKind;
  modality: ModelModality;
  categories: string[];
  description?: string;
  costTier: CostTier;
  priceUsd?: number;
  priceUnit?: 'image' | 'second' | '1m-tokens' | 'request' | '1k-chars';
  priceLabel?: string;
  supportedModes?: string[];
  defaultParams?: Record<string, string | number | boolean>;
  paramSpecs?: ModelParamSpec[];
  aliases?: string[];
  supportsAudioOutput?: boolean;
  supportsFirstLastFrame?: boolean;
  supportsReferenceImages?: boolean;
  featured?: boolean;
}

export interface AccountStatus {
  mode: 'opendesign' | 'byok' | 'hybrid';
  signedIn: boolean;
  email?: string;
  userId?: string;
  displayName?: string;
  plan?: string;
  connectorInstalled: boolean;
  connectorVersion?: string;
  authUrl?: string;
  error?: string;
  checkedAt: string;
}

export interface LocalAgentInfo {
  id: string;
  label: string;
  bin: string;
  installed: boolean;
  version?: string;
  auth?: 'ready' | 'missing' | 'unknown';
  models: string[];
  supportsMcp: boolean;
  isCustom?: boolean;
  argsTemplate?: string[];
  description?: string;
  website?: string;
  loginHint?: string;
}

export interface UserSettingsConfig {
  defaultAgent?: {
    agentId: string;
    modelId?: string;
  };
  defaultModels?: {
    text?: string;
    image?: string;
    video?: string;
    audio?: string;
  };
  followUpBehavior?: 'steer' | 'queue';
  autoGenerateMultimodal?: boolean;
  telemetryEnabled?: boolean;
  defaultAspectRatio?: AspectRatio;
  defaultResolution?: '720p' | '1080p';
  customAgentModels?: Record<string, string[]>;
}

export interface AgentToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  status: 'running' | 'completed' | 'error';
  resultSummary?: string;
  error?: string;
}

export interface AgentMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  createdAt: string;
  agentId?: string;
  modelId?: string;
  mentions?: MentionItem[];
  skillIds?: string[];
  attachments?: AssetRef[];
  toolCalls?: AgentToolCall[];
  streaming?: boolean;
}

export type AgentExecutionMode = 'auto' | 'plan' | 'canvas-only';

export interface AgentSession {
  id: string;
  projectId: string;
  canvasId?: string;
  title: string;
  agentId: string;
  modelId: string;
  mode: AgentExecutionMode;
  messages: AgentMessage[];
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowJob {
  id: string;
  projectId: string;
  canvasId: string;
  nodeId?: string;
  kind: 'node' | 'workflow' | 'stitch' | 'director';
  status: 'queued' | 'running' | 'completed' | 'error' | 'cancelled';
  progress: number;
  message?: string;
  startedAt: string;
  finishedAt?: string;
  totalCostUsd?: number;
  error?: string;
}

export interface MentionItem {
  kind: 'model' | 'node' | 'asset' | 'file' | 'skill';
  id: string;
  label: string;
  sublabel?: string;
  value: string;
  modality?: ModelModality;
  nodeType?: NodeType;
  relativePath?: string;
}

export type MaterialCategory =
  | 'character'
  | 'style'
  | 'palette'
  | 'composition'
  | 'rhythm'
  | 'camera';

export interface MaterialPreset {
  id: string;
  category: MaterialCategory;
  name: string;
  nameEn: string;
  description: string;
  promptSnippet: string;
  tags: string[];
  source: 'official' | 'user';
  aspectHint?: AspectRatio;
  swatchColors?: string[];
  thumbnailSvg?: string;
  characterSheet?: {
    appearance: string;
    wardrobe: string;
    voiceStyle?: string;
  };
}

export type AppEventType =
  | 'connected'
  | 'project:updated'
  | 'canvas:updated'
  | 'assets:updated'
  | 'node:updated'
  | 'job:progress'
  | 'agent:delta'
  | 'agent:tool'
  | 'agent:done'
  | 'agent:error';

export interface AppEvent {
  type: AppEventType;
  projectId?: string;
  canvasId?: string;
  nodeId?: string;
  sessionId?: string;
  jobId?: string;
  payload?: Record<string, unknown>;
  timestamp: string;
}
