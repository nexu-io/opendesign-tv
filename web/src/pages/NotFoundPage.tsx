import { Compass, FolderKanban, Home } from 'lucide-react';
import { buttonClasses, buttonSizes } from 'open-design-ui/button';
import { Link, useLocation } from 'react-router';
import { useAppStore } from '../store/useAppStore';
import { tx } from '@/i18n/runtime';

export function NotFoundPage() {
  const locale = useAppStore((s) => s.locale);
  const location = useLocation();
  const isZh = locale === 'zh-CN';

  return (
    <div
      className="otv-card otv-card-pad"
      style={{ alignItems: 'center', textAlign: 'center', padding: '44px 24px', gap: 14 }}
      data-testid="not-found-page"
    >
      <Compass size={32} className="otv-subtle" />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxWidth: 460 }}>
        <h1 style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>
          {tx('页面不存在 (404)', 'Page Not Found (404)')}
        </h1>
        <p className="otv-muted" style={{ margin: 0, fontSize: 13 }}>
          {tx('未找到路由「{0}」，请返回首页或前往项目列表。', 'No view matches "{0}". Return to Home or browse your projects.', [location.pathname])}
        </p>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', justifyContent: 'center' }}>
        <Link
          to="/"
          data-odui-component="button"
          className={buttonClasses('primary', buttonSizes.lg)}
          data-testid="not-found-home-link"
        >
          <Home size={14} aria-hidden="true" />
          <span>{tx('返回首页', 'Back to Home')}</span>
        </Link>
        <Link
          to="/projects"
          data-odui-component="button"
          className={buttonClasses('secondary', buttonSizes.lg)}
        >
          <FolderKanban size={14} aria-hidden="true" />
          <span>{tx('全部项目', 'All Projects')}</span>
        </Link>
      </div>
    </div>
  );
}

export default NotFoundPage;
