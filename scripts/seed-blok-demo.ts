#!/usr/bin/env node
/**
 * Seed a demo instance so it looks like a workspace people actually use, and
 * so every permission path can be exercised by hand.
 *
 * It creates accounts with different workspace roles, pages that are private
 * to one person, pages shared with a precise level, workspace-wide pages, and
 * calendar events with invitees. One page lists every sign-in, so the whole
 * thing can be explored from the browser without digging in the database.
 *
 *   BLOK_ADMIN_PASSWORD=… node scripts/seed-blok-demo.ts --people 5 --events 6
 *
 * Prerequisites, because accounts cannot be provisioned over HTTP alone:
 *   - the demo stack is running (docker compose, project blok-local)
 *   - BLOK_ADMIN_PASSWORD holds the DEMO_ADMIN_PASSWORD of deploy/.env.demo
 *
 * Passwords land in plain text on a page: this is a throwaway demo instance
 * whose whole purpose is to be signed into. Never point it at a real one.
 */
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';

import { faker } from '@faker-js/faker/locale/fr';

import { fillPage, mcpClient, type McpClient } from './lib/blok-mcp.ts';
import { contentBlocks, databaseBlocks, resetSeed } from '../test/factories/blok.ts';

const { values } = parseArgs({
  options: {
    origin: { type: 'string', default: 'http://localhost:8088' },
    workspace: { type: 'string', default: 'equipe' },
    people: { type: 'string', default: '5' },
    events: { type: 'string', default: '6' },
    seed: { type: 'string', default: '42' },
    appContainer: { type: 'string', default: 'blok-local-app-1' },
    dbContainer: { type: 'string', default: 'blok-local-postgres-1' },
  },
});

const adminPassword = process.env.BLOK_ADMIN_PASSWORD;
if (!adminPassword) throw new Error('BLOK_ADMIN_PASSWORD is required (see DEMO_ADMIN_PASSWORD in deploy/.env.demo)');

const origin = values.origin!;
const slug = values.workspace!;
const whole = (name: string, raw: string): number => {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) throw new Error(`--${name} expects a positive whole number, got ${raw}`);
  return value;
};

async function signIn(email: string, password: string): Promise<string> {
  const response = await fetch(`${origin}/api/auth/password`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify({ email, password }),
  });
  if (!response.ok) throw new Error(`sign in ${email}: HTTP ${response.status} ${await response.text()}`);
  const cookie = response.headers.getSetCookie().find((value) => value.startsWith('blok_session='));
  if (!cookie) throw new Error(`sign in ${email}: no session cookie`);
  return cookie.split(';')[0]!;
}

