import { useRef, useState } from 'react';
import {
  Box,
  Check,
  Clapperboard,
  FileArchive,
  FileText,
  FolderOpen,
  FolderSync,
  Globe,
  Sparkles,
  Wand2,
} from 'lucide-react';
import { Button } from 'open-design-ui/button';
import { useNavigate } from 'react-router';
import { buildWorkspacePath } from '../../router/paths';
import { useAppStore, useI18n } from '../../store/useAppStore';
import { tx } from '@/i18n/runtime';
import './plugins-view.css';

interface BuiltInSkillItem {
  id: string;
  icon: typeof Sparkles;
  titleZh: string;
  titleEn: string;
  descZh: string;
  descEn: string;
  promptZh: string;
  promptEn: string;
}

const BUILT_IN_SKILLS: BuiltInSkillItem[] = [
  {
    id: 'opentv-director',
    icon: Wand2,
    titleZh: '无限画布导演',
    titleEn: 'Canvas Director',
    descZh: '把自然语言创意拆解并编排为完整画布工作流（脚本 → 关键帧 → 视频 → 配音 → 合成）。',
    descEn: 'Turn natural-language ideas into wired canvas workflows from script and keyframes to final cut.',
    promptZh: '使用 OpenTV 的 opentv-director 技能，帮我把这段创意搭成一条可运行的画布工作流：',
    promptEn: 'Use the OpenTV opentv-director skill to turn this idea into a runnable canvas workflow:',
  },
  {
    id: 'opentv-short-drama',
    icon: Clapperboard,
    titleZh: '9:16 竖屏短剧',
    titleEn: '9:16 Vertical Short Drama',
    descZh: '3 秒黄金钩子开场、角色一致性、低成本视频生成与竖屏字幕安全区排版。',
    descEn: 'Vertical short drama pipeline with 3s hooks, character lock, low-cost video clips, and FFmpeg merge.',
    promptZh: '使用 OpenTV 的 opentv-short-drama 技能，帮我规划一部 9:16 竖屏短剧的分镜与画布：',
    promptEn: 'Use the OpenTV opentv-short-drama skill to plan a 9:16 vertical short drama storyboard and canvas:',
  },
  {
    id: 'opentv-comic-drama',
    icon: Sparkles,
    titleZh: '国风 / 二次元漫剧',
    titleEn: 'Motion Comic Playbook',
    descZh: '小说或脚本拆解、角色定妆表、条漫分镜帧与动态视频旁白成片。',
    descEn: 'Novel-to-comic pipeline covering character sheets, dynamic comic panels, motion clips, and voiceover.',
    promptZh: '使用 OpenTV 的 opentv-comic-drama 技能，帮我把这段故事做成角色定妆与漫剧分镜画布：',
    promptEn: 'Use the OpenTV opentv-comic-drama skill to build character sheets and a motion comic canvas for this story:',
  },
  {
    id: 'opentv-3d-sculta',
    icon: Box,
    titleZh: '3D 场景预演（Sculta）',
    titleEn: '3D Scene Blocking (Sculta)',
    descZh: '参数化搭建 3D 场景与道具，输出多视角参考图对齐后续生图与生视频构图。',
    descEn: 'Parametrically block 3D scenes and props, then render multi-view references for consistent image/video shots.',
    promptZh: '使用 OpenTV 的 opentv-3d-sculta 技能，帮我搭建一个 3D 预演场景并输出多视角参考图：',
    promptEn: 'Use the OpenTV opentv-3d-sculta skill to build a 3D blocking scene and render multi-view references:',
  },
];

const UPCOMING_IMPORTERS = [
  {
    id: 'feishu-doc-importer',
    icon: FileText,
    titleZh: '飞书文档剧本导入',
    titleEn: 'Feishu / Lark Doc Importer',
  },
  {
    id: 'web-markdown-importer',
    icon: Globe,
    titleZh: '网页 & Markdown 剧本导入',
    titleEn: 'Web & Markdown Importer',
  },
];

