import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { Blok } from '../../../../src/blok';
import { Paragraph } from '../../../../src/tools/paragraph';
import { QuizTool } from '../../../../src/tools/quiz';
import { QuizQuestionTool } from '../../../../src/tools/quiz-question';
import type { OutputBlockData, OutputData } from '../../../../types';

interface TestEditor {
  isReady: Promise<unknown>;
  save(): Promise<OutputData>;
  destroy(): void;
  blocks: {
    insert(type?: string, data?: object, config?: object, index?: number, needToFocus?: boolean): unknown;
    getBlockByIndex(index: number): { id: string; name: string } | undefined;
    getBlocksCount(): number;
  };
  readOnly: { toggle(state?: boolean): Promise<boolean> };
}

let editor: TestEditor | undefined;
let holder: HTMLDivElement | undefined;

const tick = async (): Promise<void> => {
  await new Promise(resolve => { setTimeout(resolve, 0); });
};

const boot = async (blocks: OutputBlockData[], readOnly = false): Promise<TestEditor> => {
  const instance = new Blok({
    holder,
    readOnly,
    tools: { paragraph: Paragraph, quiz: QuizTool, 'quiz-question': QuizQuestionTool },
    data: { blocks },
  }) as unknown as TestEditor;

  editor = instance;
  await instance.isReady;
  await tick();

  return instance;
};

/** One four-card question with its right answer and its correction. */
const choiceQuestion = (id: string, parent: string, statementId: string): OutputBlockData => ({
  id,
  type: 'quiz-question',
  parent,
  content: [statementId],
  data: {
    kind: 'choice',
    choices: [
      { id: 'a', text: 'try_files $uri $uri/ blabla =404;' },
      { id: 'b', text: 'try_files $uri $uri/ /blabla =404;', language: 'nginx' },
    ],
    answerId: 'b',
    explanation: 'Sous root /var/www/html, /blabla donne /var/www/html/blabla.',
    askWhy: true,
  },
} as OutputBlockData);

const quizDocument = (): OutputBlockData[] => [
  { id: 'quiz1', type: 'quiz', content: ['q1'], data: { title: 'Comprendre try_files' } } as OutputBlockData,
  choiceQuestion('q1', 'quiz1', 'stmt'),
  { id: 'stmt', type: 'paragraph', parent: 'q1', data: { text: 'Quel try_files cherche la requête en premier ?' } } as OutputBlockData,
];

