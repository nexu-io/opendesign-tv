import { NodeToolbar, useStore } from '@xyflow/react';
import { Copy, GitBranch, Maximize2, Play, Trash2 } from 'lucide-react';
import { IconButton } from 'open-design-ui/icon-button';
import { useAppStore } from '@/store/useAppStore';
import { tx } from '@/i18n/runtime';

interface NodeActionsProps {
  id: string;
  busy: boolean;
  hovered: boolean;
  onPreview?: () => void;
}

export function NodeActions({ id, busy, hovered, onPreview }: NodeActionsProps) {
  const locale = useAppStore((s) => s.locale);
  const zh = locale === 'zh-CN';
  const run = useAppStore(s => s.runNode);
  const branch = useAppStore(s => s.branchNode);
  const duplicate = useAppStore(s => s.duplicateNode);
  const remove = useAppStore(s => s.deleteNode);

  // The title scales with the canvas. Keep the controls at screen size above it.
  // When the node is near the top edge of the viewport so clamping pushes the toolbar
  // down into the eyebrow band, right-align it away from the left eyebrow title.
  const offset = useStore(s => {
    const [, y, zoom] = s.transform;
    const node = s.nodeLookup.get(id);
    if (!node) return null;
    const top = node.internals.positionAbsolute.y * zoom + y;
    if (top + (node.measured.height ?? 0) * zoom < 0 || top > s.height) return null;
    return Math.min(28 * zoom + 8, top - 44);
  });

  const shift = useStore(s => {
    const node = s.nodeLookup.get(id);
    if (!node) return null;
    const [x, y, zoom] = s.transform;
    const left = node.internals.positionAbsolute.x * zoom + x;
    const width = (node.measured.width ?? 0) * zoom;
    if (left + width < 0 || left > s.width) return null;
    const top = node.internals.positionAbsolute.y * zoom + y;
    const idealOffset = 28 * zoom + 8;
    const clampedOffset = Math.min(idealOffset, top - 44);
    const overlapsEyebrow = clampedOffset < idealOffset - 2;
    const center = left + width / 2;
    // Keep the full five-button bar reachable at the viewport edges.
    const inset = 86;
    const desiredX = overlapsEyebrow ? left + width - inset : center;
    return Math.max(inset, Math.min(s.width - inset, desiredX)) - center;
  });
  if (offset === null || shift === null) return null;

  const actions = [
    ...(onPreview ? [{ label: tx('放大预览', 'Expand preview'), icon: Maximize2, click: onPreview }] : []),
    { label: tx('运行此节点', 'Run node'), icon: Play, click: () => run(id), disabled: busy },
    { label: tx('A/B 分支对比', 'Branch A/B Compare'), icon: GitBranch, click: () => branch(id) },
    { label: tx('复制节点', 'Duplicate'), icon: Copy, click: () => duplicate(id) },
    { label: tx('删除节点', 'Delete'), icon: Trash2, click: () => remove(id) },
  ];

  return (
    <NodeToolbar
      isVisible
      offset={offset}
      style={{ translate: `${shift}px 0` }}
      data-hovered={hovered}
      className="otv-node-actions nodrag nopan"
      role="group"
      aria-label={tx('节点操作', 'Node actions')}
      onClick={e => e.stopPropagation()}
      onDoubleClick={e => e.stopPropagation()}
    >
      {actions.map(({ label, icon: Icon, click, disabled }) => (
        <IconButton key={label} type="button" size="xs" variant="ghost"
          title={label} aria-label={label} icon={<Icon size={15} aria-hidden="true" />}
          disabled={disabled} onClick={() => void click()} />
      ))}
    </NodeToolbar>
  );
}
