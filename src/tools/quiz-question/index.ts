import type {
  API,
  BlockAPI,
  BlockOrigin,
  BlockTool,
  BlockToolConstructorOptions,
  ChildToolRestrictions,
  SanitizerConfig,
} from '../../../types';
import { DATA_ATTR } from '../../components/constants/data-attributes';
import { rovingRadioGroup, type RovingRadioGroup } from '../../components/utils/roving-radio-group';
import { overrideStatic } from '../../components/utils/override-static';
import { describeQuizQuestion } from '../../shared/tool-descriptions/quiz-question';
import { quizQuestionSanitize } from '../../shared/tool-descriptions/sanitize/blocks';
import { isHighlightable, tokenizePrism } from '../code/prism-loader';
import { mountChildBlocks, withSlotlessDescendants } from '../nested-blocks';
import { freeChoiceId, isAnswerable, normalizeQuestion } from '../quiz/data';
import { CHOICE_LETTERS, QUIZ_ATTR, QUIZ_KEYS, QUIZ_MODE_KEY, QUIZ_QUESTION_TOOL, QUIZ_TOOL } from '../quiz/constants';
import type { QuizChoice, QuizQuestionData } from '../quiz/types';

const testid = (element: HTMLElement, name: string): void => {
  element.setAttribute('data-blok-testid', name);
};

/**
 * A written card's text. `textContent` alone drops the `<br>` a contenteditable
 * leaves behind on Enter, which is how a snippet loses its line breaks.
 * @param body - the card's text element
 */
const writtenText = (body: HTMLElement): string => {
  const copy = body.cloneNode(true) as HTMLElement;

  copy.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));

  return copy.textContent ?? '';
};

/** Origins that mean "the author just made this block". Only these seed a statement. */
const CREATION_ORIGINS: ReadonlySet<BlockOrigin | undefined> = new Set<BlockOrigin | undefined>([
  undefined,
  'user',
  'api',
  'convert',
]);

/** The reader's work on this question. Personal, in this tab only, never saved. */
interface Attempt {
  picked: string | null;
  why: string;
  written: string;
  validated: boolean;
}

/**
 * One question of a quiz: a framed card holding the statement, the cards to
 * pick from and a line to say why.
 *
 * The statement is the block's children, so it reads as ordinary page content
 * — a paragraph, a snippet, a screenshot. Everything below it is chrome: the
 * reader's pick, their reason and the correction are never saved, so answering
 * never edits the page and works when the page is read-only. The questions
 * themselves are written by an agent over MCP.
 */
export class QuizQuestionTool implements BlockTool {
  public static get describe(): typeof describeQuizQuestion {
    return describeQuizQuestion;
  }

  public static set describe(value: typeof describeQuizQuestion) {
    overrideStatic(this, 'describe', value);
  }

  private readonly api: API;
  private readonly block: BlockAPI;
  private readonly blockId: string;
  private readonly isCreation: boolean;
  private data: QuizQuestionData;
  private readOnly: boolean;
  private statementSlot: HTMLElement | null = null;
  private kicker: HTMLElement | null = null;
  private face: HTMLElement | null = null;
  private roving: RovingRadioGroup | null = null;
  private unwatchMode: (() => void) | null = null;
  /** Bumped on every redraw: a highlight that lands late must not paint a stale card. */
  private drawing = 0;
  private attempt: Attempt = { picked: null, why: '', written: '', validated: false };

  constructor({ data, api, block, readOnly, origin }: BlockToolConstructorOptions<QuizQuestionData>) {
    this.api = api;
    this.block = block;
    this.blockId = block.id;
    this.readOnly = readOnly;
    this.data = normalizeQuestion(data);
    this.isCreation = CREATION_ORIGINS.has(origin);
  }

