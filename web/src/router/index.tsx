import { lazy } from 'react';
import {
  Navigate,
  createBrowserRouter,
  useParams,
  type RouteObject,
} from 'react-router';
import { HomeShell } from '../components/home/HomeShell';
import { RootLayout } from '../layouts/RootLayout';
import { useAppStore } from '../store/useAppStore';
import { buildWorkspacePath } from './paths';

const HomePage = lazy(() => import('../pages/HomePage'));
const ProjectsPage = lazy(() => import('../pages/ProjectsPage'));
const AssetsPage = lazy(() => import('../pages/AssetsPage'));
const SkillsPage = lazy(() => import('../pages/SkillsPage'));
const McpPage = lazy(() => import('../pages/McpPage'));
const PluginsPage = lazy(() => import('../pages/PluginsPage'));
const UsagePage = lazy(() => import('../pages/UsagePage'));
const CommunityPage = lazy(() => import('../pages/CommunityPage'));
const SettingsPage = lazy(() => import('../pages/SettingsPage'));
const NotFoundPage = lazy(() => import('../pages/NotFoundPage'));

const WorkspaceLayout = lazy(() => import('../layouts/WorkspaceLayout'));
const CanvasPage = lazy(() => import('../pages/CanvasPage'));
const StoryboardPage = lazy(() => import('../pages/StoryboardPage'));

function ProjectIndexRedirect() {
  const { projectId } = useParams<{ projectId: string }>();
  const project = useAppStore((s) =>
    projectId ? s.projects.find((p) => p.id === projectId) : undefined,
  );
  if (!projectId) {
    return <Navigate to="/" replace />;
  }
  const defaultCanvasId = project?.activeCanvasId ?? project?.canvases?.[0]?.id;
  return <Navigate to={buildWorkspacePath(projectId, 'canvas', defaultCanvasId)} replace />;
}

export const appRoutes: RouteObject[] = [
  {
    path: '/',
    element: <RootLayout />,
    children: [
      {
        path: 'settings/:section?',
        element: <SettingsPage />,
      },
      {
        path: 'projects/:projectId',
        element: <WorkspaceLayout />,
        children: [
          { index: true, element: <ProjectIndexRedirect /> },
          { path: 'canvas/:canvasId?', element: <CanvasPage /> },
          { path: 'storyboard/:canvasId?', element: <StoryboardPage /> },
        ],
      },
      {
        element: <HomeShell />,
        children: [
          { index: true, element: <HomePage /> },
          { path: 'projects', element: <ProjectsPage /> },
          { path: 'assets', element: <AssetsPage /> },
          { path: 'skills', element: <SkillsPage /> },
          { path: 'mcp-hub', element: <McpPage /> },
          { path: 'plugins', element: <PluginsPage /> },
          { path: 'usage', element: <UsagePage /> },
          { path: 'academy', element: <CommunityPage mode="academy" /> },
          { path: 'featured', element: <CommunityPage mode="featured" /> },
          { path: 'challenge', element: <CommunityPage mode="challenge" /> },
          { path: '*', element: <NotFoundPage /> },
        ],
      },
    ],
  },
];

export function createAppRouter() {
  return createBrowserRouter(appRoutes);
}
