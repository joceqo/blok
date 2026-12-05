import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { API, BlockToolConstructorOptions, MenuConfigItem } from '../../../../types';
import type { CodeData } from '../../../../types/tools/code';
import type { CodeTool as CodeToolClass } from '../../../../src/tools/code';

const renderMermaid = vi.fn().mockResolvedValue('<svg></svg>');

vi.mock('../../../../src/shared/katex', () => ({ renderLatex: vi.fn().mockResolvedValue('<span/>') }));
vi.mock('../../../../src/tools/code/mermaid-loader', () => ({ renderMermaid: (...args: unknown[]) => renderMermaid(...args) }));
vi.mock('../../../../src/tools/code/language-detector', () => ({ detectLanguage: vi.fn().mockResolvedValue(null) }));
vi.mock('../../../../src/tools/code/prism-loader', () => ({
  tokenizePrism: vi.fn().mockResolvedValue(null),
  isHighlightable: vi.fn().mockReturnValue(false),
}));

const createOptions = (data: Partial<CodeData> = {}): BlockToolConstructorOptions<CodeData> => ({
  data: { code: data.code ?? 'flowchart LR\n  A --> B', language: data.language ?? 'mermaid', ...data },
  config: {},
  api: {
    toolbar: { toggleBlockSettings: vi.fn() },
    events: { on: vi.fn(), off: vi.fn() },
    i18n: { t: (key: string) => key },
    blocks: { getCurrentBlockIndex: vi.fn().mockReturnValue(0), insert: vi.fn() },
  } as unknown as API,
  readOnly: false,
  block: { id: 'code-block-id', dispatchChange: vi.fn() } as never,
});

const loadTool = async (): Promise<typeof CodeToolClass> => (await import('../../../../src/tools/code')).CodeTool;

const named = (items: MenuConfigItem[] | MenuConfigItem, name: string): MenuConfigItem | undefined =>
  (Array.isArray(items) ? items : [items]).find(item => 'name' in item && item.name === name);

const settle = async (): Promise<void> => { await new Promise(resolve => { setTimeout(resolve, 0); }); };

describe('le thème d’un diagramme', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    document.body.innerHTML = '';
    document.documentElement.removeAttribute('data-blok-theme');
  });

  afterEach(() => { vi.restoreAllMocks(); });

  it('propose un thème dans le menu d’un bloc mermaid, et nulle part ailleurs', async () => {
    const CodeTool = await loadTool();
    const diagram = new CodeTool(createOptions());
    const snippet = new CodeTool(createOptions({ language: 'javascript', code: 'const a = 1;' }));

    diagram.render();
    snippet.render();

    expect(named(diagram.renderSettings(), 'code-diagram-theme')).toBeDefined();
    expect(named(snippet.renderSettings(), 'code-diagram-theme')).toBeUndefined();
  });

  it('garde le thème choisi dans les données du bloc', async () => {
    const CodeTool = await loadTool();
    const tool = new CodeTool(createOptions());
    const element = tool.render();
    const theme = named(tool.renderSettings(), 'code-diagram-theme');
    const forest = theme !== undefined && 'children' in theme
      ? named(theme.children?.items ?? [], 'code-diagram-theme-forest')
      : undefined;

    expect(tool.save(element)).not.toHaveProperty('diagramTheme');
    if (forest === undefined || !('onActivate' in forest) || forest.onActivate === undefined) {
      throw new Error('aucune entrée forest');
    }
    forest.onActivate(forest);

    expect(tool.save(element)).toMatchObject({ diagramTheme: 'forest' });
  });

  it('redessine le diagramme avec le thème choisi', async () => {
    const CodeTool = await loadTool();
    const tool = new CodeTool(createOptions({ diagramTheme: 'dark' } as Partial<CodeData>));

    tool.render();
    await settle();

    expect(renderMermaid).toHaveBeenCalledWith(expect.stringContaining('flowchart'), 'dark');
  });

  it('suit le thème de la page tant que l’auteur n’a rien choisi', async () => {
    const CodeTool = await loadTool();

    document.documentElement.setAttribute('data-blok-theme', 'dark');
    const tool = new CodeTool(createOptions());

    tool.render();
    await settle();

    expect(renderMermaid).toHaveBeenCalledWith(expect.any(String), 'dark');
  });

  it('coche le thème en cours', async () => {
    const CodeTool = await loadTool();
    const tool = new CodeTool(createOptions({ diagramTheme: 'neutral' } as Partial<CodeData>));

    tool.render();
    const theme = named(tool.renderSettings(), 'code-diagram-theme');
    const items = theme !== undefined && 'children' in theme ? theme.children?.items ?? [] : [];
    const ticked = (Array.isArray(items) ? items : []).filter(item => 'trailingIcon' in item && item.trailingIcon !== undefined);

    expect(ticked).toHaveLength(1);
    expect(ticked[0]).toMatchObject({ name: 'code-diagram-theme-neutral' });
  });
});
