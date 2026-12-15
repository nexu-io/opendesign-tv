import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  applyEdgeChanges,
  applyNodeChanges,
  useNodesInitialized,
  useReactFlow,
  useStore,
  useViewport,
  type Connection,
  type Edge,
  type EdgeChange,
  type EdgeTypes,
  type FinalConnectionState,
  type IsValidConnection,
  type Node,
  type NodeChange,
  type NodeTypes,
  type OnConnectStartParams,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Film, FolderOpen, Image as ImageIcon, Music, Play } from 'lucide-react';
import { Button } from 'open-design-ui/button';
import {
  computeCompactAutoLayout,
  computeQuickSpawnPosition,
  getDefaultNodeDimensions,
  getStaleNodeIds,
} from '@shared/canvas-graph';
import {
  canConnectPorts,
  getEdgeSemanticBadge,
  getNodeInputPorts,
  getNodeOutputPorts,
  getQuickSpawnOptions,
  type QuickSpawnOption,
} from '@shared/canvas-ports';
import type { CanvasEdge, CanvasNode, CanvasNodeData, NodeType } from '@shared/types';
import { previewDefaultNodeAspectRatio, useAppStore } from '@/store/useAppStore';
import { LIBTV_NODE_MENU } from '../drawers/AddNodeDrawer';
import {
  createWheelClassifier,
  detectClientPlatform,
  normalizeWheelDeltas,
} from '@/utils/canvasInput';
import { CanvasBottomBar } from './CanvasBottomBar';
import { CanvasContextMenu, type CanvasContextMenuTarget } from './CanvasContextMenu';
import {
  CanvasInteractionContext,
  type ActiveConnectState,
  type PortQuickAddPayload,
} from './CanvasInteractionContext';
import { CanvasScrollbars } from './CanvasScrollbars';
import { MediaLightbox } from './MediaLightbox';
import { MultiSelectBar } from './MultiSelectBar';
import { useMissingAccountModel } from './useMissingAccountModel';
import { NodeParamDock } from './NodeParamDock';
import { QuickConnectMenu } from './QuickConnectMenu';
import { computeSpawnPickerPosition } from './quickConnectPosition';
import { SemanticEdge, type SemanticEdgeData } from './edges/SemanticEdge';
import { AudioNode } from './nodes/AudioNode';
import { DirectorNode } from './nodes/DirectorNode';
import { EditorNode } from './nodes/EditorNode';
import { ImageNode } from './nodes/ImageNode';
import { ScriptNode } from './nodes/ScriptNode';
import { Stage3DNode } from './nodes/Stage3DNode';
import { TextNode } from './nodes/TextNode';
import { VideoNode } from './nodes/VideoNode';
import { tx } from '@/i18n/runtime';
import './workspace-panels.css';
import './canvas-enhancements.css';

const NODE_TYPES: NodeTypes = {
  text: TextNode,
  script: ScriptNode,
  image: ImageNode,
  video: VideoNode,
  director: DirectorNode,
  editor: EditorNode,
  audio: AudioNode,
  stage3d: Stage3DNode,
};

const EDGE_TYPES: EdgeTypes = {
  semantic: SemanticEdge,
};

interface QuickConnectState {
  anchorNodeId: string;
  anchorType: NodeType;
  anchorLabel: string;
  anchorMode?: string;
  direction: 'downstream' | 'upstream';
  handleId: string | null;
  origin: 'port-click' | 'drag-blank';
  anchorScreenX: number;
  anchorScreenY: number;
  dropFlowX?: number;
  dropFlowY?: number;
}

function defaultDataForQuickOption(opt: QuickSpawnOption): Partial<CanvasNodeData> {
  const patch: Partial<CanvasNodeData> = {};
  if (opt.mode) {
    patch.mode = opt.mode;
    if (opt.mode === 'text-to-music') {
      patch.audioTrackKind = 'bgm';
    } else if (opt.mode === 'text-to-sfx') {
      patch.audioTrackKind = 'sfx';
    } else if (opt.mode === 'text-to-speech') {
      patch.audioTrackKind = 'voiceover';
    }
  }
  return patch;
}

function getPointerClientCoords(ev: MouseEvent | TouchEvent): { clientX: number; clientY: number } | null {
  if ('changedTouches' in ev && ev.changedTouches.length > 0) {
    return {
      clientX: ev.changedTouches[0].clientX,
      clientY: ev.changedTouches[0].clientY,
    };
  }
  if ('clientX' in ev) {
    return { clientX: ev.clientX, clientY: ev.clientY };
  }
  return null;
}

