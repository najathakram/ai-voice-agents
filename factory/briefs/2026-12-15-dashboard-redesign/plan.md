# Dashboard redesign: ranked work (2026-12-15)

Source: 48 screens captured at 1440 px and 375 px with demo data, read against `docs/24-dashboard-design-system.md` (revision 2).
The persona audit (apple-ux, five personas) adds its score and may reorder items R02 to R13; this file is updated when it lands.
Sizes: S = under a day, one builder. M = one to two days. Each item is one PR.

## What is wrong today, in one line each
1. Every text is the same size and weight, so nothing says "start here".
2. Cards lead with a phone number although the name is known.
3. The same fact is said two or three times on one card.
4. On a phone the first call starts 42% down Today and 74% down Calls.
5. Rare, destructive actions (Remove, Delete, Suspend) sit at the top level on every row.
6. The product has no name on screen and never says who is signed in.
7. The calendar is hidden under More on a phone, and its title wraps to four lines.

## Ranked work

| # | Screen | Change | Why | Size | Depends on |
|---|---|---|---|---|---|
| R01 | All | Foundation: canvas, type scale, shadows, motion and radius tokens; Button kinds (filled, tinted, plain); card shadow; dot-and-word status pill; oiee wordmark in the sidebar; translucent tab bar; Today card says the reason once with one tinted action | Every later item is built from these parts. Fixes finding 1 and 3 on Today at once | M | none. **Slice 1, in build** |
| R02 | Today | Name first on every row (number under it); one group of rows in place of loose cards; "Needs you" count in the sidebar; on a phone the title and count fit in the first 120 px so the first caller is on screen | The owner opens this screen most. Finding 2 and 4 | M | Q76 merged (touches `today-queue.tsx`, Today `page.tsx`) |
| R03 | Call detail | Name as the title; one filled "Call back"; reason banner once; summary before transcript; recording row only when a recording exists | The screen where the owner decides what to do. Finding 2, 3 | M | Q76 merged |
| R04 | Phone shell | Top bar with business name and the bell; tab bar Today, Calls, Calendar, Customers, More; More holds Settings, Billing, the signed-in person and Sign out; sidebar shows the signed-in person; time zone said once and only when the device zone differs | Finding 6 and 7; the calendar is a daily screen for a trade business | M | Q82 merged (header), owner box 2 |
| R05 | Calendar | Phone: week strip with one-line title and a list of visits (time, who, what). Desktop: full-width week; "Needs a look" becomes a count line that opens a sheet; an event shows the customer name | Finding 7; events read "10:00 AM I" today | M | R01 |
| R06 | Calls | Title, search and one segmented filter on one band; stat tiles become one sentence; rows lead with the name; one outcome per row | Finding 4: five tiles push the list off a phone | M | R01, Q76 merged |
| R07 | Customers | Master and detail from 1024 px; detail leads with name, Call and Text; Edit, Merge and Delete move into a More menu | Finding 5; the red Delete is the loudest thing on the page | M | Q76 merged |
| R08 | Settings | Phone: Settings opens as a list of rows, each with its state; a form shows a save bar only when something changed | The phone stacks the section list above the first form | M | Q76 merged |
| R09 | Receptionist | Answers and prices as rows that open to edit; Edit and Remove leave the row face; one publish bar that says what will change | 20 buttons on one screen, all the same weight | M | PR 115 and 116 merged |
| R10 | Team | One row per person (avatar, name, role); role and Remove inside the person's sheet; room for per-person permissions | Finding 5; leaves room for the platform spec's permissions | S | PR 116 merged |
| R11 | Billing | Plan, price, renewal date and minutes used on the page; invoices as rows; one "Manage billing" button | The page shows no price and no usage today | S to M | Q76 merged |
| R12 | Platform admin | Home is the business list with search; operations numbers move to their own page; business page as grouped facts; Suspend behind More with a confirm; rows ready for parameters, providers and "work as its admin" | Finding 5; leaves room for the platform spec | M | platform spec ruled |
| R13 | Several | Small fixes: six tap targets under 44 px; managers and staff who open Billing see "Only an owner can open Billing" in place of "Page not found"; auth forms use the danger token | Cheap, visible polish | S | none |

Later, not ranked: dark theme (values reserved in docs/24), swipe actions on rows, the platform spec screens themselves.

## Order
R01 now. Then R13 (free of conflicts). R02, R03 and R04 follow as soon as Q76 and Q82 merge, in that order. R05 to R12 in table order unless the owner or the audit reorders them.

## Owner decisions (shown as boxes on the proposal page)
1. Accent colour: keep `#3155c8` (recommended) or a cleaner blue `#2459d6`.
2. Phone tab bar: Calendar in the bar and alerts on the bell in the top bar (recommended), or keep Alerts in the bar.
3. Order of work: as ranked (recommended), or name another screen first.
4. Dark theme: after the redesign ships (recommended), or now.

## Update 2026-12-15 (late): persona audit result and owner rules

