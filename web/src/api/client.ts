import { buildAssetUrl } from '@shared/asset-urls';
import type {
  AccountStatus,
  AgentExecutionMode,
  AgentPluginId,
  AgentSession,
  AspectRatio,
  AssetItem,
  AssetRef,
  CanvasDocument,
  CanvasEdge,
  CanvasNode,
  FeishuApiBase,
  FeishuAuthMode,
  FeishuCheckResult,
  FeishuPluginPublicConfig,
  FetchedDocumentResult,
  ImportDocumentToProjectInput,
  ImportDocumentToProjectResult,
  LocalAgentInfo,
  LocalH3DoctorReport,
  MentionItem,
  ModelDescriptor,
  ModelModality,
  PluginCatalogItem,
  ProjectMetadata,
  ProviderConfig,
  ScultaBuildResult,
  ScultaPreset,
  ScultaStatus,
  StoryEntity,
  UsageAnalyticsSummary,
  UserSettingsConfig,
  WorkflowJob,
  WorkflowTemplate,
} from '@shared/types';
import type {
  AgentId,
  AgentModelsStatus,
  AgentStatus,
  PreviewResult,
  RestoreResult,
} from '../../../server/agent-models/types';
import { detectClientSurface, isBrowserDntEnabled } from '../tracking/tracert';

export interface AgentModel {
  id: string;
  name: string;
  recommended?: boolean;
}

export interface HealthResponse {
  ok: boolean;
  version?: string;
  projectsDir?: string;
  ffmpegAvailable?: boolean;
  ffprobeAvailable?: boolean;
}

export interface McpClientConfig {
  id: string;
  hostId?: string;
  name: string;
  format: 'json' | 'toml';
  configText: string;
  stdioConfigText?: string;
  httpConfigText?: string;
  pathHint?: string;
  setupCommand?: string;
  stdioSetupCommand?: string;
  httpSetupCommand?: string;
  supportsOneClickSetup?: boolean;
}

export type McpToolCategory = 'project' | 'canvas' | 'asset' | 'execution' | 'export';

export interface McpToolCatalogItem {
  name: string;
  title?: string;
  description?: string;
  category?: McpToolCategory;
  readOnly?: boolean;
  destructive?: boolean;
  params?: string[];
}

export interface McpResourceCatalogItem {
  uri: string;
  name: string;
  title?: string;
  description?: string;
  mimeType?: string;
}

export interface McpConfigResponse {
  endpoint: string;
  stdioCommand: string;
  managedLauncherPath?: string;
  recommendedTimeoutSec?: number;
  clients: McpClientConfig[];
  tools?: McpToolCatalogItem[];
  resources?: McpResourceCatalogItem[];
}

export interface McpProbeResult {
  ok: boolean;
  transport: 'stdio' | 'http';
  target: string;
  serverName?: string;
  serverVersion?: string;
  protocolVersion?: string;
  toolCount?: number;
  resourceCount?: number;
  projectCount?: number;
  latencyMs: number;
  code?: string;
  error?: string;
}

export interface McpCheckResponse {
  ok: boolean;
  endpoint: string;
  http: McpProbeResult | null;
  stdio: McpProbeResult | null;
  checkedAt: string;
}

export interface McpSetupResponse {
  setup: {
    ok: boolean;
    host: string;
    adapter: string;
    transport: 'stdio' | 'http';
    dryRun: boolean;
    serverName: string;
    launcherPath: string;
    endpoint: string;
    configFile?: string;
    skillsDirectory?: string;
    installedSkills: string[];
    registrationMode: string;
    notes: string[];
  };
  verification: McpProbeResult | null;
}

export class ApiError extends Error {
  status: number;
  body?: unknown;

  constructor(message: string, status: number, body?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const surface = detectClientSurface();
  const dnt = isBrowserDntEnabled();
  const res = await fetch(url, {
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...(surface === 'desktop' ? { 'X-OpenTV-Surface': 'desktop' } : {}),
      ...(dnt ? { 'X-OpenTV-DNT': '1' } : {}),
      ...(init?.headers ?? {}),
    },
  });

