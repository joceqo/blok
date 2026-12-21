const ROW = '[data-blok-table-row]';
const ATTR = 'data-blok-table-row-half';
/** On the row BEFORE a half-pixel one, so tables.css reads a mark instead of `:has(+ …)`. */
const BEFORE_ATTR = 'data-blok-table-row-before-half';

/**
 * Chromium paints a table row whose top sits on half a CSS pixel half a pixel low,
 * with the line above it (WebKit and Firefox paint it where layout put it). This marks
 * those rows so tables.css can move them back. Only where half a pixel is a whole
 * device pixel; elsewhere the rounding is the crisp choice.
 */
export class TableRowSnap {
  private readonly mutations: MutationObserver;
  private readonly resizes: ResizeObserver | null;
  private frame = 0;

  constructor(private readonly grid: HTMLElement) {
    this.mutations = new MutationObserver(() => this.schedule());
    this.mutations.observe(grid, { childList: true, characterData: true, subtree: true });
    this.resizes = typeof ResizeObserver === 'function' ? new ResizeObserver(() => this.schedule()) : null;
    this.resizes?.observe(grid);
    this.schedule();
  }

  public destroy(): void {
    cancelAnimationFrame(this.frame);
    this.mutations.disconnect();
    this.resizes?.disconnect();
  }

  private schedule(): void {
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => this.sync());
  }

  private sync(): void {
    const engineRounds = 'userAgentData' in navigator && window.devicePixelRatio % 2 === 0;

    const rows = [...this.grid.querySelectorAll<HTMLElement>(ROW)].filter((row) => row.closest('table') === this.grid);
    const half = rows.map((row) => {
      const offset = row.getBoundingClientRect().top % 1;
      const low = engineRounds && Math.abs(Math.abs(offset) - 0.5) < 0.01;

      row.toggleAttribute(ATTR, low);

      return low;
    });

    // The row above a half-pixel one owns the line they share, so it is marked too.
    rows.forEach((row, index) => row.toggleAttribute(BEFORE_ATTR, half[index + 1] === true));
  }
}
