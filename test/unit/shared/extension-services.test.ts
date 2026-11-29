import { describe, expect, it, vi } from 'vitest';

import { createServices } from '../../../src/shared/extensions/services';

describe('a host service', () => {
  it('is taken over by whoever provides one last', () => {
    const services = createServices();
    const first = { upload: vi.fn() };
    const second = { upload: vi.fn() };

    services.provide('uploader', first);
    services.provide('uploader', second);

    expect(services.use('uploader')).toBe(second);
  });

  it('says who holds it, so a surprise is traceable', () => {
    const services = createServices();

    services.provide('uploader', { upload: vi.fn() }, 'ext-a');
    services.provide('uploader', { upload: vi.fn() }, 'ext-b');

    expect(services.heldBy('uploader')).toBe('ext-b');
  });

  it('is undefined until someone provides it', () => {
    const services = createServices();

    expect(services.use('linkMetadata')).toBeUndefined();
    expect(services.heldBy('linkMetadata')).toBeUndefined();
  });

  it('refuses a name that is not a declared host service', () => {
    const services = createServices();

    expect(() => services.provide('whatever' as never, {})).toThrow(/whatever/);
  });
});
