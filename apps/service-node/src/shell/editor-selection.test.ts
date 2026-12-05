import { expect, it } from 'vitest';
import { EditorSelections } from './editor-selection.ts';

it('asks the mounted page and rejects replies from another editor', async () => {
  const registry = new EditorSelections();
  let nonce = '';
  const editor = { actor: 'alice', workspace: 'local', page: 'p', session: 'session' };
  const remove = registry.mount(editor, (id) => {
    nonce = id;
  });
  const reading = registry.read('alice');
  expect(registry.answer({ ...editor, session: 'bob' }, nonce, {})).toBe(false);
  expect(
    registry.answer(editor, nonce, { kind: 'caret', blockIds: ['b'], text: 'caret', stateVector: [1] }),
  ).toBe(true);
  await expect(reading).resolves.toMatchObject({
    workspace: 'local',
    page: 'p',
    selection: { blockIds: ['b'] },
  });
  const pending = registry.read('alice');
  remove();
  await expect(pending).rejects.toThrow(/closed/i);
  await expect(registry.read('alice')).rejects.toThrow(/open/i);
});

it('requires a single matching window owned by this account', async () => {
  const registry = new EditorSelections();
  registry.mount({ actor: 'alice', workspace: 'w', page: 'a', session: 'one' }, () => {});
  registry.mount({ actor: 'alice', workspace: 'w', page: 'b', session: 'two' }, () => {});
  await expect(registry.read('bob')).rejects.toThrow(/open/i);
  await expect(registry.read('alice')).rejects.toThrow(/multiple/i);
});
