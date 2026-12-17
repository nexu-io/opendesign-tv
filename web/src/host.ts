import { storageGroups, type StorageAction, type StorageGroup } from '../../shared/storage.ts';
import type {
  CapabilityId, HostInvokeResult, UniversalHostBridge,
} from '@opendesignai/contracts';
import { parseUiLocale, type UiLocale } from '../../shared/ui-preferences.ts';
import type { ShellSdk } from '@opendesignai/shell-sdk';

export type ClientPlatform = 'darwin' | 'win32' | 'linux';
type Theme = 'dark' | 'light';
type ThemeSource = Theme | 'system';
type SelectFolder = () => Promise<string | null>;
type OpenResult = { ok: boolean; error?: string };

export interface NativePermissionSnapshot {
  supported: boolean;
  accessibility: boolean;
  screenCapture: boolean;
  microphone: boolean;
  appPath: string | null;
}

interface Preload {
  platform?: ClientPlatform;
  insetLeft?: number;
  insetRight?: number;
  titleBarHeight?: number;
  storage?: StorageAction;
  selectFolder?: SelectFolder;
  getAppInfo?: () => Promise<unknown>;
  openLogsDir?: () => Promise<void>;
  exportDiagnostics?: (client?: unknown) => Promise<void>;
  rendererError?: (reason: unknown, fault: unknown) => Promise<void>;
  checkForUpdates?: () => Promise<void>;
  subscribeUpdateChecking?: (callback: (checking: boolean) => void) => () => void;
  subscribeUpdateReady?: (callback: (state: unknown) => void) => () => void;
  updateReadyAction?: (action: UpdateReadyAction, version: string, source?: 'banner' | 'settings') => Promise<void>;
  switchApiEnvironment?: (environment: 'test' | 'prod') => Promise<void>;
  windowMinimize?: () => Promise<void>;
  windowToggleMaximize?: () => Promise<void>;
  windowClose?: () => Promise<void>;
  getWindowState?: () => Promise<{ isFullScreen?: boolean }>;
  subscribeWindowState?: (callback: (state: { isFullScreen?: boolean }) => void) => () => void;
  setLocale?: (locale: UiLocale) => Promise<void>;
  setTheme?: (theme: Theme, themeSource?: ThemeSource) => Promise<void>;
  openExternal?: (url: string) => Promise<OpenResult>;
  subscribeMenuActions?: (callback: (action: string) => void) => () => void;
  getNativePermissions?: () => Promise<NativePermissionSnapshot>;
  openPermissionGuide?: (pane: 'accessibility' | 'screen', locale?: string) => Promise<NativePermissionSnapshot>;
  closePermissionGuide?: () => Promise<void>;
  relaunchApp?: () => Promise<void>;
}

interface WindowControlsOverlayLike {
  visible?: boolean;
  getTitlebarAreaRect?: () => { x: number; y: number; width: number; height: number };
  addEventListener?: (type: 'geometrychange', listener: () => void) => void;
  removeEventListener?: (type: 'geometrychange', listener: () => void) => void;
}

interface HostWindow {
  __OPENTV_DESKTOP__?: Preload;
  opentvDesktop?: { selectFolder?: SelectFolder };
  innerWidth?: number;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
  navigator?: Pick<Navigator, 'platform' | 'userAgent'> & {
    windowControlsOverlay?: WindowControlsOverlayLike;
  };
}

// Local extensions. The platform's chrome@1 does not define desktop IPC methods.
export const folder = 'opentv.folder@1';
export const external = 'opentv.external@1';
export const nativeLocale = 'opentv.locale@1';
export const nativeTheme = 'opentv.theme@1';
export const menu = 'opentv.menu@1';
export const nativeCanvasFlush = 'opentv.nativeCanvasFlush@1';
export const projectShortcuts = 'opentv.projectShortcuts@1';
export const apiEnvironment = 'opentv.apiEnvironment@1';
export const diagnostics = 'opentv.diagnostics@1';
export const appUpdates = 'opentv.updates@1';
export const storage = 'opentv.storage@1';
export const appInfo = 'opentv.appInfo@1';
export const windowControls = 'opentv.window@1';
export const titleBar = 'opentv.titleBar@1';
export const nativePermissions = 'opentv.nativePermissions@1';

