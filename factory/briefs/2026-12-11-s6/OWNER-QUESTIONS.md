# S6 owner questions (money only; parked while the build continues on the recommended option)

From decision.md "Money boxes for the owner". The build assumes the recommended option in each box; nothing in the
S6 code charges, credits or sends paid messages.

1. **Do team seats or paused time change what a business pays?**
   Recommended (built): no. Unlimited team members during the pilot; a paused period is billed in full. S5 states it
   in its billing words. Alternatives: a seat limit per plan with a fee per extra person; paused days credited.
2. **What sends the invite emails?**
   Recommended (built as configuration, see docs/09-operations.md "S6 hosting configuration"): the Supabase sign-in
   mailer through custom SMTP on the provider S4 already uses (Resend), on a real sender domain with SPF and DKIM.
   Alternatives: the built-in Supabase mailer (free, but hosted it only reaches the project's own team addresses, so
   customers get no invite); a second email provider.
   Until this is set up on the hosted project, invites to real customers do not arrive (release precondition).
3. **Who pays for the minutes when paused calls are forwarded to the owner's voicemail?**
   Recommended (built): decide in S8 when real routing exists; S6 forwards nothing (the routing adapter says "not
   connected"). Alternatives: include forwarded minutes in the monthly fee at pilot volume; pass them through.
