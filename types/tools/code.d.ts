import { ConversionConfig, PasteConfig, SanitizerConfig } from '../configs';
import { BlockTool, BlockToolConstructorOptions } from './block-tool';
import { BlockToolData } from './block-tool-data';
import { MenuConfig } from './menu-config';
import { PasteEvent } from './paste-events';
import { ToolboxConfig } from './tool-settings';

/**
 * Code block tool data format.
 */
export interface CodeData extends BlockToolData {
  /** Raw code text (not HTML) */
  code: string;
  /** Language identifier, e.g. "javascript", "plain text" */
  language: string;
  /** Whether to show line numbers in the gutter */
  lineNumbers?: boolean;
  /** Wrap long lines; defaults to true for existing documents. */
  wrapLines?: boolean;
  /** File name shown above the code, e.g. "block.ts". Omitted when empty. */
  filename?: string;
  /** Show the saved filename above the code; hidden by default. */
  showFilename?: boolean;
  /**
   * The Mermaid theme a `mermaid` diagram is drawn with: "default", "neutral",
   * "forest" or "dark". Omitted when the diagram follows the page's own theme.
   */
  diagramTheme?: string;
}

export interface CodeConfig {
  /** Connect Mind Elixir node links to the host's page navigator. */
  pageLinks?: {
    href?(pageId: string): string;
    open?(pageId: string, context: { event?: MouseEvent | KeyboardEvent }): void;
  };
  /** Loads code for a Mind Elixir projection through the host's document permissions. */
  readMindMapSource?(pageId: string, blockId: string, signal: AbortSignal): Promise<string | null>;
  /** Opens a projection's source page and reveals its original block. */
  openMindMapSource?(pageId: string, blockId: string): void;
  /**
   * Whether this installation draws mind maps. Default: it does. Set to false
   * and the Mind Elixir language leaves the picker and no projection mounts —
   * for a build that ships without them.
   */
  mindMap?: boolean;
}

/**
 * Code Tool constructor options
 */
export type CodeConstructorOptions = BlockToolConstructorOptions<CodeData, CodeConfig>;

/**
 * Code Tool for the Blok Editor
 * Provides syntax-highlighted Code Blocks
 */
export declare class Code implements BlockTool {
  /**
   * Tool's Toolbox settings
   */
  static toolbox?: ToolboxConfig;

  /**
   * Sanitizer rules description
   */
  static sanitize?: SanitizerConfig;

  /**
   * Paste substitutions configuration
   */
  static pasteConfig?: PasteConfig | false;

  /**
   * Rules that specified how this Tool can be converted into/from another Tool
   */
  static conversionConfig?: ConversionConfig;

  /**
   * Is Tool supports read-only mode
   */
  static isReadOnlySupported?: boolean;

  /**
   * Radius of the rounded frame at the block's edge; the selection fill follows it
   */
  static frameRadius?: string;

  /**
   * Enter inside the code block inserts a newline, not a new block
   */
  static enableLineBreaks?: boolean;

  constructor(options: CodeConstructorOptions);

  /**
   * Return Tool's view
   */
  render(): HTMLElement;

  /**
   * Extract Tool's data from the view
   */
  save(blockContent: HTMLElement): CodeData;

  /**
   * Replace the block's data in place. Returns false when the payload is invalid.
   */
  setData(newData: CodeData): boolean;

  /**
   * Validate Code block data
   */
  validate(savedData: CodeData): boolean;

  /**
   * Method that specified how to merge two Code blocks
   */
  merge(data: CodeData): void;

  /**
   * Returns code block tunes config
   */
  renderSettings(): MenuConfig;

  /**
   * Handle pasted code fences and <pre> tags
   */
  onPaste(event: PasteEvent): void;

  /**
   * Toggle read-only mode
   */
  setReadOnly(state: boolean): void;
}
