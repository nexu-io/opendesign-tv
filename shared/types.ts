export type NodeType =
  | 'text'
  | 'script'
  | 'image'
  | 'video'
  | 'director'
  | 'editor'
  | 'audio'
  | 'stage3d';

export type NodeStatus = 'idle' | 'queued' | 'running' | 'completed' | 'error';

export type ModelModality = 'text' | 'image' | 'video' | 'audio';

export type CostTier = 'budget-10x' | 'standard' | 'flagship';

export type AspectRatio = 'auto' | '9:16' | '16:9' | '1:1' | '4:3' | '3:4';

export type AssetKind = 'image' | 'video' | 'audio' | 'script' | 'model3d' | 'other';

export type AssetCategory =
  | 'character'
  | 'scene'
  | 'item'
  | 'image'
  | 'video'
  | 'final'
  | 'audio'
  | 'script'
  | 'model3d'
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
  schemaVersion?: number;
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
  /** Older canvases may reference files owned by another project. */
  sourceProjectId?: string;
  /** External URL or a derived local file URL in API responses. */
  url?: string;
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

export interface Stage3DCameraPin {
  id: string;
  label: string;
  position: [number, number, number];
  target: [number, number, number];
  fov?: number;
  linkedNodeId?: string;
  lastCaptureUrl?: string;
  lastCapturePath?: string;
}

export interface Stage3DActor {
  id: string;
  label: string;
  color: string;
  position: [number, number, number];
  rotationY?: number;
  height?: number;
}

