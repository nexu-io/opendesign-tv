import { useState } from 'react';
import { ChevronDown, Clapperboard, FilePenLine, Image, SlidersHorizontal, X } from 'lucide-react';
import { Button } from 'open-design-ui/button';
import { Dropdown, DropdownContent, DropdownItem, DropdownTrigger } from 'open-design-ui/dropdown';
import { IconButton } from 'open-design-ui/icon-button';
import type { CanvasNode } from '@shared/types';
import { useAppStore } from '../../store/useAppStore';
import { focusCanvasNode } from '../drawers/NodeListDrawer';
import { tx } from '@/i18n/runtime';
import './template-quick-edit.css';

export function TemplateQuickEdit() {
  const [dismissed, setDismissed] = useState(false);
  const locale = useAppStore((s) => s.locale);
  const zh = locale === 'zh-CN';
  const nodes = useAppStore(s => s.getActiveCanvas()?.nodes);
  const selected = useAppStore(s => s.selectedNodeId);
  const select = useAppStore(s => s.selectNode);
  if (dismissed || !nodes?.length) return null;

  const groups = [
    { type: 'script', label: tx('修改故事', 'Story'), Icon: FilePenLine },
    { type: 'image', label: tx('角色与画面', 'Visuals'), Icon: Image },
    { type: 'video', label: tx('调整运镜', 'Motion'), Icon: Clapperboard },
  ].map(group => ({ ...group, targets: nodes.filter(n => n.type === group.type) }))
    .filter(group => group.targets.length);
  if (!groups.length) return null;

  function edit(node: CanvasNode) {
    select(node.id);
    focusCanvasNode(node.id);
  }

  return (
    <div className="otv-quick-edit" role="group" aria-label={tx('赛博长安快速修改', 'Quick edit Cyber Chang\'an')}
      data-testid="template-quick-edit">
      <span className="otv-quick-edit-title">
        <SlidersHorizontal size={14} aria-hidden="true" />
        {tx('快速修改', 'Quick edit')}
      </span>
      {groups.map(({ type, label, targets, Icon }) => {
        const active = targets.some(n => n.id === selected);
        const trigger = (
          <Button type="button" variant={active ? 'secondary' : 'ghost'} size="xs"
            data-testid={`quick-edit-${type}`} icon={<Icon size={14} aria-hidden="true" />}
            onClick={targets.length === 1 ? () => edit(targets[0]) : undefined}>
            {label}
            {targets.length > 1 && <ChevronDown size={12} aria-hidden="true" />}
          </Button>
        );
        if (targets.length === 1) return <span key={type}>{trigger}</span>;
        return (
          <Dropdown key={type}>
            <DropdownTrigger render={trigger} />
            <DropdownContent placement="bottom-start" sideOffset={8}
              positionerClassName="otv-od-positioner" className="otv-select-menu">
              {targets.map(node => (
                <DropdownItem key={node.id} onClick={() => edit(node)}
                  className="otv-select-option" data-selected={node.id === selected || undefined}
                  data-testid={`quick-target-${node.id}`}>
                  {node.data.label}
                </DropdownItem>
              ))}
            </DropdownContent>
          </Dropdown>
        );
      })}
      <IconButton type="button" variant="ghost" size="xs" icon={<X size={14} aria-hidden="true" />}
        aria-label={tx('关闭快速修改', 'Dismiss quick edit')} data-testid="dismiss-quick-edit"
        onClick={() => setDismissed(true)} />
    </div>
  );
}
