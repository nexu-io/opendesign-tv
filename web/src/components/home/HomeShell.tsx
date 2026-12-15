import { Component, lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import {
  Award,
  BookOpen,
  Cloud,
  Coins,
  FolderKanban,
  Gem,
  HelpCircle,
  Images,
  Keyboard,
  Languages,
  LogIn,
  LogOut,
  MessageSquare,
  Palette,
  Plug,
  Puzzle,
  Settings,
  Sparkles,
  SquarePen,
} from 'lucide-react';
import { Avatar } from 'open-design-ui/avatar';
import { Button } from 'open-design-ui/button';
import { DarkMode } from 'open-design-ui/dark-mode';
import { Divider } from 'open-design-ui/divider';
import { IconButton } from 'open-design-ui/icon-button';
import { Popover, PopoverContent, PopoverTrigger } from 'open-design-ui/popover';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { api } from '../../api/client';
import { preloadHomeTab } from '../../router/lazyPages';
import { homeTabToPath, pathToHomeTab } from '../../router/paths';
import { useAppStore, useI18n, type HomeTab } from '../../store/useAppStore';
import { isHostChromeMode } from '../../utils/hostChrome';
import { formatWorkspaceScope } from '../../utils/accountBilling';
import { LazyBoundary } from '../common/RouteBoundary';
import { isLocale, SUPPORTED_LOCALES, tx } from '@/i18n/runtime';

// The dropdown pulls in the shared menu stack (~44 kB); load it only when the
// account menu opens so the eager entry chunk stays within its size budget.
const SelectDropdown = lazy(() =>
  import('../common/SelectDropdown').then((m) => ({ default: m.SelectDropdown })),
);

/** Keeps the account menu usable if the dropdown chunk fails to load (offline, stale deploy). */
class LocalePickerBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function SidebarUsage({
  signedIn,
  syncedBalanceUsd,
  workspaceLabel,
}: {
  signedIn: boolean;
  syncedBalanceUsd?: number;
  workspaceLabel?: string;
}) {
  const t = useI18n();
  const locale = useAppStore(s => s.locale);
  const [fetchedBalance, setFetchedBalance] = useState<number | null>(null);

  useEffect(() => {
    if (!signedIn) return;
    const controller = new AbortController();
    let loading = false;
    const refresh = async () => {
      if (loading) return;
      loading = true;
      const value = await api.getAccountBalanceUsd(controller.signal).catch(() => null);
      if (!controller.signal.aborted) setFetchedBalance(value);
      loading = false;
    };
    void refresh();
    window.addEventListener('focus', refresh);
    return () => {
      controller.abort();
      window.removeEventListener('focus', refresh);
    };
  }, [signedIn]);

  const balance = syncedBalanceUsd !== undefined ? syncedBalanceUsd : fetchedBalance;
  const amount = balance == null ? null : '$' + balance.toLocaleString(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  });
  const scopePrefix = workspaceLabel ? `${workspaceLabel} · ` : '';
  const description = amount
    ? `${scopePrefix}${t.app.cloudBalance} ${amount} · ${t.app.usageDetails}`
    : `${scopePrefix}${t.app.usageDetails}`;

  return (
    <NavLink
      to={homeTabToPath('usage')}
      className="otv-sidebar-usage"
      data-testid="account-usage"
      title={description}
      aria-label={description}
      data-long-amount={(amount && amount.length > 6) || undefined}
      onMouseEnter={() => void preloadHomeTab('usage')}
      onFocus={() => void preloadHomeTab('usage')}
    >
      {amount ? <><span>{workspaceLabel ?? t.app.balance} </span>{amount}</> : t.app.usageDetails}
    </NavLink>
  );
}

