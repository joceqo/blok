import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Hono } from 'hono';
import pg from 'pg';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { sealAiKey } from './ai-crypto.ts';
import { LOCAL_QUERY_PREFIX, PROFILES } from './embedding-profiles.ts';
import { createEmbeddings, embeddingProgress, indexNextPage, PROJECTION, setEmbeddingProvider } from './embeddings.ts';
import { createHostedAi } from './hosted-ai.ts';
import { indexLexicalPage } from './lexical-index.ts';
import { sealPageContent } from './sealed-pages.ts';
import { ensureVectorIndex } from './vector-index.ts';
import { createWorkspaceSearch } from './workspace-search.ts';
import { mcpBackend } from './hosted-mcp.ts';
import { hashSecret } from '../auth/codes.ts';

/**
 * The two embedding providers against PostgreSQL and pgvector: OpenAI, and the model that runs on
 * this Mac. A private (sealed) page never reaches either of them.
 */
const url = process.env.VECTOR_TEST_DATABASE_URL;
const schema = 'test_providers_' + randomUUID().replaceAll('-', '');
const db = new pg.Pool({ connectionString: url, options: '-csearch_path=' + schema + ',public -c jit=off' });
const master = Buffer.alloc(32, 7);
const envelope = { v: 1, alg: 'AES-256-GCM', iv: 'aXZpdml2aXZpdml2', ct: 'Y2hpZmZyw6k=' };
const secretText = 'Cardiologue jeudi à 9h';

const sentToOpenAi: string[] = [];
const openAi = vi.fn(async (_endpoint: string | URL | Request, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body));
  sentToOpenAi.push(...body.input);
  return Response.json({ data: body.input.map((_: string, index: number) => ({ index, embedding: [1, ...Array(1535).fill(0)] })) });
});
// The model on this Mac, reduced to a rule: a passage or question about the badge points one way.
const sentToLocal: string[] = [];
const local = {
  embed: vi.fn(async (inputs: string[]) => {
    sentToLocal.push(...inputs);
    return inputs.map((input) => {
      const vector = Array<number>(1024).fill(0);
      vector[/badge|rendre/i.test(input) ? 0 : 1] = 1;
      return vector;
    });
  }),
  status: () => ({ engine: true, model: true }),
};
const embed = createEmbeddings(master, openAi, undefined, local);
const run = async () => {
  while (await indexNextPage(db, embed, new AbortController().signal)) { /* drain */ }
};
const app = new Hono()
  .route('/api/:slug/ai', createHostedAi(db, openAi, async () => master, true, local))
  .route('/api/:slug/search', createWorkspaceSearch(db, embed));
