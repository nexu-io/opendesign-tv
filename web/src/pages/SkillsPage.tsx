import { useEffect } from 'react';
import { SkillsView } from '../components/home/SkillsView';
import { useAppStore } from '../store/useAppStore';

export function SkillsPage() {
  const refreshSkills = useAppStore((s) => s.refreshSkills);

  useEffect(() => {
    void refreshSkills();
  }, [refreshSkills]);

  return <SkillsView />;
}

export default SkillsPage;