export function HomeShell({ hostChrome: hostChromeProp }: { hostChrome?: boolean } = {}) {
  const hostChrome = hostChromeProp ?? isHostChromeMode();
  const t = useI18n();
  const locale = useAppStore((s) => s.locale);
  const pendingLocale = useAppStore((s) => s.pendingLocale);
  const localeFallback = <span>{SUPPORTED_LOCALES.find((l) => l.value === (pendingLocale ?? locale))?.label}</span>;
  const location = useLocation();
  const navigate = useNavigate();

  const syncHomeRoute = useAppStore((s) => s.syncHomeRoute);
  const setLocale = useAppStore((s) => s.setLocale);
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

  const mainNav: Array<{ id: HomeTab; label: string; icon: typeof SquarePen }> = [
    { id: 'home', label: t.app.home, icon: SquarePen },
    { id: 'projects', label: t.app.projects, icon: FolderKanban },
    { id: 'assets', label: t.app.assets, icon: Images },
    { id: 'mcp', label: t.app.mcp, icon: Plug },
    { id: 'plugins', label: t.app.plugins, icon: Puzzle },
  ];

  const communityNav: Array<{ id: HomeTab; label: string; icon: typeof BookOpen }> = [
    { id: 'academy', label: t.app.academy, icon: BookOpen },
    { id: 'featured', label: t.app.featured, icon: Sparkles },
    { id: 'challenge', label: t.app.challenge, icon: Award },
  ];

  const isZh = locale === 'zh-CN';
  const scope = formatWorkspaceScope(accountStatus, isZh);
  const avatarInitial = accountStatus?.signedIn
    ? (accountStatus.displayName || accountStatus.email || 'O').slice(0, 1).toUpperCase()
    : 'L';
  const userLabel = accountStatus?.signedIn
    ? accountStatus.displayName || accountStatus.email || 'OpenDesign'
    : t.app.byokMode;
  const memberPillText = accountStatus?.signedIn
    ? (accountStatus.plan || accountStatus.billing?.planTier || 'CLOUD').toUpperCase()
    : '1/10';

  return (
    <div className="otv-home-shell" data-testid="home-shell">
      {!hostChrome && (
      <aside className="otv-home-sidebar">
        <div className="otv-sidebar-scroll">
          {mainNav.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.id}
                to={homeTabToPath(item.id)}
                end={item.id === 'home'}
                className={({ isActive }) => `otv-nav-item ${isActive ? 'active' : ''}`}
                data-testid={`nav-${item.id}`}
                onMouseEnter={() => void preloadHomeTab(item.id)}
                onFocus={() => void preloadHomeTab(item.id)}
              >
                <Icon size={15} strokeWidth={1.7} />
                <span title={item.label}>{item.label}</span>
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
                onMouseEnter={() => void preloadHomeTab(item.id)}
                onFocus={() => void preloadHomeTab(item.id)}
              >
                <Icon size={15} strokeWidth={1.7} />
                <span title={item.label}>{item.label}</span>
              </NavLink>
            );
          })}
        </div>

        <div className="otv-sidebar-footer" style={{ position: 'relative' }}>
          <NavLink
            to={homeTabToPath('usage')}
            className={({ isActive }) => `otv-nav-item ${isActive ? 'active' : ''}`}
            data-testid="nav-usage"
            onMouseEnter={() => void preloadHomeTab('usage')}
            onFocus={() => void preloadHomeTab('usage')}
          >
            <Coins size={15} strokeWidth={1.7} />
            <span>{t.app.creditsCost}</span>
          </NavLink>
          <Button
            type="button"
            variant="plain"
            className="otv-nav-item otv-nav-item--member"
            data-testid="sidebar-pricing-btn"
            onClick={() => openModal('pricing', undefined, 'sidebar_pricing')}
          >
            <span className="otv-nav-item--member-left">
              <Gem size={15} strokeWidth={1.7} />
              <span>{t.app.memberCenter}</span>
            </span>
            <span className="otv-member-micro-pill">
              {memberPillText}
            </span>
          </Button>

          {!accountStatus?.signedIn && (
            <Button
              type="button"
              variant="primary"
              size="md"
              style={{ width: '100%', justifyContent: 'center', marginTop: 'var(--od-space-4)' }}
              icon={<LogIn size={13} aria-hidden="true" />}
              data-testid="sidebar-quick-signin-btn"
              onClick={() => void loginOpenDesign({ hookId: 'sidebar_signin' })}
            >
              <span>{t.app.signIn}</span>
            </Button>
          )}

          <Divider hairline="subtle" className="my-1.5 otv-sidebar-divider" />

          <Popover open={showUserMenu} onOpenChange={setShowUserMenu}>
            <div className="otv-sidebar-account">
              <PopoverTrigger
                render={
                  <Button
                    type="button"
                    variant="plain"
                    className="otv-nav-item otv-sidebar-user"
                    data-testid="sidebar-user-btn"
                  >
                    <Avatar size={28} variant="accent" fallback={avatarInitial} alt="" />
                    <span className="otv-sidebar-name" title={userLabel}>
                      {accountStatus?.signedIn ? userLabel : t.app.localKeys}
                    </span>
                  </Button>
                }
              />
              <SidebarUsage
                key={
                  accountStatus?.signedIn
                    ? `${accountStatus.userId || accountStatus.email || 'cloud'}:${accountStatus.workspaceId || 'default'}`
                    : 'local'
                }
                signedIn={Boolean(accountStatus?.signedIn)}
                syncedBalanceUsd={accountStatus?.billing?.balanceUsd}
                workspaceLabel={accountStatus?.signedIn && scope.isTeam ? scope.shortBadge : undefined}
              />
            </div>

            <PopoverContent
              placement="top-start"
              arrow={false}
              sideOffset={6}
              positionerClassName="otv-od-positioner"
              className="otv-user-popover"
            >
              {accountStatus?.signedIn && (
                <>
                  <div className="otv-user-pref-row">
                    <span className="otv-user-pref-title">
                      <Cloud size={14} aria-hidden="true" />
                      {scope.isTeam
                        ? `${tx('团队', 'Team')} · ${scope.displayName}`
                        : 'OpenDesign Cloud'}
                    </span>
                  </div>
                  <Divider hairline="subtle" />
                </>
              )}
              <div className="otv-user-pref-row">
                <span className="otv-user-pref-title">
                  <Palette size={14} aria-hidden="true" />
                  <span>{tx('外观', 'Theme')}</span>
                </span>
                <DarkMode
                  size="sm"
                  value={theme}
                  onValueChange={(mode) => setTheme(mode)}
                  aria-label={tx('切换主题模式', 'Switch theme mode')}
                  labels={
                    { system: tx('跟随系统', 'System'), light: tx('浅色', 'Light'), dark: tx('深色', 'Dark') }
                  }
                />
              </div>

              <div className="otv-user-pref-row">
                <span className="otv-user-pref-title">
                  <Languages size={14} aria-hidden="true" />
                  <span>{t.app.language}</span>
                </span>
                <LocalePickerBoundary fallback={localeFallback}>
                  <Suspense fallback={localeFallback}>
                    <SelectDropdown
                      size="sm"
                      placement="bottom-end"
                      style={{ minWidth: 132 }}
                      value={pendingLocale ?? locale}
                      ariaLabel={t.app.language}
                      testId="locale-select"
                      onValueChange={(val) => {
                        if (isLocale(val)) setLocale(val);
                      }}
                      options={SUPPORTED_LOCALES.map(({ value, label }) => ({ value, label }))}
                    />
                  </Suspense>
                </LocalePickerBoundary>
              </div>

              <Divider hairline="subtle" />

              <Button
                type="button"
                variant="plain"
                className="otv-nav-item"
                data-testid="sidebar-membership-btn"
                onClick={() => {
                  setShowUserMenu(false);
                  openModal('pricing');
                }}
              >
                <Gem size={14} style={{ color: 'var(--otv-member-ink)' }} aria-hidden="true" />
                <span>{t.app.memberCenter}</span>
              </Button>
              <Button
                type="button"
                variant="plain"
                className="otv-nav-item"
                data-testid="sidebar-settings-btn"
                onClick={() => {
                  setShowUserMenu(false);
                  openModal('settings', 'models');
                }}
              >
                <Settings size={14} aria-hidden="true" />
                <span>{t.app.settings}</span>
              </Button>
              <Button
                type="button"
                variant="plain"
                className="otv-nav-item"
                data-testid="sidebar-shortcuts-btn"
                onClick={() => {
                  setShowUserMenu(false);
                  openModal('shortcuts');
                }}
              >
                <Keyboard size={14} aria-hidden="true" />
                <span>{t.app.shortcuts}</span>
              </Button>
              <Button
                type="button"
                variant="plain"
                className="otv-nav-item"
                data-testid="sidebar-feedback-btn"
                onClick={() => {
                  setShowUserMenu(false);
                  openModal('settings', 'feedback');
                }}
              >
                <MessageSquare size={14} aria-hidden="true" />
                <span>{t.app.feedback}</span>
              </Button>
              <Divider hairline="subtle" />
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
                    void loginOpenDesign({ hookId: 'sidebar_signin' });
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
      )}

      <main
        className="otv-home-main"
        style={hostChrome ? { padding: 'var(--od-space-16) var(--od-space-20)' } : undefined}
      >
        <div className="otv-home-container">
          {hostChrome && (matchedTab === 'academy' || matchedTab === 'featured' || matchedTab === 'challenge') && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-6)', marginBottom: 'var(--od-space-14)' }}>
              {communityNav.map((item) => {
                const Icon = item.icon;
                return (
                  <Button
                    key={item.id}
                    type="button"
                    variant={matchedTab === item.id ? 'primary' : 'secondary'}
                    size="md"
                    onMouseEnter={() => void preloadHomeTab(item.id)}
                    onFocus={() => void preloadHomeTab(item.id)}
                    onClick={() => void navigate(homeTabToPath(item.id))}
                  >
                    <Icon size={13} aria-hidden="true" />
                    <span title={item.label}>{item.label}</span>
                  </Button>
                );
              })}
            </div>
          )}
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