const call = (path: string, user: string, method = 'GET', body?: object) =>
  app.request('/api/demo/' + path, {
    method, headers: { authorization: 'Bearer ' + user, 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  });
const doc = (id: string, text: string) => JSON.stringify({ blocks: [{ id, type: 'paragraph', data: { text: [{ text }] } }] });
const chunks = async (table: string, page: string) =>
  (await db.query(`SELECT text FROM ${table} WHERE page_id=$1`, [page])).rows.map((row) => row.text);

beforeAll(async () => {
  if (!url) return;
  await db.query('CREATE SCHEMA ' + schema);
  await db.query(await readFile(new URL('../../../service/schema.sql', import.meta.url), 'utf8'));
  expect(await ensureVectorIndex(db, PROJECTION)).toBe(true);
  await db.query("INSERT INTO workspaces(id,slug,name) VALUES('w','demo','Demo')");
  await db.query("INSERT INTO users(id,email) VALUES('admin','a@test'),('reader','r@test')");
  await db.query("INSERT INTO memberships VALUES('w','admin','admin'),('w','reader','viewer')");
  for (const user of ['admin', 'reader'])
    await db.query("INSERT INTO sessions(id,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')",
      [createHash('sha256').update(user).digest('hex'), user]);
  await db.query("INSERT INTO ai_credentials(owner_id,scope,encrypted_key,embeddings_enabled) VALUES('w','workspace',$1,true)",
    [sealAiKey(master, 'workspace:w', 'workspace-test-key')]);
});
afterAll(async () => {
  if (url) await db.query('DROP SCHEMA ' + schema + ' CASCADE');
  await db.end();
});

it.skipIf(!url)('never sends a sealed page to OpenAI nor keeps a passage of it', async () => {
  await db.query("INSERT INTO pages(id,workspace_id,metadata,visibility,content) VALUES('sealed','w',$1,'workspace',$2),('open','w',$3,'workspace',$4)",
    [{ title: 'Santé' }, doc('s', secretText), { title: 'Matériel' }, doc('o', 'Rendre le portable.')]);
  await sealPageContent(db, 'sealed', envelope);
  await run();

  expect(sentToOpenAi.some((input) => input.includes('Rendre le portable'))).toBe(true);
  expect(sentToOpenAi.filter((input) => /Page privée|Santé|Cardiologue/.test(input))).toEqual([]);
  expect(await chunks('page_chunks', 'sealed')).toEqual([]);
  // The job is settled, not stuck: the progress counts the page as done.
  expect(await embeddingProgress(db, 'w')).toMatchObject({ provider: 'openai', pages: 2, done: 2 });
});

it.skipIf(!url)('drops the passages a worker computed while the page was being sealed', async () => {
  await db.query("INSERT INTO pages(id,workspace_id,metadata,visibility,content) VALUES('racing','w',$1,'workspace',$2)",
    [{ title: 'Rendez-vous' }, doc('r', secretText)]);
  const sealing = createEmbeddings(master, async (endpoint, init) => {
    await sealPageContent(db, 'racing', envelope);
    return openAi(endpoint, init);
  });
  while (await indexNextPage(db, sealing, new AbortController().signal)) { /* drain */ }
  await run();

  expect(await chunks('page_chunks', 'racing')).toEqual([]);
});

it.skipIf(!url)('sealing removes the passages of both providers at once', async () => {
  await db.query("INSERT INTO pages(id,workspace_id,metadata,visibility,content) VALUES('both','w','{}','workspace',$1)", [doc('b', secretText)]);
  await db.query(`INSERT INTO page_chunks(id,page_id,workspace_id,chunk_index,text,model,page_version) VALUES('c1','both','w',0,$1,'x',0)`, [secretText]);
  await db.query(`INSERT INTO page_chunks_1024(id,page_id,workspace_id,chunk_index,text,model,page_version) VALUES('c2','both','w',0,$1,'x',0)`, [secretText]);

  await sealPageContent(db, 'both', envelope);

  expect(await chunks('page_chunks', 'both')).toEqual([]);
  expect(await chunks('page_chunks_1024', 'both')).toEqual([]);
});

it.skipIf(!url)('indexes with the model on this Mac into its own table, then answers a paraphrase', async () => {
  await db.query("INSERT INTO pages(id,workspace_id,metadata,visibility,content) VALUES('depart','w',$1,'workspace',$2)",
    [{ title: 'Départ' }, doc('d', 'Déposer le badge au guichet.')]);
  sentToOpenAi.length = 0;
  expect((await call('ai/embeddings', 'reader', 'PUT', { provider: 'local' })).status).toBe(403);
  expect((await call('ai/embeddings', 'admin', 'PUT', { provider: 'local' })).status).toBe(200);
  // A provider change re-reads every page, and the other provider's vectors go.
  expect(await embeddingProgress(db, 'w')).toMatchObject({ provider: 'local', done: 0 });
  expect((await db.query("SELECT 1 FROM page_chunks WHERE workspace_id='w'")).rowCount).toBe(0);

  while (await indexLexicalPage(db)) { /* drain */ }
  await run();

  expect(sentToOpenAi).toEqual([]);
  expect(sentToLocal.filter((input) => /Page privée|Cardiologue/.test(input))).toEqual([]);
  expect(await chunks('page_chunks_1024', 'depart')).toEqual(['Déposer le badge au guichet.']);
  const progress = await embeddingProgress(db, 'w');
  expect(progress).toMatchObject({ provider: 'local', done: progress.pages });
  expect(await (await call('ai/embeddings', 'admin')).json()).toMatchObject({
    provider: 'local', local: { engine: true, model: true }, index: { pages: progress.pages, done: progress.pages },
  });

  sentToLocal.length = 0;
  const response = await call('search', 'reader', 'POST', { query: 'Que rendre en partant ?' });
  expect((await response.json()).sources.map((hit: { id: string }) => hit.id)).toContain('depart');
  // The question carries the model's retrieval instruction; a passage never does.
  expect(sentToLocal).toEqual([LOCAL_QUERY_PREFIX + 'Que rendre en partant ?']);
});

it.skipIf(!url)('switching back to OpenAI re-reads every page into the 1536 table', async () => {
  expect((await call('ai/embeddings', 'admin', 'PUT', { provider: 'openai' })).status).toBe(200);
  expect((await db.query("SELECT 1 FROM page_chunks_1024 WHERE workspace_id='w'")).rowCount).toBe(0);
  await run();

  expect(await chunks('page_chunks', 'depart')).toEqual(['Déposer le badge au guichet.']);
  expect((await db.query('SELECT DISTINCT model FROM page_chunks')).rows).toEqual([{ model: PROFILES.openai.projection }]);
  expect(await embeddingProgress(db, 'w')).toMatchObject({ provider: 'openai' });
});

it.skipIf(!url)('turning the search off stops the index, and OpenAI without a key is refused', async () => {
  expect((await call('ai/embeddings', 'admin', 'PUT', { provider: 'off' })).status).toBe(200);
  expect(await (await call('ai/embeddings', 'admin')).json()).toMatchObject({ provider: 'off' });
  await db.query("UPDATE pages SET content=$1 WHERE id='depart'", [doc('d', 'Rendre la clé.')]);
  sentToOpenAi.length = 0;
  await run();
  expect(sentToOpenAi).toEqual([]);

  await db.query("UPDATE ai_credentials SET encrypted_key=NULL WHERE owner_id='w'");
  expect((await call('ai/embeddings', 'admin', 'PUT', { provider: 'openai' })).status).toBe(409);
  expect((await call('ai/embeddings', 'admin', 'PUT', { provider: 'local' })).status).toBe(200);
});

it.skipIf(!url)('blok_search over MCP finds the paraphrase too, as the chat does', async () => {
  // The previous test left the workspace on the local model; give it a complete index.
  await db.query("UPDATE pages SET content=$1 WHERE id='depart'", [doc('d', 'Déposer le badge au guichet.')]);
  while (await indexLexicalPage(db)) { /* drain */ }
  await run();
  await db.query("INSERT INTO mcp_tokens(id,user_id,label,expires_at) VALUES($1,'reader','test',now()+interval '1 hour')", [hashSecret('robot')]);
  const result = await mcpBackend(db, 'http://127.0.0.1:1', undefined, undefined, embed)
    .call('mcp:' + hashSecret('robot'), 'blok_search', { workspace: 'demo', query: 'Que rendre en partant ?' });

  expect(JSON.parse(result.content[0]!.text).sources.map((hit: { id: string }) => hit.id)).toContain('depart');
});

it.skipIf(!url)('blok_search keeps the ten hybrid hits it asks for, the chat its five', async () => {
  // Twelve pages both paths find: the words match each one and the model points them all one way.
  for (let i = 0; i < 12; i++)
    await db.query("INSERT INTO pages(id,workspace_id,metadata,visibility,content) VALUES($1,'w',$2,'workspace',$3)",
      ['badge-' + i, { title: 'Badge ' + i }, doc('b' + i, 'Rendre le badge numéro ' + i + ' au guichet.')]);
  while (await indexLexicalPage(db)) { /* drain */ }
  await run();
  sentToLocal.length = 0;

  const result = await mcpBackend(db, 'http://127.0.0.1:1', undefined, undefined, embed)
    .call('mcp:' + hashSecret('robot'), 'blok_search', { workspace: 'demo', query: 'badge' });
  const chat = await call('search', 'reader', 'POST', { query: 'badge' });

  // Both answers went through the model, so both are hybrid.
  expect(sentToLocal).toEqual([LOCAL_QUERY_PREFIX + 'badge', LOCAL_QUERY_PREFIX + 'badge']);
  expect(JSON.parse(result.content[0]?.text ?? '{}').sources).toHaveLength(10);
  expect((await chat.json()).sources).toHaveLength(5);
});
