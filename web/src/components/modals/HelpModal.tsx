import { HelpCircle, X } from 'lucide-react';
import { IconButton } from 'open-design-ui/icon-button';
import { useAppStore, useI18n } from '../../store/useAppStore';
import { tx } from '@/i18n/runtime';

export function HelpModal() {
  const t = useI18n();
  const locale = useAppStore((s) => s.locale);
  const closeModal = useAppStore((s) => s.closeModal);

  return (
    <div className="otv-modal-backdrop" onClick={closeModal}>
      <div className="otv-modal otv-modal-sm" onClick={(e) => e.stopPropagation()}>
        <div className="otv-modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <HelpCircle size={16} />
            <h2 className="otv-modal-title">{t.modals.helpTitle}</h2>
          </div>
          <IconButton
            type="button"
            variant="ghost"
            size="md"
            aria-label={t.app.close}
            icon={<X size={16} aria-hidden="true" />}
            onClick={closeModal}
          />
        </div>
        <div className="otv-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12, fontSize: 12 }}>
          <div className="otv-card otv-card-pad" style={{ background: 'var(--otv-surface-2)', gap: 6 }}>
            <strong>1. {tx('无限画布 DAG 创作', 'Infinite Canvas DAG')}</strong>
            <span className="otv-muted">
              {tx('双击画布添加节点（文本/脚本/AI导演台/图片/视频/音频/剪辑器），拖拽连线后点击节点运行，或一键运行整条工作流。', 'Double-click to add nodes, wire handles together, and run individual nodes or the full workflow.')}
            </span>
          </div>
          <div className="otv-card otv-card-pad" style={{ background: 'var(--otv-surface-2)', gap: 6 }}>
            <strong>2. {tx('故事板 & FFmpeg 成片', 'Storyboard & FFmpeg Render')}</strong>
            <span className="otv-muted">
              {tx('点击左下角切换至「故事板」视图，按镜头审阅并一键合成带音轨的 9:16 或 16:9 完整 MP4 成片。', 'Switch to Storyboard from the bottom-left bar to review shots and stitch a final MP4 via FFmpeg.')}
            </span>
          </div>
          <div className="otv-card otv-card-pad" style={{ background: 'var(--otv-surface-2)', gap: 6 }}>
            <strong>3. {tx('Agent 原生协作与 MCP', 'Agent-Native & MCP')}</strong>
            <span className="otv-muted">
              {tx('支持内置创作 Agent 与本地 Codex / Antigravity / Claude Code，输入 @ 可直接引用模型、节点与资产。', 'Use the built-in Agent or local CLIs with @mentions and built-in MCP tools.')}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
