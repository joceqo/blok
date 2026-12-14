import { parse as parseYaml } from 'yaml';
import type { BlockTool } from '../../types';
import { nativeBridge } from './native-runtime';
import { shellText } from './shell-i18n';

export type SkillFile = { paths: string[]; markdown: string };
type SkillSource = { url: string; evidence: 'install-lock' | 'frontmatter' };
export type Skill = { id: string; description: string; agents: string[]; variants: number; source?: SkillSource };
export type SkillInventory = { skills: Skill[]; files: Map<string, SkillFile[]> };
type LocalSkillFile = { id: string; path: string; agents: string[]; markdown: string; source?: SkillSource };

function description(markdown: string): string {
  const frontmatter = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/)?.[1];
  if (!frontmatter) return '';
  try {
    const value: unknown = parseYaml(frontmatter)?.description;
    return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  } catch { return ''; }
}

function groupLocalSkills(records: LocalSkillFile[]): SkillInventory {
  const grouped = new Map<string, { description: string; agents: Set<string>; variants: Map<string, SkillFile>; source?: SkillSource }>();
  for (const { id, path, agents, markdown, source } of records) {
    const skill = grouped.get(id) ?? { description: '', agents: new Set<string>(), variants: new Map<string, SkillFile>() };
    skill.description ||= description(markdown);
    if (source && (!skill.source || (skill.source.evidence === 'frontmatter' && source.evidence === 'install-lock'))) {
      skill.source = source;
    }
    for (const agent of agents) skill.agents.add(agent);
    const variant = skill.variants.get(markdown) ?? { markdown, paths: [] };
    variant.paths.push(path);
    skill.variants.set(markdown, variant);
    grouped.set(id, skill);
  }
  const entries = [...grouped].sort(([left], [right]) => left.localeCompare(right));
  return {
    skills: entries.map(([id, skill]) => ({
      id, description: skill.description, agents: [...skill.agents], variants: skill.variants.size, source: skill.source,
    })),
    files: new Map(entries.map(([id, skill]) => [id, [...skill.variants.values()]])),
  };
}

function previewMetadata(): Skill[] {
  if (!import.meta.env.DEV || !import.meta.env.VITE_BLOK_SKILLS_PREVIEW) return [];
  try {
    const inventory: unknown = JSON.parse(import.meta.env.VITE_BLOK_SKILLS_PREVIEW);
    return Array.isArray(inventory) ? inventory : [];
  } catch { return []; }
}

export async function readSkillInventory(signal: AbortSignal): Promise<SkillInventory> {
  const native = nativeBridge();
  if (native) return groupLocalSkills(await native.invoke('list_local_skill_files') as LocalSkillFile[]);
  const skills = previewMetadata();
  if (!skills.length) return { skills, files: new Map() };
  const response = await fetch('/__blok-local-skill', { signal });
  const sources = response.ok ? await response.json() as Record<string, SkillFile[]> : {};
  return { skills, files: new Map(Object.entries(sources)) };
}

export function selectedSkillPrompts(inventory: SkillInventory, selection: ReadonlySet<string>) {
  return inventory.skills.filter(skill => selection.has(skill.id)).flatMap(skill => {
    const variants = inventory.files.get(skill.id) ?? [];
    return variants.map((file, index) => ({
      id: `local-skill:${encodeURIComponent(file.paths[0])}`,
      label: variants.length === 1 ? `${skill.id} · ${shellText('local')}`
        : `${skill.id} · ${shellText('variante {index}', {index: index + 1})}`,
      prompt: [
        'Use the following explicitly selected skill as guidance for this reply. Follow the request and only use tools already available in this chat. Return the result in chat.',
        file.markdown.replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, '').trim(),
      ].join('\n\n'),
    }));
  });
}

export class SkillFileLocation implements BlockTool {
  static readonly isReadOnlySupported = true;
  static readonly acceptsChildren = false;
  static readonly sanitize = { path: 'plaintext' } as const;

  private readonly path: string;

  constructor({ data }: { data: { path?: string } }) {
    this.path = data.path ?? '';
  }

  render(): HTMLElement {
    const root = document.createElement('div');
    root.className = 'library-skill-file';
    const path = document.createElement('code');
    path.textContent = this.path;
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('data-blok-button', 'outline');
    button.setAttribute('title', this.path);
    const bridge = nativeBridge();
    button.textContent = bridge ? shellText('Ouvrir dans l’éditeur') : shellText('Copier le chemin');
    const status = document.createElement('span');
    status.setAttribute('role', 'status');
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        if (bridge) await bridge.invoke('open_local_skill_file', { path: this.path });
        else await navigator.clipboard.writeText(this.path);
        status.textContent = bridge ? shellText('Ouvert dans l’éditeur') : shellText('Chemin copié');
      } catch {
        status.textContent = bridge ? shellText('Impossible d’ouvrir ce fichier.') : shellText('Impossible de copier le chemin.');
      } finally {
        button.disabled = false;
      }
    });
    if (this.path) root.append(path, button, status);
    return root;
  }

  save() { return { path: this.path }; }
}