const all = (testid: string): HTMLElement[] => [...(holder?.querySelectorAll<HTMLElement>(`[data-blok-testid="${testid}"]`) ?? [])];
const one = (testid: string): HTMLElement | null => holder?.querySelector<HTMLElement>(`[data-blok-testid="${testid}"]`) ?? null;
const choice = (id: string): HTMLElement => {
  const found = all('quiz-choice').find(card => card.getAttribute('data-choice-id') === id);

  if (found === undefined) {
    throw new Error(`no choice ${id}`);
  }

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

describe('le bloc quiz', () => {
  it('ouvre une première question quand on insère un quiz', async () => {
    const instance = await boot([{ id: 'p', type: 'paragraph', data: { text: '' } } as OutputBlockData]);

    instance.blocks.insert('quiz');
    await tick();

    const saved = await instance.save();
    const quiz = saved.blocks.find(block => block.type === 'quiz');
    const questions = saved.blocks.filter(block => block.type === 'quiz-question');

    expect(quiz).toBeDefined();
    expect(questions).toHaveLength(1);
    expect(questions[0].parent).toBe(quiz?.id);
    expect(one('quiz-question')).not.toBeNull();
  });

  it('dévoile la correction et dit que le choix est juste', async () => {
    await boot(quizDocument());

    expect(one('quiz-question')?.querySelector('[data-blok-quiz-statement]')?.textContent)
      .toContain('Quel try_files cherche la requête');
    expect(one('quiz-correction')).toBeNull();
    choice('b').click();
    one('quiz-validate')?.click();
    await tick();

    const correction = one('quiz-correction');

    expect(correction?.getAttribute('data-result')).toBe('right');
    expect(correction?.textContent).toContain('/var/www/html/blabla');
    expect(choice('b').getAttribute('data-result')).toBe('right');
    expect(one('quiz-verdict')?.getAttribute('data-result')).toBe('right');
  });

  it('montre la bonne carte quand le choix est faux', async () => {
    await boot(quizDocument());

    choice('a').click();
    one('quiz-validate')?.click();
    await tick();

    expect(one('quiz-correction')?.getAttribute('data-result')).toBe('wrong');
    expect(one('quiz-verdict')?.getAttribute('data-result')).toBe('wrong');
    expect(choice('a').getAttribute('data-result')).toBe('wrong');
    expect(choice('b').getAttribute('data-result')).toBe('right');
  });

  it('ne valide rien tant qu’aucune carte n’est choisie', async () => {
    await boot(quizDocument());

    one('quiz-validate')?.click();
    await tick();

    expect(one('quiz-correction')).toBeNull();
  });

  it('laisse le document intact quand on répond', async () => {
    const instance = await boot(quizDocument());
    const before = await instance.save();

    choice('b').click();
    const why = one('quiz-why');

    if (why instanceof HTMLTextAreaElement) {
      why.value = 'Le chemin est absolu sous root.';
      why.dispatchEvent(new Event('input', { bubbles: true }));
    }
    one('quiz-validate')?.click();
    await tick();

    const after = await instance.save();

    expect(after.blocks.map(block => block.data)).toEqual(before.blocks.map(block => block.data));
  });

  it('répond dans une page en lecture seule', async () => {
    await boot(quizDocument(), true);

    choice('b').click();
    one('quiz-validate')?.click();
    await tick();

    expect(one('quiz-correction')?.getAttribute('data-result')).toBe('right');
  });

  it('garde le texte écrit et montre la réponse de référence', async () => {
    await boot([
      { id: 'quiz1', type: 'quiz', content: ['q1'], data: { title: 'Nginx' } } as OutputBlockData,
      {
        id: 'q1', type: 'quiz-question', parent: 'quiz1',
        data: { kind: 'open', choices: [], answer: 'Le slash final fait chercher un dossier.', explanation: '', askWhy: false },
      } as OutputBlockData,
    ]);

    const field = one('quiz-open-answer');

    expect(one('quiz-reference')).toBeNull();
    if (field instanceof HTMLTextAreaElement) {
      field.value = 'Parce qu’il cherche un dossier.';
      field.dispatchEvent(new Event('input', { bubbles: true }));
    }
    one('quiz-validate')?.click();
    await tick();

    expect(one('quiz-reference')?.textContent).toContain('chercher un dossier');
    expect((one('quiz-open-answer') as HTMLTextAreaElement | null)?.value).toContain('Parce qu’il cherche');
  });

  it('refait le passage sans garder la correction', async () => {
    await boot(quizDocument());

    choice('a').click();
    one('quiz-validate')?.click();
    await tick();
    one('quiz-retry')?.click();
    await tick();

    expect(one('quiz-correction')).toBeNull();
    expect(choice('a').getAttribute('aria-checked')).toBe('false');
  });

  it('lettre les cartes et n’offre aucune bascule de mode', async () => {
    await boot(quizDocument());

    expect(all('quiz-choice').map(card => card.querySelector('[data-blok-quiz-letter]')?.textContent)).toEqual(['A', 'B']);
    expect(holder?.querySelector('[data-blok-testid="quiz-mode"]')).toBeFalsy();
    expect(one('quiz-verdict')).toBeNull();
  });

  it('ramène à une question un bloc étranger inséré dans le quiz', async () => {
    const instance = await boot(quizDocument());

    instance.blocks.insert('paragraph', {}, {}, undefined, false);
    await tick();

    const saved = await instance.save();

    const inside = saved.blocks.filter(block => block.parent === 'quiz1');

    expect(inside.length).toBeGreaterThan(0);
    expect(inside.every(block => block.type === 'quiz-question' || block.type === 'page-link')).toBe(true);
  });

  it('conserve ses cartes et sa correction après un aller-retour', async () => {
    const instance = await boot(quizDocument());
    const saved = await instance.save();
    const question = saved.blocks.find(block => block.type === 'quiz-question');

    expect(question?.data).toMatchObject({
      kind: 'choice',
      answerId: 'b',
      askWhy: true,
      choices: [{ id: 'a' }, { id: 'b', language: 'nginx' }],
    });
    expect(saved.blocks.find(block => block.type === 'quiz')?.data).toMatchObject({ title: 'Comprendre try_files' });
  });
});
