import type {mountPageTable as MountPageTable, PageTableData} from '../../../types/tools/page-table';
import {loadHostSheet} from '../../components/utils/lazy-styles';
import {rowMatchesFilters, rowMatchesFilterTree} from '../../shared/database/database-query';
import {DatabaseTableColumnDrag} from './database-table-column-drag';
import {DatabaseTableView, createTableState} from './database-table-view';
import {DatabaseViewControls} from './database-view-controls';
import type {DatabaseViewConfig} from './types';
import {withPropertyOrder} from './view-settings';

/** A read-only projection of external page records through the database's normal table and grid. */
export const mountPageTable: typeof MountPageTable = (host, options) => {
  void loadHostSheet('database');
  const state = createTableState();
  let table: DatabaseTableView | undefined;
  let columnDrag: DatabaseTableColumnDrag | undefined;
  let previousPeek: string | undefined;
  let current: PageTableData | undefined;
  let savedView: DatabaseViewConfig | undefined;
  const personal = new Map<string, unknown>();
  const noWrite = (): void => undefined;
  const controls = new DatabaseViewControls({
    i18n: options.i18n,
    fallback: {get: key => personal.get(key), set: (key, value) => personal.set(key, value)},
    savedView: () => savedView,
    schema: () => current?.schema ?? [],
    locked: () => true,
    readOnly: () => false,
    viewCount: () => 1,
    layouts: ['table'],
    updateView: noWrite,
    setLayout: noWrite,
    setLocked: noWrite,
    duplicateView: noWrite,
    deleteView: noWrite,
    copyViewLink: noWrite,
    groups: () => [],
    rerender: render,
  });
  const tableHost = document.createElement('div');

  controls.filterBar.hidden = true;
  host.replaceChildren(controls.filterBar, tableHost);

  function activateCell(event: MouseEvent | KeyboardEvent): void {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event instanceof MouseEvent && event.button !== 0) return;
    if (event instanceof KeyboardEvent && (event.repeat || !['Enter', ' '].includes(event.key))) return;
    const target = event.target;
    if (!(target instanceof Element) || target.closest('a, button, input')) return;
    const cell = target.closest<HTMLElement>('[role="gridcell"]');
    const id = cell?.closest<HTMLElement>('[data-row-id]')?.dataset.rowId;
    const propertyId = cell?.dataset.propertyId;
    const row = current?.rows.find(record => record.id === id);
    if (!row || !propertyId) return;

    if (propertyId === current?.titlePropertyId && options.openTitleOnClick &&
      (event instanceof MouseEvent || event.key === 'Enter')) {
      cell?.focus({preventScroll: true});
      options.open(row.id);
    } else if (cell?.dataset.type === 'checkbox' && options.toggleCheckbox) {
      cell.focus({preventScroll: true});
      options.toggleCheckbox(row.id, propertyId, row.properties[propertyId] !== true);
    } else return;

    event.preventDefault();
    event.stopPropagation();
  }

  if (options.openTitleOnClick || options.toggleCheckbox) {
    host.addEventListener('click', activateCell, true);
    host.addEventListener('keydown', activateCell, true);
  }
  function render(): void {
    const data = current;

    if (!data || !savedView) return;
    const view = controls.effective(savedView);
    const rows = view.filters.length || view.filterTree ? data.rows.filter(row =>
      rowMatchesFilters(row, view.filters, data.schema) && rowMatchesFilterTree(row, view.filterTree, data.schema)) : data.rows;
    const hadFocus = tableHost.contains(document.activeElement);
    columnDrag?.destroy();
    table?.destroy();
    const visible = new Set(rows.map(row => row.id));
    const columns = new Set(data.schema.map(property => property.id));
    const peek = data.peekedId;
    if (peek && peek !== previousPeek && visible.has(peek)) {
      const cell = {rowId: peek, propertyId: data.titlePropertyId};
      state.selection = {kind:'cell', anchor:cell, focus:cell};
    } else if (state.selection?.kind === 'cell') {
      const {anchor, focus} = state.selection;
      if (![anchor, focus].every(cell => visible.has(cell.rowId) && columns.has(cell.propertyId))) state.selection = null;
    } else if (state.selection?.kind === 'rows') {
      const remaining = state.selection.rowIds.filter(id => visible.has(id));
      state.selection = remaining.length ? {kind:'rows', rowIds:remaining} : null;
    }
    previousPeek = peek;
    state.focused = hadFocus;
    if (!hadFocus) delete state.focusedCell;
    state.loaded.set('', rows.length);
    table = new DatabaseTableView({
      i18n: options.i18n,
      readOnly: true,
      schema: data.schema,
      rows,
      titlePropertyId: data.titlePropertyId,
      state,
      openRow: options.open,
      hostFilters: {
        byColumn: (id, anchor) => controls.filterBy(id, anchor),
        edit: anchor => controls.openSettings(anchor, 'filter'),
      },
      peek: {rowId: () => peek ?? null, close: options.close},
      view,
    });
    const element = table.createView();
    const grid = element.querySelector<HTMLElement>('[role=grid]');
    grid?.setAttribute('aria-label', data.label);
    const orderChanged = options.onColumnOrderChange;
    columnDrag = grid && orderChanged ? new DatabaseTableColumnDrag({
      grid, state,
      onDrop: (id, beforeId) => orderChanged(withPropertyOrder(view, data.schema, id, beforeId).map(property => property.id)),
    }) : undefined;
    if (options.toggleCheckbox) {
      element.querySelectorAll('[role="gridcell"][data-type="checkbox"]').forEach(cell => {
        cell.setAttribute('aria-readonly', 'false');
      });
    }
    tableHost.replaceChildren(element);
    options.onVisibleRowsChange?.(rows);
  }

  return {
    update(data) {
      current = data;
      const columns = new Set(data.schema.map(property => property.id));
      const propertyIds = [...new Set([...(data.columnOrder ?? []), ...columns])].filter(id => columns.has(id));

      savedView = {
        id:data.label, type:'table', name:data.label, position:'a0', filters:[], sorts:[],
        visibleProperties: propertyIds,
        properties: propertyIds.map(id => ({id, width:data.widths[id]})),
      };
      render();
      controls.refresh();
    },
    destroy() {
      host.removeEventListener('click', activateCell, true);
      host.removeEventListener('keydown', activateCell, true);
      columnDrag?.destroy();
      table?.destroy();
      controls.destroy();
      host.replaceChildren();
    },
  };
};
