import { useMemo, useRef, useState } from 'react';
import { isHostChromeMode } from '../../utils/hostChrome';
import {
  ArrowUp,
  Box,
  FileArchive,
  FolderOpen,
  Plus,
  SquarePen,
} from 'lucide-react';
import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { Dropdown, DropdownContent, DropdownItem, DropdownTrigger } from 'open-design-ui/dropdown';
import { useNavigate } from 'react-router';
import { isModelAvailable } from '@shared/model-capabilities';
import { buildWorkspacePath } from '../../router/paths';
import { useAgentTextModels, useAppStore, useI18n } from '../../store/useAppStore';
import { needsProviderSetupForAgent } from '../../utils/providerReadiness';
import { useProjectActions } from '../chrome/ProjectSwitcher';
import { SelectDropdown } from '../common/SelectDropdown';
import { FeaturedTemplateWall } from './FeaturedTemplateWall';

import { tx } from '@/i18n/runtime';
export function HomeView() {
  const t = useI18n();
  const navigate = useNavigate();
  const locale = useAppStore((s) => s.locale);
  const { busy, setCreating, openingCaseId, setOpeningCaseId, handleQuickNew } = useProjectActions();
  const localAgents = useAppStore((s) => s.localAgents);
  const accountStatus = useAppStore((s) => s.accountStatus);
  const providers = useAppStore((s) => s.providers);
  const bootstrapped = useAppStore((s) => s.bootstrapped);
  const createProject = useAppStore((s) => s.createProject);
  const importProjectZip = useAppStore((s) => s.importProjectZip);
  const openModal = useAppStore((s) => s.openModal);
  const pushToast = useAppStore((s) => s.pushToast);

  const [prompt, setPrompt] = useState('');
  const defaultAgent = useAppStore((s) => s.userSettings.defaultAgent?.agentId);
  const [agentChoice, setSelectedAgentId] = useState<string>();
  const selectedAgentId = localAgents.find(a => a.id === (agentChoice ?? defaultAgent) && a.installed)?.id ?? 'opentv-native';
  const [modelChoices, setModelChoices] = useState<Record<string, string>>({});
  const setSelectedModelId = (id: string) => setModelChoices(prev => ({ ...prev, [selectedAgentId]: id }));
  const { textModels, selectedModelId: defaultId } = useAgentTextModels(selectedAgentId);
  const selectedModelId = textModels.find(m => m.id === modelChoices[selectedAgentId] && isModelAvailable(m))?.id ?? defaultId;
  const modelOptions = useMemo(() => {
    const providerNames = new Map(providers.map(p => [p.id, p.name]));
    const agentName = localAgents.find(a => a.id === selectedAgentId)?.label;
    return textModels.map(m => {
      const available = isModelAvailable(m);
      // The Cloud catalog supplies a provider label in place of a price.
      const price = m.priceLabel === 'OpenDesign Cloud' ? undefined : m.priceLabel;
      const label = price ? `${m.displayName} (${price})` : m.displayName;
      return {
        value: m.id,
        shortLabel: m.displayName,
        provider: m.providerId ? providerNames.get(m.providerId) ?? m.providerId : agentName,
        disabled: !available,
        label: available ? label : `${label}${tx(' · 不可用', ' · Unavailable')}`,
      };
    });
  }, [textModels, providers, localAgents, selectedAgentId, locale]);
  const accountKey = accountStatus?.signedIn ? accountStatus.userId || 'cloud' : 'local';
  const noModels = tx('暂无可用模型，请在设置中检查模型配置。', 'No models available. Check model settings.');
  const zipInputRef = useRef<HTMLInputElement | null>(null);

  const handleComposerLaunch = async () => {
    const finalPrompt = prompt.trim();
    if (busy || !finalPrompt) return;
    if (needsProviderSetupForAgent(selectedAgentId, accountStatus, providers, bootstrapped)) {
      useAppStore.setState({
        modal: {
          kind: 'provider-setup',
          pendingAction: {
            kind: 'home-launch',
            prompt: finalPrompt,
            agentId: selectedAgentId,
            modelId: selectedModelId || undefined,
          },
        },
      });
      return;
    }
    if (!selectedModelId) return pushToast(noModels, 'warning');
    setCreating(true);
    try {
      const shortTitle = finalPrompt.replace(/\s+/g, ' ').slice(0, 18);
      const created = await createProject({
        name: shortTitle || (tx('AI 创作项目', 'AI Studio Project')),
        kind: 'short-drama',
        aspectRatio: '9:16',
        description: finalPrompt,
        initialPrompt: finalPrompt,
        launchAgent: true,
        agentId: selectedAgentId,
        modelId: selectedModelId,
      });
      setPrompt('');
      const cid = useAppStore.getState().activeCanvasId ?? created.activeCanvasId ?? created.canvases?.[0]?.id;
      void navigate(buildWorkspacePath(created.id, 'canvas', cid));
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Failed to launch project', 'error');
    } finally {
      setCreating(false);
    }
  };

  const handleZipChange = async (file: File | undefined) => {
    if (!file || busy) return;
    setCreating(true);
    try {
      const imported = await importProjectZip(file);
      pushToast(tx('项目包导入成功', 'Project imported'), 'success');
      const cid = useAppStore.getState().activeCanvasId ?? imported.activeCanvasId ?? imported.canvases?.[0]?.id;
      void navigate(buildWorkspacePath(imported.id, 'canvas', cid));
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Import failed', 'error');
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="otv-home-view" data-testid="home-view">
      <h1 className="otv-composer-title" id="home-composer-title">{t.home.composerTitle}</h1>
      <section className="otv-composer-card" aria-labelledby="home-composer-title">
        <textarea
          rows={2}
          aria-label={t.home.composerPlaceholder}
          placeholder={t.home.composerPlaceholder}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void handleComposerLaunch();
            }
          }}
          data-testid="home-composer-input"
        />
        <div className="otv-composer-controls">
          <div className="otv-composer-settings" role="group" aria-label={t.home.creationSettings}>
            <Dropdown>
              <DropdownTrigger render={
                <IconButton
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="rounded-full"
                  disabled={busy}
                  title={t.home.importLocalTitle}
                  aria-label={t.home.importLocalTitle}
                  data-testid="home-import-menu"
                  icon={<Plus size={20} strokeWidth={1.8} aria-hidden="true" />}
                />
              } />
              <DropdownContent placement="bottom-start" positionerClassName="otv-od-positioner">
                <DropdownItem data-testid="link-folder-btn" onClick={() => openModal('link-folder')}>
                  <FolderOpen size={15} aria-hidden="true" />{t.home.linkFolder}
                </DropdownItem>
                <DropdownItem data-testid="home-import-zip" onClick={() => zipInputRef.current?.click()}>
                  <FileArchive size={15} aria-hidden="true" />{t.home.importZip}
                </DropdownItem>
              </DropdownContent>
            </Dropdown>
            <input ref={zipInputRef} type="file" accept=".zip,.opentv.zip" hidden
              onChange={(e) => {
                void handleZipChange(e.currentTarget.files?.[0]);
                e.currentTarget.value = '';
              }}
            />
            <SelectDropdown
              size="sm"
              variant="ghost"
              value={selectedAgentId}
              onValueChange={setSelectedAgentId}
              ariaLabel="Agent"
              testId="home-agent"
              onOpen={() => void useAppStore.getState().refreshAgents()}
              options={[
                {
                  value: 'opentv-native',
                  label: tx('OpenTV 内置创作 Agent', 'OpenTV Built-in Agent'),
                  shortLabel: 'OpenTV Agent',
                },
                ...localAgents.filter(a => a.installed).map(a => ({
                  value: a.id, label: `${a.label} (${a.version ?? 'CLI'})`, shortLabel: a.label,
                })),
              ]}
            />
            <SelectDropdown
              size="sm"
              variant="ghost"
              icon={<Box size={15} aria-hidden="true" />}
              searchableModel={{ defaultId, historyKey: `opentv.home.models.v1:${accountKey}:${selectedAgentId}` }}
              value={selectedModelId}
              onValueChange={setSelectedModelId}
              ariaLabel={t.home.model}
              placeholder={noModels}
              disabled={!textModels.some(isModelAvailable)}
              testId="home-model"
              options={modelOptions}
            />
          </div>
          <IconButton type="button" variant="primary" size="sm" className="rounded-full"
            disabled={busy || !prompt.trim()} onClick={() => void handleComposerLaunch()}
            title={t.home.composerLaunch} aria-label={t.home.composerLaunch}
            icon={<ArrowUp size={17} strokeWidth={2.2} aria-hidden="true" />}
            data-testid="home-composer-launch"
          />
        </div>
      </section>

      {isHostChromeMode() && (
        <div className="otv-home-actions">
          <Button type="button" variant="secondary" size="sm" data-testid="new-canvas-card"
            disabled={busy} onClick={() => void handleQuickNew()} icon={<SquarePen size={15} aria-hidden="true" />}>
            {t.app.newProject}
          </Button>
        </div>
      )}

      <FeaturedTemplateWall busy={busy} openingCaseId={openingCaseId} onOpeningChange={setOpeningCaseId} />
    </div>
  );
}
