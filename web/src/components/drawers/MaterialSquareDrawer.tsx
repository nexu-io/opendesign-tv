import React, { useMemo, useState } from 'react';
import { Plus, Trash2, UserPlus, X } from 'lucide-react';
import { Button } from 'open-design-ui/button';
import { cn } from 'open-design-ui/cn';
import { IconButton } from 'open-design-ui/icon-button';
import { Tabs, TabsIndicator, TabsList, TabsTrigger } from 'open-design-ui/tabs';
import { MATERIAL_CATEGORY_TABS, OFFICIAL_MATERIAL_PRESETS } from '@shared/material-presets';
import type { MaterialCategory, MaterialPreset, NodeStylePresets } from '@shared/types';
import { useAppStore } from '@/store/useAppStore';
import { tx, txLabel } from '@/i18n/runtime';

export const MaterialSquareDrawer: React.FC = () => {
  const locale = useAppStore((s) => s.locale);
  const userPresets = useAppStore((s) => s.userPresets);
  const selectedNodeId = useAppStore((s) => s.selectedNodeId);
  const canvas = useAppStore((s) => s.getActiveCanvas());
  const addNode = useAppStore((s) => s.addNode);
  const updateNode = useAppStore((s) => s.updateNode);
  const addUserPreset = useAppStore((s) => s.addUserPreset);
  const deleteUserPreset = useAppStore((s) => s.deleteUserPreset);
  const setActiveDrawer = useAppStore((s) => s.setActiveDrawer);
  const pushToast = useAppStore((s) => s.pushToast);

  const [category, setCategory] = useState<MaterialCategory>('character');
  const [sourceFilter, setSourceFilter] = useState<'official' | 'user'>('official');
  const [creatingChar, setCreatingChar] = useState(false);

  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newAppearance, setNewAppearance] = useState('');
  const [newWardrobe, setNewWardrobe] = useState('');
  const [newVoice, setNewVoice] = useState('');

  const isZh = locale === 'zh-CN';
  const selectedNode = canvas?.nodes.find((n) => n.id === selectedNodeId);

  const presets = useMemo(() => {
    const base = sourceFilter === 'official' ? OFFICIAL_MATERIAL_PRESETS : userPresets;
    return base.filter((p) => p.category === category);
  }, [sourceFilter, userPresets, category]);

  const applyPreset = (preset: MaterialPreset) => {
    if (selectedNode) {
      const currentPresets: NodeStylePresets = { ...(selectedNode.data.presets ?? {}) };
      if (preset.category === 'style') currentPresets.styleId = preset.id;
      else if (preset.category === 'palette') currentPresets.paletteId = preset.id;
      else if (preset.category === 'composition') currentPresets.compositionId = preset.id;
      else if (preset.category === 'rhythm') currentPresets.rhythmId = preset.id;
      else if (preset.category === 'camera') currentPresets.cameraId = preset.id;
      else if (preset.category === 'character') {
        const ids = currentPresets.characterIds ?? [];
        if (!ids.includes(preset.id)) currentPresets.characterIds = [...ids, preset.id];
      }

      const prevPrompt = (selectedNode.data.prompt ?? '').trim();
      const nextPrompt = prevPrompt
        ? prevPrompt.includes(preset.promptSnippet)
          ? prevPrompt
          : `${prevPrompt}, ${preset.promptSnippet}`
        : preset.promptSnippet;

      updateNode(selectedNode.id, {
        presets: currentPresets,
        prompt: nextPrompt,
        ...(preset.aspectHint ? { aspectRatio: preset.aspectHint } : {}),
      });
      pushToast(
        tx('已将「{2}」应用到 {1}', 'Applied "{0}" to {1}', [txLabel(preset), selectedNode.data.label, preset.name]),
        'success',
      );
      return;
    }

    const targetType = preset.category === 'character' ? 'image' : 'text';
    addNode(targetType, {
      data: {
        label: preset.category === 'character' ? `${tx('角色', 'Character')}: ${preset.name}` : preset.name,
        prompt: preset.promptSnippet,
        aspectRatio: preset.aspectHint ?? '9:16',
        presets: {
          ...(preset.category === 'character' ? { characterIds: [preset.id] } : {}),
          ...(preset.category === 'style' ? { styleId: preset.id } : {}),
          ...(preset.category === 'palette' ? { paletteId: preset.id } : {}),
          ...(preset.category === 'composition' ? { compositionId: preset.id } : {}),
          ...(preset.category === 'rhythm' ? { rhythmId: preset.id } : {}),
          ...(preset.category === 'camera' ? { cameraId: preset.id } : {}),
        },
      },
    });
    pushToast(
      tx('已在画布创建「{1}」参考节点', 'Created reference node for "{0}"', [txLabel(preset), preset.name]),
      'success',
    );
  };

  const handleCreatePreset = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    const promptSnippet = [newAppearance.trim(), newWardrobe.trim(), newDesc.trim()].filter(Boolean).join(', ');
    addUserPreset({
      category,
      name: newName.trim(),
      nameEn: newName.trim(),
      description: newDesc.trim() || (tx('自定义创作预设', 'Custom creative preset')),
      promptSnippet: promptSnippet || newName.trim(),
      tags: [tx('我的预设', 'Custom')],
      aspectHint: '9:16',
      ...(category === 'character'
        ? {
            characterSheet: {
              appearance: newAppearance.trim() || newName.trim(),
              wardrobe: newWardrobe.trim() || 'Default outfit',
              voiceStyle: newVoice.trim() || undefined,
            },
          }
        : {}),
    });
    setNewName('');
    setNewDesc('');
    setNewAppearance('');
    setNewWardrobe('');
    setNewVoice('');
    setCreatingChar(false);
    setSourceFilter('user');
    pushToast(tx('已保存到我的预设', 'Saved to My Presets'), 'success');
  };

  return (
    <aside className="otv-drawer" aria-label={tx('素材广场', 'Material Square')}>
      <div className="otv-drawer-header">
        <h3 className="otv-drawer-title">{tx('素材广场', 'Material Square')}</h3>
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
        <div className="otv-chip-rail">
          {MATERIAL_CATEGORY_TABS.map((tab) => (
            <Button
              key={tab.id}
              type="button"
              variant="plain"
              className={cn('otv-chip', category === tab.id && 'active')}
              onClick={() => setCategory(tab.id)}
            >
              {tx(tab.label, tab.labelEn)}
            </Button>
          ))}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <Tabs
            variant="pill"
            size="sm"
            value={sourceFilter}
            onValueChange={(value) => setSourceFilter(value as 'user' | 'official')}
            style={{ flex: '1 1 auto' }}
          >
            <TabsList className="w-full" aria-label={tx('预设来源', 'Preset source')}>
              <TabsIndicator />
              <TabsTrigger value="user" className="flex-1">
                {tx('我的', 'Mine')} ({userPresets.filter((p) => p.category === category).length})
              </TabsTrigger>
              <TabsTrigger value="official" className="flex-1">
                {tx('官方预设', 'Official')}
              </TabsTrigger>
            </TabsList>
          </Tabs>

          <Button
            type="button"
            variant="primary"
            size="sm"
            icon={category === 'character' ? <UserPlus size={13} aria-hidden="true" /> : <Plus size={13} aria-hidden="true" />}
            onClick={() => setCreatingChar((v) => !v)}
          >
            <span>{category === 'character' ? (tx('创建角色', 'New Role')) : tx('新建', 'New')}</span>
          </Button>
        </div>

        {creatingChar && (
          <form
            onSubmit={handleCreatePreset}
            className="otv-card otv-card-pad"
            style={{ background: 'var(--otv-inset)', gap: 8 }}
          >
            <div style={{ fontSize: 12, fontWeight: 600 }}>
              {category === 'character'
                ? tx('新建角色设定卡', 'Create Character Sheet')
                : tx('新建自定义预设', 'Create Custom Preset')}
            </div>
            <input
              className="otv-input"
              placeholder={tx('名称（如：沈清 · 赛博剑客）', 'Preset name')}
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              required
            />
            {category === 'character' && (
              <>
                <input
                  className="otv-input"
                  placeholder={tx('外貌特征（英文/中文提示词）', 'Appearance prompt')}
                  value={newAppearance}
                  onChange={(e) => setNewAppearance(e.target.value)}
                />
                <input
                  className="otv-input"
                  placeholder={tx('服装道具（如：玄黑金纹风衣）', 'Wardrobe details')}
                  value={newWardrobe}
                  onChange={(e) => setNewWardrobe(e.target.value)}
                />
                <input
                  className="otv-input"
                  placeholder={tx('音色风格（可选）', 'Voice style (optional)')}
                  value={newVoice}
                  onChange={(e) => setNewVoice(e.target.value)}
                />
              </>
            )}
            <textarea
              className="otv-textarea"
              rows={2}
              placeholder={tx('描述与补充提示词...', 'Description & prompt snippet...')}
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
              <Button type="button" variant="ghost" size="xs" onClick={() => setCreatingChar(false)}>
                {tx('取消', 'Cancel')}
              </Button>
              <Button type="submit" variant="primary" size="xs">
                {tx('保存', 'Save')}
              </Button>
            </div>
          </form>
        )}

        <div className="otv-subtle" style={{ fontSize: 11 }}>
          {selectedNode
            ? tx('点击卡片将直接应用到当前选中节点：{0}', 'Click any card to apply to selected node: {0}', [selectedNode.data.label])
            : tx('未选中节点时，点击卡片将在画布新建参考节点', 'No node selected: clicking a card creates a new reference node')}
        </div>

        {presets.length === 0 ? (
          <div className="otv-muted" style={{ fontSize: 12, padding: '18px 8px', textAlign: 'center' }}>
            {tx('该分类暂无自定义预设，点击上方按钮创建一个。', 'No custom presets here yet.')}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {presets.map((preset) => (
              <div key={preset.id} className="otv-preset-card" onClick={() => applyPreset(preset)}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ fontSize: 12.5, fontWeight: 600 }}>
                    {txLabel(preset)}
                  </span>
                  {preset.source === 'user' && (
                    <IconButton
                      type="button"
                      variant="ghost"
                      size="xs"
                      aria-label={tx('删除预设', 'Delete preset')}
                      icon={<Trash2 size={12} aria-hidden="true" />}
                      onClick={(e) => {
                        e.stopPropagation();
                        deleteUserPreset(preset.id);
                      }}
                    />
                  )}
                </div>

                {preset.swatchColors && preset.swatchColors.length > 0 && (
                  <div className="otv-swatch-row">
                    {preset.swatchColors.map((hex) => (
                      <span key={hex} className="otv-swatch-bar" style={{ backgroundColor: hex }} />
                    ))}
                  </div>
                )}

                <div className="otv-muted" style={{ fontSize: 11.5, lineHeight: 1.45 }}>
                  {preset.description}
                </div>

                {preset.characterSheet && (
                  <div className="otv-subtle" style={{ fontSize: 11 }}>
                    {preset.characterSheet.wardrobe}
                    {preset.characterSheet.voiceStyle ? ` · ${preset.characterSheet.voiceStyle}` : ''}
                  </div>
                )}

                <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                  {preset.tags.map((tag) => (
                    <span key={tag} className="otv-badge">
                      {tag}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </aside>
  );
};
