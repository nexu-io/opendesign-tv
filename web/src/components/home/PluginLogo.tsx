import feishuLogo from '../../assets/plugins/feishu.svg';
import folderSyncLogo from '../../assets/plugins/folder-sync.svg';
import markdownLogo from '../../assets/plugins/markdown.svg';

const PLUGIN_LOGO_MAP: Record<string, string> = {
  'feishu-doc-importer': feishuLogo,
  'web-markdown-importer': markdownLogo,
  'local-folder-sync': folderSyncLogo,
};

export interface PluginLogoProps {
  pluginId: string;
  size?: number;
  className?: string;
}

export function PluginLogo({ pluginId, size = 24, className }: PluginLogoProps) {
  const src = PLUGIN_LOGO_MAP[pluginId] ?? markdownLogo;
  return (
    <img
      src={src}
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      draggable={false}
      className={className ? `otv-plugin-logo ${className}` : 'otv-plugin-logo'}
      data-testid={`plugin-logo-${pluginId}`}
    />
  );
}
