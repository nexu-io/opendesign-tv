import { useEffect, useState } from 'react';
import { AlertTriangle, FolderKanban, Home } from 'lucide-react';
import { buttonClasses, buttonSizes } from 'open-design-ui/button';
import { Link, Outlet, useLocation, useNavigate, useParams } from 'react-router';
import { CanvasSubBar } from '../components/chrome/CanvasSubBar';
import { LazyBoundary, RouteLoadingFallback } from '../components/common/RouteBoundary';
import { LeftToolRail } from '../components/drawers/LeftToolRail';
import { buildWorkspacePath, parseWorkspacePath } from '../router/paths';
import { useAppStore } from '../store/useAppStore';
import { isHostChromeMode } from '../utils/hostChrome';
import { lazyWithRetry } from '../utils/lazyWithRetry';

import { tx } from '@/i18n/runtime';
const AgentPanel = lazyWithRetry(
  () => import('../components/agent/AgentPanel').then((m) => ({ default: m.AgentPanel })),
  { name: 'AgentPanel' },
);

export function WorkspaceLayout() {
  const { projectId, canvasId } = useParams<{ projectId: string; canvasId?: string }>();
  const location = useLocation();
  const navigate = useNavigate();

  const locale = useAppStore((s) => s.locale);
  const activeProjectId = useAppStore((s) => s.activeProjectId);
  const activeCanvasId = useAppStore((s) => s.activeCanvasId);
  const agentDock = useAppStore((s) => s.agentDock);
  const openProject = useAppStore((s) => s.openProject);
  const openCanvas = useAppStore((s) => s.openCanvas);
  const syncWorkspaceView = useAppStore((s) => s.syncWorkspaceView);

  const parsed = parseWorkspacePath(location.pathname);
  const viewMode = parsed?.viewMode ?? null;

  const [errorState, setErrorState] = useState<{ projectId: string; message: string } | null>(null);

  useEffect(() => {
    if (!projectId || !viewMode) {
      return;
    }

    let cancelled = false;
    syncWorkspaceView(viewMode);

    const hydrate = async () => {
      const state = useAppStore.getState();
      const targetCanvasId = canvasId ?? state.activeCanvasId ?? undefined;
      const hasCachedProject = state.projects.some((p) => p.id === projectId);
      const hasCachedCanvas = Boolean(
        targetCanvasId && state.canvases[`${projectId}:${targetCanvasId}`],
      );

      // Already hydrated on the exact active project + canvas (e.g. just created or switched canvas/storyboard view)
      if (
        state.activeProjectId === projectId &&
        hasCachedProject &&
        hasCachedCanvas &&
        (!canvasId || state.activeCanvasId === canvasId)
      ) {
        setErrorState((prev) => (prev?.projectId === projectId ? null : prev));
        if (!canvasId && state.activeCanvasId) {
          void navigate(buildWorkspacePath(projectId, viewMode, state.activeCanvasId), {
            replace: true,
          });
        }
        return;
      }

      // Same active project, switching canvas tab or navigating history across canvases
      if (
        state.activeProjectId === projectId &&
        hasCachedProject &&
        canvasId &&
        canvasId !== state.activeCanvasId
      ) {
        const canvasRes = await openCanvas(projectId, canvasId);
        if (cancelled || canvasRes.stale) return;
        if (canvasRes.ok) {
          setErrorState((prev) => (prev?.projectId === projectId ? null : prev));
          return;
        }
        // Fallback: reload project to recover default valid canvas if requested canvas was deleted
        const projRes = await openProject(projectId);
        if (cancelled || projRes.stale) return;
        if (projRes.ok) {
          setErrorState((prev) => (prev?.projectId === projectId ? null : prev));
          if (projRes.canvasId) {
            void navigate(buildWorkspacePath(projectId, viewMode, projRes.canvasId), {
              replace: true,
            });
          }
        } else {
          setErrorState({ projectId, message: projRes.error ?? 'Failed to open project' });
        }
        return;
      }

      // Cold deep-link load or switching to another project
      setErrorState((prev) => (prev?.projectId === projectId ? null : prev));

      const res = await openProject(projectId, canvasId);
      if (cancelled || res.stale) return;
      if (!res.ok) {
        setErrorState({ projectId, message: res.error ?? 'Failed to open project' });
        return;
      }

      setErrorState((prev) => (prev?.projectId === projectId ? null : prev));

      if (res.canvasId && res.canvasId !== canvasId) {
        void navigate(buildWorkspacePath(projectId, viewMode, res.canvasId), {
          replace: true,
        });
      }
    };

    void hydrate();

    return () => {
      cancelled = true;
    };
  }, [projectId, canvasId, viewMode, openProject, openCanvas, syncWorkspaceView, navigate]);

  // Valid index route `/projects/:projectId` redirects immediately via child <Outlet />
  if (parsed && parsed.viewMode === null) {
    return <Outlet />;
  }

  const isZh = locale === 'zh-CN';
  const projectError =
    !parsed || !projectId
      ? tx('无效的项目路由路径「{0}」。', 'Invalid project route "{0}".', [location.pathname])
      : errorState?.projectId === projectId
        ? errorState.message
        : null;

  if (projectError) {
    return (
      <div className="otv-workspace otv-workspace-state" data-testid="workspace-not-found">
        <div className="otv-card otv-card-pad otv-route-error-card">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <AlertTriangle size={18} style={{ color: 'var(--otv-warning)', flexShrink: 0 }} />
            <strong style={{ fontSize: 15 }}>
              {tx('无法打开该项目', 'Unable to Open Project')}
            </strong>
          </div>
          <p className="otv-muted" style={{ margin: 0, fontSize: 12.5 }}>
            {projectError ||
              (tx('项目「{0}」不存在或已被移除。', 'Project "{0}" does not exist or could not be loaded.', [projectId ?? '']))}
          </p>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <Link
              to="/projects"
              data-odui-component="button"
              className={buttonClasses('primary', buttonSizes.lg)}
            >
              <FolderKanban size={13} aria-hidden="true" />
              <span>{tx('返回全部项目', 'All Projects')}</span>
            </Link>
            <Link
              to="/"
              data-odui-component="button"
              className={buttonClasses('secondary', buttonSizes.lg)}
            >
              <Home size={13} aria-hidden="true" />
              <span>{tx('返回首页', 'Back to Home')}</span>
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const isTargetProjectActive = Boolean(projectId && activeProjectId === projectId && activeCanvasId);
  if (!isTargetProjectActive) {
    return (
      <div className="otv-workspace otv-workspace-state" data-testid="workspace-loading">
        <RouteLoadingFallback
          variant="page"
          label={tx('正在加载项目画布…', 'Loading project workspace…')}
        />
      </div>
    );
  }

  const hostChrome = isHostChromeMode();

  return (
    <>
      <CanvasSubBar hostChrome={hostChrome} />
      <div
        className="otv-workspace"
        data-agent-open={!hostChrome && agentDock !== 'closed' ? 'true' : 'false'}
      >
        <LeftToolRail />
        <div className="otv-canvas-stage">
          <LazyBoundary
            variant="page"
            resetKey={`${projectId ?? ''}:${canvasId ?? ''}:${viewMode ?? ''}`}
            onGoHome={() => void navigate('/')}
          >
            <Outlet />
          </LazyBoundary>
        </div>
        {!hostChrome && agentDock !== 'closed' && (
          <LazyBoundary
            variant={agentDock === 'sidebar' ? 'panel' : 'modal'}
            resetKey={`agent:${projectId ?? ''}`}
            label={tx('正在加载 Agent 面板…', 'Loading Agent Panel…')}
            onGoHome={() => void navigate('/')}
          >
            <AgentPanel />
          </LazyBoundary>
        )}
      </div>
    </>
  );
}

export default WorkspaceLayout;
