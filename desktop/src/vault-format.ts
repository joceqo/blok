/**
 * Le fichier d'une page dans un coffre git.
 *
 * Mesuré avant d'être décidé : passés en Markdown puis relus, 17 des 26 types
 * de blocs ne revenaient pas — databases, quiz, médias, onglets, équations —
 * et un document de 26 blocs rentrait en 14 paragraphes. Un coffre en Markdown
 * nu perdrait donc les deux tiers de ce que Blok sait écrire.
 *
 * D'où un fichier à deux voix : la prose s'écrit en Markdown, pour qu'un diff
 * git se lise ; tout ce que le Markdown ne sait pas dire part entier, en JSON,
 * dans une clôture ```blok. Le choix se fait bloc par bloc et non par type —
 * un paragraphe qui porte des enfants, une image alignée à droite, et le
 * Markdown ne suffit plus.
 */
import type { OutputBlockData } from '../../types';

export interface VaultPage {
  id: string;
  title: string;
  blocks: OutputBlockData[];
}

const FENCE = '```blok';

/**
 * Les types que la mesure a vus revenir intacts d'un aller-retour Markdown.
 * Tout le reste part en JSON : la liste est une permission, pas une supposition.
 */
const PROSE = new Set(['paragraph', 'header', 'list', 'quote', 'code', 'divider', 'table']);

/** Ce qu'un bloc en prose peut porter sans que le Markdown n'en perde. */
const PROSE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  paragraph: ['text'],
  header: ['text', 'level'],
  list: ['style', 'items'],
  quote: ['text', 'caption'],
  code: ['code', 'language'],
  divider: [],
  table: ['withHeadings', 'content'],
};

/**
 * Ce bloc revient-il identique s'il passe par du Markdown ?
 *
 * Un type de confiance ne suffit pas : des enfants à tenir, un alignement, une
 * couleur, et le Markdown rendrait autre chose que ce qu'on lui a donné.
 */
export function isFaithfulInMarkdown(block: OutputBlockData): boolean {
  if (!PROSE.has(block.type)) return false;
  // La hierarchie se tient par les identifiants, que le Markdown ne porte pas.
  // Ce sont `content` et `parent` dans le document enregistre — pas les
  // `contentIds`/`parentId` du runtime, qui n'arrivent jamais jusqu'ici.
  if (block.content !== undefined || block.parent !== undefined) return false;
  // Un reglage de bloc, une indentation : le Markdown ne sait pas les dire.
  if (block.tunes !== undefined || block.indent !== undefined) return false;
  const allowed = PROSE_FIELDS[block.type] ?? [];
  return Object.keys(block.data ?? {}).every((field) => allowed.includes(field));
}

