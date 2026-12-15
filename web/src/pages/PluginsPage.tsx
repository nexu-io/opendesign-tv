import { useEffect } from 'react';
import { PluginsView } from '../components/home/PluginsView';
import { useAppStore } from '../store/useAppStore';

export function PluginsPage() {
  const refreshAgents = useAppStore((s) => s.refreshAgents);
  const refreshMcpConfig = useAppStore((s) => s.refreshMcpConfig);
  const refreshSkills = useAppStore((s) => s.refreshSkills);

  useEffect(() => {
    void refreshAgents();
    void refreshMcpConfig();
    void refreshSkills();
  }, [refreshAgents, refreshMcpConfig, refreshSkills]);

  return <PluginsView />;
}

export default PluginsPage;
