import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrivatePages, type PrivatePagesDeps } from './private-pages';
import {
  privateAgentJournal, privateRequestHandler, servePrivateRequests,
  type AgentRequestMessage, type JournalEntry, type PrivateRequestActions,
} from './private-agent-requests';

const button = (name: RegExp) => [...document.querySelectorAll('button')].find((b) => name.test(b.textContent ?? ''))!;
const unlock: AgentRequestMessage = { type: 'request', id: 'r1', kind: 'unlock', page: 'p', agent: 'Claude', reason: 'Ajouter le bilan du jour' };

function actions(overrides: Partial<PrivateRequestActions> = {}) {
  const journal: JournalEntry[] = [];
  const made: PrivateRequestActions = {
    titleOf: vi.fn().mockResolvedValue('Page privée'),
    touchId: vi.fn().mockResolvedValue(undefined),
    unlock: vi.fn().mockResolvedValue(undefined),
    makePrivate: vi.fn().mockResolvedValue(undefined),
    write: vi.fn().mockResolvedValue('done'),
    journal: { add: (entry) => { journal.push(entry); } },
    ...overrides,
  };
  return { made, journal };
}

beforeEach(() => { vi.clearAllMocks(); });
afterEach(() => {
  document.body.replaceChildren();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('a request from an agent, on screen', () => {
  it('shows who asks, for which page and why, as plain text', async () => {
    const { made } = actions({ titleOf: vi.fn().mockResolvedValue('Bilan sanguin') });
    void privateRequestHandler(made).handle({ ...unlock, agent: 'Claude <img src=x>', reason: '<b>Ajouter</b> le bilan' });
    await vi.waitFor(() => expect(button(/Touch ID/)).toBeTruthy());

    const dialog = document.querySelector('[data-private-agent-request]')!;
    expect(dialog.textContent).toMatch(/Claude <img src=x>/);
    expect(dialog.textContent).toMatch(/Bilan sanguin/);
    expect(dialog.textContent).toMatch(/<b>Ajouter<\/b> le bilan/);
    expect(dialog.querySelector('img, b')).toBeNull();
    expect(button(/Refuser/)).toBeTruthy();
  });

  it('unlocks only after Touch ID, then answers approved', async () => {
    const order: string[] = [];
    const { made, journal } = actions({
      touchId: vi.fn(async () => { order.push('touch-id'); }),
      unlock: vi.fn(async () => { order.push('unlock'); }),
    });
    const answer = privateRequestHandler(made).handle(unlock);
    await vi.waitFor(() => expect(button(/Touch ID/)).toBeTruthy());
    expect(made.touchId).not.toHaveBeenCalled();

    button(/Touch ID/).click();

    expect(await answer).toBe('approved');
    expect(order).toEqual(['touch-id', 'unlock']);
    expect(made.unlock).toHaveBeenCalledWith('p');
    expect(journal).toMatchObject([{ kind: 'unlock', page: 'p', agent: 'Claude', reason: 'Ajouter le bilan du jour', outcome: 'approved' }]);
    expect(document.querySelector('[data-private-agent-request]')).toBeNull();
  });

  it('answers refused without asking for a fingerprint', async () => {
    const { made, journal } = actions();
    const answer = privateRequestHandler(made).handle(unlock);
    await vi.waitFor(() => expect(button(/Refuser/)).toBeTruthy());

    button(/Refuser/).click();

    expect(await answer).toBe('refused');
    expect(made.touchId).not.toHaveBeenCalled();
    expect(made.unlock).not.toHaveBeenCalled();
    expect(journal).toMatchObject([{ outcome: 'refused' }]);
  });

  it('does nothing when Touch ID is cancelled, and lets the person try again or refuse', async () => {
    const { made } = actions({ touchId: vi.fn().mockRejectedValueOnce(new Error('Déverrouillage annulé.')).mockResolvedValue(undefined) });
    const answer = privateRequestHandler(made).handle(unlock);
    await vi.waitFor(() => expect(button(/Touch ID/)).toBeTruthy());

    button(/Touch ID/).click();
    await vi.waitFor(() => expect(document.querySelector('[data-private-agent-request] [role="alert"]')?.textContent).toMatch(/annulé/));
    expect(made.unlock).not.toHaveBeenCalled();

    button(/Touch ID/).click();
    expect(await answer).toBe('approved');
  });

  it('closes without an answer when the server stopped waiting', async () => {
    const { made, journal } = actions();
    const handler = privateRequestHandler(made);
    const answer = handler.handle(unlock);
    await vi.waitFor(() => expect(button(/Touch ID/)).toBeTruthy());

    await handler.handle({ type: 'close', id: 'r1' });

    expect(await answer).toBeUndefined();
    expect(document.querySelector('[data-private-agent-request]')).toBeNull();
    expect(made.touchId).not.toHaveBeenCalled();
    expect(journal).toMatchObject([{ outcome: 'timeout' }]);
  });

  it('makes a page private after Touch ID, with the title of a page created for it', async () => {
    const { made } = actions();
    const answer = privateRequestHandler(made).handle({ ...unlock, kind: 'make-private', title: 'Arrêt maladie', fresh: true });
    await vi.waitFor(() => expect(button(/Touch ID/)).toBeTruthy());
    expect(document.querySelector('[data-private-agent-request]')?.textContent).toMatch(/Arrêt maladie/);

    button(/Touch ID/).click();

    expect(await answer).toBe('approved');
    expect(made.touchId).toHaveBeenCalledOnce();
    expect(made.makePrivate).toHaveBeenCalledWith('p', { title: 'Arrêt maladie', fresh: true });
  });

  it('writes without a dialog, and says when the page is locked or the write failed', async () => {
    const write = vi.fn().mockResolvedValueOnce('done').mockResolvedValueOnce('locked').mockRejectedValueOnce(new Error('disque'));
    const { made, journal } = actions({ write });
    const handler = privateRequestHandler(made);
    const message: AgentRequestMessage = { type: 'request', id: 'w', kind: 'write', page: 'p', agent: 'Claude', markdown: 'Ferritine : 12' };

    expect(await handler.handle(message)).toBe('done');
    expect(await handler.handle(message)).toBe('locked');
    expect(await handler.handle(message)).toBe('failed');
    expect(write).toHaveBeenCalledWith('p', 'Ferritine : 12');
    expect(document.querySelector('[data-private-agent-request]')).toBeNull();
    // Le journal dit qu'on a écrit, pas ce qui a été écrit.
    expect(journal.map((entry) => entry.outcome)).toEqual(['done', 'locked', 'failed']);
    expect(JSON.stringify(journal)).not.toMatch(/Ferritine/);
  });
});

describe('a session: one Touch ID for every private page', () => {
  it('says the approval opens every private page for the minutes set, then starts the session', async () => {
    const startSession = vi.fn();
    const { made } = actions({ startSession });
    const answer = privateRequestHandler(made).handle({ ...unlock, minutes: 30 });
    await vi.waitFor(() => expect(button(/Touch ID/)).toBeTruthy());

    expect(document.querySelector('[data-private-agent-request]')!.textContent).toMatch(/toutes vos pages privées pendant 30 minutes/);
    button(/Touch ID/).click();

    expect(await answer).toBe('approved');
    expect(startSession).toHaveBeenCalledWith(30);
  });

  it('opens and creates pages without a dialog, and says locked once the key is gone', async () => {
    const open = vi.fn().mockResolvedValueOnce('done').mockResolvedValueOnce('locked');
    const create = vi.fn().mockResolvedValueOnce('done').mockRejectedValueOnce(new Error('disque'));
    const activity = vi.fn();
    const { made, journal } = actions({ open, create, activity });
    const handler = privateRequestHandler(made);
    const opening: AgentRequestMessage = { type: 'request', id: 'o', kind: 'open', page: 'p', agent: 'Claude' };
    const creating: AgentRequestMessage = { type: 'request', id: 'c', kind: 'create', page: 'n', agent: 'Claude', title: 'Janvier 2027' };

    expect(await handler.handle(opening)).toBe('done');
    expect(await handler.handle(opening)).toBe('locked');
    expect(await handler.handle(creating)).toBe('done');
    expect(await handler.handle(creating)).toBe('failed');

    expect(open).toHaveBeenCalledWith('p');
    expect(create).toHaveBeenCalledWith('n', 'Janvier 2027');
    expect(document.querySelector('[data-private-agent-request]')).toBeNull();
    expect(journal.map((entry) => entry.kind)).toEqual(['open', 'open', 'create', 'create']);
    // Un agent au travail compte comme une activité : la session ne se referme pas sous lui.
    expect(activity).toHaveBeenCalledTimes(4);
    // Le journal ne garde pas le titre d'une page privée.
    expect(JSON.stringify(journal)).not.toMatch(/Janvier/);
  });

  it('runs an agent batch without a dialog and gives back its receipt', async () => {
    const execute = vi.fn()
      .mockResolvedValueOnce({ answer: 'done', detail: '{"ok":true,"revision":"r2"}' })
      .mockRejectedValueOnce(new Error('disque'));
    const { made, journal } = actions({ execute });
    const handler = privateRequestHandler(made);
    const batch = JSON.stringify({ commands: [{ name: 'block.delete', args: { id: 'b' } }] });
    const message: AgentRequestMessage = { type: 'request', id: 'x', kind: 'execute', page: 'p', agent: 'Claude', batch };

    expect(await handler.handle(message)).toEqual({ answer: 'done', detail: '{"ok":true,"revision":"r2"}' });
    expect(await handler.handle(message)).toBe('failed');
    expect(execute).toHaveBeenCalledWith('p', batch, 'Claude');
    expect(document.querySelector('[data-private-agent-request]')).toBeNull();
    expect(JSON.stringify(journal)).not.toMatch(/block\.delete/);
  });

  it('attaches a file without a dialog, and keeps neither its name nor its bytes in the journal', async () => {
    const attach = vi.fn().mockResolvedValueOnce({ answer: 'done', detail: '{"ok":true,"block":"f"}' }).mockResolvedValueOnce('locked');
    const { made, journal } = actions({ attach });
    const handler = privateRequestHandler(made);
    const file = { name: 'releve-2026-01.csv', type: 'text/csv', content: btoa('date,montant') };
    const message: AgentRequestMessage = { type: 'request', id: 'a', kind: 'attach', page: 'p', agent: 'Claude', file };

    expect(await handler.handle(message)).toEqual({ answer: 'done', detail: '{"ok":true,"block":"f"}' });
    expect(await handler.handle(message)).toBe('locked');
    expect(attach).toHaveBeenCalledWith('p', file);
    expect(document.querySelector('[data-private-agent-request]')).toBeNull();
    expect(JSON.stringify(journal)).not.toMatch(/releve|ZGF0ZS/);
  });

  it('posts the receipt with the answer', async () => {
    const abort = new AbortController();
    let http!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start(controller) { http = controller; } });
    const replies: unknown[] = [];
    const listening = servePrivateRequests(async (_query, init) => {
      if (init.method === 'GET') return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
      replies.push(JSON.parse(String(init.body)));
      abort.abort();
      return new Response(null, { status: 204 });
    }, async () => ({ answer: 'done', detail: '{"ok":true}' }), () => true, abort.signal);

    http.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(unlock) + '\n\n'));
    await listening;

    expect(replies).toEqual([{ id: 'r1', answer: 'done', detail: '{"ok":true}' }]);
  });

  it('tells the server how many minutes a session lasts', async () => {
    const abort = new AbortController();
    const urls: string[] = [];
    await servePrivateRequests(async (query) => {
      urls.push(query);
      abort.abort();
      return new Response(null, { headers: { 'content-type': 'text/event-stream' } });
    }, vi.fn(), () => true, abort.signal, () => 30);

    expect(urls[0]).toBe('?agentMinutes=30');
  });
});

