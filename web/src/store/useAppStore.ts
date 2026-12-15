import { create } from 'zustand';
import { CURATED_MODELS, DEFAULT_MODEL_BY_MODALITY } from '@shared/model-presets';
import type {
  AccountStatus,
  AgentExecutionMode,
  AgentSession,
  AgentToolCall,
  AppEvent,
  AspectRatio,
  AssetItem,
  AssetRef,
  CanvasDocument,
  CanvasEdge,
  CanvasNode,
  CanvasNodeData,
  ConsistencyLock,
  LocalAgentInfo,
  MaterialPreset,
  MentionItem,
  ModelDescriptor,
  ModelModality,
  NodeType,
  ProjectMetadata,
  ProviderConfig,
  StoryEntity,
  UsageAnalyticsSummary,
  UserSettingsConfig,
  WorkflowJob,
  WorkflowTemplate,
} from '@shared/types';
import {
  SKILL_CATEGORY_CATALOG,
  type SkillCatalogSourceInfo,
  type SkillCategory,
  type SkillCategoryMeta,
  type SkillExecutionBoundary,
  type SkillInstallTargetInfo,
  type SkillMediaType,
  type SkillRecord,
} from '@shared/skill-catalog';
import { api, type HealthResponse, type InstallSkillsResponse, type McpConfigResponse } from '../api/client';
import { getTranslations, type Locale, type TranslationDict } from '../i18n';
import { buildSettingsPath, buildWorkspacePath, homeTabToPath, type HomeTab, type ViewMode } from '../router/paths';
import { navigateApp } from '../router/navigation';
import {
  initWebTracking,
  syncTrackingConsent,
  syncTrackingIdentity,
  syncTrackingLocale,
  trackUiClick,
} from '../tracking/tracert';
import { resolveThemeMode, type ThemeMode } from 'open-design-ui/dark-mode';
import type { CanvasInputMode, CanvasScrollbarMode } from '../utils/canvasInput';

export type { ThemeMode };
export type { HomeTab, ViewMode };
export type SettingsSection =
  | 'account'
  | 'usage'
  | 'providers'
  | 'defaults'
  | 'local'
  | 'mcp'
  | 'general'
  | 'appearance'
  | 'privacy'
  | 'help'
  | 'about';

export function normalizeSettingsSection(section?: string): SettingsSection {
  switch (section) {
    case 'account':
      return 'account';
    case 'usage':
    case 'subscription':
      return 'usage';
    case 'providers':
    case 'models':
      return 'providers';
    case 'defaults':
    case 'default-models':
      return 'defaults';
    case 'local':
    case 'agents':
      return 'local';
    case 'mcp':
    case 'plugins':
      return 'mcp';
    case 'general':
    case 'canvas':
    case 'notifications':
      return 'general';
    case 'appearance':
      return 'appearance';
    case 'privacy':
    case 'computer':
      return 'privacy';
    case 'help':
    case 'feedback':
      return 'help';
    case 'about':
      return 'about';
    default:
      return 'general';
  }
}

export interface CanvasHistorySnapshot {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
}
export type DrawerKind = 'nodes' | 'materials' | 'assets' | 'add' | 'tools' | null;
export type AgentDockMode = 'sidebar' | 'floating' | 'closed';
export type CanvasToolMode = 'select' | 'pan';
export type ModalState =
  | null
  | { kind: 'settings'; section?: string }
  | { kind: 'pricing' }
  | { kind: 'export' }
  | { kind: 'shortcuts' }
  | { kind: 'help' }
  | { kind: 'link-folder' };

export interface ToastItem {
  id: string;
  kind: 'info' | 'success' | 'warning' | 'error';
  message: string;
}

const STORAGE_THEME = 'opentv.theme';
const STORAGE_LOCALE = 'opentv.locale';
const STORAGE_PRESETS = 'opentv.userPresets';
const STORAGE_CANVAS_INPUT = 'opentv.canvasInputMode';
const STORAGE_CANVAS_SCROLLBARS = 'opentv.canvasScrollbarMode';

function readStoredTheme(): ThemeMode {
  try {
    const v = localStorage.getItem(STORAGE_THEME);
    if (v === 'light' || v === 'dark' || v === 'system') return v;
  } catch {
    // ignore
  }
  return 'dark';
}

function readStoredLocale(): Locale {
  try {
    const v = localStorage.getItem(STORAGE_LOCALE);
    if (v === 'en-US' || v === 'zh-CN') return v;
  } catch {
    // ignore
  }
  return 'zh-CN';
}

function readStoredPresets(): MaterialPreset[] {
  try {
    const raw = localStorage.getItem(STORAGE_PRESETS);
    if (raw) return JSON.parse(raw) as MaterialPreset[];
  } catch {
    // ignore
  }
  return [];
}

function readStoredCanvasInputMode(): CanvasInputMode {
  try {
    const v = localStorage.getItem(STORAGE_CANVAS_INPUT);
    if (v === 'auto' || v === 'trackpad' || v === 'mouse') return v;
  } catch {
    // ignore
  }
  return 'auto';
}

function readStoredCanvasScrollbarMode(): CanvasScrollbarMode {
  try {
    const v = localStorage.getItem(STORAGE_CANVAS_SCROLLBARS);
    if (v === 'auto' || v === 'always' || v === 'hidden') return v;
  } catch {
    // ignore
  }
  return 'auto';
}

function resolveTheme(theme: ThemeMode): 'dark' | 'light' {
  return resolveThemeMode(theme);
}

function applyThemeToDom(theme: ThemeMode) {
  const resolved = resolveTheme(theme);
  document.documentElement.setAttribute('data-theme', resolved);
  document.documentElement.style.colorScheme = resolved;
}

function canvasKey(projectId: string, canvasId: string): string {
  return `${projectId}:${canvasId}`;
}

function makeDefaultNodeData(nodeType: NodeType, locale: Locale, aspectRatio: AspectRatio): CanvasNodeData {
  const isZh = locale === 'zh-CN';
  const labels: Record<NodeType, string> = isZh
    ? {
        text: '文本节点',
        script: '剧本分镜',
        image: '图片节点',
        video: '视频节点',
        director: 'AI 导演台',
        editor: '视频剪辑器',
        audio: '音频配音',
      }
    : {
        text: 'Text Node',
        script: 'Script Shots',
        image: 'Image Node',
        video: 'Video Node',
        director: 'AI Director',
        editor: 'FFmpeg Editor',
        audio: 'Audio & TTS',
      };

  const base: CanvasNodeData = {
    label: labels[nodeType],
    nodeType,
    status: 'idle',
    aspectRatio,
    resolution: '720p',
  };

  if (nodeType === 'text' || nodeType === 'script' || nodeType === 'director') {
    base.model = DEFAULT_MODEL_BY_MODALITY.text;
  } else if (nodeType === 'image') {
    base.model = DEFAULT_MODEL_BY_MODALITY.image;
    base.mode = 'text-to-image';
  } else if (nodeType === 'video') {
    base.model = DEFAULT_MODEL_BY_MODALITY.video;
    base.mode = 'image-to-video';
    base.durationSec = 5;
    base.generateAudio = false;
  } else if (nodeType === 'audio') {
    base.model = DEFAULT_MODEL_BY_MODALITY.audio;
    base.mode = 'text-to-speech';
  }
  return base;
}

let saveCanvasTimer: number | null = null;
let bootstrapPromise: Promise<void> | null = null;
let workspaceNavSeq = 0;

export interface AppState {
  theme: ThemeMode;
  locale: Locale;
  bootstrapped: boolean;
  projectsLoaded: boolean;
  health: HealthResponse | null;
  route: 'home' | 'workspace' | 'settings';
  returnRoute: 'home' | 'workspace';
  settingsSection: SettingsSection;
  homeTab: HomeTab;
  userSettings: UserSettingsConfig;

  projects: ProjectMetadata[];
  openProjectIds: string[];
  activeProjectId: string | null;
  activeCanvasId: string | null;
  canvases: Record<string, CanvasDocument>;
  selectedNodeId: string | null;
  selectedNodeIds: string[];

  projectAssets: Record<string, AssetItem[]>;
  allAssets: AssetItem[];
  userPresets: MaterialPreset[];

  providers: ProviderConfig[];
  models: ModelDescriptor[];
  accountStatus: AccountStatus | null;
  localAgents: LocalAgentInfo[];
  sessions: Record<string, AgentSession[]>;
  activeSessionId: Record<string, string>;
  jobs: WorkflowJob[];
  mcpConfig: McpConfigResponse | null;
  skills: SkillRecord[];
  skillsLoaded: boolean;
  skillCategories: SkillCategoryMeta[];
  skillSource: SkillCatalogSourceInfo | null;
  skillInstallTargets: SkillInstallTargetInfo[];
  pendingSkillIds: string[];
  templates: WorkflowTemplate[];
  usageAnalytics: UsageAnalyticsSummary | null;

  historyPast: Record<string, CanvasHistorySnapshot[]>;
  historyFuture: Record<string, CanvasHistorySnapshot[]>;
  canUndo: boolean;
  canRedo: boolean;

  activeDrawer: DrawerKind;
  viewMode: ViewMode;
  agentDock: AgentDockMode;
  canvasToolMode: CanvasToolMode;
  canvasInputMode: CanvasInputMode;
  canvasScrollbarMode: CanvasScrollbarMode;
  syncState: 'synced' | 'syncing' | 'error';
  modal: ModalState;
  toasts: ToastItem[];

  defaultAspectRatio: AspectRatio;
  defaultResolution: '720p' | '1080p';
  announcementDismissed: boolean;

  // Actions
  bootstrap: () => Promise<void>;
  setTheme: (theme: ThemeMode) => void;
  toggleTheme: () => void;
  setLocale: (locale: Locale) => void;
  setDefaultAspectRatio: (ratio: AspectRatio) => void;
  setDefaultResolution: (res: '720p' | '1080p') => void;
  dismissAnnouncement: () => void;

  setHomeTab: (tab: HomeTab) => void;
  goHome: () => void;
  syncHomeRoute: (tab: HomeTab) => void;
  syncWorkspaceView: (mode: ViewMode) => void;
  syncSettingsRoute: (section?: string) => void;

