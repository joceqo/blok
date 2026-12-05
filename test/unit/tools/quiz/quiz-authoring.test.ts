import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { Blok } from '../../../../src/blok';
import { Paragraph } from '../../../../src/tools/paragraph';
import { QuizTool } from '../../../../src/tools/quiz';
import { QuizQuestionTool } from '../../../../src/tools/quiz-question';
import type { OutputBlockData, OutputData } from '../../../../types';

interface TestEditor { isReady: Promise<unknown>; save(): Promise<OutputData>; destroy(): void }

let editor: TestEditor | undefined;
let holder: HTMLDivElement | undefined;

const tick = async (): Promise<void> => { await new Promise(resolve => { setTimeout(resolve, 0); }); };

const document_ = (): OutputBlockData[] => [
  { id: 'quiz1', type: 'quiz', content: ['q1'], data: { title: 'Nginx' } } as OutputBlockData,
  {
    id: 'q1', type: 'quiz-question', parent: 'quiz1', content: ['stmt'],
    data: {
      kind: 'choice',
      choices: [{ id: 'a', text: 'Première carte' }, { id: 'b', text: 'Deuxième carte' }],
      explanation: '',
      askWhy: true,
    },
  } as OutputBlockData,
  { id: 'stmt', type: 'paragraph', parent: 'q1', data: { text: 'Quel bloc transmet la requête ?' } } as OutputBlockData,
];

const boot = async (readOnly = false): Promise<TestEditor> => {
  const instance = new Blok({
    holder, readOnly,
    tools: { paragraph: Paragraph, quiz: QuizTool, 'quiz-question': QuizQuestionTool },
    data: { blocks: document_() },
  }) as unknown as TestEditor;

  editor = instance;
  await instance.isReady;
  await tick();
  // Writing is off by default — a quiz that shows its answer key is not a quiz.
  if (!readOnly) {
    holder?.querySelector<HTMLButtonElement>('[data-blok-testid="quiz-mode"]')?.click();
    await tick();
  }

  return instance;
};

const all = (testid: string): HTMLElement[] => [...(holder?.querySelectorAll<HTMLElement>(`[data-blok-testid="${testid}"]`) ?? [])];
const one = (testid: string): HTMLElement | null => holder?.querySelector<HTMLElement>(`[data-blok-testid="${testid}"]`) ?? null;
const card = (id: string): HTMLElement => {
  const found = all('quiz-choice').find(item => item.getAttribute('data-choice-id') === id);

  if (found === undefined) {
    throw new Error(`pas de carte ${id}`);
  }

  return found;
};
const questionOf = async (instance: TestEditor): Promise<Record<string, unknown>> =>
  (await instance.save()).blocks.find(block => block.type === 'quiz-question')?.data as Record<string, unknown>;

beforeEach(() => {
  holder = document.createElement('div');
  document.body.append(holder);
});

afterEach(() => {
  editor?.destroy();
  editor = undefined;
  holder?.remove();
  holder = undefined;
});

describe('écrire un quiz à la main', () => {
  it('écrit le texte d’une carte au double-clic', async () => {
    const instance = await boot();
    const body = card('a').querySelector<HTMLElement>('[data-blok-quiz-body]');

    expect(body?.getAttribute('contenteditable')).not.toBe('true');
    card('a').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await tick();

    expect(body?.getAttribute('contenteditable')).toBe('true');
    expect(document.activeElement).toBe(body);
    if (body !== null && body !== undefined) {
      body.textContent = 'location /api/ { proxy_pass http://127.0.0.1:3000/; }';
      body.dispatchEvent(new InputEvent('input', { bubbles: true }));
    }
    await tick();

    expect((await questionOf(instance)).choices).toEqual([
      { id: 'a', text: 'location /api/ { proxy_pass http://127.0.0.1:3000/; }' },
      { id: 'b', text: 'Deuxième carte' },
    ]);
  });

  it('ne prend pas la carte comme réponse quand on la double-clique pour l’écrire', async () => {
    await boot();

    card('a').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await tick();

    expect(card('a').getAttribute('aria-checked')).toBe('false');
  });

  it('marque la bonne réponse depuis la carte', async () => {
    const instance = await boot();
    const mark = card('b').querySelector<HTMLButtonElement>('[data-blok-testid="quiz-mark-right"]');

    expect(mark).not.toBeNull();
    expect(mark?.getAttribute('aria-pressed')).toBe('false');
    mark?.click();
    await tick();

    expect((await questionOf(instance)).answerId).toBe('b');
    expect(card('b').querySelector('[data-blok-testid="quiz-mark-right"]')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('écrit la correction, que le lecteur ne voit qu’après avoir validé', async () => {
    const instance = await boot();
    const field = one('quiz-explanation');

    expect(field).toBeInstanceOf(HTMLTextAreaElement);
    if (field instanceof HTMLTextAreaElement) {
      field.value = 'Le slash final coupe le préfixe.';
      field.dispatchEvent(new Event('input', { bubbles: true }));
    }
    await tick();

    expect((await questionOf(instance)).explanation).toBe('Le slash final coupe le préfixe.');
  });

  it('ajoute une carte', async () => {
    const instance = await boot();

    one('quiz-add-choice')?.click();
    await tick();

    const choices = (await questionOf(instance)).choices as { id: string }[];

    expect(choices.map(choice => choice.id)).toEqual(['a', 'b', 'c']);
    expect(all('quiz-choice')).toHaveLength(3);
  });

  /**
   * A × revealed on hover sat where the pointer travels while READING the
   * cards: a mis-click removed a card, with nothing visible to undo it.
   */
  it('n’offre aucun bouton qui supprime une carte', async () => {
    await boot();

    expect(card('a').querySelector('[data-blok-testid="quiz-remove-choice"]')).toBeNull();
    expect(holder?.querySelector('[data-blok-testid="quiz-remove-choice"]')).toBeFalsy();
  });

  it('ne montre aucune commande d’écriture sur une page en lecture seule', async () => {
    await boot(true);

    expect(one('quiz-explanation')).toBeNull();
    expect(one('quiz-add-choice')).toBeNull();
    expect(card('a').querySelector('[data-blok-testid="quiz-mark-right"]')).toBeNull();
    expect(card('a').querySelector('[data-blok-testid="quiz-remove-choice"]')).toBeNull();
    card('a').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await tick();
    expect(card('a').querySelector('[data-blok-quiz-body]')?.getAttribute('contenteditable')).not.toBe('true');
  });
});