export interface WindowChromeState {
  overlay: boolean;
  insetLeft: number;
  insetRight: number;
  titleBarHeight: number;
  isFullScreen: boolean;
}

export const EMPTY_WINDOW_CHROME: WindowChromeState = {
  overlay: false,
  insetLeft: 0,
  insetRight: 0,
  titleBarHeight: 0,
  isFullScreen: false,
};

export type UpdateReadyAction = 'shown' | 'later' | 'restart';
// A downloaded and verified desktop update. `dismissed` only hides the notice.
export interface UpdateReadyState { version: string; dismissed: boolean }

export function parseUpdateReady(value: unknown): UpdateReadyState | null {
  if (!value || typeof value !== 'object') return null;
  const { version, dismissed } = value as Record<string, unknown>;
  return typeof version === 'string' && /^v?\d+\.\d+\.\d+[\w.+-]{0,48}$/.test(version) && typeof dismissed === 'boolean'
    ? { version, dismissed } : null;
}
export interface ProductHost extends UniversalHostBridge {
  available: ShellSdk['available'];
  platform: ClientPlatform;
  surface: 'web' | 'desktop';
  insets?: { paddingLeft?: number; paddingRight?: number };
  windowChrome?: () => WindowChromeState;
}

function clientPlatform(nav?: HostWindow['navigator']): ClientPlatform {
  const raw = `${nav?.platform ?? ''} ${nav?.userAgent ?? ''}`.toLowerCase();
  if (raw.includes('mac')) return 'darwin';
  if (raw.includes('win')) return 'win32';
  return 'linux';
}

const noop = () => {};
type Handler = (params: Record<string, unknown>) => Promise<HostInvokeResult> | HostInvokeResult;
interface Provider {
  id: CapabilityId;
  methods: Record<string, Handler>;
  events?: string[];
}
const invalid = { ok: false, error: { code: 'INVALID_PARAMS', message: 'Invalid host parameters' } } as const;
const hostOk = (data: unknown): HostInvokeResult => ({ ok: true, data });

