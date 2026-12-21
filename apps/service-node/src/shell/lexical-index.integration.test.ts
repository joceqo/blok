import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Hono } from 'hono';
import pg from 'pg';
import { describe, it, beforeAll, afterAll, expect } from 'vitest';
import { hashSecret } from '../auth/codes.ts';
import { createWorkspaceSearch } from './workspace-search.ts';
import { indexLexicalPage } from './lexical-index.ts';

const url = process.env.SHELL_TEST_DATABASE_URL;
const schema = 'rag_eval_' + randomUUID().replaceAll('-', '');
const documents = [
  ['depart', 'La démission déclenche une passation avec Chloé.'],
  ['badge', 'Les badges perdus sont désactivés au guichet.'],
  ['frais', 'Les justificatifs de remboursement sont déposés vendredi.'],
  ['wifi', 'Le réseau visiteurs utilise un portail captif.'],
  ['clés', 'Les clés du garage sont remises au gardien.'],
  ['astreinte', 'Le planning des astreintes est publié le jeudi.'],
  ['train', 'Les billets de train se réservent auprès de la logistique.'],
  ['sauvegarde', 'Les sauvegardes nocturnes sont vérifiées par Sabine.'],
  ['vélo', 'Le local vélo ouvre avec un digicode.'],
] as const;
// Retrieval goldens assert the top block or no candidate. A topical hit alone
// cannot establish an answer to a question about an amount or a deadline.
const cases: [string, string | null][] = [
  ['Qui assure la passation ?', 'depart'],
  ['À qui annoncer une démission ?', 'depart'],
  ['Qui est Chloé ?', 'depart'],
  ['Où déposer un badge perdu ?', 'badge'],
  ['Où est le guichet ?', 'badge'],
  ['Comment sont désactivés les badges ?', 'badge'],
  ['Quand déposer les justificatifs ?', 'frais'],
  ['Comment obtenir un remboursement ?', 'frais'],
  ['Que faire vendredi ?', 'frais'],
  ['Comment fonctionne le réseau visiteurs ?', 'wifi'],
  ['Où est le portail captif ?', 'wifi'],
  ['Qui utilise le garage ?', 'clés'],
  ['À qui remettre les clés ?', 'clés'],
  ['Qui est le gardien ?', 'clés'],
  ['Où trouver le planning ?', 'astreinte'],
  ['Quel jour sont publiées les astreintes ?', 'astreinte'],
  ['Comment réserver un billet de train ?', 'train'],
  ['Qui gère la logistique ?', 'train'],
  ['Qui vérifie les sauvegardes ?', 'sauvegarde'],
  ['Que fait Sabine ?', 'sauvegarde'],
  ['Comment ouvrir le local vélo ?', 'vélo'],
  ['Où fonctionne le digicode ?', 'vélo'],
  ['Comment cuire une omelette ?', null],
  ['Quelle planète possède des anneaux ?', null],
  ['Qui organise les formations incendie ?', null],
  ['Quel télescope acheter ?', null],
  ['Où renouveler mon passeport ?', null],
  ['Que signifie archipel ?', null],
  ['Quels vaccins faut-il ?', null],
  ['Quel microscope choisir ?', null],
];

