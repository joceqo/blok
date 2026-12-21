import { SEEDED_CHOICES } from './constants';
import type { QuizChoice, QuizData, QuizQuestionData, QuizQuestionKind } from './types';

const CARD_IDS = 'abcdefghijklmnopqrstuvwxyz';

const plain = (value: unknown): string => (typeof value === 'string' ? value : '');

/** The saved shape of a quiz block. Unknown fields are dropped, not kept. */
export const normalizeQuiz = (data: Partial<QuizData> | undefined): QuizData => ({ title: plain(data?.title) });

const normalizeChoice = (value: unknown, index: number, taken: Set<string>): QuizChoice => {
  const raw = typeof value === 'object' && value !== null ? (value as Partial<QuizChoice>) : {};
  const wanted = plain(raw.id);
  const id = wanted !== '' && !taken.has(wanted) ? wanted : freeChoiceId(taken, index);

  taken.add(id);

  const language = plain(raw.language);

  return { id, text: plain(raw.text), ...(language === '' ? {} : { language }) };
};

/** The first card letter nothing else uses, so a duplicate id can never shadow the answer. */
export const freeChoiceId = (taken: ReadonlySet<string>, from = 0): string => {
  for (let i = from; i < CARD_IDS.length; i++) {
    if (!taken.has(CARD_IDS[i])) {
      return CARD_IDS[i];
    }
  }

  let n = taken.size + 1;

  while (taken.has(`c${n}`)) {
    n++;
  }

  return `c${n}`;
};

/**
 * The saved shape of a question. A choice question keeps its cards and the id
 * of the right one; an open question keeps its reference answer. An `answerId`
 * naming no card is dropped — the author has simply not marked one yet.
 * @param data - the stored or incoming data
 */
export const normalizeQuestion = (data: Partial<QuizQuestionData> | undefined): QuizQuestionData => {
  const kind: QuizQuestionKind = data?.kind === 'open' ? 'open' : 'choice';
  const taken = new Set<string>();
  const choices = kind === 'open' || !Array.isArray(data?.choices)
    ? []
    : data.choices.map((choice, index) => normalizeChoice(choice, index, taken));
  const answerId = plain(data?.answerId);
  const answer = plain(data?.answer);

  return {
    kind,
    choices,
    explanation: plain(data?.explanation),
    askWhy: data?.askWhy === true,
    ...(kind === 'choice' && taken.has(answerId) ? { answerId } : {}),
    ...(kind === 'open' && answer !== '' ? { answer } : {}),
  };
};

/** The cards a question starts with: four empty ones, none of them marked. */
export const seedChoices = (): QuizChoice[] =>
  Array.from({ length: SEEDED_CHOICES }, (_, index) => ({ id: CARD_IDS[index], text: '' }));

/** A question the reader can be shown: it has a statement to read and something to pick or write. */
export const isAnswerable = (data: QuizQuestionData): boolean =>
  data.kind === 'open' || data.choices.length > 0;
