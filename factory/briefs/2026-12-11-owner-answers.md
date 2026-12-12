# Owner answers, 2026-12-11 (asked in option boxes by the lead)

| Question | Owner's answer | Effect |
|---|---|---|
| S6 item 4: enable TOTP enroll and verify in supabase/config.jsonc | "Yes, local and CI only" | B4 (platform admin) and B7 (pilot review) unblocked. Only those two lines, local and CI; the hosted project is set separately. |
| S5 M1: prices and plan | "Keep 599 / 299 / 1,000 min" | Shipped default stands: 599 setup, 299 a month, 1,000 minutes, 0.25 a minute over, one plan, Stripe test mode. |
| S5 M3: overage charging | "Off at first, alerts on" | Shipped default stands: `overage_mode` off; meter and 80/100 percent alerts on. |
| S6 item 2: invite email sender | "Resend, the texting-alerts provider" | Supabase sign-in mailer through custom SMTP on Resend, sender domain under oiee.io with SPF and DKIM. Domain and DNS setup is an owner step at hosting time. |

Still parked on the recommended defaults (not asked this round): S5 M2, M4, M5, M6, M7, M8; S6 items 1 and 3.

## Later on 2026-12-11

| Question | Owner's answer | Effect |
|---|---|---|
| Launch order | "Calls first, texts later" | First customer goes live with calls, dashboard, booking and billing; texts switch on when the US carrier approves the business registration. |
| Efficiency fixes | "All 7" | Builders report once, skip shared code-map and lessons lines (lead adds them after merge), review after green CI, at most 3 local database stacks, CI noise rows P34/P35/P36 queued, short sessions per piece; fresh lead session after PRs 20 and 22 merge. |
| TOTP config commit | "You run it, I approve" | Lead committed the two TOTP lines on feat/s6-admin (0c4dd04) with the guard's override, for that one commit only. |
