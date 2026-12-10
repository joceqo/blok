import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { Blok } from '../../../../src/blok';
import { Paragraph } from '../../../../src/tools/paragraph';
import { QuizTool } from '../../../../src/tools/quiz';
import { QuizQuestionTool } from '../../../../src/tools/quiz-question';
import type { BlockAPI, OutputData } from '../../../../types';

interface TestEditor {
  isReady: Promise<unknown>;
  save(): Promise<OutputData>;
  destroy(): void;
  blocks: {
    insert(
      type?: string, data?: object, config?: object, index?: number, needToFocus?: boolean,
      replace?: boolean, id?: string, parentId?: string, origin?: string
    ): BlockAPI;
  };
  module: { toolbar: { toolbox: { open(): void } } };
}

let editor: TestEditor | undefined;
let holder: HTMLDivElement | undefined;

const tick = async (): Promise<void> => { await new Promise(resolve => { setTimeout(resolve, 20); }); };

const boot = async (): Promise<TestEditor> => {
  const instance = new Blok({
    holder,
    tools: { paragraph: { class: Paragraph, config: { preserveBlank: true } }, quiz: QuizTool, 'quiz-question': QuizQuestionTool },
    data: { blocks: [{ type: 'paragraph', data: { text: '' } }] },
  }) as unknown as TestEditor;

  editor = instance;
  await instance.isReady;
  await tick();

  return instance;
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

describe('/quiz depuis la palette', () => {
  it('offre le quiz dans la palette', async () => {
    const instance = await boot();

    instance.module.toolbar.toolbox.open();
    await tick();

    expect(document.querySelector('[data-blok-item-name="quiz"]')).not.toBeNull();
  });

  /**
   * The palette replaces the "/query" paragraph with the tool, as `origin:
   * 'user'` so a container seeds its default children. A quiz that seeded a
   * question AND reached into it for a statement in the same breath looked the
   * question up before it was registered: the throw rolled the whole insertion
   * back and "/quiz" produced nothing at all.
   */
  it('pose un quiz, sa première question et une ligne pour l’énoncé', async () => {
    const instance = await boot();

    instance.blocks.insert('quiz', undefined, undefined, 0, undefined, true, undefined, undefined, 'user');
    await tick();

    const saved = await instance.save();
    const quiz = saved.blocks.find(block => block.type === 'quiz');
    const question = saved.blocks.find(block => block.type === 'quiz-question');
    const statement = saved.blocks.find(block => block.parent === question?.id);

    expect(quiz, 'un bloc quiz doit être posé').toBeDefined();
    expect(question, 'il doit porter une première question').toBeDefined();
    expect(question?.parent).toBe(quiz?.id);
    expect(statement, 'la question doit avoir une ligne où écrire son énoncé').toBeDefined();
    expect(holder?.querySelector('[data-blok-testid="quiz"]')).not.toBeNull();
    expect(holder?.querySelectorAll('[data-blok-testid="quiz-choice"]')).toHaveLength(4);
  });
});