function escapeYaml(value: string): string {
  return /[:#\n"']/.test(value) ? JSON.stringify(value) : value;
}

function readYamlValue(raw: string): string {
  const value = raw.trim();
  if (!value.startsWith('"')) return value;
  try {
    return JSON.parse(value) as string;
  } catch {
    return value;
  }
}

/** La page, telle qu'elle se range sur le disque et se lit dans un diff. */
export function pageToMarkdown(page: VaultPage): string {
  // Le frontmatter se tient sur des lignes simples : aere, il cesse d'etre
  // du YAML et le premier lecteur venu n'y retrouve plus rien.
  const head = ['---', `id: ${escapeYaml(page.id)}`, `title: ${escapeYaml(page.title)}`, '---'].join('\n');
  const body = page.blocks
    .map((block) => (isFaithfulInMarkdown(block) ? proseOf(block) : FENCE + '\n' + JSON.stringify(block) + '\n```'))
    .join('\n\n');
  return (body ? `${head}\n\n${body}` : head).replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

/**
 * La prose d'un bloc. Volontairement écrite ici plutôt que par le sérialiseur
 * de la vue : ce fichier doit pouvoir être relu à l'identique, et il ne lit
 * que ce qu'il a lui-même écrit.
 */
function proseOf(block: OutputBlockData): string {
  const data = (block.data ?? {}) as Record<string, unknown>;
  const inline = (value: unknown): string =>
    Array.isArray(value) ? value.map((part) => String((part as { text?: string }).text ?? '')).join('') : String(value ?? '');
  switch (block.type) {
    case 'header':
      return '#'.repeat(Math.min(6, Math.max(1, Number(data.level) || 1))) + ' ' + inline(data.text);
    case 'code':
      return '```' + String(data.language ?? '') + '\n' + String(data.code ?? '') + '\n```';
    case 'divider':
      return '---';
    case 'quote':
      return inline(data.text).split('\n').map((line) => '> ' + line).join('\n');
    case 'list':
      return (data.items as { content?: unknown }[] ?? [])
        .map((item, index) => (data.style === 'ordered' ? `${index + 1}. ` : '- ') + inline(item.content))
        .join('\n');
    case 'table':
      return ((data.content as string[][]) ?? []).map((row) => '| ' + row.join(' | ') + ' |').join('\n');
    default:
      return inline(data.text);
  }
}

/** Relit un fichier de coffre. Ce qui n'est pas lisible devient de la prose. */
export function markdownToPage(source: string): VaultPage {
  const page: VaultPage = { id: '', title: '', blocks: [] };
  let body = source;

  const head = /^---\n([\s\S]*?)\n---\n?/.exec(source);
  if (head) {
    body = source.slice(head[0].length);
    for (const line of head[1].split('\n')) {
      const at = line.indexOf(':');
      if (at < 1) continue;
      const key = line.slice(0, at).trim();
      if (key === 'id') page.id = readYamlValue(line.slice(at + 1));
      if (key === 'title') page.title = readYamlValue(line.slice(at + 1));
    }
  }

  for (const chunk of splitChunks(body)) {
    if (chunk.fenced) {
      try {
        page.blocks.push(JSON.parse(chunk.text) as OutputBlockData);
        continue;
      } catch {
        // Une clôture abîmée vaut mieux relue comme du texte que perdue.
      }
    }
    const prose = parseProse(chunk.text);
    if (prose) page.blocks.push(prose);
  }
  return page;
}

function splitChunks(body: string): { text: string; fenced: boolean }[] {
  const chunks: { text: string; fenced: boolean }[] = [];
  const lines = body.split('\n');
  const buffer: string[] = [];
  const flush = () => {
    const text = buffer.join('\n').trim();
    buffer.length = 0;
    if (text) chunks.push({ text, fenced: false });
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];

    // Une clôture `blok` porte un bloc entier, en JSON.
    if (line.trimEnd() === FENCE) {
      flush();
      const json: string[] = [];
      index += 1;
      while (index < lines.length && lines[index].trimEnd() !== '```') {
        json.push(lines[index]);
        index += 1;
      }
      chunks.push({ text: json.join('\n'), fenced: true });
      continue;
    }

    // Un bloc de code garde ses lignes vides : il se lit jusqu'à sa fermeture.
    if (line.startsWith('```')) {
      flush();
      const code = [line];
      index += 1;
      while (index < lines.length && lines[index].trimEnd() !== '```') {
        code.push(lines[index]);
        index += 1;
      }
      code.push('```');
      chunks.push({ text: code.join('\n'), fenced: false });
      continue;
    }

    // Ailleurs, une ligne vide sépare deux blocs, comme en Markdown.
    if (line.trim() === '') {
      flush();
      continue;
    }
    buffer.push(line);
  }

  flush();
  return chunks;
}

let counter = 0;
const nextId = (): string => {
  counter += 1;
  return `v${counter}-${Math.trunc(performance.now() * 1000)}`;
};

/** Reconstruit un bloc de prose. Les identifiants sont refaits : le Markdown
 * ne les porte pas, et seuls les blocs en JSON en avaient besoin. */
function parseProse(text: string): OutputBlockData | null {
  const asInline = (value: string) => [{ text: value }];
  if (!text) return null;
  if (/^-{3,}$/.test(text)) return { id: nextId(), type: 'divider', data: {} };

  const heading = /^(#{1,6}) (.*)$/.exec(text);
  if (heading) return { id: nextId(), type: 'header', data: { text: asInline(heading[2]), level: heading[1].length } };

  if (text.startsWith('```')) {
    const lines = text.split('\n');
    return {
      id: nextId(),
      type: 'code',
      data: { language: lines[0].slice(3).trim(), code: lines.slice(1, -1).join('\n') },
    };
  }

  if (text.split('\n').every((line) => line.startsWith('> '))) {
    return { id: nextId(), type: 'quote', data: { text: asInline(text.split('\n').map((l) => l.slice(2)).join('\n')) } };
  }

  const lines = text.split('\n');
  if (lines.every((line) => /^(-|\d+\.) /.test(line))) {
    const ordered = /^\d+\. /.test(lines[0]);
    return {
      id: nextId(),
      type: 'list',
      data: {
        style: ordered ? 'ordered' : 'unordered',
        items: lines.map((line) => ({ content: asInline(line.replace(/^(-|\d+\.) /, '')), items: [] })),
      },
    };
  }

  if (lines.every((line) => line.startsWith('| ') && line.endsWith(' |'))) {
    return {
      id: nextId(),
      type: 'table',
      data: { content: lines.map((line) => line.slice(2, -2).split(' | ')) },
    };
  }

  return { id: nextId(), type: 'paragraph', data: { text: asInline(text) } };
}
