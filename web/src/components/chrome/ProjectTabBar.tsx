import { useEffect, useState } from 'react';
import {
  ArrowRight,
  GitBranch,
  Home,
  MessageSquare,
  Plus,
  X,
} from 'lucide-react';
import { Button, buttonClasses, buttonSizes } from 'open-design-ui/button';
import { Divider } from 'open-design-ui/divider';
import { IconButton } from 'open-design-ui/icon-button';
import GitHubIcon from 'open-design-ui/icons/github-fill';
import { useLocation, useNavigate } from 'react-router';
import { buildWorkspacePath, parseWorkspacePath, pathToHomeTab } from '../../router/paths';
import { confirmCanvasLeave, useAppStore, useI18n } from '../../store/useAppStore';
import { ProjectSwitcher, useProjectActions } from './ProjectSwitcher';
import { tx } from '@/i18n/runtime';

// Private builds can provide a count without exposing a GitHub token.
const starSnapshot = import.meta.env.VITE_OPENTV_GITHUB_STARS;
const compactStars = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
let starRequest: { expires: number; count: Promise<number | undefined> } | undefined;

function getGitHubStars() {
  if (starRequest && starRequest.expires > Date.now()) return starRequest.count;
  const count = fetch('https://api.github.com/repos/nexu-io/opentv', {
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(5000),
  }).then(async (res) => {
    if (!res.ok) return;
    const { stargazers_count: stars } = await res.json();
    return Number.isSafeInteger(stars) && stars >= 0 ? Number(stars) : undefined;
  }).catch(() => undefined);
  starRequest = { expires: Date.now() + 10 * 60_000, count };
  return count;
}

function GitHubStarLink() {
  const locale = useAppStore((s) => s.locale);
  const [stars, setStars] = useState<number | undefined>(
    /^\d+$/.test(starSnapshot) ? Number(starSnapshot) : undefined,
  );
  useEffect(() => {
    let active = true;
    void getGitHubStars().then(count => {
      if (active && count !== undefined) setStars(count);
    });
    return () => { active = false; };
  }, []);

  const action = tx('在 GitHub 上为 OpenTV 点 Star', 'Star OpenTV on GitHub');
  const label = stars === undefined ? action : `${action} · ${stars.toLocaleString(locale)}`;
  return (
    <a
      className={buttonClasses('ghost', buttonSizes.xs, 'otv-github-stars')}
      data-odui-component="link-button"
      href="https://github.com/nexu-io/opentv"
      target="_blank"
      rel="noopener noreferrer"
      title={label}
      aria-label={label}
    >
      <GitHubIcon size={18} aria-hidden="true" />
      {stars !== undefined && compactStars.format(stars)}
    </a>
  );
}

interface DesktopHint {
  platform?: 'darwin' | 'win32' | 'linux';
  insetLeft?: number;
}