export function PluginsView() {
  const t = useI18n();
  const navigate = useNavigate();
  const locale = useAppStore((s) => s.locale);
  const isZh = locale === 'zh-CN';
  const openModal = useAppStore((s) => s.openModal);
  const importProjectZip = useAppStore((s) => s.importProjectZip);
  const pushToast = useAppStore((s) => s.pushToast);

  const zipInputRef = useRef<HTMLInputElement | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [importingZip, setImportingZip] = useState(false);

  const copyPrompt = async (id: string, text: string) => {
    let copied = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch {
      copied = false;
    }

    if (!copied && typeof document !== 'undefined') {
      try {
        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.setAttribute('readonly', 'true');
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        textarea.style.pointerEvents = 'none';
        document.body.appendChild(textarea);
        textarea.select();
        copied = document.execCommand('copy');
        document.body.removeChild(textarea);
      } catch {
        copied = false;
      }
    }

    if (copied) {
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1800);
    } else {
      pushToast(
        tx('自动复制失败，请手动复制', 'Clipboard unavailable — please copy manually'),
        'error',
      );
    }
  };

  const handleZipImport = async (file: File | undefined) => {
    if (!file || importingZip) return;
    setImportingZip(true);
    try {
      const imported = await importProjectZip(file);
      pushToast(tx('项目包导入成功', 'Project imported'), 'success');
      const cid =
        useAppStore.getState().activeCanvasId ??
        imported.activeCanvasId ??
        imported.canvases?.[0]?.id;
      void navigate(buildWorkspacePath(imported.id, 'canvas', cid));
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Import failed', 'error');
    } finally {
      setImportingZip(false);
    }
  };

  return (
    <div className="otv-plugins-page" data-testid="plugins-view">
      {/* Minimal Header */}
      <div className="otv-plugins-header">
        <h1 className="otv-page-title">{t.plugins.title}</h1>
        <div className="otv-page-subtitle">{t.plugins.subtitle}</div>
      </div>

      {/* Built-in Creative Skills (all 4 real bundled skills) */}
      <section className="otv-plugins-section">
        <div className="otv-plugins-section-head">
          <h2 className="otv-plugins-section-title">{t.plugins.builtInSkills}</h2>
          <span className="otv-plugins-section-hint">
            {tx('已内置，连接 MCP 后自动同步到外部 Agent', 'Bundled — auto-synced when connected via MCP')}
          </span>
        </div>

        <div className="otv-grid-2">
          {BUILT_IN_SKILLS.map((skill) => {
            const Icon = skill.icon;
            const promptText = tx(skill.promptZh, skill.promptEn);
            return (
              <div key={skill.id} className="otv-card otv-plugins-skill-card">
                <div className="otv-plugins-skill-body">
                  <div className="otv-plugins-skill-head">
                    <Icon size={15} className="otv-accent-text" aria-hidden="true" />
                    <strong className="otv-plugins-skill-title">
                      {tx(skill.titleZh, skill.titleEn)}
                    </strong>
                  </div>
                  <div className="otv-plugins-skill-desc">
                    {tx(skill.descZh, skill.descEn)}
                  </div>
                </div>

                <div className="otv-plugins-skill-footer">
                  <span className="otv-plugins-skill-slug">{skill.id}</span>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    icon={copiedId === skill.id ? <Check size={12} aria-hidden="true" /> : <Sparkles size={12} aria-hidden="true" />}
                    onClick={() => void copyPrompt(skill.id, promptText)}
                  >
                    <span>
                      {copiedId === skill.id
                        ? t.app.copied
                        : tx('复制调用指令', 'Copy Prompt')}
                    </span>
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Actionable Workspace Extension + Subtle Upcoming Strip */}
      <section className="otv-plugins-section">
        <h2 className="otv-plugins-section-title">
          {tx('工作区与导入扩展', 'Workspace & Importers')}
        </h2>

        <div className="otv-card otv-plugins-ext-card">
          <div className="otv-plugins-ext-main">
            <FolderSync size={17} className="otv-accent-text otv-plugins-ext-icon" aria-hidden="true" />
            <div className="otv-plugins-ext-body">
              <div className="otv-plugins-ext-title-row">
                <strong className="otv-plugins-ext-title">
                  {tx('本地文件夹同步 & .opentv.zip', 'Local Folder Sync & .opentv.zip')}
                </strong>
                <span className="otv-badge otv-badge-success">
                  {tx('已启用', 'Active')}
                </span>
              </div>
              <div className="otv-plugins-ext-desc">
                {tx('挂载任意本地目录实时双向同步画布与素材，或导入单文件 .opentv.zip 项目包。', 'Mount any local folder for live canvas/asset sync, or import a portable .opentv.zip archive.')}
              </div>
            </div>
          </div>

          <div className="otv-plugins-ext-actions">
            <Button
              type="button"
              variant="primary"
              size="lg"
              icon={<FolderOpen size={14} aria-hidden="true" />}
              onClick={() => openModal('link-folder')}
              data-testid="plugins-link-folder-btn"
            >
              <span>{t.home.linkFolder}</span>
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="lg"
              loading={importingZip}
              icon={importingZip ? undefined : <FileArchive size={14} aria-hidden="true" />}
              onClick={() => zipInputRef.current?.click()}
              data-testid="plugins-import-zip-btn"
            >
              <span>{t.home.importZip}</span>
            </Button>
            <input
              ref={zipInputRef}
              type="file"
              accept=".zip,.opentv.zip"
              hidden
              onChange={(e) => {
                void handleZipImport(e.currentTarget.files?.[0]);
                e.currentTarget.value = '';
              }}
            />
          </div>
        </div>

        <div className="otv-plugins-upcoming">
          <span className="otv-plugins-upcoming-label">
            {tx('即将支持', 'Coming soon')}
          </span>
          {UPCOMING_IMPORTERS.map((item, idx) => {
            const Icon = item.icon;
            return (
              <span key={item.id} className="otv-plugins-upcoming-item">
                {idx > 0 && <span className="otv-plugins-upcoming-dot" aria-hidden="true" />}
                <Icon size={12} aria-hidden="true" />
                <span>{tx(item.titleZh, item.titleEn)}</span>
              </span>
            );
          })}
        </div>
      </section>
    </div>
  );
}
