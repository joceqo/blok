import type { PropertyDefinition, PropertyValue, SelectOption } from '../../src/shared/database/types';

export type { SelectOption };

export interface SelectEditorHandle {
  readonly isOpen: boolean;
  close(): void;
}

export function createOptionPill(option: Pick<SelectOption, 'label' | 'color'>): HTMLSpanElement;

export function openSelectEditor(
  property: PropertyDefinition,
  value: PropertyValue | undefined,
  anchor: HTMLElement,
  context: {
    i18n: { t(key: string): string };
    readOnly: false;
    maxSelections: number;
    selectOptionToCreate(label: string): SelectOption | null;
    onCommit(value: PropertyValue): void;
    onClose(): void;
  },
): SelectEditorHandle;
