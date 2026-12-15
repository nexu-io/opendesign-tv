import { useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Download,
  Film,
  Package,
  ShieldCheck,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import { Button, buttonClasses, buttonSizes } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { Tabs, TabsIndicator, TabsList, TabsTrigger } from 'open-design-ui/tabs';
import type { AssetItem, AssetRef } from '@shared/types';
import { api } from '../../api/client';
import { useCanvasSaveStatus, useAppStore, useI18n, type ExportModalTab } from '../../store/useAppStore';
import { isPaidMultimodalPlan } from '../../utils/monetization';
import { AttributedOutboundLink } from '../common/AttributedOutboundLink';
import { SelectDropdown } from '../common/SelectDropdown';
import { exportPlan, exportSizes, fileStem } from './exportPlan';
import { tx } from '@/i18n/runtime';
import './export-modal.css';

function time(seconds: number) {
  return [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, '0')).join(':');
}

function Preview({ asset, url, zh }: { asset: AssetRef; url: string; zh: boolean }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <span>{tx('无法预览，请检查素材', 'Preview unavailable. Check the source.')}</span>;
  return asset.kind === 'image'
    ? <img src={url} alt={asset.name} onError={() => setFailed(true)} />
    : <video src={url} aria-label={asset.name} controls playsInline preload="metadata" onError={() => setFailed(true)} />;
}

