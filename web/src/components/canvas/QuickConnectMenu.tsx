import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import { Button } from 'open-design-ui/button';
import { cn } from 'open-design-ui/cn';
import type { QuickSpawnOption } from '@shared/canvas-ports';
import { getNodeTypeIcon } from '../drawers/NodeListDrawer';
import { computeQuickConnectPosition } from './quickConnectPosition';

import { tx } from '@/i18n/runtime';
export interface QuickConnectMenuProps {
  anchorNodeId: string;
  anchorHandleId: string | null;
  anchorScreenX: number;
  anchorScreenY: number;
  origin: 'port-click' | 'drag-blank';
  stageWidth: number;
  stageHeight: number;
  direction: 'downstream' | 'upstream';
  anchorLabel?: string;
  options: QuickSpawnOption[];
  isZh: boolean;
  onSelect: (option: QuickSpawnOption) => void;
  onClose: () => void;
}

export const QuickConnectMenu: React.FC<QuickConnectMenuProps> = ({
  anchorNodeId,
  anchorHandleId,
  anchorScreenX,
  anchorScreenY,
  origin,
  stageWidth,
  stageHeight,
  direction,
  anchorLabel,
  options,
  isZh,
  onSelect,
  onClose,
}) => {
  const menuRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [measuredHeight, setMeasuredHeight] = useState<number | undefined>(undefined);

  useEffect(() => {
    setActiveIndex(0);
  }, [options]);

  useEffect(() => {
    const focusFirstItem = () => {
      if (options.length > 0) {
        itemRefs.current[0]?.focus({ preventScroll: true });
      } else {
        menuRef.current?.focus({ preventScroll: true });
      }
    };
    focusFirstItem();
    const frame = window.requestAnimationFrame(() => {
      if (menuRef.current && !menuRef.current.contains(document.activeElement)) {
        focusFirstItem();
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [anchorNodeId, anchorHandleId, direction, origin, options.length]);

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const nextHeight = Math.ceil(el.getBoundingClientRect().height);
    if (nextHeight > 0) {
      setMeasuredHeight((prev) => (prev === nextHeight ? prev : nextHeight));
    }
  }, [options, stageWidth, stageHeight, anchorNodeId, anchorHandleId]);

  useEffect(() => {
    const handleMouseDown = (ev: MouseEvent) => {
      const target = ev.target as HTMLElement | null;
      if (menuRef.current && target && menuRef.current.contains(target)) {
        return;
      }
      if (origin === 'port-click') {
        const handleEl = target?.closest<HTMLElement>('.react-flow__handle');
        if (
          handleEl &&
          handleEl.dataset.nodeid === anchorNodeId &&
          (handleEl.dataset.handleid ?? null) === (anchorHandleId ?? null)
        ) {
          return;
        }
      }
      onClose();
    };

    const handleEscape = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape' || ev.isComposing) return;
      ev.preventDefault();
      ev.stopPropagation();
      onClose();
    };

    window.addEventListener('mousedown', handleMouseDown, true);
    window.addEventListener('keydown', handleEscape, true);
    return () => {
      window.removeEventListener('mousedown', handleMouseDown, true);
      window.removeEventListener('keydown', handleEscape, true);
    };
  }, [anchorHandleId, anchorNodeId, onClose, origin]);

  const moveFocus = (nextIdx: number) => {
    setActiveIndex(nextIdx);
    itemRefs.current[nextIdx]?.focus({ preventScroll: true });
  };

  const handleMenuKeyDown = (ev: React.KeyboardEvent<HTMLDivElement>) => {
    if (ev.nativeEvent.isComposing) return;
    if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      onClose();
      return;
    }
    if (options.length === 0) return;

    if (ev.key === 'ArrowDown') {
      ev.preventDefault();
      ev.stopPropagation();
      moveFocus((activeIndex + 1) % options.length);
    } else if (ev.key === 'ArrowUp') {
      ev.preventDefault();
      ev.stopPropagation();
      moveFocus((activeIndex - 1 + options.length) % options.length);
    } else if (ev.key === 'Home') {
      ev.preventDefault();
      ev.stopPropagation();
      moveFocus(0);
    } else if (ev.key === 'End') {
      ev.preventDefault();
      ev.stopPropagation();
      moveFocus(options.length - 1);
    } else if (ev.key === 'Enter' || ev.key === ' ') {
      const chosen = options[activeIndex];
      if (chosen) {
        ev.preventDefault();
        ev.stopPropagation();
        onSelect(chosen);
      }
    }
  };

  const estimatedHeight = 42 + Math.max(1, options.length) * 48 + 12;
  const pos = computeQuickConnectPosition({
    anchorScreenX,
    anchorScreenY,
    stageWidth,
    stageHeight,
    direction,
    origin,
    menuWidth: 256,
    menuHeight: measuredHeight ?? estimatedHeight,
  });

  const headerTitle =
    direction === 'downstream'
      ? (anchorLabel ? tx('从「{0}」继续创建', 'Continue from "{0}"', [anchorLabel]) : tx('继续创建下游节点', 'Add downstream node'))
      : (anchorLabel ? tx('为「{0}」添加上游输入', 'Add upstream input for "{0}"', [anchorLabel]) : tx('添加上游输入节点', 'Add upstream input'));

  return (
    <div
      ref={menuRef}
      role="menu"
      tabIndex={-1}
      data-testid="quick-connect-menu"
      data-flipped-x={pos.flippedHorizontal ? 'true' : undefined}
      aria-label={headerTitle}
      className="otv-quick-connect-menu nowheel"
      style={{
        left: pos.left,
        top: pos.top,
        maxWidth: pos.maxWidth,
        maxHeight: pos.maxHeight,
      }}
      onKeyDown={handleMenuKeyDown}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="otv-quick-connect-header">
        <span className="otv-quick-connect-title" title={headerTitle}>
          {direction === 'downstream' ? (
            <ArrowRight size={12} aria-hidden="true" />
          ) : (
            <ArrowLeft size={12} aria-hidden="true" />
          )}
          <span className="otv-quick-connect-title-text">{headerTitle}</span>
        </span>
        <span className="otv-ctx-shortcut">Esc</span>
      </div>

      <div className="otv-quick-connect-list">
        {options.length === 0 ? (
          <div className="otv-quick-connect-empty">
            {tx('暂无可连接的推荐节点', 'No compatible nodes available')}
          </div>
        ) : (
          options.map((opt, idx) => (
            <Button
              key={opt.id}
              ref={(el) => {
                itemRefs.current[idx] = el;
              }}
              type="button"
              role="menuitem"
              variant="plain"
              className={cn('otv-quick-connect-item', idx === activeIndex && 'active')}
              onMouseEnter={() => setActiveIndex(idx)}
              onFocus={() => setActiveIndex(idx)}
              onClick={() => onSelect(opt)}
            >
              <span className="otv-node-icon" aria-hidden="true">
                {getNodeTypeIcon(opt.nodeType)}
              </span>
              <span className="otv-quick-connect-body">
                <span className="otv-quick-connect-label-row">
                  <span className="otv-quick-connect-label">{tx(opt.labelZh, opt.labelEn)}</span>
                  <span
                    className={cn('otv-port-dot', `otv-port-ch-${opt.channel}`)}
                    aria-hidden="true"
                  />
                </span>
                <span className="otv-quick-connect-desc">{tx(opt.descZh, opt.descEn)}</span>
              </span>
            </Button>
          ))
        )}
      </div>
    </div>
  );
};
