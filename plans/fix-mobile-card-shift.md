# Plan — pin the hole cards on the phone (no shift when the action buttons appear)

Status: **shipped, 2026-12-14.** The fix and the probe's figures are in the
NOTES entry ("The hole cards stop moving on the phone"). (Written 2026-12-14.)

## Symptom

In mobile mode (the `max-width: 600px` portrait layout), when the player's
action buttons appear/disappear — the turn passing to you, the raise
component arriving or dropping, the uncontested win's Show — the hole cards
in `#playerBox` move up/down slightly. They should stay at the top of their
area and never move.

## Relevant machinery (how it works today)

- `html/index.html`: `#playerBox` > `#playerCards` + `#playerButtons`.
- `client/render.js` `renderActions()`: clears `#playerButtons` on every
  state change (`box.innerHTML = ""`) and refills it only when there are
  controls (`legal` or the showable win) — so the area is frequently empty
  (waiting, other players' turns) and frequently full.
- `css/client.css` base: `#playerBox` is a wrapping flex row with
  **`align-items: center`**; `#playerCards` is a flex row sized to the cards.
- `css/client.css` `@media (max-width: 600px)`:
  - `#playerButtons` dissolves (`display: contents`), promoting `.raiseBox`
    (`order: 1`, `flex: 1 1 0`) and `.actCol` (`order: 3`, `flex: 1 1 100%`,
    its own wrapped row) to the box's own flex items.
  - `#playerCards { height: auto; }` — the cards' height is their content:
    `img` width `7.2108rem` → height ≈167.56px, constant.
  - `#playerBox:has(#playerButtons:empty) { min-height: 13.6225rem; }` —
    the empty-state reserve ≈ the full controls' height (cards' stack
    10.4725rem + 0.4rem gap + the grid's 2.75rem row).
  - `@media (max-width: 380px)` steps the component's type down; the floor
    drops from the preset trio's ≈170px to ≈152px.
- `@media (orientation: landscape) and (max-height: 550px)` undoes the
  promotion (`#playerButtons` is a flex box again) and swaps the reserve to
  `#playerButtons:empty { min-height: 15rem; }`.

## Root cause

Two related centering effects, both from `#playerBox`'s `align-items: center`
with flex lines whose heights change as the controls come and go:

1. **Empty vs full — the big one.** With the controls present, line 1 is
   only as tall as the cards/raise-component stack (≈167.56px, or the
   component's content floor when that's taller), so the cards sit at the
   top of the box. With the area empty, the box's `min-height` reserve
   (13.6225rem ≈ 218px) stretches the single flex line, and
   `align-items: center` centres the cards in it — the cards drop ≈25px
   versus their top-flush position. Every turn boundary (controls
   disappear/reappear) toggles this.
2. **Component content floor vs the cards.** Where the raise component's
   content floor (≈170px between 381–600px widths) exceeds the cards'
   167.56px, line 1 grows past the cards and the centered cards shift by
   ≈1px — a second, smaller jump between the raise/no-raise (lone All In)
   and Show states.

The box's total height is (deliberately, per NOTES 2026-12-13) held to the
half-pixel by the empty reserve, so the stack below the box does not move —
only the cards' vertical *offset within* the box does.

## Fix (recommended)

Pin the cards to the top of their flex line in the phone query, so neither
centering effect can move them:

```css
/* inside @media (max-width: 600px), beside the existing #playerCards rule */
#playerCards {
  align-self: flex-start;
}
```

- Full controls: line 1's height is set by the cards or the component; the
  cards sit flush at its top (the line's top is the box's content top in
  both the raise and no-raise states, since `.actCol` is always its own
  wrapped row below).
- Empty area: the stretched line starts at the content top, so the cards
  sit at the exact same offset as with the controls present — no jump.
- The 13.6225rem reserve stays as-is (it holds the *box* height, and
  therefore the quadrant and chat, still — don't touch it unless the probe
  shows a mismatch; see step 4).

Alternative (if pinning alone shows a residual box-height mismatch in the
probe): also give `#playerCards` `min-height: 10.4725rem` so the cards'
area itself carries the component stack's height, making line 1's height
identical in every state. Prefer the smallest change that the probe clears.

## Steps

1. **Reproduce.** `npm start`, open the page at a phone width (390×844
   device emulation, or devtools at 320–600px). Join two windows (or use
   the existing probe approach against the live server). Watch `#playerCards`
   as the turn passes to you and away, and as the raise component appears
   and drops (short stack / no raise range), and at an uncontested win
   (Show). Note the jump sizes at 320, 390, and 600.

2. **Write the probe first (house style).** Per the 2026-12-13 jump-study
   entries, probes live in `/tmp/opencode/ppyou/` and run against the live
   server in headless Chromium. Write
   `/tmp/opencode/ppyou/cardshift-probe.js`: at each phone width (320, 360,
   375, 390, 412, 600) measure `#playerCards img`'s bounding rect top (and
   the box's height) across the state toggles — waiting, your turn with a
   raise range, your turn without one (force a short stack via the admin
   chips), uncontested win's Show, and back to waiting. Assert the cards'
   top holds to the half-pixel across every toggle. Confirm the probe
   **fails** against the unfixed CSS (it should show the empty→full jump).

3. **Apply the fix.** In `css/client.css`, inside the `@media (max-width:
   600px)` block's existing `#playerCards` rule (the one with `height: auto;
   justify-content: center; padding: 0;`), add `align-self: flex-start;`
   and extend the block's comment to say why (the cards ride the top of
   their line in both the empty and full states, so no turn boundary moves
   them). Match the file's commenting voice.

4. **Re-run the probe.** The cards' top should hold at every width across
   every toggle. If a state pair still mismatches:
   - box-height mismatch (empty reserve vs the component's content floor
     exceeding 167.56px at some width): add `min-height: 10.4725rem` to
     `#playerCards` (the alternative above), or correct the
     `#playerBox:has(#playerButtons:empty)` reserve to the measured figure
     — prefer whichever the probe shows is actually off, and update the
     neighbouring comment's arithmetic.
   - Also check `#playerMeta` (order: 2, shown when stood/spectating — the
     one state where the raise component is absent while controls exist):
     it rides line 1 too; confirm it doesn't now look off (top-aligned vs
     centred) and pin `align-items` on it only if needed.

