import { createPreview, h } from '../../components/utils/block-preview';

const CARDS = ['try_files $uri $uri/ blabla =404;', 'try_files $uri $uri/ /blabla =404;', 'try_files /blabla $uri =404;'];

/** Quiz: a question with its cards, the second one picked. */
export const renderQuizPreview = (): HTMLElement => createPreview(
  'quiz',
  h('p', { 'data-lead': '' }, 'Which try_files falls back to /var/www/html/blabla?'),
  h(
    'div',
    { 'data-panel': '' },
    ...CARDS.map((text, index) => h(
      'div',
      { 'data-card': index === 1 ? 'picked' : '', style: `--i: ${index}` },
      h('span', { 'data-dot': '' }),
      h('span', { 'data-text': '' }, text)
    ))
  ),
  h('p', { 'data-after': '' }, 'Say why you picked it, then check your answer.')
);