  const text = await res.text();
  let parsed: unknown = undefined;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }

  if (!res.ok) {
    const error = parsed && typeof parsed === 'object' && 'error' in parsed ? parsed.error : undefined;
    const detail = error && typeof error === 'object' ? error as { message?: unknown; code?: unknown } : undefined;
    const msg = [error, detail?.message, detail?.code].find(
      (item): item is string => typeof item === 'string' && !!item.trim(),
    ) ?? `HTTP ${res.status}`;
    throw new ApiError(msg, res.status, parsed);
  }

  return parsed as T;
}

function unwrap<T>(data: unknown, key: string): T {
  if (data && typeof data === 'object' && key in data) {
    return (data as Record<string, T>)[key];
  }
  return data as T;
}

export const api = {
  async getHealth(): Promise<HealthResponse> {
    return request<HealthResponse>('/api/health');
  },

  async listProjects(onWarning?: (message: string) => void): Promise<ProjectMetadata[]> {
    const data = await request<{ warnings?: string[] }>('/api/projects');
    data.warnings?.forEach((message) => onWarning?.(message));
    return unwrap<ProjectMetadata[]>(data, 'projects');
  },

  async createProject(input: {
    name: string;
    kind?: ProjectMetadata['kind'];
    aspectRatio?: AspectRatio;
    description?: string;
    rootDir?: string;
    initialPrompt?: string;
  }): Promise<{ project: ProjectMetadata; canvas?: CanvasDocument }> {
    const data = await request<Record<string, unknown>>('/api/projects', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    const project = unwrap<ProjectMetadata>(data, 'project');
    const canvas = 'canvas' in data ? (data.canvas as CanvasDocument) : undefined;
    return { project, canvas };
  },

  async getProject(projectId: string): Promise<{
    project: ProjectMetadata;
    canvases?: CanvasDocument[];
    activeCanvas?: CanvasDocument;
  }> {
    const data = await request<Record<string, unknown>>(`/api/projects/${encodeURIComponent(projectId)}`);
    if ('project' in data) {
      return {
        project: data.project as ProjectMetadata,
        canvases: data.canvases as CanvasDocument[] | undefined,
        activeCanvas: data.activeCanvas as CanvasDocument | undefined,
      };
    }
    return { project: data as unknown as ProjectMetadata };
  },

  async updateProject(
    projectId: string,
    patch: Partial<Pick<ProjectMetadata, 'name' | 'description' | 'aspectRatio' | 'activeCanvasId' | 'tags'>>,
  ): Promise<ProjectMetadata> {
    const data = await request<unknown>(`/api/projects/${encodeURIComponent(projectId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    return unwrap<ProjectMetadata>(data, 'project');
  },

  async deleteProject(projectId: string): Promise<void> {
    await request(`/api/projects/${encodeURIComponent(projectId)}`, { method: 'DELETE' });
  },

  async linkLocalFolder(rootDir: string, name?: string): Promise<{ project: ProjectMetadata; canvas?: CanvasDocument }> {
    const data = await request<Record<string, unknown>>('/api/projects/link', {
      method: 'POST',
      body: JSON.stringify({ rootDir, name }),
    });
    const project = unwrap<ProjectMetadata>(data, 'project');
    const canvas = 'canvas' in data ? (data.canvas as CanvasDocument) : undefined;
    return { project, canvas };
  },

  async importProjectZip(file: File): Promise<{ project: ProjectMetadata }> {
    const form = new FormData();
    form.append('file', file);
    const data = await request<Record<string, unknown>>('/api/projects/import', {
      method: 'POST',
      body: form,
    });
    return { project: unwrap<ProjectMetadata>(data, 'project') };
  },

  getExportProjectUrl(projectId: string): string {
    return `/api/projects/${encodeURIComponent(projectId)}/export`;
  },

  async listCanvases(projectId: string): Promise<CanvasDocument[]> {
    const data = await request<unknown>(`/api/projects/${encodeURIComponent(projectId)}/canvases`);
    return unwrap<CanvasDocument[]>(data, 'canvases');
  },

  async createCanvas(projectId: string, name?: string): Promise<CanvasDocument> {
    const data = await request<unknown>(`/api/projects/${encodeURIComponent(projectId)}/canvases`, {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
    return unwrap<CanvasDocument>(data, 'canvas');
  },

  async getCanvas(projectId: string, canvasId: string): Promise<CanvasDocument> {
    const data = await request<unknown>(
      `/api/projects/${encodeURIComponent(projectId)}/canvases/${encodeURIComponent(canvasId)}`,
    );
    return unwrap<CanvasDocument>(data, 'canvas');
  },

  async saveCanvas(projectId: string, canvas: CanvasDocument): Promise<CanvasDocument> {
    const data = await request<unknown>(
      `/api/projects/${encodeURIComponent(projectId)}/canvases/${encodeURIComponent(canvas.id)}`,
      {
        method: 'PUT',
        body: JSON.stringify(canvas),
      },
    );
    return unwrap<CanvasDocument>(data, 'canvas');
  },

  async deleteCanvas(projectId: string, canvasId: string): Promise<void> {
    await request(`/api/projects/${encodeURIComponent(projectId)}/canvases/${encodeURIComponent(canvasId)}`, {
      method: 'DELETE',
    });
  },

  async listAssets(projectId?: string): Promise<AssetItem[]> {
    const url = projectId ? `/api/projects/${encodeURIComponent(projectId)}/assets` : '/api/assets';
    const data = await request<unknown>(url);
    return unwrap<AssetItem[]>(data, 'assets');
  },

  async uploadAsset(
    projectId: string,
    file: File,
    opts?: { category?: AssetRef['category']; role?: AssetRef['role'] },
  ): Promise<AssetItem> {
    const form = new FormData();
    form.append('file', file);
    if (opts?.category) form.append('category', opts.category);
    if (opts?.role) form.append('role', opts.role);
    const data = await request<unknown>(`/api/projects/${encodeURIComponent(projectId)}/assets`, {
      method: 'POST',
      body: form,
    });
    return unwrap<AssetItem>(data, 'asset');
  },

  async copyAsset(projectId: string, sourceProjectId: string, relativePath: string): Promise<AssetItem> {
    const data = await request<unknown>(`/api/projects/${encodeURIComponent(projectId)}/assets/copy`, {
      method: 'POST',
      body: JSON.stringify({ sourceProjectId, relativePath }),
    });
    return unwrap<AssetItem>(data, 'asset');
  },

  getAssetFileUrl: buildAssetUrl,

  async runNode(projectId: string, canvasId: string, nodeId: string, overrides?: Record<string, unknown>): Promise<{
    job?: WorkflowJob;
    canvas?: CanvasDocument;
  }> {
    return request(`/api/projects/${encodeURIComponent(projectId)}/canvases/${encodeURIComponent(canvasId)}/nodes/${encodeURIComponent(nodeId)}/run`, {
      method: 'POST',
      body: JSON.stringify(overrides ?? {}),
    });
  },

  async runWorkflow(projectId: string, canvasId: string, nodeIds?: string[]): Promise<{
    job?: WorkflowJob;
    canvas?: CanvasDocument;
  }> {
    return request(`/api/projects/${encodeURIComponent(projectId)}/canvases/${encodeURIComponent(canvasId)}/run`, {
      method: 'POST',
      body: JSON.stringify({ nodeIds }),
    });
  },

  async stitchCanvas(
    projectId: string,
    canvasId: string,
    opts?: {
      nodeId?: string;
      clipPaths?: string[];
      audioPaths?: string[];
      aspectRatio?: AspectRatio;
      outputName?: string;
      subtitles?: Array<{ startSec: number; endSec: number; text: string }>;
      generateSrt?: boolean;
      burnSubtitles?: boolean;
    },
  ): Promise<{ job?: WorkflowJob; asset?: AssetItem; canvas?: CanvasDocument }> {
    return request(`/api/projects/${encodeURIComponent(projectId)}/canvases/${encodeURIComponent(canvasId)}/stitch`, {
      method: 'POST',
      body: JSON.stringify(opts ?? {}),
    });
  },

  async listJobs(): Promise<WorkflowJob[]> {
    const data = await request<unknown>('/api/jobs');
    return unwrap<WorkflowJob[]>(data, 'jobs');
  },

  async cancelJob(jobId: string): Promise<{ ok?: boolean; job?: WorkflowJob }> {
    return request(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  async selectNodeTake(
    projectId: string,
    canvasId: string,
    nodeId: string,
    index: number,
  ): Promise<{ canvas?: CanvasDocument; node?: CanvasNode }> {
    return request(
      `/api/projects/${encodeURIComponent(projectId)}/canvases/${encodeURIComponent(canvasId)}/nodes/${encodeURIComponent(nodeId)}/takes/${index}`,
      {
        method: 'POST',
        body: JSON.stringify({}),
      },
    );
  },

  async extractEntities(
    projectId: string,
    input: { text: string; canvasId?: string; createCharacterNodes?: boolean },
  ): Promise<{ entities: StoryEntity[]; project?: ProjectMetadata; canvas?: CanvasDocument }> {
    return request(`/api/projects/${encodeURIComponent(projectId)}/extract-entities`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  async listTemplates(): Promise<WorkflowTemplate[]> {
    const data = await request<unknown>('/api/templates');
    return unwrap<WorkflowTemplate[]>(data, 'templates');
  },

  async saveTemplate(input: {
    name: string;
    description?: string;
    category?: WorkflowTemplate['category'];
    aspectRatio?: AspectRatio;
    tags?: string[];
    nodes: CanvasNode[];
    edges: CanvasEdge[];
  }): Promise<WorkflowTemplate> {
    const data = await request<unknown>('/api/templates', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return unwrap<WorkflowTemplate>(data, 'template');
  },

  async deleteTemplate(templateId: string): Promise<void> {
    await request(`/api/templates/${encodeURIComponent(templateId)}`, { method: 'DELETE' });
  },

  async createProjectFromTemplate(input: {
    templateId: string;
    name?: string;
  }): Promise<{ project: ProjectMetadata; canvas?: CanvasDocument }> {
    const data = await request<Record<string, unknown>>('/api/projects/from-template', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    const project = unwrap<ProjectMetadata>(data, 'project');
    const canvas = 'canvas' in data ? (data.canvas as CanvasDocument) : undefined;
    return { project, canvas };
  },

  async createCanvasFromTemplate(
    projectId: string,
    input: { templateId: string; name?: string },
  ): Promise<CanvasDocument> {
    const data = await request<unknown>(
      `/api/projects/${encodeURIComponent(projectId)}/canvases/from-template`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
    );
    return unwrap<CanvasDocument>(data, 'canvas');
  },

  async getUsageAnalytics(): Promise<UsageAnalyticsSummary> {
    const data = await request<unknown>('/api/analytics/usage');
    return unwrap<UsageAnalyticsSummary>(data, 'summary');
  },

  async listProviders(): Promise<ProviderConfig[]> {
    const data = await request<unknown>('/api/providers');
    return unwrap<ProviderConfig[]>(data, 'providers');
  },

  async upsertProvider(provider: ProviderConfig): Promise<ProviderConfig> {
    const data = await request<unknown>('/api/providers', {
      method: 'POST',
      body: JSON.stringify(provider),
    });
    return unwrap<ProviderConfig>(data, 'provider');
  },

  async deleteProvider(providerId: string): Promise<void> {
    await request(`/api/providers/${encodeURIComponent(providerId)}`, { method: 'DELETE' });
  },

  async testProvider(providerId: string): Promise<{ ok: boolean; message?: string; modelCount?: number; latencyMs?: number }> {
    return request(`/api/providers/${encodeURIComponent(providerId)}/test`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  async listModels(opts?: { modality?: ModelModality; providerId?: string; q?: string; refresh?: boolean }): Promise<ModelDescriptor[]> {
    const params = new URLSearchParams();
    if (opts?.modality) params.set('modality', opts.modality);
    if (opts?.providerId) params.set('providerId', opts.providerId);
    if (opts?.q) params.set('q', opts.q);
    if (opts?.refresh) params.set('refresh', 'true');
    const qs = params.toString();
    const data = await request<unknown>(`/api/models${qs ? `?${qs}` : ''}`);
    return unwrap<ModelDescriptor[]>(data, 'models');
  },

  async getAccountStatus(refresh?: boolean): Promise<AccountStatus> {
    const data = await request<unknown>(`/api/account/status${refresh ? '?refresh=true' : ''}`);
    return unwrap<AccountStatus>(data, 'account');
  },

  async startAccountLogin(): Promise<AccountStatus> {
    const data = await request<unknown>('/api/account/login', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    return unwrap<AccountStatus>(data, 'account');
  },

  async logoutAccount(): Promise<AccountStatus> {
    const data = await request<unknown>('/api/account/logout', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    return unwrap<AccountStatus>(data, 'account');
  },

  getAgentModelsStatus() {
    return request<AgentModelsStatus>('/api/agent-models/status');
  },

  listAgentModels(agent: AgentId) {
    return request<{ models: AgentModel[] }>(`/api/agent-models/models?agent=${agent}`);
  },

  previewAgentModel(agent: AgentId, model: string) {
    return request<PreviewResult>('/api/agent-models/preview', {
      method: 'POST',
      body: JSON.stringify({ agent, model }),
    });
  },

  enableAgentModel(agent: AgentId, model: string, previewId: string) {
    return request<AgentStatus>('/api/agent-models/enable', {
      method: 'POST',
      body: JSON.stringify({ agent, model, previewId }),
    });
  },

  restoreAgentModels(agent: AgentId | 'all') {
    return request<RestoreResult>('/api/agent-models/restore', {
      method: 'POST',
      body: JSON.stringify({ agent }),
    });
  },

  async listLocalAgents(refresh?: boolean): Promise<LocalAgentInfo[]> {
    const data = await request<unknown>(`/api/agents${refresh ? '?refresh=true' : ''}`);
    return unwrap<LocalAgentInfo[]>(data, 'agents');
  },

  async saveCustomAgent(agent: LocalAgentInfo): Promise<LocalAgentInfo[]> {
    const data = await request<unknown>('/api/agents/custom', {
      method: 'POST',
      body: JSON.stringify(agent),
    });
    return unwrap<LocalAgentInfo[]>(data, 'agents');
  },

  async deleteCustomAgent(agentId: string): Promise<void> {
    await request(`/api/agents/custom/${encodeURIComponent(agentId)}`, { method: 'DELETE' });
  },

  async getSettings(): Promise<UserSettingsConfig> {
    const data = await request<unknown>('/api/settings');
    return unwrap<UserSettingsConfig>(data, 'settings');
  },

  async updateSettings(patch: Partial<UserSettingsConfig>): Promise<UserSettingsConfig> {
    const data = await request<unknown>('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    return unwrap<UserSettingsConfig>(data, 'settings');
  },

  getDiagnosticsExportUrl(): string {
    return '/api/diagnostics/export';
  },

  async listAgentSessions(projectId: string): Promise<AgentSession[]> {
    const data = await request<unknown>(`/api/projects/${encodeURIComponent(projectId)}/agent/sessions`);
    return unwrap<AgentSession[]>(data, 'sessions');
  },

  async createAgentSession(
    projectId: string,
    opts?: { title?: string; agentId?: string; modelId?: string; mode?: AgentExecutionMode; canvasId?: string },
  ): Promise<AgentSession> {
    const data = await request<unknown>(`/api/projects/${encodeURIComponent(projectId)}/agent/sessions`, {
      method: 'POST',
      body: JSON.stringify(opts ?? {}),
    });
    return unwrap<AgentSession>(data, 'session');
  },

  async sendAgentMessage(
    projectId: string,
    sessionId: string,
    payload: {
      content: string;
      agentId?: string;
      modelId?: string;
      mode?: AgentExecutionMode;
      mentions?: MentionItem[];
      attachments?: AssetRef[];
      plugins?: AgentPluginId[];
      selectedNodeIds?: string[];
      canvasId?: string;
    },
  ): Promise<{ session: AgentSession }> {
    return request(`/api/projects/${encodeURIComponent(projectId)}/agent/sessions/${encodeURIComponent(sessionId)}/messages`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async getMcpConfig(): Promise<McpConfigResponse> {
    return request<McpConfigResponse>('/api/mcp/config');
  },

  async getScultaStatus(): Promise<ScultaStatus> {
    return request<ScultaStatus>('/api/3d/sculta/status');
  },

  async listScultaPresets(): Promise<ScultaPreset[]> {
    const data = await request<unknown>('/api/3d/sculta/presets');
    return unwrap<ScultaPreset[]>(data, 'presets');
  },

  async buildSculta3d(
    projectId: string,
    input: {
      name?: string;
      code: string;
      unit?: 'm' | 'mm';
      views?: 'quad' | 'front' | 'back' | 'right' | 'left' | 'top' | 'iso';
      strict?: boolean;
      drawBlueprint?: boolean;
      canvasId?: string;
    },
  ): Promise<ScultaBuildResult> {
    return request<ScultaBuildResult>(
      `/api/projects/${encodeURIComponent(projectId)}/3d/sculta/build`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
    );
  },

  async renderScultaViews(
    projectId: string,
    input: {
      glbRelativePath: string;
      views?: 'quad' | 'front' | 'back' | 'right' | 'left' | 'top' | 'iso';
      outputName?: string;
      canvasId?: string;
    },
  ): Promise<{ previewAsset: AssetItem; durationMs: number }> {
    return request<{ previewAsset: AssetItem; durationMs: number }>(
      `/api/projects/${encodeURIComponent(projectId)}/3d/sculta/render`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
    );
  },

  async getLocalH3Status(refresh = false): Promise<LocalH3DoctorReport> {
    return request<LocalH3DoctorReport>(
      `/api/local-h3/status${refresh ? '?refresh=true' : ''}`,
    );
  },

  async connectLocalH3(input?: {
    baseUrl?: string;
    engine?: 'freevideo' | 'comfyui' | 'sglang' | 'h3c';
    h3cBin?: string;
    h3cModelDir?: string;
  }): Promise<{ provider: ProviderConfig; report: LocalH3DoctorReport }> {
    return request<{ provider: ProviderConfig; report: LocalH3DoctorReport }>(
      '/api/local-h3/connect',
      {
        method: 'POST',
        body: JSON.stringify(input ?? {}),
      },
    );
  },

  async startLocalH3(input?: {
    mirror?: 'default' | 'cn';
    engine?: 'auto' | 'freevideo' | 'comfyui' | 'h3c';
    port?: number;
  }): Promise<{
    started: boolean;
    alreadyRunning?: boolean;
    command: string;
    logPath: string;
    message: string;
  }> {
    return request<{
      started: boolean;
      alreadyRunning?: boolean;
      command: string;
      logPath: string;
      message: string;
    }>('/api/local-h3/start', {
      method: 'POST',
      body: JSON.stringify(input ?? {}),
    });
  },

  async getLocalH3Logs(): Promise<{
    running: boolean;
    pid?: number;
    exitCode: number | null;
    command?: string;
    logPath: string;
    startedAt?: string;
    progressPercent?: number;
    progressDetail?: string;
    lines: string[];
  }> {
    return request('/api/local-h3/logs');
  },

  async checkMcpConnection(mode: 'both' | 'http' | 'stdio' = 'both'): Promise<McpCheckResponse> {
    return request<McpCheckResponse>('/api/mcp/check', {
      method: 'POST',
      body: JSON.stringify({ mode }),
    });
  },

  async setupMcpHost(input: {
    host: string;
    transport?: 'stdio' | 'http';
    installSkills?: boolean;
    force?: boolean;
    verify?: boolean;
  }): Promise<McpSetupResponse> {
    return request<McpSetupResponse>('/api/mcp/setup', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  async listPlugins(includeCheck = false): Promise<PluginCatalogItem[]> {
    const data = await request<unknown>(`/api/plugins${includeCheck ? '?check=true' : ''}`);
    return unwrap<PluginCatalogItem[]>(data, 'plugins');
  },

  async getFeishuPluginConfig(): Promise<FeishuPluginPublicConfig> {
    const data = await request<unknown>('/api/plugins/feishu/config');
    return unwrap<FeishuPluginPublicConfig>(data, 'config');
  },

  async saveFeishuPluginConfig(patch: {
    appId?: string;
    appSecret?: string;
    clearAppSecret?: boolean;
    apiBase?: FeishuApiBase;
    preferredMode?: FeishuAuthMode;
  }): Promise<FeishuPluginPublicConfig> {
    const data = await request<unknown>('/api/plugins/feishu/config', {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
    return unwrap<FeishuPluginPublicConfig>(data, 'config');
  },

  async checkFeishuPlugin(verifyOpenApi = false): Promise<FeishuCheckResult> {
    return request<FeishuCheckResult>('/api/plugins/feishu/check', {
      method: 'POST',
      body: JSON.stringify({ verifyOpenApi }),
    });
  },

  async fetchFeishuDoc(input: {
    docUrl: string;
    mode?: FeishuAuthMode;
  }): Promise<FetchedDocumentResult> {
    const data = await request<unknown>('/api/plugins/feishu/fetch', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return unwrap<FetchedDocumentResult>(data, 'document');
  },

  async importDocumentToProject(
    input: ImportDocumentToProjectInput,
  ): Promise<ImportDocumentToProjectResult> {
    return request<ImportDocumentToProjectResult>('/api/plugins/import-to-project', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
};
