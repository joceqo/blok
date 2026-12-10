import { describe, expect, it } from 'vitest';
import { pageToMarkdown, markdownToPage, isFaithfulInMarkdown, pageToReadableMarkdown, vaultPageFiles, backupPageFiles, VAULT_PAGE_FILE_PATTERN } from './vault-format';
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

describe('what a real document carries', () => {
  // Mesure sur les deux espaces de cette machine : 3805 blocs sur 3806 portent
  // `createdAt`, et presque autant `createdBy` et `lastEditedWith`. Un coffre
  // qui ecrit la prose en Markdown nu les effacerait a la premiere relecture —
  // sans erreur, sans trace, sur chaque paragraphe du document.
  const stamped = {
    id: 'b1',
    type: 'paragraph',
    data: { text: text('Un paragraphe ordinaire.') },
    createdAt: 1794396353215,
    createdBy: 'local',
    createdWith: 'agent:local:blok-doc',
    lastEditedAt: 1795964682595,
    lastEditedBy: '4a176c45-8570-44a5-9b5b-ad16b549c5a2',
  };

  it('refuses a block carrying anything markdown does not write', () => {
    expect(isFaithfulInMarkdown(stamped)).toBe(false);
  });

  it('brings a stamped paragraph back with its stamps', () => {
    expect(roundTrip([stamped])).toEqual([stamped]);
  });

  // Une garde par liste blanche : un champ invente demain doit bloquer de
  // lui-meme, sans que personne ait pense a l'ajouter a une liste noire.
  it('refuses a field nobody has thought of yet', () => {
    const invented = Object.assign({ id: 'b1', type: 'paragraph', data: { text: text('a') } }, { invented: 1 });
    expect(isFaithfulInMarkdown(invented)).toBe(false);
  });
});

describe('pageToReadableMarkdown', () => {
  const stamped = (value: string) => ({
    id: 'b1',
    type: 'paragraph',
    data: { text: text(value) },
    createdAt: 1794396353215,
    createdBy: 'local',
  });

  // La vue d'une sauvegarde ne se relit jamais : `workspace.json` reste la
  // source. Elle peut donc montrer la prose en prose, horodatages compris,
  // alors que le coffre devrait l'enfermer en JSON pour ne rien perdre.
  it('shows a stamped paragraph as prose, where the vault could not', () => {
    const written = pageToReadableMarkdown(page([stamped('Du texte.')]));
    expect(written).toContain('Du texte.');
    expect(written).not.toContain('```blok');
  });

  it('still keeps whole what markdown cannot say', () => {
    const written = pageToReadableMarkdown(page([{ id: 'b1', type: 'database', data: { schema: {} } }]));
    expect(written).toContain('```blok');
  });
});

describe('vaultPageFiles', () => {
  const named = (id: string, title: string) => ({ id, title, blocks: [] });

  it('names a file after the page, so a diff says what changed', () => {
    const [file] = vaultPageFiles([named('042edb7b-3b5d-4331-8fac-62d0a80961c7', 'Spec — le sommaire flottant')]);
    expect(file.name).toBe('spec-le-sommaire-flottant-042edb7b.md');
  });

  // Le nom part dans un depot git et traverse Windows, macOS et une
  // arborescence verifiee caractere par caractere avant restauration.
  it('keeps accents, spaces and punctuation out of the name', () => {
    const [file] = vaultPageFiles([named('abcdef01-0000-0000-0000-000000000000', 'Réunion : 12/03 (à faire !)')]);
    expect(file.name).toMatch(/^[a-z0-9-]+\.md$/);
    expect(file.name).toContain('reunion');
  });

  it('gives an untitled page a name anyway', () => {
    const [file] = vaultPageFiles([named('abcdef01-0000-0000-0000-000000000000', '')]);
    expect(file.name).toBe('sans-titre-abcdef01.md');
  });

  // 199 titres pour 234 pages dans l'espace de cette machine : deux pages de
  // meme nom sont la regle, et un nom repris en ecraserait une sans un mot.
  it('never gives two pages the same file', () => {
    const files = vaultPageFiles([named('aaaaaaaa-1111', 'Notes'), named('aaaaaaaa-2222', 'Notes')]);
    expect(new Set(files.map((f) => f.name)).size).toBe(2);
  });

  it('writes the page inside its file', () => {
    const [file] = vaultPageFiles([{ id: 'p1', title: 'Une page', blocks: [{ id: 'b1', type: 'paragraph', data: { text: text('Bonjour') } }] }]);
    expect(file.text).toContain('Bonjour');
    expect(file.text).toContain('title: Une page');
  });
});

describe('backupPageFiles', () => {
  // La ligne enregistrée, telle que la sauvegarde la lit de la base : le titre
  // vit dans `metadata`, les blocs dans `content.blocks`. Me tromper de champ
  // ici donnerait 234 fichiers vides, sans la moindre erreur — c'est exactement
  // la confusion qui m'a déjà fait prendre `contentIds` pour `content`.
  const row = (id: string, title: string, blocks: unknown[]) => ({
    id,
    metadata: { title, parentId: null },
    content: { blocks, time: 1795338079559, version: '2.30.0' },
  });

  it('reads the title from the metadata and the blocks from the content', () => {
    const [file] = backupPageFiles([
      row('042edb7b-3b5d-4331-8fac-62d0a80961c7', 'Spec', [
        { id: 'b1', type: 'paragraph', data: { text: text('Le rail de titres.') } },
      ]),
    ]);
    expect(file.name).toBe('spec-042edb7b.md');
    expect(file.text).toContain('Le rail de titres.');
    expect(file.text).toContain('title: Spec');
  });

  // Une page vidée de son contenu reste une page : `content` est nullable en base.
  it('survives a page with no content at all', () => {
    const [file] = backupPageFiles([{ id: 'abcdef01-0000', metadata: {}, content: null }]);
    expect(file.name).toBe('sans-titre-abcdef01.md');
    expect(file.text).toContain('id: abcdef01-0000');
  });
});

describe('French names a slug must not mangle', () => {
  // « Relier un framework au cœur de Blok » donnait `au-c-ur-de-blok` : le œ ne
  // se décompose pas en NFD, il tombait donc comme une ponctuation. Les titres
  // français en sont pleins — cœur, œuvre, nœud.
  it('spells out the letters NFD leaves whole', () => {
    const [file] = vaultPageFiles([{ id: 'aaaaaaaa-0000', title: 'Au cœur de l’œuvre', blocks: [] }]);
    expect(file.name).toBe('au-coeur-de-l-oeuvre-aaaaaaaa.md');
  });
});

describe('the names and the tree check are one', () => {
  // La restauration refuse tout chemin que son contrôle d'arborescence ne
  // reconnaît pas. Nom écrit et nom accepté viennent donc du même motif : deux
  // copies dériveraient, et un titre un peu rare rendrait une sauvegarde
  // irrécupérable — sans que rien ne le dise au moment de l'écrire.
  it('accepts every name a page title can produce', () => {
    const titles = [
      'Au cœur de l’œuvre', 'Réunion : 12/03 (à faire !)', '', '2026', 'ÉTÉ — Bilan',
      'C++ & C#', 'a'.repeat(200), '日本語のページ', '...', '🧭 Spec',
    ];
    for (const [index, title] of titles.entries()) {
      const [file] = vaultPageFiles([{ id: `aaaaaaaa-${index}`, title, blocks: [] }]);
      expect(new RegExp(`^${VAULT_PAGE_FILE_PATTERN}$`).test(file.name), file.name).toBe(true);
    }
  });
});