5. **Check the landscape query** (`orientation: landscape` and
   `max-height: 550px`, which trails and wins the overlap). There the area
   is a real flex box with `#playerButtons:empty { min-height: 15rem; }`
   and the box centers both the 100px cards and the ≈240px controls row.
   Run the same toggles at 844×390 and 600×360. If the landscape cards
   shift too, pin them the same way (`align-self: flex-start` on
   `#playerCards` inside the landscape query) — but only if the probe shows
   a real jump; the landscape reserve was measured ≈240px on both sides.

6. **Desktop sanity check.** 1280×900: the toggles there were already
   stable (`#playerCards`/`#playerButtons` are fixed 228px). Confirm no
   regression; the new rule is inside the 600px query so it should be
   inert, but the probe run costs nothing.

7. **Lint and test.** `npm run lint` (CSS isn't linted but keep the suite
   green) and `npm test` — expect no test churn (CSS-only change, per the
   2026-13 precedent entries). 233 tests expected.

8. **Document and commit.**
   - Add a NOTES.md entry in the house style ("The hole cards stop moving
     on the phone — …"), recording the cause (align-items: center over
     height-changing flex lines), the fix, the probe figures, and the test
     count.
   - Update this plan's Status line (planned → shipped, date).
   - Commit both together, `css, docs: …` style per the log — one detailed
     paragraph. Do not push.

## Risks / notes

- The empty reserve `13.6225rem` and the cards' `7.2108rem` are probe-
  measured constants tied to the component's font/padding arithmetic — any
  width where the component's content floor beats 167.56px is where the
  residual 1px-class jump lives; step 4's min-height alternative covers it.
- `align-self: flex-start` on `#playerCards` only changes the *cross-axis*
  (vertical) alignment on the phone; the cards' `justify-content: center`
  (horizontal) and the 380px overlap rules are untouched.
- `renderActions`'s sig guard means the DOM only churns on real state
  changes — no render.js work is expected; this should be CSS-only.