import type {I18n} from '../api/i18n';
import type {DatabaseRow, PropertyDefinition} from './database';

export interface PageTableData {
  label: string;
  schema: PropertyDefinition[];
  rows: DatabaseRow[];
  titlePropertyId: string;
  widths: Record<string, number>;
  columnOrder?: readonly string[];
  peekedId?: string;
}

export function mountPageTable(host: HTMLElement, options: {
  i18n: I18n;
  open(id: string): void;
  close(): void;
  openTitleOnClick?: boolean;
  toggleCheckbox?(id: string, propertyId: string, checked: boolean): void;
  onColumnOrderChange?(columns: string[]): void;
  onVisibleRowsChange?(rows: DatabaseRow[]): void;
}): {
  update(data: PageTableData): void;
  destroy(): void;
};
