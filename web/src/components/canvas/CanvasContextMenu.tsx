import React, { useEffect, useRef } from 'react';
import {
  ClipboardPaste,
  Copy,
  FastForward,
  GitBranch,
  Layers,
  LayoutGrid,
  Maximize2,
  Play,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { Button } from 'open-design-ui/button';
import { Divider } from 'open-design-ui/divider';
import type { NodeType } from '@shared/types';
import { getNodeTypeIcon } from '../drawers/NodeListDrawer';
import { tx } from '@/i18n/runtime';

export type CanvasContextMenuTarget =
  | { kind: 'pane'; screenX: number; screenY: number; flowX: number; flowY: number }
  | { kind: 'node'; screenX: number; screenY: number; nodeId: string; nodeLabel: string; isStale?: boolean }
  | { kind: 'edge'; screenX: number; screenY: number; edgeId: string };

export interface CanvasContextMenuProps {
  target: CanvasContextMenuTarget;
  stageWidth: number;
  stageHeight: number;
  isZh: boolean;
  hasClipboard: boolean;
  staleCount: number;
  onAddNode: (type: NodeType, flowX: number, flowY: number) => void;
  onPaste: (flowX: number, flowY: number) => void;
  onAutoLayout: () => void;
  onFitView: () => void;
  onRunStale: () => void;
  onRunNode: (nodeId: string) => void;
  onRunFromNode: (nodeId: string) => void;
  onBranchNode: (nodeId: string) => void;
  onDuplicateNode: (nodeId: string) => void;
  onCopyNode: (nodeId: string) => void;
  onDeleteNode: (nodeId: string) => void;
  onDeleteEdge: (edgeId: string) => void;
  onClose: () => void;
}

const PANE_CREATE_NODES: Array<{ type: NodeType; labelZh: string; labelEn: string }> = [
  { type: 'image', labelZh: '图片节点', labelEn: 'Image' },
  { type: 'video', labelZh: '视频节点', labelEn: 'Video' },
  { type: 'audio', labelZh: '音频节点', labelEn: 'Audio' },
  { type: 'text', labelZh: '文本节点', labelEn: 'Text' },
  { type: 'script', labelZh: '分镜脚本', labelEn: 'Script' },
  { type: 'director', labelZh: 'AI 导演台', labelEn: 'AI Director' },
  { type: 'editor', labelZh: '剪辑器', labelEn: 'Editor' },
];

export const CanvasContextMenu: React.FC<CanvasContextMenuProps> = ({
  target,
  stageWidth,
  stageHeight,
  isZh,
  hasClipboard,
  staleCount,
  onAddNode,
  onPaste,
  onAutoLayout,
  onFitView,
  onRunStale,
  onRunNode,
  onRunFromNode,
  onBranchNode,
  onDuplicateNode,
  onCopyNode,
  onDeleteNode,
  onDeleteEdge,
  onClose,
}) => {
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleMouseDown = (ev: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(ev.target as Node)) {
        onClose();
      }
    };

    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        onClose();
      }
    };

    window.addEventListener('mousedown', handleMouseDown, true);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('mousedown', handleMouseDown, true);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [onClose]);

  const estimatedHeight =
    target.kind === 'pane'
      ? 340 + (hasClipboard ? 32 : 0) + (staleCount > 0 ? 32 : 0)
      : target.kind === 'node'
        ? 250
        : 84;

  const left = Math.min(Math.max(12, target.screenX), Math.max(12, stageWidth - 240));
  const top = Math.min(Math.max(12, target.screenY), Math.max(12, stageHeight - estimatedHeight));

  const runAndClose = (fn: () => void) => {
    fn();
    onClose();
  };

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label={tx('画布上下文菜单', 'Canvas context menu')}
      className="otv-ctx-menu nowheel"
      style={{ left, top }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {target.kind === 'pane' && (
        <>
          <div className="otv-ctx-header">
            <span>{tx('在此位置创建节点', 'Add Node Here')}</span>
          </div>

          {PANE_CREATE_NODES.map((item) => (
            <Button
              key={item.type}
              type="button"
              role="menuitem"
              variant="plain"
              className="otv-ctx-item"
              onClick={() => runAndClose(() => onAddNode(item.type, target.flowX, target.flowY))}
            >
              <span className="otv-ctx-item-main">
                <span className="otv-ctx-item-icon" aria-hidden="true">
                  {getNodeTypeIcon(item.type)}
                </span>
                <span>{tx(item.labelZh, item.labelEn)}</span>
              </span>
            </Button>
          ))}

          <Divider hairline="subtle" className="otv-ctx-divider" />

          {hasClipboard && (
            <Button
              type="button"
              role="menuitem"
              variant="plain"
              className="otv-ctx-item"
              onClick={() => runAndClose(() => onPaste(target.flowX, target.flowY))}
            >
              <span className="otv-ctx-item-main">
                <ClipboardPaste size={13} className="otv-ctx-item-icon" aria-hidden="true" />
                <span>{tx('粘贴节点', 'Paste')}</span>
              </span>
              <span className="otv-ctx-shortcut">⌘V</span>
            </Button>
          )}

          <Button
            type="button"
            role="menuitem"
            variant="plain"
            className="otv-ctx-item"
            onClick={() => runAndClose(onAutoLayout)}
          >
            <span className="otv-ctx-item-main">
              <LayoutGrid size={13} className="otv-ctx-item-icon" aria-hidden="true" />
              <span>{tx('自动整理布局', 'Auto-Layout')}</span>
            </span>
          </Button>

          <Button
            type="button"
            role="menuitem"
            variant="plain"
            className="otv-ctx-item"
            onClick={() => runAndClose(onFitView)}
          >
            <span className="otv-ctx-item-main">
              <Maximize2 size={13} className="otv-ctx-item-icon" aria-hidden="true" />
              <span>{tx('适应画布视图', 'Fit View')}</span>
            </span>
            <span className="otv-ctx-shortcut">⌘0</span>
          </Button>

          {staleCount > 0 && (
            <>
              <Divider hairline="subtle" className="otv-ctx-divider" />
              <Button
                type="button"
                role="menuitem"
                variant="plain"
                className="otv-ctx-item warning"
                onClick={() => runAndClose(onRunStale)}
              >
                <span className="otv-ctx-item-main">
                  <RefreshCw size={13} className="otv-ctx-item-icon" aria-hidden="true" />
                  <span>
                    {tx('刷新过期节点 ({0})', 'Refresh Stale ({0})', [staleCount])}
                  </span>
                </span>
              </Button>
            </>
          )}
        </>
      )}

      {target.kind === 'node' && (
        <>
          <div className="otv-ctx-header">
            <span className="otv-ctx-header-title" title={target.nodeLabel}>
              {target.nodeLabel}
            </span>
            {target.isStale && (
              <span className="otv-badge otv-badge-stale otv-ctx-stale-pill">
                {tx('需刷新', 'Stale')}
              </span>
            )}
          </div>

          <Button
            type="button"
            role="menuitem"
            variant="plain"
            className="otv-ctx-item"
            onClick={() => runAndClose(() => onRunNode(target.nodeId))}
          >
            <span className="otv-ctx-item-main">
              <Play size={13} className="otv-ctx-item-icon" aria-hidden="true" />
              <span>{tx('运行此节点', 'Run This Node')}</span>
            </span>
          </Button>

          <Button
            type="button"
            role="menuitem"
            variant="plain"
            className="otv-ctx-item"
            onClick={() => runAndClose(() => onRunFromNode(target.nodeId))}
          >
            <span className="otv-ctx-item-main">
              <FastForward size={13} className="otv-ctx-item-icon" aria-hidden="true" />
              <span>{tx('运行此节点及下游', 'Run Node & Downstream')}</span>
            </span>
          </Button>

          <Button
            type="button"
            role="menuitem"
            variant="plain"
            className="otv-ctx-item"
            onClick={() => runAndClose(() => onBranchNode(target.nodeId))}
          >
            <span className="otv-ctx-item-main">
              <GitBranch size={13} className="otv-ctx-item-icon" aria-hidden="true" />
              <span>{tx('A/B 分支对比', 'Branch A/B Compare')}</span>
            </span>
          </Button>

          <Divider hairline="subtle" className="otv-ctx-divider" />

          <Button
            type="button"
            role="menuitem"
            variant="plain"
            className="otv-ctx-item"
            onClick={() => runAndClose(() => onCopyNode(target.nodeId))}
          >
            <span className="otv-ctx-item-main">
              <Copy size={13} className="otv-ctx-item-icon" aria-hidden="true" />
              <span>{tx('复制', 'Copy')}</span>
            </span>
            <span className="otv-ctx-shortcut">⌘C</span>
          </Button>

          <Button
            type="button"
            role="menuitem"
            variant="plain"
            className="otv-ctx-item"
            onClick={() => runAndClose(() => onDuplicateNode(target.nodeId))}
          >
            <span className="otv-ctx-item-main">
              <Layers size={13} className="otv-ctx-item-icon" aria-hidden="true" />
              <span>{tx('创建副本', 'Duplicate')}</span>
            </span>
            <span className="otv-ctx-shortcut">⌘D</span>
          </Button>

          <Divider hairline="subtle" className="otv-ctx-divider" />

          <Button
            type="button"
            role="menuitem"
            variant="plain"
            className="otv-ctx-item danger"
            onClick={() => runAndClose(() => onDeleteNode(target.nodeId))}
          >
            <span className="otv-ctx-item-main">
              <Trash2 size={13} className="otv-ctx-item-icon" aria-hidden="true" />
              <span>{tx('删除节点', 'Delete')}</span>
            </span>
            <span className="otv-ctx-shortcut">Del</span>
          </Button>
        </>
      )}

      {target.kind === 'edge' && (
        <>
          <div className="otv-ctx-header">
            <span>{tx('连线操作', 'Connection')}</span>
          </div>

          <Button
            type="button"
            role="menuitem"
            variant="plain"
            className="otv-ctx-item danger"
            onClick={() => runAndClose(() => onDeleteEdge(target.edgeId))}
          >
            <span className="otv-ctx-item-main">
              <Trash2 size={13} className="otv-ctx-item-icon" aria-hidden="true" />
              <span>{tx('删除连线', 'Delete Connection')}</span>
            </span>
            <span className="otv-ctx-shortcut">Del</span>
          </Button>
        </>
      )}
    </div>
  );
};