### Persona audit (five people, twelve screens)
Evidence: `C:/Users/nakram/apple-ux-evidence/oiee/2026-12-15-redesign/` (`report.md`, `director.json`, `bar.json`, `shots/`).

- Score: 238.5 of 288 (83 percent) on six of the seven Apple measures. "Feel" was not measured because the machine was at full load. Team, Billing and Alerts were not walked. The nine walked screens score 173.5 of 216 (80 percent).
- People find things and finish most jobs (right place, right moment, one next step, forgiving: mostly 4 of 4). "Calm" and "Crafted" score 2 of 4 on nine of twelve screens. That is the "it looks bad" the owner felt.
- Lowest screen: Calendar, 16.5 of 24.
- Four jobs ended in "I would give up": a staff member could not show only their own visits, a keyboard user needed about 17 Tab presses to reach a search result, a phone user could not find what callers hear, and on a phone the Save button for a next step hid under the tab bar.
- First screen use at 1440 px is low: 20 to 36 percent of the first screen holds content on ten of twelve screens. The shared page header takes most of the space.
- At 390 px, Calls scrolls sideways to 3.4 screen widths and Admin home to 2.5. Check both.

Top ten after the design director's ruling: names first on Today and Call detail (first change), remove the yellow "Why it is here" bar, one caption line on Calls, tighter card titles, "Something was wrong" as a clear link, admin business list first, a "Mine" chip on the calendar, focus moves to search results, "What callers hear" at the top of Receptionist, Save stays above the tab bar.

Remove (the director's "say no"): the "Updated 2:43 PM" line unless data is stale, the settings list above every settings page on a phone, and search on Today.

Keep: Alerts, the single Settings form with its honest disabled Save, the phone Today list with the tab bar, the Calls table, the calendar now-line and day strip.

### Owner rules for onboarding and Today (approved by the owner, sent by the lead)
1. **First win fast. Top priority.** The win is the owner hearing their own receptionist answer. Onboarding asks for business name, trade and hours, then publishes. The next screen says "Call it now" and shows the call and its transcript in Calls within seconds. Forwarding, Google Calendar and team invites come after the win. Target: under 10 minutes. Measure today's time and field count first.
2. **Remove friction.** Defaults from the trade (services, hours, greeting), so the owner edits instead of typing. One sign-in link, no password. Forwarding steps per phone carrier. Calendar can be skipped. One ask per screen. Every step can be undone.
3. **Personalize lightly**, by trade and role only, from data already stored. A roofer gets roofer defaults. Today shows what each role acts on: the owner sees missed calls, bookings and billing, staff see their visits. Greet the owner by name. No guessed personalization.
4. **Before and after with real numbers only**, from the business's own data. Example: "This week oiee answered 23 calls. 9 came after hours and would have gone to voicemail." A demo call on the website is labelled as a demo.
5. **Feelings: relief and trust only.** No fear, countdowns or guilt. A dollar figure comes only from the owner's own average job value and is labelled an estimate. The receptionist never invents a price.
6. **No social proof yet.** One paying customer, and nothing made up is shown as real. Use a demo number people can call, and proof from their own numbers. Real quotes come later, with written consent.

Website text, customer emails and any dollar figure need the owner's approval, as decision boxes.

### New and changed work items
| # | Screen | Change | Why |
| --- | --- | --- | --- |
| R00 | Onboarding | First win in under 10 minutes: name, trade, hours, publish, "Call it now", the call appears in Calls. Trade defaults. Everything else after the win. Step one is to measure today's time and field count. | Owner rules 1 and 2 |
| R14 | Every app page | One page header pattern: title, one caption line, actions. No "Updated" line unless stale. | Audit: lifts "Calm" on nine screens at once |
| R02, R03 | Today, Call detail | Add: yellow reason bar removed, tighter titles, "Something was wrong" as a link, Today by role, a greeting by name, one line of real numbers for the week. | Audit top ten. Owner rules 3 and 4 |
| R05 | Calendar | Add: a "Mine" chip for staff. The week view needs a rethink, not a patch. | Audit: lowest screen, one give-up |
| R09 | Receptionist | Rebuild around "What callers hear", shown first. | Audit: one give-up |
| R13 | Several | Add: focus moves to search results on Customers, Save stays above the tab bar, sideways scroll on Calls and Admin home at 390 px. | Audit |
| R12 | Platform admin | No change. The audit confirms build step A1 (business list first, what is left before going live, current page marked). | Audit |

### New order
1. R01 foundation, with the approved colours, device font and logo.
2. R00 onboarding first win. The measuring step starts at once. The build follows R01.
3. R14 page header, with the three removals.
4. R02 and R03, names first.
5. Platform admin A1 (its own branch, in parallel).
6. R05 Calendar. 7. R09 Receptionist. Then the rest in the old order.

### Open questions from R00
- Before call forwarding is set up, which number does the owner call to hear their receptionist? A number per business costs money, so the owner decides.
- Publishing a receptionist at the end of a three-question onboarding touches the voice provider. The architect panel checks that path before it is built.