export function ProjectTabBar() {
  const t = useI18n();
  const location = useLocation();
  const navigate = useNavigate();

  const showAnnouncement = useAppStore((s) => !s.announcementDismissed);
  const dismissAnnouncement = useAppStore((s) => s.dismissAnnouncement);
  const homeTab = pathToHomeTab(location.pathname);
  const isHome = homeTab === 'home';

  const { projects, navigateToProject, busy, handleQuickNew } = useProjectActions();
  const openProjectIds = useAppStore((s) => s.openProjectIds);
  const closeProjectTab = useAppStore((s) => s.closeProjectTab);
  const openModal = useAppStore((s) => s.openModal);

  const desktop = (window as unknown as { __OPENTV_DESKTOP__?: DesktopHint }).__OPENTV_DESKTOP__;
  const parsedWorkspace = parseWorkspacePath(location.pathname);
  const isElectron =
    Boolean(desktop) ||
    (typeof navigator !== 'undefined' && navigator.userAgent.toLowerCase().includes('electron'));

  const windowInsets: React.CSSProperties | undefined = isElectron
    ? desktop?.platform === 'win32'
      ? { paddingRight: 138 }
      : { paddingLeft: desktop?.insetLeft ?? 76 }
    : undefined;

  const handleCloseTab = async (pid: string) => {
    if (useAppStore.getState().activeProjectId === pid && !await confirmCanvasLeave()) return;
    const result = closeProjectTab(pid);
    if (!result.wasActive) return;
    if (result.nextProjectId) {
      void navigate(buildWorkspacePath(result.nextProjectId, 'canvas', result.nextCanvasId));
    } else {
      void navigate('/');
    }
  };

  // Keep space for window controls when the desktop title bar has no announcement.
  const sidebarOnly = homeTab && !isHome && (!isElectron || showAnnouncement)
    && !projects.some(project => openProjectIds.includes(project.id));

  const tabBar = (
    <header
      className={homeTab ? 'otv-row1 otv-row1-with-sidebar' : 'otv-row1'}
      data-sidebar-only={sidebarOnly || undefined}
      style={showAnnouncement ? undefined : { paddingRight: windowInsets?.paddingRight }}
      data-testid="project-tab-bar"
    >
      <div className="otv-row1-left">
        <div
          className="otv-row1-start"
          style={showAnnouncement ? undefined : { paddingLeft: windowInsets?.paddingLeft }}
        >
          {homeTab ? (
            <span className="otv-wordmark">OpenTV</span>
          ) : (
            <IconButton
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => void navigate('/')}
              title={t.app.backToCreate}
              aria-label={t.app.backToCreate}
              icon={<Home size={14} strokeWidth={1.7} aria-hidden="true" />}
              data-testid="tab-home-btn"
            />
          )}
        </div>
        {!homeTab && (
          <Divider orientation="vertical" style={{ height: 14, margin: '0 var(--od-space-2)' }} />
        )}

        <div className="otv-row1-tabs" role="tablist" aria-label="Open projects">
          {openProjectIds.map((pid) => {
            const proj = projects.find((p) => p.id === pid);
            if (!proj) return null;
            const isActive = parsedWorkspace?.projectId === pid;
            return (
              <div
                key={pid}
                role="tab"
                aria-selected={isActive}
                className={`otv-tab-pill ${isActive ? 'active' : ''}`}
                onClick={() => navigateToProject(pid)}
                style={{ cursor: 'pointer' }}
                title={proj.name}
              >
                <GitBranch size={12} strokeWidth={1.7} aria-hidden="true" />
                <span className="otv-tab-label">{proj.name}</span>
                <Button
                  type="button"
                  variant="plain"
                  className="otv-tab-close"
                  aria-label={`${t.app.close} ${proj.name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleCloseTab(pid);
                  }}
                >
                  <X size={11} aria-hidden="true" />
                </Button>
              </div>
            );
          })}
        </div>

        {!homeTab && (
          <IconButton
            type="button"
            variant="ghost"
            size="xs"
            disabled={busy}
            onClick={() => void handleQuickNew()}
            title={t.app.newProject}
            aria-label={t.app.newProject}
            icon={<Plus size={14} strokeWidth={1.8} aria-hidden="true" />}
            data-testid="tab-add-project-btn"
          />
        )}
      </div>

      <div className="otv-row1-right">
        {!homeTab && <ProjectSwitcher />}
        {isHome && <GitHubStarLink />}

        {parsedWorkspace && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => openModal('settings', 'feedback')}
            title={t.app.feedback}
            aria-label={t.app.feedback}
            icon={<MessageSquare size={13} strokeWidth={1.7} aria-hidden="true" />}
          >
            <span className="otv-row1-btn-label">{t.app.feedback}</span>
          </Button>
        )}
      </div>
    </header>
  );

  return (
    <>
      {showAnnouncement && (
        <aside className="otv-announcement" style={windowInsets}>
          <div className="otv-announcement-content">
            <span className="otv-announcement-copy">{t.home.announcement}</span>
            <Button type="button" variant="ghost" size="xs" onClick={() => openModal('pricing', undefined, 'home_banner_pricing')}>
              {t.home.viewModels}
              <ArrowRight size={13} aria-hidden="true" />
            </Button>
          </div>
          <IconButton
            type="button"
            variant="ghost"
            size="xs"
            onClick={dismissAnnouncement}
            aria-label={t.home.dismissBanner}
            data-testid="dismiss-banner"
            icon={<X size={14} aria-hidden="true" />}
          />
        </aside>
      )}
      {tabBar}
    </>
  );
}
