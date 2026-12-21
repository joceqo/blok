import { describe, expect, it } from 'vitest';
import { openPage, sealPage } from './private-page-crypto';
import { exportKey, importKey, newWorkspaceKey, unwrapWithPassword, wrapWithPassword } from './private-page-keys';

const FAST = 1_000;
const page = { title: 'Salaire', blocks: [{ id: 'b', type: 'paragraph', data: { text: 'Brut annuel' } }] };

describe('workspace key for private pages', () => {
  it('opens pages again after a password recovery', async () => {
    const key = await newWorkspaceKey();
    const sealed = await sealPage(page, key);
    const wrapped = await wrapWithPassword(key, 'secours', FAST);

    expect(await openPage(sealed, await unwrapWithPassword(wrapped, 'secours'))).toEqual(page);
  });

  it('refuses a wrong recovery password', async () => {
    const wrapped = await wrapWithPassword(await newWorkspaceKey(), 'secours', FAST);

    await expect(unwrapWithPassword(wrapped, 'autre')).rejects.toThrow();
  });

  it('keeps the raw key out of the wrapped form', async () => {
    const key = await newWorkspaceKey();
    const raw = await exportKey(key);

    expect(JSON.stringify(await wrapWithPassword(key, 'secours', FAST))).not.toContain(raw);
  });

  it('survives a trip through the keychain as text', async () => {
    const key = await newWorkspaceKey();
    const sealed = await sealPage(page, key);

    expect(await openPage(sealed, await importKey(await exportKey(key)))).toEqual(page);
  });

  it('records the iterations it used, so a recovery needs no guess', async () => {
    const wrapped = await wrapWithPassword(await newWorkspaceKey(), 'secours', FAST);

    expect(wrapped.kdf.iterations).toBe(FAST);
  });
});