  refreshProjects: () => Promise<void>;
  openProject: (
    projectId: string,
    canvasId?: string,
  ) => Promise<{
    ok: boolean;
    stale?: boolean;
    project?: ProjectMetadata;
    canvasId?: string;
    error?: string;
  }>;
  closeProjectTab: (projectId: string) => {
    wasActive: boolean;
    nextProjectId: string | null;
    nextCanvasId: string | null;
  };
  createProject: (input: {
    name: string;
    kind?: ProjectMetadata['kind'];
    aspectRatio?: AspectRatio;
    description?: string;
    initialPrompt?: string;
    launchAgent?: boolean;
    agentId?: string;
    modelId?: string;
    skillIds?: string[];
  }) => Promise<ProjectMetadata>;
  updateProject: (
    projectId: string,
    patch: Partial<Pick<ProjectMetadata, 'name' | 'description' | 'aspectRatio' | 'activeCanvasId' | 'tags'>>,
  ) => Promise<void>;
  deleteProject: (projectId: string) => Promise<boolean>;
  linkLocalFolder: (rootDir: string, name?: string) => Promise<ProjectMetadata>;
  importProjectZip: (file: File) => Promise<ProjectMetadata>;

  openCanvas: (
    projectId: string,
    canvasId: string,
  ) => Promise<{ ok: boolean; stale?: boolean; canvas?: CanvasDocument; error?: string }>;
  createCanvas: (projectId: string, name?: string) => Promise<CanvasDocument | undefined>;
  deleteCanvas: (projectId: string, canvasId: string) => Promise<string | null>;
  getActiveCanvas: () => CanvasDocument | undefined;
  getActiveProject: () => ProjectMetadata | undefined;

  setNodes: (nodes: CanvasNode[], persist?: boolean, recordHistory?: boolean) => void;
  setEdges: (edges: CanvasEdge[], persist?: boolean, recordHistory?: boolean) => void;
  addNode: (
    nodeType: NodeType,
    opts?: {
      position?: { x: number; y: number };
      data?: Partial<CanvasNodeData>;
      connectFromId?: string;
    },
  ) => CanvasNode | undefined;
  updateNode: (nodeId: string, dataPatch: Partial<CanvasNodeData>, persist?: boolean) => void;
  deleteNode: (nodeId: string) => void;
  duplicateNode: (nodeId: string) => CanvasNode | undefined;
  branchNode: (nodeId: string) => CanvasNode | undefined;
  connectNodes: (source: string, target: string, sourceHandle?: string | null, targetHandle?: string | null) => void;
  selectNode: (nodeId: string | null) => void;
  setSelectedNodeIds: (ids: string[]) => void;
  saveActiveCanvas: () => Promise<void>;

  pushHistorySnapshot: () => void;
  undo: () => void;
  redo: () => void;

  runNode: (nodeId: string, overrides?: Record<string, unknown>) => Promise<void>;
  runWorkflow: (nodeIds?: string[]) => Promise<void>;
  cancelJob: (jobId: string) => Promise<void>;
  selectNodeTake: (nodeId: string, index: number) => Promise<void>;
  extractEntities: (opts: { text: string; createCharacterNodes?: boolean }) => Promise<StoryEntity[]>;
  updateCanvasConsistencyLock: (patch: Partial<ConsistencyLock>) => Promise<void>;
  stitchCanvas: (opts?: {
    nodeId?: string;
    clipPaths?: string[];
    audioPaths?: string[];
    aspectRatio?: AspectRatio;
    outputName?: string;
    subtitles?: Array<{ startSec: number; endSec: number; text: string }>;
    generateSrt?: boolean;
    burnSubtitles?: boolean;
  }) => Promise<AssetItem | undefined>;

  refreshTemplates: () => Promise<void>;
  saveTemplate: (input: {
    name: string;
    description?: string;
    category?: WorkflowTemplate['category'];
    tags?: string[];
  }) => Promise<WorkflowTemplate | undefined>;
  deleteTemplate: (templateId: string) => Promise<void>;
  createProjectFromTemplate: (templateId: string, name?: string) => Promise<ProjectMetadata>;
  createCanvasFromTemplate: (templateId: string, name?: string) => Promise<CanvasDocument | undefined>;
  refreshUsageAnalytics: () => Promise<void>;

  refreshProjectAssets: (projectId: string) => Promise<void>;
  refreshAllAssets: () => Promise<void>;
  uploadAsset: (
    projectId: string,
    file: File,
    opts?: { category?: AssetRef['category']; role?: AssetRef['role'] },
  ) => Promise<AssetItem>;

  addUserPreset: (preset: Omit<MaterialPreset, 'id' | 'source'>) => void;
  deleteUserPreset: (id: string) => void;

  refreshProviders: () => Promise<void>;
  saveProvider: (provider: ProviderConfig) => Promise<void>;
  deleteProvider: (providerId: string) => Promise<void>;
  testProvider: (providerId: string) => Promise<{ ok: boolean; message?: string; modelCount?: number; latencyMs?: number }>;
  refreshModels: (opts?: { modality?: ModelDescriptor['modality']; providerId?: string; q?: string; refresh?: boolean }) => Promise<void>;
  refreshAccount: (refresh?: boolean) => Promise<void>;
  loginOpenDesign: () => Promise<void>;
  logoutOpenDesign: () => Promise<void>;
  refreshAgents: (refresh?: boolean) => Promise<void>;
  addCustomAgent: (agent: LocalAgentInfo) => Promise<void>;
  deleteCustomAgent: (agentId: string) => Promise<void>;
  refreshMcpConfig: () => Promise<void>;
  refreshSkills: (refresh?: boolean) => Promise<void>;
  syncSkills: () => Promise<boolean>;
  toggleSkillEnabled: (id: string, enabled: boolean) => Promise<void>;
  installSkill: (id: string, host?: string, force?: boolean) => Promise<InstallSkillsResponse>;
  installAllSkills: (host?: string, force?: boolean) => Promise<InstallSkillsResponse>;
  importCustomSkill: (input: {
    sourceDir: string;
    id?: string;
    category?: SkillCategory;
    mediaType?: SkillMediaType;
    executionBoundary?: SkillExecutionBoundary;
    force?: boolean;
  }) => Promise<SkillRecord>;
  deleteCustomSkill: (id: string) => Promise<void>;
  mountSkillForComposer: (
    skillId: string,
    source: 'marketplace' | 'home_slash' | 'agent_slash',
  ) => void;
  unmountSkillForComposer: (skillId: string) => void;
  clearPendingSkills: () => void;
  trackSkillMarketplaceAction: (
    element: 'filter_category' | 'view_detail',
    props?: Record<string, unknown>,
  ) => void;
  refreshSettings: () => Promise<void>;
  updateUserSettings: (patch: Partial<UserSettingsConfig>) => Promise<void>;
  setDefaultModel: (modality: ModelModality, modelId: string) => Promise<void>;
  setDefaultAgent: (agentId: string, modelId?: string) => Promise<void>;
  addCustomAgentModel: (agentId: string, modelId: string) => Promise<void>;
  openSettings: (section?: string) => void;
  setSettingsSection: (section: SettingsSection) => void;
  closeSettings: () => void;

  loadSessions: (projectId: string) => Promise<void>;
  createSession: (
    projectId: string,
    opts?: { title?: string; agentId?: string; modelId?: string; mode?: AgentExecutionMode },
  ) => Promise<AgentSession>;
  setActiveSession: (projectId: string, sessionId: string) => void;
  sendAgentMessage: (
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
    },
  ) => Promise<void>;

  setActiveDrawer: (drawer: DrawerKind) => void;
  toggleDrawer: (drawer: Exclude<DrawerKind, null>) => void;
  setViewMode: (mode: ViewMode) => void;
  setAgentDock: (dock: AgentDockMode) => void;
  setCanvasToolMode: (mode: CanvasToolMode) => void;
  setCanvasInputMode: (mode: CanvasInputMode) => void;
  setCanvasScrollbarMode: (mode: CanvasScrollbarMode) => void;
  openModal: (kind: NonNullable<ModalState>['kind'], section?: string) => void;
  closeModal: () => void;

  pushToast: (message: string, kind?: ToastItem['kind']) => void;
  dismissToast: (id: string) => void;

  handleAppEvent: (event: AppEvent) => void;
}

const initialTheme = readStoredTheme();
applyThemeToDom(initialTheme);

