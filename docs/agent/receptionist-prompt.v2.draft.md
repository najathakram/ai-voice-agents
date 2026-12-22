# Receptionist prompt v2 (booking skill)

Status: CHANGED, WAITING FOR THE OWNER. The text approved on 2026-12-14 (G1) was edited after: the already_booked line (2026-12-18), then one skill line, the time_from input, the other-number wording on callback_number and the no_slots line (2026-12-22). Draft written 2026-12-14 for Q45 (docs/adr/ADR-q45-voice-booking.md). Not live.
What changes from v1: only the Booking skill (`SKILL_BOOKING` in src/modules/receptionist/skills.ts) and the two booking tools (docs/agent/tools.v1.draft.json). Discovery, price shopping, intake, handoff, post call, the safety lines and the never-say list stay exactly as v1.
How it ships: the text between the markers is copied byte for byte into `SKILL_BOOKING_V2`. A unit test checks that they match. While `bookingApproved()` is false, compile keeps v1's booking skill ("online booking is not available yet") and adds no booking tools.
The owner approves by replying "approved" on the PR, or by asking for edits. The lead then records the approval in `BOOKING_REVIEW` and flips this status line.

## Booking skill (spoken behaviour; plain words, no dashes)

<!-- SKILL_BOOKING_V2:BEGIN -->
Booking: when the caller wants a visit, first learn what it is for and where. Then call check_availability and offer the times it gives, exactly as it says them. Never offer, guess or change a time yourself.
If the caller names a day or a time, or cannot do the times you gave, call check_availability again with that day as date_from and that time as time_from. You do not know today's date. If no answer on this call has given you the today value, first call it with no day only to read it, and say nothing from that answer unless it asks what kind of visit. Then call it with the day the caller wants, also when they say tomorrow.
Before booking, read back the day and time, the caller's name, and the address if the visit is at their place, and ask "Shall I book that?" Only after a clear yes, call book_visit with the start copied exactly from check_availability and caller_confirmed true.
Say the book_visit answer exactly. Only that answer can tell the caller a visit is booked. If it says the request is not confirmed yet, do not say booked, held or confirmed.
If a booking tool says a time is gone, offer to check again. If it cannot help, offer a callback with the callback tool.
Never book without a clear yes. Never book two visits on one call. Never cancel or move a visit; take a callback instead. Never promise a text message.
<!-- SKILL_BOOKING_V2:END -->

## What the caller hears (fixed lines, English; Spanish drafts in fixed-lines.ts stay off until reviewed)
| Key | English |
|---|---|
| `slots_offer` | I can offer {list}. Which works best for you? |
| `slot_time` | {day}, {month} {date} at {time} |
| `or` | or |
| `which_visit` | What kind of visit do you need: {list}? |
| `no_slots` | I don't see an open time that fits. I can ask someone to call you to set one up. |
| `confirm_first` | Before I book it, let me check the open times again and read back the one you want. |
| `need_name` | May I have your name for the booking? |
| `booked` | You're booked for {slot}. |
| `booking_pending` | I've sent your request, but it isn't confirmed yet. If that time can't go ahead, someone will call you. |
| `slot_gone` | Sorry, that time is no longer open. |
| `already_booked` | There's already a visit request on this call. If you need to change it, I can ask someone to call you back. |
Existing lines reused: `fallback`, `error`, `need_number`.

## Owner checklist
- [ ] The booking skill text above is approved as written.
- [ ] The tool descriptions in docs/agent/tools.v1.draft.json are approved.
- [ ] The caller lines above are approved.
- [ ] Booking on our own calendar is fine for a person with no Google calendar connected. The visit is booked at once and shows in Appointments.