  public render(): HTMLElement {
    const wrapper = document.createElement('div');

    wrapper.setAttribute(DATA_ATTR.tool, QUIZ_QUESTION_TOOL);
    wrapper.setAttribute(QUIZ_ATTR.question, '');
    testid(wrapper, 'quiz-question');

    const card = document.createElement('div');

    card.setAttribute(QUIZ_ATTR.card, '');

    const kicker = document.createElement('div');

    kicker.setAttribute(QUIZ_ATTR.kicker, '');
    kicker.setAttribute(DATA_ATTR.chrome, '');
    kicker.setAttribute(DATA_ATTR.mutationFree, 'true');
    kicker.setAttribute('contenteditable', 'false');

    const statement = document.createElement('div');

    statement.setAttribute(DATA_ATTR.nestedBlocks, '');
    statement.setAttribute(QUIZ_ATTR.statement, '');
    // The slot holds only child blocks; a write on a child holder is never a question edit.
    statement.setAttribute(DATA_ATTR.mutationFree, 'true');

    const face = document.createElement('div');

    card.append(kicker, statement, face);
    wrapper.append(card);
    this.statementSlot = statement;
    this.kicker = kicker;
    this.face = face;
    this.draw();

    return wrapper;
  }

  public rendered(): void {
    const quizId = this.block.parentId;

    if (quizId !== null && this.unwatchMode === null) {
      this.unwatchMode = this.api.viewState.onChange(quizId, QUIZ_MODE_KEY, () => this.draw());
    }

    const slot = this.statementSlot;

    if (slot === null) {
      return;
    }

    const children = this.api.blocks.getChildren(this.blockId);

    if (children.length === 0) {
      // Loads, undo and remote replays render before their statement arrives,
      // so only a genuine creation may seed a line to write it on.
      if (this.isCreation && !this.readOnly) {
        slot.appendChild(this.api.blocks.insertAt(undefined, undefined, { parentId: this.blockId, position: 'end' }).holder);
      }

      return;
    }

    mountChildBlocks(slot, withSlotlessDescendants(children, id => this.api.blocks.getChildren(id)));
  }

  public save(): QuizQuestionData {
    return structuredClone(this.data);
  }

  /** Undo, redo and an agent's write land here; the card is redrawn from the new data. */
  public setData(data: Partial<QuizQuestionData>): boolean {
    this.data = normalizeQuestion({ ...this.data, ...data });
    this.draw();

    return true;
  }

  public readData(param: { receive: (data: QuizQuestionData) => void }): void {
    param.receive(structuredClone(this.data));
  }

  public validate(data: QuizQuestionData): boolean {
    return data.kind === 'open' || Array.isArray(data.choices);
  }

  public setReadOnly(state: boolean): void {
    this.readOnly = state;
    this.draw();
  }

  public destroy(): void {
    this.roving?.destroy();
    this.roving = null;
    this.unwatchMode?.();
    this.unwatchMode = null;
  }

  /** Find-in-page lands on a statement block: nothing to unfold, a question is always open. */
  public expand(): void {}

  private t(key: string): string {
    return this.api.i18n.t(key);
  }

  /**
   * Whether the author asked to write this quiz. Off by default, for everyone:
   * the green mark on the right card and the correction field ARE the answer,
   * and showing them to whoever may edit the page gave the question away —
   * on a personal page the reader is the author.
   */
  private writing(): boolean {
    const quizId = this.block.parentId;

    return !this.readOnly && quizId !== null && this.api.viewState.get(quizId, QUIZ_MODE_KEY) === true;
  }

  private draw(): void {
    const face = this.face;

    if (face === null) {
      return;
    }

    this.drawing++;
    this.roving?.destroy();
    this.roving = null;
    this.drawKicker();

    face.replaceChildren();
    face.setAttribute(QUIZ_ATTR.answering, '');
    face.setAttribute(DATA_ATTR.chrome, '');
    // Answering is not an edit: every write under here is invisible to the saver.
    face.setAttribute(DATA_ATTR.mutationFree, 'true');
    face.setAttribute(DATA_ATTR.keyboardOwner, '');
    face.setAttribute('contenteditable', 'false');

    if (!isAnswerable(this.data)) {
      return;
    }

    face.append(this.data.kind === 'choice' ? this.cards() : this.writtenAnswer());

    if (this.data.kind === 'choice' && this.data.askWhy) {
      face.append(this.whyField());
    }

    if (this.writing() && this.data.kind === 'choice') {
      face.append(this.addChoice());
    }

    face.append(this.actions());

    if (this.attempt.validated) {
      face.append(...this.correction());
    } else if (this.writing()) {
      if (this.data.kind === 'open') {
        face.append(this.keyField('quiz-reference-input', QUIZ_KEYS.reference, this.data.answer ?? '', value => {
          this.update({ answer: value }, false);
        }));
      }
      face.append(this.keyField('quiz-explanation', QUIZ_KEYS.explanation, this.data.explanation, value => {
        this.update({ explanation: value }, false);
      }));
    }
  }

