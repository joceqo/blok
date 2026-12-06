import { describe, expect, it } from 'vitest';
import { pageToMarkdown, markdownToPage, isFaithfulInMarkdown } from './vault-format';
import type { OutputBlockData } from '../../types';

const text = (value: string) => [{ text: value }];
const page = (blocks: OutputBlockData[]) => ({ id: 'p1', title: 'Une page', blocks });

/** Ce qui compte pour une page : son contenu revient, type pour type, donnée pour donnée. */
const roundTrip = (blocks: OutputBlockData[]) => markdownToPage(pageToMarkdown(page(blocks))).blocks;

describe('pageToMarkdown', () => {
  it('writes the page identity in a frontmatter a human can read', () => {
    const written = pageToMarkdown(page([{ id: 'b1', type: 'paragraph', data: { text: text('Bonjour') } }]));
    expect(written.startsWith('---\n')).toBe(true);
    expect(written).toContain('title: Une page');
    expect(written).toContain('id: p1');
    // Des lignes simples : aere, ce n'est plus du YAML.
    expect(written.split('\n').slice(0, 4)).toEqual(['---', 'id: p1', 'title: Une page', '---']);
  });

  // Ce qui s'écrit en Markdown doit rester du Markdown : c'est tout l'interet
  // d'un coffre git, lire un diff plutot qu'un blob.
  it('writes plain prose as plain markdown', () => {
    const written = pageToMarkdown(page([
      { id: 'b1', type: 'header', data: { text: text('Un titre'), level: 2 } },
      { id: 'b2', type: 'paragraph', data: { text: text('Du texte.') } },
    ]));
    expect(written).toContain('## Un titre');
    expect(written).toContain('Du texte.');
    expect(written).not.toContain('```blok');
  });

  // Mesure faite : une database ne survit pas a un aller-retour Markdown. Elle
  // part donc entiere, en JSON, plutot que de revenir en paragraphes.
  it('keeps what markdown cannot say, whole', () => {
    const database = { id: 'b1', type: 'database', data: { title: text('Une base'), schema: { columns: [] } } };
    const written = pageToMarkdown(page([database]));
    expect(written).toContain('```blok');
    expect(written).toContain('"type":"database"');
  });
});

describe('markdownToPage', () => {
  it('reads back the identity it was given', () => {
    const read = markdownToPage(pageToMarkdown(page([])));
    expect(read.id).toBe('p1');
    expect(read.title).toBe('Une page');
  });

  it('survives a file with no frontmatter at all', () => {
    const read = markdownToPage('Juste du texte.');
    expect(read.blocks.length).toBeGreaterThan(0);
  });

  it('survives a frontmatter that will not parse', () => {
    expect(() => markdownToPage('---\n: : :\n---\n\nDu texte.')).not.toThrow();
  });
});

describe('the round trip loses nothing', () => {
  // Les neuf types que la mesure a vus survivre.
  it('brings prose back as prose', () => {
    const blocks = [
      { id: 'b1', type: 'paragraph', data: { text: text('Un paragraphe.') } },
      { id: 'b2', type: 'header', data: { text: text('Un titre'), level: 2 } },
      { id: 'b3', type: 'code', data: { code: 'const a = 1;', language: 'javascript' } },
      { id: 'b4', type: 'divider', data: {} },
    ];
    expect(roundTrip(blocks).map((b) => b.type)).toEqual(['paragraph', 'header', 'code', 'divider']);
  });

  // Ce que la mesure a vu disparaitre : 17 types sur 26. Aucun ne doit plus.
  it('brings back every type markdown used to swallow', () => {
    const blocks = [
      { id: 'b1', type: 'database', data: { schema: { columns: [] } } },
      { id: 'b2', type: 'quiz', data: { questions: [] } },
      { id: 'b3', type: 'equation', data: { expression: 'E = mc^2' } },
      { id: 'b4', type: 'image', data: { url: 'blok-asset://localhost/a.png', caption: 'une image' } },
      { id: 'b5', type: 'bookmark', data: { url: 'https://example.test', title: 'Un signet' } },
      { id: 'b6', type: 'tabs', data: { tabs: [] } },
    ];
    const back = roundTrip(blocks);
    expect(back.map((b) => b.type)).toEqual(['database', 'quiz', 'equation', 'image', 'bookmark', 'tabs']);
    expect(back).toEqual(blocks);
  });

  // Une page melange les deux : la prose se lit, le reste se garde.
  it('keeps order when prose and the rest are mixed', () => {
    const blocks = [
      { id: 'b1', type: 'paragraph', data: { text: text('Avant.') } },
      { id: 'b2', type: 'database', data: { schema: { columns: [] } } },
      { id: 'b3', type: 'paragraph', data: { text: text('Après.') } },
    ];
    expect(roundTrip(blocks).map((b) => b.type)).toEqual(['paragraph', 'database', 'paragraph']);
  });

  // Un bloc qui porte des enfants ne peut pas perdre son identifiant : la
  // hierarchie se tient par `content` et `parent` dans le document enregistre.
  it('keeps the id of a block that owns children', () => {
    const blocks = [{ id: 'parent-1', type: 'toggle', data: { text: text('Un repli') }, content: ['x'] }];
    const back = roundTrip(blocks);
    expect(back[0].id).toBe('parent-1');
    expect(back[0].content).toEqual(['x']);
  });

  // Un alignement, une couleur : Markdown ne sait pas les dire, donc le bloc
  // part en JSON plutot que de revenir different.
  it('keeps a block whose extras markdown cannot carry', () => {
    const blocks = [{ id: 'b1', type: 'image', data: { url: 'https://example.test/a.png', alignment: 'right', width: 40 } }];
    expect(roundTrip(blocks)).toEqual(blocks);
  });

  // Meme un type de confiance : un paragraphe aligne ou colore passerait en
  // Markdown et reviendrait nu. Le type ne suffit pas, les champs decident.
  it('keeps a trusted type that carries an untranslatable field', () => {
    const blocks = [
      { id: 'b1', type: 'paragraph', data: { text: text('Centre'), alignment: 'center' } },
      { id: 'b2', type: 'header', data: { text: text('Titre'), level: 2, anchor: 'ancre' } },
    ];
    expect(roundTrip(blocks)).toEqual(blocks);
  });

  it('brings an empty page back empty', () => {
    expect(roundTrip([])).toEqual([]);
  });
});

describe('isFaithfulInMarkdown', () => {
  it('trusts prose', () => {
    expect(isFaithfulInMarkdown({ id: 'b1', type: 'paragraph', data: { text: text('Bonjour') } })).toBe(true);
  });

  it('refuses what the measurement saw disappear', () => {
    expect(isFaithfulInMarkdown({ id: 'b1', type: 'database', data: {} })).toBe(false);
    expect(isFaithfulInMarkdown({ id: 'b1', type: 'quiz', data: {} })).toBe(false);
  });

  // La liste des survivants ne suffit pas : un bloc d'un type sur par ailleurs
  // peut porter un detail que Markdown ne sait pas rendre.
  it('refuses a trusted type carrying an untranslatable detail', () => {
    expect(isFaithfulInMarkdown({ id: 'b1', type: 'paragraph', data: { text: text('a') }, content: ['x'] })).toBe(false);
    expect(isFaithfulInMarkdown({ id: 'b1', type: 'paragraph', data: { text: text('a') }, indent: 1 })).toBe(false);
    expect(isFaithfulInMarkdown({ id: 'b1', type: 'paragraph', data: { text: text('a'), alignment: 'center' } })).toBe(false);
  });
});
