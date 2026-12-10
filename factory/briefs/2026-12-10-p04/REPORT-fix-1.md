# P04 fix 1 report (written by the lead from the builder's hand-back; the builder's file was not on disk)

Builder: Sonnet, high, 2026-12-10. No database was available.
- F1: `lead_complete_next_step` takes `p_expected_text` and `p_expected_due`, compares them after `lock_lead`, and
  raises 55006 on a difference; the server action maps it to the existing conflict message; Undo unchanged.
  pgTAP (004c plan 26 to 35; 004 calls updated), one integration test and one browser test written, NOT run.
- F2: the draft carries the version and values it was loaded at; a form returning from the merge picker starts
  from them (`startState`). Unit test seen failing first (`startState is not a function`, 4 failed), then 12 of 12.
- Gates run: lint, typecheck, unit 339 of 339. Not run: integration, pgTAP, browser. CI is the first real run.
- Not fixed here (review 1 note): Save after a conflict reverts fields the person never edited.
