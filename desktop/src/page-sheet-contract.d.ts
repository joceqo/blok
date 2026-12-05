import type {I18n} from '../../types';
import type {ToolsConfig} from '../../types/api/tools';
import type {DatabaseRow, PropertyDefinition} from '../../types/tools/database';
import type {Blok} from '@bloklabs/core/full';

export interface HostRowSheetOptions {
  i18n: I18n;
  titlePropertyId: string;
  descriptionPropertyId?: string;
  toolsConfig?: ToolsConfig;
  editorConstructor?: typeof Blok;
  onPeek(rowId?: string): void;
  onExpand?(rowId: string): boolean;
  editableCheckbox?: string;
  onToggleCheckbox?(rowId: string, checked: boolean): void;
}

export function mountHostRowSheet(wrapper: HTMLElement, options: HostRowSheetOptions): {
  open(id: string): void;
  close(): void;
  update(schema: PropertyDefinition[], rows: DatabaseRow[]): void;
  destroy(): void;
};

export interface HostPageSheetOptions {
  pageId: string;
  title: string;
  i18n?: I18n;
  onClose(): void;
  onOpenFullPage(): void;
  onPrevious?(): void;
  onNext?(): void;
}
export function mountHostPageSheet(wrapper: HTMLElement, editorSlot: HTMLElement, options: HostPageSheetOptions): {
  setNeighbors(previous: boolean, next: boolean): void;
  destroy(): void;
};
