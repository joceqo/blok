import { describe, expect, it } from 'vitest';
import { htmlToSegmentsDom } from '../../../../src/components/utils/rich-text-dom';
import { segmentsToHtml } from '../../../../src/shared/rich-text/segments-to-html';

describe('person mention in collaboration segments', () => {
  it('travels as a tag:span mark carrying the person id, and comes back as the same span', () => {
    const html = 'Voir <span data-blok-person-id="u1">@Camille</span> demain';
    const rich = htmlToSegmentsDom(html);

    expect(rich).toContainEqual({ text: '@Camille', marks: { 'tag:span': { 'data-blok-person-id': 'u1' } } });
    expect(segmentsToHtml(rich)).toBe(html);
  });
});
