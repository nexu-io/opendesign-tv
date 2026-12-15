import { useEffect } from 'react';
import { resolveThemeMode } from 'open-design-ui/dark-mode';
import { useAppStore } from '../store/useAppStore';
import { getRuntimeLocale, htmlLang, tx } from '@/i18n/runtime';

function upsertMeta(attrName: 'name' | 'property', key: string, content: string): void {
  if (typeof document === 'undefined') return;
  let el = document.querySelector(`meta[${attrName}="${key}"]`) as HTMLMetaElement | null;
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attrName, key);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

/**
 * Keeps page `<title>`, `lang`, `theme-color`, TDK meta, Open Graph, and Twitter tags
 * synchronized with active route, workspace view, project name, locale, and theme.
 */
export function useDocumentMeta(): void {
  const locale = useAppStore((s) => s.locale);
  const theme = useAppStore((s) => s.theme);
  const route = useAppStore((s) => s.route);
  const homeTab = useAppStore((s) => s.homeTab);
  const viewMode = useAppStore((s) => s.viewMode);
  const activeProjectId = useAppStore((s) => s.activeProjectId);
  const projects = useAppStore((s) => s.projects);

  useEffect(() => {
    const isZh = locale === 'zh-CN';
    const activeProject = activeProjectId ? projects.find((p) => p.id === activeProjectId) : undefined;

    let title: string;
    let description: string;

    if (route === 'workspace' && activeProject) {
      if (viewMode === 'storyboard') {
        title = tx('{0} · 分镜故事板与多轨成片 — OpenTV', '{0} · Storyboard & Multi-Track Timeline — OpenTV', [activeProject.name]);
        description = tx('正在 OpenTV 分镜故事板编辑《{0}》：锁定角色画风一致性、调整多轨配音与字幕，一键合成成品 MP4。', 'Editing {0} in OpenTV Storyboard: character consistency lock, multi-track TTS/BGM timeline, and FFmpeg SRT export.', [activeProject.name]);
      } else {
        title = tx('{0} · 无限画布工作台 — OpenTV', '{0} · Infinite Canvas — OpenTV', [activeProject.name]);
        description = tx('正在 OpenTV 无限画布编排《{0}》：结合 GPT 6.3 Astra / Codex / Antigravity 与 1/10 成本多模态模型制作短剧与漫剧。', 'Orchestrating {0} on OpenTV Infinite Canvas with reasoning agents and 1/10-cost multimodal video models.', [activeProject.name]);
      }
    } else if (route === 'settings') {
      title = tx('设置中心 · OpenTV 无限画布视频工作站', 'Settings · OpenTV AI Video Studio');
      description = tx('在 OpenTV 设置中心配置 OpenDesign 云端账号、AtlasCloud / Fal / WaveSpeed 等多模态供应商、本地 Codex / Antigravity / Claude Code Agent 与 MCP 连接。', 'Configure OpenDesign Cloud sign-in, BYOK multimodal providers (AtlasCloud, Fal, WaveSpeed), local Agents (Codex, Antigravity, Claude Code), and MCP tools in OpenTV.');
    } else {
      const tabTitlesZh: Record<string, string> = {
        home: 'OpenTV — 开源 AI 短剧、漫剧与无限画布视频工作站 | Open-Source Alternative to Higgsfield & LibTV',
        projects: '全部本地项目 · OpenTV 无限画布视频工作站',
        assets: '生成历史与素材库 · OpenTV 无限画布视频工作站',
        mcp: 'Headless MCP 工具与外部 Agent 接入 · OpenTV',
        plugins: '插件扩展与内置创作技能 · OpenTV',
        usage: '积分、消耗与 1/10 成本对比统计 · OpenTV',
        academy: '短剧与漫剧实战学院 · OpenTV',
        featured: '全部模板 · OpenTV',
        challenge: '创作者挑战赛与榜单 · OpenTV',
      };
      const tabTitlesEn: Record<string, string> = {
        home: 'OpenTV — Open-Source Alternative to Higgsfield & LibTV · Code-to-Everything AI Video Studio',
        projects: 'All Local Projects · OpenTV AI Video Studio',
        assets: 'Assets & Generation History · OpenTV AI Video Studio',
        mcp: 'Headless MCP Tools & Local Agent Hub · OpenTV',
        plugins: 'Plugins, Importers & Built-In Director Skills · OpenTV',
        usage: 'Usage, Cost & 1/10-Cost Savings Analytics · OpenTV',
        academy: 'Short Drama & Motion Comic Academy · OpenTV',
        featured: 'All templates · OpenTV',
        challenge: 'Creator Arena & Challenges · OpenTV',
      };
      title = tx(tabTitlesZh[homeTab] ?? tabTitlesZh.home, tabTitlesEn[homeTab] ?? tabTitlesEn.home);
      description = tx('OpenTV（opendesign.tv）是 Higgsfield 与 LibTV 的开源替代方案与无限画布 AI 视频工作站。结合 GPT 6.3 Astra、Codex、Antigravity 与 MiniMax H3、HappyWan、MAGI-2 等 1/10 成本多模态模型，一站式打造 AI 短剧与漫剧。', 'OpenTV (opendesign.tv) is an open-source alternative to Higgsfield & LibTV — an infinite-canvas AI video studio pairing GPT 6.3 Astra, Codex & Antigravity with 1/10-cost video models (MiniMax H3, HappyWan, MAGI-2) for short dramas & motion comics.');
    }

    const keywords = tx('OpenTV, opendesign.tv, AI视频创作, AI短剧, AI漫剧, 无限画布, Higgsfield替代, LibTV替代, Higgsfield alternative, LibTV alternative, OpenDesign, GPT 6.3 Astra, MiniMax H3, HappyWan, MAGI-2, Nano Banana 3, MCP, Codex, Antigravity, Claude Code', 'OpenTV, opendesign.tv, AI video studio, AI short drama, motion comic, infinite canvas, open-source Higgsfield alternative, open-source LibTV alternative, OpenDesign, GPT 6.3 Astra, MiniMax H3, HappyWan, MAGI-2, Nano Banana 3, MCP, Codex, Antigravity');

    const origin =
      typeof window !== 'undefined' && /^https?:\/\//i.test(window.location.origin) && !window.location.hostname.startsWith('127.') && window.location.hostname !== 'localhost'
        ? window.location.origin
        : 'https://opendesign.tv';
    const ogImageUrl = `${origin}/${getRuntimeLocale() === 'zh-CN' ? 'og-image.png' : 'og-image-en.png'}`;

    document.title = title;
    document.documentElement.setAttribute('lang', htmlLang(getRuntimeLocale()));

    const syncThemeColor = () => {
      const resolvedTheme = resolveThemeMode(theme);
      document.documentElement.setAttribute('data-theme', resolvedTheme);
      document.documentElement.style.colorScheme = resolvedTheme;
      const themeColorMeta = document.querySelector('meta[name="theme-color"]') as HTMLMetaElement | null;
      if (themeColorMeta) {
        const nextColor = resolvedTheme === 'light'
          ? themeColorMeta.getAttribute('data-light') || '#f7f8fa'
          : themeColorMeta.getAttribute('data-dark') || '#0d0d10';
        themeColorMeta.setAttribute('content', nextColor);
      }
    };
    syncThemeColor();

    let mq: MediaQueryList | null = null;
    if (theme === 'system' && typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      mq = window.matchMedia('(prefers-color-scheme: dark)');
      mq.addEventListener('change', syncThemeColor);
    }

    upsertMeta('name', 'description', description);
    upsertMeta('name', 'keywords', keywords);
    upsertMeta('property', 'og:title', title);
    upsertMeta('property', 'og:description', description);
    upsertMeta('property', 'og:locale', getRuntimeLocale().replace('-', '_'));
    upsertMeta('property', 'og:image', ogImageUrl);
    upsertMeta('property', 'og:image:secure_url', ogImageUrl);
    upsertMeta(
      'property',
      'og:image:alt',
      tx('OpenTV 无限画布 AI 短剧与漫剧工作站：多节点工作流与 1/10 成本模型展示', 'OpenTV infinite-canvas AI short drama and motion comic production studio'),
    );
    upsertMeta('name', 'twitter:title', title);
    upsertMeta('name', 'twitter:description', description);
    upsertMeta('name', 'twitter:image', ogImageUrl);
    upsertMeta(
      'name',
      'twitter:image:alt',
      tx('OpenTV 无限画布 AI 短剧与漫剧工作站：多节点工作流与 1/10 成本模型展示', 'OpenTV infinite-canvas AI short drama and motion comic production studio'),
    );

    return () => {
      mq?.removeEventListener('change', syncThemeColor);
    };
  }, [locale, theme, route, homeTab, viewMode, activeProjectId, projects]);
}
