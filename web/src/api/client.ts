import type {
  AccountStatus,
  AgentExecutionMode,
  AgentSession,
  AspectRatio,
  AssetItem,
  AssetRef,
  CanvasDocument,
  CanvasEdge,
  CanvasNode,
  LocalAgentInfo,
  MentionItem,
  ModelDescriptor,
  ModelModality,
  ProjectMetadata,
  ProviderConfig,
  StoryEntity,
  UsageAnalyticsSummary,
  UserSettingsConfig,
  WorkflowJob,
  WorkflowTemplate,
} from '@shared/types';
import type {
  SkillCatalogSourceInfo,
  SkillCategory,
  SkillCategoryMeta,
  SkillDetail,
  SkillExecutionBoundary,
  SkillFileManifestEntry,
  SkillInstallTargetInfo,
  SkillMediaType,
  SkillOrigin,
  SkillRecord,
} from '@shared/skill-catalog';
import { detectClientSurface, isBrowserDntEnabled } from '../tracking/tracert';

export interface SkillsCatalogResponse {
  skills: SkillRecord[];
  categories: SkillCategoryMeta[];
  source: SkillCatalogSourceInfo;
  hosts: SkillInstallTargetInfo[];
}

export interface InstallSkillsResponse {
  ok: boolean;
  host: string;
  skillsDirectory: string;
  installedSkills: string[];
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
    const msg =
      typeof parsed === 'object' && parsed !== null && 'error' in parsed
        ? String((parsed as { error: unknown }).error)
        : `HTTP ${res.status}`;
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

  async listProjects(): Promise<ProjectMetadata[]> {
    const data = await request<unknown>('/api/projects');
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

  getAssetFileUrl(projectId: string, relativePath: string): string {
    return `/api/projects/${encodeURIComponent(projectId)}/assets/file?path=${encodeURIComponent(relativePath)}`;
  },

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
      skillIds?: string[];
      attachments?: AssetRef[];
      selectedNodeIds?: string[];
      canvasId?: string;
    },
  ): Promise<{ session: AgentSession }> {
    return request(`/api/projects/${encodeURIComponent(projectId)}/agent/sessions/${encodeURIComponent(sessionId)}/messages`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async listSkills(opts?: {
    q?: string;
    category?: SkillCategory;
    mediaType?: SkillMediaType;
    boundary?: SkillExecutionBoundary;
    origin?: SkillOrigin;
    enabledOnly?: boolean;
    refresh?: boolean;
  }): Promise<SkillsCatalogResponse> {
    const params = new URLSearchParams();
    if (opts?.q) params.set('q', opts.q);
    if (opts?.category) params.set('category', opts.category);
    if (opts?.mediaType) params.set('mediaType', opts.mediaType);
    if (opts?.boundary) params.set('boundary', opts.boundary);
    if (opts?.origin) params.set('origin', opts.origin);
    if (opts?.enabledOnly) params.set('enabledOnly', 'true');
    if (opts?.refresh) params.set('refresh', 'true');
    const qs = params.toString();
    return request<SkillsCatalogResponse>(`/api/skills${qs ? `?${qs}` : ''}`);
  },

  async syncSkills(): Promise<SkillsCatalogResponse> {
    return request<SkillsCatalogResponse>('/api/skills/sync', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  async getSkillDetail(id: string, file?: string): Promise<SkillDetail> {
    const qs = file ? `?file=${encodeURIComponent(file)}` : '';
    const data = await request<unknown>(`/api/skills/${encodeURIComponent(id)}${qs}`);
    return unwrap<SkillDetail>(data, 'skill');
  },

  async getSkillFile(id: string, filePath: string): Promise<{ file: SkillFileManifestEntry; content: string }> {
    return request(`/api/skills/${encodeURIComponent(id)}/files?path=${encodeURIComponent(filePath)}`);
  },

  async setSkillEnabled(id: string, enabled: boolean): Promise<SkillRecord> {
    const data = await request<unknown>(`/api/skills/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ enabled }),
    });
    return unwrap<SkillRecord>(data, 'skill');
  },

  async installSkill(
    id: string,
    opts?: { host?: string; force?: boolean },
  ): Promise<InstallSkillsResponse> {
    return request<InstallSkillsResponse>(`/api/skills/${encodeURIComponent(id)}/install`, {
      method: 'POST',
      body: JSON.stringify(opts ?? {}),
    });
  },

  async installAllSkills(opts?: {
    skillIds?: string[];
    host?: string;
    force?: boolean;
  }): Promise<InstallSkillsResponse> {
    return request<InstallSkillsResponse>('/api/skills/install', {
      method: 'POST',
      body: JSON.stringify(opts ?? {}),
    });
  },

  async importCustomSkill(input: {
    sourceDir: string;
    id?: string;
    category?: SkillCategory;
    mediaType?: SkillMediaType;
    executionBoundary?: SkillExecutionBoundary;
    force?: boolean;
  }): Promise<SkillRecord> {
    const data = await request<unknown>('/api/skills/import', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return unwrap<SkillRecord>(data, 'skill');
  },

  async deleteCustomSkill(id: string): Promise<void> {
    await request(`/api/skills/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  async getMcpConfig(): Promise<McpConfigResponse> {
    return request<McpConfigResponse>('/api/mcp/config');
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
};
