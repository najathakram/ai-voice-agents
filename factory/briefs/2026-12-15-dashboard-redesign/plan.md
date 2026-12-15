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
