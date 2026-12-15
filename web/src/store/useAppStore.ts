import { createElement, type ReactNode, useMemo, useSyncExternalStore } from 'react';
import { create } from 'zustand';
import { reconcileCanvas, rememberCanvasBase } from './reconcileCanvas';
import { canvasSaves, hasUnsavedChanges } from './canvasSaves';
import { summarizeAgentSession } from '@shared/agent-utils';
import { selectableAgents, selectCliModels } from '@shared/agent-selection';
import { checkBrowserLoginOnce, pollBrowserLogin } from './login-poll';
import {
  computeAlignedPositions,
  findDownstreamNodeIds,
  getStaleNodeIds,
  markDownstreamStale,
  type AlignMode,
} from '@shared/canvas-graph';
import {
  canConnectPorts,
  getNodeInputPorts,
  reconcileEdgesForNodeMode,
  resolveConnectionPlan,
} from '@shared/canvas-ports';
import { missingAccountModelMessage } from '@shared/account-models';
import { CURATED_MODELS, DEFAULT_MODEL_BY_MODALITY } from '@shared/model-presets';
import { isModelAvailable, reconcileNodeParamsForModel, selectMediaModel } from '@shared/model-capabilities';
import {
  applyNodeOverrides,
  validateCanvasNodeInputs,
  validateCanvasWorkflowInputs,
  VIDEO_FRAME_REFERENCE_CONFLICT_EN,
} from '@shared/node-validation';
import type {
  AccountStatus,
  AgentChoiceCardResponse,
  AgentExecutionMode,
  AgentFollowUpMode,
  AgentPermissionMode,
  AgentSession,
  AgentTaskSummary,
  AgentToolCall,
  AgentTurnFeedback,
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
  ModelCatalogWarning,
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
import { safeRechargeUrl, type LinkBilling } from '@shared/link-billing';
import { api, ApiError, type HealthResponse, type McpConfigResponse } from '../api/client';
import { BillingNotice } from '../components/common/BillingNotice';
import { getTranslations, type Locale, type TranslationDict } from '../i18n';
import { buildSettingsPath, buildWorkspacePath, homeTabToPath, type HomeTab, type ViewMode } from '../router/paths';
import { navigateApp } from '../router/navigation';
import { parseTrackingUuid, type OpenTvHookId } from '@shared/tracking-config';
import {
  createTrackingEntryId,
  initWebTracking,
  syncTrackingConsent,
  syncTrackingIdentity,
  syncTrackingLocale,
  trackUiClick,
} from '../tracking/tracert';
import { resolveThemeMode, type ThemeMode } from 'open-design-ui/dark-mode';
import type { CanvasInputMode, CanvasScrollbarMode } from '../utils/canvasInput';
import { isHostChromeMode } from '../utils/hostChrome';
import { classifyNodeError } from '../utils/monetization';
import {
  needsProviderSetupForAgent,
  needsProviderSetupForNode,
  needsProviderSetupForWorkflow,
} from '../utils/providerReadiness';
import type { ProviderSetupPendingAction } from '../components/modals/ProviderSetupModal';
import { getRuntimeLocale, htmlLang, isLocale, loadLocaleWithTimeout, normalizeLocale, setRuntimeLocale, tx } from '@/i18n/runtime';

export type { ThemeMode };
export type { HomeTab, ViewMode };
export type SettingsSection =
  | 'account'
  | 'usage'
  | 'providers'
  | 'local-h3'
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
    case 'local-h3':
    case 'h3':
      return 'local-h3';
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
export type ExportModalTab = 'video' | 'bundle';
export type ModalState =
  | null
  | { kind: 'settings'; section?: string }
  | { kind: 'pricing' }
  | { kind: 'export'; tab?: ExportModalTab }
  | { kind: 'shortcuts' }
  | { kind: 'help' }
  | { kind: 'link-folder' }
  | { kind: 'sculta-3d'; initialAssetPath?: string }
  | { kind: 'provider-setup'; pendingAction?: ProviderSetupPendingAction };

export interface ToastItem {
  id: string;
  kind: 'info' | 'success' | 'warning' | 'error';
  message: ReactNode;
}

function parseLinkBilling(raw: unknown): LinkBilling | undefined {
  if (!raw || typeof raw !== 'object') return;
  const billing = raw as Partial<LinkBilling>;
  if (billing.code !== 'insufficient_balance' && billing.code !== 'tier_limit_exceeded') return;
  return {
    code: billing.code,
    ...(typeof billing.resetAt === 'string' && billing.resetAt ? { resetAt: billing.resetAt } : {}),
    rechargeUrl: safeRechargeUrl(billing.rechargeUrl),
  };
}

function linkBilling(error: unknown): LinkBilling | undefined {
  if (!(error instanceof ApiError)) return;
  return parseLinkBilling((error.body as { billing?: unknown } | undefined)?.billing);
}

function showsBillingCard(state: AppState, projectId: string, sessionId: string): boolean {
  if (state.route !== 'workspace' || state.activeProjectId !== projectId || !state.activeCanvasId
    || state.agentDock === 'closed' || isHostChromeMode()) return false;
  const sessions = state.sessions[projectId] ?? [];
  const active = sessions.find(session => session.id === state.activeSessionId[projectId]) ?? sessions[0];
  return active?.id === sessionId && active.messages.length > 0 && active.state === 'failed'
    && !!active.error && !!active.billing;
}

function newerSession(state: AppState, incoming: AgentSession): AgentSession | undefined {
  const latest = state.sessions[incoming.projectId]?.find(session => session.id === incoming.id);
  return latest && latest.updatedAt > incoming.updatedAt ? latest : undefined;
}

function mergeAgentSnapshot<Item extends AgentSession | AgentTaskSummary>(
  before: Item[], current: Item[], snapshot: Item[],
): Item[] {
  const key = (item: Item) => `${item.projectId}:${item.id}`;
  const previous = new Map(before.map(item => [key(item), item]));
  const merged = new Map(snapshot.map(item => [key(item), item]));
  for (const item of current) {
    const id = key(item);
    const loaded = merged.get(id);
    const changed = previous.get(id) !== item;
    const newer = loaded && item.updatedAt > loaded.updatedAt;
    if (newer || (changed && (!loaded || item.updatedAt === loaded.updatedAt))) merged.set(id, item);
    previous.delete(id);
  }
  for (const deleted of previous.keys()) merged.delete(deleted);
  return [...merged.values()].sort((first, second) => Number(!!second.pinned) - Number(!!first.pinned)
    || second.updatedAt.localeCompare(first.updatedAt));
}

const blockingAgentSessions = new Map<string, number>();

const STORAGE_THEME = 'opentv.theme';
const STORAGE_LOCALE = 'opentv.locale';
const STORAGE_PRESETS = 'opentv.userPresets';
const STORAGE_CANVAS_INPUT = 'opentv.canvasInputMode';
const STORAGE_CANVAS_SCROLLBARS = 'opentv.canvasScrollbarMode';
const STORAGE_CANVAS_MINIMAP = 'opentv.canvasMinimapVisible';

const STALE_TRIGGER_KEYS: ReadonlyArray<keyof CanvasNodeData> = [
  'prompt',
  'negativePrompt',
  'dialogueText',
  'model',
  'providerId',
  'mode',
  'aspectRatio',
  'resolution',
  'durationSec',
  'generateAudio',
  'voiceId',
  'speakerVoice',
  'audioTrackKind',
  'seed',
  'presets',
  'inputAssets',
  'scriptShots',
  'outputAssets',
  'outputText',
];

function isFieldEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    try {
      return JSON.stringify(a) === JSON.stringify(b);
    } catch {
      return false;
    }
  }
  return false;
}

function patchChangesStaleKeys(
  prevData: CanvasNodeData,
  patch: Partial<CanvasNodeData>,
): { changed: boolean; isInputEdit: boolean } {
  let changed = false;
  let isInputEdit = false;
  for (const key of STALE_TRIGGER_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(patch, key)) continue;
    if (!isFieldEqual(prevData[key], patch[key])) {
      changed = true;
      if (key !== 'outputAssets' && key !== 'outputText') {
        isInputEdit = true;
      }
    }
  }
  return { changed, isInputEdit };
}

function readStoredMinimapVisible(): boolean {
  try {
    return localStorage.getItem(STORAGE_CANVAS_MINIMAP) === '1';
  } catch {
    return false;
  }
}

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
    // An explicit `?lang=` (SEO alternate links, shared URLs) wins on first load
    // so the first paint is already in that language.
    const fromUrl = typeof window === 'undefined'
      ? null
      : normalizeLocale(new URLSearchParams(window.location.search).get('lang'));
    if (fromUrl) return fromUrl;
  } catch {
    // ignore
  }
  try {
    const v = localStorage.getItem(STORAGE_LOCALE);
    if (isLocale(v)) return v;
  } catch {
    // ignore
  }
  try {
    const languages = typeof navigator === 'undefined'
      ? []
      : (navigator.languages?.length ? navigator.languages : [navigator.language]);
    for (const tag of languages) {
      const matched = normalizeLocale(tag);
      if (matched) return matched;
    }
  } catch {
    // ignore
  }
  return 'zh-CN';
}

/**
 * Shared node validation only ships zh / en copy. Non-Chinese locales get the
 * English message, which `tx()` then maps to ja / ko when a translation exists.
 */
/**
 * Localize an English validation message for ja / ko. Workflow validation may
 * prefix the message with `Node "<label>": `, so translate the two parts apart.
 */
function localizeValidationMessage(message: string): string {
  const locale = getRuntimeLocale();
  if (locale === 'zh-CN' || locale === 'en-US') return message;
  const prefixed = /^Node "([\s\S]+?)": ([\s\S]*)$/.exec(message);
  if (prefixed) {
    const [, label, rest] = prefixed;
    return tx(message, 'Node "{0}": {1}', [label, localizeValidationBody(rest)]);
  }
  return localizeValidationBody(message);
}

/** Translate one validation sentence; model-prefixed messages keep the model name as `{0}`. */
function localizeValidationBody(message: string): string {
  const conflictSuffix = ` ${VIDEO_FRAME_REFERENCE_CONFLICT_EN}`;
  if (message.endsWith(conflictSuffix)) {
    const modelName = message.slice(0, -conflictSuffix.length);
    return tx(message, `{0}${conflictSuffix}`, [modelName]);
  }
  return tx(message, message);
}

function validationLocale(locale: Locale): 'zh-CN' | 'en-US' {
  return locale === 'zh-CN' ? 'zh-CN' : 'en-US';
}

/** Template content (Prism / repo) is authored in zh + en only for now. */
export function templateContentLocale(locale: Locale): 'zh-CN' | 'en-US' {
  return locale === 'zh-CN' ? 'zh-CN' : 'en-US';
}

/**
 * Template catalog requests can race (bootstrap, manual refresh, locale switch,
 * save/delete). Only the latest request may write, and only if its content
 * language still matches the current locale.
 */
let templateRequestSeq = 0;

function invalidateTemplateRequests(): void {
  templateRequestSeq += 1;
}

let localeRequestSeq = 0;
const initialLocale = readStoredLocale();
setRuntimeLocale(initialLocale);
if (typeof document !== 'undefined') document.documentElement.lang = htmlLang(initialLocale);
syncTrackingLocale(initialLocale);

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
  const desktopBridge = (
    window as unknown as { __OPENTV_DESKTOP__?: { setTheme?: (t: 'light' | 'dark') => Promise<void> } }
  ).__OPENTV_DESKTOP__;
  if (typeof desktopBridge?.setTheme === 'function') {
    void desktopBridge.setTheme(resolved).catch(() => {});
  }
}

function canvasKey(projectId: string, canvasId: string): string {
  return `${projectId}:${canvasId}`;
}