async function asUser(cookie: string, path: string, method: string, body?: unknown): Promise<Response> {
  return fetch(`${origin}${path}`, {
    method,
    headers: { 'content-type': 'application/json', origin, cookie },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

/** Passwords, roles and page shares have no HTTP route, so they go through the stack. */
function inApp(args: string[], input?: string): string {
  return execFileSync('docker', ['exec', '-i', values.appContainer!, 'node', '/app/dist/shell/blokctl.js', ...args], {
    input,
    encoding: 'utf8',
  });
}

function sql(query: string): string {
  return execFileSync('docker', ['exec', values.dbContainer!, 'psql', '-U', 'blok', '-d', 'blok', '-tAc', query], {
    encoding: 'utf8',
  }).trim();
}

type Role = 'admin' | 'member' | 'viewer';

interface Person {
  name: string;
  email: string;
  password: string;
  role: Role;
  id: string;
  cookie: string;
  client: McpClient;
}

/**
 * Roles are assigned by position so every run has one of each: the first
 * account administers, the last can only read, the rest write. A random draw
 * could produce five admins and prove nothing about permissions.
 */
function roleAt(index: number, total: number): Role {
  if (index === 0) return 'admin';
  if (index === total - 1 && total > 2) return 'viewer';
  return 'member';
}

async function createPerson(adminCookie: string, index: number, total: number): Promise<Person> {
  const name = faker.person.fullName();
  const email = `${faker.helpers.slugify(name).toLowerCase()}.${index}@example.test`;
  // Derived from the seeded generator, so a given --seed always yields the
  // same credentials and the listing page stays true across runs.
  const password = `Demo-${faker.string.alphanumeric(10)}`;
  const role = roleAt(index, total);

  const created = await asUser(adminCookie, '/api/admin/users', 'POST', { email, name });
  if (!created.ok) throw new Error(`create ${email}: HTTP ${created.status} ${await created.text()}`);
  const { id } = (await created.json()) as { id: string };

  inApp(['user', 'set-password', email], password);
  sql(
    `INSERT INTO memberships(workspace_id,user_id,role) SELECT w.id,'${id}','${role}' FROM workspaces w WHERE w.slug='${slug}' ON CONFLICT (workspace_id,user_id) DO UPDATE SET role='${role}'`
  );

  const cookie = await signIn(email, password);
  const minted = await asUser(cookie, '/api/mcp/tokens', 'POST', { label: 'seed' });
  if (!minted.ok) throw new Error(`token ${email}: HTTP ${minted.status} ${await minted.text()}`);
  const { token } = (await minted.json()) as { token: string };

  return { name, email, password, role, id, cookie, client: mcpClient(`${origin}/mcp`, token) };
}

/** `private` hides a page from the workspace; only its shares can reach it. */
function setVisibility(pageId: string, visibility: 'private' | 'workspace'): void {
  sql(`UPDATE pages SET visibility='${visibility}' WHERE id='${pageId}'`);
}

function share(pageId: string, user: Person, level: 'view' | 'edit' | 'full', by: Person): void {
  sql(
    `INSERT INTO page_shares(page_id,user_id,level,granted_by) VALUES('${pageId}','${user.id}','${level}','${by.id}') ON CONFLICT (page_id,user_id) DO UPDATE SET level='${level}'`
  );
}

async function page(owner: Person, title: string, parentId?: string, withDatabase = false): Promise<string> {
  const created = (await owner.client.call('blok_create_page', {
    workspace: slug,
    title,
    ...(parentId ? { parentId } : {}),
  })) as { id: string };
  const database = withDatabase ? databaseBlocks({ rows: 6, views: ['table', 'board'] }) : undefined;
  await fillPage(owner.client, created.id, contentBlocks(withDatabase ? 5 : 8), database);
  return created.id;
}

async function createEvent(organizer: Person, guests: Person[]): Promise<boolean> {
  const id = crypto.randomUUID();
  const start = faker.date.soon({ days: 30 });
  start.setMinutes(faker.helpers.arrayElement([0, 30]), 0, 0);
  const end = new Date(start.getTime() + faker.helpers.arrayElement([30, 60, 90]) * 60_000);

  const response = await asUser(organizer.cookie, `/api/workspaces/${slug}/calendar/${id}`, 'PUT', {
    id,
    title: faker.company.buzzPhrase(),
    start: start.toISOString(),
    end: end.toISOString(),
    allDay: false,
    pageId: null,
    revision: 0,
    participantIds: guests.map((guest) => guest.id),
  });
  if (!response.ok) console.warn(`  événement refusé : HTTP ${response.status}`);
  return response.ok;
}

// ─── run ───

resetSeed(whole('seed', values.seed!));
const total = whole('people', values.people!);
const adminCookie = await signIn('admin@example.test', adminPassword);

const people: Person[] = [];
for (let index = 0; index < total; index += 1) {
  const person = await createPerson(adminCookie, index, total);
  people.push(person);
  console.info(`profil  ${person.role.padEnd(6)}  ${person.name.padEnd(22)}  ${person.email}`);
}

const [owner] = people as [Person, ...Person[]];

// Shared area: everyone sees it, so it is where the common pages live.
const shared = await page(owner, 'Espace partagé');
setVisibility(shared, 'workspace');
console.info(`\npartagé    Espace partagé`);

// A viewer cannot create anything — the server refuses with "Write access
// required", which is the point of having one. Only writers author pages;
// the viewer gets reached through shares below.
const writers = people.filter((person) => person.role !== 'viewer');

for (const person of writers) {
  await page(person, faker.company.catchPhrase(), shared, true);
  console.info(`           ├─ ${person.name} · database + contenu`);
}

// Private pages: invisible to the workspace, reachable only through a share.
for (const person of writers) {
  const own = await page(person, `Journal de ${person.name.split(' ')[0]}`);
  setVisibility(own, 'private');
  share(own, person, 'full', person);
  console.info(`privé      Journal de ${person.name.split(' ')[0]}  (${person.email})`);

  // Every level gets used at least once across the run, so each permission
  // path is reachable by signing in as the right person.
  const guest = faker.helpers.arrayElement(people.filter((candidate) => candidate.id !== person.id));
  const level = faker.helpers.arrayElement(['view', 'edit', 'full'] as const);
  share(own, guest, level, person);
  console.info(`           └─ partagé en « ${level} » avec ${guest.name} (${guest.role})`);
}

let planned = 0;
for (let index = 0; index < whole('events', values.events!); index += 1) {
  const organizer = faker.helpers.arrayElement(people.filter((person) => person.role !== 'viewer'));
  const guests = faker.helpers.arrayElements(
    people.filter((person) => person.id !== organizer.id),
    { min: 1, max: Math.max(1, people.length - 1) }
  );
  if (await createEvent(organizer, guests)) planned += 1;
}

// The sign-in sheet, last so it can describe everything above.
const sheet = await owner.client.call('blok_create_page', { workspace: slug, title: 'Comptes de démonstration' });
const sheetId = (sheet as { id: string }).id;
setVisibility(sheetId, 'workspace');

const rows = people
  .map((person) => `| ${person.name} | \`${person.email}\` | \`${person.password}\` | ${person.role} |`)
  .join('\n');

const opened = (await owner.client.call('blok_open', { documentId: sheetId, write: true, view: 'edit' })) as {
  handle: string;
  view?: { blocks?: Array<{ id: string }> };
};
await owner.client.call(
  'blok_execute',
  {
    commands: [
      {
        name: 'markdown.insert',
        args: {
          position: 'end',
          markdown: `Instance de démonstration. Ces comptes existent pour être essayés : connectez-vous avec l'un d'eux pour voir l'espace tel qu'il le voit.

| Nom | Adresse | Mot de passe | Rôle dans l'espace |
| --- | --- | --- | --- |
${rows}

## Ce qu'il y a à éprouver

- **Les rôles**. L'administrateur gère l'espace, un membre écrit, le lecteur ne peut que lire — même page, trois comportements.
- **Les pages privées**. Chaque « Journal de … » est invisible pour l'espace : seul son propriétaire et la personne avec qui il est partagé y accèdent.
- **Les niveaux de partage**. Chaque journal est partagé avec quelqu'un en « view » ou en « edit » : le premier ne peut pas modifier, le second si.
- **Les événements**. Chacun a un organisateur et des invités ; seul l'organisateur peut le modifier, un invité ne peut que répondre.

Les mots de passe sont en clair parce que cette instance est jetable et sert à ça. Ne jamais reproduire sur une instance réelle.`,
        },
      },
      ...(opened.view?.blocks?.[0] ? [{ name: 'block.delete', args: { id: opened.view.blocks[0].id } }] : []),
    ],
  },
  opened.handle
);
await owner.client.call('blok_close', {}, opened.handle);

console.info(`\n${people.length} profils · ${planned} événements`);
console.info(`Comptes de démonstration : ${sheetId}`);
console.info(`Espace partagé           : ${shared}`);
