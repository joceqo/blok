// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { validateAgainst } from '../../../../src/shared/schema/validate';
import { BUILT_IN_TOOL_RUNTIMES } from '../../../../src/shared/tool-actions';
import { DATABASE_ACTION_HANDLERS } from '../../../../src/shared/tool-actions/database';
import { describeDatabase } from '../../../../src/shared/tool-descriptions/database';
import { DATABASE_ROW_DATA } from '../../../../src/shared/tool-descriptions/database-row';
import { createFakeCtx, docOf } from './fake-ctx';

import type { ToolActionImpl } from '../../../../types/tools/tool-description';
import type { FakeDoc } from './fake-ctx';

const handler = (name: string): ToolActionImpl => {
  const found = DATABASE_ACTION_HANDLERS[name];

  if (found === undefined) {
    throw new Error(`Missing database handler "${name}".`);
  }

  return found;
};

const run = (doc: FakeDoc, id: string, name: string, args: Record<string, unknown>): unknown =>
  handler(name).run(createFakeCtx(doc, id), args, undefined);

const rowData = (doc: FakeDoc, rowId: string): Record<string, unknown> =>
  doc.get(rowId)?.data as Record<string, unknown>;

/** A database with a date property and the piscine row: Tuesday 2026-12-15, 12:30–13:30. */
const piscine = (): { doc: FakeDoc; id: string; date: string; rowId: string } => {
  const seed = createFakeCtx(docOf([]), undefined, 'database');
  const { id } = handler('create').run(seed, {}, undefined) as { id: string };
  const doc = seed.doc;
  const { propertyId: date } = run(doc, id, 'addProperty', { name: 'Quand', type: 'date' }) as { propertyId: string };
  const { rowId } = run(doc, id, 'addRow', { values: { [date]: '2026-12-15T12:30/2026-12-15T13:30' } }) as { rowId: string };

  return { doc, id, date, rowId };
};

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('database.setRecurrence', () => {
  it('stores "Piscine chaque mardi" once on the row, beside its date, with no new row', () => {
    const { doc, id, date, rowId } = piscine();
    const rowsBefore = doc.get(id)?.children?.length;

    run(doc, id, 'setRecurrence', { rowId, propertyId: date, rule: { freq: 'weekly', byDay: ['TU'] }, timeZone: 'Europe/Paris' });

    expect(rowData(doc, rowId).recurrence).toEqual({ [date]: { rrule: 'FREQ=WEEKLY;BYDAY=TU', timeZone: 'Europe/Paris' } });
    expect((rowData(doc, rowId).properties as Record<string, unknown>)[date]).toBe('2026-12-15T12:30/2026-12-15T13:30');
    expect(doc.get(id)?.children?.length).toBe(rowsBefore);
    expect(validateAgainst(DATABASE_ROW_DATA, rowData(doc, rowId))).toEqual([]);
  });

  it('takes a raw RRULE, writes a day end in RRULE form, and null removes the rule', () => {
    const { doc, id, date, rowId } = piscine();

    run(doc, id, 'setRecurrence', { rowId, propertyId: date, rule: 'RRULE:FREQ=WEEKLY;INTERVAL=2', timeZone: 'Europe/Paris' });
    expect((rowData(doc, rowId).recurrence as Record<string, { rrule: string }>)[date].rrule).toBe('FREQ=WEEKLY;INTERVAL=2');
    run(doc, id, 'setRecurrence', { rowId, propertyId: date, rule: { freq: 'weekly', until: '2027-06-29' } });
    // The zone stays when the call leaves it out.
    expect((rowData(doc, rowId).recurrence as Record<string, unknown>)[date]).toEqual({ rrule: 'FREQ=WEEKLY;UNTIL=20270629T215959Z', timeZone: 'Europe/Paris' });
    run(doc, id, 'setRecurrence', { rowId, propertyId: date, rule: null });
    expect(rowData(doc, rowId)).not.toHaveProperty('recurrence');
  });

  it('works where the runtime has no Intl (the Go server\'s engine): the zone is kept, a timed end stays a wall time', () => {
    const { doc, id, date, rowId } = piscine();

    vi.stubGlobal('Intl', undefined);
    try {
      run(doc, id, 'setRecurrence', { rowId, propertyId: date, rule: { freq: 'weekly', until: '2027-06-29' }, timeZone: 'Europe/Paris' });
    } finally {
      vi.unstubAllGlobals();
    }
    expect((rowData(doc, rowId).recurrence as Record<string, unknown>)[date]).toEqual({ rrule: 'FREQ=WEEKLY;UNTIL=20270629T235959', timeZone: 'Europe/Paris' });
  });

  it('a cleared date takes its rule along in the same write, as a reminder does', () => {
    const { doc, id, date, rowId } = piscine();

    run(doc, id, 'setRecurrence', { rowId, propertyId: date, rule: { freq: 'daily' } });
    run(doc, id, 'setRowValues', { rowId, values: { [date]: null } });
    expect(rowData(doc, rowId)).not.toHaveProperty('recurrence');
  });

  it('a new first date carries the series: Tuesday to Wednesday moves BYDAY and the cancelled week', () => {
    const { doc, id, date, rowId } = piscine();

    run(doc, id, 'setRecurrence', { rowId, propertyId: date, rule: { freq: 'weekly', byDay: ['TU'] }, timeZone: 'Europe/Paris' });
    run(doc, id, 'editOccurrence', { rowId, propertyId: date, occurrence: '2026-12-22T12:30', cancel: true });
    run(doc, id, 'setRowValues', { rowId, values: { [date]: '2026-12-16T12:30/2026-12-16T13:30' } });
    expect((rowData(doc, rowId).recurrence as Record<string, unknown>)[date]).toEqual({
      rrule: 'FREQ=WEEKLY;BYDAY=WE', timeZone: 'Europe/Paris', exdates: { '2026-12-23T12:30': true },
    });
  });

  it('refuses a rule it cannot expand, a property that is not a date, and an undated row', () => {
    const { doc, id, date, rowId } = piscine();
    const { rowId: undated } = run(doc, id, 'addRow', {}) as { rowId: string };
    const { propertyId: text } = run(doc, id, 'addProperty', { name: 'Notes', type: 'text' }) as { propertyId: string };

    expect(() => run(doc, id, 'setRecurrence', { rowId, propertyId: date, rule: 'FREQ=WEEKLY;BYSETPOS=1' })).toThrow(/rule/);
    expect(() => run(doc, id, 'setRecurrence', { rowId, propertyId: text, rule: { freq: 'daily' } })).toThrow(/not a date/);
    expect(() => run(doc, id, 'setRecurrence', { rowId: undated, propertyId: date, rule: { freq: 'daily' } })).toThrow(/no date/);
    expect(() => run(doc, id, 'setRecurrence', { rowId, propertyId: date, rule: { freq: 'daily' }, timeZone: 'Mars/Olympus' })).toThrow(/zone/);
  });
});