function makeDefaultNodeData(
  nodeType: NodeType,
  aspectRatio: AspectRatio,
  state: AppState,
  requestedMode?: string,
): CanvasNodeData {
  const { locale, models, providers, accountStatus, userSettings } = state;
  const isZh = locale === 'zh-CN';
  const labels: Record<NodeType, string> = { text: tx('文本节点', 'Text Node'), script: tx('剧本分镜', 'Script Shots'), image: tx('图片节点', 'Image Node'), video: tx('视频节点', 'Video Node'), director: tx('AI 导演台', 'AI Director'), editor: tx('视频剪辑器', 'FFmpeg Editor'), audio: tx('音频配音', 'Audio & TTS'), stage3d: tx('3D 虚拟片场', '3D Director Stage') };

  const base: CanvasNodeData = {
    label: labels[nodeType],
    nodeType,
    status: 'idle',
    ...(nodeType === 'audio'
      ? {}
      : {
          aspectRatio,
          resolution: nodeType === 'image' ? '1K' : '720p',
        }),
  };

  const atlasHasKey = providers.some(
    (p) => p.kind === 'atlascloud' && p.enabled && Boolean(p.hasApiKey || p.apiKey?.trim()),
  );
  const keepAccountScoped = Boolean(accountStatus?.signedIn && !atlasHasKey);

  if (nodeType === 'text' || nodeType === 'script' || nodeType === 'director') {
    const pickedTextId = selectTextModels(
      models, providers, accountStatus?.signedIn, userSettings.defaultModels?.text,
    ).selectedModelId;
    if (pickedTextId) {
      base.model = pickedTextId;
    } else if (!keepAccountScoped) {
      base.model = DEFAULT_MODEL_BY_MODALITY.text;
    }
    if (requestedMode) base.mode = requestedMode;
  } else if (nodeType === 'image') {
    const mode = requestedMode || 'text-to-image';
    const picked = selectMediaModel(
      models, providers, accountStatus?.signedIn, 'image', userSettings.defaultModels?.image, mode,
    );
    const modelId = picked?.id || (keepAccountScoped ? undefined : DEFAULT_MODEL_BY_MODALITY.image);
    if (modelId) base.model = modelId;
    if (picked?.providerId) base.providerId = picked.providerId;
    base.mode = mode;
    Object.assign(base, reconcileNodeParamsForModel('image', base, picked));
  } else if (nodeType === 'video') {
    const mode = requestedMode || 'image-to-video';
    const picked = selectMediaModel(
      models, providers, accountStatus?.signedIn, 'video', userSettings.defaultModels?.video, mode,
    );
    const modelId = picked?.id || (keepAccountScoped ? undefined : DEFAULT_MODEL_BY_MODALITY.video);
    if (modelId) base.model = modelId;
    if (picked?.providerId) base.providerId = picked.providerId;
    base.mode = mode;
    base.durationSec = 5;
    base.generateAudio = false;
    Object.assign(base, reconcileNodeParamsForModel('video', base, picked));
  } else if (nodeType === 'audio') {
    const mode = requestedMode || 'text-to-speech';
    const picked = selectMediaModel(
      models, providers, accountStatus?.signedIn, 'audio', userSettings.defaultModels?.audio, mode,
    );
    const modelId = picked?.id || (keepAccountScoped ? undefined : DEFAULT_MODEL_BY_MODALITY.audio);
    if (modelId) base.model = modelId;
    if (picked?.providerId) base.providerId = picked.providerId;
    base.mode = mode;
  }
  return base;
}

export function useCanvasSaveStatus() {
  return useSyncExternalStore(canvasSaves.subscribe, canvasSaves.status);
}

let leaving: Promise<boolean> | undefined;
export function confirmCanvasLeave() {
  return leaving ??= canvasSaves.canLeave(() => {
    const state = useAppStore.getState();
    const discard = window.confirm(tx('画布保存失败。确定放弃未保存的更改并离开吗？选择取消可留在此处重试。', 'Canvas save failed. Discard unsaved changes and leave? Cancel to stay and retry.'));
    if (!discard) return false;

    // Closing another project tab can reactivate this one directly from cache.
    // Clear the undo history immediately, but evict the active snapshot only on departure.
    const { activeProjectId, activeCanvasId } = state;
    const canvases = { ...state.canvases };
    const historyPast = { ...state.historyPast };
    const historyFuture = { ...state.historyFuture };
    for (const key of Object.keys(canvases)) {
      if (!hasUnsavedChanges(key)) continue;
      if (activeProjectId && activeCanvasId && key === canvasKey(activeProjectId, activeCanvasId)) {
        // Creating/linking the next workspace can fail. Keep the editor mounted
        // until a reload replaces this snapshot or navigation actually commits.
        const discarded = canvases[key];
        const unsubscribe = useAppStore.subscribe(next => {
          if (next.canvases[key] !== discarded) {
            unsubscribe();
          } else if (next.route !== 'workspace' || next.activeProjectId !== activeProjectId || next.activeCanvasId !== activeCanvasId) {
            unsubscribe();
            const remaining = { ...next.canvases };
            delete remaining[key];
            useAppStore.setState({ canvases: remaining });
          }
        });
        queueMicrotask(() => refreshRemoteCanvas(activeProjectId, activeCanvasId, true));
      } else {
        delete canvases[key];
      }
      delete historyPast[key];
      delete historyFuture[key];
    }
    useAppStore.setState({ canvases, historyPast, historyFuture, canUndo: false, canRedo: false });
    return true;
  }).finally(() => { leaving = undefined; });
}

// Events can arrive on either side of the PUT response. Coalesce them per
// canvas and re-read after acknowledgement unless the PUT itself was the event.
const deferredRefresh = new Map<string, () => void>();
function deferRefresh(projectId: string, canvasId: string, revision?: string) {
  const key = canvasKey(projectId, canvasId);
  deferredRefresh.set(key, () => {
    const current = useAppStore.getState().canvases[key];
    if (current && (!revision || current.revision !== revision)) refreshRemoteCanvas(projectId, canvasId);
  });
}

canvasSaves.subscribe(() => {
  for (const [key, refresh] of deferredRefresh) {
    if (hasUnsavedChanges(key)) continue;
    deferredRefresh.delete(key);
    refresh();
  }
});

// A delayed event, job response or background GET must not roll the editor
// back to a snapshot that predates a pending or just-acknowledged edit.
function applyRemoteCanvas(projectId: string, canvasId: string, canvas: CanvasDocument) {
  const key = canvasKey(projectId, canvasId);
  if (hasUnsavedChanges(key)) return deferRefresh(projectId, canvasId, canvas.revision);
  const current = useAppStore.getState().canvases[key];
  if (current && canvas.updatedAt < current.updatedAt) return;
  useAppStore.setState(state => ({ canvases: { ...state.canvases, [key]: canvas } }));
}

function refreshRemoteCanvas(projectId: string, canvasId: string, discard = false) {
  const key = canvasKey(projectId, canvasId);
  if (hasUnsavedChanges(key)) return deferRefresh(projectId, canvasId);
  const original = useAppStore.getState().canvases[key];
  void api.getCanvas(projectId, canvasId).then(canvas => {
    if (useAppStore.getState().canvases[key] === original && !hasUnsavedChanges(key)) {
      if (discard) useAppStore.setState(state => ({ canvases: { ...state.canvases, [key]: canvas } }));
      else applyRemoteCanvas(projectId, canvasId, canvas);
    }
  }).catch(() => {});
}

async function flushBeforeMutation(projectId: string, canvasId: string, saveCurrent = false) {
  const key = canvasKey(projectId, canvasId);
  if (saveCurrent) await useAppStore.getState().saveActiveCanvas(true);
  else await canvasSaves.flush(key);
  const state = useAppStore.getState();
  if (state.activeProjectId !== projectId || state.activeCanvasId !== canvasId) return false;
  if (!hasUnsavedChanges(key)) return true;
  state.pushToast(tx('画布保存失败，操作已取消。请先重试保存。', 'Canvas save failed. Retry saving before continuing.'), 'error');
  return false;
}

let modelRequest = 0;
let accountRequest = 0;
let loginAttempt = 0;
let stopLoginPoll: ReturnType<typeof pollBrowserLogin> | undefined;
let bootstrapPromise: Promise<void> | null = null;
let workspaceNavSeq = 0;

export interface AppState {
  theme: ThemeMode;
  locale: Locale;
  /** Locale whose translation pack is loading; the language pickers show it. */
  pendingLocale: Locale | null;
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
  selectedEdgeIds: string[];
  clipboard: { nodes: CanvasNode[]; edges: CanvasEdge[] } | null;
  minimapVisible: boolean;

  projectAssets: Record<string, AssetItem[]>;
  allAssets: AssetItem[];
  userPresets: MaterialPreset[];

