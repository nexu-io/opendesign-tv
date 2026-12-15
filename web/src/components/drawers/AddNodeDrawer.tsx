import React from 'react';
import { Box, Clapperboard, FileText, Film, Image as ImageIcon, Music, Plus, Scissors, Sparkles, X } from 'lucide-react';
import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import type { NodeType } from '@shared/types';
import { useAppStore } from '@/store/useAppStore';
import { tx } from '@/i18n/runtime';

interface NodeMenuItem {
  type: NodeType;
  labelZh: string;
  labelEn: string;
  descZh: string;
  descEn: string;
  isNew?: boolean;
  icon: React.ReactNode;
}

export const LIBTV_NODE_MENU: NodeMenuItem[] = [
  {
    type: 'text',
    labelZh: '文本',
    labelEn: 'Text',
    descZh: '故事大纲、角色设定或提示词模板',
    descEn: 'Story premise, character bio or prompt',
    icon: <FileText size={16} />,
  },
  {
    type: 'script',
    labelZh: '脚本',
    labelEn: 'Script',
    descZh: '结构化分镜脚本（镜头/台词/时长）',
    descEn: 'Structured shotlist with camera & dialogue',
    isNew: true,
    icon: <Clapperboard size={16} />,
  },
  {
    type: 'image',
    labelZh: '图片',
    labelEn: 'Image',
    descZh: '文生图 / 图生图 / 关键帧与漫剧分格',
    descEn: 'Text-to-image, edit & keyframes',
    icon: <ImageIcon size={16} />,
  },
  {
    type: 'video',
    labelZh: '视频',
    labelEn: 'Video',
    descZh: '首帧/首尾帧/参考图生视频 (H3 / HappyWan)',
    descEn: 'I2V, first/last frame, ref2v ($0.015/s)',
    icon: <Film size={16} />,
  },
  {
    type: 'director',
    labelZh: '导演台',
    labelEn: 'AI Director',
    descZh: 'LLM 一键拆解分镜并自动搭建节点流',
    descEn: 'Break script into shots & auto-wire DAG',
    isNew: true,
    icon: <Sparkles size={16} />,
  },
  {
    type: 'editor',
    labelZh: '剪辑器',
    labelEn: 'Editor',
    descZh: 'FFmpeg 多片段裁剪拼接与音画混流导出',
    descEn: 'FFmpeg clip stitching & MP4 export',
    icon: <Scissors size={16} />,
  },
  {
    type: 'stage3d',
    labelZh: '3D 虚拟片场',
    labelEn: '3D Director Stage',
    descZh: 'Sculta 白模 + 人物站位 + 多机位/首尾帧运镜直连分镜',
    descEn: 'Interactive 3D set, actor blocking & multi-cam shots',
    isNew: true,
    icon: <Box size={16} />,
  },
  {
    type: 'audio',
    labelZh: '音频',
    labelEn: 'Audio',
    descZh: '角色配音 TTS、音效 SFX 与背景音乐 BGM',
    descEn: 'Voiceover TTS, SFX & BGM generation',
    icon: <Music size={16} />,
  },
];

export const AddNodeDrawer: React.FC = () => {
  const locale = useAppStore((s) => s.locale);
  const addNode = useAppStore((s) => s.addNode);
  const setActiveDrawer = useAppStore((s) => s.setActiveDrawer);
  const isZh = locale === 'zh-CN';

  const handleAdd = (type: NodeType) => {
    window.dispatchEvent(new CustomEvent('opentv:add-node-center', { detail: { nodeType: type } }));
    // Also fallback if CanvasWorkspace isn't mounted yet
    if (document.querySelector('.otv-flow-wrap') === null) {
      addNode(type);
    }
  };

  return (
    <aside className="otv-drawer" aria-label={tx('添加节点', 'Add Node')}>
      <div className="otv-drawer-header">
        <h3 className="otv-drawer-title">{tx('添加节点', 'Add Node')}</h3>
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
        <div className="otv-subtle" style={{ fontSize: 11.5 }}>
          {tx('点击任意节点立即添加到画布中心，或双击画布空白处快速创建。', 'Click to place at canvas center, or double-click canvas.')}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {LIBTV_NODE_MENU.map((item) => (
            <Button
              key={item.type}
              type="button"
              variant="plain"
              className="otv-menu-node-item"
              onClick={() => handleAdd(item.type)}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                <span className="otv-menu-node-icon">{item.icon}</span>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span style={{ fontSize: 13, fontWeight: 600 }}>
                      {tx(item.labelZh, item.labelEn)}
                    </span>
                    {item.isNew && (
                      <span className="otv-badge otv-badge-accent" style={{ height: 18, fontSize: 10, padding: '0 6px' }}>
                        NEW
                      </span>
                    )}
                  </div>
                  <span className="otv-muted" style={{ fontSize: 11.5 }}>
                    {tx(item.descZh, item.descEn)}
                  </span>
                </div>
              </div>
              <Plus size={14} className="otv-subtle" style={{ flexShrink: 0 }} aria-hidden="true" />
            </Button>
          ))}
        </div>
      </div>
    </aside>
  );
};
