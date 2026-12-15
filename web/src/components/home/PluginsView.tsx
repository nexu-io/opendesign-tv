import { useState } from 'react';
import {
  ArrowRight,
  Bot,
  Check,
  Copy,
  FileText,
  FolderSync,
  Globe,
  Layers,
  Plug,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import { Button, buttonClasses, buttonSizes } from 'open-design-ui/button';
import { Link } from 'react-router';
import { homeTabToPath } from '../../router/paths';
import { useAppStore, useI18n } from '../../store/useAppStore';

const BUILT_IN_SKILLS = [
  {
    id: 'opentv-director',
    name: 'opentv-director',
    titleZh: 'OpenTV 无限画布导演技能',
    titleEn: 'OpenTV Canvas Director Skill',
    descZh: '将自然语言创意直接转化为画布节点工作流（文本 -> 分镜 -> 关键帧 -> 视频 -> 配音 -> FFmpeg 合成）。',
    descEn: 'Convert natural language ideas into wired canvas DAG workflows and run generation via MCP.',
  },
  {
    id: 'opentv-short-drama',
    name: 'opentv-short-drama',
    titleZh: '9:16 竖屏短剧全流程技能',
    titleEn: '9:16 Vertical Short Drama Playbook',
    descZh: '3秒黄金钩子开场、角色一致性、H3/HappyWan 低成本生视频与竖屏字幕安全区排版。',
    descEn: 'End-to-end vertical short drama pipeline with 3s viral hooks, H3/HappyWan clips, and FFmpeg merge.',
  },
  {
    id: 'opentv-comic-drama',
    name: 'opentv-comic-drama',
    titleZh: '国风/二次元漫剧制作技能',
    titleEn: 'Motion Comic Production Playbook',
    descZh: '小说/脚本拆解 -> Nano Banana 3 / GPT Image 2.6 定妆与条漫帧 -> 动效视频与旁白成片。',
    descEn: 'Novel-to-comic pipeline using Nano Banana 3 character sheets, dynamic panels, and voiceover.',
  },
];

const WORKSPACE_PLUGINS = [
  {
    id: 'local-folder-sync',
    icon: FolderSync,
    status: 'active' as const,
    titleZh: '本地文件夹双向同步 & 项目包',
    titleEn: 'Local Folder Sync & .opentv.zip',
    descZh: '挂载任意本地目录并通过 fs.watch 实时双向同步画布 JSON、素材与会话，支持单文件 .opentv.zip 打包迁移。',
    descEn: 'Mount any local folder with live fs.watch canvas/asset sync and portable .opentv.zip archives.',
  },
  {
    id: 'feishu-doc-importer',
    icon: FileText,
    status: 'upcoming' as const,
    titleZh: '飞书文档剧本导入插件',
    titleEn: 'Feishu / Lark Doc Script Plugin',
    descZh: '双模式（lark-cli / OpenAPI）直读飞书云文档剧本与角色设定集，粘贴链接一键拆成短漫剧工作流。',
    descEn: 'Read scripts & story bibles directly from Feishu/Lark Docs and turn them into shot workflows.',
  },
  {
    id: 'web-markdown-importer',
    icon: Globe,
    status: 'upcoming' as const,
    titleZh: '通用网页 & Markdown 剧本导入',
    titleEn: 'Web & Markdown Importer',
    descZh: '导入本地 Markdown、小说大纲或公开网页内容，自动提取角色/场景实体并生成分镜画布。',
    descEn: 'Import Markdown, outlines, or web articles to extract entities and seed storyboard canvases.',
  },
];

export function PluginsView() {
  const t = useI18n();
  const locale = useAppStore((s) => s.locale);
  const isZh = locale === 'zh-CN';
  const mcpConfig = useAppStore((s) => s.mcpConfig);
  const skills = useAppStore((s) => s.skills);
  const refreshAgents = useAppStore((s) => s.refreshAgents);
  const refreshMcpConfig = useAppStore((s) => s.refreshMcpConfig);
  const refreshSkills = useAppStore((s) => s.refreshSkills);
  const openModal = useAppStore((s) => s.openModal);

  const [copiedId, setCopiedId] = useState<string | null>(null);

  const copyText = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1800);
    } catch {
      // ignore
    }
  };

  const toolCount = mcpConfig?.tools?.length ?? 28;
  const hostCount = mcpConfig?.clients?.length ?? 8;
  const skillCount = skills.length > 0 ? skills.length : BUILT_IN_SKILLS.length;
  const featuredSkills =
    skills.length > 0
      ? skills.filter((s) => s.featured).slice(0, 6)
      : BUILT_IN_SKILLS.map((s) => ({
          id: s.id,
          titleZh: s.titleZh,
          titleEn: s.titleEn,
          summaryZh: s.descZh,
          summaryEn: s.descEn,
          slashCommand: `/${s.id.replace('opentv-', '')}`,
          resourceUri: `opentv://skills/${s.id.replace('opentv-', '')}`,
          coverUrl: undefined as string | undefined,
        }));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }} data-testid="plugins-view">
      <div className="otv-page-header">
        <div>
          <h1 className="otv-page-title">{t.plugins.title}</h1>
          <div className="otv-page-subtitle">{t.plugins.subtitle}</div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexShrink: 0, flexWrap: 'wrap' }}>
          <Button
            type="button"
            variant="secondary"
            size="lg"
            icon={<RefreshCw size={14} aria-hidden="true" />}
            onClick={() => {
              void refreshAgents();
              void refreshMcpConfig();
              void refreshSkills();
            }}
          >
            <span>{t.app.refresh}</span>
          </Button>
          <Button
            type="button"
            variant="primary"
            size="lg"
            icon={<Bot size={14} aria-hidden="true" />}
            onClick={() => openModal('settings', 'agents')}
          >
            <span>{t.settings.creativeAgent}</span>
          </Button>
        </div>
      </div>

      {/* Dedicated Skill Marketplace & MCP Hub Cross-Link Banners */}
      <div className="otv-grid-2">
        <section className="otv-card otv-card-pad otv-plugin-banner-card">
          <div className="otv-form-row otv-plugin-banner-row">
            <div className="otv-plugin-banner-lead">
              <Layers size={18} className="otv-accent-text" />
              <div>
                <div className="otv-plugin-banner-title">
                  {isZh ? 'OpenTV 技能市场 (Skill Marketplace)' : 'OpenTV Skill Marketplace'}
                </div>
                <div className="otv-subtle otv-plugin-banner-desc">
                  {isZh
                    ? `含 ${skillCount} 个覆盖 7 大赛道的原创 Skill 包，支持源码预览、费用边界标识、本地导入与一键安装到 Agent。`
                    : `Browse ${skillCount} original playbooks across 7 creative tracks with source preview, spend guards, local import, and 1-click Agent install.`}
                </div>
              </div>
            </div>
            <Link
              to={homeTabToPath('skills')}
              data-odui-component="button"
              className={buttonClasses('primary', buttonSizes.lg)}
              data-testid="goto-skills-marketplace"
            >
              <span>{isZh ? '进入技能市场' : 'Open Skills'}</span>
              <ArrowRight size={14} aria-hidden="true" />
            </Link>
          </div>
        </section>

        <section className="otv-card otv-card-pad otv-plugin-banner-card">
          <div className="otv-form-row otv-plugin-banner-row">
            <div className="otv-plugin-banner-lead">
              <Plug size={18} className="otv-accent-text" />
              <div>
                <div className="otv-plugin-banner-title">
                  {isZh ? 'MCP 无头接入中心已独立升级' : 'Dedicated Headless MCP Hub'}
                </div>
                <div className="otv-subtle otv-plugin-banner-desc">
                  {isZh
                    ? `含 ${toolCount} 个 Headless MCP 工具全景、${hostCount} 个外部 Agent 宿主一键写入与实时握手自检。`
                    : `Explore all ${toolCount} headless MCP tools, ${hostCount} agent host configs, and real-time handshake checks.`}
                </div>
              </div>
            </div>
            <Link
              to={homeTabToPath('mcp')}
              data-odui-component="button"
              className={buttonClasses('secondary', buttonSizes.lg)}
              data-testid="goto-mcp-hub"
            >
              <span>{isZh ? '前往 MCP 页面' : 'Open MCP Hub'}</span>
              <ArrowRight size={14} aria-hidden="true" />
            </Link>
          </div>
        </section>
      </div>

      {/* Workspace & Document Plugins */}
      <section style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>
          {isZh ? '外部文档与工作区插件' : 'Workspace & Document Plugins'}
        </h2>
        <div className="otv-grid-3">
          {WORKSPACE_PLUGINS.map((plugin) => {
            const Icon = plugin.icon;
            const isActive = plugin.status === 'active';
            return (
              <div key={plugin.id} className="otv-card otv-card-pad" style={{ gap: 8 }}>
                <div className="otv-form-row">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                    <Icon size={15} className="otv-accent-text" />
                    <strong style={{ fontSize: 13 }}>{isZh ? plugin.titleZh : plugin.titleEn}</strong>
                  </div>
                  <span className={`otv-badge ${isActive ? 'otv-badge-success' : ''}`}>
                    {isActive ? (isZh ? '已启用' : 'Active') : isZh ? '即将上线' : 'Planned'}
                  </span>
                </div>
                <div className="otv-muted" style={{ fontSize: 12, lineHeight: 1.55 }}>
                  {isZh ? plugin.descZh : plugin.descEn}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Built-in & Featured Skills */}
      <section className="otv-plugin-banner-card" style={{ display: 'flex', flexDirection: 'column' }}>
        <div className="otv-form-row">
          <h2 className="otv-plugin-banner-title" style={{ margin: 0 }}>{t.plugins.builtInSkills}</h2>
          <Link
            to={homeTabToPath('skills')}
            className="otv-link-action"
          >
            <span>{isZh ? `查看全部 ${skillCount} 个技能` : `View all ${skillCount} skills`}</span>
            <ArrowRight size={12} aria-hidden="true" />
          </Link>
        </div>
        <div className="otv-grid-3">
          {featuredSkills.map((skill) => {
            const uri = skill.resourceUri;
            return (
              <div key={skill.id} className="otv-card otv-plugin-featured-card">
                {skill.coverUrl && (
                  <div className="otv-skill-cover">
                    <img
                      src={skill.coverUrl}
                      alt={isZh ? skill.titleZh : skill.titleEn}
                      className="otv-skill-cover-img"
                      loading="lazy"
                      decoding="async"
                    />
                    <div className="otv-skill-cover-scrim" />
                    <div className="otv-skill-cover-bottom">
                      <code className="otv-skill-cover-chip" style={{ fontFamily: 'var(--otv-font-mono)' }}>
                        {skill.slashCommand}
                      </code>
                    </div>
                  </div>
                )}
                <div className="otv-card-pad otv-plugin-featured-body">
                  <div className="otv-form-row">
                    <div className="otv-plugin-featured-title-row">
                      <Sparkles size={15} className="otv-accent-text shrink-0" />
                      <strong className="otv-plugin-featured-title">{isZh ? skill.titleZh : skill.titleEn}</strong>
                    </div>
                    {!skill.coverUrl && (
                      <code className="otv-badge otv-badge-accent">{skill.slashCommand}</code>
                    )}
                  </div>
                  <div className="otv-muted otv-plugin-featured-desc">
                    {isZh ? skill.summaryZh : skill.summaryEn}
                  </div>
                  <div className="otv-form-row otv-plugin-featured-footer">
                    <code className="otv-plugin-featured-uri">
                      {uri}
                    </code>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      icon={copiedId === uri ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                      onClick={() => void copyText(uri, uri)}
                    >
                      <span>{copiedId === uri ? t.app.copied : t.app.copy}</span>
                    </Button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
