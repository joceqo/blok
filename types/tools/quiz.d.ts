import { SanitizerConfig } from '../configs';
import { BlockTool, BlockToolConstructorOptions, ChildToolRestrictions } from './block-tool';
import { BlockToolData } from './block-tool-data';
import { ToolboxConfig } from './tool-settings';

/**
 * Quiz Tool's input and output data format.
 * The questions are its `quiz-question` child blocks (contentIds), and the
 * pages to revise are its `page-link` children. Which mode the block is in,
 * and every answer a reader gives, are personal state and are never saved.
 */
export interface QuizData extends BlockToolData {
  /**
   * Plain-text name of the series (no HTML). Empty for an untitled quiz.
   */
  title: string;
}

/**
 * What a question asks for: one card among several, or a written answer.
 */
export type QuizQuestionKind = 'choice' | 'open';

/**
 * One card of a multiple-choice question.
 */
export interface QuizChoice {
  /**
   * Stable id, unique within the question. `answerId` points at it.
   */
  id: string;

  /**
   * Plain text (no HTML). Line breaks are kept, so a card may hold a snippet.
   */
  text: string;

  /**
   * Highlight the card as code in this language, e.g. "nginx". Absent on a
   * card that holds prose.
   */
  language?: string;
}

/**
 * Quiz Question Tool's input and output data format.
 * The statement is its child blocks, so it may hold paragraphs, code or images.
 */
export interface QuizQuestionData extends BlockToolData {
  /**
   * One card among several, or a written answer.
   */
  kind: QuizQuestionKind;

  /**
   * The cards. Empty for an open question.
   */
  choices: QuizChoice[];

  /**
   * Id of the right card. Absent while the author has not marked one, and on
   * an open question.
   */
  answerId?: string;

  /**
   * The reference answer an open question reveals. Absent on a choice question.
   */
  answer?: string;

  /**
   * What the correction explains once the reader validates. Plain text with
   * line breaks kept.
   */
  explanation: string;

  /**
   * Whether the reader is asked to justify the card they picked.
   */
  askWhy: boolean;
}

/**
 * Quiz Tool constructor options
 */
export type QuizConstructorOptions = BlockToolConstructorOptions<QuizData>;

/**
 * Quiz Question Tool constructor options
 */
export type QuizQuestionConstructorOptions = BlockToolConstructorOptions<QuizQuestionData>;

/**
 * Quiz Tool for the Blok Editor
 * A series of questions about the page it sits in
 */
export declare class QuizTool implements BlockTool {
  /**
   * Tool's Toolbox settings
   */
  static toolbox?: ToolboxConfig;

  /**
   * Sanitizer rules description
   */
  static sanitize?: SanitizerConfig;

  /**
   * A reader answers a quiz in a page they may not edit
   */
  static isReadOnlySupported?: boolean;

  /**
   * Enter inside a question never unwraps the quiz
   */
  static keepsChildrenOnEnter?: boolean;

  /**
   * Deleting the quiz deletes its questions
   */
  static deletesChildren?: boolean;

  /**
   * Only `quiz-question` and `page-link` blocks may be direct children
   */
  static childTools?: ChildToolRestrictions;

  constructor(options: QuizConstructorOptions);

  render(): HTMLElement;

  validate(data: QuizData): boolean;

  save(): QuizData;

  setReadOnly(state: boolean): void;
}

/**
 * Quiz Question Tool for the Blok Editor
 * One question of a quiz; its statement is its child blocks
 */
export declare class QuizQuestionTool implements BlockTool {
  /**
   * Sanitizer rules description
   */
  static sanitize?: SanitizerConfig;

  /**
   * A reader answers a question in a page they may not edit
   */
  static isReadOnlySupported?: boolean;

  /**
   * Enter at the end of a statement adds another statement line
   */
  static keepsChildrenOnEnter?: boolean;

  /**
   * Deleting a question deletes its statement
   */
  static deletesChildren?: boolean;

  /**
   * A quiz may not be nested inside a question
   */
  static childTools?: ChildToolRestrictions;

  constructor(options: QuizQuestionConstructorOptions);

  render(): HTMLElement;

  validate(data: QuizQuestionData): boolean;

  save(): QuizQuestionData;

  setReadOnly(state: boolean): void;
}