const CanvasInner: React.FC = () => {
  const locale = useAppStore((s) => s.locale);
  const canvas = useAppStore((s) => s.getActiveCanvas());
  const selectedNodeIds = useAppStore((s) => s.selectedNodeIds);
  const selectedNodeId = useAppStore((s) => s.selectedNodeId);
  const selectedEdgeIds = useAppStore((s) => s.selectedEdgeIds);
  const clipboard = useAppStore((s) => s.clipboard);
  const minimapVisible = useAppStore((s) => s.minimapVisible);
  const canvasToolMode = useAppStore((s) => s.canvasToolMode);
  const canvasInputMode = useAppStore((s) => s.canvasInputMode);
  const canvasScrollbarMode = useAppStore((s) => s.canvasScrollbarMode);
  const setNodes = useAppStore((s) => s.setNodes);
  const setEdges = useAppStore((s) => s.setEdges);
  const addNode = useAppStore((s) => s.addNode);
  const deleteNode = useAppStore((s) => s.deleteNode);
  const deleteNodes = useAppStore((s) => s.deleteNodes);
  const deleteEdges = useAppStore((s) => s.deleteEdges);
  const deleteElements = useAppStore((s) => s.deleteElements);
  const duplicateNode = useAppStore((s) => s.duplicateNode);
  const duplicateSelectedNodes = useAppStore((s) => s.duplicateSelectedNodes);
  const copySelectedNodes = useAppStore((s) => s.copySelectedNodes);
  const pasteClipboardNodes = useAppStore((s) => s.pasteClipboardNodes);
  const alignSelectedNodes = useAppStore((s) => s.alignSelectedNodes);
  const branchNode = useAppStore((s) => s.branchNode);
  const connectNodes = useAppStore((s) => s.connectNodes);
  const selectNode = useAppStore((s) => s.selectNode);
  const setSelectedNodeIds = useAppStore((s) => s.setSelectedNodeIds);
  const focusNodeId = useAppStore((s) => s.focusNodeId);
  const requestFocusNode = useAppStore((s) => s.requestFocusNode);
  const setSelectedEdgeIds = useAppStore((s) => s.setSelectedEdgeIds);
  const pushHistorySnapshot = useAppStore((s) => s.pushHistorySnapshot);
  const runNode = useAppStore((s) => s.runNode);
  const runWorkflow = useAppStore((s) => s.runWorkflow);
  const runStaleNodes = useAppStore((s) => s.runStaleNodes);
  const runFromNode = useAppStore((s) => s.runFromNode);
  const pushToast = useAppStore((s) => s.pushToast);
  const openModal = useAppStore((s) => s.openModal);

  const reactFlow = useReactFlow();
  const nodesInitialized = useNodesInitialized();
  const viewport = useViewport();
  const stageRef = useRef<HTMLDivElement>(null);
  const spawnPickerRef = useRef<HTMLDivElement>(null);
  const lastPaneClickRef = useRef<number>(0);
  const measuredRef = useRef<Record<string, { width?: number; height?: number }>>({});
  const dragOriginRef = useRef<{
    snapshot: { nodes: CanvasNode[]; edges: CanvasEdge[] };
    positions: Map<string, { x: number; y: number }>;
  } | null>(null);
  const clientPlatform = useMemo(() => detectClientPlatform(), []);
  const classifyWheel = useMemo(() => createWheelClassifier(), []);

  const [spacePanning, setSpacePanning] = useState(false);
  const [dimsTick, setDimsTick] = useState(0);
  const [stageSize, setStageSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [activeConnect, setActiveConnect] = useState<ActiveConnectState | null>(null);
  const [quickConnect, setQuickConnect] = useState<QuickConnectState | null>(null);
  const [contextMenu, setContextMenu] = useState<CanvasContextMenuTarget | null>(null);
  const [spawnPicker, setSpawnPicker] = useState<{
    anchorScreenX: number;
    anchorScreenY: number;
    flowX: number;
    flowY: number;
  } | null>(null);

  const dismissCanvasMenus = useCallback(() => {
    setQuickConnect(null);
    setSpawnPicker(null);
    setContextMenu(null);
  }, []);

  useEffect(() => {
    if (!spawnPicker) return;
    const handleMouseDown = (ev: MouseEvent) => {
      const target = ev.target as HTMLElement | null;
      if (spawnPickerRef.current && target && !spawnPickerRef.current.contains(target)) {
        setSpawnPicker(null);
      }
    };
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        setSpawnPicker(null);
      }
    };
    window.addEventListener('mousedown', handleMouseDown, true);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('mousedown', handleMouseDown, true);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [spawnPicker]);

  const isZh = locale === 'zh-CN';

  const canvasNodes = canvas?.nodes ?? [];
  const missingAccountModel = useMissingAccountModel();
  const blockedNodes = useMemo(() => canvasNodes.filter(n => missingAccountModel(n)), [canvasNodes, missingAccountModel]);
  const canvasEdges = canvas?.edges ?? [];

  useEffect(() => {
    if (!focusNodeId) return;
    const target = canvasNodes.find((n) => n.id === focusNodeId);
    if (target) {
      selectNode(focusNodeId);
      void reactFlow.fitView({
        nodes: [{ id: focusNodeId }],
        duration: 350,
        maxZoom: 1.15,
        padding: 0.35,
      });
    }
    requestFocusNode(null);
  }, [focusNodeId, canvasNodes, selectNode, reactFlow, requestFocusNode]);

  const nodesById = useMemo(
    () => new Map(canvasNodes.map((n) => [n.id, n])),
    [canvasNodes],
  );

  const staleCount = useMemo(() => getStaleNodeIds(canvasNodes).length, [canvasNodes]);

  const rfNodes: Node<CanvasNodeData>[] = useMemo(
    () =>
      canvasNodes.map((n) => ({
        id: n.id,
        type: n.type,
        position: n.position,
        data: n.data,
        selected: selectedNodeIds.includes(n.id),
        measured: measuredRef.current[n.id],
      })),
    [canvasNodes, selectedNodeIds, dimsTick],
  );

  const runningIds = useMemo(
    () =>
      new Set(
        canvasNodes
          .filter((n) => n.data.status === 'running' || n.data.status === 'queued')
          .map((n) => n.id),
      ),
    [canvasNodes],
  );

  const handleDeleteSingleEdge = useCallback(
    (edgeId: string) => {
      deleteEdges([edgeId]);
    },
    [deleteEdges],
  );

  const registeredHandleSignature = useStore((s) => {
    const parts: string[] = [];
    for (const [id, node] of s.nodeLookup) {
      const sIds = node.internals.handleBounds?.source?.map((h) => h.id ?? '').join(',') ?? '';
      const tIds = node.internals.handleBounds?.target?.map((h) => h.id ?? '').join(',') ?? '';
      parts.push(`${id}:${sIds}>${tIds}`);
    }
    return parts.join('|');
  });

  const rfEdges: Edge<SemanticEdgeData>[] = useMemo(() => {
    void registeredHandleSignature;
    const result: Edge<SemanticEdgeData>[] = [];
    for (const e of canvasEdges) {
      const srcNode = nodesById.get(e.source);
      const tgtNode = nodesById.get(e.target);
      const resolved =
        srcNode && tgtNode
          ? canConnectPorts(
              srcNode.type,
              e.sourceHandle,
              tgtNode.type,
              e.targetHandle,
              tgtNode.data.mode,
            )
          : null;
      const srcPorts = srcNode ? getNodeOutputPorts(srcNode.type) : [];
      const tgtPorts = tgtNode ? getNodeInputPorts(tgtNode.type, tgtNode.data.mode) : [];
      const safeSourceHandle =
        resolved?.resolvedSourceHandle ??
        (e.sourceHandle && srcPorts.some((p) => p.id === e.sourceHandle)
          ? e.sourceHandle
          : srcPorts[0]?.id);
      const safeTargetHandle =
        resolved?.resolvedTargetHandle ??
        (e.targetHandle && tgtPorts.some((p) => p.id === e.targetHandle)
          ? e.targetHandle
          : tgtPorts[0]?.id);

      // Avoid React Flow #008 on the pre-layout frame when a node's dynamic handles just changed
      const srcBounds = reactFlow.getInternalNode(e.source)?.internals.handleBounds?.source;
      if (
        srcBounds &&
        srcBounds.length > 0 &&
        safeSourceHandle &&
        !srcBounds.some((h) => h.id === safeSourceHandle)
      ) {
        continue;
      }
      const tgtBounds = reactFlow.getInternalNode(e.target)?.internals.handleBounds?.target;
      if (
        tgtBounds &&
        tgtBounds.length > 0 &&
        safeTargetHandle &&
        !tgtBounds.some((h) => h.id === safeTargetHandle)
      ) {
        continue;
      }

      const badge = getEdgeSemanticBadge(e, nodesById, isZh);
      result.push({
        id: e.id,
        type: 'semantic',
        source: e.source,
        target: e.target,
        sourceHandle: safeSourceHandle,
        targetHandle: safeTargetHandle,
        selected: selectedEdgeIds.includes(e.id),
        animated: Boolean(e.animated) || runningIds.has(e.source) || runningIds.has(e.target),
        label: e.label,
        data: {
          channel: badge.channel,
          semanticLabel: e.label ?? badge.label,
          onDelete: handleDeleteSingleEdge,
        },
      });
    }
    return result;
  }, [
    canvasEdges,
    nodesById,
    isZh,
    selectedEdgeIds,
    runningIds,
    handleDeleteSingleEdge,
    registeredHandleSignature,
    reactFlow,
  ]);

  const handleNodesChange = useCallback(
    (changes: NodeChange<Node<CanvasNodeData>>[]) => {
      let dimsChanged = false;
      for (const c of changes) {
        if (c.type === 'dimensions' && c.dimensions) {
          const prev = measuredRef.current[c.id];
          if (
            !prev ||
            Math.abs((prev.width ?? 0) - c.dimensions.width) > 1 ||
            Math.abs((prev.height ?? 0) - c.dimensions.height) > 1
          ) {
            measuredRef.current[c.id] = c.dimensions;
            dimsChanged = true;
          }
        }
      }
      if (dimsChanged) {
        setDimsTick((t) => t + 1);
      }

      const selectChanges = changes.filter(
        (c): c is Extract<NodeChange<Node<CanvasNodeData>>, { type: 'select' }> => c.type === 'select',
      );
      if (selectChanges.length > 0) {
        const validIds = new Set(canvasNodes.map((n) => n.id));
        const nextSelected = new Set(
          useAppStore.getState().selectedNodeIds.filter((id) => validIds.has(id)),
        );
        for (const c of selectChanges) {
          if (c.selected && validIds.has(c.id)) nextSelected.add(c.id);
          else nextSelected.delete(c.id);
        }
        setSelectedNodeIds(Array.from(nextSelected));
      }

      // Removals are handled atomically via ReactFlow onDelete -> deleteElements
      // so deleting connected nodes records a single Undo snapshot instead of two.
      const structuralChanges = changes.filter(
        (c) => c.type === 'position' || c.type === 'add' || c.type === 'replace',
      );
      if (structuralChanges.length === 0) return;

      const nextRf = applyNodeChanges(structuralChanges, rfNodes);
      const shouldPersist = structuralChanges.some(
        (c) =>
          (c.type === 'position' && c.dragging === false) ||
          c.type === 'add' ||
          c.type === 'replace',
      );
      const mapped: CanvasNode[] = nextRf.map((n) => ({
        id: n.id,
        type: (n.type as NodeType) ?? 'text',
        position: n.position,
        data: n.data,
      }));
      setNodes(mapped, shouldPersist);
    },
    [canvasNodes, rfNodes, setNodes, setSelectedNodeIds],
  );

  const handleEdgesChange = useCallback(
    (changes: EdgeChange[]) => {
      const selectChanges = changes.filter(
        (c): c is Extract<EdgeChange, { type: 'select' }> => c.type === 'select',
      );
      if (selectChanges.length > 0) {
        const validEdgeIds = new Set(canvasEdges.map((e) => e.id));
        const nextSelected = new Set(
          useAppStore.getState().selectedEdgeIds.filter((id) => validEdgeIds.has(id)),
        );
        for (const c of selectChanges) {
          if (c.selected && validEdgeIds.has(c.id)) nextSelected.add(c.id);
          else nextSelected.delete(c.id);
        }
        setSelectedEdgeIds(Array.from(nextSelected));
      }

      const otherChanges = changes.filter((c) => c.type !== 'select' && c.type !== 'remove');
      if (otherChanges.length === 0) return;
      const nextRf = applyEdgeChanges(otherChanges, rfEdges);
      const mapped: CanvasEdge[] = nextRf.map((e) => ({
        id: e.id,
        source: e.source,
        target: e.target,
        sourceHandle: e.sourceHandle ?? null,
        targetHandle: e.targetHandle ?? null,
        animated: e.animated,
        label: 'label' in e && typeof e.label === 'string' ? e.label : undefined,
      }));
      setEdges(mapped, true, true);
    },
    [canvasEdges, rfEdges, setEdges, setSelectedEdgeIds],
  );

  const handleElementsDelete = useCallback(
    ({ nodes, edges }: { nodes: Node[]; edges: Edge[] }) => {
      deleteElements(
        nodes.map((n) => n.id),
        edges.map((e) => e.id),
      );
    },
    [deleteElements],
  );

  const handleIsValidConnection = useCallback<IsValidConnection>(
    (connection) => {
      if (!connection.source || !connection.target || connection.source === connection.target) {
        return false;
      }
      const src = nodesById.get(connection.source);
      const tgt = nodesById.get(connection.target);
      if (!src || !tgt) return false;
      return canConnectPorts(
        src.type,
        connection.sourceHandle,
        tgt.type,
        connection.targetHandle,
        tgt.data.mode,
      ).valid;
    },
    [nodesById],
  );

  const handleConnect = useCallback(
    (connection: Connection) => {
      if (connection.source && connection.target) {
        connectNodes(
          connection.source,
          connection.target,
          connection.sourceHandle,
          connection.targetHandle,
        );
      }
    },
    [connectNodes],
  );

  const handleConnectStart = useCallback(
    (_event: MouseEvent | TouchEvent, params: OnConnectStartParams) => {
      setQuickConnect(null);
      setContextMenu(null);
      setSpawnPicker(null);
      if (!params.nodeId || !params.handleType) return;
      const anchor = nodesById.get(params.nodeId);
      if (!anchor) return;
      const ports =
        params.handleType === 'source'
          ? getNodeOutputPorts(anchor.type)
          : getNodeInputPorts(anchor.type, anchor.data.mode);
      const matched = ports.find((p) => p.id === params.handleId) ?? ports[0];
      if (!matched) return;
      setActiveConnect({
        nodeId: anchor.id,
        nodeType: anchor.type,
        nodeMode: anchor.data.mode,
        handleId: matched.id,
        handleType: params.handleType,
        channel: matched.channel,
      });
    },
    [nodesById],
  );

  const handleConnectEnd = useCallback(
    (event: MouseEvent | TouchEvent, connectionState: FinalConnectionState) => {
      setActiveConnect(null);
      if (connectionState.isValid || !connectionState.fromNode || !stageRef.current) {
        return;
      }
      const targetEl = event.target as HTMLElement | null;
      if (
        !targetEl ||
        !stageRef.current.contains(targetEl) ||
        targetEl.closest('.react-flow__node') ||
        targetEl.closest('.react-flow__handle') ||
        targetEl.closest('.otv-param-dock-wrap') ||
        targetEl.closest('.otv-canvas-bottom-bar')
      ) {
        return;
      }
      const coords = getPointerClientCoords(event);
      if (!coords) return;

      const anchor = nodesById.get(connectionState.fromNode.id);
      if (!anchor) return;

      const rect = stageRef.current.getBoundingClientRect();
      const flowPos = reactFlow.screenToFlowPosition({
        x: coords.clientX,
        y: coords.clientY,
      });
      const direction: 'downstream' | 'upstream' =
        connectionState.fromHandle?.type === 'target' ? 'upstream' : 'downstream';

      setQuickConnect({
        anchorNodeId: anchor.id,
        anchorType: anchor.type,
        anchorLabel: anchor.data.label,
        anchorMode: anchor.data.mode,
        direction,
        handleId: connectionState.fromHandle?.id ?? null,
        origin: 'drag-blank',
        anchorScreenX: coords.clientX - rect.left,
        anchorScreenY: coords.clientY - rect.top,
        dropFlowX: flowPos.x,
        dropFlowY: flowPos.y,
      });
    },
    [nodesById, reactFlow],
  );

  const handlePortQuickAdd = useCallback(
    (payload: PortQuickAddPayload) => {
      if (!stageRef.current) return;
      const anchor = nodesById.get(payload.nodeId);
      if (!anchor) return;
      const rect = stageRef.current.getBoundingClientRect();

      setSpawnPicker(null);
      setContextMenu(null);
      setQuickConnect((prev) => {
        if (
          prev &&
          prev.origin === 'port-click' &&
          prev.anchorNodeId === anchor.id &&
          prev.direction === payload.direction &&
          prev.handleId === payload.handleId
        ) {
          return null;
        }
        return {
          anchorNodeId: anchor.id,
          anchorType: payload.nodeType,
          anchorLabel: payload.nodeLabel,
          anchorMode: payload.nodeMode,
          direction: payload.direction,
          handleId: payload.handleId,
          origin: 'port-click',
          anchorScreenX: payload.clientX - rect.left,
          anchorScreenY: payload.clientY - rect.top,
        };
      });
    },
    [nodesById],
  );

  const handleQuickConnectSelect = useCallback(
    (opt: QuickSpawnOption) => {
      if (!quickConnect) return;
      const dataPatch = defaultDataForQuickOption(opt);
      const targetAspectRatio =
        dataPatch.aspectRatio ?? previewDefaultNodeAspectRatio(opt.nodeType, opt.mode);
      const anchor = nodesById.get(quickConnect.anchorNodeId);
      const position =
        quickConnect.origin === 'port-click' && anchor
          ? computeQuickSpawnPosition(
              canvasNodes,
              anchor,
              quickConnect.direction,
              opt.nodeType,
              measuredRef.current,
              targetAspectRatio,
            )
          : {
              x: Math.round(
                quickConnect.direction === 'upstream'
                  ? (quickConnect.dropFlowX ?? 0) -
                      getDefaultNodeDimensions(opt.nodeType, targetAspectRatio).width
                  : (quickConnect.dropFlowX ?? 0),
              ),
              y: Math.round((quickConnect.dropFlowY ?? 0) - 70),
            };

      if (quickConnect.direction === 'downstream') {
        addNode(opt.nodeType, {
          position,
          data: dataPatch,
          connectFromId: quickConnect.anchorNodeId,
          sourceHandle: opt.sourceHandle ?? quickConnect.handleId,
          targetHandle: opt.targetHandle,
        });
      } else {
        addNode(opt.nodeType, {
          position,
          data: dataPatch,
          connectToId: quickConnect.anchorNodeId,
          sourceHandle: opt.sourceHandle,
          targetHandle: opt.targetHandle ?? quickConnect.handleId,
        });
      }
      setQuickConnect(null);
    },
    [quickConnect, nodesById, canvasNodes, addNode],
  );

  const handleNodeDragStart = useCallback(() => {
    const active = useAppStore.getState().getActiveCanvas();
    if (!active) return;
    dragOriginRef.current = {
      snapshot: structuredClone({ nodes: active.nodes, edges: active.edges }),
      positions: new Map(active.nodes.map((n) => [n.id, { ...n.position }])),
    };
  }, []);

  const handleNodeDragStop = useCallback(() => {
    const origin = dragOriginRef.current;
    dragOriginRef.current = null;
    if (!origin) return;
    const active = useAppStore.getState().getActiveCanvas();
    if (!active) return;
    const moved = active.nodes.some((n) => {
      const prev = origin.positions.get(n.id);
      if (!prev) return false;
      return Math.hypot(n.position.x - prev.x, n.position.y - prev.y) > 1;
    });
    if (moved) {
      pushHistorySnapshot(origin.snapshot);
    }
  }, [pushHistorySnapshot]);

  const handleAutoLayout = useCallback(() => {
    if (canvasNodes.length === 0) return;
    const laidOut = computeCompactAutoLayout(canvasNodes, canvasEdges, measuredRef.current);
    setNodes(laidOut, true, true);
    window.setTimeout(() => void reactFlow.fitView({ padding: 0.2, duration: 250 }), 60);
  }, [canvasNodes, canvasEdges, setNodes, reactFlow]);

  useEffect(() => {
    const onFocusNode = (ev: Event) => {
      const detail = (ev as CustomEvent<{ nodeId?: string }>).detail;
      if (!detail?.nodeId) return;
      const target = canvasNodes.find((n) => n.id === detail.nodeId);
      if (!target) return;
      void reactFlow.setCenter(target.position.x + 140, target.position.y + 100, {
        zoom: 1,
        duration: 280,
      });
    };

    const onAddCenter = (ev: Event) => {
      const detail = (ev as CustomEvent<{ nodeType?: NodeType }>).detail;
      if (!detail?.nodeType || !stageRef.current) return;
      const rect = stageRef.current.getBoundingClientRect();
      const center = reactFlow.screenToFlowPosition({
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
      });
      addNode(detail.nodeType, {
        position: { x: Math.round(center.x - 140), y: Math.round(center.y - 90) },
      });
    };

    const onAutoLayoutEv = () => handleAutoLayout();

    const onKeyDown = (ev: KeyboardEvent) => {
      const target = ev.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (ev.code === 'Space' && !ev.metaKey && !ev.ctrlKey && !ev.altKey) {
        ev.preventDefault();
        setSpacePanning(true);
        return;
      }
      const isMod = ev.metaKey || ev.ctrlKey;
      if (isMod) {
        const lower = ev.key.toLowerCase();
        if (lower === 'c') {
          const state = useAppStore.getState();
          if (state.selectedNodeIds.length > 0 && !window.getSelection()?.toString()) {
            ev.preventDefault();
            const count = copySelectedNodes();
            if (count > 0) {
              pushToast(
                tx('已复制 {0} 个节点', 'Copied {0} node(s)', [count]),
                'info',
              );
            }
            return;
          }
        }
        if (lower === 'v') {
          const state = useAppStore.getState();
          if (state.clipboard && state.clipboard.nodes.length > 0) {
            ev.preventDefault();
            pasteClipboardNodes();
            return;
          }
        }
        if (lower === 'd') {
          const state = useAppStore.getState();
          if (state.selectedNodeIds.length > 0) {
            ev.preventDefault();
            duplicateSelectedNodes();
            return;
          }
        }
        if (ev.key === '0') {
          ev.preventDefault();
          dismissCanvasMenus();
          void reactFlow.fitView({ padding: 0.18, duration: 220 });
          return;
        }
        if (ev.key === '1') {
          ev.preventDefault();
          dismissCanvasMenus();
          void reactFlow.zoomTo(1, { duration: 200 });
          return;
        }
        if (ev.key === '=' || ev.key === '+') {
          ev.preventDefault();
          dismissCanvasMenus();
          void reactFlow.zoomIn({ duration: 150 });
          return;
        }
        if (ev.key === '-') {
          ev.preventDefault();
          dismissCanvasMenus();
          void reactFlow.zoomOut({ duration: 150 });
          return;
        }
      }
      if ((ev.key === 'v' || ev.key === 'V') && !isMod) {
        useAppStore.getState().setCanvasToolMode('select');
      } else if ((ev.key === 'h' || ev.key === 'H') && !isMod) {
        useAppStore.getState().setCanvasToolMode('pan');
      }
    };

    const onKeyUp = (ev: KeyboardEvent) => {
      if (ev.code === 'Space') {
        setSpacePanning(false);
      }
    };

    const onWindowBlur = () => {
      setSpacePanning(false);
    };

    window.addEventListener('opentv:focus-node', onFocusNode);
    window.addEventListener('opentv:add-node-center', onAddCenter);
    window.addEventListener('opentv:auto-layout', onAutoLayoutEv);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onWindowBlur);
    return () => {
      window.removeEventListener('opentv:focus-node', onFocusNode);
      window.removeEventListener('opentv:add-node-center', onAddCenter);
      window.removeEventListener('opentv:auto-layout', onAutoLayoutEv);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onWindowBlur);
    };
  }, [
    canvasNodes,
    reactFlow,
    addNode,
    handleAutoLayout,
    copySelectedNodes,
    pasteClipboardNodes,
    duplicateSelectedNodes,
    dismissCanvasMenus,
    pushToast,
    locale,
  ]);

  // Unified non-passive Mac/Windows wheel, trackpad two-finger pan & pinch zoom engine
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    let lastGestureScale = 1;

    const onWheel = (e: WheelEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('.nowheel')) return;

      e.preventDefault();
      e.stopPropagation();
      dismissCanvasMenus();

      const vp = reactFlow.getViewport();
      const action = classifyWheel(e, canvasInputMode, clientPlatform);
      const { dx, dy } = normalizeWheelDeltas(e);

      if (action === 'pan') {
        void reactFlow.setViewport({
          x: vp.x - dx,
          y: vp.y - dy,
          zoom: vp.zoom,
        });
        return;
      }

      if (action === 'horizontal-pan') {
        const horiz = Math.abs(dx) > Math.abs(dy) ? dx : dy;
        void reactFlow.setViewport({
          x: vp.x - horiz,
          y: vp.y,
          zoom: vp.zoom,
        });
        return;
      }

      const rect = el.getBoundingClientRect();
      const cursorX = e.clientX - rect.left;
      const cursorY = e.clientY - rect.top;
      const sensitivity = e.ctrlKey || e.metaKey ? 0.01 : 0.0022;
      const nextZoom = Math.min(3.0, Math.max(0.08, vp.zoom * Math.exp(-dy * sensitivity)));
      const scaleRatio = nextZoom / vp.zoom;
      const nextX = cursorX - (cursorX - vp.x) * scaleRatio;
      const nextY = cursorY - (cursorY - vp.y) * scaleRatio;
      void reactFlow.setViewport({ x: nextX, y: nextY, zoom: nextZoom });
    };

    const onGestureStart = (e: Event) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('.nowheel')) return;
      e.preventDefault();
      dismissCanvasMenus();
      lastGestureScale = (e as unknown as { scale?: number }).scale ?? 1;
    };

    const onGestureChange = (e: Event) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('.nowheel')) return;
      e.preventDefault();
      const ge = e as unknown as { scale?: number; clientX?: number; clientY?: number };
      const scale = ge.scale ?? 1;
      const factor = lastGestureScale > 0 ? scale / lastGestureScale : 1;
      lastGestureScale = scale;
      if (!Number.isFinite(factor) || factor === 1) return;

      const vp = reactFlow.getViewport();
      const rect = el.getBoundingClientRect();
      const cursorX = (ge.clientX ?? rect.left + rect.width / 2) - rect.left;
      const cursorY = (ge.clientY ?? rect.top + rect.height / 2) - rect.top;
      const nextZoom = Math.min(3.0, Math.max(0.08, vp.zoom * factor));
      const ratio = nextZoom / vp.zoom;
      void reactFlow.setViewport({
        x: cursorX - (cursorX - vp.x) * ratio,
        y: cursorY - (cursorY - vp.y) * ratio,
        zoom: nextZoom,
      });
    };

    el.addEventListener('wheel', onWheel, { passive: false, capture: true });
    el.addEventListener('gesturestart', onGestureStart, { passive: false });
    el.addEventListener('gesturechange', onGestureChange, { passive: false });
    return () => {
      el.removeEventListener('wheel', onWheel, { capture: true });
      el.removeEventListener('gesturestart', onGestureStart);
      el.removeEventListener('gesturechange', onGestureChange);
    };
  }, [reactFlow, canvasInputMode, clientPlatform, classifyWheel, dismissCanvasMenus]);

  const openSpawnPickerAt = (clientX: number, clientY: number) => {
    if (!stageRef.current) return;
    const rect = stageRef.current.getBoundingClientRect();
    const flowPos = reactFlow.screenToFlowPosition({ x: clientX, y: clientY });
    setQuickConnect(null);
    setContextMenu(null);
    setSpawnPicker({
      anchorScreenX: clientX - rect.left,
      anchorScreenY: clientY - rect.top,
      flowX: Math.round(flowPos.x),
      flowY: Math.round(flowPos.y),
    });
  };

  const singleSelectedNode = useMemo(
    () =>
      selectedNodeIds.length === 1
        ? canvasNodes.find((n) => n.id === selectedNodeId)
        : undefined,
    [canvasNodes, selectedNodeId, selectedNodeIds.length],
  );

  // Auto-fit newly opened or template-instantiated canvases once React Flow finishes measuring nodes
  const lastFittedCanvasRef = useRef<string | null>(null);
  const canvasIdentity = canvas
    ? `${canvas.projectId}:${canvas.id}:${canvasNodes.length > 0 ? 'nonempty' : 'empty'}`
    : null;
  useEffect(() => {
    if (!canvasIdentity || canvasNodes.length === 0 || !nodesInitialized) return;
    if (lastFittedCanvasRef.current === canvasIdentity) return;
    const raf = window.requestAnimationFrame(() => {
      lastFittedCanvasRef.current = canvasIdentity;
      void reactFlow.fitView({ padding: 0.16, maxZoom: 1, duration: 240 });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [canvasIdentity, canvasNodes.length, nodesInitialized, reactFlow]);

  // Keep stage dimensions reactive so anchored overlays re-clamp on window/sidebar resize
  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const cr = entries[0]?.contentRect;
      if (!cr) return;
      setStageSize((prev) =>
        Math.abs(prev.w - cr.width) < 1 && Math.abs(prev.h - cr.height) < 1
          ? prev
          : { w: cr.width, h: cr.height },
      );
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Position NodeParamDock cleanly below the selected node using its real measured height,
  // flipping above the node when near the bottom edge so it never obscures node content/errors.
  const dockAnchor = useMemo((): {
    style?: React.CSSProperties;
    placement: 'bottom' | 'top';
    popoverDirection: 'up' | 'down';
  } => {
    if (!singleSelectedNode || !stageRef.current) {
      return { style: undefined, placement: 'bottom', popoverDirection: 'up' };
    }
    const rect = stageRef.current.getBoundingClientRect();
    const stageW = stageSize.w || rect.width;
    const stageH = stageSize.h || rect.height;
    if (stageW < 360 || stageH < 280) {
      return { style: undefined, placement: 'bottom', popoverDirection: 'up' };
    }
    const measured = measuredRef.current[singleSelectedNode.id];
    const fallbackWidth =
      singleSelectedNode.type === 'stage3d'
        ? 424
        : singleSelectedNode.type === 'director' ||
            singleSelectedNode.type === 'editor' ||
            singleSelectedNode.type === 'script'
          ? 320
          : singleSelectedNode.type === 'image' || singleSelectedNode.type === 'video'
            ? 300
            : 292;
    const nodeWidth = measured?.width ?? fallbackWidth;
    const nodeHeight = measured?.height ?? 240;

    const nodeCenterX =
      singleSelectedNode.position.x * viewport.zoom + viewport.x + (nodeWidth / 2) * viewport.zoom;
    const nodeTopY = singleSelectedNode.position.y * viewport.zoom + viewport.y;
    const nodeBottomY = nodeTopY + nodeHeight * viewport.zoom;

    const dockHalfW = Math.min(276, (stageW - 32) / 2);
    const clampedLeft = Math.min(
      Math.max(nodeCenterX, dockHalfW + 16),
      stageW - dockHalfW - 16,
    );

    const estimatedDockH = 186;
    const bottomSafeEdge = stageH - 68;
    const gap = 14;
    // Leave clearance above the node for both the floating eyebrow title (~28px*zoom)
    // and the 36px NodeActions toolbar so a flipped dock never obscures them.
    const topClearance = Math.round(28 * viewport.zoom) + 56;
    const spaceBelow = bottomSafeEdge - (nodeBottomY + gap);
    const spaceAbove = nodeTopY - topClearance - 12;

    if (spaceBelow < estimatedDockH && spaceAbove > spaceBelow && spaceAbove >= 164) {
      const clampedTop = Math.min(Math.max(nodeTopY - topClearance, estimatedDockH + 12), bottomSafeEdge);
      const dockTopEdge = clampedTop - estimatedDockH;
      const spaceBelowDock = stageH - clampedTop - 16;
      const spaceAboveDock = dockTopEdge - 12;
      const popoverDirection: 'up' | 'down' =
        spaceBelowDock >= 240 || spaceBelowDock >= spaceAboveDock ? 'down' : 'up';
      const availablePopoverSpace = popoverDirection === 'down' ? spaceBelowDock : spaceAboveDock;
      const popoverMaxHeight = Math.max(148, Math.min(280, Math.floor(availablePopoverSpace - 14)));
      return {
        placement: 'top',
        popoverDirection,
        style: {
          left: `${Math.round(clampedLeft)}px`,
          top: `${Math.round(clampedTop)}px`,
          bottom: 'auto',
          transform: 'translate(-50%, -100%)',
          '--otv-dock-popover-max-h': `${popoverMaxHeight}px`,
        } as React.CSSProperties,
      };
    }

    const maxTop = Math.max(16, bottomSafeEdge - estimatedDockH);
    const clampedTop = Math.min(Math.max(nodeBottomY + gap, 16), maxTop);
    const spaceAboveDock = clampedTop - 12;
    const spaceBelowDock = stageH - (clampedTop + estimatedDockH) - 16;
    const popoverDirection: 'up' | 'down' =
      spaceAboveDock >= 240 || spaceAboveDock >= spaceBelowDock ? 'up' : 'down';
    const availablePopoverSpace = popoverDirection === 'up' ? spaceAboveDock : spaceBelowDock;
    const popoverMaxHeight = Math.max(148, Math.min(280, Math.floor(availablePopoverSpace - 14)));
    return {
      placement: 'bottom',
      popoverDirection,
      style: {
        left: `${Math.round(clampedLeft)}px`,
        top: `${Math.round(clampedTop)}px`,
        bottom: 'auto',
        transform: 'translateX(-50%)',
        '--otv-dock-popover-max-h': `${popoverMaxHeight}px`,
      } as React.CSSProperties,
    };
  }, [singleSelectedNode, viewport, dimsTick, stageSize]);

  const interactionCtx = useMemo(
    () => ({
      activeConnect,
      onPortQuickAdd: handlePortQuickAdd,
    }),
    [activeConnect, handlePortQuickAdd],
  );

  const quickConnectOptions = useMemo(() => {
    if (!quickConnect) return [];
    return getQuickSpawnOptions(
      quickConnect.anchorType,
      quickConnect.direction,
      quickConnect.handleId,
      quickConnect.anchorMode,
    );
  }, [quickConnect]);

  const stageRect = stageRef.current?.getBoundingClientRect();
  const stageWidth = stageSize.w || stageRect?.width || 1000;
  const stageHeight = stageSize.h || stageRect?.height || 700;
  const spawnPickerPos = spawnPicker
    ? computeSpawnPickerPosition({
        anchorScreenX: spawnPicker.anchorScreenX,
        anchorScreenY: spawnPicker.anchorScreenY,
        stageWidth,
        stageHeight,
        menuWidth: 220,
        menuHeight: 42 + LIBTV_NODE_MENU.length * 36 + 16,
      })
    : null;

  return (
    <CanvasInteractionContext.Provider value={interactionCtx}>
      <div
        ref={stageRef}
        className={`otv-flow-wrap ${spacePanning ? 'otv-space-panning' : ''}`}
        onDoubleClick={(e) => {
          const el = e.target as HTMLElement;
          if (
            el.closest('.react-flow__node') ||
            el.closest('.otv-param-dock-wrap') ||
            el.closest('.otv-dock-popover') ||
            el.closest('.otv-canvas-bottom-bar') ||
            el.closest('.otv-multiselect-bar') ||
            el.closest('.otv-quick-connect-menu') ||
            el.closest('.otv-ctx-menu')
          ) {
            return;
          }
          openSpawnPickerAt(e.clientX, e.clientY);
        }}
      >
        <ReactFlow
          nodes={rfNodes}
          edges={rfEdges}
          nodeTypes={NODE_TYPES}
          edgeTypes={EDGE_TYPES}
          onNodesChange={handleNodesChange}
          onEdgesChange={handleEdgesChange}
          onDelete={handleElementsDelete}
          onNodeDragStart={handleNodeDragStart}
          onNodeDragStop={handleNodeDragStop}
          isValidConnection={handleIsValidConnection}
          onConnect={handleConnect}
          onConnectStart={handleConnectStart}
          onConnectEnd={handleConnectEnd}
          onMoveStart={(event) => {
            if (event) dismissCanvasMenus();
          }}
          connectOnClick={false}
          connectionDragThreshold={5}
          deleteKeyCode={['Backspace', 'Delete']}
          onPaneClick={(e) => {
            setSpawnPicker(null);
            setQuickConnect(null);
            setContextMenu(null);
            selectNode(null);
            const now = Date.now();
            if (now - lastPaneClickRef.current < 320) {
              openSpawnPickerAt(e.clientX, e.clientY);
              lastPaneClickRef.current = 0;
            } else {
              lastPaneClickRef.current = now;
            }
          }}
          onPaneContextMenu={(e) => {
            e.preventDefault();
            if (!stageRef.current) return;
            const rect = stageRef.current.getBoundingClientRect();
            const flowPos = reactFlow.screenToFlowPosition({ x: e.clientX, y: e.clientY });
            setSpawnPicker(null);
            setQuickConnect(null);
            setContextMenu({
              kind: 'pane',
              screenX: e.clientX - rect.left,
              screenY: e.clientY - rect.top,
              flowX: Math.round(flowPos.x),
              flowY: Math.round(flowPos.y),
            });
          }}
          onNodeContextMenu={(e, node) => {
            e.preventDefault();
            if (!stageRef.current) return;
            const rect = stageRef.current.getBoundingClientRect();
            const canvasNode = nodesById.get(node.id);
            setSpawnPicker(null);
            setQuickConnect(null);
            setContextMenu({
              kind: 'node',
              screenX: e.clientX - rect.left,
              screenY: e.clientY - rect.top,
              nodeId: node.id,
              nodeLabel: canvasNode?.data.label ?? node.id,
              isStale: canvasNode?.data.status === 'completed' && canvasNode?.data.stale === true,
            });
          }}
          onEdgeContextMenu={(e, edge) => {
            e.preventDefault();
            if (!stageRef.current) return;
            const rect = stageRef.current.getBoundingClientRect();
            setSpawnPicker(null);
            setQuickConnect(null);
            setContextMenu({
              kind: 'edge',
              screenX: e.clientX - rect.left,
              screenY: e.clientY - rect.top,
              edgeId: edge.id,
            });
          }}
          panOnDrag={canvasToolMode === 'pan' || spacePanning ? true : [1]}
          selectionOnDrag={canvasToolMode === 'select' && !spacePanning}
          zoomOnScroll={false}
          panOnScroll={false}
          zoomOnPinch={false}
          zoomOnDoubleClick={false}
          minZoom={0.08}
          maxZoom={3}
          proOptions={{ hideAttribution: true }}
        >
          <Background variant={BackgroundVariant.Dots} gap={22} size={1.4} color="var(--otv-dot-color)" />
          {minimapVisible && (
            <MiniMap className="otv-minimap" pannable zoomable />
          )}
        </ReactFlow>

        {/* Empty Canvas Onboarding */}
        {canvasNodes.length === 0 && (
          <div className="otv-empty-canvas-overlay">
            <div className="otv-empty-canvas-box">
              <div className="otv-empty-hint-pill">
                <Play size={12} />
                <span>{tx('双击画布 ▷ 创建节点', 'Double-click canvas ▷ Create node')}</span>
              </div>

              <div className="otv-empty-cards-4">
                <Button type="button" variant="plain" className="otv-empty-card" onClick={() => openModal('link-folder')}>
                  <span className="otv-menu-node-icon">
                    <FolderOpen size={17} aria-hidden="true" />
                  </span>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--od-space-4)' }}>
                    <span style={{ fontSize: 'var(--od-text-md)', fontWeight: 600 }}>
                      {tx('连接本地文件夹', 'Link Local Folder')}
                    </span>
                    <span className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)' }}>
                      {tx('同步本地素材与脚本', 'Sync local media & scripts')}
                    </span>
                  </div>
                </Button>

                <Button
                  type="button"
                  variant="plain"
                  className="otv-empty-card"
                  onClick={() => addNode('image', { position: { x: 240, y: 140 } })}
                >
                  <span className="otv-menu-node-icon">
                    <ImageIcon size={17} aria-hidden="true" />
                  </span>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--od-space-4)' }}>
                    <span style={{ fontSize: 'var(--od-text-md)', fontWeight: 600 }}>{tx('生成图片', 'Generate Image')}</span>
                    <span className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)' }}>
                      Nano Banana 3 · GPT Image
                    </span>
                  </div>
                </Button>

                <Button
                  type="button"
                  variant="plain"
                  className="otv-empty-card"
                  onClick={() => addNode('video', { position: { x: 240, y: 140 } })}
                >
                  <span className="otv-menu-node-icon">
                    <Film size={17} aria-hidden="true" />
                  </span>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--od-space-4)' }}>
                    <span style={{ fontSize: 'var(--od-text-md)', fontWeight: 600 }}>{tx('生成视频', 'Generate Video')}</span>
                    <span className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)' }}>
                      MiniMax H3 $0.015/s · HappyWan
                    </span>
                  </div>
                </Button>

                <Button
                  type="button"
                  variant="plain"
                  className="otv-empty-card"
                  onClick={() => addNode('audio', { position: { x: 240, y: 140 } })}
                >
                  <span className="otv-menu-node-icon">
                    <Music size={17} aria-hidden="true" />
                  </span>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--od-space-4)' }}>
                    <span style={{ fontSize: 'var(--od-text-md)', fontWeight: 600 }}>{tx('生成音频', 'Generate Audio')}</span>
                    <span className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)' }}>
                      TTS · SFX · BGM
                    </span>
                  </div>
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* Multi-Selection Top Action Toolbar */}
        {selectedNodeIds.length > 1 && (
          <MultiSelectBar
            selectedCount={selectedNodeIds.length}
            isZh={isZh}
            onAlign={(mode) => alignSelectedNodes(mode, measuredRef.current)}
            onRunSelected={() => void runWorkflow(selectedNodeIds)}
            onDuplicateSelected={() => duplicateSelectedNodes(selectedNodeIds)}
            onDeleteSelected={() => deleteNodes(selectedNodeIds)}
            onClearSelection={() => selectNode(null)}
          />
        )}

        {/* Double-Click Quick Node Picker */}
        {spawnPicker && spawnPickerPos && (
          <div
            ref={spawnPickerRef}
            data-testid="canvas-spawn-picker"
            className="otv-popover otv-spawn-picker nowheel"
            style={{
              left: spawnPickerPos.left,
              top: spawnPickerPos.top,
              maxWidth: spawnPickerPos.maxWidth,
              maxHeight: spawnPickerPos.maxHeight,
            }}
          >
            <div
              className="otv-subtle"
              style={{
                fontSize: 'var(--od-text-xs)',
                fontWeight: 600,
                padding: 'var(--od-space-4) var(--od-space-6)',
              }}
            >
              {tx('在此位置创建节点', 'Add Node Here')}
            </div>
            {LIBTV_NODE_MENU.map((item) => (
              <Button
                key={item.type}
                type="button"
                variant="plain"
                className="otv-mention-item"
                onClick={() => {
                  addNode(item.type, { position: { x: spawnPicker.flowX, y: spawnPicker.flowY } });
                  setSpawnPicker(null);
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--od-space-6)' }}>
                  {item.icon}
                  <span>{tx(item.labelZh, item.labelEn)}</span>
                </span>
                {item.isNew && (
                  <span className="otv-badge otv-badge-accent" style={{ height: 18, fontSize: 'var(--od-text-xs)' }}>
                    NEW
                  </span>
                )}
              </Button>
            ))}
          </div>
        )}

        {/* Click + Port or Drag-to-Blank Quick Connect Menu */}
        {quickConnect && (
          <QuickConnectMenu
            anchorNodeId={quickConnect.anchorNodeId}
            anchorHandleId={quickConnect.handleId}
            anchorScreenX={quickConnect.anchorScreenX}
            anchorScreenY={quickConnect.anchorScreenY}
            origin={quickConnect.origin}
            stageWidth={stageWidth}
            stageHeight={stageHeight}
            direction={quickConnect.direction}
            anchorLabel={quickConnect.anchorLabel}
            options={quickConnectOptions}
            isZh={isZh}
            onSelect={handleQuickConnectSelect}
            onClose={() => setQuickConnect(null)}
          />
        )}

        {/* Full-Resolution Media Lightbox */}
        <MediaLightbox />

        {/* Right-Click Context Menu */}
        {contextMenu && (
          <CanvasContextMenu
            target={contextMenu}
            stageWidth={stageWidth}
            stageHeight={stageHeight}
            isZh={isZh}
            hasClipboard={Boolean(clipboard && clipboard.nodes.length > 0)}
            staleCount={staleCount}
            onAddNode={(type, flowX, flowY) => addNode(type, { position: { x: flowX, y: flowY } })}
            onPaste={(flowX, flowY) => pasteClipboardNodes({ x: flowX, y: flowY })}
            onAutoLayout={handleAutoLayout}
            onFitView={() => void reactFlow.fitView({ padding: 0.2, duration: 250 })}
            onRunStale={() => void runStaleNodes()}
            onRunNode={(nodeId) => void runNode(nodeId)}
            onRunFromNode={(nodeId) => void runFromNode(nodeId)}
            onBranchNode={(nodeId) => branchNode(nodeId)}
            onDuplicateNode={(nodeId) => duplicateNode(nodeId)}
            onCopyNode={(nodeId) => {
              const count = copySelectedNodes([nodeId]);
              if (count > 0) {
                pushToast(tx('已复制节点', 'Node copied'), 'info');
              }
            }}
            onDeleteNode={(nodeId) => deleteNode(nodeId)}
            onDeleteEdge={(edgeId) => deleteEdges([edgeId])}
            onClose={() => setContextMenu(null)}
          />
        )}

        {!singleSelectedNode && blockedNodes.length > 0 && (
          <div className="otv-blocked-nodes" data-testid="blocked-nodes">
            <span>{tx('以下节点缺少可用模型，点击节点选择模型或配置自带 Key', 'No available model for these nodes. Select a node to switch models or configure your own API key.')}</span>
            {blockedNodes.map(n => (
              <Button key={n.id} type="button" size="sm" variant="secondary" onClick={() => {
                selectNode(n.id);
                void reactFlow.fitView({ nodes: [{ id: n.id }], maxZoom: 1, duration: 200 });
              }}>
                {n.data.label}
              </Button>
            ))}
          </div>
        )}

        {/* Floating Node Parameter Dock (single selection only; Stage3D has its own inline controls) */}
        {singleSelectedNode && singleSelectedNode.type !== 'stage3d' && (
          <NodeParamDock
            key={singleSelectedNode.id}
            node={singleSelectedNode}
            anchorStyle={dockAnchor.style}
            placement={dockAnchor.placement}
            popoverDirection={dockAnchor.popoverDirection}
          />
        )}

        {/* Mac-style Bidirectional Canvas Overlay Scrollbars */}
        <CanvasScrollbars
          stageRef={stageRef}
          nodes={canvasNodes}
          measuredRef={measuredRef}
          viewport={viewport}
          mode={canvasScrollbarMode}
          onSetViewport={(next) => void reactFlow.setViewport(next)}
        />

        {/* Bottom-Left Floating Toolbar */}
        <CanvasBottomBar
          zoomPercent={Math.round(viewport.zoom * 100)}
          onSetZoom={(z, immediate) => void reactFlow.zoomTo(z, { duration: immediate ? 0 : 200 })}
          onFitView={() => void reactFlow.fitView({ padding: 0.2, duration: 250 })}
          onAutoLayout={handleAutoLayout}
        />
      </div>
    </CanvasInteractionContext.Provider>
  );
};

export const CanvasWorkspace: React.FC = () => (
  <ReactFlowProvider>
    <CanvasInner />
  </ReactFlowProvider>
);