  providers: ProviderConfig[];
  models: ModelDescriptor[];
  modelsLoaded: boolean;
  modelWarnings: ModelCatalogWarning[];
  accountStatus: AccountStatus | null;
  localAgents: LocalAgentInfo[];
  customAgents: LocalAgentInfo[];
  sessions: Record<string, AgentSession[]>;
  activeSessionId: Record<string, string>;
  agentTasks: AgentTaskSummary[];
  focusNodeId: string | null;
  filePreview: { projectId: string; path: string; line?: number } | null;
  jobs: WorkflowJob[];
  mcpConfig: McpConfigResponse | null;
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
  sessionExpired: boolean;
  pendingCheckoutRefresh: boolean;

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
    reasoning?: string;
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
    opts?: { preserveViewMode?: boolean },
  ) => Promise<{ ok: boolean; stale?: boolean; canvas?: CanvasDocument; error?: string }>;
  createCanvas: (projectId: string, name?: string) => Promise<CanvasDocument | undefined>;
  deleteCanvas: (
    projectId: string,
    canvasId: string,
    opts?: { silentError?: boolean },
  ) => Promise<{ ok: boolean; activeCanvasId: string | null; cancelled?: boolean; error?: string }>;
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
      connectToId?: string;
      sourceHandle?: string | null;
      targetHandle?: string | null;
    },
  ) => CanvasNode | undefined;
  updateNode: (nodeId: string, dataPatch: Partial<CanvasNodeData>, persist?: boolean) => void;
  deleteNode: (nodeId: string) => void;
  deleteNodes: (nodeIds: string[]) => void;
  deleteEdges: (edgeIds: string[]) => void;
  deleteElements: (nodeIds: string[], edgeIds: string[]) => void;
  duplicateNode: (nodeId: string) => CanvasNode | undefined;
  duplicateSelectedNodes: (explicitIds?: string[]) => CanvasNode[];
  copySelectedNodes: (explicitIds?: string[]) => number;
  pasteClipboardNodes: (anchorFlowPos?: { x: number; y: number }) => CanvasNode[];
  alignSelectedNodes: (
    mode: AlignMode,
    measured: Record<string, { width?: number; height?: number }>,
  ) => void;
  branchNode: (nodeId: string) => CanvasNode | undefined;
  connectNodes: (source: string, target: string, sourceHandle?: string | null, targetHandle?: string | null) => void;
  selectNode: (nodeId: string | null) => void;
  setSelectedNodeIds: (ids: string[]) => void;
  setSelectedEdgeIds: (ids: string[]) => void;
  toggleMinimap: () => void;
  saveActiveCanvas: (immediate?: boolean) => Promise<void>;

  pushHistorySnapshot: (explicitSnapshot?: CanvasHistorySnapshot) => void;
  undo: () => void;
  redo: () => void;

  runNode: (nodeId: string, overrides?: Record<string, unknown>) => Promise<void>;
  runWorkflow: (nodeIds?: string[]) => Promise<void>;
  runStaleNodes: () => Promise<void>;
  runFromNode: (nodeId: string) => Promise<void>;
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
  /** Fetch the template catalog for the current content language; stale responses are dropped. */
  loadTemplates: (opts?: { refresh?: boolean }) => Promise<void>;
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
  refreshModels: (opts?: { modality?: ModelDescriptor['modality']; providerId?: string; q?: string; refresh?: boolean }) => Promise<boolean>;
  refreshAccount: (refresh?: boolean, opts?: { skipModels?: boolean }) => Promise<AccountStatus | null>;
  selectOpenDesignWorkspace: (workspaceId: string) => Promise<AccountStatus | null>;
  loginOpenDesign: (opts?: { hookId?: OpenTvHookId; entryId?: string }) => Promise<void>;
  logoutOpenDesign: () => Promise<void>;
  refreshAgents: (refresh?: boolean) => Promise<void>;
  addCustomAgent: (agent: LocalAgentInfo) => Promise<void>;
  deleteCustomAgent: (agentId: string) => Promise<void>;
  refreshMcpConfig: () => Promise<void>;
  refreshSettings: () => Promise<void>;
  updateUserSettings: (patch: Partial<UserSettingsConfig>) => Promise<boolean>;
  setDefaultModel: (modality: ModelModality, modelId: string) => Promise<boolean>;
  setDefaultAgent: (agentId: string, modelId?: string, reasoning?: string) => Promise<void>;
  inspectLocalAgent: (agentId: string) => Promise<LocalAgentInfo | null>;
  addCustomAgentModel: (agentId: string, modelId: string) => Promise<void>;
  openSettings: (section?: string) => void;
  setSettingsSection: (section: SettingsSection) => void;
  closeSettings: () => void;

  loadAgentTasks: () => Promise<void>;
  loadSessions: (projectId: string) => Promise<void>;
  createSession: (
    projectId: string,
    opts?: {
      title?: string;
      agentId?: string;
      modelId?: string;
      reasoning?: string;
      mode?: AgentExecutionMode;
      permissionMode?: AgentPermissionMode;
    },
  ) => Promise<AgentSession>;
  setActiveSession: (projectId: string, sessionId: string) => void;
  updateAgentSession: (
    projectId: string,
    sessionId: string,
    patch: {
      title?: string;
      pinned?: boolean;
      agentId?: string;
      modelId?: string;
      reasoning?: string;
      mode?: AgentExecutionMode;
      permissionMode?: AgentPermissionMode;
    },
  ) => Promise<AgentSession | null>;
  deleteAgentSession: (projectId: string, sessionId: string) => Promise<void>;
  startAgentTurn: (
    projectId: string,
    sessionId: string,
    payload: {
      content: string;
      agentId?: string;
      modelId?: string;
      reasoning?: string;
      mode?: AgentExecutionMode;
      permissionMode?: AgentPermissionMode;
      followUpMode?: AgentFollowUpMode;
      mentions?: MentionItem[];
      attachments?: AssetRef[];
      selectedNodeIds?: string[];
      choiceCardResponse?: AgentChoiceCardResponse;
    },
  ) => Promise<void>;
  stopAgentSession: (projectId: string, sessionId: string) => Promise<void>;
  approveAgentAction: (
    projectId: string,
    sessionId: string,
    approvalId: string,
    decision: 'approve' | 'deny',
  ) => Promise<void>;
  enqueueAgentMessage: (
    projectId: string,
    sessionId: string,
    payload: {
      content: string;
      agentId?: string;
      modelId?: string;
      reasoning?: string;
      mode?: AgentExecutionMode;
      permissionMode?: AgentPermissionMode;
      mentions?: MentionItem[];
      attachments?: AssetRef[];
      selectedNodeIds?: string[];
    },
  ) => Promise<void>;
  updateQueuedAgentMessage: (
    projectId: string,
    sessionId: string,
    queueId: string,
    content: string,
  ) => Promise<void>;
  deleteQueuedAgentMessage: (projectId: string, sessionId: string, queueId: string) => Promise<void>;
  sendQueuedAgentMessageNow: (projectId: string, sessionId: string, queueId: string) => Promise<void>;
  compactAgentSession: (projectId: string, sessionId: string) => Promise<void>;
  rateAgentTurn: (
    projectId: string,
    sessionId: string,
    messageId: string,
    feedback: Omit<AgentTurnFeedback, 'updatedAt'>,
  ) => Promise<void>;
  openAgentTask: (projectId: string, sessionId: string) => Promise<void>;
  requestFocusNode: (nodeId: string | null) => void;
  openFilePreview: (projectId: string, filePath: string, line?: number) => void;
  closeFilePreview: () => void;
  sendAgentMessage: (
    projectId: string,
    sessionId: string,
    payload: {
      content: string;
      agentId?: string;
      modelId?: string;
      reasoning?: string;
      mode?: AgentExecutionMode;
      permissionMode?: AgentPermissionMode;
      followUpMode?: AgentFollowUpMode;
      mentions?: MentionItem[];
      attachments?: AssetRef[];
      selectedNodeIds?: string[];
      choiceCardResponse?: AgentChoiceCardResponse;
    },
  ) => Promise<void>;

  setActiveDrawer: (drawer: DrawerKind) => void;
  toggleDrawer: (drawer: Exclude<DrawerKind, null>) => void;
  setViewMode: (mode: ViewMode) => void;
  setAgentDock: (dock: AgentDockMode) => void;
  setCanvasToolMode: (mode: CanvasToolMode) => void;
  setCanvasInputMode: (mode: CanvasInputMode) => void;
  setCanvasScrollbarMode: (mode: CanvasScrollbarMode) => void;
  openModal: (
    kind: NonNullable<ModalState>['kind'],
    section?: string,
    hookId?: OpenTvHookId,
  ) => void;
  closeModal: () => void;

  pushToast: (message: string, kind?: ToastItem['kind'], billing?: LinkBilling) => void;
  dismissToast: (id: string) => void;
  markCheckoutOutbound: () => void;
  clearSessionExpired: () => void;
  handleReturnFromCheckout: () => Promise<void>;

  handleAppEvent: (event: AppEvent) => void;
}

const initialTheme = readStoredTheme();
applyThemeToDom(initialTheme);

let cloudBalanceRefreshTimer: ReturnType<typeof setTimeout> | null = null;
function cancelCloudBalanceRefresh(): void {
  if (cloudBalanceRefreshTimer) {
    clearTimeout(cloudBalanceRefreshTimer);
    cloudBalanceRefreshTimer = null;
  }
}
function scheduleCloudBalanceRefresh(run: () => void): void {
  cancelCloudBalanceRefresh();
  cloudBalanceRefreshTimer = setTimeout(() => {
    cloudBalanceRefreshTimer = null;
    run();
  }, 1_500);
}