describe('the journal of agent requests', () => {
  it('keeps the last requests on this Mac, newest first', () => {
    const journal = privateAgentJournal('w');
    for (let index = 0; index < 205; index++) {
      journal.add({ at: index, kind: 'unlock', page: 'p', agent: 'Claude', reason: 'r' + index, outcome: 'refused' });
    }

    expect(privateAgentJournal('w').list()).toHaveLength(200);
    expect(privateAgentJournal('w').list()[0]).toMatchObject({ at: 204, reason: 'r204' });
    expect(privateAgentJournal('other').list()).toEqual([]);
  });
});

describe('the channel to the server', () => {
  it('hands each request to the app and posts its answer', async () => {
    const abort = new AbortController();
    let http!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start(controller) { http = controller; } });
    const replies: unknown[] = [];
    const urls: string[] = [];
    const listening = servePrivateRequests(async (query, init) => {
      urls.push(query);
      if (init.method === 'GET') return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
      replies.push(JSON.parse(String(init.body)));
      abort.abort();
      return new Response(null, { status: 204 });
    }, async (message) => (message.type === 'request' ? 'approved' : undefined), () => true, abort.signal);

    http.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(unlock) + '\n\n'));
    await listening;

    expect(replies).toEqual([{ id: 'r1', answer: 'approved' }]);
    expect(urls[0]).toBe('');
  });

  it('tells the server the setting is off, and shows nothing', async () => {
    const abort = new AbortController();
    const urls: string[] = [];
    const handle = vi.fn().mockResolvedValue('approved');
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(unlock) + '\n\n'));
        controller.close();
      },
    });
    await servePrivateRequests(async (query) => {
      urls.push(query);
      // La seconde écoute met fin à l'essai.
      if (urls.length > 1) abort.abort();
      return new Response(urls.length > 1 ? null : body, { headers: { 'content-type': 'text/event-stream' } });
    }, handle, () => false, abort.signal);

    expect(urls[0]).toBe('?enabled=0');
    expect(handle).not.toHaveBeenCalled();
  });
});