export const useAppStore = create<AppState>((set, get) => ({
  theme: initialTheme,
  locale: readStoredLocale(),
  bootstrapped: false,
  projectsLoaded: false,
  health: null,
  route: 'home',
  returnRoute: 'home',
  settingsSection: 'general',
  homeTab: 'home',
  userSettings: {
    defaultAgent: { agentId: 'builtin' },
    defaultModels: {
      text: DEFAULT_MODEL_BY_MODALITY.text,
      image: DEFAULT_MODEL_BY_MODALITY.image,
      video: DEFAULT_MODEL_BY_MODALITY.video,
      audio: DEFAULT_MODEL_BY_MODALITY.audio,
    },
    followUpBehavior: 'steer',
    autoGenerateMultimodal: true,
    telemetryEnabled: true,
    defaultAspectRatio: '9:16',
    defaultResolution: '720p',
    customAgentModels: {},
  },

  projects: [],
  openProjectIds: [],
  activeProjectId: null,
  activeCanvasId: null,
  canvases: {},
  selectedNodeId: null,
  selectedNodeIds: [],

  projectAssets: {},
  allAssets: [],
  userPresets: readStoredPresets(),

  providers: [],
  models: CURATED_MODELS,
  accountStatus: null,
  localAgents: [],
  sessions: {},
  activeSessionId: {},
  jobs: [],
  mcpConfig: null,
  skills: [],
  skillsLoaded: false,
  skillCategories: [...SKILL_CATEGORY_CATALOG],
  skillSource: null,
  skillInstallTargets: [],
  pendingSkillIds: [],
  templates: [],
  usageAnalytics: null,

  historyPast: {},
  historyFuture: {},
  canUndo: false,
  canRedo: false,

  activeDrawer: null,
  viewMode: 'canvas',
  agentDock: 'sidebar',
  canvasToolMode: 'select',
  canvasInputMode: readStoredCanvasInputMode(),
  canvasScrollbarMode: readStoredCanvasScrollbarMode(),
  syncState: 'synced',
  modal: null,
  toasts: [],

  defaultAspectRatio: '9:16',
  defaultResolution: '720p',
  announcementDismissed: false,

  bootstrap: async () => {
    if (bootstrapPromise) return bootstrapPromise;

    const run = (async () => {
      const fastPromise = Promise.allSettled([
        api.listProjects(),
        api.getHealth(),
        api.getAccountStatus(),
        api.getSettings(),
        api.listProviders(),
      ]).then(([projectsR, healthR, accountR, settingsR, providersR]) => {
        set((state) => {
          const nextSettings = settingsR.status === 'fulfilled' ? settingsR.value : state.userSettings;
          return {
            projectsLoaded: true,
            projects: projectsR.status === 'fulfilled' ? projectsR.value : state.projects,
            health: healthR.status === 'fulfilled' ? healthR.value : state.health,
            accountStatus: accountR.status === 'fulfilled' ? accountR.value : state.accountStatus,
            providers: providersR.status === 'fulfilled' ? providersR.value : state.providers,
            userSettings: nextSettings,
            defaultAspectRatio: nextSettings.defaultAspectRatio ?? state.defaultAspectRatio,
            defaultResolution: nextSettings.defaultResolution ?? state.defaultResolution,
          };
        });
        const currentState = get();
        void initWebTracking({
          telemetryEnabled:
            settingsR.status === 'fulfilled'
              ? Boolean(settingsR.value.telemetryEnabled)
              : false,
          locale: currentState.locale,
          account: currentState.accountStatus,
        });
      });

      const slowPromises = [
        api.listModels().then((models) => {
          if (Array.isArray(models) && models.length > 0) {
            set({ models });
          }
        }).catch(() => undefined),
        api.listLocalAgents().then((localAgents) => {
          set({ localAgents });
        }).catch(() => undefined),
        api.getMcpConfig().then((mcpConfig) => {
          set({ mcpConfig });
        }).catch(() => undefined),
        api.listSkills().then((res) => {
          set({
            skills: res.skills,
            skillsLoaded: true,
            skillCategories: res.categories,
            skillSource: res.source,
            skillInstallTargets: res.hosts,
          });
        }).catch(() => set({ skillsLoaded: true })),
        api.listJobs().then((jobs) => {
          set({ jobs });
        }).catch(() => undefined),
        api.listTemplates().then((templates) => {
          set({ templates });
        }).catch(() => undefined),
      ];

      await Promise.allSettled([fastPromise, ...slowPromises]);
      set({ bootstrapped: true, projectsLoaded: true });
    })().finally(() => {
      if (bootstrapPromise === run) {
        bootstrapPromise = null;
      }
    });

    bootstrapPromise = run;
    return run;
  },

  setTheme: (theme) => {
    applyThemeToDom(theme);
    try {
      localStorage.setItem(STORAGE_THEME, theme);
    } catch {
      // ignore
    }
    set({ theme });
  },

  toggleTheme: () => {
    const resolved = resolveTheme(get().theme);
    get().setTheme(resolved === 'dark' ? 'light' : 'dark');
  },

  setLocale: (locale) => {
    try {
      localStorage.setItem(STORAGE_LOCALE, locale);
    } catch {
      // ignore
    }
    document.documentElement.lang = locale;
    set({ locale });
    syncTrackingLocale(locale);
  },

  setDefaultAspectRatio: (defaultAspectRatio) => set({ defaultAspectRatio }),
  setDefaultResolution: (defaultResolution) => set({ defaultResolution }),
  dismissAnnouncement: () => set({ announcementDismissed: true }),

  setHomeTab: (homeTab) => {
    workspaceNavSeq += 1;
    set({ route: 'home', homeTab });
    if (homeTab === 'assets') {
      void get().refreshAllAssets();
    } else if (homeTab === 'skills') {
      void get().refreshSkills();
    } else if (homeTab === 'mcp' || homeTab === 'plugins') {
      void get().refreshAgents();
      void get().refreshMcpConfig();
      if (homeTab === 'plugins') {
        void get().refreshSkills();
      }
    } else if (homeTab === 'usage') {
      void get().refreshUsageAnalytics();
    } else if (homeTab === 'featured') {
      void get().refreshTemplates();
    }
  },

  goHome: () => {
    workspaceNavSeq += 1;
    set({ route: 'home', homeTab: 'home', activeProjectId: null });
  },

  syncHomeRoute: (homeTab) => {
    workspaceNavSeq += 1;
    const state = get();
    if (state.route === 'home' && state.homeTab === homeTab && state.activeProjectId === null) {
      return;
    }
    set({ route: 'home', homeTab, activeProjectId: null });
  },

  syncWorkspaceView: (viewMode) => {
    workspaceNavSeq += 1;
    const state = get();
    if (state.route === 'workspace' && state.viewMode === viewMode) {
      return;
    }
    set({ route: 'workspace', viewMode });
  },

  refreshProjects: async () => {
    try {
      const projects = await api.listProjects();
      set({ projects, projectsLoaded: true });
    } catch (err) {
      set({ projectsLoaded: true });
      get().pushToast(err instanceof Error ? err.message : 'Failed to load projects', 'error');
    }
  },

  openProject: async (projectId, canvasId) => {
    const navSeq = ++workspaceNavSeq;
    set({ syncState: 'syncing' });
    try {
      const { project, canvases, activeCanvas } = await api.getProject(projectId);
      if (navSeq !== workspaceNavSeq) {
        return { ok: false, stale: true };
      }

      const fallbackCanvasId =
        project.activeCanvasId ?? canvases?.[0]?.id ?? project.canvases?.[0]?.id ?? 'canvas-1';
      let targetCanvasId = canvasId ?? fallbackCanvasId;

      const canvasMap = { ...get().canvases };
      if (canvases) {
        for (const c of canvases) {
          canvasMap[canvasKey(projectId, c.id)] = c;
        }
      }
      if (activeCanvas) {
        canvasMap[canvasKey(projectId, activeCanvas.id)] = activeCanvas;
      }

      if (!canvasMap[canvasKey(projectId, targetCanvasId)]) {
        try {
          const loaded = await api.getCanvas(projectId, targetCanvasId);
          canvasMap[canvasKey(projectId, targetCanvasId)] = loaded;
        } catch {
          if (canvasId && targetCanvasId !== fallbackCanvasId) {
            targetCanvasId = fallbackCanvasId;
            if (!canvasMap[canvasKey(projectId, targetCanvasId)]) {
              try {
                const fallbackLoaded = await api.getCanvas(projectId, targetCanvasId);
                canvasMap[canvasKey(projectId, targetCanvasId)] = fallbackLoaded;
              } catch {
                // fallback if canvas needs creation
              }
            }
          }
        }
      }

      if (navSeq !== workspaceNavSeq) {
        return { ok: false, stale: true };
      }

      set((state) => {
        const key = canvasKey(projectId, targetCanvasId);
        return {
          route: 'workspace',
          projects: state.projects.some((p) => p.id === project.id)
            ? state.projects.map((p) => (p.id === project.id ? project : p))
            : [project, ...state.projects],
          openProjectIds: state.openProjectIds.includes(projectId)
            ? state.openProjectIds
            : [...state.openProjectIds, projectId],
          activeProjectId: projectId,
          activeCanvasId: targetCanvasId,
          canvases: canvasMap,
          selectedNodeId: null,
          selectedNodeIds: [],
          syncState: 'synced',
          canUndo: (state.historyPast[key]?.length ?? 0) > 0,
          canRedo: (state.historyFuture[key]?.length ?? 0) > 0,
        };
      });

      void get().refreshProjectAssets(projectId);
      void get().loadSessions(projectId);
      return { ok: true, project, canvasId: targetCanvasId };
    } catch (err) {
      if (navSeq !== workspaceNavSeq) {
        return { ok: false, stale: true };
      }
      const message = err instanceof Error ? err.message : 'Failed to open project';
      set({ syncState: 'error' });
      get().pushToast(message, 'error');
      return { ok: false, error: message };
    }
  },

  closeProjectTab: (projectId) => {
    const state = get();
    const nextOpen = state.openProjectIds.filter((id) => id !== projectId);
    const wasActive = state.route === 'workspace' && state.activeProjectId === projectId;
    if (state.activeProjectId !== projectId) {
      set({ openProjectIds: nextOpen });
      return { wasActive: false, nextProjectId: state.activeProjectId, nextCanvasId: state.activeCanvasId };
    }
    workspaceNavSeq += 1;
    const nextActive = nextOpen[nextOpen.length - 1] ?? null;
    if (!nextActive) {
      set({
        openProjectIds: nextOpen,
        activeProjectId: null,
        activeCanvasId: null,
        selectedNodeId: null,
        selectedNodeIds: [],
        canUndo: false,
        canRedo: false,
        route: 'home',
      });
      return { wasActive, nextProjectId: null, nextCanvasId: null };
    }
    const nextProj = state.projects.find((p) => p.id === nextActive);
    const nextCanvasId = nextProj?.activeCanvasId ?? nextProj?.canvases?.[0]?.id ?? null;
    const nextKey = nextCanvasId ? canvasKey(nextActive, nextCanvasId) : null;
    set({
      openProjectIds: nextOpen,
      activeProjectId: nextActive,
      activeCanvasId: nextCanvasId,
      selectedNodeId: null,
      selectedNodeIds: [],
      canUndo: nextKey ? (state.historyPast[nextKey]?.length ?? 0) > 0 : false,
      canRedo: nextKey ? (state.historyFuture[nextKey]?.length ?? 0) > 0 : false,
    });
    return { wasActive, nextProjectId: nextActive, nextCanvasId };
  },

  createProject: async (input) => {
    workspaceNavSeq += 1;
    trackUiClick('project_create', 'create_blank', {
      project_kind: input.kind ?? 'short-drama',
      aspect_ratio: input.aspectRatio ?? get().defaultAspectRatio,
      has_initial_prompt: Boolean(input.initialPrompt?.trim()),
    });
    const { project, canvas } = await api.createProject({
      name: input.name,
      kind: input.kind ?? 'short-drama',
      aspectRatio: input.aspectRatio ?? get().defaultAspectRatio,
      description: input.description,
      initialPrompt: input.initialPrompt,
    });

    const targetCanvasId = canvas?.id ?? project.activeCanvasId ?? project.canvases?.[0]?.id ?? 'canvas-1';

    set((state) => ({
      projects: [project, ...state.projects.filter((p) => p.id !== project.id)],
      openProjectIds: state.openProjectIds.includes(project.id)
        ? state.openProjectIds
        : [...state.openProjectIds, project.id],
      activeProjectId: project.id,
      activeCanvasId: targetCanvasId,
      canvases: canvas
        ? { ...state.canvases, [canvasKey(project.id, canvas.id)]: canvas }
        : state.canvases,
      route: 'workspace',
      selectedNodeId: null,
      selectedNodeIds: [],
      syncState: 'synced',
    }));

    if (!canvas) {
      await get().openCanvas(project.id, targetCanvasId);
    }

    void get().refreshProjectAssets(project.id);
    await get().loadSessions(project.id);

    if (input.launchAgent && input.initialPrompt?.trim()) {
      set({ agentDock: 'sidebar' });
      const sessions = get().sessions[project.id] ?? [];
      const session =
        sessions[0] ??
        (await get().createSession(project.id, {
          agentId: input.agentId,
          modelId: input.modelId,
        }));
      void get().sendAgentMessage(project.id, session.id, {
        content: input.initialPrompt.trim(),
        agentId: input.agentId,
        modelId: input.modelId,
        mode: 'auto',
        ...(input.skillIds?.length ? { skillIds: input.skillIds } : {}),
      });
    }

    return project;
  },

  updateProject: async (projectId, patch) => {
    set({ syncState: 'syncing' });
    try {
      const updated = await api.updateProject(projectId, patch);
      set((state) => ({
        projects: state.projects.map((p) => (p.id === projectId ? updated : p)),
        syncState: 'synced',
      }));
    } catch (err) {
      set({ syncState: 'error' });
      get().pushToast(err instanceof Error ? err.message : 'Failed to update project', 'error');
    }
  },

  deleteProject: async (projectId) => {
    try {
      await api.deleteProject(projectId);
      set((state) => ({
        projects: state.projects.filter((p) => p.id !== projectId),
        openProjectIds: state.openProjectIds.filter((id) => id !== projectId),
        activeProjectId: state.activeProjectId === projectId ? null : state.activeProjectId,
        route: state.activeProjectId === projectId ? 'home' : state.route,
      }));
      return true;
    } catch (err) {
      get().pushToast(err instanceof Error ? err.message : 'Failed to delete project', 'error');
      return false;
    }
  },

  linkLocalFolder: async (rootDir, name) => {
    workspaceNavSeq += 1;
    const { project, canvas } = await api.linkLocalFolder(rootDir, name);
    const targetCanvasId = canvas?.id ?? project.activeCanvasId ?? project.canvases?.[0]?.id ?? 'canvas-1';
    set((state) => ({
      projects: [project, ...state.projects.filter((p) => p.id !== project.id)],
      openProjectIds: state.openProjectIds.includes(project.id)
        ? state.openProjectIds
        : [...state.openProjectIds, project.id],
      activeProjectId: project.id,
      activeCanvasId: targetCanvasId,
      canvases: canvas
        ? { ...state.canvases, [canvasKey(project.id, canvas.id)]: canvas }
        : state.canvases,
      route: 'workspace',
    }));
    void get().refreshProjectAssets(project.id);
    void get().loadSessions(project.id);
    return project;
  },

  importProjectZip: async (file) => {
    const { project } = await api.importProjectZip(file);
    await get().refreshProjects();
    await get().openProject(project.id);
    return project;
  },

  openCanvas: async (projectId, canvasId) => {
    const navSeq = ++workspaceNavSeq;
    set({ syncState: 'syncing' });
    try {
      const canvas = await api.getCanvas(projectId, canvasId);
      if (navSeq !== workspaceNavSeq) {
        return { ok: false, stale: true };
      }
      set((state) => {
        const key = canvasKey(projectId, canvasId);
        return {
          route: 'workspace',
          activeProjectId: projectId,
          activeCanvasId: canvasId,
          canvases: { ...state.canvases, [key]: canvas },
          selectedNodeId: null,
          selectedNodeIds: [],
          syncState: 'synced',
          canUndo: (state.historyPast[key]?.length ?? 0) > 0,
          canRedo: (state.historyFuture[key]?.length ?? 0) > 0,
        };
      });
      void api.updateProject(projectId, { activeCanvasId: canvasId }).catch(() => {});
      return { ok: true, canvas };
    } catch (err) {
      if (navSeq !== workspaceNavSeq) {
        return { ok: false, stale: true };
      }
      const message = err instanceof Error ? err.message : 'Failed to open canvas';
      set({ syncState: 'error' });
      get().pushToast(message, 'error');
      return { ok: false, error: message };
    }
  },

  createCanvas: async (projectId, name) => {
    workspaceNavSeq += 1;
    try {
      const canvas = await api.createCanvas(projectId, name);
      const { project } = await api.getProject(projectId);
      set((state) => ({
        projects: state.projects.map((p) => (p.id === projectId ? project : p)),
        activeCanvasId: canvas.id,
        canvases: { ...state.canvases, [canvasKey(projectId, canvas.id)]: canvas },
        selectedNodeId: null,
        selectedNodeIds: [],
      }));
      return canvas;
    } catch (err) {
      get().pushToast(err instanceof Error ? err.message : 'Failed to create canvas', 'error');
      return undefined;
    }
  },

  deleteCanvas: async (projectId, canvasId) => {
    try {
      await api.deleteCanvas(projectId, canvasId);
      const { project } = await api.getProject(projectId);
      const nextCid = project.activeCanvasId ?? project.canvases?.[0]?.id ?? null;
      set((state) => {
        const nextMap = { ...state.canvases };
        delete nextMap[canvasKey(projectId, canvasId)];
        return {
          projects: state.projects.map((p) => (p.id === projectId ? project : p)),
          canvases: nextMap,
          activeCanvasId: state.activeCanvasId === canvasId ? nextCid : state.activeCanvasId,
        };
      });
      if (nextCid && get().activeCanvasId === nextCid) {
        await get().openCanvas(projectId, nextCid);
      }
      return nextCid;
    } catch (err) {
      get().pushToast(err instanceof Error ? err.message : 'Failed to delete canvas', 'error');
      return null;
    }
  },

  getActiveCanvas: () => {
    const { activeProjectId, activeCanvasId, canvases } = get();
    if (!activeProjectId || !activeCanvasId) return undefined;
    return canvases[canvasKey(activeProjectId, activeCanvasId)];
  },

  getActiveProject: () => {
    const { activeProjectId, projects } = get();
    if (!activeProjectId) return undefined;
    return projects.find((p) => p.id === activeProjectId);
  },

  pushHistorySnapshot: () => {
    const { activeProjectId, activeCanvasId, canvases, historyPast } = get();
    if (!activeProjectId || !activeCanvasId) return;
    const key = canvasKey(activeProjectId, activeCanvasId);
    const current = canvases[key];
    if (!current) return;
    const snap: CanvasHistorySnapshot = structuredClone({
      nodes: current.nodes,
      edges: current.edges,
    });
    const nextPast = [...(historyPast[key] ?? []), snap].slice(-50);
    set((state) => ({
      historyPast: { ...state.historyPast, [key]: nextPast },
      historyFuture: { ...state.historyFuture, [key]: [] },
      canUndo: nextPast.length > 0,
      canRedo: false,
    }));
  },

  undo: () => {
    const { activeProjectId, activeCanvasId, canvases, historyPast, historyFuture } = get();
    if (!activeProjectId || !activeCanvasId) return;
    const key = canvasKey(activeProjectId, activeCanvasId);
    const current = canvases[key];
    const past = historyPast[key] ?? [];
    if (!current || past.length === 0) return;

    const prev = past[past.length - 1];
    const nextPast = past.slice(0, -1);
    const currentSnap: CanvasHistorySnapshot = structuredClone({
      nodes: current.nodes,
      edges: current.edges,
    });
    const nextFuture = [currentSnap, ...(historyFuture[key] ?? [])].slice(0, 50);

    const restoredNodes = structuredClone(prev.nodes);
    const validIds = new Set(restoredNodes.map((n) => n.id));

    set((state) => {
      const nextSelected = state.selectedNodeIds.filter((id) => validIds.has(id));
      return {
        canvases: {
          ...state.canvases,
          [key]: {
            ...current,
            nodes: restoredNodes,
            edges: structuredClone(prev.edges),
            updatedAt: new Date().toISOString(),
          },
        },
        historyPast: { ...state.historyPast, [key]: nextPast },
        historyFuture: { ...state.historyFuture, [key]: nextFuture },
        canUndo: nextPast.length > 0,
        canRedo: nextFuture.length > 0,
        selectedNodeIds: nextSelected,
        selectedNodeId: nextSelected[0] ?? null,
      };
    });
    void get().saveActiveCanvas();
  },

  redo: () => {
    const { activeProjectId, activeCanvasId, canvases, historyPast, historyFuture } = get();
    if (!activeProjectId || !activeCanvasId) return;
    const key = canvasKey(activeProjectId, activeCanvasId);
    const current = canvases[key];
    const future = historyFuture[key] ?? [];
    if (!current || future.length === 0) return;

    const next = future[0];
    const nextFuture = future.slice(1);
    const currentSnap: CanvasHistorySnapshot = structuredClone({
      nodes: current.nodes,
      edges: current.edges,
    });
    const nextPast = [...(historyPast[key] ?? []), currentSnap].slice(-50);

    const restoredNodes = structuredClone(next.nodes);
    const validIds = new Set(restoredNodes.map((n) => n.id));

    set((state) => {
      const nextSelected = state.selectedNodeIds.filter((id) => validIds.has(id));
      return {
        canvases: {
          ...state.canvases,
          [key]: {
            ...current,
            nodes: restoredNodes,
            edges: structuredClone(next.edges),
            updatedAt: new Date().toISOString(),
          },
        },
        historyPast: { ...state.historyPast, [key]: nextPast },
        historyFuture: { ...state.historyFuture, [key]: nextFuture },
        canUndo: nextPast.length > 0,
        canRedo: nextFuture.length > 0,
        selectedNodeIds: nextSelected,
        selectedNodeId: nextSelected[0] ?? null,
      };
    });
    void get().saveActiveCanvas();
  },

  setNodes: (nodes, persist = true, recordHistory = false) => {
    const { activeProjectId, activeCanvasId, canvases } = get();
    if (!activeProjectId || !activeCanvasId) return;
    const key = canvasKey(activeProjectId, activeCanvasId);
    const current = canvases[key];
    if (!current) return;
    if (recordHistory) get().pushHistorySnapshot();
    const validIds = new Set(nodes.map((n) => n.id));
    set((state) => {
      const nextSelected = state.selectedNodeIds.filter((id) => validIds.has(id));
      return {
        canvases: {
          ...state.canvases,
          [key]: { ...current, nodes, updatedAt: new Date().toISOString() },
        },
        selectedNodeIds: nextSelected,
        selectedNodeId: nextSelected[0] ?? null,
      };
    });
    if (persist) void get().saveActiveCanvas();
  },

  setEdges: (edges, persist = true, recordHistory = false) => {
    const { activeProjectId, activeCanvasId, canvases } = get();
    if (!activeProjectId || !activeCanvasId) return;
    const key = canvasKey(activeProjectId, activeCanvasId);
    const current = canvases[key];
    if (!current) return;
    if (recordHistory) get().pushHistorySnapshot();
    set({
      canvases: {
        ...canvases,
        [key]: { ...current, edges, updatedAt: new Date().toISOString() },
      },
    });
    if (persist) void get().saveActiveCanvas();
  },

  addNode: (nodeType, opts) => {
    const { activeProjectId, activeCanvasId, canvases, locale, defaultAspectRatio } = get();
    if (!activeProjectId || !activeCanvasId) return undefined;
    const key = canvasKey(activeProjectId, activeCanvasId);
    const current = canvases[key];
    if (!current) return undefined;

    get().pushHistorySnapshot();
    const project = get().getActiveProject();
    const id = `node-${nodeType}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const count = current.nodes.length;
    const position = opts?.position ?? {
      x: 160 + (count % 4) * 320,
      y: 120 + Math.floor(count / 4) * 260,
    };
    const defaults = makeDefaultNodeData(nodeType, locale, project?.aspectRatio ?? defaultAspectRatio);
    const newNode: CanvasNode = {
      id,
      type: nodeType,
      position,
      data: {
        ...defaults,
        ...(opts?.data ?? {}),
        nodeType,
      },
    };

    const nextEdges = [...current.edges];
    if (opts?.connectFromId) {
      nextEdges.push({
        id: `edge-${opts.connectFromId}-${id}`,
        source: opts.connectFromId,
        target: id,
      });
    }

    set((state) => ({
      canvases: {
        ...state.canvases,
        [key]: {
          ...current,
          nodes: [...current.nodes, newNode],
          edges: nextEdges,
          updatedAt: new Date().toISOString(),
        },
      },
      selectedNodeId: id,
      selectedNodeIds: [id],
    }));
    void get().saveActiveCanvas();
    return newNode;
  },

  updateNode: (nodeId, dataPatch, persist = true) => {
    const { activeProjectId, activeCanvasId, canvases } = get();
    if (!activeProjectId || !activeCanvasId) return;
    const key = canvasKey(activeProjectId, activeCanvasId);
    const current = canvases[key];
    if (!current) return;

    const nextNodes = current.nodes.map((n) =>
      n.id === nodeId ? { ...n, data: { ...n.data, ...dataPatch } } : n,
    );
    set({
      canvases: {
        ...canvases,
        [key]: { ...current, nodes: nextNodes, updatedAt: new Date().toISOString() },
      },
    });
    if (persist) void get().saveActiveCanvas();
  },

  deleteNode: (nodeId) => {
    const { activeProjectId, activeCanvasId, canvases, selectedNodeId } = get();
    if (!activeProjectId || !activeCanvasId) return;
    const key = canvasKey(activeProjectId, activeCanvasId);
    const current = canvases[key];
    if (!current) return;

    get().pushHistorySnapshot();
    const nextNodes = current.nodes.filter((n) => n.id !== nodeId);
    const nextEdges = current.edges.filter((e) => e.source !== nodeId && e.target !== nodeId);
    set((state) => ({
      canvases: {
        ...state.canvases,
        [key]: { ...current, nodes: nextNodes, edges: nextEdges, updatedAt: new Date().toISOString() },
      },
      selectedNodeId: selectedNodeId === nodeId ? null : selectedNodeId,
      selectedNodeIds: state.selectedNodeIds.filter((id) => id !== nodeId),
    }));
    void get().saveActiveCanvas();
  },

  duplicateNode: (nodeId) => {
    const canvas = get().getActiveCanvas();
    const target = canvas?.nodes.find((n) => n.id === nodeId);
    if (!target) return undefined;
    return get().addNode(target.type, {
      position: { x: target.position.x + 48, y: target.position.y + 48 },
      data: {
        ...target.data,
        label: `${target.data.label} (Copy)`,
        status: 'idle',
      },
    });
  },

  branchNode: (nodeId) => {
    const { activeProjectId, activeCanvasId, canvases } = get();
    if (!activeProjectId || !activeCanvasId) return undefined;
    const key = canvasKey(activeProjectId, activeCanvasId);
    const current = canvases[key];
    const target = current?.nodes.find((n) => n.id === nodeId);
    if (!current || !target) return undefined;

    get().pushHistorySnapshot();
    const id = `node-${target.type}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const branchedNode: CanvasNode = {
      id,
      type: target.type,
      position: { x: target.position.x + 30, y: target.position.y + 220 },
      data: {
        ...structuredClone(target.data),
        label: `${target.data.label} (Branch B)`,
        status: 'idle',
        outputAssets: undefined,
        outputText: undefined,
        takeHistory: undefined,
        activeTakeIndex: undefined,
      },
    };
    const incoming = current.edges.filter((e) => e.target === nodeId);
    const branchedEdges: CanvasEdge[] = incoming.map((e, idx) => ({
      id: `edge-${e.source}-${id}-${idx}-${Date.now().toString(36)}`,
      source: e.source,
      target: id,
      sourceHandle: e.sourceHandle ?? null,
      targetHandle: e.targetHandle ?? null,
    }));

    set((state) => ({
      canvases: {
        ...state.canvases,
        [key]: {
          ...current,
          nodes: [...current.nodes, branchedNode],
          edges: [...current.edges, ...branchedEdges],
          updatedAt: new Date().toISOString(),
        },
      },
      selectedNodeId: id,
      selectedNodeIds: [id],
    }));
    void get().saveActiveCanvas();
    return branchedNode;
  },

  connectNodes: (source, target, sourceHandle, targetHandle) => {
    const { activeProjectId, activeCanvasId, canvases } = get();
    if (!activeProjectId || !activeCanvasId || source === target) return;
    const key = canvasKey(activeProjectId, activeCanvasId);
    const current = canvases[key];
    if (!current) return;

    const exists = current.edges.some(
      (e) =>
        e.source === source &&
        e.target === target &&
        (e.sourceHandle ?? null) === (sourceHandle ?? null) &&
        (e.targetHandle ?? null) === (targetHandle ?? null),
    );
    if (exists) return;

    get().pushHistorySnapshot();
    const newEdge: CanvasEdge = {
      id: `edge-${source}-${target}-${Date.now().toString(36)}`,
      source,
      target,
      sourceHandle: sourceHandle ?? null,
      targetHandle: targetHandle ?? null,
    };

    set((state) => ({
      canvases: {
        ...state.canvases,
        [key]: { ...current, edges: [...current.edges, newEdge], updatedAt: new Date().toISOString() },
      },
    }));
    void get().saveActiveCanvas();
  },

  selectNode: (nodeId) => {
    const state = get();
    const nextIds = nodeId ? [nodeId] : [];
    if (
      state.selectedNodeId === nodeId &&
      state.selectedNodeIds.length === nextIds.length &&
      state.selectedNodeIds[0] === nextIds[0]
    ) {
      return;
    }
    set({
      selectedNodeId: nodeId,
      selectedNodeIds: nextIds,
    });
  },

  setSelectedNodeIds: (ids) => {
    const state = get();
    const active =
      state.activeProjectId && state.activeCanvasId
        ? state.canvases[canvasKey(state.activeProjectId, state.activeCanvasId)]
        : undefined;
    const validSet = active ? new Set(active.nodes.map((n) => n.id)) : null;
    const filteredIds = validSet ? ids.filter((id) => validSet.has(id)) : ids;
    const nextPrimary = filteredIds[0] ?? null;
    if (
      state.selectedNodeId === nextPrimary &&
      filteredIds.length === state.selectedNodeIds.length &&
      filteredIds.every((id, i) => id === state.selectedNodeIds[i])
    ) {
      return;
    }
    set({
      selectedNodeIds: filteredIds,
      selectedNodeId: nextPrimary,
    });
  },

  saveActiveCanvas: async () => {
    const { activeProjectId: targetProjectId, activeCanvasId: targetCanvasId } = get();
    if (!targetProjectId || !targetCanvasId) return;
    if (saveCanvasTimer !== null) {
      window.clearTimeout(saveCanvasTimer);
    }
    set({ syncState: 'syncing' });
    saveCanvasTimer = window.setTimeout(async () => {
      saveCanvasTimer = null;
      const doc = get().canvases[canvasKey(targetProjectId, targetCanvasId)];
      if (!doc) return;
      try {
        await api.saveCanvas(targetProjectId, doc);
        set({ syncState: 'synced' });
      } catch {
        set({ syncState: 'error' });
      }
    }, 250);
  },

  runNode: async (nodeId, overrides) => {
    const { activeProjectId, activeCanvasId } = get();
    if (!activeProjectId || !activeCanvasId) return;
    await get().saveActiveCanvas();
    get().updateNode(nodeId, { status: 'running', errorMessage: undefined }, false);
    try {
      const res = await api.runNode(activeProjectId, activeCanvasId, nodeId, overrides);
      if (res.canvas) {
        set((state) => ({
          canvases: {
            ...state.canvases,
            [canvasKey(activeProjectId, activeCanvasId)]: res.canvas!,
          },
        }));
      }
      if (res.job) {
        set((state) => ({
          jobs: [res.job!, ...state.jobs.filter((j) => j.id !== res.job!.id)],
        }));
      }
      void get().refreshProjectAssets(activeProjectId);
      void get().refreshProjects();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Node execution failed';
      get().updateNode(nodeId, { status: 'error', errorMessage: msg }, false);
      get().pushToast(msg, 'error');
    }
  },

  runWorkflow: async (nodeIds) => {
    const { activeProjectId, activeCanvasId } = get();
    if (!activeProjectId || !activeCanvasId) return;
    try {
      const res = await api.runWorkflow(activeProjectId, activeCanvasId, nodeIds);
      if (res.canvas) {
        set((state) => ({
          canvases: {
            ...state.canvases,
            [canvasKey(activeProjectId, activeCanvasId)]: res.canvas!,
          },
        }));
      }
      if (res.job) {
        set((state) => ({
          jobs: [res.job!, ...state.jobs.filter((j) => j.id !== res.job!.id)],
        }));
      }
      void get().refreshProjectAssets(activeProjectId);
      void get().refreshProjects();
    } catch (err) {
      get().pushToast(err instanceof Error ? err.message : 'Workflow failed', 'error');
    }
  },

  stitchCanvas: async (opts) => {
    const { activeProjectId, activeCanvasId } = get();
    if (!activeProjectId || !activeCanvasId) return undefined;
    try {
      const res = await api.stitchCanvas(activeProjectId, activeCanvasId, opts);
      if (res.canvas) {
        set((state) => ({
          canvases: {
            ...state.canvases,
            [canvasKey(activeProjectId, activeCanvasId)]: res.canvas!,
          },
        }));
      }
      void get().refreshProjectAssets(activeProjectId);
      get().pushToast(get().locale === 'zh-CN' ? 'FFmpeg 成片合成完成' : 'FFmpeg video stitch complete', 'success');
      return res.asset;
    } catch (err) {
      get().pushToast(err instanceof Error ? err.message : 'FFmpeg stitch failed', 'error');
      return undefined;
    }
  },

  cancelJob: async (jobId) => {
    try {
      const res = await api.cancelJob(jobId);
      if (res.job) {
        set((state) => ({
          jobs: state.jobs.map((j) => (j.id === jobId ? res.job! : j)),
        }));
      } else {
        set((state) => ({
          jobs: state.jobs.map((j) => (j.id === jobId ? { ...j, status: 'cancelled' } : j)),
        }));
      }
      get().pushToast(get().locale === 'zh-CN' ? '已取消任务' : 'Job cancelled', 'info');
    } catch (err) {
      get().pushToast(err instanceof Error ? err.message : 'Failed to cancel job', 'error');
    }
  },

  selectNodeTake: async (nodeId, index) => {
    const { activeProjectId, activeCanvasId } = get();
    if (!activeProjectId || !activeCanvasId) return;
    try {
      const res = await api.selectNodeTake(activeProjectId, activeCanvasId, nodeId, index);
      if (res.canvas) {
        set((state) => ({
          canvases: {
            ...state.canvases,
            [canvasKey(activeProjectId, activeCanvasId)]: res.canvas!,
          },
        }));
      } else if (res.node) {
        get().updateNode(nodeId, res.node.data, false);
      }
    } catch (err) {
      get().pushToast(err instanceof Error ? err.message : 'Failed to switch take', 'error');
    }
  },

  extractEntities: async (opts) => {
    const { activeProjectId, activeCanvasId } = get();
    if (!activeProjectId) return [];
    try {
      const res = await api.extractEntities(activeProjectId, {
        text: opts.text,
        canvasId: activeCanvasId ?? undefined,
        createCharacterNodes: opts.createCharacterNodes,
      });
      if (res.project) {
        set((state) => ({
          projects: state.projects.map((p) => (p.id === activeProjectId ? res.project! : p)),
        }));
      } else {
        set((state) => ({
          projects: state.projects.map((p) =>
            p.id === activeProjectId ? { ...p, entities: res.entities } : p,
          ),
        }));
      }
      if (res.canvas && activeCanvasId) {
        set((state) => ({
          canvases: {
            ...state.canvases,
            [canvasKey(activeProjectId, activeCanvasId)]: res.canvas!,
          },
        }));
      }
      get().pushToast(
        get().locale === 'zh-CN'
          ? `已提取 ${res.entities.length} 个角色与场景设定`
          : `Extracted ${res.entities.length} story entities`,
        'success',
      );
      return res.entities;
    } catch (err) {
      get().pushToast(err instanceof Error ? err.message : 'Entity extraction failed', 'error');
      return [];
    }
  },

  updateCanvasConsistencyLock: async (patch) => {
    const { activeProjectId, activeCanvasId, canvases } = get();
    if (!activeProjectId || !activeCanvasId) return;
    const key = canvasKey(activeProjectId, activeCanvasId);
    const current = canvases[key];
    if (!current) return;
    const nextLock: ConsistencyLock = {
      locked: current.consistencyLock?.locked ?? false,
      characterIds: current.consistencyLock?.characterIds ?? [],
      styleId: current.consistencyLock?.styleId,
      paletteId: current.consistencyLock?.paletteId,
      stylePrompt: current.consistencyLock?.stylePrompt,
      ...patch,
    };
    set({
      canvases: {
        ...canvases,
        [key]: { ...current, consistencyLock: nextLock, updatedAt: new Date().toISOString() },
      },
    });
    await get().saveActiveCanvas();
  },

  refreshTemplates: async () => {
    try {
      const templates = await api.listTemplates();
      set({ templates });
    } catch {
      // ignore if backend initializing
    }
  },

  saveTemplate: async (input) => {
    const canvas = get().getActiveCanvas();
    const project = get().getActiveProject();
    if (!canvas) return undefined;
    try {
      const created = await api.saveTemplate({
        name: input.name,
        description: input.description,
        category: input.category ?? 'custom',
        aspectRatio: project?.aspectRatio ?? get().defaultAspectRatio,
        tags: input.tags,
        nodes: canvas.nodes,
        edges: canvas.edges,
      });
      set((state) => ({
        templates: [created, ...state.templates.filter((t) => t.id !== created.id)],
      }));
      get().pushToast(get().locale === 'zh-CN' ? '已保存为画布模板' : 'Saved as workflow template', 'success');
      return created;
    } catch (err) {
      get().pushToast(err instanceof Error ? err.message : 'Failed to save template', 'error');
      return undefined;
    }
  },

  deleteTemplate: async (templateId) => {
    try {
      await api.deleteTemplate(templateId);
      set((state) => ({
        templates: state.templates.filter((t) => t.id !== templateId),
      }));
    } catch (err) {
      get().pushToast(err instanceof Error ? err.message : 'Failed to delete template', 'error');
    }
  },

  createProjectFromTemplate: async (templateId, name) => {
    workspaceNavSeq += 1;
    trackUiClick('project_create', 'create_from_template', {
      template_id: templateId,
    });
    const { project, canvas } = await api.createProjectFromTemplate({ templateId, name });
    const targetCanvasId = canvas?.id ?? project.activeCanvasId ?? project.canvases?.[0]?.id ?? 'canvas-1';
    set((state) => ({
      projects: [project, ...state.projects.filter((p) => p.id !== project.id)],
      openProjectIds: state.openProjectIds.includes(project.id)
        ? state.openProjectIds
        : [...state.openProjectIds, project.id],
      activeProjectId: project.id,
      activeCanvasId: targetCanvasId,
      canvases: canvas
        ? { ...state.canvases, [canvasKey(project.id, canvas.id)]: canvas }
        : state.canvases,
      route: 'workspace',
      selectedNodeId: null,
      selectedNodeIds: [],
      syncState: 'synced',
      canUndo: false,
      canRedo: false,
    }));
    if (!canvas) {
      await get().openCanvas(project.id, targetCanvasId);
    }
    void get().refreshProjectAssets(project.id);
    void get().loadSessions(project.id);
    return project;
  },

  createCanvasFromTemplate: async (templateId, name) => {
    const projectId = get().activeProjectId;
    if (!projectId) return undefined;
    workspaceNavSeq += 1;
    try {
      const canvas = await api.createCanvasFromTemplate(projectId, { templateId, name });
      const { project } = await api.getProject(projectId);
      set((state) => ({
        projects: state.projects.map((p) => (p.id === projectId ? project : p)),
        activeCanvasId: canvas.id,
        canvases: { ...state.canvases, [canvasKey(projectId, canvas.id)]: canvas },
        selectedNodeId: null,
        selectedNodeIds: [],
        canUndo: false,
        canRedo: false,
      }));
      return canvas;
    } catch (err) {
      get().pushToast(err instanceof Error ? err.message : 'Failed to instantiate template', 'error');
      return undefined;
    }
  },

  refreshUsageAnalytics: async () => {
    try {
      const usageAnalytics = await api.getUsageAnalytics();
      set({ usageAnalytics });
    } catch {
      // ignore if backend not updated yet
    }
  },

  refreshProjectAssets: async (projectId) => {
    try {
      const assets = await api.listAssets(projectId);
      set((state) => ({
        projectAssets: { ...state.projectAssets, [projectId]: assets },
      }));
    } catch {
      // ignore if empty
    }
  },

  refreshAllAssets: async () => {
    try {
      const assets = await api.listAssets();
      set({ allAssets: assets });
    } catch {
      // fallback: aggregate across known projects
      const { projects } = get();
      const collected: AssetItem[] = [];
      for (const proj of projects.slice(0, 12)) {
        try {
          const list = await api.listAssets(proj.id);
          collected.push(...list);
        } catch {
          // ignore
        }
      }
      set({ allAssets: collected });
    }
  },

  uploadAsset: async (projectId, file, opts) => {
    const asset = await api.uploadAsset(projectId, file, opts);
    await get().refreshProjectAssets(projectId);
    return asset;
  },

  addUserPreset: (preset) => {
    const item: MaterialPreset = {
      ...preset,
      id: `user-preset-${Date.now().toString(36)}`,
      source: 'user',
    };
    const next = [item, ...get().userPresets];
    try {
      localStorage.setItem(STORAGE_PRESETS, JSON.stringify(next));
    } catch {
      // ignore
    }
    set({ userPresets: next });
  },

  deleteUserPreset: (id) => {
    const next = get().userPresets.filter((p) => p.id !== id);
    try {
      localStorage.setItem(STORAGE_PRESETS, JSON.stringify(next));
    } catch {
      // ignore
    }
    set({ userPresets: next });
  },

  refreshProviders: async () => {
    try {
      const providers = await api.listProviders();
      set({ providers });
    } catch {
      // ignore
    }
  },

  saveProvider: async (provider) => {
    const saved = await api.upsertProvider(provider);
    trackUiClick('settings_providers', 'save_provider', {
      provider_kind: saved.kind,
      enabled: saved.enabled,
    });
    set((state) => ({
      providers: state.providers.some((p) => p.id === saved.id)
        ? state.providers.map((p) => (p.id === saved.id ? saved : p))
        : [...state.providers, saved],
    }));
    await get().refreshModels();
  },

  deleteProvider: async (providerId) => {
    await api.deleteProvider(providerId);
    set((state) => ({
      providers: state.providers.filter((p) => p.id !== providerId),
    }));
    await get().refreshModels();
  },

  testProvider: async (providerId) => {
    trackUiClick('settings_providers', 'test_provider', { provider_id: providerId });
    return api.testProvider(providerId);
  },

  refreshModels: async (opts) => {
    try {
      const models = await api.listModels(opts);
      if (Array.isArray(models) && models.length > 0) {
        set({ models });
      }
    } catch {
      // keep existing catalog
    }
  },

  refreshAccount: async (refresh) => {
    try {
      const accountStatus = await api.getAccountStatus(refresh);
      set({ accountStatus });
      syncTrackingIdentity(accountStatus);
      await get().refreshModels();
    } catch {
      // ignore
    }
  },

  loginOpenDesign: async () => {
    trackUiClick('account', 'signin_click');
    const accountStatus = await api.startAccountLogin();
    set({ accountStatus });
    syncTrackingIdentity(accountStatus);
    if (accountStatus.signedIn) {
      await get().refreshModels();
    }
  },

  logoutOpenDesign: async () => {
    trackUiClick('account', 'signout_click');
    try {
      const accountStatus = await api.logoutAccount();
      set({ accountStatus });
      syncTrackingIdentity(accountStatus);
      await get().refreshModels();
    } catch (err) {
      get().pushToast(err instanceof Error ? err.message : 'Logout failed', 'error');
    }
  },

  refreshAgents: async (refresh) => {
    try {
      const localAgents = await api.listLocalAgents(refresh);
      set({ localAgents });
    } catch {
      // ignore
    }
  },

  addCustomAgent: async (agent) => {
    const agents = await api.saveCustomAgent(agent);
    if (Array.isArray(agents) && agents.length > 0) {
      set({ localAgents: agents });
    } else {
      await get().refreshAgents(true);
    }
  },

  deleteCustomAgent: async (agentId) => {
    await api.deleteCustomAgent(agentId);
    await get().refreshAgents(true);
  },

  refreshMcpConfig: async () => {
    try {
      const mcpConfig = await api.getMcpConfig();
      set({ mcpConfig });
    } catch {
      // ignore
    }
  },

  refreshSkills: async (refresh) => {
    try {
      const res = await api.listSkills(refresh ? { refresh: true } : undefined);
      set({
        skills: res.skills,
        skillsLoaded: true,
        skillCategories: res.categories,
        skillSource: res.source,
        skillInstallTargets: res.hosts,
      });
    } catch {
      set({ skillsLoaded: true });
    }
  },

  syncSkills: async () => {
    try {
      const res = await api.syncSkills();
      set({
        skills: res.skills,
        skillsLoaded: true,
        skillCategories: res.categories,
        skillSource: res.source,
        skillInstallTargets: res.hosts,
      });
      await get().refreshMcpConfig();
      return true;
    } catch (err) {
      get().pushToast(err instanceof Error ? err.message : 'Failed to sync skills', 'error');
      return false;
    }
  },

  toggleSkillEnabled: async (id, enabled) => {
    const existing = get().skills.find((s) => s.id === id);
    const trackingSkillId = existing?.origin === 'custom' ? 'custom' : id;
    trackUiClick('skill_marketplace', 'toggle_skill', { skill_id: trackingSkillId, enabled });
    const updated = await api.setSkillEnabled(id, enabled);
    set((state) => ({
      skills: state.skills.map((s) => (s.id === updated.id ? updated : s)),
      pendingSkillIds: enabled
        ? state.pendingSkillIds
        : state.pendingSkillIds.filter((sid) => sid !== updated.id),
    }));
    void get().refreshMcpConfig();
  },

  installSkill: async (id, host = 'agents', force = false) => {
    const existing = get().skills.find((s) => s.id === id);
    const trackingSkillId = existing?.origin === 'custom' ? 'custom' : id;
    trackUiClick('skill_marketplace', 'install_skill', {
      skill_id: trackingSkillId,
      host,
      scope: 'single',
    });
    const res = await api.installSkill(id, { host, force });
    await get().refreshSkills();
    return res;
  },

  installAllSkills: async (host = 'agents', force = false) => {
    trackUiClick('skill_marketplace', 'install_skill', {
      skill_id: 'all',
      host,
      scope: 'all',
    });
    const res = await api.installAllSkills({ host, force });
    await get().refreshSkills();
    return res;
  },

  importCustomSkill: async (input) => {
    const skill = await api.importCustomSkill(input);
    trackUiClick('skill_marketplace', 'import_custom_skill', {
      category: skill.category,
      file_count: skill.files.length,
    });
    await get().refreshSkills();
    void get().refreshMcpConfig();
    return skill;
  },

  deleteCustomSkill: async (id) => {
    await api.deleteCustomSkill(id);
    set((state) => ({
      skills: state.skills.filter((s) => s.id !== id),
      pendingSkillIds: state.pendingSkillIds.filter((sid) => sid !== id),
    }));
    void get().refreshMcpConfig();
  },

  mountSkillForComposer: (skillId, source) => {
    const existing = get().skills.find((s) => s.id === skillId);
    if (existing && !existing.enabled) return;
    const trackingSkillId = existing?.origin === 'custom' ? 'custom' : skillId;
    trackUiClick('skill_marketplace', 'mount_skill', {
      skill_id: trackingSkillId,
      source,
    });
    set((state) => ({
      pendingSkillIds: state.pendingSkillIds.includes(skillId)
        ? state.pendingSkillIds
        : [...state.pendingSkillIds, skillId],
    }));
  },

  unmountSkillForComposer: (skillId) => {
    set((state) => ({
      pendingSkillIds: state.pendingSkillIds.filter((id) => id !== skillId),
    }));
  },

  clearPendingSkills: () => {
    set({ pendingSkillIds: [] });
  },

  trackSkillMarketplaceAction: (element, props) => {
    const sanitizedProps =
      props && props.origin === 'custom' && typeof props.skill_id === 'string'
        ? { ...props, skill_id: 'custom' }
        : props;
    trackUiClick('skill_marketplace', element, sanitizedProps);
  },

  refreshSettings: async () => {
    try {
      const userSettings = await api.getSettings();
      set({
        userSettings,
        defaultAspectRatio: userSettings.defaultAspectRatio ?? get().defaultAspectRatio,
        defaultResolution: userSettings.defaultResolution ?? get().defaultResolution,
      });
      syncTrackingConsent(Boolean(userSettings.telemetryEnabled));
    } catch {
      // ignore
    }
  },

  updateUserSettings: async (patch) => {
    try {
      const userSettings = await api.updateSettings(patch);
      set({
        userSettings,
        defaultAspectRatio: userSettings.defaultAspectRatio ?? get().defaultAspectRatio,
        defaultResolution: userSettings.defaultResolution ?? get().defaultResolution,
      });
      if (patch.telemetryEnabled !== undefined) {
        syncTrackingConsent(Boolean(userSettings.telemetryEnabled));
      }
    } catch (err) {
      get().pushToast(err instanceof Error ? err.message : 'Failed to save settings', 'error');
    }
  },

  setDefaultModel: async (modality, modelId) => {
    const prev = get().userSettings.defaultModels ?? {};
    await get().updateUserSettings({
      defaultModels: { ...prev, [modality]: modelId },
    });
  },

  setDefaultAgent: async (agentId, modelId) => {
    await get().updateUserSettings({
      defaultAgent: { agentId, ...(modelId ? { modelId } : {}) },
    });
  },

  addCustomAgentModel: async (agentId, modelId) => {
    const trimmed = modelId.trim();
    if (!trimmed) return;
    const prevMap = get().userSettings.customAgentModels ?? {};
    const prevList = prevMap[agentId] ?? [];
    if (prevList.includes(trimmed)) return;
    await get().updateUserSettings({
      customAgentModels: { ...prevMap, [agentId]: [...prevList, trimmed] },
    });
    await get().refreshAgents(true);
  },

  syncSettingsRoute: (section) => {
    const state = get();
    const nextSection = normalizeSettingsSection(section ?? state.settingsSection);
    if (state.route !== 'settings') {
      workspaceNavSeq += 1;
    }
    if (state.route !== 'settings' || state.settingsSection !== nextSection || state.modal !== null) {
      set({
        route: 'settings',
        returnRoute: state.route === 'settings' ? state.returnRoute : state.route,
        settingsSection: nextSection,
        modal: null,
      });
    }
    if (nextSection === 'usage') {
      void get().refreshUsageAnalytics();
    } else if (nextSection === 'mcp') {
      void get().refreshMcpConfig();
    } else if (nextSection === 'local') {
      void get().refreshAgents();
    }
  },

  openSettings: (section) => {
    workspaceNavSeq += 1;
    const currentRoute = get().route;
    const nextSection = normalizeSettingsSection(section ?? get().settingsSection);
    set({
      route: 'settings',
      returnRoute: currentRoute === 'settings' ? get().returnRoute : currentRoute,
      settingsSection: nextSection,
      modal: null,
    });
    navigateApp(buildSettingsPath(nextSection));
    if (nextSection === 'usage') {
      void get().refreshUsageAnalytics();
    } else if (nextSection === 'mcp') {
      void get().refreshMcpConfig();
    } else if (nextSection === 'local') {
      void get().refreshAgents();
    }
  },

  setSettingsSection: (section) => {
    set({ settingsSection: section });
    if (get().route === 'settings') {
      navigateApp(buildSettingsPath(section), { replace: true });
    }
    if (section === 'usage') {
      void get().refreshUsageAnalytics();
    } else if (section === 'mcp') {
      void get().refreshMcpConfig();
    } else if (section === 'local') {
      void get().refreshAgents();
    }
  },

  closeSettings: () => {
    const state = get();
    const target = state.returnRoute;
    const hasProject = Boolean(state.activeProjectId);
    if (target === 'workspace' && hasProject && state.activeProjectId) {
      set({ route: 'workspace' });
      navigateApp(buildWorkspacePath(state.activeProjectId, state.viewMode, state.activeCanvasId));
    } else {
      set({ route: 'home' });
      navigateApp(homeTabToPath(state.homeTab));
    }
  },

  loadSessions: async (projectId) => {
    try {
      const list = await api.listAgentSessions(projectId);
      set((state) => ({
        sessions: { ...state.sessions, [projectId]: list },
        activeSessionId: {
          ...state.activeSessionId,
          [projectId]: state.activeSessionId[projectId] ?? list[0]?.id ?? '',
        },
      }));
    } catch {
      // ignore
    }
  },

  createSession: async (projectId, opts) => {
    const session = await api.createAgentSession(projectId, {
      ...opts,
      canvasId: get().activeCanvasId ?? undefined,
    });
    set((state) => ({
      sessions: {
        ...state.sessions,
        [projectId]: [session, ...(state.sessions[projectId] ?? [])],
      },
      activeSessionId: { ...state.activeSessionId, [projectId]: session.id },
    }));
    return session;
  },

  setActiveSession: (projectId, sessionId) => {
    set((state) => ({
      activeSessionId: { ...state.activeSessionId, [projectId]: sessionId },
    }));
  },

  sendAgentMessage: async (projectId, sessionId, payload) => {
    const now = new Date().toISOString();
    const tempUserId = `msg-u-${Date.now()}`;
    const tempAssistantId = `msg-a-${Date.now() + 1}`;

    set((state) => {
      const list = state.sessions[projectId] ?? [];
      const updated = list.map((s) => {
        if (s.id !== sessionId) return s;
        return {
          ...s,
          agentId: payload.agentId ?? s.agentId,
          modelId: payload.modelId ?? s.modelId,
          mode: payload.mode ?? s.mode,
          messages: [
            ...s.messages,
            {
              id: tempUserId,
              role: 'user' as const,
              content: payload.content,
              createdAt: now,
              mentions: payload.mentions,
              ...(payload.skillIds?.length ? { skillIds: payload.skillIds } : {}),
              attachments: payload.attachments,
            },
            {
              id: tempAssistantId,
              role: 'assistant' as const,
              content: '',
              createdAt: now,
              agentId: payload.agentId ?? s.agentId,
              modelId: payload.modelId ?? s.modelId,
              streaming: true,
              toolCalls: [],
            },
          ],
        };
      });
      return { sessions: { ...state.sessions, [projectId]: updated } };
    });

    const targetCanvasId =
      (get().activeProjectId === projectId ? get().activeCanvasId : undefined) ??
      get().sessions[projectId]?.find((s) => s.id === sessionId)?.canvasId ??
      get().projects.find((p) => p.id === projectId)?.activeCanvasId ??
      undefined;

    try {
      const res = await api.sendAgentMessage(projectId, sessionId, {
        ...payload,
        canvasId: targetCanvasId,
      });
      if (res.session) {
        set((state) => ({
          sessions: {
            ...state.sessions,
            [projectId]: (state.sessions[projectId] ?? []).map((s) =>
              s.id === sessionId ? res.session : s,
            ),
          },
        }));
      }
      if (targetCanvasId) {
        void api
          .getCanvas(projectId, targetCanvasId)
          .then((c) => {
            set((state) => ({
              canvases: {
                ...state.canvases,
                [canvasKey(projectId, targetCanvasId)]: c,
              },
            }));
          })
          .catch(() => {});
      }
      void get().refreshProjectAssets(projectId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Agent request failed';
      get().pushToast(msg, 'error');
      set((state) => {
        const list = state.sessions[projectId] ?? [];
        const updated = list.map((s) => {
          if (s.id !== sessionId) return s;
          return {
            ...s,
            messages: s.messages.map((m) =>
              m.id === tempAssistantId ? { ...m, streaming: false, content: m.content || `Error: ${msg}` } : m,
            ),
          };
        });
        return { sessions: { ...state.sessions, [projectId]: updated } };
      });
    }
  },

  setActiveDrawer: (activeDrawer) => set({ activeDrawer }),
  toggleDrawer: (drawer) =>
    set((state) => ({ activeDrawer: state.activeDrawer === drawer ? null : drawer })),
  setViewMode: (viewMode) => {
    if (get().viewMode !== viewMode) {
      trackUiClick('workspace_chrome', 'switch_view_mode', { view_mode: viewMode });
    }
    set({ viewMode });
  },
  setAgentDock: (agentDock) => set({ agentDock }),
  setCanvasToolMode: (canvasToolMode) => set({ canvasToolMode }),
  setCanvasInputMode: (canvasInputMode) => {
    try {
      localStorage.setItem(STORAGE_CANVAS_INPUT, canvasInputMode);
    } catch {
      // ignore
    }
    set({ canvasInputMode });
  },
  setCanvasScrollbarMode: (canvasScrollbarMode) => {
    try {
      localStorage.setItem(STORAGE_CANVAS_SCROLLBARS, canvasScrollbarMode);
    } catch {
      // ignore
    }
    set({ canvasScrollbarMode });
  },

  openModal: (kind, section) => {
    trackUiClick('overlay', 'open_modal', { modal_kind: kind });
    if (kind === 'settings') {
      get().openSettings(section ?? 'providers');
    } else {
      set({ modal: { kind } as ModalState });
    }
  },
  closeModal: () => set({ modal: null }),

  pushToast: (message, kind = 'info') => {
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    set((state) => ({ toasts: [...state.toasts, { id, kind, message }] }));
    window.setTimeout(() => {
      get().dismissToast(id);
    }, 4200);
  },

  dismissToast: (id) =>
    set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) })),

  handleAppEvent: (event) => {
    const state = get();
    if (event.type === 'project:updated') {
      void state.refreshProjects();
      return;
    }

    if (event.type === 'canvas:updated' && event.projectId && event.canvasId) {
      const payloadCanvas = event.payload?.canvas as CanvasDocument | undefined;
      if (payloadCanvas) {
        set((s) => ({
          canvases: {
            ...s.canvases,
            [canvasKey(event.projectId!, event.canvasId!)]: payloadCanvas,
          },
          syncState: 'synced',
        }));
      } else if (state.activeProjectId === event.projectId && state.activeCanvasId === event.canvasId) {
        void api
          .getCanvas(event.projectId, event.canvasId)
          .then((c) => {
            set((s) => ({
              canvases: { ...s.canvases, [canvasKey(event.projectId!, event.canvasId!)]: c },
              syncState: 'synced',
            }));
          })
          .catch(() => {});
      }
      return;
    }

    if (event.type === 'node:updated' && event.projectId && event.canvasId && event.nodeId) {
      const updatedNode = event.payload?.node as CanvasNode | undefined;
      if (updatedNode) {
        const key = canvasKey(event.projectId, event.canvasId);
        const existing = state.canvases[key];
        if (existing) {
          set((s) => ({
            canvases: {
              ...s.canvases,
              [key]: {
                ...existing,
                nodes: existing.nodes.map((n) => (n.id === event.nodeId ? updatedNode : n)),
              },
            },
          }));
        }
      }
      return;
    }

    if (event.type === 'assets:updated' && event.projectId) {
      void state.refreshProjectAssets(event.projectId);
      return;
    }

    if (event.type === 'job:progress' && event.payload?.job) {
      const job = event.payload.job as WorkflowJob;
      set((s) => ({
        jobs: [job, ...s.jobs.filter((j) => j.id !== job.id)].slice(0, 30),
      }));
      if (job.status === 'completed' || job.status === 'error') {
        if (event.projectId && event.canvasId) {
          void api
            .getCanvas(event.projectId, event.canvasId)
            .then((c) => {
              set((s) => ({
                canvases: { ...s.canvases, [canvasKey(event.projectId!, event.canvasId!)]: c },
              }));
            })
            .catch(() => {});
        }
        if (event.projectId) {
          void state.refreshProjectAssets(event.projectId);
        }
      }
      return;
    }

    if (
      (event.type === 'agent:delta' || event.type === 'agent:tool' || event.type === 'agent:done' || event.type === 'agent:error') &&
      event.projectId &&
      event.sessionId
    ) {
      const delta = typeof event.payload?.delta === 'string' ? event.payload.delta : '';
      const toolCall = event.payload?.toolCall as AgentToolCall | undefined;
      const errMsg = typeof event.payload?.error === 'string' ? event.payload.error : undefined;

      set((s) => {
        const list = s.sessions[event.projectId!] ?? [];
        const updated = list.map((sess) => {
          if (sess.id !== event.sessionId) return sess;
          const msgs = [...sess.messages];
          const lastIdx = msgs.length - 1;
          if (lastIdx < 0 || msgs[lastIdx].role !== 'assistant') return sess;
          const target = { ...msgs[lastIdx] };

          if (event.type === 'agent:delta' && delta) {
            target.content = (target.content ?? '') + delta;
          } else if (event.type === 'agent:tool' && toolCall) {
            const existingTools = target.toolCalls ?? [];
            const exists = existingTools.some((tc) => tc.id === toolCall.id);
            target.toolCalls = exists
              ? existingTools.map((tc) => (tc.id === toolCall.id ? toolCall : tc))
              : [...existingTools, toolCall];
          } else if (event.type === 'agent:done') {
            target.streaming = false;
          } else if (event.type === 'agent:error') {
            target.streaming = false;
            if (errMsg) target.content = target.content || errMsg;
          }

          msgs[lastIdx] = target;
          return { ...sess, messages: msgs };
        });
        return { sessions: { ...s.sessions, [event.projectId!]: updated } };
      });

      if (event.type === 'agent:done') {
        void state.loadSessions(event.projectId);
        const sessCanvasId =
          event.canvasId ??
          state.sessions[event.projectId]?.find((s) => s.id === event.sessionId)?.canvasId ??
          (state.activeProjectId === event.projectId ? state.activeCanvasId : undefined) ??
          state.projects.find((p) => p.id === event.projectId)?.activeCanvasId;
        if (sessCanvasId) {
          void api
            .getCanvas(event.projectId, sessCanvasId)
            .then((c) => {
              set((s) => ({
                canvases: {
                  ...s.canvases,
                  [canvasKey(event.projectId!, sessCanvasId)]: c,
                },
              }));
            })
            .catch(() => {});
        }
        void state.refreshProjectAssets(event.projectId);
      }
    }
  },
}));

export function useI18n(): TranslationDict {
  const locale = useAppStore((s) => s.locale);
  return getTranslations(locale);
}
