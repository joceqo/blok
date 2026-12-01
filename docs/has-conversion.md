# Converting `:has()` out of Blok's stylesheets

A task you can pick up and put down. Each conversion stands alone, the ratchet
records progress, and nothing you do can be silently undone later.

## Why

Chrome re-evaluates **every** `:has()` rule in the document on **every** DOM
mutation — whether or not the rule matches anything. The cost is paid for
having loaded the rule, not for using it.

Measured in Chrome, real page, 190 blocks and 179 table rows, pressing Enter:

```
with the 325 rules the page loads     124 ms
keeping only the 65 focus/hover ones   25 ms
with none                               8 ms
```

One rule alone (`.blok-image-uploading__sep:has(+ .size:empty)`) made every
keystroke 26× slower, on every page, including pages with no image.

## What to convert, and what to leave

**Convert** a `:has()` whose argument asks a *structural* question — is a child
there, does a sibling exist, does a descendant carry an attribute. The code that
builds the DOM already knows the answer.

**Leave alone** a `:has()` whose argument is `:focus`, `:focus-visible`,
`:hover`, `:active`, `:checked`, `:popover-open` or `:target`. Tracking those in
JS costs more than it saves and desynchronises. They are 48 of the ~190 left.

## The recipe

1. **Pick one condition** from `test/unit/styles/has-budget-ratchet.test.ts`,
   whose `BUDGET` map holds the remaining count per stylesheet. Grep the
   selector to see every rule that uses it — convert them together.

2. **Find who knows the answer.** Grep for the attribute in the `:has()`
   argument; the `setAttribute` that creates it is the place. Walk up to the
   function that decides whether to create it at all — the condition is usually
   already a local variable there (`builder`, `shown`, `byline !== null`).

   *Check first whether a mark already exists.* `icon-control.ts` was already
   setting `data-has-icon`; six rules converted with no JS at all.

3. **Write the test first.** It belongs with the component that sets the mark,
   not with the stylesheet. Assert both directions — the mark is there when the
   thing is, absent when it is not — and assert the mark agrees with what it
   stands for:

   ```ts
   expect(form?.hasAttribute('data-blok-database-form-builder')).toBe(true);
   expect(form?.querySelector(':scope > [data-blok-database-form-access]')).not.toBeNull();
   ```

   Run it, watch it fail, then write the code.

4. **Set the mark** where the condition is decided, with `toggleAttribute`:

   ```ts
   root.toggleAttribute('data-blok-database-form-builder', builder);
   ```

   Not in a `MutationObserver`, and not from a geometry read. If the only place
   you can compute it is an observer, skip that condition and say so.

5. **Replace the selectors.** The CSS stays nearly identical — only the head of
   the selector changes:

   ```css
   /* before */ [data-blok-database-form]:has(> [data-blok-database-form-access])
   /* after  */ [data-blok-database-form][data-blok-database-form-builder]
   /* before */ [data-blok-database-form-header-row]:not(:has(> [data-blok-page-icon]))
   /* after  */ [data-blok-database-form-header-row]:not([data-has-icon])
   ```

6. **Lower the number** in `BUDGET`. The ratchet fails if the count rose *and*
   if the budget is stale, so you cannot convert without recording it.

7. **Run, in this order** — each is seconds, none is the full suite:

   ```
   vitest run test/unit/styles/has-budget-ratchet.test.ts
   vitest run <the test file you wrote>
   vitest run test/unit/styles/css-split-equivalence.test.ts -u
   ```

   The third regenerates the golden CSS snapshot, which every stylesheet edit
   invalidates. Its byte-budget assertion is red for reasons that predate this
   work; ignore that one line, not the others.

## Pitfalls, each one paid for

- **The mark must be re-set wherever the condition can change**, not only where
  the element is born. A stale mark is a silent visual bug — exactly what
  `:has()` gave you for free. If a control redraws (`cover-control.ts`), set the
  mark inside `redraw()`, not beside the first append.

