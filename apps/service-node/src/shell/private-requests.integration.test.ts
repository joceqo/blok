import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {hintKey} from './private-page-hints.ts';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { hashSecret } from '../auth/codes.ts';
import { mcpBackend } from './hosted-mcp.ts';
import { PrivateRequests, privateRequestRoutes, REFUSAL_COOLDOWN, type AppAnswer, type AppMessage } from './private-requests.ts';
import { sealPageContent, UNLOCKED_TTL, UnlockedPages } from './sealed-pages.ts';

const url = process.env.SHELL_TEST_DATABASE_URL;
const envelope = { v: 1, alg: 'AES-256-GCM', iv: 'aXZpdml2aXZpdml2', ct: 'Y2hpZmZyw6k=' };
const plain = JSON.stringify({ title: 'Bilan sanguin', blocks: [{ id: 'b', type: 'paragraph', data: { text: 'Ferritine basse' } }] });
type Asked = Extract<AppMessage, { type: 'request' }>;

describe.skipIf(!url)('An agent asks for a private page', () => {
  const schema = 'privreq_' + randomUUID().replaceAll('-', '');
  const admin = new pg.Pool({ connectionString: url });
  const db = new pg.Pool({ connectionString: url, options: '-csearch_path=' + schema + ',public -c jit=off' });
  const principal = 'mcp:' + hashSecret('robot');
  const window = { actor: 'author', workspace: 'w', session: 'app', enabled: true };
  let clock = 0;
  let unlocked: UnlockedPages;
  let requests: PrivateRequests;
  let asked: Asked[];
  let unmount: (() => void) | undefined;

  /** The Blok app, as the server sees it: it is asked, and it answers. */
  const app = (react: (message: Asked) => AppAnswer | undefined | Promise<AppAnswer | undefined>, enabled = true) => {
    unmount?.();
    unmount = requests.mount({ ...window, enabled }, (message) => {
      if (message.type !== 'request') return;
      asked.push(message);
      void Promise.resolve(react(message)).then((answer) => { if (answer) requests.answer(window, message.id, answer); });
    });
  };
  const tool = async (name: string, args: Record<string, unknown>) => {
    const result = await mcpBackend(db, 'http://127.0.0.1:17777', unlocked, requests).call(principal, name, args);
    return { isError: Boolean(result.isError), text: result.content[0]!.text };
  };
  const sealed = async (id: string) =>
    Boolean((await db.query("SELECT 1 FROM pages WHERE id=$1 AND content ? 'sealed'", [id])).rowCount);

  beforeAll(async () => {
    await admin.query('CREATE SCHEMA ' + schema);
    await db.query(await readFile(new URL('../../../service/schema.sql', import.meta.url), 'utf8'));
    await db.query("INSERT INTO workspaces(id,slug,name) VALUES ('w','ws','Workspace')");
    await db.query("INSERT INTO users(id,email) VALUES('author','author@test')");
    await db.query("INSERT INTO memberships VALUES('w','author','member')");
    await db.query("INSERT INTO sessions(id,user_id,expires_at) VALUES($1,'author',now()+interval '1 hour')", [hashSecret('app')]);
    await db.query("INSERT INTO mcp_tokens(id,user_id,label,expires_at) VALUES($1,'author','Claude <b>perso</b>',now()+interval '1 hour')", [hashSecret('robot')]);
  });
  beforeEach(async () => {
    clock = 0;
    unlocked = new UnlockedPages(() => clock);
    requests = new PrivateRequests({ now: () => clock, timeout: 40, log: () => undefined });
    asked = [];
    unmount = undefined;
    await db.query('DELETE FROM page_shares');
    await db.query('DELETE FROM pages');
    await db.query("INSERT INTO pages(id,workspace_id,metadata,content,visibility) VALUES ('s','w','{}',$1,'workspace'),('clear','w','{}',$1,'workspace')", [plain]);
    await sealPageContent(db, 's', envelope);
  });
  afterAll(async () => {
    await db.end();
    await admin.query('DROP SCHEMA ' + schema + ' CASCADE');
    await admin.end();
  });

  describe('blok_request_unlock', () => {
    it('unlocks the page once the app approved, and shows who asks and why', async () => {
      app((message) => { unlocked.put(message.page, { title: 'Bilan sanguin', blocks: [] }); return 'approved'; });

      const answer = await tool('blok_request_unlock', { page: 's', reason: '  Ajouter le résultat\ndu jour ' });

      expect(answer.isError).toBe(false);
      expect(JSON.parse(answer.text)).toMatchObject({ status: 'unlocked', page: 's' });
      expect(asked).toMatchObject([{ kind: 'unlock', page: 's', agent: 'Claude <b>perso</b>', reason: 'Ajouter le résultat du jour' }]);
      expect(JSON.parse((await tool('blok_read_private', { page: 's' })).text)).toMatchObject({ title: 'Bilan sanguin' });
    });

    it('does not take the app at its word: approved without an unlocked page is a failure', async () => {
      app(() => 'approved');

      expect((await tool('blok_request_unlock', { page: 's', reason: 'Lire' })).isError).toBe(true);
      expect((await tool('blok_read_private', { page: 's' })).isError).toBe(true);
    });

    it('answers at once when the page is already unlocked', async () => {
      unlocked.put('s', { title: 'Bilan sanguin', blocks: [] });
      app(() => 'refused');

      expect(JSON.parse((await tool('blok_request_unlock', { page: 's', reason: 'Lire' })).text)).toMatchObject({ status: 'unlocked' });
      expect(asked).toEqual([]);
    });

    it('says refused, then keeps quiet for five minutes', async () => {
      app(() => 'refused');
      const refused = await tool('blok_request_unlock', { page: 's', reason: 'Lire' });
      expect(refused.isError).toBe(true);
      expect(refused.text).toMatch(/refused/i);

      app((message) => { unlocked.put(message.page, { title: '', blocks: [] }); return 'approved'; });
      const early = await tool('blok_request_unlock', { page: 's', reason: 'Lire' });
      expect(early.isError).toBe(true);
      expect(early.text).toMatch(/5 minutes/);
      expect(asked).toHaveLength(1);

      clock += REFUSAL_COOLDOWN;
      expect((await tool('blok_request_unlock', { page: 's', reason: 'Lire' })).isError).toBe(false);
    });

    it('says no answer when the person does not respond, and unlocks nothing', async () => {
      app(() => undefined);
      const answer = await tool('blok_request_unlock', { page: 's', reason: 'Lire' });

      expect(answer.isError).toBe(true);
      expect(answer.text).toMatch(/no answer/i);
      expect((await tool('blok_read_private', { page: 's' })).isError).toBe(true);
    });

    it('says the app is not open', async () => {
      const answer = await tool('blok_request_unlock', { page: 's', reason: 'Lire' });

      expect(answer.isError).toBe(true);
      expect(answer.text).toMatch(/not open/i);
    });

    it('needs a reason, a private page, and a page the token can read', async () => {
      app(() => 'approved');

      expect((await tool('blok_request_unlock', { page: 's', reason: ' \n ' })).text).toMatch(/reason/i);
      expect((await tool('blok_request_unlock', { page: 'clear', reason: 'Lire' })).isError).toBe(true);
      expect((await tool('blok_request_unlock', { page: 'nowhere', reason: 'Lire' })).isError).toBe(true);
      expect(asked).toEqual([]);
    });
  });

  describe('blok_make_private', () => {
    it('seals the page once the app approved and encrypted it', async () => {
      app(async (message) => { await sealPageContent(db, message.page, envelope); return 'approved'; });

      const answer = await tool('blok_make_private', { page: 'clear', reason: 'Données de santé' });

      expect(answer.isError).toBe(false);
      expect(asked).toMatchObject([{ kind: 'make-private', page: 'clear', reason: 'Données de santé' }]);
      expect(await sealed('clear')).toBe(true);
    });

    it('leaves the page as it was after a refusal', async () => {
      app(() => 'refused');

      expect((await tool('blok_make_private', { page: 'clear', reason: 'Santé' })).text).toMatch(/refused/i);
      expect(await sealed('clear')).toBe(false);
    });

    it('fails when the app says approved but the page is still plain', async () => {
      app(() => 'approved');

      expect((await tool('blok_make_private', { page: 'clear', reason: 'Santé' })).isError).toBe(true);
    });

    it('has nothing to do on a page that is already private', async () => {
      app(() => 'approved');

      expect((await tool('blok_make_private', { page: 's', reason: 'Santé' })).text).toMatch(/already private/i);
      expect(asked).toEqual([]);
    });
  });

  describe('blok_create_page with private: true', () => {
    it('creates the page sealed with its title in the clear, and nothing else', async () => {
      app(async (message) => { await sealPageContent(db, message.page, envelope); return 'approved'; });

      const answer = await tool('blok_create_page', { workspace: 'ws', title: 'Arrêt maladie', private: true, reason: 'Suivi médical' });
      const created = JSON.parse(answer.text);

      expect(answer.isError).toBe(false);
      expect(created).toMatchObject({ title: 'Arrêt maladie', private: true });
      expect(asked).toMatchObject([{ kind: 'make-private', page: created.id, title: 'Arrêt maladie', fresh: true, reason: 'Suivi médical' }]);
      expect(await sealed(created.id)).toBe(true);
      const { rows: [row] } = await db.query<{ title: string; content: string }>("SELECT metadata->>'title' AS title, content::text AS content FROM pages WHERE id=$1", [created.id]);
      expect(row).toMatchObject({ title: 'Arrêt maladie' });
      expect(row!.content).not.toMatch(/Arrêt maladie/);
    });

    it('gives the new page its emoji, private or not', async () => {
      app(async (message) => { await sealPageContent(db, message.page, envelope); return 'approved'; });
      const icon = async (args: Record<string, unknown>) => {
        const { id } = JSON.parse((await tool('blok_create_page', { workspace: 'ws', ...args })).text) as { id: string };
        return (await db.query<{ icon: string | null }>("SELECT metadata->>'icon' AS icon FROM pages WHERE id=$1", [id])).rows[0]!.icon;
      };

      expect(await icon({ title: 'Budget', icon: '💶', private: true })).toBe('💶');
      expect(await icon({ title: 'Courses', icon: '🛒' })).toBe('🛒');
      expect((await tool('blok_create_page', { workspace: 'ws', title: 'X', icon: 'pas une icône beaucoup trop longue' })).isError).toBe(true);
    });

    it('changes the emoji of an existing page, private or not, and keeps its title', async () => {
      await db.query("UPDATE pages SET metadata=metadata || '{\"title\":\"Budget\"}' WHERE id='s'");
      const metadata = async (id: string) => (await db.query<{ metadata: Record<string, unknown> }>('SELECT metadata FROM pages WHERE id=$1', [id])).rows[0]!.metadata;

      expect((await tool('blok_rename_page', { workspace: 'ws', page: 's', icon: '💶' })).isError).toBe(false);
      expect(await metadata('s')).toMatchObject({ title: 'Budget', icon: '💶' });
      expect((await tool('blok_rename_page', { workspace: 'ws', page: 'clear', title: 'Courses', icon: '🛒' })).isError).toBe(false);
      expect(await metadata('clear')).toMatchObject({ title: 'Courses', icon: '🛒' });
      expect((await tool('blok_rename_page', { workspace: 'ws', page: 's', icon: 'beaucoup trop long pour un emoji' })).isError).toBe(true);
      expect((await tool('blok_rename_page', { workspace: 'ws', page: 's' })).isError).toBe(true);
    });

    it('creates nothing when the person refuses', async () => {
      app(() => 'refused');

      const answer = await tool('blok_create_page', { workspace: 'ws', title: 'Arrêt maladie', private: true });

      expect(answer.isError).toBe(true);
      expect(answer.text).toMatch(/refused/i);
      expect((await db.query('SELECT 1 FROM pages WHERE NOT deleted')).rowCount).toBe(2);
    });

    it('creates nothing when the app is not open or the setting is off', async () => {
      expect((await tool('blok_create_page', { workspace: 'ws', title: 'Arrêt maladie', private: true })).text).toMatch(/not open/i);
      app(() => 'approved', false);
      expect((await tool('blok_create_page', { workspace: 'ws', title: 'Arrêt maladie', private: true })).text).toMatch(/disabled/i);

      expect((await db.query('SELECT 1 FROM pages')).rowCount).toBe(2);
    });

    it('still creates an ordinary page without the flag', async () => {
      expect((await tool('blok_create_page', { workspace: 'ws', title: 'Courses' })).isError).toBe(false);
      expect(asked).toEqual([]);
    });
  });

  describe('blok_write_private', () => {
    const write = (message: Asked): AppAnswer => {
      const page = unlocked.get(message.page)!;
      // The app encrypts again, then shares the new plain text as it does after any save.
      unlocked.put(message.page, { ...page, blocks: [...page.blocks, { text: message.markdown }] });
      return 'done';
    };

    it('appends through the app while the page is unlocked, without extending the window', async () => {
      unlocked.put('s', { title: 'Bilan sanguin', blocks: [] });
      clock += 60_000;
      app(write);

      const answer = await tool('blok_write_private', { page: 's', markdown: 'Ferritine : 12' });

      expect(answer.isError).toBe(false);
      expect(asked).toMatchObject([{ kind: 'write', page: 's', markdown: 'Ferritine : 12' }]);
      expect(JSON.parse((await tool('blok_read_private', { page: 's' })).text).blocks).toEqual([{ text: 'Ferritine : 12' }]);

      clock = UNLOCKED_TTL + 1;
      expect((await tool('blok_read_private', { page: 's' })).isError).toBe(true);
    });

    it('refuses once the page is locked again, and reads nothing either', async () => {
      unlocked.put('s', { title: 'Bilan sanguin', blocks: [] });
      app(write);
      await tool('blok_write_private', { page: 's', markdown: 'Ferritine : 12' });
      clock = UNLOCKED_TTL + 1;

      const answer = await tool('blok_write_private', { page: 's', markdown: 'Encore' });

      expect(answer.isError).toBe(true);
      expect(answer.text).toMatch(/locked/i);
      expect(asked).toHaveLength(1);
      expect((await tool('blok_read_private', { page: 's' })).isError).toBe(true);
    });

    it('fails when the app did not write', async () => {
      unlocked.put('s', { title: 'Bilan sanguin', blocks: [] });
      app(() => 'done');
      expect((await tool('blok_write_private', { page: 's', markdown: 'x' })).isError).toBe(true);

      app(() => 'locked');
      expect((await tool('blok_write_private', { page: 's', markdown: 'x' })).text).toMatch(/locked/i);
    });

    it('takes only text, for a private page', async () => {
      unlocked.put('s', { title: 'Bilan sanguin', blocks: [] });
      app(write);

      expect((await tool('blok_write_private', { page: 's', markdown: '  ' })).isError).toBe(true);
      expect((await tool('blok_write_private', { page: 's', markdown: 'x', mode: 'replace' })).isError).toBe(true);
      expect((await tool('blok_write_private', { page: 'clear', markdown: 'x' })).isError).toBe(true);
      expect(asked).toEqual([]);
    });
  });

  describe('one Touch ID opens every private page for a while', () => {
    const minute = 60_000;
    /** The app as it is during a session: the key is in memory, so opening, creating and writing need no one. */
    const session = (message: Asked): AppAnswer | undefined => {
      if (message.kind === 'unlock' || message.kind === 'open') {
        unlocked.put(message.page, { title: 'Titre de ' + message.page, blocks: [] });
        return message.kind === 'unlock' ? 'approved' : 'done';
      }
      if (message.kind === 'create') return undefined;
      return undefined;
    };
    const mountWith = (react: Parameters<typeof app>[0], agentMinutes?: number) => {
      unmount?.();
      unmount = requests.mount({ ...window, enabled: true, ...(agentMinutes ? { agentMinutes } : {}) }, (message) => {
        if (message.type !== 'request') return;
        asked.push(message);
        void Promise.resolve(react(message)).then((answer) => { if (answer) requests.answer(window, message.id, answer); });
      });
    };
    beforeEach(async () => {
      await db.query("INSERT INTO pages(id,workspace_id,metadata,content,visibility) VALUES ('s2','w','{}',$1,'workspace')", [plain]);
      await sealPageContent(db, 's2', envelope);
    });

    it('reads another private page without asking again', async () => {
      mountWith(session);
      expect((await tool('blok_request_unlock', { page: 's', reason: 'Faire le budget' })).isError).toBe(false);

      const other = await tool('blok_read_private', { page: 's2' });

      expect(other.isError).toBe(false);
      expect(JSON.parse(other.text)).toMatchObject({ title: 'Titre de s2' });
      expect(asked.map((message) => message.kind)).toEqual(['unlock', 'open']);
    });

    it('answers a second unlock at once, with the minutes left', async () => {
      mountWith(session);
      await tool('blok_request_unlock', { page: 's', reason: 'Faire le budget' });
      clock += 5 * minute;

      const again = await tool('blok_request_unlock', { page: 's2', reason: 'Faire le budget' });

      expect(JSON.parse(again.text)).toMatchObject({ status: 'unlocked', page: 's2', minutes: 10 });
      expect(asked.filter((message) => message.kind === 'unlock')).toHaveLength(1);
    });

    it('writes to a page it has not opened yet', async () => {
      mountWith((message) => {
        if (message.kind !== 'write') return session(message);
        const page = unlocked.get(message.page)!;
        unlocked.put(message.page, { ...page, blocks: [...page.blocks, { text: message.markdown }] });
        return 'done';
      });
      await tool('blok_request_unlock', { page: 's', reason: 'Faire le budget' });

      expect((await tool('blok_write_private', { page: 's2', markdown: 'Loyer : 920 €' })).isError).toBe(false);
      expect(JSON.parse((await tool('blok_read_private', { page: 's2' })).text).blocks).toEqual([{ text: 'Loyer : 920 €' }]);
    });

    it('lasts the minutes set in the app, then asks again', async () => {
      mountWith(session, 30);
      await tool('blok_request_unlock', { page: 's', reason: 'Faire le budget' });

      clock += 29 * minute;
      unlocked.drop('s2');
      expect((await tool('blok_read_private', { page: 's2' })).isError).toBe(false);

      clock += 2 * minute;
      unlocked.drop('s2');
      expect((await tool('blok_read_private', { page: 's2' })).text).toMatch(/locked/i);
      await tool('blok_request_unlock', { page: 's2', reason: 'Faire le budget' });
      expect(asked.filter((message) => message.kind === 'unlock')).toHaveLength(2);
    });

    it('ends the session as soon as the app says it is locked', async () => {
      mountWith((message) => message.kind === 'open' ? 'locked' : session(message));
      await tool('blok_request_unlock', { page: 's', reason: 'Faire le budget' });

      expect((await tool('blok_read_private', { page: 's2' })).text).toMatch(/locked/i);
      expect((await tool('blok_read_private', { page: 's2' })).text).toMatch(/locked/i);
      expect(asked.filter((message) => message.kind === 'open')).toHaveLength(1);
    });

    it('creates many private pages with no new Touch ID', async () => {
      mountWith(async (message) => {
        if (message.kind !== 'create') return session(message);
        await sealPageContent(db, message.page, envelope);
        unlocked.put(message.page, { title: message.title ?? '', blocks: [] });
        return 'done';
      });
      await tool('blok_request_unlock', { page: 's', reason: 'Faire le budget' });

      for (const title of ['Janvier', 'Février', 'Mars']) {
        const answer = await tool('blok_create_page', { workspace: 'ws', title, private: true, reason: 'Budget' });
        expect(answer.isError, title).toBe(false);
        expect(await sealed(JSON.parse(answer.text).id), title).toBe(true);
      }
      expect(asked.map((message) => message.kind)).toEqual(['unlock', 'create', 'create', 'create']);
      expect(asked.filter((message) => message.kind === 'create').map((message) => message.title)).toEqual(['Janvier', 'Février', 'Mars']);
    });

    it('still asks for each creation outside a session', async () => {
      mountWith(async (message) => { await sealPageContent(db, message.page, envelope); return 'approved'; });

      await tool('blok_create_page', { workspace: 'ws', title: 'Janvier', private: true });

      expect(asked.map((message) => message.kind)).toEqual(['make-private']);
    });

    it('opens every page on the Mac too, where approval is bound to the agent', async () => {
      const backend = mcpBackend(db, 'http://127.0.0.1:17777', unlocked, requests, true);
      mountWith(session);
      await backend.call(principal, 'blok_request_unlock', { page: 's', reason: 'Faire le budget' });
      unlocked.put('s2', { title: 'Ouverte à l’écran', blocks: [] });

      const result = await backend.call(principal, 'blok_read_private', { page: 's2' });

      expect(result.isError).toBeFalsy();
      expect(JSON.parse(result.content[0]!.text)).toMatchObject({ title: 'Ouverte à l’écran' });
    });
  });

  describe('blok_execute_private', () => {
    const commands = [{ name: 'text.replace', args: { id: 'b', range: 'all', with: 'Ferritine normale' } }];
    const appWithDetail = (detail: string, answer: AppAnswer = 'done') => {
      unmount?.();
      unmount = requests.mount({ ...window, enabled: true }, (message) => {
        if (message.type !== 'request') return;
        asked.push(message);
        if (message.kind === 'unlock') {
          unlocked.put(message.page, { title: 'Bilan sanguin', blocks: [] });
          requests.answer(window, message.id, 'approved');
          return;
        }
        if (message.kind === 'execute') {
          unlocked.put(message.page, { title: 'Bilan sanguin', blocks: [{ id: 'b', type: 'paragraph', data: { text: 'Ferritine normale' } }] });
          requests.answer(window, message.id, answer, detail);
        }
      });
    };

    it('runs the commands in the app and gives back its receipt', async () => {
      appWithDetail(JSON.stringify({ ok: true, revision: 'r2', changed: { updated: ['b'] } }));
      await tool('blok_request_unlock', { page: 's', reason: 'Corriger le bilan' });

      const answer = await tool('blok_execute_private', { page: 's', commands, expectRevision: 'r1' });

      expect(answer.isError).toBe(false);
      expect(JSON.parse(answer.text)).toMatchObject({ ok: true, revision: 'r2', changed: { updated: ['b'] } });
      expect(asked.at(-1)).toMatchObject({ kind: 'execute', page: 's', batch: JSON.stringify({ commands, expectRevision: 'r1' }) });
    });

    it('says why the app refused the commands', async () => {
      appWithDetail(JSON.stringify({ ok: false, error: { code: 'BLOCK_NOT_FOUND', message: 'No block "x"' } }), 'failed');
      await tool('blok_request_unlock', { page: 's', reason: 'Corriger le bilan' });

      const answer = await tool('blok_execute_private', { page: 's', commands });

      expect(answer.isError).toBe(true);
      expect(answer.text).toMatch(/BLOCK_NOT_FOUND/);
    });

    it('needs the page unlocked, and a list of commands', async () => {
      appWithDetail('{}');

      expect((await tool('blok_execute_private', { page: 's', commands })).text).toMatch(/locked/i);
      await tool('blok_request_unlock', { page: 's', reason: 'Corriger le bilan' });
      expect((await tool('blok_execute_private', { page: 's', commands: [] })).isError).toBe(true);
      expect((await tool('blok_execute_private', { page: 's', commands: 'text.replace' })).isError).toBe(true);
      expect((await tool('blok_execute_private', { page: 'clear', commands })).isError).toBe(true);
      expect(asked.filter((message) => message.kind === 'execute')).toEqual([]);
    });
  });

  describe('blok_attach_private', () => {
    const csv = Buffer.from('date,montant\n2026-01-05,957.58\n').toString('base64');
    const attachingApp = (answer: AppAnswer = 'done') => {
      unmount?.();
      unmount = requests.mount({ ...window, enabled: true }, (message) => {
        if (message.type !== 'request') return;
        asked.push(message);
        if (message.kind === 'unlock') {
          unlocked.put(message.page, { title: 'Janvier 2026', blocks: [] });
          requests.answer(window, message.id, 'approved');
        }
        if (message.kind === 'attach') {
          unlocked.put(message.page, { title: 'Janvier 2026', blocks: [{ id: 'f', type: 'file', data: { url: '/files/x.bin' } }] });
          requests.answer(window, message.id, answer, JSON.stringify({ ok: true, block: 'f' }));
        }
      });
    };

    it('hands the file to the app, which encrypts and attaches it', async () => {
      attachingApp();
      await tool('blok_request_unlock', { page: 's', reason: 'Joindre le relevé' });

      const answer = await tool('blok_attach_private', { page: 's', fileName: '2026-01.csv', mimeType: 'text/csv', content: csv });

      expect(answer.isError).toBe(false);
      expect(JSON.parse(answer.text)).toMatchObject({ ok: true, block: 'f' });
      expect(asked.at(-1)).toMatchObject({ kind: 'attach', page: 's', file: { name: '2026-01.csv', type: 'text/csv', content: csv } });
    });

    it('takes a named file in base64, up to 5 MiB, on an unlocked private page', async () => {
      attachingApp();

      expect((await tool('blok_attach_private', { page: 's', fileName: 'a.csv', content: csv })).text).toMatch(/locked/i);
      await tool('blok_request_unlock', { page: 's', reason: 'Joindre le relevé' });
      expect((await tool('blok_attach_private', { page: 's', fileName: '', content: csv })).isError).toBe(true);
      expect((await tool('blok_attach_private', { page: 's', fileName: 'a.csv', content: 'pas du base64 !' })).isError).toBe(true);
      expect((await tool('blok_attach_private', { page: 's', fileName: 'a.csv', content: Buffer.alloc((5 << 20) + 1).toString('base64') })).isError).toBe(true);
      expect((await tool('blok_attach_private', { page: 'clear', fileName: 'a.csv', content: csv })).isError).toBe(true);
      expect(asked.filter((message) => message.kind === 'attach')).toEqual([]);
    });
  });

  it('does not report a sealed page as missing when the answer came too late', async () => {
    app(async (message) => { await sealPageContent(db, message.page, envelope); return undefined; });

    const answer = await tool('blok_create_page', { workspace: 'ws', title: 'Janvier', private: true });

    expect(answer.isError).toBe(false);
    expect(JSON.parse(answer.text)).toMatchObject({ title: 'Janvier', private: true });
    expect((await db.query("SELECT 1 FROM pages WHERE NOT deleted AND content ? 'sealed'")).rowCount).toBe(2);
  });

  it('answers disabled for the three tools when the setting is off', async () => {
    unlocked.put('s', { title: 'Bilan sanguin', blocks: [] });
    app(() => 'approved', false);

    for (const [name, args] of [
      ['blok_request_unlock', { page: 's', reason: 'Lire' }],
      ['blok_make_private', { page: 'clear', reason: 'Santé' }],
      ['blok_write_private', { page: 's', markdown: 'x' }],
    ] as const) {
      const answer = await tool(name, args);
      expect(answer.isError, name).toBe(true);
      expect(answer.text, name).toMatch(/disabled/i);
    }
    expect(asked).toEqual([]);
  });

  describe('the route the app answers on', () => {
    const http = () => new Hono().route('/', privateRequestRoutes(db, requests));
    const post = (bearer: string, body: unknown) => http().request('/api/workspaces/ws/private-requests', {
      method: 'POST', headers: { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });

    it('takes the answer of the signed-in app, never of an MCP token', async () => {
      requests = new PrivateRequests({ now: () => clock, timeout: 2_000, log: () => undefined });
      app(() => undefined);
      const pending = tool('blok_request_unlock', { page: 's', reason: 'Lire' });
      await expect.poll(() => asked.length).toBe(1);
      const id = asked[0]!.id;

      expect((await post('robot', { id, answer: 'approved' })).status).toBe(401);
      expect((await post('app', { id, answer: 'maybe' })).status).toBe(400);
      expect((await post('app', { id: 'unknown', answer: 'approved' })).status).toBe(410);
      unlocked.put('s', { title: '', blocks: [] });
      expect((await post('app', { id, answer: 'approved' })).status).toBe(204);
      expect((await pending).isError).toBe(false);
    });

    it('streams requests to the app, with the setting it was opened with', async () => {
      const response = await http().request('/api/workspaces/ws/private-requests?enabled=0', { headers: { Authorization: 'Bearer app' } });
      expect(response.headers.get('content-type')).toMatch(/text\/event-stream/);
      await expect.poll(() => requests.availability('author', 'w')).toBe('disabled');
      await response.body?.cancel();

      expect((await http().request('/api/workspaces/ws/private-requests', { headers: { Authorization: 'Bearer robot' } })).status).toBe(401);
    });
  });
  it('requires agent approval on desktop even with the page open, then forgets it on relock', async () => {
    const backend = mcpBackend(db, 'http://127.0.0.1:17777', unlocked, requests, true);
    const read = () => backend.call(principal,'blok_read_private',{page:'s'});
    const ask = () => backend.call(principal,'blok_request_unlock',{page:'s',reason:'Consulter cette page'});
    unlocked.put('s',{title:'privé',blocks:[]});
    app(() => 'refused');
    expect((await read()).isError).toBe(true);
    expect((await backend.call(principal,'blok_write_private',{page:'s',markdown:'test'})).isError).toBe(true);
    expect((await ask()).isError).toBe(true);
    expect((await read()).isError).toBe(true);
    clock += 3600000;
    app(() => { unlocked.put('s',{title:'privé',blocks:[]}); return 'approved'; });
    expect((await ask()).isError).toBeFalsy();
    expect((await read()).isError).toBeFalsy();
    // The app locks: its key is gone, so it answers « locked », and the agent's session ends with it.
    app((message) => message.kind === 'open' ? 'locked' : undefined);
    unlocked.drop('s');
    expect((await read()).isError).toBe(true);
    // Opening the page on screen again is not consent for the agent.
    unlocked.put('s',{title:'privé',blocks:[]});
    expect((await read()).isError).toBe(true);
  });

  it('lists a local category for the selected principal, with the title but no summary or excerpt', async () => {
    const dir=await mkdtemp(join(tmpdir(),'blok-hint-'));
    const prevDir=process.env.DATA_DIRECTORY;
    const prevDevice=process.env.BLOK_DEVICE_SESSION_SECRET;
    try {
      process.env.DATA_DIRECTORY=dir;
      process.env.BLOK_DEVICE_SESSION_SECRET='test';
      await db.query("UPDATE pages SET metadata=metadata || jsonb_build_object('id',id,'parentId',null,'position',0)");
      const listing = async () => JSON.parse((await tool('blok_list_pages',{workspace:'w'})).text).pages
        .find((p:{id:string})=>p.id==='s');
      await writeFile(join(dir,'private-page-hints.json'),JSON.stringify({[hintKey('other','w','s')]:'work'}));
      expect(await listing()).not.toHaveProperty('summary');
      await writeFile(join(dir,'private-page-hints.json'),JSON.stringify({[hintKey(principal,'w','s')]:'work'}));
      const info=await listing();
      expect(info).toMatchObject({privateTitle:'Travail',summaryBy:'preset',sealed:true});
      for (const k of ['createdBy','editedBy','excerpt']) expect(info).not.toHaveProperty(k);
      expect(info).toMatchObject({title:'Bilan sanguin'});
      expect(JSON.stringify(info)).not.toContain('Ferritine');
    } finally {
      if (prevDir===undefined) delete process.env.DATA_DIRECTORY; else process.env.DATA_DIRECTORY=prevDir;
      if (prevDevice===undefined) delete process.env.BLOK_DEVICE_SESSION_SECRET; else process.env.BLOK_DEVICE_SESSION_SECRET=prevDevice;
      await rm(dir,{recursive:true});
    }
  });

  it('limits only private request replies, not the editor or the sealed page payload', async () => {
    const http = new Hono().route('/',privateRequestRoutes(db,requests));
    http.put('/internal/documents/:id', c => c.body(null,204));
    http.put('/api/workspaces/:slug/pages/:id/sealed', c => c.body(null,204));
    const body = 'a'.repeat(500000);
    const headers = {'Content-Length':String(body.length)};
    for (const path of ['/internal/documents/doc','/api/workspaces/w/pages/doc/sealed']) {
      expect((await http.request(path,{method:'PUT',body,headers})).status).toBe(204);
    }
    expect((await http.request('/api/workspaces/w/private-requests',{method:'POST',body,headers})).status).toBe(413);
  });

});
