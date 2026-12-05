export const QUIZ_TOOL = 'quiz';
export const QUIZ_QUESTION_TOOL = 'quiz-question';
export const PAGE_LINK_TOOL = 'page-link';

/** How many cards a freshly written multiple-choice question offers. */
export const SEEDED_CHOICES = 4;

/** The letters a card is labelled with, in order. */
export const CHOICE_LETTERS = 'ABCDEFGH';

export const QUIZ_ATTR = {
  root: 'data-blok-quiz',
  questions: 'data-blok-quiz-questions',
  question: 'data-blok-quiz-question',
  card: 'data-blok-quiz-card',
  kicker: 'data-blok-quiz-kicker',
  verdict: 'data-blok-quiz-verdict',
  statement: 'data-blok-quiz-statement',
  answering: 'data-blok-quiz-answering',
  grid: 'data-blok-quiz-grid',
  choice: 'data-blok-quiz-choice',
  letter: 'data-blok-quiz-letter',
  tick: 'data-blok-quiz-tick',
  body: 'data-blok-quiz-body',
  actions: 'data-blok-quiz-actions',
} as const;

/** Whether the author asked to write this quiz. Personal, never saved. */
export const QUIZ_MODE_KEY = 'quizWriting';

export const QUIZ_KEYS = {
  write: 'tools.quiz.write',
  answer: 'tools.quiz.answer',
  question: 'tools.quiz.question',
  titlePlaceholder: 'tools.quiz.titlePlaceholder',
  addQuestion: 'tools.quiz.addQuestion',
  choices: 'tools.quiz.choices',
  explanation: 'tools.quiz.explanation',
  reference: 'tools.quiz.reference',
  why: 'tools.quiz.why',
  markRight: 'tools.quiz.markRight',
  addChoice: 'tools.quiz.addChoice',
  removeChoice: 'tools.quiz.removeChoice',
  openAnswer: 'tools.quiz.openAnswer',
  validate: 'tools.quiz.validate',
  retry: 'tools.quiz.retry',
  right: 'tools.quiz.right',
  wrong: 'tools.quiz.wrong',
} as const;
