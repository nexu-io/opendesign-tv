import React, { useMemo, useState } from 'react';
import {
  Box,
  Clapperboard,
  Copy,
  FileText,
  Film,
  Image as ImageIcon,
  Music,
  Play,
  Scissors,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { Button } from 'open-design-ui/button';
import { cn } from 'open-design-ui/cn';
import { IconButton } from 'open-design-ui/icon-button';
import type { CanvasNode, NodeType } from '@shared/types';
import { useAppStore } from '@/store/useAppStore';
import { tx } from '@/i18n/runtime';

const NODE_TYPE_LABELS_ZH: Record<NodeType, string> = {
  text: '文本',
  script: '脚本',
  image: '图片',
  video: '视频',
  director: '导演台',
  editor: '剪辑器',
  audio: '音频',
  stage3d: '3D 片场',
};

const NODE_TYPE_LABELS_EN: Record<NodeType, string> = {
  text: 'Text',
  script: 'Script',
  image: 'Image',
  video: 'Video',
  director: 'Director',
  editor: 'Editor',
  audio: 'Audio',
  stage3d: '3D Stage',
};

export function getNodeTypeIcon(nodeType: NodeType) {
  switch (nodeType) {
    case 'text':
      return <FileText size={14} />;
    case 'script':
      return <Clapperboard size={14} />;
    case 'image':
      return <ImageIcon size={14} />;
    case 'video':
      return <Film size={14} />;
    case 'director':
      return <Sparkles size={14} />;
    case 'editor':
      return <Scissors size={14} />;
    case 'audio':
      return <Music size={14} />;
    case 'stage3d':
      return <Box size={14} />;
  }
}

export function focusCanvasNode(nodeId: string) {
  window.dispatchEvent(new CustomEvent('opentv:focus-node', { detail: { nodeId } }));
}

export const NodeListDrawer: React.FC = () => {
  const locale = useAppStore((s) => s.locale);
  const canvas = useAppStore((s) => s.getActiveCanvas());
  const selectedNodeId = useAppStore((s) => s.selectedNodeId);
  const selectNode = useAppStore((s) => s.selectNode);
  const runNode = useAppStore((s) => s.runNode);
  const duplicateNode = useAppStore((s) => s.duplicateNode);
  const deleteNode = useAppStore((s) => s.deleteNode);
  const setActiveDrawer = useAppStore((s) => s.setActiveDrawer);

  const [query, setQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | NodeType>('all');

  const isZh = locale === 'zh-CN';
  const typeLabels = Object.fromEntries(
    (Object.keys(NODE_TYPE_LABELS_EN) as NodeType[]).map((k) => [k, tx(NODE_TYPE_LABELS_ZH[k], NODE_TYPE_LABELS_EN[k])]),
  ) as Record<NodeType, string>;
  const nodes: CanvasNode[] = canvas?.nodes ?? [];

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return nodes.filter((n) => {
      if (typeFilter !== 'all' && n.type !== typeFilter) return false;
      if (!q) return true;
      return (
        n.data.label.toLowerCase().includes(q) ||
        n.type.toLowerCase().includes(q) ||
        (n.data.prompt ?? '').toLowerCase().includes(q) ||
        (n.data.model ?? '').toLowerCase().includes(q)
      );
    });
  }, [nodes, query, typeFilter]);

  const statusBadge = (status: CanvasNode['data']['status']) => {
    if (status === 'completed') return <span className="otv-badge otv-badge-success">{tx('完成', 'Done')}</span>;
    if (status === 'running' || status === 'queued') {
      return <span className="otv-badge otv-badge-cyan">{tx('运行中', 'Running')}</span>;
    }
    if (status === 'error') return <span className="otv-badge otv-badge-danger">{tx('失败', 'Error')}</span>;
    return null;
  };

  return (
    <aside className="otv-drawer" aria-label={tx('节点列表', 'Node List')}>
      <div className="otv-drawer-header">
        <h3 className="otv-drawer-title">
          {tx('节点列表', 'Node List')} ({nodes.length})
        </h3>
        <IconButton
          type="button"
          variant="ghost"
          size="xs"
          aria-label={tx('关闭抽屉', 'Close drawer')}
          icon={<X size={15} aria-hidden="true" />}
          onClick={() => setActiveDrawer(null)}
        />
      </div>

      <div className="otv-drawer-body">
        <div className="otv-search-wrap">
          <Search size={14} className="otv-subtle" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={tx('搜索节点名称、提示词或模型...', 'Search nodes, prompts, models...')}
          />
        </div>

        <div className="otv-chip-rail">
          <Button
            type="button"
            variant="plain"
            className={cn('otv-chip', typeFilter === 'all' && 'active')}
            onClick={() => setTypeFilter('all')}
          >
            {tx('全部', 'All')}
          </Button>
          {(Object.keys(typeLabels) as NodeType[]).map((t) => (
            <Button
              key={t}
              type="button"
              variant="plain"
              className={cn('otv-chip', typeFilter === t && 'active')}
              onClick={() => setTypeFilter(t)}
            >
              {typeLabels[t]}
            </Button>
          ))}
        </div>

        {filtered.length === 0 ? (
          <div className="otv-muted" style={{ fontSize: 12, padding: '16px 4px', textAlign: 'center' }}>
            {nodes.length === 0
              ? tx('当前画布暂无节点，点击左侧“添加节点”或双击画布创建。', 'No nodes on canvas yet. Double-click the canvas to create one.')
              : tx('没有匹配的节点。', 'No matching nodes.')}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {filtered.map((node) => {
              const active = selectedNodeId === node.id;
              return (
                <div
                  key={node.id}
                  className={`otv-list-row ${active ? 'active' : ''}`}
                  onClick={() => {
                    selectNode(node.id);
                    focusCanvasNode(node.id);
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: '1 1 auto' }}>
                    <span className="otv-node-icon">{getNodeTypeIcon(node.type)}</span>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span
                          style={{
                            fontSize: 12,
                            fontWeight: 600,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {node.data.label}
                        </span>
                        {statusBadge(node.data.status)}
                      </div>
                      <span
                        className="otv-subtle"
                        style={{
                          fontSize: 11,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {typeLabels[node.type]}
                        {node.data.model ? ` · ${node.data.model.split('/').pop()}` : ''}
                      </span>
                    </div>
                  </div>

                  <div className="otv-list-row-actions" onClick={(e) => e.stopPropagation()}>
                    <IconButton
                      type="button"
                      variant="ghost"
                      size="xs"
                      aria-label={tx('运行节点', 'Run node')}
                      title={tx('运行节点', 'Run node')}
                      icon={<Play size={12} aria-hidden="true" />}
                      onClick={() => void runNode(node.id)}
                    />
                    <IconButton
                      type="button"
                      variant="ghost"
                      size="xs"
                      aria-label={tx('复制节点', 'Duplicate node')}
                      title={tx('复制节点', 'Duplicate node')}
                      icon={<Copy size={12} aria-hidden="true" />}
                      onClick={() => duplicateNode(node.id)}
                    />
                    <IconButton
                      type="button"
                      variant="ghost"
                      size="xs"
                      aria-label={tx('删除节点', 'Delete node')}
                      title={tx('删除节点', 'Delete node')}
                      icon={<Trash2 size={12} aria-hidden="true" />}
                      onClick={() => deleteNode(node.id)}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
};
