import type { BlockToolDescription } from '../../../types/tools/tool-description';

export const QUIZ_QUESTION_DATA = {
  type: 'object',
  description: 'One question of a quiz. Its statement is its `content` children, so it may hold a paragraph, a code block or an image.',
  required: ['kind', 'choices', 'explanation', 'askWhy'],
  additionalProperties: false,
  properties: {
    kind: { enum: ['choice', 'open'], description: '"choice" shows cards to pick from; "open" asks for a written answer.' },
    choices: {
      type: 'array',
      description: 'The cards. Empty on an open question. Give two to five on a choice question.',
      items: {
        type: 'object',
        required: ['id', 'text'],
        additionalProperties: false,
        properties: {
          id: { type: 'string', description: 'Unique within the question. Use "a", "b", "c", "d".' },
          text: { type: 'string', description: 'Plain text, not HTML. Line breaks are kept, so a card may hold a snippet.' },
          language: { type: 'string', description: 'Highlight the card as code in this language, e.g. "nginx", "typescript". Omit for prose.' },
        },
      },
    },
    answerId: { type: 'string', description: 'The id of the right card. Must name one of `choices`, or it is dropped. Omit on an open question.' },
    answer: { type: 'string', description: 'The reference answer an open question reveals. Omit on a choice question.' },
    explanation: { type: 'string', description: 'What the correction explains once the reader validates. Plain text; line breaks are kept.' },
    askWhy: { type: 'boolean', description: 'Whether the reader is asked to justify the card they picked.' },
  },
};

export const describeQuizQuestion = (_config: Record<string, unknown> = {}): BlockToolDescription => ({
  summary: 'One question of a quiz. Its statement is its children.',
  guidance: 'Insert it under a quiz block. Write the statement as its children — a paragraph, and a code block when the question is about code. answerId must name one of the choices. The reader\'s answers are never saved in the document.',
  data: QUIZ_QUESTION_DATA,
  inputFields: [],
  defaultData: { kind: 'choice', choices: [], explanation: '', askWhy: false },
  summaryFields: ['kind', 'answerId'],
});
