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

const boot = async (): Promise<TestEditor> => {
  const instance = new Blok({
    holder,
    tools: { paragraph: Paragraph, quiz: QuizTool, 'quiz-question': QuizQuestionTool },
    data: { blocks: [
      { id: 'quiz1', type: 'quiz', content: ['q1'], data: { title: 'Le tourniquet' } } as OutputBlockData,
      { id: 'q1', type: 'quiz-question', parent: 'quiz1', content: ['s'], data: {
        kind: 'choice', askWhy: true, answerId: 'b',
        choices: [{ id: 'a', text: 'Première' }, { id: 'b', text: 'Deuxième' }],
        explanation: 'Parce que la deuxième nomme le groupe.',
      } } as OutputBlockData,
      { id: 's', type: 'paragraph', parent: 'q1', data: { text: 'Quelle configuration ?' } } as OutputBlockData,
    ] },
  }) as unknown as TestEditor;

  editor = instance;
  await instance.isReady;
  await tick();

  return instance;
};

const one = (testid: string): HTMLElement | null => holder?.querySelector<HTMLElement>(`[data-blok-testid="${testid}"]`) ?? null;
const card = (id: string): HTMLElement => {
  const found = [...(holder?.querySelectorAll<HTMLElement>('[data-blok-testid="quiz-choice"]') ?? [])]
    .find(item => item.getAttribute('data-choice-id') === id);

  if (found === undefined) throw new Error(`pas de carte ${id}`);

  return found;
};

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

/**
 * The answer key was shown to anyone who could edit the page — which on a
 * personal page is the reader. The green mark on the right card and the
 * correction field gave the question away before it was ever answered.
 */
describe('un quiz ne se spoile pas', () => {
  it('ne montre ni la bonne carte ni la correction avant de répondre', async () => {
    await boot();

    expect(card('b').querySelector('[data-blok-testid="quiz-mark-right"]')).toBeNull();
    expect(card('b').getAttribute('data-result')).toBeNull();
    expect(one('quiz-explanation')).toBeNull();
    expect(one('quiz-correction')).toBeNull();
    expect(one('quiz-add-choice')).toBeNull();
  });

  it('ne dévoile la correction qu’après la validation', async () => {
    await boot();

    card('b').click();
    one('quiz-validate')?.click();
    await tick();

    expect(one('quiz-correction')?.textContent).toContain('nomme le groupe');
    expect(card('b').getAttribute('data-result')).toBe('right');
  });

  it('rend les commandes d’écriture quand l’auteur les demande', async () => {
    await boot();

    expect(one('quiz-mode')).not.toBeNull();
    one('quiz-mode')?.click();
    await tick();

    expect(card('b').querySelector('[data-blok-testid="quiz-mark-right"]')).not.toBeNull();
    expect(one('quiz-explanation')).not.toBeNull();
    expect(one('quiz-add-choice')).not.toBeNull();
  });
});