- **Never measure to decide.** `checkContenteditableSliceForEmptiness` mounted a
  probe `<div>` on `document.body` and read its width: 345 ms on a large page.
  If you find yourself inserting an element to answer a question, the answer is
  already in a variable somewhere.

- **Never `getComputedStyle` on an element you just inserted.** A first attempt
  at the card drawer guarded a deferral that way and gave back every
  millisecond it saved. `matchMedia` and `getElementById` are free; resolving a
  style on a fresh subtree is not.

- **Partial work shows almost nothing.** 44 occurrences converted moved Enter by
  5 ms. The curve is back-loaded: the gain lands as the count approaches the
  48 dynamic ones. Do not stop because the page feels the same at 50 %, and do
  not promise a user a visible gain before the end.

- **Do not trust a small A/B done by rewriting `selectorText` in the page.**
  Rewriting 80+ selectors forces Chrome to rebuild its invalidation data right
  before the measurement; intermediate points come out *slower* than the
  baseline. Only the endpoints (all rules, no rules) are trustworthy.

## How any of this was found

Not by reading the code. Every cause below was found by measuring, and three of
them contradicted what the code looked like it was doing.

**Start from the gesture the user names, not from a profile.** "Typing is slow"
became: `/` costs 3 ms, each letter 1 ms, **Enter 327 ms**. The slowness was
never where it was reported.

**Keep a control on the same page.** A bare `<div contenteditable>` appended to
the document, typed into with `execCommand('insertText')`, costs 0,2 ms. The
same keystroke in a Blok block cost 15 ms. That gap — 19× — is the only number
that matters, and it removes every argument about machine speed or page size.

**Split JS from style before anything else.** Disable every stylesheet
(`[...document.styleSheets].forEach(s => s.disabled = true)`) and repeat the
gesture. Typing went 12 ms → 0,5 ms, Enter 350 ms → 9 ms: 97 % was style, so
there was no point reading JS. This one line redirected the whole investigation
twice.

**Then bisect the rules by neutralising `selectorText`.** Set it to a selector
that matches nothing, measure, set it back. Reversible, touches no file, runs in
seconds. This found the single `:has(+ .size:empty)` rule out of 325 — and,
later, that the cost splits along structural vs focus/hover rather than along
any file or feature.

**Wrap the APIs that force layout, with timing and a stack.** `getBoundingClientRect`,
`getComputedStyle`, `offsetTop/Width/Height`, `clientHeight`, `scrollTop`,
`getSelection` — record anything over a few milliseconds with
`new Error().stack`. That is how the probe `<div>` on `document.body` surfaced,
and how four separate 60 ms reads inside one card-drawer open were named.

**Wrap DOM writes the same way** (`setAttribute`, `appendChild`, `classList`)
when the reads come up empty. A keystroke turned out to write exactly two
attributes — which ruled out "too many mutations" and left style invalidation
as the only candidate.

**Replay the same work in a replica.** The bold tool's observer was blamed for
7,7 s of a page load. Re-running its exact workload — 3 017 mutation records,
2 723 added nodes — in a hand-written observer took **3 ms**. Adding one
`window.getSelection()` per batch took it to **9 805 ms**. That is the whole
finding, and it took two minutes.

**Distrust the JS profiler on two counts.** A sampling profiler attributes
*forced layout* to the JS frame that triggered it, so a function's self-time can
be large while its own code costs nothing — that is exactly how 7,7 s was
misattributed for an evening. And its sampling is unreliable here: the same
workload returned 352 samples once and 14 the next time. Cross-check anything it
says with a stopwatch and a control.

**Beware `requestAnimationFrame`.** Its callback runs *before* the paint of its
own frame. Deferring work there does not let anything paint sooner; it takes two
frames. A deferral that looked free cost 66 broken tests before this was
understood.

## How to measure, if you want to check progress

In the page, median of three, on a block at the end of a long document:

```js
const t = performance.now();
el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
performance.now() - t;
```

Compare against a bare `<div contenteditable>` on the same page — it costs
0,2 ms, and the gap is what Blok adds.
