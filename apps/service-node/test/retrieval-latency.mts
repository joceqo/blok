// From apps/service-node: SHELL_TEST_DATABASE_URL=... npx tsx test/retrieval-latency.mts
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Hono } from 'hono';
import pg from 'pg';
import { hashSecret } from '../src/auth/codes.ts';
import { indexLexicalPage } from '../src/shell/lexical-index.ts';
import { createWorkspaceSearch } from '../src/shell/workspace-search.ts';

const connectionString = process.env.SHELL_TEST_DATABASE_URL;
if (!connectionString) throw Error('SHELL_TEST_DATABASE_URL must point to a test database');
const schema = 'rag_bench_' + randomUUID().replaceAll('-', '');
const db = new pg.Pool({ connectionString, options: '-csearch_path=' + schema + ' -c jit=off' });
const app = new Hono().route('/s/:slug', createWorkspaceSearch(db));
async function sample(questions: string[], fuzzy = false) {
  const times: number[] = [];
  for (let i = 0; i < 35; i++) {
    const start = performance.now();
    const response = await app.request('/s/demo', {
      method: 'POST',
      headers: { authorization: 'Bearer reader', 'content-type': 'application/json' },
      body: JSON.stringify({ query: questions[i % questions.length] }),
    });
    if (response.status !== 200) throw Error('Search returned ' + response.status);
    const { sources } = await response.json();
    if (fuzzy && sources[0]?.match !== 'fuzzy') throw Error('Missing fuzzy match');
    if (i >= 5) times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  return { p50_ms: Number(times[14]!.toFixed(1)), p95_ms: Number(times[28]!.toFixed(1)) };
}
try {
  await db.query('CREATE SCHEMA ' + schema);
  await db.query(await readFile(new URL('../../service/schema.sql', import.meta.url), 'utf8'));
  await db.query(
    "INSERT INTO workspaces(id,slug,name) VALUES('w','demo','Demo'); INSERT INTO users(id,email) VALUES('u','reader@example.test'); INSERT INTO memberships VALUES('w','u','viewer')",
  );
  await db.query("INSERT INTO sessions(id,user_id,expires_at) VALUES($1,'u',now()+interval '1 hour')", [
    hashSecret('reader'),
  ]);
  const questions = [
    'badge de sortie',
    'remis au guichet',
    'télescope absent',
    'relire les décisions',
    'dossier 12',
  ];
  let count = 0;
  for (const size of [201, 1001, 3001]) {
    for (let i = count; i < size; i++) {
      const blocks = Array.from({ length: 15 }, (_, j) => ({
        id: 'b' + i + '-' + j,
        type: 'paragraph',
        data: {
          text: [
            {
              text:
                j === 4 && i % 13 === 0
                  ? 'Le badge de sortie est remis au guichet.'
                  : 'Les responsables relisent le dossier de la semaine et consignent les décisions.',
            },
          ],
        },
      }));
      await db.query(
        "INSERT INTO pages(id,workspace_id,metadata,visibility,content) VALUES($1,'w',$2,'workspace',$3)",
        ['p' + i, { title: 'Dossier ' + i }, { blocks }],
      );
    }
    count = size;
    const start = performance.now();
    while (await indexLexicalPage(db)) {}
    const backfill_ms = Math.round(performance.now() - start);
    await db.query(
      'ANALYZE pages; ANALYZE page_lexical_blocks; ANALYZE page_lexical_state; ANALYZE page_lexical_terms',
    );
    console.log(
      JSON.stringify({
        pages: size,
        blocks: size * 15,
        samples: 30,
        backfill_ms,
        indexed: await sample(questions),
        fuzzy: await sample(['guicchet'], true),
      }),
    );
  }
} finally {
  try {
    await db.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
  } finally {
    await db.end();
  }
}