export const useAppStore = create<AppState>((set, get) => ({
  theme: initialTheme,
  locale: initialLocale,
  pendingLocale: null,
  bootstrapped: false,
  projectsLoaded: false,
  health: null,
  route: 'home',
  returnRoute: 'home',
  settingsSection: 'general',
  homeTab: 'home',
  userSettings: {
    defaultAgent: { agentId: 'opentv-native' },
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
  selectedEdgeIds: [],
  clipboard: null,
  minimapVisible: readStoredMinimapVisible(),

  projectAssets: {},
  allAssets: [],
  userPresets: readStoredPresets(),

  providers: [],
  models: CURATED_MODELS,
  modelsLoaded: false,
  modelWarnings: [],
  accountStatus: null,
  localAgents: [],
  customAgents: [],
  sessions: {},
  activeSessionId: {},
  agentTasks: [],
  focusNodeId: null,
  filePreview: null,
  jobs: [],
  mcpConfig: null,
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
  sessionExpired: false,
  pendingCheckoutRefresh: false,

  defaultAspectRatio: '9:16',
  defaultResolution: '720p',
  announcementDismissed: false,

  bootstrap: async () => {
    if (bootstrapPromise) return bootstrapPromise;

    const run = (async () => {
      // Load projects immediately without blocking on slower remote account checks,
      // and merge non-destructively so projects created mid-bootstrap are never wiped.
      const projectsPromise = api
        .listProjects((message) => get().pushToast(message, 'error'))
        .then((fetchedProjects) => {
          set((state) => {
            const localOnly = state.projects.filter(
              (p) => !fetchedProjects.some((fp) => fp.id === p.id),
            );
            return {
              projectsLoaded: true,
              projects: [...localOnly, ...fetchedProjects],
            };
          });
        })
        .catch(() => {
          set({ projectsLoaded: true });
        });

      const bootstrapAccountReq = ++accountRequest;
      const fastPromise = Promise.allSettled([
        api.getHealth(),
        api.getAccountStatus(),
        api.getSettings(),
        api.listProviders(),
      ]).then(([healthR, accountR, settingsR, providersR]) => {
        set((state) => {
          const nextSettings = settingsR.status === 'fulfilled' ? settingsR.value : state.userSettings;
          return {
            health: healthR.status === 'fulfilled' ? healthR.value : state.health,
            accountStatus:
              accountR.status === 'fulfilled' && bootstrapAccountReq === accountRequest
                ? accountR.value
                : state.accountStatus,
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
          clearStoredOnDisable: settingsR.status === 'fulfilled',
          locale: currentState.locale,
          account: currentState.accountStatus,
        });
      });

      // Probe slow endpoints (including cold local CLI discovery) in background so Canvas renders immediately.
      void Promise.allSettled([
        get().refreshModels(),
        get().refreshAgents(),
        get().loadAgentTasks(),
        api.getMcpConfig().then((mcpConfig) => {
          set({ mcpConfig });
        }).catch(() => undefined),
        api.listJobs().then((jobs) => {
          set({ jobs });
        }).catch(() => undefined),
        get().loadTemplates().catch(() => undefined),
      ]);

      await Promise.allSettled([projectsPromise, fastPromise]);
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
    // Load the translation pack before applying, so a switch never renders a
    // half-translated frame. Only the latest request wins when picks overlap.
    const seq = ++localeRequestSeq;
    if (locale === get().locale) {
      // Picking the active language again cancels an in-flight switch.
      try {
        localStorage.setItem(STORAGE_LOCALE, locale);
      } catch {
        // ignore
      }
      set({ pendingLocale: null });
      return;
    }
    set({ pendingLocale: locale });
    loadLocaleWithTimeout(locale).then(
      () => {
        if (seq !== localeRequestSeq) return;
        try {
          localStorage.setItem(STORAGE_LOCALE, locale);
        } catch {
          // ignore
        }
        const previousContentLocale = templateContentLocale(get().locale);
        document.documentElement.lang = htmlLang(locale);
        setRuntimeLocale(locale);
        set({ locale, pendingLocale: null });
        syncTrackingLocale(locale);
        // Template names come localized from the server (zh / en only). Reload
        // the catalog when its content language changes.
        if (templateContentLocale(locale) !== previousContentLocale) {
          get().loadTemplates().catch(() => {
            // keep the current catalog if the backend is unavailable
          });
        }
      },
      () => {
        // Pack failed or stalled (e.g. offline): stay on the current language so
        // the UI never claims a language it cannot show. Picking it again retries.
        if (seq === localeRequestSeq) set({ pendingLocale: null });
      },
    );
  },

  setDefaultAspectRatio: (defaultAspectRatio) => set({ defaultAspectRatio }),
  setDefaultResolution: (defaultResolution) => set({ defaultResolution }),
  dismissAnnouncement: () => set({ announcementDismissed: true }),

  setHomeTab: (homeTab) => {
    workspaceNavSeq += 1;
    set({ route: 'home', homeTab });
    if (homeTab === 'assets') {
      void get().refreshAllAssets();
    } else if (homeTab === 'mcp' || homeTab === 'plugins') {
      void get().refreshAgents();
      void get().refreshMcpConfig();
    } else if (homeTab === 'usage') {
      void get().refreshUsageAnalytics();
    } else if (homeTab === 'featured') {
      void get().refreshTemplates();
    }
  },

  goHome: () => {
    workspaceNavSeq += 1;
    set({ route: 'home', homeTab: 'home', activeProjectId: null, viewMode: 'canvas' });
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
      const projects = await api.listProjects((message) => get().pushToast(message, 'error'));
      set({ projects, projectsLoaded: true });
    } catch (err) {
      set({ projectsLoaded: true });
      get().pushToast(err instanceof Error ? err.message : 'Failed to load projects', 'error');
    }
  },

  openProject: async (projectId, canvasId) => {
    if (hasUnsavedChanges() && !await confirmCanvasLeave()) return { ok: false, stale: true };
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
          viewMode: 'canvas',
          canvases: canvasMap,
          selectedNodeId: null,
          selectedNodeIds: [],
          selectedEdgeIds: [],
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
        viewMode: 'canvas',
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
      selectedEdgeIds: [],
      canUndo: nextKey ? (state.historyPast[nextKey]?.length ?? 0) > 0 : false,
      canRedo: nextKey ? (state.historyFuture[nextKey]?.length ?? 0) > 0 : false,
      viewMode: 'canvas',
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
      viewMode: 'canvas',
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
          reasoning: input.reasoning,
        }));
      void get().startAgentTurn(project.id, session.id, {
        content: input.initialPrompt.trim(),
        agentId: input.agentId,
        modelId: input.modelId,
        reasoning: input.reasoning,
        mode: 'auto',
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
        viewMode: state.activeProjectId === projectId ? 'canvas' : state.viewMode,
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
      viewMode: 'canvas',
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

  openCanvas: async (projectId, canvasId, opts) => {
    if (hasUnsavedChanges() && !await confirmCanvasLeave()) return { ok: false, stale: true };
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
          projects: state.projects.map(p => p.id === projectId ? { ...p, activeCanvasId: canvasId } : p),
          viewMode: opts?.preserveViewMode ? state.viewMode : 'canvas',
          canvases: { ...state.canvases, [key]: canvas },
          selectedNodeId: null,
          selectedNodeIds: [],
          selectedEdgeIds: [],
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
    if (hasUnsavedChanges() && !await confirmCanvasLeave()) return undefined;
    workspaceNavSeq += 1;
    try {
      const canvas = await api.createCanvas(projectId, name);
      const { project } = await api.getProject(projectId);
      set((state) => ({
        projects: state.projects.map((p) => (p.id === projectId ? project : p)),
        activeCanvasId: canvas.id,
        viewMode: 'canvas',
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

  deleteCanvas: async (projectId, canvasId, opts) => {
    const key = canvasKey(projectId, canvasId);
    const wasActive =
      get().activeProjectId === projectId && get().activeCanvasId === canvasId;
    // Only deleting the active canvas leaves the editor. Drain its queue
    // before DELETE so no debounced or retried PUT can race the removal.
    if (hasUnsavedChanges(key) && !await confirmCanvasLeave()) {
      return { ok: false, activeCanvasId: get().activeCanvasId, cancelled: true };
    }
    try {
      await api.deleteCanvas(projectId, canvasId);
      const { project } = await api.getProject(projectId);
      const nextCid = project.activeCanvasId ?? project.canvases?.[0]?.id ?? null;
      set((state) => {
        const nextMap = { ...state.canvases };
        delete nextMap[key];
        const nextHistoryPast = { ...state.historyPast };
        delete nextHistoryPast[key];
        const nextHistoryFuture = { ...state.historyFuture };
        delete nextHistoryFuture[key];
        return {
          projects: state.projects.map((p) => (p.id === projectId ? project : p)),
          canvases: nextMap,
          historyPast: nextHistoryPast,
          historyFuture: nextHistoryFuture,
          activeCanvasId: wasActive ? nextCid : state.activeCanvasId,
        };
      });
      if (wasActive && nextCid) {
        await get().openCanvas(projectId, nextCid, { preserveViewMode: true });
      }
      return {
        ok: true,
        activeCanvasId: wasActive ? nextCid : get().activeCanvasId,
      };
    } catch (err) {
      const fallback =
        tx('删除画布失败，请稍后重试。', 'Failed to delete canvas. Please try again.');
      const message = err instanceof Error && err.message ? err.message : fallback;
      if (!opts?.silentError) {
        get().pushToast(message, 'error');
      }
      return { ok: false, activeCanvasId: null, error: message };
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

  pushHistorySnapshot: (explicitSnapshot) => {
    const { activeProjectId, activeCanvasId, canvases, historyPast } = get();
    if (!activeProjectId || !activeCanvasId) return;
    const key = canvasKey(activeProjectId, activeCanvasId);
    const current = canvases[key];
    if (!current && !explicitSnapshot) return;
    const snap: CanvasHistorySnapshot = explicitSnapshot
      ? structuredClone(explicitSnapshot)
      : structuredClone({
          nodes: current!.nodes,
          edges: current!.edges,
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
        selectedEdgeIds: [],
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
        selectedEdgeIds: [],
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
    const validEdgeIds = new Set(edges.map((e) => e.id));
    set((state) => ({
      canvases: {
        ...state.canvases,
        [key]: { ...current, edges, updatedAt: new Date().toISOString() },
      },
      selectedEdgeIds: state.selectedEdgeIds.filter((id) => validEdgeIds.has(id)),
    }));
    if (persist) void get().saveActiveCanvas();
  },

  addNode: (nodeType, opts) => {
    const { activeProjectId, activeCanvasId, canvases, defaultAspectRatio, locale } = get();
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
    const defaults = makeDefaultNodeData(
      nodeType,
      project?.aspectRatio ?? defaultAspectRatio,
      get(),
      opts?.data?.mode,
    );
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

    let nextNodes: CanvasNode[] = [...current.nodes, newNode];
    const nextEdges = [...current.edges];
    if (opts?.connectFromId) {
      const sourceNode = current.nodes.find((n) => n.id === opts.connectFromId);
      const check = sourceNode
        ? canConnectPorts(
            sourceNode.type,
            opts.sourceHandle,
            newNode.type,
            opts.targetHandle,
            newNode.data.mode,
          )
        : null;
      nextEdges.push({
        id: `edge-${opts.connectFromId}-${id}-${Date.now().toString(36)}`,
        source: opts.connectFromId,
        target: id,
        sourceHandle: check?.resolvedSourceHandle ?? opts.sourceHandle ?? null,
        targetHandle: check?.resolvedTargetHandle ?? opts.targetHandle ?? null,
      });
    }
    if (opts?.connectToId) {
      const targetNode = current.nodes.find((n) => n.id === opts.connectToId);
      const check = targetNode
        ? canConnectPorts(
            newNode.type,
            opts.sourceHandle,
            targetNode.type,
            opts.targetHandle,
            targetNode.data.mode,
          )
        : null;
      const resolvedTargetHandle = check?.resolvedTargetHandle ?? opts.targetHandle ?? null;
      if (targetNode && resolvedTargetHandle) {
        const tgtPort = getNodeInputPorts(targetNode.type, targetNode.data.mode).find(
          (p) => p.id === resolvedTargetHandle,
        );
        if (tgtPort && !tgtPort.multiple) {
          for (let i = nextEdges.length - 1; i >= 0; i--) {
            if (
              nextEdges[i].target === opts.connectToId &&
              (nextEdges[i].targetHandle ?? null) === resolvedTargetHandle
            ) {
              nextEdges.splice(i, 1);
            }
          }
        }
      }
      nextEdges.push({
        id: `edge-${id}-${opts.connectToId}-${Date.now().toString(36)}`,
        source: id,
        target: opts.connectToId,
        sourceHandle: check?.resolvedSourceHandle ?? opts.sourceHandle ?? null,
        targetHandle: resolvedTargetHandle,
      });
      const reason = tx('新增上游参考输入', 'Upstream input connected');
      const nowIso = new Date().toISOString();
      nextNodes = nextNodes.map((n) =>
        n.id === opts.connectToId && n.data.status === 'completed'
          ? {
              ...n,
              data: {
                ...n.data,
                stale: true,
                staleReason: reason,
                staleSince: n.data.stale && n.data.staleReason === reason ? n.data.staleSince : nowIso,
              },
            }
          : n,
      );
      const marked = markDownstreamStale(nextNodes, nextEdges, [opts.connectToId], reason, nowIso);
      nextNodes = marked.nodes;
    }

    set((state) => ({
      canvases: {
        ...state.canvases,
        [key]: {
          ...current,
          nodes: nextNodes,
          edges: nextEdges,
          updatedAt: new Date().toISOString(),
        },
      },
      selectedNodeId: id,
      selectedNodeIds: [id],
      selectedEdgeIds: [],
    }));
    void get().saveActiveCanvas();
    return newNode;
  },

  updateNode: (nodeId, dataPatch, persist = true) => {
    const { activeProjectId, activeCanvasId, canvases, locale } = get();
    if (!activeProjectId || !activeCanvasId) return;
    const key = canvasKey(activeProjectId, activeCanvasId);
    const current = canvases[key];
    if (!current) return;
    const existingNode = current.nodes.find((n) => n.id === nodeId);
    if (!existingNode) return;

    const patchKeys = Object.keys(dataPatch) as Array<keyof CanvasNodeData>;
    const anyChanged = patchKeys.some((k) => !isFieldEqual(existingNode.data[k], dataPatch[k]));
    if (!anyChanged) return;

    const { changed: staleChanged, isInputEdit } = patchChangesStaleKeys(
      existingNode.data,
      dataPatch,
    );
    const modeChanged =
      Object.prototype.hasOwnProperty.call(dataPatch, 'mode') &&
      existingNode.data.mode !== dataPatch.mode;

    const nowIso = new Date().toISOString();
    const selfReason = tx('参数已修改，需重新生成', 'Parameters updated, refresh needed');
    const shouldMarkSelfStale =
      persist &&
      isInputEdit &&
      existingNode.data.status === 'completed' &&
      !Object.prototype.hasOwnProperty.call(dataPatch, 'stale') &&
      !Object.prototype.hasOwnProperty.call(dataPatch, 'status');

    let nextNodes = current.nodes.map((n) => {
      if (n.id !== nodeId) return n;
      const mergedData: CanvasNodeData = {
        ...n.data,
        ...dataPatch,
        ...(shouldMarkSelfStale
          ? {
              stale: true,
              staleReason: selfReason,
              staleSince:
                n.data.stale && n.data.staleReason === selfReason ? n.data.staleSince : nowIso,
            }
          : {}),
      };
      return { ...n, data: mergedData };
    });

    let nextEdges = current.edges;
    let removedIncompatible = 0;
    if (modeChanged) {
      const updatedTarget = nextNodes.find((n) => n.id === nodeId)!;
      const nodesMap = new Map(nextNodes.map((n) => [n.id, n]));
      const reconciled = reconcileEdgesForNodeMode(updatedTarget, current.edges, nodesMap);
      nextEdges = reconciled.edges;
      removedIncompatible = reconciled.removedCount;
    }

    if (persist && staleChanged) {
      const sourceLabel = existingNode.data.label || nodeId;
      const marked = markDownstreamStale(
        nextNodes,
        nextEdges,
        [nodeId],
        tx('上游「{0}」已修改', 'Upstream "{0}" updated', [sourceLabel]),
        nowIso,
      );
      nextNodes = marked.nodes;
    }

    const validEdgeIds = new Set(nextEdges.map((e) => e.id));
    set((state) => ({
      canvases: {
        ...state.canvases,
        [key]: { ...current, nodes: nextNodes, edges: nextEdges, updatedAt: nowIso },
      },
      ...(nextEdges !== current.edges
        ? { selectedEdgeIds: state.selectedEdgeIds.filter((id) => validEdgeIds.has(id)) }
        : {}),
    }));
    if (removedIncompatible > 0) {
      get().pushToast(
        tx('切换模式后已自动移除 {0} 条不兼容连线', 'Removed {0} incompatible connection(s) for new mode', [removedIncompatible]),
        'info',
      );
    }
    if (persist) void get().saveActiveCanvas();
  },

  deleteElements: (nodeIds, edgeIds) => {
    const { activeProjectId, activeCanvasId, canvases, locale } = get();
    if (!activeProjectId || !activeCanvasId) return;
    if (nodeIds.length === 0 && edgeIds.length === 0) return;
    const key = canvasKey(activeProjectId, activeCanvasId);
    const current = canvases[key];
    if (!current) return;

    const removeNodeSet = new Set(nodeIds);
    const removeEdgeSet = new Set(edgeIds);
    const hasNodeHit = current.nodes.some((n) => removeNodeSet.has(n.id));
    const removedEdges = current.edges.filter(
      (e) => removeEdgeSet.has(e.id) || removeNodeSet.has(e.source) || removeNodeSet.has(e.target),
    );
    if (!hasNodeHit && removedEdges.length === 0) return;

    get().pushHistorySnapshot();
    const nowIso = new Date().toISOString();
    const survivingEdges = current.edges.filter(
      (e) => !removeEdgeSet.has(e.id) && !removeNodeSet.has(e.source) && !removeNodeSet.has(e.target),
    );
    const affectedTargets = Array.from(
      new Set(
        removedEdges
          .map((e) => e.target)
          .filter((tid) => !removeNodeSet.has(tid)),
      ),
    );
    const reason =
      hasNodeHit && removedEdges.length > 0
        ? tx('上游节点或连线已移除', 'Upstream node or connection removed')
        : tx('上游连线已断开', 'Upstream connection removed');

    let nextNodes = current.nodes
      .filter((n) => !removeNodeSet.has(n.id))
      .map((n) => {
        if (affectedTargets.includes(n.id) && n.data.status === 'completed') {
          return {
            ...n,
            data: {
              ...n.data,
              stale: true,
              staleReason: reason,
              staleSince:
                n.data.stale && n.data.staleReason === reason ? n.data.staleSince : nowIso,
            },
          };
        }
        return n;
      });
    if (affectedTargets.length > 0) {
      nextNodes = markDownstreamStale(nextNodes, survivingEdges, affectedTargets, reason, nowIso).nodes;
    }

    const validEdgeIds = new Set(survivingEdges.map((e) => e.id));
    set((state) => {
      const nextSelectedNodes = state.selectedNodeIds.filter((id) => !removeNodeSet.has(id));
      return {
        canvases: {
          ...state.canvases,
          [key]: { ...current, nodes: nextNodes, edges: survivingEdges, updatedAt: nowIso },
        },
        selectedNodeId: nextSelectedNodes[0] ?? null,
        selectedNodeIds: nextSelectedNodes,
        selectedEdgeIds: state.selectedEdgeIds.filter((id) => validEdgeIds.has(id)),
      };
    });
    void get().saveActiveCanvas();
  },

  deleteNode: (nodeId) => {
    get().deleteElements([nodeId], []);
  },

  deleteNodes: (nodeIds) => {
    get().deleteElements(nodeIds, []);
  },

  deleteEdges: (edgeIds) => {
    get().deleteElements([], edgeIds);
  },

  duplicateNode: (nodeId) => {
    const duplicated = get().duplicateSelectedNodes([nodeId]);
    return duplicated[0];
  },

  copySelectedNodes: (explicitIds) => {
    const canvas = get().getActiveCanvas();
    if (!canvas) return 0;
    const ids = explicitIds && explicitIds.length > 0 ? explicitIds : get().selectedNodeIds;
    if (ids.length === 0) return 0;
    const idSet = new Set(ids);
    const nodes = canvas.nodes.filter((n) => idSet.has(n.id));
    if (nodes.length === 0) return 0;
    const edges = canvas.edges.filter((e) => idSet.has(e.source) && idSet.has(e.target));
    set({ clipboard: structuredClone({ nodes, edges }) });
    return nodes.length;
  },

  pasteClipboardNodes: (anchorFlowPos) => {
    const { activeProjectId, activeCanvasId, canvases, clipboard, locale } = get();
    if (!activeProjectId || !activeCanvasId || !clipboard || clipboard.nodes.length === 0) return [];
    const key = canvasKey(activeProjectId, activeCanvasId);
    const current = canvases[key];
    if (!current) return [];

    get().pushHistorySnapshot();
    const minX = Math.min(...clipboard.nodes.map((n) => n.position.x));
    const minY = Math.min(...clipboard.nodes.map((n) => n.position.y));
    const offsetX = anchorFlowPos ? anchorFlowPos.x - minX : 48;
    const offsetY = anchorFlowPos ? anchorFlowPos.y - minY : 48;
    const idMap = new Map<string, string>();
    const suffix = tx(' (副本)', ' (Copy)');

    const pastedNodes: CanvasNode[] = clipboard.nodes.map((src, idx) => {
      const nextId = `node-${src.type}-${Date.now().toString(36)}-${idx}-${Math.random().toString(36).slice(2, 5)}`;
      idMap.set(src.id, nextId);
      const clonedData = structuredClone(src.data);
      return {
        ...structuredClone(src),
        id: nextId,
        position: {
          x: Math.round(src.position.x + offsetX),
          y: Math.round(src.position.y + offsetY),
        },
        data: {
          ...clonedData,
          label: `${clonedData.label}${suffix}`,
          status: 'idle',
          stale: false,
          staleReason: undefined,
          staleSince: undefined,
          errorMessage: undefined,
        },
      };
    });

    const pastedEdges: CanvasEdge[] = clipboard.edges
      .map((e, idx) => {
        const s = idMap.get(e.source);
        const t = idMap.get(e.target);
        if (!s || !t) return null;
        return {
          ...structuredClone(e),
          id: `edge-${s}-${t}-${idx}-${Date.now().toString(36)}`,
          source: s,
          target: t,
        };
      })
      .filter((e): e is CanvasEdge => e !== null);

    const pastedIds = pastedNodes.map((n) => n.id);
    set((state) => ({
      canvases: {
        ...state.canvases,
        [key]: {
          ...current,
          nodes: [...current.nodes, ...pastedNodes],
          edges: [...current.edges, ...pastedEdges],
          updatedAt: new Date().toISOString(),
        },
      },
      selectedNodeId: pastedIds[0] ?? null,
      selectedNodeIds: pastedIds,
      selectedEdgeIds: [],
    }));
    void get().saveActiveCanvas();
    return pastedNodes;
  },

  duplicateSelectedNodes: (explicitIds) => {
    const count = get().copySelectedNodes(explicitIds);
    if (count === 0) return [];
    return get().pasteClipboardNodes();
  },

  alignSelectedNodes: (mode, measured) => {
    const { activeProjectId, activeCanvasId, canvases, selectedNodeIds } = get();
    if (!activeProjectId || !activeCanvasId || selectedNodeIds.length < 2) return;
    const key = canvasKey(activeProjectId, activeCanvasId);
    const current = canvases[key];
    if (!current) return;

    const aligned = computeAlignedPositions(current.nodes, selectedNodeIds, measured, mode);
    if (aligned.size === 0) return;

    get().pushHistorySnapshot();
    const nextNodes = current.nodes.map((n) => {
      const pos = aligned.get(n.id);
      return pos ? { ...n, position: { x: Math.round(pos.x), y: Math.round(pos.y) } } : n;
    });
    set((state) => ({
      canvases: {
        ...state.canvases,
        [key]: { ...current, nodes: nextNodes, updatedAt: new Date().toISOString() },
      },
    }));
    void get().saveActiveCanvas();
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
        stale: false,
        staleReason: undefined,
        staleSince: undefined,
        errorMessage: undefined,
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
    const { activeProjectId, activeCanvasId, canvases, locale } = get();
    if (!activeProjectId || !activeCanvasId || source === target) return;
    const key = canvasKey(activeProjectId, activeCanvasId);
    const current = canvases[key];
    if (!current) return;

    const srcNode = current.nodes.find((n) => n.id === source);
    const tgtNode = current.nodes.find((n) => n.id === target);
    if (!srcNode || !tgtNode) return;

    const nodesById = new Map(current.nodes.map((n) => [n.id, n]));
    const plan = resolveConnectionPlan(
      current.edges,
      srcNode,
      tgtNode,
      sourceHandle,
      targetHandle,
      nodesById,
    );
    if (plan.status === 'invalid') {
      get().pushToast(
        (plan.check.reasonEn ? tx(plan.check.reasonZh ?? plan.check.reasonEn, plan.check.reasonEn) : undefined) ??
          (tx('端口类型不兼容，无法连接', 'Incompatible port types')),
        'warning',
      );
      return;
    }
    if (plan.status === 'duplicate') return;

    get().pushHistorySnapshot();
    const newEdge: CanvasEdge = {
      id: `edge-${source}-${target}-${Date.now().toString(36)}`,
      source,
      target,
      sourceHandle: plan.resolvedSourceHandle,
      targetHandle: plan.resolvedTargetHandle,
    };

    const replaceSet = new Set(plan.replaceEdgeIds);
    const baseEdges =
      replaceSet.size > 0
        ? current.edges.filter((e) => !replaceSet.has(e.id))
        : current.edges;
    const nextEdges = [...baseEdges, newEdge];

    const reason =
      tx('已接入上游「{0}」', 'Connected upstream "{0}"', [srcNode.data.label]);
    const nowIso = new Date().toISOString();
    let nextNodes = current.nodes.map((n) =>
      n.id === target && n.data.status === 'completed'
        ? {
            ...n,
            data: {
              ...n.data,
              stale: true,
              staleReason: reason,
              staleSince:
                n.data.stale && n.data.staleReason === reason ? n.data.staleSince : nowIso,
            },
          }
        : n,
    );
    nextNodes = markDownstreamStale(nextNodes, nextEdges, [target], reason, nowIso).nodes;

    const validEdgeIds = new Set(nextEdges.map((e) => e.id));
    set((state) => ({
      canvases: {
        ...state.canvases,
        [key]: {
          ...current,
          nodes: nextNodes,
          edges: nextEdges,
          updatedAt: nowIso,
        },
      },
      selectedEdgeIds: state.selectedEdgeIds.filter((id) => validEdgeIds.has(id)),
    }));
    void get().saveActiveCanvas();
  },

  selectNode: (nodeId) => {
    const state = get();
    const nextIds = nodeId ? [nodeId] : [];
    if (
      state.selectedNodeId === nodeId &&
      state.selectedNodeIds.length === nextIds.length &&
      state.selectedNodeIds[0] === nextIds[0] &&
      state.selectedEdgeIds.length === 0
    ) {
      return;
    }
    set({
      selectedNodeId: nodeId,
      selectedNodeIds: nextIds,
      selectedEdgeIds: [],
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

  setSelectedEdgeIds: (ids) => {
    const state = get();
    const active =
      state.activeProjectId && state.activeCanvasId
        ? state.canvases[canvasKey(state.activeProjectId, state.activeCanvasId)]
        : undefined;
    const validSet = active ? new Set(active.edges.map((e) => e.id)) : null;
    const filteredIds = validSet ? ids.filter((id) => validSet.has(id)) : ids;
    if (
      filteredIds.length === state.selectedEdgeIds.length &&
      filteredIds.every((id, i) => id === state.selectedEdgeIds[i])
    ) {
      return;
    }
    set({ selectedEdgeIds: filteredIds });
  },

  toggleMinimap: () => {
    const next = !get().minimapVisible;
    try {
      localStorage.setItem(STORAGE_CANVAS_MINIMAP, next ? '1' : '0');
    } catch {
      // ignore
    }
    set({ minimapVisible: next });
  },

  saveActiveCanvas: async (immediate = false) => {
    const { activeProjectId, activeCanvasId, canvases } = get();
    if (!activeProjectId || !activeCanvasId) return;
    const key = canvasKey(activeProjectId, activeCanvasId);
    const doc = canvases[key];
    if (!doc) return;
    canvasSaves.enqueue(key, async () => {
      // An earlier PUT may have advanced the revision since enqueue. Read
      // the latest snapshot only when this write reaches the head of the queue.
      let sent = get().canvases[key];
      let saved: CanvasDocument;
      try {
        saved = await api.saveCanvas(activeProjectId, sent);
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 409 || !sent.revision) throw error;
        const latest = await api.getCanvas(activeProjectId, activeCanvasId, AbortSignal.timeout(6000));
        const current = get().canvases[key];
        const merged = reconcileCanvas(current, latest);
        set(state => ({ canvases: { ...state.canvases, [key]: merged } }));
        // A newer queued write owns the merged snapshot. Otherwise retry once
        // immediately, leaving further conflicts to the bounded backoff.
        if (current !== sent) throw error;
        sent = merged;
        saved = await api.saveCanvas(activeProjectId, sent);
      }
      set(state => {
        const current = state.canvases[key];
        const next = current === sent ? saved : reconcileCanvas(current, saved, sent);
        return { canvases: { ...state.canvases, [key]: next } };
      });
    });
    if (immediate) await canvasSaves.flush(key);
  },

  runNode: async (nodeId, overrides) => {
    const { activeProjectId, activeCanvasId, canvases, locale, accountStatus, providers, bootstrapped } = get();
    if (!activeProjectId || !activeCanvasId) return;
    const currentCanvas = canvases[canvasKey(activeProjectId, activeCanvasId)];
    const targetNode = currentCanvas?.nodes.find((n) => n.id === nodeId);

    // Validate required inputs by nodeType + mode BEFORE provider setup modal,
    // saving canvas, optimistic running state, or creating any job.
    const activeEntities = get().getActiveProject()?.entities;
    if (targetNode) {
      const validationIssue = validateCanvasNodeInputs(currentCanvas, targetNode, {
        overrides,
        locale: validationLocale(locale),
        entities: activeEntities,
      });
      if (validationIssue) {
        get().pushToast(localizeValidationMessage(validationIssue.message), 'warning');
        return;
      }
    }

    const requestedNode = targetNode ? applyNodeOverrides(targetNode, overrides) : targetNode;
    if (needsProviderSetupForNode(requestedNode, accountStatus, providers, bootstrapped)) {
      trackUiClick('overlay', 'open_modal', { modal_kind: 'provider-setup', trigger: 'run_node' });
      set({
        modal: {
          kind: 'provider-setup',
          pendingAction: {
            kind: 'run-node',
            nodeId,
            overrides,
            nodeType: targetNode?.type,
            nodeTitle:
              typeof targetNode?.data.title === 'string' && targetNode.data.title.trim()
                ? targetNode.data.title
                : targetNode?.data.label,
          },
        },
      });
      return;
    }

    const prevStatus = targetNode?.data.status ?? 'idle';
    const prevErrorMessage = targetNode?.data.errorMessage;
    const prevStale = targetNode?.data.stale;
    const prevStaleReason = targetNode?.data.staleReason;
    const prevStaleSince = targetNode?.data.staleSince;

    // Flush pending canvas edits BEFORE setting optimistic running status so debounced PUT cannot clobber terminal state
    if (!await flushBeforeMutation(activeProjectId, activeCanvasId, true)) return;
    get().updateNode(
      nodeId,
      {
        status: 'running',
        errorMessage: undefined,
        errorCode: undefined,
        stale: false,
        staleReason: undefined,
        staleSince: undefined,
      },
      false,
    );
    try {
      const res = await api.runNode(activeProjectId, activeCanvasId, nodeId, overrides);
      if (res.canvas) {
        applyRemoteCanvas(activeProjectId, activeCanvasId, res.canvas);
      }
      if (res.job) {
        set((state) => ({
          jobs: [res.job!, ...state.jobs.filter((j) => j.id !== res.job!.id)],
        }));
      }
      void get().refreshProjectAssets(activeProjectId);
      void get().refreshProjects();
    } catch (err) {
      const detail = err instanceof ApiError ? err.body as { code?: string; modality?: ModelModality } : undefined;
      const missing = detail?.code === 'no_account_model_for_modality' && detail.modality;
      if (missing) void get().refreshModels({ refresh: true });
      const msg = missing
        ? missingAccountModelMessage(missing, locale === 'zh-CN')
        : err instanceof Error ? err.message : 'Node execution failed';
      const isValidationError = detail?.code === 'node_validation_error';
      if (isValidationError) {
        get().updateNode(
          nodeId,
          {
            status: prevStatus === 'running' || prevStatus === 'queued' ? 'idle' : prevStatus,
            errorMessage: prevErrorMessage,
            stale: prevStale,
            staleReason: prevStaleReason,
            staleSince: prevStaleSince,
          },
          false,
        );
        get().pushToast(msg, 'warning');
        return;
      }
      const errorCode = classifyNodeError(err);
      get().updateNode(nodeId, { status: 'error', errorMessage: msg, errorCode }, false);
      if (errorCode === 'auth_expired' && get().accountStatus?.signedIn) {
        set({ sessionExpired: true });
      }
      get().pushToast(msg, 'error', linkBilling(err));
    }
  },

  runWorkflow: async (nodeIds) => {
    const { activeProjectId, activeCanvasId, locale, accountStatus, providers, bootstrapped } = get();
    if (!activeProjectId || !activeCanvasId) return;
    const activeCanvas = get().getActiveCanvas();
    const activeEntities = get().getActiveProject()?.entities;
    const validationIssue = validateCanvasWorkflowInputs(activeCanvas, nodeIds, validationLocale(locale), activeEntities);
    if (validationIssue) {
      get().pushToast(localizeValidationMessage(validationIssue.message), 'warning');
      return;
    }
    const activeNodes = activeCanvas?.nodes ?? [];
    if (needsProviderSetupForWorkflow(activeNodes, nodeIds, accountStatus, providers, bootstrapped)) {
      trackUiClick('overlay', 'open_modal', { modal_kind: 'provider-setup', trigger: 'run_workflow' });
      set({
        modal: {
          kind: 'provider-setup',
          pendingAction: {
            kind: 'run-workflow',
            nodeIds,
          },
        },
      });
      return;
    }
    if (!await flushBeforeMutation(activeProjectId, activeCanvasId, true)) return;
    try {
      const res = await api.runWorkflow(activeProjectId, activeCanvasId, nodeIds);
      if (res.canvas) {
        applyRemoteCanvas(activeProjectId, activeCanvasId, res.canvas);
      }
      if (res.job) {
        set((state) => ({
          jobs: [res.job!, ...state.jobs.filter((j) => j.id !== res.job!.id)],
        }));
      }
      void get().refreshProjectAssets(activeProjectId);
      void get().refreshProjects();
    } catch (err) {
      get().pushToast(err instanceof Error ? err.message : 'Workflow failed', 'error', linkBilling(err));
    }
  },

  runStaleNodes: async () => {
    const canvas = get().getActiveCanvas();
    if (!canvas) return;
    const staleIds = getStaleNodeIds(canvas.nodes);
    if (staleIds.length === 0) {
      get().pushToast(
        tx('当前画布没有需要刷新的过期节点', 'No stale nodes to refresh'),
        'info',
      );
      return;
    }
    await get().runWorkflow(staleIds);
  },

  runFromNode: async (nodeId) => {
    const canvas = get().getActiveCanvas();
    if (!canvas) return;
    const downstream = findDownstreamNodeIds(canvas.edges, [nodeId]);
    await get().runWorkflow([nodeId, ...downstream]);
  },

  stitchCanvas: async (opts) => {
    const { activeProjectId, activeCanvasId } = get();
    if (!activeProjectId || !activeCanvasId) return undefined;
    if (!await flushBeforeMutation(activeProjectId, activeCanvasId)) return undefined;
    try {
      const res = await api.stitchCanvas(activeProjectId, activeCanvasId, opts);
      if (res.canvas) {
        applyRemoteCanvas(activeProjectId, activeCanvasId, res.canvas);
      }
      void get().refreshProjectAssets(activeProjectId);
      get().pushToast(tx('FFmpeg 成片合成完成', 'FFmpeg video stitch complete'), 'success');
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
      get().pushToast(tx('已取消任务', 'Job cancelled'), 'info');
    } catch (err) {
      get().pushToast(err instanceof Error ? err.message : 'Failed to cancel job', 'error');
    }
  },

  selectNodeTake: async (nodeId, index) => {
    const { activeProjectId, activeCanvasId } = get();
    if (!activeProjectId || !activeCanvasId) return;
    if (!await flushBeforeMutation(activeProjectId, activeCanvasId)) return;
    try {
      const res = await api.selectNodeTake(activeProjectId, activeCanvasId, nodeId, index);
      if (res.canvas) {
        applyRemoteCanvas(activeProjectId, activeCanvasId, res.canvas);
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
    if (activeCanvasId && !await flushBeforeMutation(activeProjectId, activeCanvasId)) return [];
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
        applyRemoteCanvas(activeProjectId, activeCanvasId, res.canvas);
      }
      get().pushToast(
        tx('已提取 {0} 个角色与场景设定', 'Extracted {0} story entities', [res.entities.length]),
        'success',
      );
      return res.entities;
    } catch (err) {
      get().pushToast(err instanceof Error ? err.message : 'Entity extraction failed', 'error', linkBilling(err));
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

  loadTemplates: async (opts) => {
    invalidateTemplateRequests();
    const seq = templateRequestSeq;
    const contentLocale = templateContentLocale(get().locale);
    const templates = await api.listTemplates({ locale: contentLocale, refresh: opts?.refresh });
    if (seq === templateRequestSeq && templateContentLocale(get().locale) === contentLocale) {
      set({ templates });
    }
  },

  refreshTemplates: async () => {
    try {
      await get().loadTemplates({ refresh: true });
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
      invalidateTemplateRequests();
      set((state) => ({
        templates: [created, ...state.templates.filter((t) => t.id !== created.id)],
      }));
      get().loadTemplates().catch(() => undefined);
      get().pushToast(tx('已保存为画布模板', 'Saved as workflow template'), 'success');
      return created;
    } catch (err) {
      get().pushToast(err instanceof Error ? err.message : 'Failed to save template', 'error');
      return undefined;
    }
  },

  deleteTemplate: async (templateId) => {
    try {
      await api.deleteTemplate(templateId);
      invalidateTemplateRequests();
      set((state) => ({
        templates: state.templates.filter((t) => t.id !== templateId),
      }));
      get().loadTemplates().catch(() => undefined);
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
    const stampedProject = { ...project, sourceTemplateId: project.sourceTemplateId ?? templateId };
    const targetCanvasId = canvas?.id ?? stampedProject.activeCanvasId ?? stampedProject.canvases?.[0]?.id ?? 'canvas-1';
    set((state) => ({
      projects: [stampedProject, ...state.projects.filter((p) => p.id !== stampedProject.id)],
      openProjectIds: state.openProjectIds.includes(project.id)
        ? state.openProjectIds
        : [...state.openProjectIds, project.id],
      activeProjectId: project.id,
      activeCanvasId: targetCanvasId,
      viewMode: 'canvas',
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
    if (hasUnsavedChanges() && !await confirmCanvasLeave()) return undefined;
    const projectId = get().activeProjectId;
    if (!projectId) return undefined;
    workspaceNavSeq += 1;
    try {
      const canvas = await api.createCanvasFromTemplate(projectId, { templateId, name });
      const { project } = await api.getProject(projectId);
      set((state) => ({
        projects: state.projects.map((p) => (p.id === projectId ? project : p)),
        activeCanvasId: canvas.id,
        viewMode: 'canvas',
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
    const request = ++modelRequest;
    try {
      const { models, warnings } = await api.listModelsWithWarnings(opts);
      if (request === modelRequest && Array.isArray(models)) {
        set({ models, modelsLoaded: true, modelWarnings: warnings });
      }
      return true;
    } catch {
      // keep existing catalog
      return false;
    }
  },

  refreshAccount: async (refresh, opts) => {
    const reqId = ++accountRequest;
    try {
      const accountStatus = await api.getAccountStatus(refresh);
      if (reqId !== accountRequest) return get().accountStatus;
      set((state) => ({
        accountStatus,
        sessionExpired: accountStatus.signedIn ? false : state.sessionExpired,
      }));
      syncTrackingIdentity(accountStatus);
      if (!opts?.skipModels) {
        await get().refreshModels({ refresh });
      }
      return accountStatus;
    } catch {
      return null;
    }
  },

  selectOpenDesignWorkspace: async (workspaceId) => {
    cancelCloudBalanceRefresh();
    const reqId = ++accountRequest;
    try {
      const accountStatus = await api.selectAccountWorkspace(workspaceId);
      if (reqId !== accountRequest) return get().accountStatus;
      set({ accountStatus });
      syncTrackingIdentity(accountStatus);
      await get().refreshModels({ refresh: true });
      return accountStatus;
    } catch (err) {
      if (reqId === accountRequest) {
        get().pushToast(err instanceof Error ? err.message : 'Failed to switch workspace', 'error');
      }
      return null;
    }
  },

  markCheckoutOutbound: () => set({ pendingCheckoutRefresh: true }),
  clearSessionExpired: () => set({ sessionExpired: false }),
  handleReturnFromCheckout: async () => {
    if (!get().pendingCheckoutRefresh) return;
    set({ pendingCheckoutRefresh: false });
    // An active browser login already refreshes on the same focus event.
    if (stopLoginPoll?.isActive()) return;
    const attempt = loginAttempt;
    const reqId = ++accountRequest;
    const prev = get().accountStatus;
    try {
      const next = await api.getAccountStatus(true);
      if (attempt !== loginAttempt || reqId !== accountRequest) return;
      set((state) => ({
        accountStatus: next,
        sessionExpired: next.signedIn ? false : state.sessionExpired,
      }));
      syncTrackingIdentity(next);
      await get().refreshModels({ refresh: true });
      const changed =
        Boolean(next.signedIn) !== Boolean(prev?.signedIn) ||
        (next.plan ?? '') !== (prev?.plan ?? '');
      if (changed && next.signedIn) {
        get().pushToast(
          tx('已同步最新 OpenDesign 套餐权益，可继续生成', 'Synced your updated OpenDesign plan. Ready to continue.'),
          'success',
        );
      }
    } catch {
      // ignore transient refresh failure
    }
  },

  loginOpenDesign: async (opts) => {
    const hookId: OpenTvHookId = opts?.hookId ?? 'settings_account_signin';
    const entryId = parseTrackingUuid(opts?.entryId) ?? createTrackingEntryId();
    const entryOccurredAt = new Date().toISOString();
    trackUiClick('account', 'signin_click', {
      hook_id: hookId,
      entry_id: entryId,
      entry_occurred_at: entryOccurredAt,
    });
    cancelCloudBalanceRefresh();
    stopLoginPoll?.();
    set({ pendingCheckoutRefresh: false });
    const attempt = ++loginAttempt;
    const reqId = ++accountRequest;
    const accountStatus = await api.startAccountLogin({
      hookId,
      entryId,
      entryOccurredAt,
    });
    if (attempt !== loginAttempt || reqId !== accountRequest) return;
    set({ accountStatus, sessionExpired: false });
    syncTrackingIdentity(accountStatus);
    if (accountStatus.signedIn) {
      await get().refreshModels({ refresh: true });
    } else if (!accountStatus.error && accountStatus.connectorInstalled) {
      // Browser authorization often finishes after the login endpoint returns.
      stopLoginPoll = pollBrowserLogin(() =>
        checkBrowserLoginOnce({
          attempt,
          getLoginAttempt: () => loginAttempt,
          nextAccountRequest: () => ++accountRequest,
          getAccountRequest: () => accountRequest,
          isSignedIn: () => Boolean(get().accountStatus?.signedIn),
          fetchStatus: () => api.getAccountStatus(true),
          onSignedIn: async (status) => {
            set({ accountStatus: status, sessionExpired: false });
            syncTrackingIdentity(status);
            await get().refreshModels({ refresh: true });
          },
        }),
      );
    }
  },

  logoutOpenDesign: async () => {
    cancelCloudBalanceRefresh();
    stopLoginPoll?.();
    ++loginAttempt;
    const reqId = ++accountRequest;
    set({ pendingCheckoutRefresh: false, sessionExpired: false });
    trackUiClick('account', 'signout_click');
    try {
      const accountStatus = await api.logoutAccount();
      if (reqId !== accountRequest) return;
      set((state) => ({
        accountStatus,
        modelWarnings: state.modelWarnings.filter((w) => w.providerId !== 'opendesign-account'),
      }));
      syncTrackingIdentity(accountStatus);
      await get().refreshModels();
    } catch (err) {
      if (reqId === accountRequest) {
        get().pushToast(err instanceof Error ? err.message : 'Logout failed', 'error');
      }
    }
  },

  refreshAgents: async (refresh) => {
    try {
      const localAgents = await api.listLocalAgents(refresh);
      set({ localAgents: selectableAgents(localAgents), customAgents: localAgents.filter(a => a.isCustom) });
    } catch {
      // ignore
    }
  },

  addCustomAgent: async (agent) => {
    await api.saveCustomAgent(agent);
    await get().refreshAgents();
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
      if (patch.telemetryEnabled !== undefined || userSettings.telemetryEnabled === false) {
        syncTrackingConsent(Boolean(userSettings.telemetryEnabled));
      }
      return true;
    } catch (err) {
      get().pushToast(err instanceof Error ? err.message : 'Failed to save settings', 'error');
      return false;
    }
  },

  setDefaultModel: async (modality, modelId) => {
    const target =
      get().models.find((m) => m.id === modelId && m.modality === modality) ??
      get().models.find((m) => m.id === modelId);
    if (target && !isModelAvailable(target)) {
      const isZh = get().locale === 'zh-CN';
      get().pushToast(
        target.disabledReason
          || (tx('该模型当前不可用，无法设为默认。', 'This model is unavailable and cannot be set as default.')),
        'warning',
      );
      return false;
    }
    return get().updateUserSettings({
      defaultModels: { [modality]: modelId },
    });
  },

  setDefaultAgent: async (agentId, modelId, reasoning) => {
    await get().updateUserSettings({
      defaultAgent: {
        agentId: agentId || 'opentv-native',
        ...(modelId ? { modelId } : {}),
        ...(reasoning ? { reasoning } : {}),
      },
    });
  },

  inspectLocalAgent: async (agentId) => {
    try {
      const inspected = await api.inspectAgent(agentId);
      set((state) => ({
        localAgents: state.localAgents.map((a) => (a.id === inspected.id ? inspected : a)),
      }));
      return inspected;
    } catch (err) {
      get().pushToast(err instanceof Error ? err.message : '检查 Agent 失败', 'error');
      return null;
    }
  },

  loadAgentTasks: async () => {
    const before = get().agentTasks;
    try {
      const tasks = await api.listAgentTasks();
      set({ agentTasks: mergeAgentSnapshot(before, get().agentTasks, tasks) });
    } catch {
      // ignore
    }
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
    // SettingsPage commits route state only once navigation succeeds.
    navigateApp(buildSettingsPath(normalizeSettingsSection(section ?? get().settingsSection)));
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
    const before = get().sessions[projectId] ?? [];
    const beforeTasks = get().agentTasks;
    try {
      const list = await api.listAgentSessions(projectId);
      const sessions = mergeAgentSnapshot(before, get().sessions[projectId] ?? [], list);
      const projectName = get().projects.find(project => project.id === projectId)?.name;
      set((state) => ({
        sessions: { ...state.sessions, [projectId]: sessions },
        agentTasks: mergeAgentSnapshot(beforeTasks, state.agentTasks, [
          ...sessions.map(session => summarizeAgentSession(session, projectName)),
          ...state.agentTasks.filter(task => task.projectId !== projectId),
        ]),
        activeSessionId: {
          ...state.activeSessionId,
          [projectId]: state.activeSessionId[projectId] ?? sessions[0]?.id ?? '',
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
    const projectName = get().projects.find((p) => p.id === projectId)?.name;
    const summary = summarizeAgentSession(session, projectName);
    set((state) => ({
      sessions: {
        ...state.sessions,
        [projectId]: [session, ...(state.sessions[projectId] ?? [])],
      },
      activeSessionId: { ...state.activeSessionId, [projectId]: session.id },
      agentTasks: [summary, ...state.agentTasks.filter((t) => t.id !== session.id)],
    }));
    return session;
  },

  setActiveSession: (projectId, sessionId) => {
    set((state) => ({
      activeSessionId: { ...state.activeSessionId, [projectId]: sessionId },
    }));
  },

  updateAgentSession: async (projectId, sessionId, patch) => {
    try {
      const session = await api.updateAgentSession(projectId, sessionId, patch);
      const latest = newerSession(get(), session);
      if (latest) return latest;
      const projectName = get().projects.find((p) => p.id === projectId)?.name;
      const summary = summarizeAgentSession(session, projectName);
      set((state) => ({
        sessions: {
          ...state.sessions,
          [projectId]: (state.sessions[projectId] ?? []).map((s) => (s.id === sessionId ? session : s)),
        },
        agentTasks: [summary, ...state.agentTasks.filter((t) => t.id !== session.id)].sort((a, b) => {
          if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
          return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
        }),
      }));
      return session;
    } catch (err) {
      get().pushToast(err instanceof Error ? err.message : '更新会话失败', 'error');
      return null;
    }
  },

  deleteAgentSession: async (projectId, sessionId) => {
    try {
      await api.deleteAgentSession(projectId, sessionId);
      set((state) => {
        const remaining = (state.sessions[projectId] ?? []).filter((s) => s.id !== sessionId);
        const curActive = state.activeSessionId[projectId];
        return {
          sessions: { ...state.sessions, [projectId]: remaining },
          activeSessionId: {
            ...state.activeSessionId,
            [projectId]: curActive === sessionId ? remaining[0]?.id ?? '' : curActive,
          },
          agentTasks: state.agentTasks.filter((t) => t.id !== sessionId),
        };
      });
    } catch (err) {
      get().pushToast(err instanceof Error ? err.message : '删除会话失败', 'error');
    }
  },

  startAgentTurn: async (projectId, sessionId, payload) => {
    const targetCanvasId =
      (get().activeProjectId === projectId ? get().activeCanvasId : undefined) ??
      get().sessions[projectId]?.find((s) => s.id === sessionId)?.canvasId ??
      get().projects.find((p) => p.id === projectId)?.activeCanvasId ??
      undefined;
    try {
      const res = await api.startAgentTurn(projectId, sessionId, {
        ...payload,
        canvasId: targetCanvasId,
      });
      if (res.session) {
        if (newerSession(get(), res.session)) return;
        const projectName = get().projects.find((p) => p.id === projectId)?.name;
        const summary = summarizeAgentSession(res.session, projectName);
        set((state) => ({
          sessions: {
            ...state.sessions,
            [projectId]: (state.sessions[projectId] ?? []).some((s) => s.id === sessionId)
              ? (state.sessions[projectId] ?? []).map((s) => (s.id === sessionId ? res.session : s))
              : [res.session, ...(state.sessions[projectId] ?? [])],
          },
          agentTasks: [summary, ...state.agentTasks.filter((t) => t.id !== res.session.id)],
        }));
      }
    } catch (err) {
      if (payload.agentId && payload.agentId !== 'opentv-native') void get().refreshAgents();
      const msg = err instanceof Error ? err.message : '发送消息失败';
      get().pushToast(msg, 'error', linkBilling(err));
    }
  },

  stopAgentSession: async (projectId, sessionId) => {
    try {
      const session = await api.stopAgentSession(projectId, sessionId);
      if (newerSession(get(), session)) return;
      const projectName = get().projects.find((p) => p.id === projectId)?.name;
      const summary = summarizeAgentSession(session, projectName);
      set((state) => ({
        sessions: {
          ...state.sessions,
          [projectId]: (state.sessions[projectId] ?? []).map((s) => (s.id === sessionId ? session : s)),
        },
        agentTasks: [summary, ...state.agentTasks.filter((t) => t.id !== session.id)],
      }));
    } catch (err) {
      get().pushToast(err instanceof Error ? err.message : '停止任务失败', 'error');
    }
  },

  approveAgentAction: async (projectId, sessionId, approvalId, decision) => {
    try {
      const session = await api.approveAgentAction(projectId, sessionId, approvalId, decision);
      if (newerSession(get(), session)) return;
      set((state) => ({
        sessions: {
          ...state.sessions,
          [projectId]: (state.sessions[projectId] ?? []).map((s) => (s.id === sessionId ? session : s)),
        },
      }));
    } catch (err) {
      get().pushToast(err instanceof Error ? err.message : '确认操作失败', 'error');
    }
  },

  enqueueAgentMessage: async (projectId, sessionId, payload) => {
    try {
      const session = await api.enqueueAgentMessage(projectId, sessionId, payload);
      if (newerSession(get(), session)) return;
      set((state) => ({
        sessions: {
          ...state.sessions,
          [projectId]: (state.sessions[projectId] ?? []).map((s) => (s.id === sessionId ? session : s)),
        },
      }));
    } catch (err) {
      get().pushToast(err instanceof Error ? err.message : '加入队列失败', 'error');
    }
  },

  updateQueuedAgentMessage: async (projectId, sessionId, queueId, content) => {
    try {
      const session = await api.updateQueuedAgentMessage(projectId, sessionId, queueId, content);
      if (newerSession(get(), session)) return;
      set((state) => ({
        sessions: {
          ...state.sessions,
          [projectId]: (state.sessions[projectId] ?? []).map((s) => (s.id === sessionId ? session : s)),
        },
      }));
    } catch (err) {
      get().pushToast(err instanceof Error ? err.message : '更新排队消息失败', 'error');
    }
  },

  deleteQueuedAgentMessage: async (projectId, sessionId, queueId) => {
    try {
      const session = await api.deleteQueuedAgentMessage(projectId, sessionId, queueId);
      if (newerSession(get(), session)) return;
      set((state) => ({
        sessions: {
          ...state.sessions,
          [projectId]: (state.sessions[projectId] ?? []).map((s) => (s.id === sessionId ? session : s)),
        },
      }));
    } catch (err) {
      get().pushToast(err instanceof Error ? err.message : '移除排队消息失败', 'error');
    }
  },

  sendQueuedAgentMessageNow: async (projectId, sessionId, queueId) => {
    try {
      const res = await api.sendQueuedAgentMessageNow(projectId, sessionId, queueId);
      if (newerSession(get(), res.session)) return;
      set((state) => ({
        sessions: {
          ...state.sessions,
          [projectId]: (state.sessions[projectId] ?? []).map((s) => (s.id === sessionId ? res.session : s)),
        },
      }));
    } catch (err) {
      get().pushToast(err instanceof Error ? err.message : '立即发送失败', 'error');
    }
  },

  compactAgentSession: async (projectId, sessionId) => {
    try {
      const session = await api.compactAgentSession(projectId, sessionId);
      if (newerSession(get(), session)) return;
      set((state) => ({
        sessions: {
          ...state.sessions,
          [projectId]: (state.sessions[projectId] ?? []).map((s) => (s.id === sessionId ? session : s)),
        },
      }));
      get().pushToast('已压缩会话上下文', 'success');
    } catch (err) {
      get().pushToast(err instanceof Error ? err.message : '压缩上下文失败', 'error');
    }
  },

  rateAgentTurn: async (projectId, sessionId, messageId, feedback) => {
    try {
      const session = await api.rateAgentTurn(projectId, sessionId, messageId, feedback);
      if (newerSession(get(), session)) return;
      set((state) => ({
        sessions: {
          ...state.sessions,
          [projectId]: (state.sessions[projectId] ?? []).map((s) => (s.id === sessionId ? session : s)),
        },
      }));
    } catch (err) {
      get().pushToast(err instanceof Error ? err.message : '提交反馈失败', 'error');
    }
  },

  openAgentTask: async (projectId, sessionId) => {
    if (get().activeProjectId !== projectId || get().route !== 'workspace') {
      if (!(await get().openProject(projectId)).ok) return;
    }
    await get().loadSessions(projectId);
    set((state) => ({
      route: 'workspace',
      activeSessionId: { ...state.activeSessionId, [projectId]: sessionId },
      agentDock: state.agentDock === 'closed' ? 'sidebar' : state.agentDock,
    }));
  },

  requestFocusNode: (nodeId) => set({ focusNodeId: nodeId }),

  openFilePreview: (projectId, filePath, line) => set({ filePreview: { projectId, path: filePath, line } }),

  closeFilePreview: () => set({ filePreview: null }),

  sendAgentMessage: async (projectId, sessionId, payload) => {
    const currentSession = (get().sessions[projectId] ?? []).find((s) => s.id === sessionId);
    const effectiveAgentId = payload.agentId ?? currentSession?.agentId;
    if (
      needsProviderSetupForAgent(
        effectiveAgentId,
        get().accountStatus,
        get().providers,
        get().bootstrapped,
      )
    ) {
      trackUiClick('overlay', 'open_modal', { modal_kind: 'provider-setup', trigger: 'agent_message' });
      set({
        modal: {
          kind: 'provider-setup',
          pendingAction: {
            kind: 'agent-message',
            projectId,
            sessionId,
            content: payload.content,
            agentId: effectiveAgentId,
            modelId: payload.modelId ?? currentSession?.modelId,
            mode: payload.mode ?? currentSession?.mode,
          },
        },
      });
      return;
    }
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

    blockingAgentSessions.set(sessionId, (blockingAgentSessions.get(sessionId) ?? 0) + 1);
    try {
      const res = await api.sendAgentMessage(projectId, sessionId, {
        ...payload,
        canvasId: targetCanvasId,
      });
      if (res.session && !newerSession(get(), res.session)) {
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
        refreshRemoteCanvas(projectId, targetCanvasId);
      }
      void get().refreshProjectAssets(projectId);
    } catch (err) {
      // Discovery may have replaced the startup catalog while the picker was open.
      // Read its cached result without re-running probes or replaying the user's turn.
      if (payload.agentId && payload.agentId !== 'opentv-native') void get().refreshAgents();
      const msg = err instanceof Error ? err.message : 'Agent request failed';
      const billing = linkBilling(err);
      if (billing) {
        await get().loadSessions(projectId);
        if (showsBillingCard(get(), projectId, sessionId)) return;
      }
      get().pushToast(msg, 'error', billing);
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
    } finally {
      const remaining = (blockingAgentSessions.get(sessionId) ?? 1) - 1;
      if (remaining <= 0) blockingAgentSessions.delete(sessionId);
      else blockingAgentSessions.set(sessionId, remaining);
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

  openModal: (kind, section, hookId) => {
    trackUiClick('overlay', 'open_modal', {
      modal_kind: kind,
      ...(hookId ? { hook_id: hookId } : {}),
    });
    if (kind === 'settings') {
      get().openSettings(section ?? 'providers');
    } else if (kind === 'export') {
      set({ modal: { kind: 'export', tab: section === 'bundle' ? 'bundle' : 'video' } });
    } else if (kind === 'sculta-3d') {
      set({ modal: { kind: 'sculta-3d', initialAssetPath: section } });
    } else {
      set({ modal: { kind } as ModalState });
    }
  },
  closeModal: () => set({ modal: null }),

  pushToast: (message, kind = 'info', billing) => {
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const description = billing ? createElement(BillingNotice, { billing, zh: get().locale === 'zh-CN' }) : message;
    set((state) => ({ toasts: [...state.toasts, { id, kind, message: description }] }));
    if (billing) return;
    window.setTimeout(() => {
      get().dismissToast(id);
    }, 4200);
  },

  dismissToast: (id) =>
    set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) })),

  handleAppEvent: (event) => {
    const state = get();
    if (event.type === 'connected') {
      void state.loadAgentTasks();
      if (state.activeProjectId) void state.loadSessions(state.activeProjectId);
      return;
    }
    if (event.type === 'project:updated') {
      void state.refreshProjects();
      return;
    }

    if (event.type === 'canvas:updated' && event.projectId && event.canvasId) {
      const canvas = event.payload?.canvas as CanvasDocument | undefined;
      if (canvas) {
        applyRemoteCanvas(event.projectId, event.canvasId, canvas);
      } else if (state.activeProjectId === event.projectId && state.activeCanvasId === event.canvasId) {
        refreshRemoteCanvas(event.projectId, event.canvasId);
      }
      return;
    }

    if (event.type === 'node:updated' && event.projectId && event.canvasId && event.nodeId) {
      const updatedNode = event.payload?.node as CanvasNode | undefined;
      if (updatedNode) {
        const key = canvasKey(event.projectId, event.canvasId);
        const existing = state.canvases[key];
        if (hasUnsavedChanges(key)) return deferRefresh(event.projectId, event.canvasId);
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
        if (job.status === 'completed' && get().accountStatus?.signedIn) {
          scheduleCloudBalanceRefresh(() => {
            void get().refreshAccount(true, { skipModels: true });
          });
        }
        if (event.projectId && event.canvasId) {
          refreshRemoteCanvas(event.projectId, event.canvasId);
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
      const billing = event.type === 'agent:error' ? parseLinkBilling(event.payload?.billing) : undefined;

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

      if (event.type === 'agent:error' && billing && !blockingAgentSessions.has(event.sessionId)
        && !showsBillingCard(state, event.projectId, event.sessionId)) {
        state.pushToast(errMsg || 'Agent request failed', 'error', billing);
      }

      if (event.type === 'agent:done') {
        void state.loadSessions(event.projectId);
        const sessCanvasId =
          event.canvasId ??
          state.sessions[event.projectId]?.find((s) => s.id === event.sessionId)?.canvasId ??
          (state.activeProjectId === event.projectId ? state.activeCanvasId : undefined) ??
          state.projects.find((p) => p.id === event.projectId)?.activeCanvasId;
        if (sessCanvasId) {
          refreshRemoteCanvas(event.projectId, sessCanvasId);
        }
        void state.refreshProjectAssets(event.projectId);
      }
    }

    if (event.type === 'agent:session' && event.projectId) {
      const deletedId = event.payload?.deleted ? (event.payload?.sessionId as string | undefined) : undefined;
      if (deletedId) {
        set((s) => ({
          sessions: {
            ...s.sessions,
            [event.projectId!]: (s.sessions[event.projectId!] ?? []).filter((sess) => sess.id !== deletedId),
          },
          agentTasks: s.agentTasks.filter((t) => t.id !== deletedId),
        }));
        return;
      }

      const incoming = event.payload?.session as AgentSession | undefined;
      if (!incoming || newerSession(state, incoming)) return;
      const projectName = state.projects.find((p) => p.id === incoming.projectId)?.name;
      const summary = summarizeAgentSession(incoming, projectName);

      set((s) => {
        const prevList = s.sessions[incoming.projectId] ?? [];
        const exists = prevList.some((sess) => sess.id === incoming.id);
        const nextList = exists
          ? prevList.map((sess) => (sess.id === incoming.id ? incoming : sess))
          : [incoming, ...prevList];
        return {
          sessions: { ...s.sessions, [incoming.projectId]: nextList },
          agentTasks: [summary, ...s.agentTasks.filter((t) => t.id !== incoming.id)].sort((a, b) => {
            if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
            return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
          }),
        };
      });

      if (incoming.state === 'failed' && incoming.agentId !== 'opentv-native') {
        const previous = state.sessions[incoming.projectId]?.find(s => s.id === incoming.id);
        if (previous?.state !== 'failed') void state.refreshAgents();
      }

      if (incoming.state === 'idle' || incoming.state === 'waiting') {
        const sessCanvasId =
          incoming.canvasId ??
          (state.activeProjectId === incoming.projectId ? state.activeCanvasId : undefined) ??
          state.projects.find((p) => p.id === incoming.projectId)?.activeCanvasId;
        if (sessCanvasId) {
          refreshRemoteCanvas(incoming.projectId, sessCanvasId);
        }
        void state.refreshProjectAssets(incoming.projectId);
      }
    }
  },
}));

useAppStore.subscribe((state, previous) => {
  if (state.canvases === previous.canvases) return;
  const current = state.getActiveCanvas();
  if (current) rememberCanvasBase(previous.canvases[canvasKey(current.projectId, current.id)], current);
});

export function useAgentTextModels(agentId: 'opentv-native', selected?: string): ReturnType<typeof selectTextModels>;
export function useAgentTextModels(agentId: string, selected?: string): {
  textModels: (Pick<ModelDescriptor, 'id' | 'displayName'> & Partial<ModelDescriptor>)[];
  selectedModelId: string;
};
export function useAgentTextModels(agentId: string, selected?: string) {
  const agent = useAppStore(s => s.localAgents.find(a => a.id === agentId));
  const defaultAgent = useAppStore(s => s.userSettings.defaultAgent);
  const models = useAppStore((s) => s.models);
  const providers = useAppStore((s) => s.providers);
  const signedIn = useAppStore((s) => s.accountStatus?.signedIn);
  const preferred = useAppStore((s) => s.userSettings.defaultModels?.text);
  return useMemo(
    () => agentId === 'opentv-native'
      ? selectTextModels(models, providers, signedIn, preferred, selected)
      : selectCliModels(agent, selected, defaultAgent?.agentId === agentId ? defaultAgent.modelId : undefined),
    [models, providers, signedIn, preferred, selected, agentId, agent, defaultAgent],
  );
}

function selectTextModels(
  models: ModelDescriptor[],
  providers: ProviderConfig[],
  signedIn?: boolean,
  preferred?: string,
  selected?: string,
) {
  const text = models.filter((m) => m.modality === 'text' && (signedIn || m.providerKind !== 'opendesign-account'));
  const atlas = providers.find((p) => p.kind === 'atlascloud' && p.enabled && p.hasApiKey);
  const scoped = signedIn && !atlas ? text.filter((m) => m.providerKind !== 'atlascloud') : text;
  const available = scoped.filter(isModelAvailable);
  const unavailable = scoped.filter((m) => !isModelAvailable(m));
  const textModels = [...available, ...unavailable];
  const account = available.find((m) => m.providerKind === 'opendesign-account' && m.isDefault)
    ?? available.find((m) => m.providerKind === 'opendesign-account');
  const model = available.find((m) => m.id === selected)
    ?? available.find((m) => m.id === preferred)
    ?? (atlas && available.find((m) => m.providerId === atlas.id))
    ?? account ?? available[0];
  return { textModels, selectedModelId: model?.id ?? '' };
}

export function previewDefaultNodeAspectRatio(
  nodeType: NodeType,
  requestedMode?: string,
): AspectRatio | undefined {
  const state = useAppStore.getState();
  const project = state.getActiveProject();
  return makeDefaultNodeData(
    nodeType,
    project?.aspectRatio ?? state.defaultAspectRatio,
    state,
    requestedMode,
  ).aspectRatio;
}

export function useI18n(): TranslationDict {
  const locale = useAppStore((s) => s.locale);
  return getTranslations(locale);
}
