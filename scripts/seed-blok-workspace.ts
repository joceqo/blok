#!/usr/bin/env node
/**
 * Fill a Blok workspace with a seeded tree of pages, through the MCP server.
 *
 * Unlike `seed-blok.ts`, which only prints a document, this one writes: a
 * parent page and several children, each with its own content, so the result
 * looks like a workspace someone has been using rather than one empty page.
 *
 *   BLOK_MCP_TOKEN=… node scripts/seed-blok-workspace.ts --workspace local
 *
 * The token never lives in this file. Create one in Blok under Settings →
 * MCP access, and pass it in the environment.
 */
import { parseArgs } from 'node:util';

import { faker } from '@faker-js/faker/locale/fr';

import { contentBlocks, databaseBlocks, resetSeed } from '../test/factories/blok.ts';

const { values } = parseArgs({
  options: {
    workspace: { type: 'string', default: 'local' },
    url: { type: 'string', default: process.env.BLOK_MCP_URL ?? 'http://127.0.0.1:51395/mcp' },
    pages: { type: 'string', default: '4' },
    seed: { type: 'string', default: '42' },
    title: { type: 'string', default: 'Espace de démonstration' },
  },
});

const token = process.env.BLOK_MCP_TOKEN;
if (!token) throw new Error('BLOK_MCP_TOKEN is required: create one under Settings → MCP access');

let nextId = 0;

/** One MCP tool call. The server answers as SSE, so the last data line wins. */
async function call(name: string, args: Record<string, unknown>, handle?: string): Promise<unknown> {
  const headers: Record<string, string> = {
    authorization: `Bearer ${token}`,
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  };
  // The schema marks `handle` as a header, but this server reads it from the
  // arguments too; sending both is what actually gets accepted.
  if (handle) headers['blok-handle'] = handle;
  const payloadArgs = handle ? { ...args, handle } : args;

  // WORKAROUND: this MCP endpoint answers 400 with an empty body on every
  // other request, whatever the tool, the arguments or the delay between
  // calls — measured as a strict 200/400/200/400 alternation. The cause is
  // not understood yet; one retry is enough to get through. Remove this once
  // the server stops alternating.
  let response: Response | undefined;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    response = await fetch(values.url!, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: ++nextId, method: 'tools/call', params: { name, arguments: payloadArgs } }),
    });
    if (response.ok) break;
    if (response.status !== 400) break;
  }
  if (!response?.ok) throw new Error(`${name}: HTTP ${response?.status} ${await response?.text()}`);

  const body = await response.text();
  const lines = body.split('\n').filter((line) => line.startsWith('data: '));
  const payload = JSON.parse(lines.length ? lines[lines.length - 1]!.slice(6) : body);
  if (payload.error) throw new Error(`${name}: ${JSON.stringify(payload.error)}`);

  const text = payload.result?.content?.[0]?.text;
  if (payload.result?.isError) throw new Error(`${name}: ${text}`);
  try {
    return typeof text === 'string' ? JSON.parse(text) : payload.result;
  } catch {
    return text;
  }
}

/**
 * One child page. Everything is drawn from the generator, titles included: a
 * hand-written list would make every seeded workspace identical, which is the
 * opposite of what a seed is for.
 */
function title(): string {
  return faker.helpers.arrayElement([
    () => faker.commerce.department(),
    () => faker.company.catchPhrase(),
    () => faker.company.buzzPhrase(),
    () => `${faker.word.noun()} ${faker.date.month()}`,
  ])();
}

/**
 * Which pages carry a database. Drawing per page independently lets a run
 * come out with none at all — eight pages gave exactly one — and a demo
 * without a database shows nothing of what the product does. So a third of
 * them are picked up front, at random but never zero.
 */
function withDatabases(pages: number): Set<number> {
  const every = Array.from({ length: pages }, (_, index) => index);
  return new Set(faker.helpers.arrayElements(every, Math.max(1, Math.round(pages / 3))));
}

async function fill(pageId: string, withDatabase: boolean): Promise<void> {
  const opened = (await call('blok_open', { documentId: pageId, write: true, view: 'edit' })) as {
    handle: string;
    view?: { blocks?: Array<{ id: string }> };
  };
  const commands: Array<Record<string, unknown>> = [];

  if (withDatabase) {
    const { database, rows } = databaseBlocks({ rows: 6, views: ['table', 'board'] });
    commands.push({
      name: 'block.insert',
      args: { type: 'database', position: 'end', data: database.data, id: database.id },
    });
    // A database places its own children: `block.insert` with it as parent is
    // refused (SELF_PLACED_PARENT). Rows go in through the tool's own command.
    for (const row of rows) {
      commands.push({ name: 'database.addRow', args: { id: database.id, values: row.data.properties } });
    }
  }

  for (const block of contentBlocks(withDatabase ? 5 : 11)) {
    commands.push({
      name: 'block.insert',
      args: {
        type: block.type,
        position: 'end',
        data: block.data,
        // A callout carries its prose as a child block, so it has to travel.
        ...(block.children?.length ? { children: block.children.map(({ type, data }) => ({ type, data })) } : {}),
      },
    });
  }

  // The page starts with one empty paragraph; drop it so the seeded content
  // is not preceded by a blank line on every page.
  const blank = opened.view?.blocks?.[0];
  if (blank) commands.push({ name: 'block.delete', args: { id: blank.id } });

  await call('blok_execute', { commands }, opened.handle);
  await call('blok_close', {}, opened.handle);
}

resetSeed(Number(values.seed));
const wanted = Math.max(1, Math.min(50, Number(values.pages)));

const root = (await call('blok_create_page', { workspace: values.workspace, title: values.title })) as { id: string };
await fill(root.id, false);

const carriers = withDatabases(wanted);

for (let index = 0; index < wanted; index += 1) {
  const name = title();
  const database = carriers.has(index);
  const child = (await call('blok_create_page', {
    workspace: values.workspace,
    title: name,
    parentId: root.id,
  })) as { id: string };
  await fill(child.id, database);
  console.info(`  ${database ? 'database +' : '          '} contenu  →  ${name}`);
}

console.info(`\nPage racine : ${root.id}`);