describe('database.editOccurrence', () => {
  it('cancels one Tuesday (EXDATE), moves another to 13:00 (RECURRENCE-ID), and restores', () => {
    const { doc, id, date, rowId } = piscine();
    const recurrence = (): unknown => (rowData(doc, rowId).recurrence as Record<string, unknown> | undefined)?.[date];

    run(doc, id, 'setRecurrence', { rowId, propertyId: date, rule: { freq: 'weekly', byDay: ['TU'] }, timeZone: 'Europe/Paris' });
    run(doc, id, 'editOccurrence', { rowId, propertyId: date, occurrence: '2026-12-22T12:30', cancel: true });
    run(doc, id, 'editOccurrence', { rowId, propertyId: date, occurrence: '2026-12-29T12:30', value: '2026-12-29T13:00/2026-12-29T14:00' });

    expect(recurrence()).toEqual({
      rrule: 'FREQ=WEEKLY;BYDAY=TU',
      timeZone: 'Europe/Paris',
      exdates: { '2026-12-22T12:30': true },
      overrides: { '2026-12-29T12:30': '2026-12-29T13:00/2026-12-29T14:00' },
    });
    expect(validateAgainst(DATABASE_ROW_DATA, rowData(doc, rowId))).toEqual([]);
    run(doc, id, 'editOccurrence', { rowId, propertyId: date, occurrence: '2026-12-22T12:30', restore: true });
    run(doc, id, 'editOccurrence', { rowId, propertyId: date, occurrence: '2026-12-29T12:30', restore: true });
    expect(recurrence()).toEqual({ rrule: 'FREQ=WEEKLY;BYDAY=TU', timeZone: 'Europe/Paris' });
  });

  it('refuses an occurrence the rule does not have, a bad value, and a row with no rule', () => {
    const { doc, id, date, rowId } = piscine();

    expect(() => run(doc, id, 'editOccurrence', { rowId, propertyId: date, occurrence: '2026-12-22T12:30', cancel: true })).toThrow(/does not repeat/);
    run(doc, id, 'setRecurrence', { rowId, propertyId: date, rule: { freq: 'weekly' } });
    expect(() => run(doc, id, 'editOccurrence', { rowId, propertyId: date, occurrence: '2026-12-23T12:30', cancel: true })).toThrow(/no occurrence/);
    expect(() => run(doc, id, 'editOccurrence', { rowId, propertyId: date, occurrence: '2026-12-22T12:30', value: 'demain' })).toThrow(/date value/);
    expect(() => run(doc, id, 'editOccurrence', { rowId, propertyId: date, occurrence: '2026-12-22T12:30' })).toThrow(/one of/);
  });
});

describe('recurrence command declarations', () => {
  const argsOf = (name: string): Record<string, unknown> => describeDatabase().actions?.find(action => action.name === name)?.args ?? {};

  it('declares both commands, validates their arguments and wires the handlers', () => {
    expect(validateAgainst(argsOf('setRecurrence'), { rowId: 'r', propertyId: 'p', rule: { freq: 'weekly', byDay: ['TU'], count: 10 }, timeZone: 'Europe/Paris' })).toEqual([]);
    expect(validateAgainst(argsOf('setRecurrence'), { rowId: 'r', propertyId: 'p', rule: 'FREQ=DAILY' })).toEqual([]);
    expect(validateAgainst(argsOf('setRecurrence'), { rowId: 'r', propertyId: 'p', rule: null })).toEqual([]);
    expect(validateAgainst(argsOf('setRecurrence'), { rowId: 'r', propertyId: 'p', rule: { freq: 'hourly' } }).length).toBeGreaterThan(0);
    expect(validateAgainst(argsOf('editOccurrence'), { rowId: 'r', propertyId: 'p', occurrence: '2026-12-22T12:30', cancel: true })).toEqual([]);
    for (const name of ['setRecurrence', 'editOccurrence']) {
      expect(BUILT_IN_TOOL_RUNTIMES.get('database')?.actions[name], name).toBe(handler(name));
    }
  });
});