  private drawKicker(): void {
    const kicker = this.kicker;

    if (kicker === null) {
      return;
    }

    const label = document.createElement('span');

    label.textContent = this.t(QUIZ_KEYS.question);
    kicker.replaceChildren(label);

    if (!this.attempt.validated || this.data.kind !== 'choice') {
      return;
    }

    const right = this.attempt.picked === this.data.answerId;
    const verdict = document.createElement('span');

    verdict.setAttribute(QUIZ_ATTR.verdict, '');
    verdict.setAttribute('data-result', right ? 'right' : 'wrong');
    verdict.textContent = this.t(right ? QUIZ_KEYS.right : QUIZ_KEYS.wrong);
    testid(verdict, 'quiz-verdict');
    kicker.append(verdict);
  }

  private cards(): HTMLElement {
    const grid = document.createElement('div');

    grid.setAttribute(QUIZ_ATTR.grid, '');
    grid.setAttribute('role', 'radiogroup');
    grid.setAttribute('aria-label', this.t(QUIZ_KEYS.choices));

    const cards = this.data.choices.map((choice, index) => this.card(choice, index));

    grid.append(...cards);

    if (!this.attempt.validated) {
      this.roving = rovingRadioGroup({
        radios: cards,
        orientation: 'both',
        getSelectedIndex: () => this.data.choices.findIndex(choice => choice.id === this.attempt.picked),
        onSelect: index => this.pick(this.data.choices[index].id),
      });
    }

    return grid;
  }

  private card(choice: QuizChoice, index: number): HTMLElement {
    const card = document.createElement('div');
    const letter = document.createElement('span');
    const body = document.createElement('pre');

    // A div, not a button: a card's text is written in place, and a
    // contenteditable inside a button is not editable in any browser.
    card.setAttribute('role', 'radio');
    card.setAttribute(QUIZ_ATTR.choice, '');
    card.setAttribute('data-choice-id', choice.id);
    card.setAttribute('aria-checked', String(this.attempt.picked === choice.id));
    card.tabIndex = -1;
    testid(card, 'quiz-choice');

    letter.setAttribute(QUIZ_ATTR.letter, '');
    letter.textContent = CHOICE_LETTERS[index] ?? String(index + 1);
    letter.setAttribute('aria-hidden', 'true');

    body.setAttribute(QUIZ_ATTR.body, '');
    body.textContent = choice.text;
    this.highlight(body, choice);

    card.append(letter, body);

    if (this.attempt.validated) {
      card.setAttribute('aria-disabled', 'true');

      if (choice.id === this.data.answerId) {
        card.setAttribute('data-result', 'right');
        card.append(this.tick());
      } else if (choice.id === this.attempt.picked) {
        card.setAttribute('data-result', 'wrong');
      }
    } else if (this.writing()) {
      card.append(this.markRight(choice));
      this.makeWritable(card, body, choice);
    }

    card.addEventListener('click', () => this.pick(choice.id));
    card.addEventListener('keydown', (event: KeyboardEvent) => {
      if ((event.key === 'Enter' || event.key === ' ') && body.getAttribute('contenteditable') !== 'true') {
        event.preventDefault();
        this.pick(choice.id);
      }
    });

    return card;
  }

