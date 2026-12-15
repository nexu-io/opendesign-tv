import React from 'react';
import type { NodeProps } from '@xyflow/react';
import type { CanvasNodeData } from '@shared/types';
import { useAppStore } from '@/store/useAppStore';
import { NodeFrame } from './NodeFrame';
import { tx } from '@/i18n/runtime';

export const TextNode: React.FC<NodeProps> = ({ id, data, selected }) => {
  const nodeData = data as CanvasNodeData;
  const locale = useAppStore((s) => s.locale);
  const updateNode = useAppStore((s) => s.updateNode);
  const isZh = locale === 'zh-CN';

  const promptTrim = (nodeData.prompt ?? '').trim();
  const outputTrim = (nodeData.outputText ?? '').trim();
  const showOutput = Boolean(outputTrim && outputTrim !== promptTrim && !promptTrim.includes(outputTrim));

  return (
    <NodeFrame id={id} nodeType="text" data={nodeData} selected={selected} widthOverride={292}>
      <textarea
        className="otv-node-clean-textarea nodrag nowheel"
        rows={5}
        value={nodeData.prompt ?? ''}
        onChange={(e) => updateNode(id, { prompt: e.target.value })}
        placeholder={tx('输入故事梗概、角色设定或画面提示词…', 'Enter story premise, character bio, or prompt…')}
      />
      {showOutput && (
        <div className="otv-node-output-note nodrag nowheel">
          {nodeData.outputText}
        </div>
      )}
    </NodeFrame>
  );
};
