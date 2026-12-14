import type {
  API,
  BlockAPI,
  BlockOrigin,
  BlockTool,
  BlockToolConstructorOptions,
  ChildToolRestrictions,
  SanitizerConfig,
  ToolboxConfig,
} from '../../../types';
import { DATA_ATTR } from '../../components/constants/data-attributes';
import { IconHelp20 } from '../../components/icons';
import { overrideStatic } from '../../components/utils/override-static';
import { describeQuiz } from '../../shared/tool-descriptions/quiz';
import { quizSanitize } from '../../shared/tool-descriptions/sanitize/blocks';
import { mountChildBlocks } from '../nested-blocks';
import { normalizeQuiz, seedChoices } from './data';
import { renderQuizPreview } from './preview';
import { PAGE_LINK_TOOL, QUIZ_ATTR, QUIZ_KEYS, QUIZ_MODE_KEY, QUIZ_QUESTION_TOOL, QUIZ_TOOL } from './constants';
import type { QuizData } from './types';

/** Origins that mean "the author just made this block". Only these seed a question. */
const CREATION_ORIGINS: ReadonlySet<BlockOrigin | undefined> = new Set<BlockOrigin | undefined>([
  undefined,
  'user',
  'api',
  'convert',
]);

/**
 * A series of questions about the page it sits in. The questions are its
 * `quiz-question` children and the pages to revise its `page-link` children,
 * so the quiz itself saves nothing but its name.
 *
 * `/quiz` makes an empty one. What fills it is an agent over MCP, reading the
 * page and writing the questions that test it.
 */
export class QuizTool implements BlockTool {
  public static get describe(): typeof describeQuiz {
    return describeQuiz;
  }

  public static set describe(value: typeof describeQuiz) {
    overrideStatic(this, 'describe', value);
  }

  private readonly api: API;
  private readonly block: BlockAPI;
  private readonly blockId: string;
  private readonly isCreation: boolean;
  private data: QuizData;
  private readOnly: boolean;
  private slot: HTMLElement | null = null;
  private title: HTMLInputElement | null = null;
  private addButton: HTMLButtonElement | null = null;
  private modeButton: HTMLButtonElement | null = null;

  constructor({ data, api, block, readOnly, origin }: BlockToolConstructorOptions<QuizData>) {
    this.api = api;
    this.block = block;
    this.blockId = block.id;
    this.readOnly = readOnly;
    this.data = normalizeQuiz(data);
    this.isCreation = CREATION_ORIGINS.has(origin);
  }

  public render(): HTMLElement {
    const wrapper = document.createElement('div');

    wrapper.setAttribute(DATA_ATTR.tool, QUIZ_TOOL);
    wrapper.setAttribute(QUIZ_ATTR.root, '');
    wrapper.setAttribute('data-blok-testid', 'quiz');

    const title = document.createElement('input');

    title.type = 'text';
    title.value = this.data.title;
    title.placeholder = this.api.i18n.t(QUIZ_KEYS.titlePlaceholder);
    title.setAttribute('aria-label', this.api.i18n.t(QUIZ_KEYS.titlePlaceholder));
    title.setAttribute('data-blok-testid', 'quiz-title');
    // The name is an input: its edits are dispatched by hand, never observed.
    title.setAttribute(DATA_ATTR.mutationFree, 'true');
    title.readOnly = this.readOnly;
    title.addEventListener('input', () => {
      this.data = normalizeQuiz({ title: title.value });
      this.block.dispatchChange();
    });

    const mode = document.createElement('button');

    mode.type = 'button';
    mode.setAttribute(DATA_ATTR.chrome, '');
    mode.setAttribute(DATA_ATTR.mutationFree, 'true');
    mode.setAttribute('contenteditable', 'false');
    mode.setAttribute('data-blok-testid', 'quiz-mode');
    mode.addEventListener('click', () => this.setWriting(!this.writing()));

    const header = document.createElement('div');

    header.setAttribute(QUIZ_ATTR.header, '');
    header.append(title, mode);

    const slot = document.createElement('div');

    slot.setAttribute(DATA_ATTR.nestedBlocks, '');
    slot.setAttribute(QUIZ_ATTR.questions, '');
    slot.setAttribute(DATA_ATTR.mutationFree, 'true');

    const add = document.createElement('button');

    add.type = 'button';
    add.textContent = this.api.i18n.t(QUIZ_KEYS.addQuestion);
    add.setAttribute(DATA_ATTR.chrome, '');
    add.setAttribute(DATA_ATTR.mutationFree, 'true');
    add.setAttribute('contenteditable', 'false');
    add.setAttribute('data-blok-testid', 'quiz-add-question');
    add.hidden = true;
    add.addEventListener('click', () => this.addQuestion());

    wrapper.append(header, slot, add);
    this.title = title;
    this.modeButton = mode;
    this.slot = slot;
    this.addButton = add;
    this.syncControls();

    return wrapper;
  }