describe('writing in a private page for an agent', () => {
  const page = { title: 'Santé', blocks: [{ id: 'b', type: 'paragraph', data: { text: 'Cardiologue jeudi' } }] };
  function fakeMac() {
    const keychain = new Map<string, string>();
    const stored = new Map<string, unknown>();
    const unlocked = new Map<string, unknown>();
    const deps: PrivatePagesDeps = {
      iterations: 1_000,
      async invoke(command, args) {
        const workspace = String(args.workspace);
        if (command === 'private_key_store') { keychain.set(workspace, String(args.key)); return null; }
        if (command === 'private_key_unlock') return keychain.get(workspace) ?? null;
        return null;
      },
      async request(method, path, body) {
        const id = path.split('/')[2]!;
        if (path.endsWith('/sealed') && method === 'PUT') { stored.set(id, body); unlocked.delete(id); return null; }
        if (path.endsWith('/sealed') && method === 'GET') return stored.get(id) ?? null;
        if (path.endsWith('/unlocked') && method === 'PUT') { unlocked.set(id, body); return null; }
        if (path.endsWith('/unlocked') && method === 'DELETE') { unlocked.delete(id); return null; }
        throw new Error('unknown route ' + path);
      },
    };
    return { deps, stored, unlocked };
  }

  it('appends, encrypts again, and leaves nothing readable once locked', async () => {
    const mac = fakeMac();
    const pages = new PrivatePages('w', mac.deps);
    await pages.setup('mot de passe de secours');
    await pages.makePrivate('p', page);
    const added = { id: 'n', type: 'paragraph', data: { text: 'Ferritine : 12' } };

    await pages.append('p', [added]);

    expect(JSON.stringify(mac.stored.get('p'))).not.toMatch(/Ferritine|Cardiologue/);
    expect((await pages.open('p')).blocks).toEqual([...page.blocks, added]);
    expect(mac.unlocked.get('p')).toMatchObject({ blocks: [...page.blocks, added] });

    await pages.lock();
    expect(mac.unlocked.has('p')).toBe(false);
    await expect(pages.append('p', [added])).rejects.toThrow(/verrouillées/);
    await expect(pages.open('p')).rejects.toThrow(/verrouillées/);
  });

  it('reads the title of a private page for the request, without sharing the page', async () => {
    const mac = fakeMac();
    const pages = new PrivatePages('w', mac.deps);
    await pages.setup('mot de passe de secours');
    await pages.makePrivate('p', page);

    expect(await pages.titleOf('p')).toBe('Santé');
    expect(mac.unlocked.has('p')).toBe(false);

    await pages.lock();
    expect(await pages.titleOf('p')).toBeNull();
  });
});
