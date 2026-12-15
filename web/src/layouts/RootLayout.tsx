import { useCanvasLeaveGuard } from './useCanvasLeaveGuard';
import { useEffect } from 'react';
import { AlertTriangle, LogIn } from 'lucide-react';
import { Alert } from 'open-design-ui/alert';
import { Button } from 'open-design-ui/button';
import { Outlet, useLocation, useNavigate } from 'react-router';
import { subscribeEvents } from '../api/sse';
import { ProjectActionsProvider } from '../components/chrome/ProjectSwitcher';
import { ProjectTabBar } from '../components/chrome/ProjectTabBar';
import { LazyBoundary } from '../components/common/RouteBoundary';
import { LazyModalHost } from '../components/modals/LazyModalHost';
import { registerAppNavigate } from '../router/navigation';
import { buildWorkspacePath, homeTabToPath, pathToHomeTab } from '../router/paths';
import { useDocumentMeta } from '../seo/useDocumentMeta';
import { confirmCanvasLeave, useAppStore, type HomeTab } from '../store/useAppStore';
import { isHostChromeMode } from '../utils/hostChrome';
import { tx } from '@/i18n/runtime';

const HOST_HOME_VIEWS = new Set<HomeTab>([
  'home',
  'projects',
  'assets',
  'mcp',
  'plugins',
  'academy',
  'featured',
  'challenge',
  'usage',
]);

