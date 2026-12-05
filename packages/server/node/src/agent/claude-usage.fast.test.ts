import { expect, it } from 'vitest';
import { claudeWindows } from './claude-usage.ts';

/** What `/api/oauth/usage` actually answered on a signed-in Mac. */
const payload = {
  five_hour: { utilization: 3.0, resets_at: '2026-11-29T17:20:00.749131+00:00' },
  seven_day: { utilization: 6.0, resets_at: '2026-12-05T14:00:00.749151+00:00' },
  seven_day_opus: null,
  seven_day_sonnet: null,
  promo_credits: null,
};

it('turns the buckets it knows into named windows, newest limit first', () => {
  const windows = claudeWindows(payload);

  expect(windows).toEqual([
    { name: 'Limite sur 5 h', usedPercent: 3, resetsAt: Math.floor(Date.parse(payload.five_hour.resets_at) / 1000) },
    { name: 'Limite hebdomadaire', usedPercent: 6, resetsAt: Math.floor(Date.parse(payload.seven_day.resets_at) / 1000) },
  ]);
});

/** Null buckets are windows this plan does not have, not zeros. */
it('leaves out a bucket the plan does not have, rather than drawing it empty', () => {
  expect(claudeWindows({ five_hour: null, seven_day: { utilization: 6 } }).map((w) => w.name))
    .toEqual(['Limite hebdomadaire']);
});

it('reads a percentage whichever of the three spellings is used', () => {
  expect(claudeWindows({ five_hour: { used_percentage: 12 } })[0]?.usedPercent).toBe(12);
  expect(claudeWindows({ five_hour: { usedPercentage: '34' } })[0]?.usedPercent).toBe(34);
});

it('keeps a window whose reset time is missing or unreadable', () => {
  const [window] = claudeWindows({ seven_day: { utilization: 6, resets_at: 'pas une date' } });

  expect(window?.usedPercent).toBe(6);
  expect(window?.resetsAt).toBeUndefined();
});

it('answers nothing for a payload with no bucket at all', () => {
  expect(claudeWindows({})).toEqual([]);
  expect(claudeWindows(null)).toEqual([]);
});
