import { Keyboard, X } from 'lucide-react';
import { IconButton } from 'open-design-ui/icon-button';
import { useAppStore, useI18n } from '../../store/useAppStore';
import { detectClientPlatform, getModKeyLabel } from '../../utils/canvasInput';
import { tx } from '@/i18n/runtime';

export function ShortcutsModal() {
  const t = useI18n();
  const locale = useAppStore((s) => s.locale);
  const closeModal = useAppStore((s) => s.closeModal);

  const platform = detectClientPlatform();
  const mod = getModKeyLabel(platform);
  const isZh = locale === 'zh-CN';

  const items = [
    {
      key: tx('双指滑动 (触控板)', '2-Finger Scroll'),
      desc: tx('触控板自由上下左右平移画布', 'Pan canvas freely on Mac / Win trackpad'),
    },
    {
      key: `${tx('双指捏合', 'Pinch')} / ${mod} + Scroll`,
      desc: tx('以光标为中心平滑缩放画布', 'Zoom canvas around cursor'),
    },
    {
      key: 'Shift + Scroll',
      desc: tx('鼠标滚轮水平平移画布', 'Horizontal canvas pan with mouse wheel'),
    },
    {
      key: 'Space + Drag / Mid-Click',
      desc: tx('任意工具下临时抓手平移画布', 'Temporary hand pan in any tool mode'),
    },
    { key: 'V / H', desc: tx('切换选择指针 / 抓手平移工具', 'Switch Select / Hand tool') },
    { key: `${mod} + 0 / 1 / +/-`, desc: tx('适应画面 / 100% / 放大缩小', 'Fit view / 100% / Zoom in & out') },
    { key: `${mod} + Z / Shift+Z`, desc: tx('撤销 / 重做画布修改', 'Undo / Redo canvas changes') },
    { key: `${mod} + C / V / D`, desc: tx('复制 / 粘贴 / 创建节点副本', 'Copy / Paste / Duplicate nodes') },
    { key: 'Double Click / Right Click', desc: tx('快速创建节点或打开画布右键菜单', 'Quick add node or open context menu') },
    { key: tx('点击端口 + / 拖线松手', 'Click Port + / Drag to Blank'), desc: tx('快速引用当前节点并创建兼容上下游节点', 'Quickly spawn & connect compatible nodes') },
    { key: 'Delete / Backspace', desc: tx('删除选中节点或连线', 'Delete selected node or edge') },
    { key: `${mod} + Enter`, desc: tx('发送 Agent 指令', 'Send Agent prompt') },
    { key: '@', desc: tx('在 Agent 输入框唤起 @模型 / @节点 / @资产 补全', 'Open @model / @node / @asset autocomplete') },
  ];

  return (
    <div className="otv-modal-backdrop" onClick={closeModal}>
      <div className="otv-modal otv-modal-sm" onClick={(e) => e.stopPropagation()}>
        <div className="otv-modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Keyboard size={16} />
            <h2 className="otv-modal-title">{t.modals.shortcutsTitle}</h2>
          </div>
          <IconButton
            type="button"
            variant="ghost"
            size="md"
            aria-label={tx('关闭', 'Close')}
            icon={<X size={16} aria-hidden="true" />}
            onClick={closeModal}
          />
        </div>
        <div className="otv-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {items.map((item) => (
            <div
              key={item.key}
              className="otv-form-row"
              style={{
                padding: '8px 12px',
                borderRadius: 'var(--otv-radius-sm)',
                background: 'var(--otv-surface-2)',
              }}
            >
              <span style={{ fontSize: 12 }}>{item.desc}</span>
              <span className="otv-badge" style={{ fontFamily: 'var(--otv-font-mono)' }}>{item.key}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
