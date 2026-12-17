import { API_ENV } from '@shared/api-environment';
import { Badge } from 'open-design-ui/badge';
import { PortalContainer } from "../../productRoot";
import { use, useEffect, useState } from 'react';
import RiAddLine from 'open-design-ui/icons/add-line';
import RiArrowDownSLine from 'open-design-ui/icons/arrow-down-s-line';
import RiArrowRightLine from 'open-design-ui/icons/arrow-right-line';
import RiChat3Line from 'open-design-ui/icons/chat-3-line';
import RiCloseLine from 'open-design-ui/icons/close-line';
import RiKanbanView from 'open-design-ui/icons/kanban-view';
import RiHome4Line from 'open-design-ui/icons/home-4-line';
import { Button } from 'open-design-ui/button';
import { cn } from 'open-design-ui/cn';
import { Divider } from 'open-design-ui/divider';
import { ProjectSwitcher } from '@/components/chrome/ProjectSwitcherEntry';
import { IconButton } from 'open-design-ui/icon-button';
import GitHubIcon from 'open-design-ui/icons/github-fill';
import { useLocation, useNavigate } from 'react-router';
import { buildWorkspacePath, parseWorkspacePath, pathToHomeTab } from '../../router/paths';
import { confirmCanvasLeave, showPricing, useAppStore } from '../../store/useAppStore';
import { useI18n } from '../../store/useI18n';
import { isHostChromeMode } from '../../utils/hostChrome';
import { useWindowChrome } from '../../utils/useWindowChrome';
import { trackUiClick } from '../../tracking/tracert';
import { useElementViewed } from '../../tracking/useElementViewed';
import {
  OPENTV_GITHUB_REPOSITORY,
  peekRepositoryStars,
  readRepositoryStars,
  STARS_REFRESH_MS,
} from '../../utils/githubRepository';
import { canOpenPricingPage } from '../billing/Billing';
import { GlobalAccountMenu } from './GlobalAccountMenu';
import { useProjectActions } from './ProjectActions';

const compactStars = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });

function GitHubStarLink() {
  const mounted = use(PortalContainer) !== undefined;
  const locale = useAppStore((s) => s.locale);
  const [stars, setStars] = useState<number>(peekRepositoryStars);

  useEffect(() => {
    if (mounted) return;
    let cancelled = false;
    const refresh = () => {
      if (document.visibilityState === 'hidden') return;
      void readRepositoryStars().then((value) => {
        if (!cancelled) setStars(value);
      });
    };
    refresh();
    const timer = window.setInterval(refresh, STARS_REFRESH_MS);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [mounted]);

  const action = locale === 'zh-CN' ? '在 GitHub 上为 OpenDesign TV 点 Star' : 'Star OpenDesign TV on GitHub';
  const label = stars === undefined ? action : `${action} · ${stars.toLocaleString(locale)}`;
  return (
    <a
      className="otv-github-stars"
      data-odui-component="link-button"
      data-icon-tooltip-side="bottom"
      data-testid="github-stars-link"
      href={OPENTV_GITHUB_REPOSITORY}
      target="_blank"
      rel="noopener noreferrer"
      title={label}
      aria-label={label}
      onClick={() => trackUiClick('project_tab_bar', 'open_github')}
    >
      <GitHubIcon size={15} aria-hidden="true" />
      <span className="otv-github-stars-count" aria-hidden="true">
        {compactStars.format(stars)}
      </span>
    </a>
  );
}

// Wrapped notices can take more than one title row. Keep the sibling toast stack
// aligned across window resizing, language changes and live config updates.
function observeNoticeHeight(banner: HTMLElement | null) {
  const app = banner?.parentElement;
  if (!banner || !app) return;
  const measure = () => app.style.setProperty('--otv-notice-height', banner.getBoundingClientRect().height + 'px');
  measure();
  const observer = new ResizeObserver(measure);
  observer.observe(banner, { box: 'border-box' });
  return () => {
    observer.disconnect();
    app.style.removeProperty('--otv-notice-height');
  };
}

export function ProjectTabBar() {
  const t = useI18n();
  const location = useLocation();
  const navigate = useNavigate();

  const notices = useAppStore(s => s.runtimeConfig.notices);
  const showAnnouncement = useAppStore(s =>
    !s.announcementDismissed && s.runtimeConfig.featureFlags.pricingPageEnabled && !notices.length);
  const hasBanner = showAnnouncement || notices.length > 0;
  const dismissAnnouncement = useAppStore((s) => s.dismissAnnouncement);
  const homeTab = pathToHomeTab(location.pathname);
  const isHome = homeTab === 'home';

  const { projects, navigateToProject, busy, handleQuickNew } = useProjectActions();
  const openProjectIds = useAppStore((s) => s.openProjectIds);
  const allJobs = useAppStore((s) => s.jobs);
  const agentTasks = useAppStore((s) => s.agentTasks);
  const updateProject = useAppStore((s) => s.updateProject);
  const locale = useAppStore((s) => s.locale);
  const closeProjectTab = useAppStore((s) => s.closeProjectTab);
  const openModal = useAppStore((s) => s.openModal);
  const pricing = useAppStore(showPricing);
  const openPricingPage = useAppStore(s => s.openPricingPage);
  const inPortal = use(PortalContainer) !== undefined;
  const standalone = useAppStore(s => s.standalone);
  const hasPricingPage = pricing && !inPortal && canOpenPricingPage(standalone);

  const parsedWorkspace = parseWorkspacePath(location.pathname);
  const hosted = Boolean(use(PortalContainer));
  const hostChrome = !hosted && isHostChromeMode();
  const windowChrome = useWindowChrome(hosted || hostChrome);
  useElementViewed(
    showAnnouncement,
    showAnnouncement ? 'home_banner:promo' : null,
    'home_banner',
    'promo_banner',
    { hook_id: 'home_banner_pricing' },
  );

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

  const tabBar = (
    <header
      className="otv-row1"
      data-top-chrome={(!hasBanner && windowChrome.overlay) || undefined}
      data-testid="project-tab-bar"
    >
      <div className="otv-row1-left">
        <div
          className="otv-row1-start"
          data-window-inset={(!hasBanner && windowChrome.insetLeft > 0) || undefined}
        >
          <IconButton
            type="button"
            variant="ghost"
            size="xs"
            className={cn('otv-tab-home-btn', Boolean(homeTab) && 'active')}
            aria-current={homeTab ? 'page' : undefined}
            onClick={() => {
              trackUiClick('project_tab_bar', 'back_home');
              void navigate('/');
            }}
            title={t.app.backToCreate}
            aria-label={t.app.backToCreate}
            icon={<RiHome4Line size={14} aria-hidden="true" />}
            data-testid="tab-home-btn"
          />
        </div>
        {API_ENV === 'test' && <Badge variant="warning" size="sm" data-testid="api-environment-badge">
          {locale === 'zh-CN' ? 'TEST 环境' : 'TEST'}
        </Badge>}

        <div className="otv-row1-tabs" role="tablist" aria-label="Open projects">
          {openProjectIds.map((pid) => {
            const proj = projects.find((p) => p.id === pid);
            if (!proj) return null;
            const isActive = parsedWorkspace?.projectId === pid;
            const runningJobs = allJobs.filter(
              (j) => j.projectId === pid && (j.status === 'running' || j.status === 'queued'),
            ).length;
            const runningAgents = agentTasks.filter(
              (task) => task.projectId === pid && (task.state === 'running' || task.state === 'waiting'),
            ).length;
            const isRunning = runningJobs + runningAgents > 0;
            const canvasCount = proj.canvases?.length ?? 1;
            const tabTooltip = [
              proj.name,
              locale === 'zh-CN' ? `${canvasCount} 个画布` : `${canvasCount} canvases`,
              isRunning
                ? (locale === 'zh-CN' ? `${runningJobs + runningAgents} 个任务运行中` : `${runningJobs + runningAgents} active`)
                : null,
            ].filter(Boolean).join(' · ');
            return (
              <div
                key={pid}
                role="tab"
                aria-selected={isActive}
                className={cn('otv-tab-pill', isActive && 'active')}
                onClick={() => {
                  trackUiClick('project_tab_bar', 'switch_project_tab', {
                    work_id: pid,
                    trigger: 'tab',
                  });
                  navigateToProject(pid);
                }}
                style={{ cursor: 'pointer' }}
                title={tabTooltip}
                data-running={isRunning ? 'true' : undefined}
              >
                {isRunning ? (
                  <span className="otv-tab-status-dot is-running" aria-hidden="true" />
                ) : (
                  <RiKanbanView size={12} aria-hidden="true" />
                )}
                {isActive ? (
                  <input
                    key={proj.name}
                    className="otv-tab-label otv-project-title"
                    defaultValue={proj.name}
                    aria-label={locale === 'zh-CN' ? '项目名称' : 'Project title'}
                    data-testid="project-title-input"
                    onClick={(event) => event.stopPropagation()}
                    onBlur={(event) => {
                      const name = event.currentTarget.value.trim() || proj.name;
                      event.currentTarget.value = name;
                      if (name !== proj.name) {
                        trackUiClick('canvas_header', 'rename_project', { work_id: pid });
                        void updateProject(pid, { name });
                      }
                    }}
                    onKeyDown={(event) => {
                      if (event.nativeEvent.isComposing) return;
                      if (event.key === 'Escape') event.currentTarget.value = proj.name;
                      if (event.key === 'Enter' || event.key === 'Escape') event.currentTarget.blur();
                    }}
                  />
                ) : (
                  <span className="otv-tab-label">{proj.name}</span>
                )}
                <Button
                  type="button"
                  variant="plain"
                  className="otv-tab-close"
                  aria-label={`${t.app.close} ${proj.name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    trackUiClick('project_tab_bar', 'close_project_tab', { work_id: pid });
                    void handleCloseTab(pid);
                  }}
                >
                  <RiCloseLine size={11} aria-hidden="true" />
                </Button>
              </div>
            );
          })}
        </div>

        <IconButton
          type="button"
          variant="ghost"
          size="xs"
          disabled={busy}
          onClick={() => void handleQuickNew()}
          title={t.app.newProject}
          aria-label={t.app.newProject}
          icon={<RiAddLine size={14} aria-hidden="true" />}
          data-testid="tab-new-project-btn"
        />

        <ProjectSwitcher
          creating={busy}
          handleQuickNew={handleQuickNew}
          navigateToProject={navigateToProject}
          trigger={
            <IconButton
              type="button"
              variant="ghost"
              size="xs"
              title={t.app.projectSwitcher}
              aria-label={t.app.projectSwitcher}
              icon={<RiArrowDownSLine size={14} aria-hidden="true" />}
              data-testid="tab-switcher-btn"
            />
          }
        />
      </div>

      <div className="otv-row1-right">
        {isHome && <GitHubStarLink />}
        <IconButton
          type="button"
          variant="ghost"
          size="xs"
          onClick={() => {
            trackUiClick('project_tab_bar', 'open_feedback');
            openModal('settings', 'feedback');
          }}
          title={t.app.feedback}
          aria-label={t.app.feedback}
          icon={<RiChat3Line size={14} aria-hidden="true" />}
        />
        {parsedWorkspace && (
          <>
            <Divider orientation="vertical" style={{ height: 14, margin: '0 var(--od-space-2)' }} />
            <GlobalAccountMenu />
          </>
        )}
      </div>
    </header>
  );

  return (
    <>
      {notices.length > 0 && (
        <aside ref={observeNoticeHeight} className="otv-announcement" data-testid="runtime-notices">
          <div className="otv-announcement-content" role="status" style={{ flexDirection: 'column', overflowWrap: 'anywhere' }}>
            {notices.map((notice, index) => (
              <span key={index}>{locale === 'zh-CN' && notice.zh ? notice.zh : notice.en}</span>
            ))}
          </div>
        </aside>
      )}
      {showAnnouncement && (
        <aside className="otv-announcement">
          <div className="otv-announcement-content">
            <span className="otv-announcement-copy">{t.home.announcement}</span>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={!pricing}
              title={pricing ? undefined : t.app.hostBillingUnavailable}
              onClick={() => {
                if (hasPricingPage) return openPricingPage('home_banner_pricing');
                trackUiClick('home_banner', 'open_pricing', { hook_id: 'home_banner_pricing' });
                openModal('pricing', undefined, 'home_banner_pricing');
              }}
            >
              {t.home.viewModels}
              <RiArrowRightLine size={13} aria-hidden="true" />
            </Button>
          </div>
          <IconButton
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => {
              trackUiClick('home_banner', 'dismiss');
              dismissAnnouncement();
            }}
            aria-label={t.home.dismissBanner}
            data-testid="dismiss-banner"
            icon={<RiCloseLine size={14} aria-hidden="true" />}
          />
        </aside>
      )}
      {tabBar}
    </>
  );
}