  /** Off by default, for everyone: a quiz that shows its answer key is not a quiz. */
  private writing(): boolean {
    return !this.readOnly && this.api.viewState.get(this.blockId, QUIZ_MODE_KEY) === true;
  }

  private setWriting(state: boolean): void {
    this.api.viewState.set(this.blockId, QUIZ_MODE_KEY, state);
    this.syncControls();
  }

  private syncControls(): void {
    const writing = this.writing();

    if (this.modeButton !== null) {
      this.modeButton.textContent = this.api.i18n.t(writing ? QUIZ_KEYS.answer : QUIZ_KEYS.write);
      this.modeButton.setAttribute('aria-pressed', String(writing));
      this.modeButton.hidden = this.readOnly;
    }

    if (this.addButton !== null) {
      this.addButton.hidden = !writing;
    }
  }

  public rendered(): void {
    const slot = this.slot;

    if (slot === null) {
      return;
    }

    const children = this.api.blocks.getChildren(this.blockId);

    if (children.length === 0) {
      // Loads, undo and remote replays render before their questions arrive,
      // so only a genuine creation may seed one. See TabsTool.rendered().
      if (this.isCreation) {
        this.seedQuestion();
      }

      return;
    }

    // Only a question or a page to revise is mounted: a rogue child that
    // arrived by replay never renders as a phantom question.
    mountChildBlocks(slot, children.filter(child => child.name === QUIZ_QUESTION_TOOL || child.name === PAGE_LINK_TOOL));
  }

  public save(): QuizData {
    return { ...this.data };
  }

  /** Undo, redo and a peer's rename land here; the name is applied in place. */
  public setData(data: Partial<QuizData>): boolean {
    this.data = normalizeQuiz({ ...this.data, ...data });

    if (this.title !== null && this.title.value !== this.data.title) {
      this.title.value = this.data.title;
    }

    return true;
  }

  public readData(param: { receive: (data: QuizData) => void }): void {
    param.receive({ ...this.data });
  }

  public validate(data: QuizData): boolean {
    return typeof data.title === 'string';
  }

  public setReadOnly(state: boolean): void {
    this.readOnly = state;

    if (this.title !== null) {
      this.title.readOnly = state;
    }

    this.syncControls();
  }

  private seedQuestion(): void {
    if (this.api.blocks.getBlockIndex(this.blockId) === undefined) {
      return;
    }

    this.addQuestion();
  }

  private addQuestion(): void {
    const slot = this.slot;

    if (slot === null) {
      return;
    }

    const question = this.api.blocks.insertAt(
      QUIZ_QUESTION_TOOL,
      { kind: 'choice', choices: seedChoices(), explanation: '', askWhy: true },
      { parentId: this.blockId, position: 'end' }
    );

    // The question seeds its own statement in its own `rendered()`: asking for
    // it here, inside this insert, looks it up before it is registered and
    // throws — which rolls the whole insertion back, quiz included.
    slot.appendChild(question.holder);
  }

  public static get toolbox(): ToolboxConfig {
    return {
      icon: IconHelp20,
      titleKey: 'quiz',
      name: QUIZ_TOOL,
      searchTerms: ['quiz', 'question', 'questions', 'qcm', 'exercise', 'test'],
      section: 'advanced',
      preview: { render: renderQuizPreview, descriptionKey: 'toolbox.preview.quiz' },
    };
  }

  public static get sanitize(): SanitizerConfig {
    return quizSanitize();
  }

  public static get isReadOnlySupported(): boolean {
    return true;
  }

  /** Enter inside a question adds a statement line; it never unwraps the quiz. */
  public static get keepsChildrenOnEnter(): boolean {
    return true;
  }

  /** Deleting the quiz deletes its questions and their statements. */
  public static get deletesChildren(): boolean {
    return true;
  }

  /**
   * The quiz keeps its own register of questions, so Tab must never walk an
   * outside block into it. See TabsTool.
   */
  public static get ownsChildren(): boolean {
    return true;
  }

  /** Questions, plus the pages a reader is sent back to revise. */
  public static get childTools(): ChildToolRestrictions {
    return { allow: [QUIZ_QUESTION_TOOL, PAGE_LINK_TOOL] };
  }
}

export type { QuizData };
