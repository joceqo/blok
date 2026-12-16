import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { agentSessionMinutes } from './private-agent-minutes';
import { AgentSessionMinutesRow } from './private-agent-minutes-row';

let root: Root | undefined;
beforeEach(() => {
  vi.clearAllMocks();
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  localStorage.clear();
  vi.restoreAllMocks();
});

const render = () => {
  const host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(createElement(AgentSessionMinutesRow)));
  return host;
};

describe('the duration of an agent session, in settings', () => {
  it('shows the current duration under the agent setting', () => {
    agentSessionMinutes.set(30);
    const host = render();

    expect(host.textContent).toMatch(/Durée d’accès des agents/);
    expect(host.querySelector('[data-desktop-settings-agent-minutes]')?.textContent).toMatch(/30 min/);
  });

  it('saves the duration the person picks', () => {
    const host = render();
    act(() => host.querySelector<HTMLButtonElement>('[data-desktop-settings-agent-minutes]')!.click());
    const hour = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"], [role="option"], [role="menuitem"]')]
      .find((item) => /^1 h$/.test(item.textContent?.trim() ?? ''));

    act(() => hour!.click());

    expect(agentSessionMinutes.get()).toBe(60);
  });
});