describe.skipIf(!url)('lexical citations on a changing workspace', () => {
  const pool = new pg.Pool({
    connectionString: url,
    options: '-csearch_path=' + schema + ',public -c jit=off',
  });
  const app = new Hono().route('/s/:slug', createWorkspaceSearch(pool));
  async function search(question: string, mode?: 'palette', reader = 'reader') {
    const res = await app.request('/s/demo', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + reader, 'content-type': 'application/json' },
      body: JSON.stringify({ query: question, mode }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('Server-Timing')).toContain('lexical;dur=');
    return (await res.json()).sources as { id: string; blockId?: string; excerpt: string }[];
  }
  const content = (id: string, text: string) => ({
    blocks: [{ id, type: 'paragraph', data: { text: [{ text }] } }],
  });
  beforeAll(async () => {
    await pool.query('CREATE SCHEMA ' + schema);
    await pool.query(await readFile(new URL('../../../service/schema.sql', import.meta.url), 'utf8'));
    await pool.query(
      "INSERT INTO workspaces(id,slug,name) VALUES('w','demo','Demo'); INSERT INTO users(id,email) VALUES('u','reader@example.test'); INSERT INTO memberships VALUES('w','u','viewer')",
    );
    await pool.query("INSERT INTO sessions(id,user_id,expires_at) VALUES($1,'u',now()+interval '1 day')", [
      hashSecret('reader'),
    ]);
    for (const [id, body] of documents)
      await pool.query(
        "INSERT INTO pages(id,workspace_id,metadata,visibility,content) VALUES($1,'w','{}','workspace',$2)",
        [id, content(id, body)],
      );
  });
  afterAll(async () => {
    if (url) await pool.query('DROP SCHEMA ' + schema + ' CASCADE');
    await pool.end();
  });
  it('preserves 30 ranked results and abstentions, prefix search, freshness and access', async () => {
    const before = [];
    for (const [question, expected] of cases) {
      const hits = await search(question);
      expect(hits[0]?.blockId ?? null, question).toBe(expected);
      before.push(hits);
    }
    let indexed = 0;
    while (await indexLexicalPage(pool)) indexed++;
    expect(indexed).toBe(documents.length);
    for (const [i, [question, expected]] of cases.entries()) {
      const hits = await search(question);
      expect(hits[0]?.blockId ?? null, question).toBe(expected);
      expect(
        hits.map((hit) => hit.blockId),
        question,
      ).toEqual(expect.arrayContaining(before[i]!.map((hit) => hit.blockId)));
    }
    expect((await search('rembourssement'))[0]).toMatchObject({ blockId: 'frais', match: 'fuzzy' });
    expect((await search('passsation'))[0]).toMatchObject({ blockId: 'depart', match: 'fuzzy' });
    expect(await search('rembourssement 2031')).toEqual([]);
    expect((await search('justi', 'palette'))[0]?.blockId).toBe('frais');
    expect(await search('justi')).toEqual([]);
    // Here retrieval SHOULD find the policy, even though it leaves indemnity unspecified.
    expect((await search('Quel montant d’indemnité après une démission ?'))[0]?.blockId).toBe('depart');
    await pool.query("UPDATE pages SET content=$1 WHERE id='depart'", [
      content('depart-v2', 'Malik organise la transmission.'),
    ]);
    expect(await search('passation')).toEqual([]);
    expect(await search('passsation')).toEqual([]);
    expect((await search('Malik'))[0]?.blockId).toBe('depart-v2');
    expect(await indexLexicalPage(pool)).toBe(true);
    expect((await search('Malik'))[0]?.blockId).toBe('depart-v2');
    await pool.query("UPDATE pages SET visibility='private' WHERE id='depart'");
    expect(await search('Malik')).toEqual([]);
    expect(await search('transmisssion')).toEqual([]);
    await pool.query("UPDATE pages SET metadata=jsonb_build_object('title','Radiologie') WHERE id='badge'");
    expect((await search('Radiologie'))[0]?.id).toBe('badge');
    await pool.query(
      "INSERT INTO pages(id,workspace_id,metadata,visibility,content) VALUES('marque','w','{}','workspace',$1),('barque','w','{}','workspace',$2)",
      [content('marque', 'marque'), content('barque', 'barque')],
    );
    while (await indexLexicalPage(pool)) {}
    expect((await search('parque')).map((s) => s.blockId).sort()).toEqual(['barque', 'marque']);
    // One exact term already matches both pages, but the corrected second term distinguishes them.
    await pool.query("UPDATE pages SET content=$1 WHERE id='marque'", [
      content('marque', 'badge remboursement'),
    ]);
    await pool.query("UPDATE pages SET content=$1 WHERE id='barque'", [
      content('barque', 'badge badge badge'),
    ]);
    while (await indexLexicalPage(pool)) {}
    const mixed = await search('badge rembourssement');
    expect(mixed[0]).toMatchObject({ blockId: 'marque', match: 'fuzzy' });
    expect(mixed.map((hit) => hit.blockId)).toContain('barque');
    await pool.query("UPDATE pages SET content=$1 WHERE id='barque'", [
      content('barque', 'badge rembourssement'),
    ]);
    while (await indexLexicalPage(pool)) {}
    const tied = await search('badge rembourssement');
    expect(tied[0]?.blockId).toBe('barque');
    expect(tied[0]).not.toHaveProperty('match');
    expect(tied[1]).toMatchObject({ blockId: 'marque', match: 'fuzzy' });
    await pool.query("UPDATE pages SET content=$1 WHERE id='marque'", [content('marque', 'marque')]);
    await pool.query("UPDATE pages SET content=$1 WHERE id='barque'", [content('barque', 'barque')]);
    while (await indexLexicalPage(pool)) {}
    await pool.query("UPDATE pages SET visibility='private' WHERE id='barque'");
    expect((await search('parque'))[0]).toMatchObject({ blockId: 'marque', match: 'fuzzy' });
    expect((await search('marque'))[0]).not.toHaveProperty('match');
  });
  it('resolves page-link excerpts for each reader before and after indexing, renames and revocation', async () => {
    await pool.query("INSERT INTO users(id,email) VALUES('marie','marie@example.test'); INSERT INTO memberships VALUES('w','marie','viewer')");
    await pool.query("INSERT INTO sessions(id,user_id,expires_at) VALUES($1,'marie',now()+interval '1 day')", [hashSecret('marie')]);
    await pool.query(`INSERT INTO pages(id,workspace_id,metadata,visibility,content) VALUES
      ('guide','w','{"title":"Guide comptable"}','workspace',$1),
      ('finance','w','{"title":"Finance"}','private',NULL),
      ('plan','w','{"title":"Budget confidentiel","parentId":"finance"}','inherit',NULL)`,
      [{blocks:[{id:'lien',type:'page-link',data:{pageId:'plan', title:'Ancien libellé secret'}}]}]);
    const check = async (title: string, shared: boolean) => {
      expect(await search('libellé')).toEqual([]);
      for (const mode of [undefined, 'palette'] as const) {
        for (const reader of ['reader','marie']) {
          const allowed = shared && reader === 'marie';
          const hits = await search(title, mode, reader);
          const guide = (await search('Guide comptable', mode, reader)).find(hit => hit.id === 'guide');
          expect(guide).toBeDefined();
          if (allowed) {
            expect(hits.map(hit=>hit.id)).toEqual(expect.arrayContaining(['guide','plan']));
            expect(guide).toMatchObject({blockId:'lien', excerpt:'Lien vers '+title, contextPageIds:['plan']});
          } else {
            expect(hits.map(hit=>hit.id)).not.toContain('plan');
            expect(hits.map(hit=>hit.id)).not.toContain('guide');
            expect(guide).not.toHaveProperty('contextPageIds');
            expect(JSON.stringify(guide)).not.toContain(title);
          }
        }
      }
    };
    await check('Budget confidentiel', false);
    await pool.query("INSERT INTO page_shares(page_id,user_id,level,granted_by) VALUES('plan','marie','view','u')");
    await check('Budget confidentiel', true);
    while (await indexLexicalPage(pool)) {}
    await check('Budget confidentiel', true);
    await pool.query("UPDATE pages SET metadata=metadata || jsonb_build_object('title','Prévisions annuelles') WHERE id='plan'");
    await check('Prévisions annuelles', true);
    expect(await search('Budget confidentiel',undefined,'marie')).toEqual([]);
    await pool.query("DELETE FROM page_shares WHERE page_id='plan' AND user_id='marie'");
    await check('Prévisions annuelles', false);
    // The guide is a separate root. Sharing Finance opens its child Budget, including
    // the title of the link back in the guide; revoking Finance removes both results.
    await pool.query("INSERT INTO page_shares(page_id,user_id,level,granted_by) VALUES('finance','marie','view','u')");
    await check('Prévisions annuelles', true);
    await pool.query("DELETE FROM page_shares WHERE page_id='finance' AND user_id='marie'");
    await check('Prévisions annuelles', false);
  });

});
