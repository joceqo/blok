import type { BlockToolDescription } from '../../../types/tools/tool-description';

export const QUIZ_DATA = {
  type: 'object',
  description: 'A series of questions about the page. The questions are its `quiz-question` children and the pages to revise its `page-link` children; nothing else is saved.',
  required: ['title'],
  additionalProperties: false,
  properties: {
    title: { type: 'string', description: 'Plain text, not HTML. Empty for an untitled series.' },
  },
};

export const describeQuiz = (_config: Record<string, unknown> = {}): BlockToolDescription => ({
  summary: 'A series of questions about the page. Each question is a child quiz-question block.',
  guidance: 'Insert the quiz, then insert one quiz-question per question with block.insert and parentId set to the quiz. A question\'s statement is ITS children: insert a paragraph or a code block under the question. Add a page-link child to send the reader back to a page to revise. Which face the block shows, and every answer a reader gives, are personal and never saved.',
  data: QUIZ_DATA,
  inputFields: [],
  defaultData: { title: '' },
  summaryFields: ['title'],
});