export function ExportModal({ initialTab = 'video' }: { initialTab?: ExportModalTab }) {
  const t = useI18n();
  const zh = useAppStore(s => s.locale === 'zh-CN');
  const project = useAppStore(s => s.getActiveProject());
  const canvas = useAppStore(s => s.getActiveCanvas());
  const projectAssets = useAppStore(s => s.projectAssets);
  const refreshProjectAssets = useAppStore(s => s.refreshProjectAssets);
  const accountStatus = useAppStore(s => s.accountStatus);
  const stitchCanvas = useAppStore(s => s.stitchCanvas);
  const saveStatus = useCanvasSaveStatus();
  const projectSync = useAppStore(s => s.syncState);
  const sync = saveStatus === 'synced' ? projectSync : saveStatus;
  const close = useAppStore(s => s.closeModal);
  const [tab, setTab] = useState<ExportModalTab>(initialTab);
  const lastSyncedTabRef = useRef<ExportModalTab>(initialTab);
  const [name, setName] = useState(() => fileStem(project?.name ?? '').slice(0, 76));
  const [destination, setDestination] = useState('local');
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [result, setResult] = useState<AssetItem>();
  const [upgradeDismissed, setUpgradeDismissed] = useState(() => {
    try {
      return localStorage.getItem('opentv.firstExportUpgradeDismissed') === '1';
    } catch {
      return false;
    }
  });
  const showFirstExportUpgrade =
    Boolean(result) && !upgradeDismissed && !isPaidMultimodalPlan(accountStatus?.plan);
  const dismissFirstExportUpgrade = () => {
    setUpgradeDismissed(true);
    try {
      localStorage.setItem('opentv.firstExportUpgradeDismissed', '1');
    } catch {
      // ignore storage errors
    }
  };

  useEffect(() => {
    if (busy || initialTab === lastSyncedTabRef.current) return;
    lastSyncedTabRef.current = initialTab;
    setTab(initialTab);
  }, [initialTab, busy]);

  useEffect(() => {
    if (project?.id) {
      void refreshProjectAssets(project.id);
    }
  }, [project?.id, refreshProjectAssets]);

  // Disabling the focused button can move focus to the document. Keep Escape
  // from dismissing an in-flight export through the global workspace shortcut.
  useEffect(() => {
    if (!busy) return;
    const guard = (e: KeyboardEvent) => {
      if (e.key === 'Escape') e.stopPropagation();
    };
    window.addEventListener('keydown', guard, true);
    return () => window.removeEventListener('keydown', guard, true);
  }, [busy]);

  if (!project) return null;
  const { sources, stills, duration, missing, editors, audioCount } = exportPlan(canvas?.nodes ?? []);
  const current = Math.min(index, Math.max(0, sources.length - 1));
  const preview = result ?? sources[current];
  const ratio = project.aspectRatio === 'auto' ? '9:16' : project.aspectRatio;
  const aspectLabel = project.aspectRatio === 'auto' ? (tx('自适应', 'Auto')) : project.aspectRatio;
  const local = destination === 'local';
  const editor = editors.find(n => n.id === destination);
  const stem = fileStem(name);
  const file = stem ? stem + '.mp4' : '';
  const blocked = !canvas || !sources.length || sync !== 'synced' || (local ? !file : !editor);
  const url = (asset: AssetRef) => api.getAssetFileUrl(project.id, asset);
  const allAssets = projectAssets[project.id] ?? [];
  const videos = allAssets.filter(a => a.kind === 'video')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const finished = videos.filter(a => a.category === 'final' || a.role === 'final');
  const originals = videos.filter(a => a.category !== 'final' && a.role !== 'final');
  const canvasCount = project.canvases?.length ?? (canvas ? 1 : 0);
  const assetCount = allAssets.length;
  const bundleStem = fileStem(project.name) || project.id;
  const bundleFilename = `${bundleStem}.opentv.zip`;

  const handleExport = async () => {
    if (busy || blocked) return;
    setBusy(true);
    setFailed(false);
    try {
      // Keep server-generated unique paths. The editable name belongs to the download only.
      const asset = await stitchCanvas({
        aspectRatio: ratio, clipPaths: sources.map(a => a.relativePath), nodeId: editor?.id,
      });
      if (!asset) {
        setFailed(true);
        return;
      }
      setResult(asset);
      if (local) {
        const link = document.createElement('a');
        link.href = url(asset);
        link.download = file;
        link.click();
      }
    } finally {
      setBusy(false);
    }
  };

  const durationSec = result ? result.durationSec : duration;
  const modalTitle =
    tab === 'video' && result ? (tx('成片已导出', 'Export complete')) : t.modals.exportTitle;

  return (
    <div className="otv-modal-backdrop" data-testid="export-modal"
      onClick={e => { if (!busy && e.target === e.currentTarget) close(); }}
      onKeyDown={e => {
        e.stopPropagation();
        if (e.key === 'Escape' && !busy && !e.defaultPrevented && !e.nativeEvent.isComposing) close();
      }}>
      <div className="otv-modal otv-export" role="dialog" aria-modal="true" aria-labelledby="export-title">
        <div className="otv-modal-header">
          <h2 className="otv-modal-title" id="export-title">{modalTitle}</h2>
          <IconButton type="button" variant="ghost" size="xs" aria-label={t.app.close} disabled={busy}
            icon={<X size={16} aria-hidden="true" />} onClick={close} />
        </div>
        <div className="otv-modal-body">
          <div className="otv-export-tabs">
            <Tabs
              variant="pill"
              size="sm"
              value={tab}
              onValueChange={(value) => {
                if (busy) return;
                if (value === 'video' || value === 'bundle') setTab(value);
              }}
            >
              <TabsList aria-label={t.modals.exportTitle}>
                <TabsIndicator />
                <TabsTrigger
                  value="video"
                  disabled={busy}
                  icon={<Film size={13} aria-hidden="true" />}
                  data-testid="export-tab-video"
                >
                  {t.workspace.exportSettings}
                </TabsTrigger>
                <TabsTrigger
                  value="bundle"
                  disabled={busy}
                  icon={<Package size={13} aria-hidden="true" />}
                  data-testid="export-tab-bundle"
                >
                  {t.workspace.shareBundle}
                </TabsTrigger>
              </TabsList>
            </Tabs>
          </div>

          {tab === 'video' ? (
            <>
              <div className="otv-export-layout">
                <div className="otv-export-view">
                  <div className="otv-export-preview">
                    {preview ? <Preview key={preview.relativePath} asset={preview} url={url(preview)} zh={zh} /> :
                      <><Film size={24} aria-hidden="true" /><span>{tx('暂无可导出的画面', 'No footage yet')}</span></>}
                  </div>
                  {!result && sources.length > 0 && (
                    <div className="otv-export-strip">
                      <IconButton type="button" variant="ghost" size="xs" aria-label={tx('上一镜', 'Previous shot')}
                        disabled={current <= 0} icon={<ChevronLeft size={14} aria-hidden="true" />} onClick={() => setIndex(current - 1)} />
                      <span aria-live="polite">{tx('素材预览', 'Source preview')} · {current + 1} / {sources.length}</span>
                      <IconButton type="button" variant="ghost" size="xs" aria-label={tx('下一镜', 'Next shot')}
                        disabled={current + 1 >= sources.length} icon={<ChevronRight size={14} aria-hidden="true" />} onClick={() => setIndex(current + 1)} />
                    </div>
                  )}
                </div>
                <div className="otv-export-fields">
                  {result ? (
                    <>
                      <strong>{local ? file : result.name}</strong>
                      <span role="status">{local
                        ? (tx('已请求下载。若未开始，可重新下载。', 'Download requested. You can download again if needed.'))
                        : (tx('已更新画布节点「{0}」', 'Updated canvas node “{0}”', [editor?.data.label]))}</span>
                      <span className="otv-muted">MP4 · {result.width} × {result.height} · 24 fps</span>
                      <a className={buttonClasses('secondary', buttonSizes.sm)} data-odui-component="link-button"
                        data-testid="export-download" href={url(result)} download={local ? file : result.name}>
                        <Download size={14} aria-hidden="true" /> {tx('下载 MP4', 'Download MP4')}
                      </a>
                      {showFirstExportUpgrade && (
                        <div
                          className="otv-card otv-card-pad"
                          style={{
                            marginTop: 'var(--od-space-10)',
                            background: 'var(--otv-grad-banner)',
                            borderColor: 'var(--otv-accent)',
                            gap: 'var(--od-space-8)',
                          }}
                          data-testid="export-first-upgrade-card"
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-6)' }}>
                            <Sparkles size={14} style={{ color: 'var(--otv-cyan)', flexShrink: 0 }} aria-hidden="true" />
                            <strong style={{ fontSize: 'var(--od-text-sm)' }}>
                              {tx('首片已达成！批量做整集短剧更快', 'First cut ready! Scale up your series')}
                            </strong>
                          </div>
                          <span className="otv-muted" style={{ fontSize: 'var(--od-text-xs)' }}>
                            {tx('本地导出永久免费。升级 OpenDesign Plus 可免配密钥直连全套图/视/音模型，享更高并发队列。', 'Local export stays free forever. Upgrade to OpenDesign Plus for zero-key multimodal models and higher concurrency.')}
                          </span>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--od-space-6)' }}>
                            <AttributedOutboundLink
                              targetKind="billing_plan"
                              hookId="export_first_upgrade"
                              area="export_modal"
                              element="export_first_upgrade"
                              recommendedPlan="plus"
                              variant="primary"
                              size="sm"
                              icon={<ArrowUpRight size={12} aria-hidden="true" />}
                            >
                              <span>{tx('升级 Plus 解锁多模态', 'Upgrade to Plus')}</span>
                            </AttributedOutboundLink>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={dismissFirstExportUpgrade}
                            >
                              <span>{tx('不再提示', 'Dismiss')}</span>
                            </Button>
                          </div>
                        </div>
                      )}
                    </>
                  ) : (
                    <>
                      <div className="otv-export-row">
                        <span>{tx('导出位置', 'Destination')}</span>
                        <SelectDropdown value={destination} disabled={busy || !sources.length || !editors.length} onValueChange={setDestination}
                          ariaLabel={tx('导出位置', 'Destination')} testId="export-destination" options={[
                            { value: 'local', label: tx('本地下载', 'Local download') },
                            ...editors.map(n => ({ value: n.id, label: (tx('画布 · ', 'Canvas · ')) + n.data.label })),
                          ]} />
                      </div>
                      {local ? (
                        <label className="otv-export-row">
                          <span>{tx('文件名', 'File name')}</span>
                          <input className="otv-input" value={name} maxLength={76} disabled={busy || !sources.length}
                            autoFocus data-testid="export-filename" aria-invalid={!file} onChange={e => setName(e.target.value)} />
                        </label>
                      ) : <span className="otv-muted">{tx('将用新成片更新所选合成节点，原文件仍保留在项目中。', 'Updates the selected editor node. Previous files remain in the project.')}</span>}
                      <div className="otv-export-row"><span>{tx('格式', 'Format')}</span>MP4</div>
                      <div className="otv-export-row"><span>{tx('分辨率', 'Resolution')}</span>{exportSizes[ratio]} · {ratio}</div>
                      <div className="otv-export-row"><span>{tx('帧率', 'Frame rate')}</span>24 fps</div>
                      <div className="otv-export-row"><span>{tx('声音', 'Audio')}</span>
                        {audioCount ? (tx('混入 {0} 条音轨', 'Mix in {0} audio track{1}', [audioCount, audioCount === 1 ? '' : 's']))
                          : stills ? (tx('无声', 'Silent')) : (tx('保留原声', 'Source audio'))}
                      </div>
                    </>
                  )}
                </div>
              </div>
              {!result && <div className="otv-export-notice" role="status">
                {!sources.length ? (tx('返回画布，先给视频或图片节点添加素材。', 'Add video or image nodes with media to your canvas.'))
                  : sync === 'error' ? (tx('画布保存失败，请检查本地服务。', 'Save failed. Check the local service.'))
                  : sync === 'syncing' ? (tx('正在保存画布…', 'Saving canvas…'))
                  : failed ? (tx('导出失败，请检查素材和本地服务后重试。', 'Export failed. Check your files and local service, then retry.'))
                  : local && !file ? (tx('请输入文件名。', 'Enter a file name.'))
                  : stills ? (tx('当前仅使用图片，每张显示 3 秒。', 'Images only. Each image lasts 3 seconds.'))
                  : missing ? (tx('有 {0} 个视频节点缺少素材，仅导出现有片段。', '{0} video nodes have no media. Only available clips will be exported.', [missing]))
                  : null}
              </div>}
              {!busy && !result && (finished.length > 0 || originals.length > 0) && (
                <details className="otv-export-files">
                  <summary>{tx('历史成片与视频素材', 'Previous exports & source videos')}</summary>
                  {[finished, originals].map((group, i) => group.length > 0 && (
                    <div key={i}>
                      <strong>{i ? (tx('视频素材', 'Source videos')) : (tx('历史成片', 'Previous exports'))}</strong>
                      {group.map(a => <div className="otv-form-row" key={a.id}>
                        <span className="otv-tab-label">{a.name}</span>
                        <a href={url(a)} download={a.name} aria-label={`${tx('下载', 'Download')} ${a.name}`}>{tx('下载', 'Download')}</a>
                      </div>)}
                    </div>
                  ))}
                </details>
              )}
            </>
          ) : (
            <div className="otv-export-bundle" data-testid="export-bundle-panel">
              <div className="otv-export-bundle-card">
                <div className="otv-export-bundle-head">
                  <span className="otv-export-bundle-icon" aria-hidden="true">
                    <Package size={16} />
                  </span>
                  <strong className="otv-export-bundle-name" title={project.name}>{project.name}</strong>
                  <span className="otv-badge">.opentv.zip</span>
                </div>

                <div className="otv-export-bundle-meta">
                  <div className="otv-export-bundle-stat">
                    <span>{tx('画布', 'Canvases')}</span>
                    <strong>{canvasCount}</strong>
                  </div>
                  <div className="otv-export-bundle-stat">
                    <span>{tx('素材', 'Assets')}</span>
                    <strong>{assetCount}</strong>
                  </div>
                  <div className="otv-export-bundle-stat">
                    <span>{tx('画幅', 'Aspect ratio')}</span>
                    <strong>{aspectLabel}</strong>
                  </div>
                </div>
              </div>

              <div className="otv-export-bundle-notes">
                <p className="otv-export-bundle-note">
                  <ShieldCheck size={14} aria-hidden="true" />
                  <span>
                    {tx('打包全部画布、项目配置与媒体素材为单个 .opentv.zip 文件，自动移除本机路径。', 'Packages all canvases, project config, and media assets into one .opentv.zip file. Local paths are automatically stripped.')}
                  </span>
                </p>
                <p className="otv-export-bundle-note">
                  <Upload size={14} aria-hidden="true" />
                  <span>
                    {tx('接收方导入方式：创作 → + → 导入项目包 (.opentv.zip)，或前往 项目 → 导入项目包 (.opentv.zip)。', 'How to open: Create → + → Import Bundle (.opentv.zip), or Projects → Import Bundle (.opentv.zip).')}
                  </span>
                </p>
              </div>

              {sync !== 'synced' && (
                <div className="otv-export-notice" role="status">
                  {sync === 'error'
                    ? (tx('画布保存失败，请检查本地服务。', 'Save failed. Check the local service.'))
                    : (tx('正在保存画布，稍候即可打包最新内容…', 'Saving canvas…'))}
                </div>
              )}
            </div>
          )}
        </div>
        <div className="otv-modal-footer">
          {tab === 'video' ? (
            <>
              <span className="otv-muted">
                {durationSec ? `${tx('时长', 'Duration')}${result ? ' ' : tx('约 ', ' ~ ')}${time(Math.round(durationSec))}` : null}
                {result?.sizeBytes ? ` · ${(result.sizeBytes / 1048576).toFixed(1)} MB` : null}
              </span>
              {result ? (
                <Button type="button" variant="primary" size="sm" onClick={close}>{tx('完成', 'Done')}</Button>
              ) : (
                <>
                  <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={close}>
                    {sources.length ? (tx('取消', 'Cancel')) : (tx('返回画布', 'Back to canvas'))}
                  </Button>
                  <Button type="button" variant="primary" size="sm" data-testid="export-confirm"
                    disabled={busy || blocked} loading={busy} onClick={handleExport}>
                    {busy ? (tx('正在导出…', 'Exporting…')) : failed ? (tx('重试', 'Retry')) : (tx('导出', 'Export'))}
                  </Button>
                </>
              )}
            </>
          ) : (
            <>
              <span className="otv-muted otv-export-bundle-filename" title={bundleFilename}>
                {bundleFilename}
              </span>
              <Button type="button" variant="secondary" size="sm" onClick={close}>
                {t.app.close}
              </Button>
              {sync === 'synced' ? (
                <a
                  className={buttonClasses('primary', buttonSizes.sm)}
                  data-odui-component="link-button"
                  data-testid="export-bundle-download"
                  href={api.getExportProjectUrl(project.id)}
                  download={bundleFilename}
                >
                  <Download size={14} aria-hidden="true" />
                  <span>{tx('下载项目包 (.opentv.zip)', 'Download .opentv.zip')}</span>
                </a>
              ) : (
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  disabled
                  data-testid="export-bundle-download"
                >
                  <Download size={14} aria-hidden="true" />
                  <span>{tx('下载项目包 (.opentv.zip)', 'Download .opentv.zip')}</span>
                </Button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