  /**
   * Double-click writes a card. Answering is the gesture a reader makes, so it
   * keeps the single click; writing is the deliberate second one.
   * @param card - the card element
   * @param body - its text element
   * @param choice - the card being drawn
   */
  private makeWritable(card: HTMLElement, body: HTMLElement, choice: QuizChoice): void {
    card.addEventListener('dblclick', () => {
      body.setAttribute('contenteditable', 'true');
      // A card is not a tab stop at rest; it becomes one while it is written.
      body.tabIndex = 0;
      body.focus();
    });
    body.addEventListener('input', () => {
      this.update({
        choices: this.data.choices.map(item => (item.id === choice.id ? { ...item, text: writtenText(body) } : item)),
      }, false);
    });
    body.addEventListener('blur', () => {
      body.removeAttribute('contenteditable');
      body.removeAttribute('tabindex');
    });
  }

  /**
   * Marking the right answer is the one authoring gesture left on a card, and
   * it is reversible. The destructive one is gone: a × revealed on hover sat
   * exactly where the pointer travels while READING the cards, and removed a
   * card on a mis-click with nothing to undo it visibly.
   * @param choice - the card this marks
   */
  private markRight(choice: QuizChoice): HTMLButtonElement {
    const mark = document.createElement('button');

    mark.type = 'button';
    mark.textContent = '✓';
    mark.setAttribute('aria-label', this.t(QUIZ_KEYS.markRight));
    mark.setAttribute('aria-pressed', String(this.data.answerId === choice.id));
    testid(mark, 'quiz-mark-right');
    mark.addEventListener('click', (event) => {
      event.stopPropagation();
      this.update({ answerId: this.data.answerId === choice.id ? undefined : choice.id });
    });

    return mark;
  }

  private addChoice(): HTMLButtonElement {
    const add = document.createElement('button');

    add.type = 'button';
    add.textContent = this.t(QUIZ_KEYS.addChoice);
    testid(add, 'quiz-add-choice');
    add.addEventListener('click', () => {
      const taken = new Set(this.data.choices.map(item => item.id));

      this.update({ choices: [...this.data.choices, { id: freeChoiceId(taken), text: '' }] });
    });

    return add;
  }

  /**
   * The answer key, shown to whoever may edit the page and to nobody else: a
   * reader sees it only once they have validated.
   * @param name - the test id of the field
   * @param labelKey - its label
   * @param value - the stored text
   * @param onInput - what to write it to
   */
  private keyField(name: string, labelKey: string, value: string, onInput: (value: string) => void): HTMLElement {
    const label = document.createElement('label');
    const caption = document.createElement('span');
    const area = document.createElement('textarea');

    caption.textContent = this.t(labelKey);
    area.value = value;
    area.rows = 2;
    testid(area, name);
    area.addEventListener('input', () => onInput(area.value));
    label.append(caption, area);

    return label;
  }

  /**
   * Write new data and tell the saver.
   * @param patch - the fields that changed
   * @param redraw - false while the author types, so the caret is not thrown out
   */
  private update(patch: Partial<QuizQuestionData>, redraw = true): void {
    this.data = normalizeQuestion({ ...this.data, ...patch });
    this.block.dispatchChange();

    if (redraw) {
      this.draw();
    }
  }

  private tick(): HTMLElement {
    const tick = document.createElement('span');

    tick.setAttribute(QUIZ_ATTR.tick, '');
    tick.setAttribute('aria-hidden', 'true');
    tick.textContent = '✓';

    return tick;
  }

  /**
   * Colour a card that holds code. The text is already in place, so a failed
   * or late highlight simply leaves the snippet plain.
   * @param body - the card's text element
   * @param choice - the card being drawn
   */
  private highlight(body: HTMLElement, choice: QuizChoice): void {
    const language = choice.language;

    if (language === undefined || !isHighlightable(language)) {
      return;
    }

    const drawing = this.drawing;

    void tokenizePrism(choice.text, language).then(html => {
      if (html !== null && drawing === this.drawing && body.isConnected) {
        body.innerHTML = html;
      }
    }).catch(() => undefined);
  }

  private whyField(): HTMLElement {
    return this.field('quiz-why', QUIZ_KEYS.why, this.attempt.why, value => {
      this.attempt.why = value;
    });
  }

  private writtenAnswer(): HTMLElement {
    return this.field('quiz-open-answer', QUIZ_KEYS.openAnswer, this.attempt.written, value => {
      this.attempt.written = value;
      this.refreshActions();
    });
  }

