import { useEffect, useState } from 'react';
import {
  Award,
  BookOpen,
  Coins,
  FolderKanban,
  Gem,
  HelpCircle,
  Home,
  Images,
  Layers,
  LogIn,
  LogOut,
  Plug,
  Puzzle,
  Settings,
  Sparkles,
} from 'lucide-react';
import { Avatar } from 'open-design-ui/avatar';
import { Button } from 'open-design-ui/button';
import { DarkMode } from 'open-design-ui/dark-mode';
import { Divider } from 'open-design-ui/divider';
import { IconButton } from 'open-design-ui/icon-button';
import { Popover, PopoverContent, PopoverTrigger } from 'open-design-ui/popover';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { homeTabToPath, pathToHomeTab } from '../../router/paths';
import { useAppStore, useI18n, type HomeTab } from '../../store/useAppStore';
import { LazyBoundary } from '../common/RouteBoundary';

export function HomeShell() {
  const t = useI18n();
  const location = useLocation();
  const navigate = useNavigate();

  const syncHomeRoute = useAppStore((s) => s.syncHomeRoute);
  const locale = useAppStore((s) => s.locale);
  const theme = useAppStore((s) => s.theme);
  const setTheme = useAppStore((s) => s.setTheme);
  const accountStatus = useAppStore((s) => s.accountStatus);
  const loginOpenDesign = useAppStore((s) => s.loginOpenDesign);
  const logoutOpenDesign = useAppStore((s) => s.logoutOpenDesign);
  const openModal = useAppStore((s) => s.openModal);

  const [showUserMenu, setShowUserMenu] = useState(false);

  const matchedTab = pathToHomeTab(location.pathname);

  useEffect(() => {
    syncHomeRoute(matchedTab ?? 'home');
  }, [matchedTab, syncHomeRoute]);

  const mainNav: Array<{ id: HomeTab; label: string; icon: typeof Home }> = [
    { id: 'home', label: t.app.home, icon: Home },
    { id: 'projects', label: t.app.projects, icon: FolderKanban },
    { id: 'assets', label: t.app.assets, icon: Images },
    { id: 'skills', label: t.app.skills, icon: Layers },
    { id: 'mcp', label: t.app.mcp, icon: Plug },
    { id: 'plugins', label: t.app.plugins, icon: Puzzle },
  ];

  const communityNav: Array<{ id: HomeTab; label: string; icon: typeof BookOpen }> = [
    { id: 'academy', label: t.app.academy, icon: BookOpen },
    { id: 'featured', label: t.app.featured, icon: Sparkles },
    { id: 'challenge', label: t.app.challenge, icon: Award },
  ];

  const isZh = locale === 'zh-CN';
  const avatarInitial = accountStatus?.signedIn
    ? (accountStatus.displayName || accountStatus.email || 'O').slice(0, 1).toUpperCase()
    : 'L';
  const userLabel = accountStatus?.signedIn
    ? accountStatus.displayName || accountStatus.email || 'OpenDesign'
    : t.app.byokMode;

  return (
    <div className="otv-home-shell" data-testid="home-shell">
      <aside className="otv-home-sidebar">
        <div className="otv-nav-group">
          {mainNav.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.id}
                to={homeTabToPath(item.id)}
                end={item.id === 'home'}
                className={({ isActive }) => `otv-nav-item ${isActive ? 'active' : ''}`}
                data-testid={`nav-${item.id}`}
              >
                <Icon size={15} strokeWidth={1.7} />
                <span>{item.label}</span>
              </NavLink>
            );
          })}

          <div className="otv-nav-section-label">{t.app.community}</div>
          {communityNav.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.id}
                to={homeTabToPath(item.id)}
                className={({ isActive }) => `otv-nav-item ${isActive ? 'active' : ''}`}
                data-testid={`nav-${item.id}`}
              >
                <Icon size={15} strokeWidth={1.7} />
                <span>{item.label}</span>
              </NavLink>
            );
          })}
        </div>

        <div className="otv-nav-group" style={{ position: 'relative' }}>
          <NavLink
            to={homeTabToPath('usage')}
            className={({ isActive }) => `otv-nav-item ${isActive ? 'active' : ''}`}
            data-testid="nav-usage"
          >
            <Coins size={15} strokeWidth={1.7} style={{ color: 'var(--otv-cyan)' }} />
            <span>{t.app.creditsCost}</span>
          </NavLink>

          <Button
            type="button"
            variant="plain"
            className="otv-nav-item"
            onClick={() => openModal('pricing')}
          >
            <Gem size={15} strokeWidth={1.7} style={{ color: 'var(--otv-cyan)' }} aria-hidden="true" />
            <span>{t.app.memberCenter}</span>
          </Button>

          <Divider hairline="subtle" className="my-1.5" />

          <Popover open={showUserMenu} onOpenChange={setShowUserMenu}>
            <PopoverTrigger
              render={
                <Button
                  type="button"
                  variant="plain"
                  className="otv-nav-item"
                  style={{ height: 42 }}
                  data-testid="sidebar-user-btn"
                >
                  <Avatar
                    size={28}
                    variant="accent"
                    fallback={avatarInitial}
                    alt={userLabel}
                  />
                  <div style={{ minWidth: 0, textAlign: 'left' }}>
                    <div
                      style={{
                        fontSize: 'var(--od-text-sm)',
                        fontWeight: 600,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {userLabel}
                    </div>
                    <div className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)' }}>
                      {accountStatus?.signedIn ? 'OpenDesign Cloud' : 'AtlasCloud / Local'}
                    </div>
                  </div>
                </Button>
              }
            />

            <PopoverContent
              placement="top-start"
              arrow={false}
              sideOffset={6}
              positionerClassName="otv-od-positioner"
              style={{
                width: 228,
                padding: 'var(--od-space-8)',
                display: 'flex',
                flexDirection: 'column',
                gap: 'var(--od-space-6)',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 'var(--od-space-8)',
                  padding: 'var(--od-space-2) var(--od-space-6)',
                }}
              >
                <span className="otv-subtle" style={{ fontSize: 'var(--od-text-sm)', fontWeight: 500 }}>
                  {isZh ? '外观' : 'Theme'}
                </span>
                <DarkMode
                  size="sm"
                  value={theme}
                  onValueChange={(mode) => setTheme(mode)}
                  aria-label={isZh ? '切换主题模式' : 'Switch theme mode'}
                  labels={
                    isZh
                      ? { system: '跟随系统', light: '浅色', dark: '深色' }
                      : { system: 'System', light: 'Light', dark: 'Dark' }
                  }
                />
              </div>

              <Divider hairline="subtle" />

              <Button
                type="button"
                variant="plain"
                className="otv-nav-item"
                onClick={() => {
                  setShowUserMenu(false);
                  openModal('settings', 'models');
                }}
              >
                <Settings size={14} aria-hidden="true" />
                <span>{t.app.settings}</span>
              </Button>
              {accountStatus?.signedIn ? (
                <Button
                  type="button"
                  variant="plain"
                  className="otv-nav-item"
                  onClick={() => {
                    setShowUserMenu(false);
                    void logoutOpenDesign();
                  }}
                >
                  <LogOut size={14} aria-hidden="true" />
                  <span>{t.app.signOut}</span>
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="plain"
                  className="otv-nav-item"
                  onClick={() => {
                    setShowUserMenu(false);
                    void loginOpenDesign();
                  }}
                >
                  <LogIn size={14} aria-hidden="true" />
                  <span>{t.app.signIn}</span>
                </Button>
              )}
            </PopoverContent>
          </Popover>
        </div>
      </aside>

      <main className="otv-home-main">
        <div className="otv-home-container">
          <LazyBoundary
            variant="page"
            resetKey={location.pathname}
            onGoHome={() => void navigate('/')}
          >
            <Outlet />
          </LazyBoundary>
        </div>
      </main>

      <IconButton
        type="button"
        variant="plain"
        className="otv-home-help-fab"
        title={t.app.help}
        aria-label={t.app.help}
        icon={<HelpCircle size={16} strokeWidth={1.7} aria-hidden="true" />}
        onClick={() => openModal('help')}
      />
    </div>
  );
}