export function createStandaloneHost(win?: HostWindow): ProductHost {
  const desktop = win?.__OPENTV_DESKTOP__;
  const select = desktop?.selectFolder ?? win?.opentvDesktop?.selectFolder;
  const platform = desktop?.platform ?? clientPlatform(win?.navigator);
  const insets = desktop
    ? platform === 'win32'
      ? { paddingRight: desktop.insetRight ?? 138 }
      : { paddingLeft: desktop.insetLeft ?? (platform === 'darwin' ? 76 : 0) }
    : undefined;

  let isFullScreen = false;
  const computeChromeState = (fullScreen: boolean): WindowChromeState => {
    if (!desktop || fullScreen) {
      return { overlay: false, insetLeft: 0, insetRight: 0, titleBarHeight: 0, isFullScreen: fullScreen };
    }
    if (platform === 'win32') {
      const wco = win?.navigator?.windowControlsOverlay;
      const winWidth = win?.innerWidth ?? 0;
      if (wco?.visible && typeof wco.getTitlebarAreaRect === 'function' && winWidth > 0) {
        const rect = wco.getTitlebarAreaRect();
        if (rect && rect.width > 0 && rect.height > 0) {
          const insetLeft = Math.max(0, Math.round(rect.x));
          const insetRight = Math.max(0, Math.round(winWidth - (rect.x + rect.width)));
          const titleBarHeight = Math.max(36, Math.round(rect.height));
          if (insetLeft > 0 || insetRight > 0) {
            return { overlay: true, insetLeft, insetRight, titleBarHeight, isFullScreen: false };
          }
        }
      }
      const right = Math.max(0, desktop.insetRight ?? 138);
      return {
        overlay: right > 0,
        insetLeft: 0,
        insetRight: right,
        titleBarHeight: right > 0 ? (desktop.titleBarHeight ?? 40) : 0,
        isFullScreen: false,
      };
    }
    if (platform === 'darwin') {
      const left = Math.max(0, desktop.insetLeft ?? 76);
      return {
        overlay: left > 0,
        insetLeft: left,
        insetRight: 0,
        titleBarHeight: left > 0 ? (desktop.titleBarHeight ?? 40) : 0,
        isFullScreen: false,
      };
    }
    const left = Math.max(0, desktop.insetLeft ?? 0);
    const right = Math.max(0, desktop.insetRight ?? 0);
    const overlay = left > 0 || right > 0;
    return {
      overlay,
      insetLeft: left,
      insetRight: right,
      titleBarHeight: overlay ? (desktop.titleBarHeight ?? 40) : 0,
      isFullScreen: false,
    };
  };

  const providers: Provider[] = [];
  // Electron calls flushCanvasSaves before showing its native discard dialog.
  if (desktop) providers.push({ id: nativeCanvasFlush, methods: {} });
  // These shells delegate Ctrl+N/O to the renderer so it can check focus and overlays.
  if (desktop?.platform === 'win32' || desktop?.platform === 'linux') {
    providers.push({ id: projectShortcuts, methods: {} });
  }
  const { getAppInfo, setLocale, setTheme, openExternal, subscribeMenuActions } = desktop ?? {};
  if (typeof select === 'function') providers.push({ id: folder, methods: { selectFolder: async () => hostOk(await select()) } });
  if (insets) {
    providers.push({
      id: titleBar,
      methods: {
        getInsets: () => hostOk(insets),
        getChromeState: () => hostOk(computeChromeState(isFullScreen)),
      },
      events: ['change'],
    });
  }
  const switchEnvironment = desktop?.switchApiEnvironment;
  if (switchEnvironment) {
    providers.push({
      id: apiEnvironment,
      methods: {
        async switchApiEnvironment({ environment }) {
          if (environment !== 'prod' && environment !== 'test') return invalid;
          await switchEnvironment(environment);
          return hostOk(null);
        },
      },
    });
  }
  const { exportDiagnostics, rendererError, openLogsDir } = desktop ?? {};
  if (exportDiagnostics && rendererError && openLogsDir) providers.push({
    id: diagnostics,
    methods: {
      openLogs: async () => hostOk(await openLogsDir()),
      export: async ({ client }) => hostOk(await exportDiagnostics(client)),
      error: async ({ reason, fault }) => hostOk(await rendererError(reason, fault)),
    },
  });
  const manageStorage = desktop?.storage;
  if (manageStorage) {
    providers.push({
      id: storage,
      methods: {
        async manage({ command, group }) {
          if (command === 'scan') return hostOk(await manageStorage(command));
          if ((command !== 'clean' && command !== 'reveal') || !storageGroups.includes(group as StorageGroup)) return invalid;
          return hostOk(await manageStorage(command, group as StorageGroup));
        },
      },
    });
  }
  const { checkForUpdates, subscribeUpdateChecking, subscribeUpdateReady, updateReadyAction } = desktop ?? {};
  if (typeof checkForUpdates === 'function') {
    const methods: Record<string, Handler> = { checkForUpdates: async () => hostOk(await checkForUpdates()) };
    if (typeof updateReadyAction === 'function') {
      methods.readyAction = async ({ action, version, source }) => {
        if ((action !== 'shown' && action !== 'later' && action !== 'restart') || typeof version !== 'string' ||
            (source !== undefined && source !== 'banner' && source !== 'settings')) return invalid;
        await updateReadyAction(action, version, source);
        return hostOk(null);
      };
    }
    providers.push({
      id: appUpdates,
      methods,
      events: [
        ...(subscribeUpdateChecking ? ['checking'] : []),
        ...(subscribeUpdateReady && updateReadyAction ? ['ready'] : []),
      ],
    });
  }
  if (typeof getAppInfo === 'function') providers.push({ id: appInfo, methods: { getAppInfo: async () => hostOk(await getAppInfo()) } });
  if (typeof setLocale === 'function') {
    providers.push({
      id: nativeLocale,
      methods: {
        async setLocale({ locale }) {
          const preference = parseUiLocale(locale);
          if (!preference || preference !== locale) return invalid;
          await setLocale(preference);
          return hostOk(null);
        },
      },
    });
  }
  if (typeof setTheme === 'function') {
    providers.push({
      id: nativeTheme,
      methods: {
        async setTheme({ theme, source }) {
          if (theme !== 'dark' && theme !== 'light') return invalid;
          if (source !== undefined && source !== 'dark' && source !== 'light' && source !== 'system') {
            return invalid;
          }
          if (source !== undefined) {
            await setTheme(theme, source);
          } else {
            await setTheme(theme);
          }
          return hostOk(null);
        },
      },
    });
  }
  if (typeof openExternal === 'function') {
    providers.push({
      id: external,
      methods: { openExternal: async ({ url }) => typeof url === 'string' ? hostOk(await openExternal(url)) : invalid },
    });
  }
  const controls: Record<string, Handler> = {};
  for (const method of ['windowMinimize', 'windowToggleMaximize', 'windowClose'] as const) {
    const run = desktop?.[method];
    if (typeof run !== 'function') continue;
    controls[method] = async () => {
      await run();
      return hostOk(null);
    };
  }
  if (Object.keys(controls).length) providers.push({ id: windowControls, methods: controls });
  const { getNativePermissions, openPermissionGuide, closePermissionGuide, relaunchApp } = desktop ?? {};
  if (typeof getNativePermissions === 'function') {
    const permMethods: Record<string, Handler> = {
      getStatus: async () => hostOk(await getNativePermissions()),
    };
    if (typeof openPermissionGuide === 'function') {
      permMethods.openGuide = async ({ pane, locale }) => {
        const target = pane === 'screen' ? 'screen' : 'accessibility';
        const lang = typeof locale === 'string' ? locale : undefined;
        return hostOk(await openPermissionGuide(target, lang));
      };
    }
    if (typeof closePermissionGuide === 'function') {
      permMethods.closeGuide = async () => {
        await closePermissionGuide();
        return hostOk(null);
      };
    }
    if (typeof relaunchApp === 'function') {
      permMethods.relaunch = async () => {
        await relaunchApp();
        return hostOk(null);
      };
    }
    providers.push({ id: nativePermissions, methods: permMethods });
  }
  if (typeof subscribeMenuActions === 'function') providers.push({ id: menu, methods: {}, events: ['action'] });

  return {
    platform, insets, surface: desktop ? 'desktop' : 'web',
    windowChrome: () => computeChromeState(isFullScreen),
    info: async () => ({
      // A legacy folder picker alone does not establish a desktop surface.
      hostKind: desktop ? 'electron' : 'web',
      // The standalone preload has no platform shell version.
      shellVersion: '0.0.0', specVersion: '1', product: 'opentv',
    }),
    capabilities: async () => providers.map(({ id, methods, events }) => ({
      name: id.split('@')[0], version: '1.0.0', status: 'available',
      methods: Object.keys(methods), events: events?.slice() ?? [],
    })),
    available: id => providers.some(provider => provider.id === id),
    async invoke<T>(id: string, method: string, params: Record<string, unknown> = {}): Promise<HostInvokeResult<T>> {
      const provider = providers.find(provider => provider.id === id);
      if (!provider || !Object.hasOwn(provider.methods, method)) {
        return { ok: false, error: { code: 'UNSUPPORTED', message: 'Unavailable host method' } };
      }
      if (!params || typeof params !== 'object' || Array.isArray(params)) return invalid;
      try {
        return await provider.methods[method](params) as HostInvokeResult<T>;
      } catch {
        return { ok: false, error: { code: 'EXEC_FAILED', message: 'Native call failed' } };
      }
    },
    subscribe(id, event, callback) {
      if (id === titleBar && event === 'change') {
        if (!desktop) return noop;
        let disposed = false;
        let current = computeChromeState(isFullScreen);
        const emit = () => {
          if (disposed) return;
          const next = computeChromeState(isFullScreen);
          if (
            next.overlay !== current.overlay ||
            next.insetLeft !== current.insetLeft ||
            next.insetRight !== current.insetRight ||
            next.titleBarHeight !== current.titleBarHeight ||
            next.isFullScreen !== current.isFullScreen
          ) {
            current = next;
            callback(next);
          }
        };
        let unsubWinState: (() => void) | undefined;
        try {
          unsubWinState = desktop.subscribeWindowState?.((state) => {
            isFullScreen = Boolean(state?.isFullScreen);
            emit();
          });
        } catch {
          unsubWinState = undefined;
        }
        try {
          void desktop.getWindowState?.().then((state) => {
            if (disposed) return;
            isFullScreen = Boolean(state?.isFullScreen);
            emit();
          }).catch(() => undefined);
        } catch {
          // Ignore preload invocation errors.
        }
        const wco = platform === 'win32' ? win?.navigator?.windowControlsOverlay : undefined;
        const onGeometryChange = () => emit();
        const onResize = () => {
          if (wco?.visible) emit();
        };
        if (wco && typeof wco.addEventListener === 'function') {
          wco.addEventListener('geometrychange', onGeometryChange);
        }
        if (platform === 'win32' && typeof win?.addEventListener === 'function') {
          win.addEventListener('resize', onResize);
        }
        return () => {
          disposed = true;
          try {
            unsubWinState?.();
          } catch {
            // Ignore unsubscribe errors.
          }
          if (wco && typeof wco.removeEventListener === 'function') {
            wco.removeEventListener('geometrychange', onGeometryChange);
          }
          if (platform === 'win32' && typeof win?.removeEventListener === 'function') {
            win.removeEventListener('resize', onResize);
          }
        };
      }
      try {
        if (id === appUpdates && event === 'checking' && checkForUpdates) return subscribeUpdateChecking?.(callback) ?? noop;
        if (id === appUpdates && event === 'ready' && checkForUpdates && updateReadyAction) {
          return subscribeUpdateReady?.(state => callback(parseUpdateReady(state))) ?? noop;
        }
        if (id === menu && event === 'action') return subscribeMenuActions?.(callback) ?? noop;
        return noop;
      } catch {
        return noop;
      }
    },
  };
}