  private field(name: string, labelKey: string, value: string, onInput: (value: string) => void): HTMLElement {
    const label = document.createElement('label');
    const caption = document.createElement('span');
    const area = document.createElement('textarea');

    caption.textContent = this.t(labelKey);
    area.value = value;
    area.rows = name === 'quiz-open-answer' ? 3 : 1;
    area.disabled = this.attempt.validated;
    testid(area, name);
    area.addEventListener('input', () => onInput(area.value));
    label.append(caption, area);

    return label;
  }

  private actions(): HTMLElement {
    const actions = document.createElement('div');
    const validate = document.createElement('button');

    actions.setAttribute(QUIZ_ATTR.actions, '');
    validate.type = 'button';
    validate.textContent = this.t(QUIZ_KEYS.validate);
    validate.disabled = !this.answered();
    testid(validate, 'quiz-validate');
    validate.addEventListener('click', () => {
      if (this.answered()) {
        this.attempt.validated = true;
        this.draw();
      }
    });
    actions.append(validate);

    if (this.attempt.validated) {
      const retry = document.createElement('button');

      retry.type = 'button';
      retry.textContent = this.t(QUIZ_KEYS.retry);
      testid(retry, 'quiz-retry');
      retry.addEventListener('click', () => {
        this.attempt = { picked: null, why: '', written: '', validated: false };
        this.draw();
      });
      actions.append(retry);
    }

    return actions;
  }

  private correction(): HTMLElement[] {
    const parts: HTMLElement[] = [];

    if (this.data.kind === 'open' && this.data.answer !== undefined) {
      parts.push(this.note('quiz-reference', QUIZ_KEYS.reference, this.data.answer));
    }

    if (this.data.explanation !== '') {
      const correction = this.note('quiz-correction', QUIZ_KEYS.explanation, this.data.explanation);

      correction.setAttribute('role', 'status');

      if (this.data.kind === 'choice') {
        correction.setAttribute('data-result', this.attempt.picked === this.data.answerId ? 'right' : 'wrong');
      }
      parts.push(correction);
    }

    return parts;
  }

  private note(name: string, labelKey: string, text: string): HTMLElement {
    const note = document.createElement('div');
    const caption = document.createElement('span');
    const body = document.createElement('p');

    caption.textContent = this.t(labelKey);
    body.textContent = text;
    note.append(caption, body);
    testid(note, name);

    return note;
  }

  private answered(): boolean {
    return this.data.kind === 'choice' ? this.attempt.picked !== null : this.attempt.written.trim() !== '';
  }

  private pick(id: string): void {
    if (this.attempt.validated) {
      return;
    }

    this.attempt.picked = id;
    this.face?.querySelectorAll<HTMLElement>(`[${QUIZ_ATTR.choice}]`).forEach(card => {
      card.setAttribute('aria-checked', String(card.getAttribute('data-choice-id') === id));
    });
    this.roving?.refresh();
    this.refreshActions();
  }

  private refreshActions(): void {
    const validate = this.face?.querySelector<HTMLButtonElement>('[data-blok-testid="quiz-validate"]');

    if (validate !== null && validate !== undefined) {
      validate.disabled = !this.answered();
    }
  }

  public static get sanitize(): SanitizerConfig {
    return quizQuestionSanitize();
  }

  public static get isReadOnlySupported(): boolean {
    return true;
  }

  /** Enter at the end of a statement adds another statement line, it never leaves the question. */
  public static get keepsChildrenOnEnter(): boolean {
    return true;
  }

  /** Deleting a question deletes the statement it asks about. */
  public static get deletesChildren(): boolean {
    return true;
  }

  /**
   * A question is layout: the quiz is the block a reader drags and selects, so
   * the question carries no handle, no toolbar and no selection of its own.
   * Matches TabTool, whose panel belongs to its tabs block.
   */
  public static get isLayout(): boolean {
    return true;
  }

  /** A quiz never nests in a question, and a question never nests in a question. */
  public static get childTools(): ChildToolRestrictions {
    return { deny: [QUIZ_TOOL, QUIZ_QUESTION_TOOL] };
  }
}

export type { QuizQuestionData };
