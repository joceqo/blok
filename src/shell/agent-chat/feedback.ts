export type ChatVote = 'up' | 'down';
export const feedbackReasons = {
  source: 'Mauvaise source',
  stale: 'Information périmée',
  invented: 'Réponse inventée',
} as const;
export type FeedbackReason = keyof typeof feedbackReasons;

export interface ChatFeedback {
  reason?: FeedbackReason;
  vote?: ChatVote;
  correction?: boolean;
  confirmation?: boolean;
}
// An explicit objection at the start of the next turn. A bare “non” is often an answer.
export function correctionOf(input: string): { detail: string } | undefined {
  const match = input
    .trim()
    .match(
      /^(?:(?:non|no)[,!: \t]+)?(?:tu (?:n['’]as|as) (?:pas|mal) compris|t['’]as (?:pas|mal) compris|ce n['’]est pas ce que je (?:demande|voulais dire)|c['’]est pas (?:ça|ce que je demande)|je voulais (?:dire|parler de)|you (?:misunderstood|didn['’]t understand)|that['’]s not what i (?:asked|meant)|i meant)\b/iu,
    );
  return match
    ? {
        detail: input
          .trim()
          .slice(match[0].length)
          .replace(/^[\s,.:;!?—-]+/, '')
          .trim(),
      }
    : undefined;
}

export const confirmsAnswer = (text: string) =>
  /^(?:oui[, ]+)?(?:c['’]est (?:(?:exactement|bien) (?:ça|ce que je voulais)|ça)|c['’]est la bonne réponse|that['’]s (?:exactly right|exactly what i meant))[.! ]*$/iu.test(
    text.trim(),
  );
