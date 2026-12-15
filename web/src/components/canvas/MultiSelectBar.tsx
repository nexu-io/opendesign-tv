import React from 'react';
import {
  AlignCenterHorizontal,
  AlignHorizontalSpaceAround,
  AlignStartHorizontal,
  AlignStartVertical,
  Copy,
  Play,
  Trash2,
  X,
} from 'lucide-react';
import { Button } from 'open-design-ui/button';
import { Divider } from 'open-design-ui/divider';
import { IconButton } from 'open-design-ui/icon-button';
import type { AlignMode } from '@shared/canvas-graph';
import { tx } from '@/i18n/runtime';

export interface MultiSelectBarProps {
  selectedCount: number;
  isZh: boolean;
  onAlign: (mode: AlignMode) => void;
  onRunSelected: () => void;
  onDuplicateSelected: () => void;
  onDeleteSelected: () => void;
  onClearSelection: () => void;
}

export const MultiSelectBar: React.FC<MultiSelectBarProps> = ({
  selectedCount,
  isZh,
  onAlign,
  onRunSelected,
  onDuplicateSelected,
  onDeleteSelected,
  onClearSelection,
}) => {
  if (selectedCount <= 1) return null;

  return (
    <div
      className="otv-multiselect-bar nowheel"
      role="toolbar"
      aria-label={tx('多选节点操作栏', 'Multi-select node actions')}
    >
      <span className="otv-multiselect-badge">
        {tx('已选 {0} 个节点', '{0} selected', [selectedCount])}
      </span>

      <Divider
        orientation="vertical"
        hairline="subtle"
        className="h-4"
        style={{ margin: '0 var(--od-space-2)' }}
      />

      <IconButton
        type="button"
        variant="ghost"
        size="xs"
        title={tx('左对齐', 'Align Left')}
        aria-label={tx('左对齐', 'Align Left')}
        icon={<AlignStartVertical size={14} aria-hidden="true" />}
        onClick={() => onAlign('left')}
      />
      <IconButton
        type="button"
        variant="ghost"
        size="xs"
        title={tx('顶对齐', 'Align Top')}
        aria-label={tx('顶对齐', 'Align Top')}
        icon={<AlignStartHorizontal size={14} aria-hidden="true" />}
        onClick={() => onAlign('top')}
      />
      <IconButton
        type="button"
        variant="ghost"
        size="xs"
        title={tx('垂直居中对齐', 'Center Vertically')}
        aria-label={tx('垂直居中对齐', 'Center Vertically')}
        icon={<AlignCenterHorizontal size={14} aria-hidden="true" />}
        onClick={() => onAlign('center-y')}
      />
      <IconButton
        type="button"
        variant="ghost"
        size="xs"
        title={tx('水平等距分布', 'Distribute Horizontally')}
        aria-label={tx('水平等距分布', 'Distribute Horizontally')}
        icon={<AlignHorizontalSpaceAround size={14} aria-hidden="true" />}
        onClick={() => onAlign('distribute-x')}
      />

      <Divider
        orientation="vertical"
        hairline="subtle"
        className="h-4"
        style={{ margin: '0 var(--od-space-2)' }}
      />

      <Button
        type="button"
        variant="primary"
        size="xs"
        icon={<Play size={12} aria-hidden="true" />}
        onClick={onRunSelected}
        title={tx('按依赖顺序批量运行已选节点', 'Run selected nodes in DAG order')}
      >
        <span>{tx('批量运行', 'Run Selected')}</span>
      </Button>

      <IconButton
        type="button"
        variant="ghost"
        size="xs"
        title={tx('复制所选节点 (⌘D)', 'Duplicate Selected (⌘D)')}
        aria-label={tx('复制所选节点', 'Duplicate Selected')}
        icon={<Copy size={14} aria-hidden="true" />}
        onClick={onDuplicateSelected}
      />

      <IconButton
        type="button"
        variant="ghost"
        size="xs"
        className="otv-multiselect-danger"
        title={tx('删除所选节点 (Del)', 'Delete Selected (Del)')}
        aria-label={tx('删除所选节点', 'Delete Selected')}
        icon={<Trash2 size={14} aria-hidden="true" />}
        onClick={onDeleteSelected}
      />

      <Divider
        orientation="vertical"
        hairline="subtle"
        className="h-4"
        style={{ margin: '0 var(--od-space-2)' }}
      />

      <IconButton
        type="button"
        variant="ghost"
        size="xs"
        title={tx('取消多选', 'Clear Selection')}
        aria-label={tx('取消多选', 'Clear Selection')}
        icon={<X size={14} aria-hidden="true" />}
        onClick={onClearSelection}
      />
    </div>
  );
};
