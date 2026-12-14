export const localSkillModeKey = 'blok:library:local-skill-mode';
export type LocalSkillMode = 'selected' | 'all' | 'paused';

export const skillSelectionKey = (workspace?: string): string => `blok:library:skills:v1:${workspace ?? 'local'}`;

export function readSkillSelection(key: string): Set<string> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    if (Array.isArray(saved)) return new Set(saved.filter(id => typeof id === 'string'));
  } catch { /* Session only. */ }
  return new Set();
}

export function readLocalSkillMode(): LocalSkillMode {
  try {
    const saved = localStorage.getItem(localSkillModeKey);
    if (saved === 'all' || saved === 'paused') return saved;
  } catch { /* Session only. */ }
  return 'selected';
}
