import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Handle, Position, useUpdateNodeInternals } from '@xyflow/react';
import { AlertCircle, ArrowUpRight, KeyRound, Loader2, LogIn, RefreshCw } from 'lucide-react';
import { Button } from 'open-design-ui/button';
import { cn } from 'open-design-ui/cn';
import {
  canConnectPorts,
  getNodeInputPorts,
  getNodeOutputPorts,
  type PortSpec,
} from '@shared/canvas-ports';
import type { CanvasNodeData, NodeType } from '@shared/types';
import { useAppStore } from '@/store/useAppStore';
import { AttributedOutboundLink } from '../../common/AttributedOutboundLink';
import { getNodeTypeIcon } from '../../drawers/NodeListDrawer';
import { useCanvasInteraction } from '../CanvasInteractionContext';
import { NodeActions } from './NodeActions';

import { tx } from '@/i18n/runtime';
interface NodeFrameProps {
  id: string;
  nodeType: NodeType;
  data: CanvasNodeData;
  selected?: boolean;
  wide?: boolean;
  mediaFrameless?: boolean;
  widthOverride?: number;
  eyebrowRight?: string;
  onPreview?: () => void;
  children: React.ReactNode;
}

export const NodeFrame: React.FC<NodeFrameProps> = ({
  id,
  nodeType,
  data,
  selected,
  wide,
  mediaFrameless = false,
  widthOverride,
  eyebrowRight,
  onPreview,
  children,
}) => {
  const locale = useAppStore((s) => s.locale);
  const openSettings = useAppStore((s) => s.openSettings);
  const loginOpenDesign = useAppStore((s) => s.loginOpenDesign);
  const [hovered, setHovered] = useState(false);
  const isMultiSelect = useAppStore((s) => s.selectedNodeIds.length > 1);
  const active = useAppStore((s) => s.selectedNodeIds.length === 1 && s.selectedNodeId === id);
  const runNode = useAppStore((s) => s.runNode);
  const { activeConnect, onPortQuickAdd } = useCanvasInteraction();
  const updateNodeInternals = useUpdateNodeInternals();
  const handleDownRef = useRef<{ x: number; y: number; dragged: boolean } | null>(null);
  const cleanupDragListenersRef = useRef<(() => void) | null>(null);
  const isZh = locale === 'zh-CN';

  useEffect(() => {
    return () => {
      cleanupDragListenersRef.current?.();
    };
  }, []);

  const isRunning = data.status === 'running' || data.status === 'queued';
  const isError = data.status === 'error';
  const isStale = data.status === 'completed' && data.stale === true;

  const inputPorts = useMemo(
    () => getNodeInputPorts(nodeType, data.mode),
    [nodeType, data.mode],
  );
  const outputPorts = useMemo(() => getNodeOutputPorts(nodeType), [nodeType]);

  const portSignature = `${inputPorts.map((p) => p.id).join(',')}|${outputPorts.map((p) => p.id).join(',')}`;
  useLayoutEffect(() => {
    updateNodeInternals(id);
  }, [id, portSignature, updateNodeInternals]);

  const getPortCompatClass = (
    port: PortSpec,
    direction: 'target' | 'source',
  ): 'compatible' | 'incompatible' | '' => {
    if (!activeConnect) return '';
    if (activeConnect.nodeId === id) return '';
    if (activeConnect.handleType === direction) return 'incompatible';
    if (direction === 'target' && activeConnect.handleType === 'source') {
      const check = canConnectPorts(
        activeConnect.nodeType,
        activeConnect.handleId,
        nodeType,
        port.id,
        data.mode,
      );
      return check.valid ? 'compatible' : 'incompatible';
    }
    if (direction === 'source' && activeConnect.handleType === 'target') {
      const check = canConnectPorts(
        nodeType,
        port.id,
        activeConnect.nodeType,
        activeConnect.handleId,
        activeConnect.nodeMode,
      );
      return check.valid ? 'compatible' : 'incompatible';
    }
    return '';
  };

  const handlePortMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    cleanupDragListenersRef.current?.();
    const startX = e.clientX;
    const startY = e.clientY;
    handleDownRef.current = { x: startX, y: startY, dragged: false };
    const onMove = (ev: MouseEvent) => {
      if (handleDownRef.current && Math.hypot(ev.clientX - startX, ev.clientY - startY) > 5) {
        handleDownRef.current.dragged = true;
      }
    };
    const cleanup = () => {
      window.removeEventListener('mousemove', onMove, true);
      window.removeEventListener('mouseup', cleanup, true);
      window.removeEventListener('blur', cleanup);
      if (cleanupDragListenersRef.current === cleanup) {
        cleanupDragListenersRef.current = null;
      }
    };
    cleanupDragListenersRef.current = cleanup;
    window.addEventListener('mousemove', onMove, true);
    window.addEventListener('mouseup', cleanup, true);
    window.addEventListener('blur', cleanup);
  };

  const handlePortClick = (
    e: React.MouseEvent,
    direction: 'downstream' | 'upstream',
    port: PortSpec,
  ) => {
    e.stopPropagation();
    const down = handleDownRef.current;
    handleDownRef.current = null;
    if (down && (down.dragged || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5)) {
      return;
    }
    onPortQuickAdd({
      nodeId: id,
      nodeType,
      nodeLabel: data.label,
      nodeMode: data.mode,
      direction,
      handleId: port.id,
      clientX: e.clientX,
      clientY: e.clientY,
    });
  };

  return (
    <div
      className={cn(
        'otv-node',
        mediaFrameless && 'otv-node-frameless',
        wide && 'wide',
        selected && 'selected',
        isRunning && 'running',
        isError && 'error',
        isStale && 'stale',
      )}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={widthOverride ? { width: widthOverride } : undefined}
    >
      {/* LibTV-style Floating Eyebrow Header outside the card */}
      <div className="otv-node-eyebrow">
        <div className="otv-node-eyebrow-left">
          <span className="otv-node-eyebrow-icon">
            {isRunning ? <Loader2 size={12} className="otv-spin" /> : getNodeTypeIcon(nodeType)}
          </span>
          <span className="otv-node-eyebrow-title" title={data.label}>
            {data.label}
          </span>
        </div>

        <div className="otv-node-eyebrow-right">
          {isStale && (
            <Button
              type="button"
              variant="plain"
              className="otv-badge otv-badge-stale otv-node-stale-pill nodrag"
              title={
                data.staleReason
                  ? `${data.staleReason}（${tx('点击重新生成', 'Click to refresh')}）`
                  : tx('上游已变更，点击刷新此节点', 'Upstream changed, click to refresh')
              }
              onClick={(e) => {
                e.stopPropagation();
                void runNode(id);
              }}
            >
              <RefreshCw size={10} aria-hidden="true" />
              <span>{tx('上游已更新', 'Stale')}</span>
            </Button>
          )}
          {eyebrowRight && <span className="otv-node-eyebrow-meta">{eyebrowRight}</span>}
        </div>
      </div>

      {!isMultiSelect && (hovered || active) && (
        <NodeActions id={id} hovered={hovered} busy={isRunning} onPreview={onPreview} />
      )}

      {inputPorts.map((port, idx) => {
        const topPct = `${((idx + 1) / (inputPorts.length + 1)) * 100}%`;
        const portLabel = tx(port.labelZh, port.labelEn);
        const compatClass = getPortCompatClass(port, 'target');
        return (
          <Handle
            key={port.id}
            type="target"
            position={Position.Left}
            id={port.id}
            style={{ top: topPct }}
            className={cn(
              'otv-handle otv-handle-left otv-handle-port',
              `otv-port-ch-${port.channel}`,
              compatClass,
            )}
            title={
              tx('{0}（点击添加上游节点，或拖线连接）', '{0} (Click to add upstream or drag to connect)', [portLabel])
            }
            onMouseDown={handlePortMouseDown}
            onClick={(e) => handlePortClick(e, 'upstream', port)}
          >
            +
            <span className="otv-handle-tooltip">{portLabel}</span>
          </Handle>
        );
      })}

      {/* Main Immersive Card Surface */}
      <div className={cn('otv-node-surface', mediaFrameless && 'frameless')}>
        {children}

        {isRunning && (
          <div className="otv-node-running-veil">
            <div role="status" className="otv-node-running-pill">
              <Loader2 size={13} className="otv-spin" />
              <span>{data.status === 'queued' ? (tx('排队中…', 'Queued…')) : tx('生成中…', 'Generating…')}</span>
            </div>
          </div>
        )}
      </div>

      {isError && (
        <div role="alert" className="otv-node-error-strip nodrag" title={data.errorMessage}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--od-space-6)', width: '100%' }}>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 'var(--od-space-6)' }}>
              <AlertCircle size={12} className="otv-node-error-icon" />
              <span>
                {data.errorCode === 'insufficient_balance'
                  ? tx('OpenDesign 额度不足，本次未扣费', 'OpenDesign credits exhausted (not charged)')
                  : data.errorCode === 'tier_limit_exceeded'
                    ? tx('当前套餐不含该多模态权益（Go Plus 起解锁图/视/音）', 'Current plan does not include this multimodal tier (Go Plus+)')
                    : data.errorCode === 'auth_expired'
                      ? tx('OpenDesign 登录已过期，提示词已保留', 'OpenDesign session expired (prompt preserved)')
                      : data.errorMessage || (tx('生成失败，请重试', 'Generation failed. Try again.'))}
              </span>
            </div>
            {(data.errorCode === 'insufficient_balance' ||
              data.errorCode === 'tier_limit_exceeded' ||
              data.errorCode === 'auth_expired') && (
              <div
                style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--od-space-6)' }}
                data-testid={`node-error-cta-${data.errorCode}`}
              >
                {data.errorCode === 'insufficient_balance' && (
                  <AttributedOutboundLink
                    targetKind="billing_recharge"
                    hookId="node_402_topup"
                    area="canvas_node_error"
                    element="node_402_topup"
                    variant="primary"
                    size="sm"
                    icon={<ArrowUpRight size={11} aria-hidden="true" />}
                  >
                    <span>{tx('充值 / 升级', 'Top up / Upgrade')}</span>
                  </AttributedOutboundLink>
                )}
                {data.errorCode === 'tier_limit_exceeded' && (
                  <AttributedOutboundLink
                    targetKind="billing_plan"
                    hookId="node_403_upgrade"
                    area="canvas_node_error"
                    element="node_403_upgrade"
                    recommendedPlan="plus"
                    variant="primary"
                    size="sm"
                    icon={<ArrowUpRight size={11} aria-hidden="true" />}
                  >
                    <span>{tx('升级 Plus 解锁', 'Upgrade to Plus')}</span>
                  </AttributedOutboundLink>
                )}
                {data.errorCode === 'auth_expired' && (
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    icon={<LogIn size={11} aria-hidden="true" />}
                    onClick={() => void loginOpenDesign({ hookId: 'session_expired_401' })}
                  >
                    <span>{tx('重新登录', 'Sign in again')}</span>
                  </Button>
                )}
                {data.errorCode !== 'auth_expired' && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    icon={<KeyRound size={11} aria-hidden="true" />}
                    onClick={() => openSettings('providers')}
                  >
                    <span>{tx('切 BYOK', 'Use BYOK')}</span>
                  </Button>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {outputPorts.map((port, idx) => {
        const topPct = `${((idx + 1) / (outputPorts.length + 1)) * 100}%`;
        const portLabel = tx(port.labelZh, port.labelEn);
        const compatClass = getPortCompatClass(port, 'source');
        return (
          <Handle
            key={port.id}
            type="source"
            position={Position.Right}
            id={port.id}
            style={{ top: topPct }}
            className={cn(
              'otv-handle otv-handle-right otv-handle-port',
              `otv-port-ch-${port.channel}`,
              compatClass,
            )}
            title={
              tx('{0}（点击添加下游节点，或拖线连接）', '{0} (Click to spawn downstream or drag to connect)', [portLabel])
            }
            onMouseDown={handlePortMouseDown}
            onClick={(e) => handlePortClick(e, 'downstream', port)}
          >
            +
            <span className="otv-handle-tooltip">{portLabel}</span>
          </Handle>
        );
      })}
    </div>
  );
};
