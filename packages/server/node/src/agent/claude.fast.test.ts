import { expect, it, vi } from 'vitest';
import { readClaudeAccount } from './claude.ts';

it('reads the account and plan the CLI reports', async () => {
  const run = vi.fn(async () => JSON.stringify({
    loggedIn: true, authMethod: 'claude.ai', email: 'a@b.c', orgName: 'Nexenture', subscriptionType: 'team',
  }));

  await expect(readClaudeAccount(run)).resolves.toEqual({
    allowed: true, email: 'a@b.c', workspaceName: 'Nexenture', planType: 'team',
  });
});

/**
 * Signed out is not "no quota": the card must say so rather than show an
 * account line with nothing in it.
 */
it('returns nothing when nobody is signed in', async () => {
  const run = vi.fn(async () => JSON.stringify({ loggedIn: false }));

  await expect(readClaudeAccount(run)).resolves.toBeUndefined();
});

it('returns nothing rather than throwing when the CLI is absent or mute', async () => {
  await expect(readClaudeAccount(async () => { throw new Error('not installed'); })).resolves.toBeUndefined();
  await expect(readClaudeAccount(async () => 'pas du json')).resolves.toBeUndefined();
});

/** No percentage is reported by this CLI, so none must be invented. */
it('carries no usage figure, because the CLI reports none', async () => {
  const account = await readClaudeAccount(async () => JSON.stringify({ loggedIn: true, email: 'a@b.c', subscriptionType: 'max' }));

  expect(account).not.toHaveProperty('usedPercent');
  expect(account).not.toHaveProperty('resetsAt');
});
