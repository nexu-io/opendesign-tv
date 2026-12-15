import React from 'react';
import type { NodeProps } from '@xyflow/react';
import { Image as ImageIcon } from 'lucide-react';
import type { CanvasNodeData } from '@shared/types';
import { api } from '@/api/client';
import { useAppStore } from '@/store/useAppStore';
import { formatShortModelName, getMediaNodeDimensions, openMediaLightbox } from '@/utils/nodeVisuals';
import { NodeFrame } from './NodeFrame';
import { tx } from '@/i18n/runtime';

export const ImageNode: React.FC<NodeProps> = ({ id, data, selected }) => {
  const nodeData = data as CanvasNodeData;
  const locale = useAppStore((s) => s.locale);
  const activeProjectId = useAppStore((s) => s.activeProjectId);
  const models = useAppStore((s) => s.models);
  const isZh = locale === 'zh-CN';

  const output = nodeData.outputAssets?.[0];
  const imgUrl = output
    ? api.getAssetFileUrl(activeProjectId, output)
    : '';

  const { width, cssAspect } = getMediaNodeDimensions(nodeData.aspectRatio);
  const modelShort = formatShortModelName(nodeData.model, models);
  const previewSubtitle = [modelShort, nodeData.aspectRatio, nodeData.resolution?.toUpperCase()]
    .filter(Boolean)
    .join(' · ');

  const preview = () => {
    openMediaLightbox({ kind: 'image', url: imgUrl, title: nodeData.label, subtitle: previewSubtitle });
  };

  return (
    <NodeFrame
      id={id}
      nodeType="image"
      data={nodeData}
      selected={selected}
      onPreview={imgUrl ? preview : undefined}
      mediaFrameless
      widthOverride={width}
    >
      {imgUrl ? (
        <div
          className="otv-media-stage"
          style={{ aspectRatio: output?.width && output?.height ? `${output.width} / ${output.height}` : cssAspect }}
          onDoubleClick={(e) => {
            e.stopPropagation();
            preview();
          }}
        >
          <img src={imgUrl} alt={nodeData.label} draggable={false} />
        </div>
      ) : (
        <div className="otv-media-empty" style={{ aspectRatio: cssAspect }}>
          <ImageIcon size={24} strokeWidth={1.5} className="otv-subtle" />
          <div className="otv-media-empty-prompt" data-has-prompt={!!nodeData.prompt}>
            {nodeData.prompt
              ? nodeData.prompt
              : tx('选中后在下方输入画面描述', 'Select and describe the frame below')}
          </div>
        </div>
      )}
    </NodeFrame>
  );
};