export interface Stage3DState {
  glbRelativePath?: string;
  presetId?: string;
  lightingPreset?: 'studio' | 'cyber' | 'golden';
  showGrid?: boolean;
  activeCameraId?: string;
  startCameraId?: string;
  endCameraId?: string;
  cameras: Stage3DCameraPin[];
  actors: Stage3DActor[];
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
  stage3d?: Stage3DState;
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
  schemaVersion?: number;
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
  | 'wavespeed'
  | 'local-video';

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

export type AgentPluginId = 'feishu-doc-importer' | 'web-markdown-importer';

export interface AgentMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  createdAt: string;
  agentId?: string;
  modelId?: string;
  mentions?: MentionItem[];
  attachments?: AssetRef[];
  plugins?: AgentPluginId[];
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
  kind: 'model' | 'node' | 'asset' | 'file';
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

// ==================== PLUGINS ====================

export type PluginId =
  | 'local-folder-sync'
  | 'feishu-doc-importer'
  | 'web-markdown-importer'
  | (string & {});

export type PluginStatus = 'active' | 'upcoming';

export type FeishuAuthMode = 'auto' | 'lark-cli' | 'openapi';

export type FeishuApiBase = 'feishu' | 'lark';

export interface FeishuPluginStoredConfig {
  appId?: string;
  appSecret?: string;
  apiBase?: FeishuApiBase;
  preferredMode?: FeishuAuthMode;
  updatedAt?: string;
}

export interface FeishuPluginPublicConfig {
  configured: boolean;
  appId?: string;
  hasAppSecret: boolean;
  appSecretPreview?: string;
  apiBase: FeishuApiBase;
  preferredMode: FeishuAuthMode;
  source: 'config' | 'env' | 'none';
  updatedAt?: string;
}

export type FeishuDocType = 'docx' | 'wiki' | 'base' | 'sheets' | 'unknown';

export type FeishuCliSetupState =
  | 'ready'
  | 'not_installed'
  | 'not_configured'
  | 'not_logged_in'
  | 'missing_scope';

export interface FeishuLarkCliStatus {
  installed: boolean;
  version?: string;
  loggedIn: boolean;
  identity: 'user' | 'bot' | 'none';
  brand?: string;
  userName?: string;
  setupState?: FeishuCliSetupState;
  recommendedCommand?: string;
  hasDocReadScope?: boolean;
  hasBaseReadScope?: boolean;
  hasSheetsReadScope?: boolean;
  message?: string;
}

export interface FeishuTablePreview {
  kind: 'base' | 'sheets';
  tableId?: string;
  tableName?: string;
  columns: string[];
  rowCount: number;
  totalRows?: number;
  truncated?: boolean;
  availableTables?: Array<{ id: string; name: string }>;
}

export interface FeishuOpenApiStatus {
  configured: boolean;
  appId?: string;
  hasAppSecret: boolean;
  appSecretPreview?: string;
  apiBase: FeishuApiBase;
  source: 'config' | 'env' | 'none';
  verified?: boolean;
  error?: string;
}

export interface FeishuCheckResult {
  ok: boolean;
  recommendedMode: 'lark-cli' | 'openapi' | 'none';
  preferredMode: FeishuAuthMode;
  larkCli: FeishuLarkCliStatus;
  openApi: FeishuOpenApiStatus;
  checkedAt: string;
}

export interface PluginCatalogItem {
  id: PluginId;
  status: PluginStatus;
  category: 'workspace' | 'document';
  version?: string;
  skillName?: string;
  titleZh: string;
  titleEn: string;
  descZh: string;
  descEn: string;
  capabilities: string[];
  config?: FeishuPluginPublicConfig;
  feishuStatus?: FeishuCheckResult;
}

export interface FetchedDocumentResult {
  source: 'feishu' | 'markdown';
  mode: 'lark-cli' | 'openapi' | 'paste' | 'file';
  apiBase?: FeishuApiBase;
  docType?: FeishuDocType;
  docToken?: string;
  sourceUrl?: string;
  title: string;
  markdown: string;
  revisionId?: number;
  charCount: number;
  lineCount: number;
  shotsPreviewCount?: number;
  tablePreview?: FeishuTablePreview;
  imageTokens?: string[];
  warnings?: string[];
}

export interface ImportDocumentToProjectInput {
  source: 'feishu' | 'markdown';
  docUrl?: string;
  feishuMode?: FeishuAuthMode;
  feishuApiBase?: FeishuApiBase;
  title?: string;
  markdown?: string;
  filename?: string;
  inputMode?: 'paste' | 'file';
  target: 'new-project' | 'existing-project';
  projectId?: string;
  canvasId?: string;
  projectName?: string;
  projectKind?: ProjectMetadata['kind'];
  aspectRatio?: AspectRatio;
  nodeType?: 'script' | 'text';
  saveScriptAsset?: boolean;
  downloadImages?: boolean;
  imageTokens?: string[];
  extractEntities?: boolean;
  createCharacterNodes?: boolean;
}

export interface ImportDocumentToProjectResult {
  project: ProjectMetadata;
  canvas: CanvasDocument;
  node: CanvasNode;
  scriptAsset?: AssetRef;
  downloadedAssets: AssetRef[];
  entities: StoryEntity[];
  createdCharacterNodes: CanvasNode[];
  document: {
    source: 'feishu' | 'markdown';
    mode: 'lark-cli' | 'openapi' | 'paste' | 'file';
    title: string;
    docType?: FeishuDocType;
    docToken?: string;
    charCount: number;
    lineCount: number;
    shotCount: number;
    warnings: string[];
  };
}

export interface ScultaStatus {
  available: boolean;
  mode: 'native' | 'npx' | 'missing';
  binaryPath?: string;
  version?: string;
  npxAvailable: boolean;
  hint?: string;
}

export interface ScultaPreset {
  id: string;
  name: string;
  nameEn: string;
  category: 'scene' | 'prop' | 'architecture';
  description: string;
  unit?: 'm' | 'mm';
  code: string;
}

export interface ScultaBuildResult {
  glbAsset: AssetItem;
  previewAsset?: AssetItem;
  blueprintAsset?: AssetItem;
  durationMs: number;
  lintSummary?: string;
  stdout?: string;
}

export type LocalH3EngineKind = 'freevideo' | 'comfyui' | 'sglang' | 'h3c' | 'cloud-fallback';

export interface LocalH3HardwareInfo {
  platform: 'darwin' | 'win32' | 'linux';
  arch: string;
  cpuModel?: string;
  totalRamGb: number;
  freeDiskGb: number;
  gpuVendor: 'nvidia' | 'apple' | 'amd' | 'intel' | 'unknown';
  gpuName?: string;
  vramGb?: number;
  appleSilicon: boolean;
  computeCapability?: string;
}

export interface LocalH3ServiceInfo {
  engine: Exclude<LocalH3EngineKind, 'cloud-fallback'>;
  running: boolean;
  installed: boolean;
  endpoint?: string;
  binaryPath?: string;
  detail?: string;
}

export interface LocalH3DoctorReport {
  checkedAt: string;
  hardware: LocalH3HardwareInfo;
  services: LocalH3ServiceInfo[];
  recommendedEngine: LocalH3EngineKind;
  canRunLocally: boolean;
  summary: string;
  setupCommand: string;
  startCommand: string;
  cnSetupCommand: string;
  activeEndpoint?: string;
  activeEngine?: Exclude<LocalH3EngineKind, 'cloud-fallback'>;
}