export function readWindowChrome(host: ProductHost = getHost()): WindowChromeState {
  if (!host.available(titleBar) || host.surface !== 'desktop') {
    return EMPTY_WINDOW_CHROME;
  }
  if (typeof host.windowChrome === 'function') {
    return host.windowChrome();
  }
  const insetLeft = Math.max(0, host.insets?.paddingLeft ?? 0);
  const insetRight = Math.max(0, host.insets?.paddingRight ?? 0);
  const overlay = insetLeft > 0 || insetRight > 0;
  return {
    overlay,
    insetLeft,
    insetRight,
    titleBarHeight: overlay ? 40 : 0,
    isFullScreen: false,
  };
}

declare const __OPENTV_MOUNTED__: boolean;

// Never probe a shell's preload when an explicit product host is present.
let current: ProductHost | undefined;

export function getHost(): ProductHost {
  if (!current) {
    if (typeof __OPENTV_MOUNTED__ !== 'undefined' && __OPENTV_MOUNTED__) {
      throw new Error('OpenDesign TV host is not bound');
    }
    try {
      current = createStandaloneHost(typeof window === 'undefined' ? undefined : window as HostWindow);
    } catch {
      current = createStandaloneHost();
    }
  }
  return current;
}

export function bindHost(host: ProductHost) {
  current = host;
  return () => {
    if (current === host) current = undefined;
  };
}

// The shell supplies a bridge, never a standalone preload. Forward methods
// with their receiver intact, including bridges implemented as class instances.
export function bindShellHost(sdk: ShellSdk) {
  const { bridge } = sdk;
  return bindHost({
    surface: 'web',
    platform: clientPlatform(window.navigator),
    available: id => sdk.available(id),
    info: () => bridge.info(),
    capabilities: () => bridge.capabilities(),
    invoke: (...args) => bridge.invoke(...args),
    subscribe: (...args) => bridge.subscribe(...args),
  });
}
