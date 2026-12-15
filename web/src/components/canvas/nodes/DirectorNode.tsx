import React, { useState } from 'react';
import type { NodeProps } from '@xyflow/react';
import { Sparkles, Users } from 'lucide-react';
import { Button } from 'open-design-ui/button';
import type { CanvasNodeData } from '@shared/types';
import { useAppStore } from '@/store/useAppStore';
import { NodeFrame } from './NodeFrame';
import { tx } from '@/i18n/runtime';

export const DirectorNode: React.FC<NodeProps> = ({ id, data, selected }) => {
  const nodeData = data as CanvasNodeData;
  const locale = useAppStore((s) => s.locale);
  const project = useAppStore((s) => s.getActiveProject());
  const runNode = useAppStore((s) => s.runNode);
  const updateNode = useAppStore((s) => s.updateNode);
  const extractEntities = useAppStore((s) => s.extractEntities);
  const [extracting, setExtracting] = useState(false);
  const isZh = locale === 'zh-CN';

  const isRunning = nodeData.status === 'running' || nodeData.status === 'queued';
  const shotCount = nodeData.scriptShots?.length ?? 0;
  const entities = project?.entities ?? [];

  const handleExtract = async () => {
    const sourceText = nodeData.prompt?.trim() || nodeData.outputText?.trim() || '';
    if (!sourceText || extracting) return;
    setExtracting(true);
    try {
      await extractEntities({ text: sourceText, createCharacterNodes: true });
    } finally {
      setExtracting(false);
    }
  };

  return (
    <NodeFrame
      id={id}
      nodeType="director"
      data={nodeData}
      selected={selected}
      wide
      eyebrowRight={shotCount > 0 ? (tx('{0} 镜', '{0} shots', [shotCount])) : undefined}
    >
      <textarea
        className="otv-node-clean-textarea nodrag nowheel"
        rows={3}
        value={nodeData.prompt ?? ''}
        onChange={(e) => updateNode(id, { prompt: e.target.value })}
        placeholder={
          tx('输入故事梗概或导演指令（如：拆解 3 个赛博雨夜分镜并自动生成下游画布）…', 'Enter director brief to decompose shots and auto-wire workflow…')
        }
      />

      <label className="nodrag" style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--od-space-6)', fontSize: 'var(--od-text-xs)', cursor: 'pointer' }}>
        <input
          type="checkbox"
          checked={nodeData.autoCreateWorkflow !== false}
          onChange={(e) => updateNode(id, { autoCreateWorkflow: e.target.checked })}
        />
        <span className="otv-muted">{tx('自动生成下游分镜节点流', 'Auto-create downstream DAG')}</span>
      </label>

      {entities.length > 0 && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
          {entities.slice(0, 6).map((ent) => (
            <span key={ent.id} className="otv-node-entity-tag" title={ent.description}>
              {ent.name}
            </span>
          ))}
        </div>
      )}

      <div className="otv-node-footer-actions nodrag">
        <Button
          type="button"
          variant="primary"
          size="sm"
          loading={isRunning}
          onClick={() => void runNode(id, { autoCreateWorkflow: nodeData.autoCreateWorkflow !== false })}
          style={{ flex: '1 1 0', height: 30, fontSize: 'var(--od-text-sm)' }}
        >
          {!isRunning && <Sparkles size={13} aria-hidden="true" />}
          <span>{tx('拆解分镜工作流', 'Build Workflow')}</span>
        </Button>

        <Button
          type="button"
          variant="secondary"
          size="sm"
          loading={extracting}
          disabled={!nodeData.prompt?.trim()}
          style={{ flex: '0 0 auto', height: 30, fontSize: 'var(--od-text-xs)' }}
          onClick={() => void handleExtract()}
          title={tx('提取角色三视图与场景设定', 'Extract characters & scenes')}
        >
          {!extracting && <Users size={12} aria-hidden="true" />}
          <span>{tx('提取角色', 'Entities')}</span>
        </Button>
      </div>
    </NodeFrame>
  );
};
