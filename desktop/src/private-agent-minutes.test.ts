import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { agentSessionMinutes, AGENT_SESSION_CHOICES } from './private-agent-minutes';

beforeEach(() => { vi.clearAllMocks(); });
afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('how long one approval opens the private pages to an agent', () => {
  it('is 15 minutes until the person picks another duration', () => {
    expect(agentSessionMinutes.get()).toBe(15);
  });

  it('keeps the chosen duration on this Mac and tells who listens', () => {
    const heard = vi.fn();
    const stop = agentSessionMinutes.subscribe(heard);

    agentSessionMinutes.set(60);

    expect(agentSessionMinutes.get()).toBe(60);
    expect(heard).toHaveBeenCalledTimes(1);
    stop();
  });

  it('only takes one of the offered durations, so a stored oddity falls back to 15', () => {
    localStorage.setItem('blok:private-agent-minutes', '100000');
    expect(agentSessionMinutes.get()).toBe(15);
    expect(AGENT_SESSION_CHOICES).toEqual([5, 15, 30, 60, 120, 240]);
  });
});
