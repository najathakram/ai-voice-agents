# Cross-examination answer (user seat)

Position: I keep O2. I change two bundle items.

1. Spanish invitation in the welcome: withdrawn for NOW. The objection holds. The SDK says the welcome "should be in" default_language (CreateAgentRequest.d.ts:63-64 @wt), so a mixed-language welcome is unverified, and it makes every English caller's greeting longer. The welcome stays English only. A spoken "Para espanol" invitation goes to the BLK-02 hosted evaluation as a candidate only. It ships only if that evaluation shows it does not garble the voice or the language state.

2. Platform admin approving Spanish: withdrawn as a panel item. It is unpaid labour, so it is a money question for the owner. The panel's open question to the owner: "Who reviews Spanish for owners who do not read it?" Until the owner answers, Spanish review stays owner or manager, as O2 has it. The rubber-stamp risk stays in the risks list.

Counter accepted: the system prompt tells the agent to switch to Spanish as soon as the caller speaks Spanish, and the BLK-02 evaluation decides between "request" and "auto".

Tests that prove the caller is not stuck:
- NOW, tests/unit/compile.test.ts "switch rule is in the compiled prompt". Wrong: the snapshot lacks the fixed switch instruction, or additional_languages is not ["es"] after SPANISH_REVIEW matches. Right: both are present.
- NOW, tests/integration/tools.test.ts "es from the first tool call". A tool call with lang=es returns Spanish `say` with no earlier English turn.
- Release gate (BLK-02), eval "Spanish-only caller": the caller speaks only Spanish from turn 1. Wrong: the second assistant turn is still English. Right: Spanish by the second assistant turn, and the gas/CO line is exact. Run it under both modes and ship the mode that passes. If neither passes, there is no Spanish release.