export function RootLayout() {
  useDocumentMeta();
  useCanvasLeaveGuard();
  const location = useLocation();
  const navigate = useNavigate();

  const route = useAppStore((s) => s.route);
  const activeProjectId = useAppStore((s) => s.activeProjectId);
  const locale = useAppStore((s) => s.locale);
  const modal = useAppStore((s) => s.modal);
  const toasts = useAppStore((s) => s.toasts);
  const sessionExpired = useAppStore((s) => s.sessionExpired && s.accountStatus?.signedIn);
  const loginOpenDesign = useAppStore((s) => s.loginOpenDesign);
  const clearSessionExpired = useAppStore((s) => s.clearSessionExpired);
  const handleReturnFromCheckout = useAppStore((s) => s.handleReturnFromCheckout);
  const bootstrap = useAppStore((s) => s.bootstrap);
  const openProject = useAppStore((s) => s.openProject);
  const createProject = useAppStore((s) => s.createProject);
  const createProjectFromTemplate = useAppStore((s) => s.createProjectFromTemplate);
  const openModal = useAppStore((s) => s.openModal);
  const setTheme = useAppStore((s) => s.setTheme);
  const handleAppEvent = useAppStore((s) => s.handleAppEvent);
  const dismissToast = useAppStore((s) => s.dismissToast);
  const openSettings = useAppStore((s) => s.openSettings);
  const closeSettings = useAppStore((s) => s.closeSettings);
  const closeModal = useAppStore((s) => s.closeModal);
  const undo = useAppStore((s) => s.undo);
  const redo = useAppStore((s) => s.redo);

  const hostChrome = isHostChromeMode();

  useEffect(() => {
    registerAppNavigate(navigate);
    return () => registerAppNavigate(null);
  }, [navigate]);

  useEffect(() => {
    const initialParams =
      typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
    const initialTheme = initialParams?.get('theme');
    if (initialTheme === 'dark' || initialTheme === 'light') {
      setTheme(initialTheme);
    }

    const openOrCreateDefaultCanvas = async (targetProjectId?: string, targetCanvasId?: string) => {
      if (targetProjectId) {
        const res = await openProject(targetProjectId).catch(() => null);
        if (res?.stale) return;
        void navigate(
          buildWorkspacePath(targetProjectId, 'canvas', targetCanvasId || res?.canvasId),
          { replace: true },
        );
        return;
      }
      const state = useAppStore.getState();
      if (state.activeProjectId) {
        void navigate(
          buildWorkspacePath(state.activeProjectId, 'canvas', state.activeCanvasId ?? undefined),
          { replace: true },
        );
      } else if (state.projects.length > 0) {
        const first = state.projects[0];
        void navigate(buildWorkspacePath(first.id, 'canvas', first.activeCanvasId), { replace: true });
      } else {
        const created = await createProject({
          name: tx('短剧创作画布', 'Drama Canvas'),
          kind: 'short-drama',
          aspectRatio: '9:16',
        }).catch(() => null);
        if (created) {
          void navigate(buildWorkspacePath(created.id, 'canvas', created.activeCanvasId), {
            replace: true,
          });
        }
      }
    };

    void bootstrap().then(async () => {
      const pid = initialParams?.get('projectId');
      const cid = initialParams?.get('canvasId') ?? undefined;
      const tplId = initialParams?.get('templateId');
      const initialView = initialParams?.get('view');
      if (pid) {
        await openOrCreateDefaultCanvas(pid, cid);
      } else if (tplId && initialParams?.get('clone') === '1') {
        const cloned = await createProjectFromTemplate(tplId).catch(() => null);
        if (cloned) {
          void navigate(buildWorkspacePath(cloned.id, 'canvas', cloned.activeCanvasId), {
            replace: true,
          });
        }
      } else if (hostChrome) {
        if (initialView && HOST_HOME_VIEWS.has(initialView as HomeTab)) {
          void navigate(homeTabToPath(initialView as HomeTab), { replace: true });
        } else if (initialView === 'pricing') {
          await openOrCreateDefaultCanvas();
          openModal('pricing');
        } else if (initialView === 'settings') {
          openSettings('providers');
        } else if (location.pathname === '/') {
          await openOrCreateDefaultCanvas();
        }
      }
    });

    const unsub = subscribeEvents((evt) => {
      handleAppEvent(evt);
      if (evt.type === 'studio:open') {
        const targetView =
          typeof evt.payload?.view === 'string' ? evt.payload.view : evt.projectId ? 'canvas' : undefined;
        if (evt.projectId) {
          void openOrCreateDefaultCanvas(evt.projectId, evt.canvasId);
        } else if (targetView === 'settings') {
          openSettings('providers');
        } else if (targetView && HOST_HOME_VIEWS.has(targetView as HomeTab)) {
          void navigate(homeTabToPath(targetView as HomeTab));
        }
      }
    });

    const onHostMessage = async (event: MessageEvent) => {
      const data = event.data as {
        type?: string;
        theme?: string;
        source?: string;
        view?: string;
        projectId?: string;
        canvasId?: string;
      } | null;
      if (!data || data.source !== 'opentv-dsh') return;
      if (data.type === 'opentv:theme' && (data.theme === 'dark' || data.theme === 'light')) {
        setTheme(data.theme);
        return;
      }
      if (data.type === 'opentv:navigate') {
        const nextView = data.view;
        if (nextView === 'canvas') {
          void openOrCreateDefaultCanvas(data.projectId, data.canvasId);
        } else if (nextView === 'new-project') {
          if (!await confirmCanvasLeave()) return;
          const state = useAppStore.getState();
          void createProject({
            name:
              tx('短剧画布 {0}', 'Drama Canvas {0}', [state.projects.length + 1]),
            kind: 'short-drama',
            aspectRatio: '9:16',
          }).then((created) => {
            if (created) {
              void navigate(buildWorkspacePath(created.id, 'canvas', created.activeCanvasId));
            }
          }).catch(() => undefined);
        } else if (nextView === 'pricing') {
          openModal('pricing');
        } else if (nextView === 'settings') {
          openSettings('providers');
        } else if (nextView && HOST_HOME_VIEWS.has(nextView as HomeTab)) {
          void navigate(homeTabToPath(nextView as HomeTab));
        }
      }
    };
    window.addEventListener('message', onHostMessage);
    return () => {
      unsub();
      window.removeEventListener('message', onHostMessage);
    };
  }, [
    bootstrap,
    createProject,
    createProjectFromTemplate,
    handleAppEvent,
    hostChrome,
    navigate,
    openModal,
    openProject,
    openSettings,
    setTheme,
  ]);

  useEffect(() => {
    if (!hostChrome || typeof window === 'undefined' || window.parent === window) return;
    const currentView = location.pathname.startsWith('/projects/')
      ? 'canvas'
      : location.pathname.startsWith('/settings')
        ? 'settings'
        : (pathToHomeTab(location.pathname) ?? 'home');
    try {
      window.parent.postMessage(
        {
          source: 'opentv-studio',
          type: 'opentv:state',
          view: currentView,
          projectId: activeProjectId,
        },
        '*',
      );
    } catch {
      // ignore cross-frame postMessage errors
    }
  }, [activeProjectId, hostChrome, location.pathname]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditable = Boolean(
        target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'SELECT' ||
            target.isContentEditable),
      );

      const isMod = e.metaKey || e.ctrlKey;
      if (isMod && e.key === ',') {
        e.preventDefault();
        openSettings();
        return;
      }

      if (e.key === 'Escape' && !isEditable) {
        if (modal) {
          e.preventDefault();
          closeModal();
          return;
        }
        if (route === 'settings') {
          e.preventDefault();
          closeSettings();
          return;
        }
      }

      if (route !== 'workspace' || isEditable || !isMod) return;
      if (e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        undo();
      } else if ((e.key.toLowerCase() === 'z' && e.shiftKey) || e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [route, modal, openSettings, closeSettings, closeModal, undo, redo]);

  useEffect(() => {
    const onFocusOrVisible = () => {
      if (document.visibilityState === 'hidden') return;
      void handleReturnFromCheckout();
    };
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);
    return () => {
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
    };
  }, [handleReturnFromCheckout]);

  return (
    <div className="otv-app">
      <ProjectActionsProvider>
        {!hostChrome && <ProjectTabBar />}

        {sessionExpired && (
          <div
            role="status"
            data-testid="session-expired-bar"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 'var(--od-space-12)',
              padding: 'var(--od-space-8) var(--od-space-16)',
              background: 'var(--otv-surface-2)',
              borderBottom: '1px solid var(--otv-border-subtle)',
              fontSize: 'var(--od-text-xs)',
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--od-space-8)' }}>
              <AlertTriangle size={14} style={{ color: 'var(--otv-gold)' }} aria-hidden="true" />
              <span>
                {tx('OpenDesign 登录态已过期，当前画布与提示词已保留。', 'Your OpenDesign session expired. Your canvas and prompts are safely preserved.')}
              </span>
            </span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-6)' }}>
              <Button
                type="button"
                variant="primary"
                size="sm"
                icon={<LogIn size={12} aria-hidden="true" />}
                onClick={() => void loginOpenDesign({ hookId: 'session_expired_401' })}
              >
                <span>{tx('重新登录', 'Sign in again')}</span>
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={clearSessionExpired}
              >
                <span>{tx('暂不登录', 'Not now')}</span>
              </Button>
            </div>
          </div>
        )}

        <LazyBoundary
          variant="page"
          resetKey={location.pathname}
          onGoHome={() => void navigate('/')}
        >
          <Outlet />
        </LazyBoundary>
      </ProjectActionsProvider>

      <LazyModalHost />

      {toasts.length > 0 && (
        <div
          className="otv-toast-stack"
          role="region"
          aria-label={tx('通知消息', 'Notifications')}
        >
          {toasts.map((toast) => (
            <Alert
              key={toast.id}
              variant={toast.kind}
              description={toast.message}
              closable
              closeLabel={tx('关闭提示', 'Dismiss notification')}
              onClose={() => dismissToast(toast.id)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export default RootLayout;
