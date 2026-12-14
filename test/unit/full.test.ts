import { describe, it, expect } from 'vitest';

import { allTools } from '../../src/full';
import { defaultInlineTools } from '../../src/tools/index';
import { MarkerInlineTool } from '../../src/components/inline-tools/inline-tool-marker';
import { Quote } from '../../src/tools/quote';
import { CalloutTool } from '../../src/tools/callout';
import { CodeTool } from '../../src/tools/code';
import { ToggleItem } from '../../src/tools/toggle';

describe('full.ts exports', () => {
  describe('allTools', () => {
    it('should include marker inline tool', () => {
      expect(allTools).toHaveProperty('marker');
      expect(allTools.marker.class).toBe(MarkerInlineTool);
    });

    // The shipped bundle is what a host spreads to get "every built-in tool".
    // Drop an inline tool from it and a selection toolbar loses that button
    // with nothing to say so — the desktop app shipped with none at all.
    it.each(Object.keys(defaultInlineTools))('registers the %s inline tool', (name) => {
      expect(allTools).toHaveProperty(name);
    });

    // Quote, Callout, Code and Toggle declare a `conversionConfig` (so they are
    // valid "turn into" targets), but the default turn-into menu only lists tools
    // that are actually registered in the shipped bundle. If they fall out of
    // `allTools`, the default build silently drops them as conversion targets.
    it.each([
      ['quote', Quote],
      ['callout', CalloutTool],
      ['code', CodeTool],
      ['toggle', ToggleItem],
    ])('registers %s as a turn-into target in allTools', (name, toolClass) => {
      expect(allTools).toHaveProperty(name);
      expect(allTools[name as keyof typeof allTools].class).toBe(toolClass);
      // Guard the precondition that makes it a valid conversion target.
      expect(toolClass.conversionConfig.import).toBeDefined();
    });
  });
});
