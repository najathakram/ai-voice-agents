# S3 review 2 (Opus, high, independent)

Round 2 verdict: FAIL. Every round-1 finding (B1-B3, M1-M3 and all minors) was fixed. The review found these new issues:
- N1 blocker: 009 had three throws_ok calls with single-dollar quoting, so the whole file would abort. Fixed by S3-A.
- N2 major: emergency kind other said the fallback line, and the safety fallback could not see the kind once the budget expired. Fixed by S3-B: other maps to safety_other, and the body is read before auth. The lead edited PROMPT_SAFETY and the emergency tool description to name kind other.
- N3 major: a tenant could register our DID as its public number. Fixed by S3-A: number_unavailable both ways.
- N4 minor: a callback need was not upgraded on a later transfer. Fixed by L7.
- N5 minor: the transfer refusal named our number, and transfer_destinations allowed {6,14}. Fixed by S3-A and L7: one neutral number_unavailable, {7,14}.

Verification pass: PASS, with no new blocker or major. plan(131) for 009 and plan(35) for 010, both recounted.

Left for later (minor):
- the cross-column number check has no lock or constraint, so two saves at the same moment could race;
- tool routes read the body (16 KB cap) before checking the key.
pgTAP and integration were not run locally; CI is the judge.
