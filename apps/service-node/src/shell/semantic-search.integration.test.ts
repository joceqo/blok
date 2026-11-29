import { sealAiKey } from './ai-crypto.ts';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Hono } from 'hono';
import pg from 'pg';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createShellApp } from './app.ts';
import { indexLexicalPage } from './lexical-index.ts';
import { createHostedAi } from './hosted-ai.ts';
import { ensureVectorIndex } from './vector-index.ts';
import { createEmbeddings, indexNextPage, PROJECTION, semanticHits } from './embeddings.ts';
import { createWorkspaceSearch } from './workspace-search.ts';

const url = process.env.VECTOR_TEST_DATABASE_URL;
const schema = 'test_semantic_' + randomUUID().replaceAll('-', '');
const db = new pg.Pool({ connectionString: url, options: '-csearch_path=' + schema + ',public -c jit=off' });
const master = Buffer.alloc(32, 7);
const requested: string[] = [];
const upstream = vi.fn(async (endpoint: string | URL | Request, init?: RequestInit) => {
  expect(String(endpoint)).toBe('https://api.openai.com/v1/embeddings');
  expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer workspace-test-key');
  const body = JSON.parse(String(init?.body));
  expect(body.model).toBe('text-embedding-3-small');
  requested.push(...body.input);
  // Replay measured cosine scores against a unit document vector, without contacting OpenAI.
  const scores = new Map([
    ['Quel animal capture du poisson ?', 0.435],
    ['Combien de lunes a Saturne ?', 0.149],
    ['Comment renouveler un passeport ?', 0.396],
  ]);
  return Response.json({
    data: body.input
      .map((input: string, index: number) => {
        const cosine = scores.get(input) ?? 1;
        return {index, embedding: [cosine, Math.sqrt(1 - cosine ** 2), ...Array(1534).fill(0)]};
      })
      .reverse(),
  });
});
const embed = createEmbeddings(master, upstream, db);
const app = new Hono();
app.route(
  '/api/:slug/ai',
  createHostedAi(db, upstream, async () => master, true),
);
app.route('/api/:slug/search', createWorkspaceSearch(db, embed));
const post = (path: string, body: object, user = 'reader', method = 'POST') =>
  app.request('/api/demo/' + path, {
    method,
    headers: { authorization: 'Bearer ' + user, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
const doc = (id: string, text: string) => ({
  blocks: [{ id, type: 'paragraph', data: { text: [{ text }] } }],
});
const run = () => indexNextPage(db, embed, new AbortController().signal);
beforeAll(async () => {
  if (!url) return;
  await db.query('CREATE SCHEMA ' + schema);
  await db.query(await readFile(new URL('../../../service/schema.sql', import.meta.url), 'utf8'));
  expect(await ensureVectorIndex(db, PROJECTION)).toBe(true);
  await db.query(
    "INSERT INTO workspaces(id,slug,name) VALUES('w','demo','Demo'); INSERT INTO users(id,email) VALUES('admin','a@test'),('reader','r@test'); INSERT INTO memberships VALUES('w','admin','admin'),('w','reader','viewer')",
  );
  for (const user of ['admin', 'reader'])
    await db.query("INSERT INTO sessions(id,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')", [
      createHash('sha256').update(user).digest('hex'),
      user,
    ]);
});
afterAll(async () => {
  if (url) await db.query('DROP SCHEMA ' + schema + ' CASCADE');
  await db.end();
});

it.skipIf(!url)(
  'indexes with the shared key, finds a paraphrase and enforces access and freshness on every search',
  async () => {
    for (const [id, visibility] of [
      ['a-private', 'private'],
      ['z-public', 'workspace'],
    ]) {
      await db.query(
        "INSERT INTO pages(id,workspace_id,metadata,visibility,content) VALUES($1,'w','{}',$2,$3)",
        [id, visibility, doc('citation', 'Le héron pêche.')],
      );
    }
    await post('ai/credentials', { scope: 'personal', apiKey: 'personal-test-key' }, 'reader', 'PUT');
    expect(await run()).toBe(false);
    await post('ai/credentials', { scope: 'workspace', apiKey: 'workspace-test-key' }, 'admin', 'PUT');
    expect(await run()).toBe(false);
    expect((await post('ai/embeddings', { enabled: true }, 'reader', 'PUT')).status).toBe(403);
    expect((await post('ai/embeddings', { enabled: true }, 'admin', 'PUT')).status).toBe(200);
    expect(await run()).toBe(true);
    expect(await run()).toBe(true);
    expect(await run()).toBe(false);
    const query = { query: 'Quel animal capture du poisson ?' };
    expect((await (await post('search', query)).json()).sources).toEqual([
      { id: 'z-public', title: '', blockId: 'citation', excerpt: 'Le héron pêche.' },
    ]);
    const usage = async (token:string) => {
      const end = new Date().toISOString().slice(0,10);
      return (await app.request('/api/demo/ai/usage?end='+end+'&days=7',{headers:{authorization:'Bearer '+token}})).json();
    };
    expect(await usage('reader')).toMatchObject({rows:[{feature:'query',calls:1,measured:0}]});
    expect(await usage('admin')).toMatchObject({rows:[{feature:'index',calls:2,measured:0}]});
    expect((await (await post('search', { query: 'Combien de lunes a Saturne ?' })).json()).sources).toEqual([]);
    expect((await (await post('search', { query: 'Comment renouveler un passeport ?' })).json()).sources).toEqual([]);
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      upstream.mockResolvedValueOnce(new Response('limit', { status: 429 }));
      expect((await (await post('search', { query: 'héron' })).json()).sources[0].id).toBe('z-public');
      const logs = [...info.mock.calls, ...warn.mock.calls].flat().join('\n');
      expect(logs).toContain('embedding.query');
      expect(logs).toContain('429');
      expect(logs).not.toMatch(/workspace-test-key|héron|Quel animal/);
    } finally {
      info.mockRestore();
      warn.mockRestore();
    }
    const count = requested.length;
    expect((await (await post('search', { ...query, mode: 'palette' })).json()).sources).toEqual([]);
    expect(requested).toHaveLength(count);
    await db.query("UPDATE pages SET content=$1 WHERE id='z-public'", [doc('new', 'La loutre nage.')]);
    expect((await (await post('search', query)).json()).sources).toEqual([]);
    let entered!: () => void, resume!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const slow = indexNextPage(
      db,
      async (...args) => {
        entered();
        await gate;
        return embed(...args);
      },
      new AbortController().signal,
    );
    await started;
    expect(await run()).toBe(false);
    await db.query("UPDATE pages SET content=$1 WHERE id='z-public'", [doc('newer', 'La tortue avance.')]);
    expect(await run()).toBe(true);
    resume();
    await slow;
    expect((await (await post('search', query)).json()).sources[0].blockId).toBe('newer');
    await db.query("UPDATE pages SET visibility='private' WHERE id='z-public'");
    expect((await (await post('search', query)).json()).sources).toEqual([]);
    await db.query("UPDATE pages SET visibility='workspace' WHERE id='z-public'");
    // A global nearest-neighbour preselection would fill all ten places with private pages.
    const publicIds = Array.from({ length: 10 }, (_, i) => 'visible-' + i);
    await db.query(
      `INSERT INTO pages(id,workspace_id,metadata,visibility)
    SELECT 'hidden-'||i,'w','{}'::jsonb,'private' FROM generate_series(1,90) i UNION ALL
    SELECT id,'w','{}'::jsonb,'workspace' FROM unnest($1::text[]) id`,
      [publicIds],
    );
    await db.query(
      `INSERT INTO page_chunks(id,page_id,workspace_id,chunk_index,text,embedding,model,page_version)
    SELECT p.id,p.id,'w',0,'Example',CASE WHEN p.visibility='private' THEN $1::vector ELSE $2::vector END,
      (SELECT model FROM page_chunks LIMIT 1),0 FROM pages p WHERE id LIKE 'visible-%' OR id LIKE 'hidden-%'`,
      [JSON.stringify([1, ...Array(1535).fill(0)]), JSON.stringify([0.5, Math.sqrt(0.75), ...Array(1534).fill(0)])],
    );
    await db.query(
      "UPDATE page_embedding_jobs SET due_at=NULL WHERE page_id LIKE 'visible-%' OR page_id LIKE 'hidden-%'",
    );
    const client = await db.connect();
    try {
      const hits = await semanticHits(
        client,
        'w',
        publicIds,
        JSON.stringify([1, ...Array(1535).fill(0)]),
        10,
      );
      expect(hits.map((hit) => hit.id).sort()).toEqual([...publicIds].sort());
    } finally {
      client.release();
    }
    expect((await post('ai/embeddings', { enabled: false }, 'admin', 'PUT')).status).toBe(200);
    expect((await (await post('search', query)).json()).sources).toEqual([]);
  },
  // Indexes two pages, races a slow worker against a newer revision, then ranks 100 pages.
  // It runs in about eight seconds; the default five would fail it on its size, not its subject.
  20_000,
);

it.skipIf(!url)('keeps French paraphrases and abstains on unrelated questions using recorded cosine scores', async () => {
  // Only the three question-to-document cosines matter for exact search. Encode those measured
  // coordinates in unit vectors to replay the OpenAI sample without an API key.
  const workspace = 'relevance';
  const pages = [
    ['depart', 'Départ volontaire', 'À réception de la démission, les ressources humaines organisent la passation et la restitution du matériel.'],
    ['frais', 'Notes de frais', 'Les justificatifs des dépenses professionnelles sont déposés dans le portail comptable avant le vendredi.'],
    ['badge', 'Accès aux locaux', 'Un badge perdu est désactivé par l’accueil, qui délivre un laissez-passer temporaire.'],
  ] as const;
  const cases: [string, number[], string[]][] = [
    ['Que faire si un collègue quitte notre entreprise ?', [0.493, 0.233, 0.318], ['depart']],
    ['Comment se faire rembourser un repas professionnel ?', [0.321, 0.435, 0.293], ['frais']],
    ['J’ai égaré ma carte pour entrer au bureau, à qui m’adresser ?', [0.318, 0.342, 0.512], ['badge']],
    ['Quelle température faut-il pour cuire un gâteau au chocolat ?', [0.090, 0.099, 0.083], []],
    ['Combien de lunes a Saturne ?', [0.129, 0.149, 0.128], []],
    ['Quelle est la procédure pour renouveler un passeport ?', [0.348, 0.280, 0.396], []],
    // The topic matches, but the source omits the amount. The chat must decide sufficiency.
    ['Quel est le montant des indemnités après une démission ?', [0.486, 0.299, 0.240], ['depart']],
  ];
  const vector = (coords: number[]) =>
    JSON.stringify([...coords, Math.sqrt(1 - coords.reduce((sum, x) => sum + x * x, 0)), ...Array(1532).fill(0)]);
  const client = await db.connect();
  try {
    await client.query('INSERT INTO workspaces(id,slug,name) VALUES($1,$1,$1)', [workspace]);
    await client.query("INSERT INTO ai_credentials(scope,owner_id,encrypted_key,embeddings_enabled) VALUES('workspace',$1,$2,true)", [workspace, Buffer.from('fixture')]);
    for (const [axis, [id, title, excerpt]] of pages.entries()) {
      await client.query('INSERT INTO pages(id,workspace_id,metadata,content) VALUES($1,$2,$3,$4)', [id, workspace, {title}, doc(id, excerpt)]);
      await client.query(`INSERT INTO page_chunks(id,page_id,workspace_id,chunk_index,text,block_ids,embedding,model,page_version)
        SELECT id,id,workspace_id,0,$2,ARRAY[id],$3::vector,$4,version FROM pages WHERE id=$1`,
        [id, excerpt, vector(pages.map((_, i) => Number(i === axis))), PROJECTION]);
    }
    const ids = pages.map(([id]) => id);
    await client.query('UPDATE page_embedding_jobs SET due_at=NULL WHERE page_id=ANY($1::text[])', [ids]);
    for (const [question, scores, expected] of cases) {
      const hits = await semanticHits(client, workspace, ids, vector(scores), 5);
      expect(hits.map(hit => hit.blockId), question).toEqual(expected);
    }
  } finally {
    client.release();
  }
});

it.skipIf(!url)('serves a saved replacement from the same block before either index rebuilds', async () => {
  const workspace = 'instruction-freshness';
  const page = 'procedure-badge';
  const block = 'restitution';
  const original = 'Déposer le badge au guichet chaque mardi.';
  const replacement = 'Déposer le badge au guichet chaque jeudi.';
  const paraphrase = 'Quand restituer ma carte professionnelle ?';

  // A reproducible semantic match for the paraphrase. PostgreSQL, pgvector, the
  // journal save, the two indexers and the search route all run normally.
  const fixtureEmbed: ReturnType<typeof createEmbeddings> = async (_key, inputs) => inputs.map(input => {
    const vector = Array<number>(1536).fill(0);
    vector[input === paraphrase || input.includes('Déposer le badge') ? 0 : 1] = 1;
    return vector;
  });
  const secret = 'integration-only-secret-for-journal-saves';
  const shell = createShellApp(db, secret, new Set(), undefined, undefined, fixtureEmbed);
  const search = async (query: string) => {
    const response = await shell.request('/api/workspaces/' + workspace + '/search', {
      method: 'POST', headers: {authorization: 'Bearer reader', 'content-type': 'application/json'},
      body: JSON.stringify({query}),
    });
    expect(response.status).toBe(200);
    return (await response.json()).sources;
  };
  const hit = (excerpt: string) => [{id: page, blockId: block, title: '', excerpt}];
  await db.query('INSERT INTO workspaces(id,slug,name) VALUES($1,$1,$1)', [workspace]);
  await db.query("INSERT INTO memberships VALUES($1,'reader','viewer')", [workspace]);
  await db.query("INSERT INTO ai_credentials(scope,owner_id,encrypted_key,embeddings_enabled) VALUES('workspace',$1,$2,true)", [workspace,Buffer.from('fixture')]);
  await db.query("INSERT INTO pages(id,workspace_id,metadata,visibility,content) VALUES($1,$2,'{}','workspace',$3)", [page,workspace,doc(block,original)]);
  const build = async () => {
    while (await indexLexicalPage(db)) {}
    while (await indexNextPage(db, fixtureEmbed, new AbortController().signal)) {}
  };
  await build();
  expect(await search(paraphrase)).toEqual(hit(original));
  expect(await search('mardi')).toEqual(hit(original));

  const saved = await shell.request('/internal/documents/' + page, {
    method: 'PUT',
    headers: {authorization:'Bearer '+secret,'content-type':'application/json','Blok-Doc-Version':'0',
      'Blok-Doc-If-Match':'exact','Blok-Doc-Lineage':'test-journal','Blok-Doc-Sequence':'1',
      'Blok-Doc-Expected-Lineage':'','Blok-Doc-Expected-Sequence':''},
    body: JSON.stringify(doc(block,replacement)),
  });
  expect(saved.status).toBe(200);
  expect(await saved.json()).toEqual({version:'1'});

  // No worker runs between the acknowledged save and these requests. The stale
  // vector is still physically present, so a missing freshness filter is observable.
  expect((await db.query('SELECT text FROM page_chunks WHERE page_id=$1',[page])).rows).toEqual([{text:original}]);
  expect(await search('badge')).toEqual(hit(replacement));
  expect(await search('jeudi')).toEqual(hit(replacement));
  expect(await search('mardi')).toEqual([]);
  expect(await search(paraphrase)).toEqual([]);

  await build();
  expect(await search(paraphrase)).toEqual(hit(replacement));
});

it.skipIf(!url)('applies grants and revocations to linked and inherited titles throughout indexing', async () => {
  const space = 'changing-access';
  const root = 'access-parent', target = 'access-target', guide = 'access-guide';
  const privateParent = 'Titre du parent', linkedTitle = 'Calendrier interne';
  const peer = 'access-peer';
  const indexed: string[] = [];
  const embedFixture: ReturnType<typeof createEmbeddings> = async (_key, inputs, _signal, stage) => {
    if (stage === 'index') indexed.push(...inputs);
    return inputs.map(() => [1,...Array(1535).fill(0)]);
  };
  const api = new Hono().route('/api/:slug/search', createWorkspaceSearch(db, embedFixture));
  async function hits(actor: string) {
    const response = await api.request('/api/'+space+'/search', {method:'POST',
      headers:{authorization:'Bearer '+actor,'content-type':'application/json'},
      body:JSON.stringify({query:'zoologie'})});
    expect(response.status).toBe(200);
    return (await response.json()).sources as {id:string;excerpt:string}[];
  }
  async function rebuild() {
    while (await indexNextPage(db, embedFixture, new AbortController().signal)) {}
  }
  const guideDoc = (note: string) => ({blocks:[
    {id:'guide-note',type:'paragraph',data:{text:note}},
    {id:'guide-link',type:'page-link',data:{pageId:target}},
  ]});
  async function visibility(id:string, value:string) {
    await db.query('UPDATE pages SET visibility=$2 WHERE id=$1',[id,value]);
  }

  await db.query('INSERT INTO workspaces(id,slug,name) VALUES($1,$1,$1)',[space]);
  await db.query('INSERT INTO users(id,email) VALUES($1,$2)',[peer,'peer@fixture.test']);
  await db.query("INSERT INTO sessions(id,user_id,expires_at) VALUES($1,$2,now()+interval '1 hour')",
    [createHash('sha256').update(peer).digest('hex'),peer]);
  await db.query("INSERT INTO memberships VALUES($1,'reader','viewer'),($1,$2,'viewer')",[space,peer]);
  await db.query("INSERT INTO ai_credentials(scope,owner_id,encrypted_key,embeddings_enabled) VALUES('workspace',$1,$2,true)",
    [space,Buffer.from('fixture')]);
  await db.query(`INSERT INTO pages(id,workspace_id,metadata,visibility,content) VALUES
    ($1,$4,$5,'private',null),($2,$4,$6,'inherit',$7),($3,$4,$8,'workspace',$9)`,
    [root,target,guide,space,{title:privateParent},{title:linkedTitle,parentId:root},
     doc('policy','Réunion à midi.'),{title:'Guide'},guideDoc('Consulter la procédure.')]);
  await rebuild();
  expect((await hits(peer)).map(hit=>hit.id)).toEqual([guide]);
  expect((await hits(peer))[0]?.excerpt).not.toContain(linkedTitle);

  // A personal grant changes the target's own search results immediately.
  await db.query("INSERT INTO page_shares(page_id,user_id,level,granted_by) VALUES($1,'reader','view','admin')",[target]);
  expect((await hits('reader')).map(hit=>hit.id)).toContain(target);
  expect((await hits(peer)).map(hit=>hit.id)).not.toContain(target);
  expect((await hits('reader')).find(hit=>hit.id===guide)?.excerpt).not.toContain(linkedTitle);
  await db.query("DELETE FROM page_shares WHERE page_id=$1 AND user_id='reader'",[target]);
  expect((await hits('reader')).map(hit=>hit.id)).not.toContain(target);

  // Open the parent to the space, then close it while a guide rebuild is in flight.
  await visibility(root,'workspace');
  await rebuild();
  expect((await hits(peer)).find(hit=>hit.id===guide)?.excerpt).toContain(linkedTitle);
  await db.query('UPDATE pages SET content=$2 WHERE id=$1',[guide,guideDoc('Nouvelle procédure.')]);
  let release!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  const paused=vi.fn(async (...args: Parameters<typeof embedFixture>) => {
    await gate;
    return embedFixture(...args);
  });
  const worker=indexNextPage(db,paused,new AbortController().signal);
  try {
    await vi.waitFor(()=>expect(paused).toHaveBeenCalled());
    await visibility(root,'private');
    const during=await hits(peer);
    expect(during.map(hit=>hit.id)).not.toContain(target);
    expect(during.some(hit=>hit.excerpt.includes(linkedTitle))).toBe(false);
  } finally {
    release();
    await worker;
  }
  expect((await hits(peer)).some(hit=>hit.excerpt.includes(linkedTitle))).toBe(false);
  await rebuild();
  expect((await hits(peer)).find(hit=>hit.id===guide)?.excerpt).toBe('Nouvelle procédure.');

  // An explicitly workspace-visible child may sit below a private ancestor.
  indexed.length=0;
  await visibility(target,'workspace');
  await db.query('UPDATE pages SET content=$2 WHERE id=$1',[target,doc('policy','Réunion vendredi.')]);
  await rebuild();
  expect(indexed.some(input=>input.includes('Réunion vendredi.'))).toBe(true);
  expect(indexed.some(input=>input.includes(privateParent))).toBe(false);
  expect((await hits(peer)).find(hit=>hit.id===guide)?.excerpt).toContain(linkedTitle);
  await visibility(target,'private');
  expect((await hits(peer)).some(hit=>hit.excerpt.includes(linkedTitle))).toBe(false);
  await rebuild();
  expect((await hits(peer)).find(hit=>hit.id===guide)?.excerpt).toBe('Nouvelle procédure.');
});

it.skipIf(!url)('checks current inherited access for all pages used by a pending answer', async () => {
  const ids = ['eg-parent', 'eg-child', 'eg-missing'];
  const readable = async () => {
    const reply = await post('search/access', {ids});
    expect(reply.status).toBe(200);
    return (await reply.json()).readable.sort();
  };
  await db.query(`INSERT INTO pages(id,workspace_id,metadata,visibility) VALUES
    ('eg-parent','w','{}','workspace'),('eg-child','w','{"parentId":"eg-parent"}','inherit')`);
  expect(await readable()).toEqual(['eg-child','eg-parent']);
  await db.query("UPDATE pages SET visibility='private' WHERE id='eg-parent'");
  expect(await readable()).toEqual([]);
  await db.query("INSERT INTO page_shares(page_id,user_id,level,granted_by) VALUES('eg-child','reader','view','admin')");
  expect(await readable()).toEqual(['eg-child']);
  await db.query("UPDATE pages SET trashed=true WHERE id='eg-child'");
  expect(await readable()).toEqual([]);
  expect((await post('search/access', {ids}, 'expired')).status).toBe(401);
});


it.each(['index','query'] as const)('masks credential text before the %s embedding request', async stage => {
  const input = 'Voir Léa [1] — ' + 'ghp_' + 'bA12'.repeat(9);
  const encrypted_key = sealAiKey(master, 'workspace:w', 'workspace-test-key');
  await createEmbeddings(master, upstream)({workspace_id:'w', encrypted_key}, [input], new AbortController().signal, stage);
  expect(requested.at(-1)).toBe('Voir Léa [1] — [clé masquée]');
});
