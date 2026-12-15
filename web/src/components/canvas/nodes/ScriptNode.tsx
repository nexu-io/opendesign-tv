import React, { useState } from 'react';
import type { NodeProps } from '@xyflow/react';
import { Plus, Users } from 'lucide-react';
import { Button } from 'open-design-ui/button';
import type { CanvasNodeData, ScriptShot } from '@shared/types';
import { useAppStore } from '@/store/useAppStore';
import { NodeFrame } from './NodeFrame';
import { tx } from '@/i18n/runtime';

export const ScriptNode: React.FC<NodeProps> = ({ id, data, selected }) => {
  const nodeData = data as CanvasNodeData;
  const locale = useAppStore((s) => s.locale);
  const project = useAppStore((s) => s.getActiveProject());
  const updateNode = useAppStore((s) => s.updateNode);
  const extractEntities = useAppStore((s) => s.extractEntities);
  const [extracting, setExtracting] = useState(false);
  const isZh = locale === 'zh-CN';

  const shots = nodeData.scriptShots ?? [];
  const entities = project?.entities ?? [];

  const handleExtract = async () => {
    const sourceText =
      nodeData.prompt?.trim() ||
      nodeData.outputText?.trim() ||
      shots.map((s) => `${s.title}: ${s.visualPrompt || s.scene} ${s.dialogue ?? ''}`).join('\n');
    if (!sourceText.trim() || extracting) return;
    setExtracting(true);
    try {
      await extractEntities({ text: sourceText, createCharacterNodes: true });
    } finally {
      setExtracting(false);
    }
  };

  const addShot = () => {
    const nextIndex = shots.length + 1;
    const newShot: ScriptShot = {
      id: `shot-${Date.now().toString(36)}`,
      index: nextIndex,
      title: tx('镜头 {0}', 'Shot {0}', [nextIndex]),
      scene: tx('霓虹雨夜街头', 'Neon street at night'),
      camera: 'Medium Close-Up',
      visualPrompt: '',
      dialogue: '',
      durationSec: 5,
    };
    updateNode(id, { scriptShots: [...shots, newShot] });
  };

  return (
    <NodeFrame
      id={id}
      nodeType="script"
      data={nodeData}
      selected={selected}
      wide
      eyebrowRight={shots.length > 0 ? (tx('{0} 镜', '{0} shots', [shots.length])) : undefined}
    >
      {shots.length > 0 ? (
        <div className="nodrag nowheel" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--od-space-6)', maxHeight: 224, overflowY: 'auto' }}>
          {shots.map((shot) => (
            <div key={shot.id} className="otv-shot-mini">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--od-space-6)', minWidth: 0 }}>
                <span
                  style={{
                    fontSize: 'var(--od-text-xs)',
                    fontWeight: 600,
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                  title={`#${shot.index} ${shot.title}`}
                >
                  #{shot.index} {shot.title}
                </span>
                <span className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)', flexShrink: 0 }}>
                  {shot.durationSec}s
                </span>
              </div>
              <span className="otv-muted" style={{ fontSize: 'var(--od-text-xs)', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                {shot.scene || shot.visualPrompt}
              </span>
              {shot.dialogue && (
                <span className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)' }}>
                  “{shot.dialogue}”
                </span>
              )}
            </div>
          ))}
        </div>
      ) : (
        <textarea
          className="otv-node-clean-textarea nodrag nowheel"
          rows={4}
          value={nodeData.prompt ?? ''}
          onChange={(e) => updateNode(id, { prompt: e.target.value })}
          placeholder={tx('输入剧本台词或分镜描述…', 'Enter script or shotlist description…')}
        />
      )}

      {entities.length > 0 && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
          {entities.slice(0, 6).map((ent) => (
            <span
              key={ent.id}
              className="otv-node-entity-tag"
              title={ent.description}
            >
              {ent.name}
            </span>
          ))}
        </div>
      )}

      <div className="otv-node-footer-actions nodrag">
        <Button type="button" variant="secondary" size="sm" onClick={addShot} style={{ flex: '1 1 0', height: 28 }}>
          <Plus size={12} aria-hidden="true" />
          <span>{tx('添加分镜 ({0})', 'Add Shot ({0})', [shots.length])}</span>
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          loading={extracting}
          style={{ flex: '0 0 auto', height: 28 }}
          onClick={() => void handleExtract()}
        >
          {!extracting && <Users size={12} aria-hidden="true" />}
          <span>{tx('提取角色', 'Entities')}</span>
        </Button>
      </div>
    </NodeFrame>
  );
};
