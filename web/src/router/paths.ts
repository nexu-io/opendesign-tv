export type HomeTab =
  | 'home'
  | 'projects'
  | 'assets'
  | 'skills'
  | 'mcp'
  | 'plugins'
  | 'usage'
  | 'academy'
  | 'featured'
  | 'challenge';

export type ViewMode = 'canvas' | 'storyboard';

export const HOME_TAB_PATHS: Record<HomeTab, string> = {
  home: '/',
  projects: '/projects',
  assets: '/assets',
  skills: '/skills',
  mcp: '/mcp-hub',
  plugins: '/plugins',
  usage: '/usage',
  academy: '/academy',
  featured: '/featured',
  challenge: '/challenge',
};

const PATH_TO_HOME_TAB: Record<string, HomeTab> = Object.fromEntries(
  (Object.entries(HOME_TAB_PATHS) as Array<[HomeTab, string]>).map(([tab, path]) => [path, tab]),
) as Record<string, HomeTab>;

export function normalizePathname(pathname: string): string {
  if (!pathname || pathname === '/') return '/';
  const collapsed = pathname.replace(/\/+$/, '');
  return collapsed.startsWith('/') ? collapsed : `/${collapsed}`;
}

export function homeTabToPath(tab: HomeTab): string {
  return HOME_TAB_PATHS[tab] ?? '/';
}

export function pathToHomeTab(pathname: string): HomeTab | null {
  const normalized = normalizePathname(pathname);
  return PATH_TO_HOME_TAB[normalized] ?? null;
}

export function buildProjectPath(projectId: string): string {
  return `/projects/${encodeURIComponent(projectId)}`;
}

export function buildSettingsPath(section?: string): string {
  if (section && section.trim().length > 0) {
    return `/settings/${encodeURIComponent(section.trim())}`;
  }
  return '/settings';
}

export function buildWorkspacePath(
  projectId: string,
  viewMode: ViewMode = 'canvas',
  canvasId?: string | null,
): string {
  const base = `${buildProjectPath(projectId)}/${viewMode}`;
  if (canvasId && canvasId.trim().length > 0) {
    return `${base}/${encodeURIComponent(canvasId)}`;
  }
  return base;
}

export interface ParsedWorkspaceRoute {
  projectId: string;
  viewMode: ViewMode | null;
  canvasId?: string;
}

function safeDecode(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

export function parseWorkspacePath(pathname: string): ParsedWorkspaceRoute | null {
  const normalized = normalizePathname(pathname);
  const parts = normalized.split('/').filter(Boolean);
  if (parts[0] !== 'projects' || parts.length < 2 || parts.length > 4) {
    return null;
  }

  const projectId = safeDecode(parts[1]);
  if (!projectId) return null;

  if (parts.length === 2) {
    return { projectId, viewMode: null };
  }

  const modeSegment = parts[2];
  if (modeSegment !== 'canvas' && modeSegment !== 'storyboard') {
    return null;
  }

  if (parts.length === 3) {
    return { projectId, viewMode: modeSegment };
  }

  const canvasId = safeDecode(parts[3]);
  if (!canvasId) return null;
  return { projectId, viewMode: modeSegment, canvasId };
}
