# Owner decisions (binding for every slice brief; asked and answered 2026-12-09)

| # | Topic | Decision | Slices it binds |
|---|---|---|---|
| D1 | Text messages | Text the OWNER on urgent calls AND text the CALLER a booking confirmation. Email and calendar invites stay. | S4 notifications (sender, kinds `urgent_call` and `caller_confirmation` now SENT, not reserved), S3 (receptionist asks for text consent), S8 setup checklist |
| D2 | Spanish-speaking callers | The receptionist answers in Spanish too (English and Spanish). | S3 receptionist (language detection, Spanish prompt and tools, Spanish safety line, Spanish test calls), S4 (caller texts in the caller's language), dashboard summaries stay in English with the language shown |
| D3 | Pause | An owner switch in settings PLUS scheduled pauses (dates that pause and resume on their own). Paused calls go to the owner's own voicemail; Today shows a banner; every change is in history. | S2 P3 settings, S3 call routing, S8 forwarding setup |
| D4 | Setup fee refund | Full refund if we have not taken a real call for the customer within 14 days of payment; no refund once live. | S5 billing (refund rule, the "first real call" event that ends eligibility, owner-facing wording) |

Rules that follow from D1 (not decisions, compliance facts to verify against current official docs before S4 builds):
- US business texting needs carrier registration (10DLC) for the sending number; that is outside setup done at
  hosting time, like the API keys. Build the sender on fixtures; nothing is sent until the owner approves live setup.
- Caller texts need the caller's consent captured on the call (the receptionist asks; the answer is stored with the
  call); no consent, no text. Every text carries opt-out wording, and STOP is honoured and recorded.
- Texts never include prices the AI invented, call recordings, or transcript text.

Rules that follow from D2:
- The safety line (gas, carbon monoxide) has a fixed, reviewed Spanish version; it is never generated.
- Prices and business facts come only from the owner's approved knowledge, in either language; Spanish wording of
  that knowledge is reviewed by a person before release.
- Evaluations and replay tests run in both languages.
