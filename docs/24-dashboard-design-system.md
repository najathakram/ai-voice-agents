# 24 | oiee design system

Revision 3 (2026-12-15, approved by the owner 2026-12-15). Revision 2 replaced the first dashboard specification. Decision record: `docs/adr/ADR-002-ui-design-system.md`.
Tokens live in `src/app/globals.css`. Primitives live in `src/components/ui/`. The ranked redesign work is in
`factory/briefs/2026-12-15-dashboard-redesign/plan.md`.

A rule marked **now** is true of the code today. A rule marked **target** is what each redesign slice moves a screen to.
A screen is finished when it follows every target rule that applies to it.

## 1. Why this revision

The owner looked at the dashboard and said it was not good enough. The before screenshots (48 screens, 1440 px and 375 px,
demo data) and the code agree on why:

- **People are hidden behind phone numbers.** Today titles every card with a number. The caller's name is known and is shown one screen later.
- **Everything has the same weight.** 466 of about 640 text styles are the same 14 px size. Most buttons are the same outline button. Nothing says "start here".
- **The same fact is said three times.** A reason line, a badge with the same word, and a banner in the detail.
- **Boxes inside boxes.** Each fact gets a bordered card, and an empty card still takes its full space ("No recording exists for this call").
- **On a phone the content starts late.** The first call on Today starts 42% down the first screen. On Calls it starts 74% down, under five number tiles.
- **Things move around.** "Updated" sits above the title on one screen and below it on the next. Buttons in a Today card sit left on one card and right on the next.
- **No identity.** No wordmark, no sign of who is signed in, a header that only says "Times in Central Time".

The colours and the accessibility groundwork are sound (semantic tokens, measured contrast, 44 px targets, keyboard order).
So revision 2 kept the palette and changed hierarchy, structure and craft.

Revision 3 changes only colour and type. On owner decision 2026-12-16 it uses the website brand: Clear sky blue, the Pickup logo and Figtree, replacing the copper and patina palette and the device font. The full reasoning and the measured numbers are in `docs/27-brand.md`. Where the two files differ on colour or type, the brand file wins.

## 2. Principles

1. **People first.** A caller or customer is shown by name. The number supports the name. A number leads only when no name is known.
2. **One loud thing.** Each view has one filled button, for the next step. Everything else is quiet.
3. **Content before chrome.** On a phone the first real item starts in the top third of the screen. Lists, not boxes inside boxes.
4. **Say it once.** One line says why something needs you. No badge repeats a line that is already on screen.
5. **Status is a word.** A dot and a word, never colour alone. Green only for a true success, amber for "needs you", red for a failure or a destructive step.
6. **Same thing, same place.** Title, meta line, search and the primary action sit in the same place on every screen.
7. **Answer at once.** A press shows on touch-down. A change shows before the server answers when it is safe, with Undo. A mistake costs one step to take back.
8. **Nothing that does not work.** Every visible control works, or says why it cannot (rule: `.claude/rules/ui-quality.md`).

## 3. Foundations

### 3.1 Colour (light; measured 2026-12-15, WCAG 2.x)

Semantic names only. Components never use raw hex.

| Token | Value | Use | Contrast |
|---|---|---|---|
| `background` | `#F7FAFF` | The canvas behind everything | |
| `card`, `popover` | `#FFFFFF` | Surfaces: groups, cards, sheets | |
| `foreground` | `#0A1230` | Text | 17.6:1 on canvas, 18.4:1 on card |
| `muted-foreground` | `#3A446E` | Second lines, meta, help | 9.0:1 on canvas, 9.4:1 on card |
| `secondary`, `muted`, `sidebar` | `#F0F4FD` | Quiet fills: plain buttons, chips, skeletons | muted text 8.5:1 |
| `border` | `#D5DEEF` | Hairlines between rows. Never a box around a box | |
| `input` | `#6F7FA6` | Field borders | 4.0:1 on card, 3.8:1 on canvas |
| `primary`, `ring` | `#1C59D8` | The one accent: filled button, selection, focus | white on it 6.1:1; as text 5.8:1 on canvas |
| `accent` / `accent-foreground` | `#E2EAFB` / `#0A1230` | Tinted button, selected row, avatar | 15.2:1 |
| `success` / `-soft` | `#3B6D1F` / `#EAF2E1` | Booked, done, connected | 6.2:1 on card, 5.4:1 on soft |
| `warning` / `-soft` | `#8A5300` / `#FBF0D9` | Needs you, waiting | 6.3:1 on card, 5.6:1 on soft |
| `danger`, `destructive` / `-soft` | `#9F1239` / `#FFF1F3` | Failed, destructive | 8.0:1 on card, 7.3:1 on soft |
| `urgent` / `-soft` | `#BE123C` / `#FFE4E8` | Urgent call badge, line and dot (matches the website) | 6.3:1 on card, 5.24:1 on soft |
| `info` / `-soft` | `#1646B4` / `#F0F4FD` | Neutral notice | 7.4:1 |
| `chart-1` to `chart-5` | `#1C59D8`, `#174BBB`, `#98BCF0`, `#0B1437`, `#3A446E` | Chart series | |

Rules: accent is for things you can press and for selection, never for decoration. A status colour is never the accent.
Avatars use five tints with dark ink of the same hue, at least 6.4:1 (measured 6.6 to 9.7): sky `#E2EAFB` / `#0A1230`, moss `#EAF2E1` / `#2F5718`, sand `#F3ECD9` / `#6B4E00`, clay `#F6E6DF` / `#7A3B1E`, slate `#E8EAEE` / `#2F3B4D`. They are picked from the name so a person keeps their colour.

Dark theme: not shipped. Its values were drawn for the retired patina palette and will be derived again from the blue palette, measured at 7:1 or more, before it ships.

### 3.2 Type

Figtree, loaded with `next/font/google` at weights 400, 500, 600 and 700 (no runtime request). Stack: `var(--font-figtree), ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`. Tabular numbers (`font-variant-numeric: tabular-nums`) for times, durations, counts and money. Sizes are in `rem` so the reader's text size setting scales the layout. `globals.css` defines `display`, `headline` and `meta` today; the other styles are planned and are added when a component first needs one.

| Style | Size / line | Weight | Tracking | Use |
|---|---|---|---|---|
| `display` | 28 / 34 | 700 | -0.022em | The page title. One per screen |
| `title` | 20 / 26 | 600 | -0.017em | Detail title, dialog title, section title |
| `headline` | 17 / 24 | 600 | -0.011em | The first line of a row (a name), a card title |
| `body` | 16 / 24 | 400 | 0 | Reading text: summaries, transcripts, fields on a phone |
| `sub` | 14 / 20 | 400 or 500 | 0 | Second lines, labels, table cells, desktop controls |
| `meta` | 13 / 18 | 400 | 0 | Times, counts, help text |
| `caption` | 12 / 16 | 500 | 0.01em | Status pills, tab bar labels (11 px floor), section labels |

Rules: hierarchy comes from size, weight and colour together. A row has at most three levels (headline, sub, meta). Text a person reads on a phone is `body`. Nothing below 12 px except tab labels at 11. No all-capitals except a `caption` section label.

### 3.3 Space, shape, depth

- **Space:** a 4 px base. Inside a row 12. Between related controls 8. Group padding 16 on a phone, 20 on a desktop. Between groups 24. Between page sections 32. Page gutter 16 / 24 / 32 (phone / tablet / desktop).
- **Width:** content up to 72rem. Forms and settings up to 40rem, so a line of help text stays readable.
- **Shape:** controls 10 px (`rounded-lg`). Groups and cards 14 px (`rounded-xl`). Sheets and dialogs 20 px (`rounded-2xl`). Pills and avatars are full circles.
- **Depth, three levels only:** canvas (flat); surface (white, a hairline in `border` and `shadow-card`, a soft two-layer shadow); overlay (sheet, dialog, menu, toast: `shadow-overlay`, with a dimmed backdrop only when the task is modal).
- **Materials:** the top bar and the phone tab bar are translucent (`background` at 80%, blur 20 px) so content scrolls under them. With `prefers-reduced-transparency` or `prefers-contrast: more` they are solid with a hairline.

### 3.4 Motion

`globals.css` defines `ease-out` and `shadow-card` today; the duration tokens, `ease-in-out` and `shadow-overlay` are planned and are added when a component first needs one.

| Token | Value | Use |
|---|---|---|
| `duration-press` | 100 ms | Press feedback, on touch-down |
| `duration-quick` | 160 ms | Hover, fades, colour |
| `duration-base` | 220 ms | Things entering or leaving a list, toasts |
| `duration-sheet` | 320 ms | Sheets, dialogs, the detail pane |
| `ease-out` | `cubic-bezier(0.22, 1, 0.36, 1)` | Entering |
| `ease-in-out` | `cubic-bezier(0.45, 0, 0.2, 1)` | Moving between two places |

Rules: motion explains a change (where a row went, where a sheet came from). No decoration. Only `transform` and `opacity` move. A thing leaves the way it came. Nothing blocks input while it moves. Anything that takes focus animates with opacity and transform only (L-018). With `prefers-reduced-motion` every move becomes a short fade. GSAP stays the only motion library (`src/components/today/motion.ts`); a gesture that a finger drives (none today) uses a spring that starts from the live position and takes the finger's speed.

### 3.5 Icons

Lucide, 1.5 px stroke, 20 px in navigation and 16 px inline. An icon alone needs an accessible name and a tooltip on desktop. No emoji as icons.

## 4. Layout and navigation

- **Desktop (from 768 px):** a 15rem sidebar with the oiee wordmark, the business, the sections, and at the bottom the signed-in person (name, role, menu with Sign out). Top bar: business switcher (only for people in more than one business), the alerts bell, nothing else.
- **Phone:** a top bar with the business name and the alerts bell, and a tab bar with five places: Today, Calls, Calendar, Customers, More. More holds Settings, Billing and the account. There is no sidebar button on a phone.
- **Time zone:** said once, in the page's meta line, and only when the device's zone differs from the business's zone.
- **Page header (one component):** `display` title, one meta line under it ("9 answered this week. Updated 1:40 PM."), and at most one filled button on the right. Search and filters sit under the header in that order.
- **Master and detail:** from 1024 px a list and its detail sit side by side. Below that the detail is its own page with a back link. The URL always names the open item.
- **Breakpoints tested:** 360, 375, 390, 430, 768, 1280, 1440. No sideways scroll at any of them.

## 5. Components

Reuse the shadcn primitives on `radix-ui`. No second component library. "New" below means a small file in `src/components/ui/`, built when the first screen needs it.

| Component | Rules |
|---|---|
| **Button** | Kinds: `filled` (one per view), `tinted` (accent-soft fill, accent text: the second choice), `plain` (quiet fill), `ghost` (text only), `destructive` (tinted red; filled red only inside a confirm). Heights 44 on touch, 36 on desktop, 32 compact in tables. Label is a verb ("Call back", "Mark done"). Shows a spinner in place and keeps its width while it works. `outline` is retired from new work. |
| **Row and Group** (new) | The basic unit. A Group is a white surface with hairlines between Rows. A Row: avatar or icon, `headline` (name), one `sub` line (why it matters), `meta` on the right (time), then a chevron or at most two actions. The whole row is the link. 60 px tall or more. |
| **Status pill** | A dot and a word in `caption`. Tones: success, attention, danger, neutral. One per row at most, and never when the row's second line already says it. |
| **Avatar** (exists) | Initials on a tint from section 3.1. A phone icon when there is no name. |
| **Segmented control** | Two to four views of the same list ("Needs you 4", "Handled", "All"). Full width on a phone. More than four choices become a Filter menu. |
| **Search field** | One field with a search icon and a clear button. It searches as you type (300 ms pause) or on Enter. No separate Search button. Placeholder says what you can type ("Name or number"). |
| **Field** | Label above, control 44 px, help text below in `meta`, error below in danger with an icon, and the typed value is kept. Selects use the styled select, switches use Switch (new, Radix) for on or off settings that apply at once. |
| **Save bar** | Appears only when a form has changes: "Save changes" (filled) and "Discard". No disabled Save button on a clean form. Leaving with changes asks first (exists). |
| **Banner** | A full-width strip under the top bar for a state of the whole business: offline, paused, payment problem, support access. An inline banner sits above the thing it is about. One icon, one sentence, at most one action. |
| **Sheet and dialog** | On a phone a bottom sheet with a grabber. On a desktop a centred dialog or a right-side detail. Focus goes in and returns to the control that opened it (L-018). |
| **Confirm** | Only for steps that cannot be undone. Says what will happen in the title ("Delete Maya Testwell's records?"). The destructive button names the action. Cancel is the default. |
| **Toast** | For "done" with Undo. It never carries the only copy of an error. One `role="status"` wrapper per screen stays mounted (L-015). |
| **Stat line** | Numbers that are context, not the point, are a single line of `meta` ("9 answered, 4 need you, 6 done"). Tiles only on a screen whose job is the numbers. |
| **Table** | Desktop only, for the admin console and long lists. Rows 44 px, numbers right-aligned and tabular. On a phone the same data is a Group of Rows. |
| **Key and value list** | Details ("Dialed", "Ended"). Label in `sub` muted, value in `sub`. An empty value is left out, not printed as an empty card. |
| **Empty, loading, error** | Section 6. |

## 6. States

Every data view has all of these, and each is tested at desktop and phone width.

| State | Rule |
|---|---|
| Loading | A skeleton in the shape of what is coming, `aria-busy`. No spinner for a page. |
| Empty | An icon in a soft circle, one `headline` sentence, one line on what will show up here and when, and one action if there is a useful one. |
| Filtered empty | Says which filter is on and offers "Clear filters". |
| Error | What went wrong in plain words, what was kept, and "Try again". Never a raw code. |
| Offline | The offline banner, and the last page shown is marked as old. No customer data is cached in the installed app. |
| No permission | The control is hidden when the role can never use it. A page reached by link says who can open it. |
| Not connected | Says what is missing and who can fix it ("Billing is not connected yet. Your oiee contact sets this up."). The control is hidden or disabled with that sentence beside it. |
| Working | The pressed control shows it. The rest of the page stays usable. |
| Done | The change is visible in place. A toast with Undo when the step can be taken back. |

## 7. Words

Plain, short, confident. Sentence case. No dashes as punctuation, no jargon ("disposition", "tenant", "agent" never reach a customer; say "outcome", "business", "receptionist"). A button says what it does. An error says what happened and what to do. A time is relative when it is today ("10:05 AM"), a date when it is not ("Dec 14"). Wording changes go through the `apple-write` skill. The product never claims what it does not do.

## 8. Accessibility

- Text contrast 4.5:1 or more, large text and control edges 3:1 or more, measured for every token pair above. Re-measure when a token changes.
- Every target on touch is 44 by 44 px or more with 8 px between targets.
- Everything works by keyboard in the order it reads. Focus is always visible: a 2 px ring in `ring`, 2 px away from the control.
- Text scales to 200% without loss. Layout uses `rem`.
- Status is never colour alone. Icons that carry meaning have names. Decorative icons are hidden from assistive tools.
- `prefers-reduced-motion`, `prefers-reduced-transparency` and `prefers-contrast` are honoured (sections 3.3 and 3.4).
- Automated axe checks run on every screen in the browser suite. Passing them is not a claim of WCAG conformance; a person still checks keyboard and screen reader on the key jobs.

## 9. Room for the platform screens

The platform spec (`factory/briefs/2026-12-15-platform-spec/`) adds screens. They use the same parts:

| Need | Pattern |
|---|---|
| Per-business parameters in the admin console | A Group of **parameter rows**: name, current value, a "Default" or "Changed" pill, and Edit. Edit opens a sheet with one Field, the default shown, and "Reset to default". Every save is confirmed in place and audited. |
| Provider choice per part | A Group with one row per part (voice, phone line, texts, email). The row shows the provider in use and its health pill. Change opens a sheet of radio cards. A provider that is not built yet is not listed. |
| Acting as a business's admin | A **support access banner** in the banner slot, in the attention tone, on every screen while it lasts: "You are working in Demo Roofing as platform admin. 28 minutes left." with "Leave". It cannot be dismissed. The sidebar shows the business being acted in. |
| Per-user permissions | The person's row opens a sheet: the role as a segmented control, then a Group of Switch rows for the few granted permissions, each with one line on what it allows. |
| Admin console | Its own shell with the same tokens: a sidebar that says "oiee admin", tables on desktop, a darker top bar edge so it is never mistaken for a business's dashboard. |

## 10. What the numbers mean

Calls answered = completed receptionist conversations in the range, not every inbound call. Booked = confirmed visits; waiting, failed and cancelled are separate. Jobs = distinct jobs created, not mentions in a transcript. Usage = billable seconds turned into minutes by the plan's rule. Every number shows its range and time zone and when it was last updated. Money is shown from the billing records, never worked out on the screen. No number is shown that the product cannot stand behind.

## 11. How a screen is checked

1. Real, dense, synthetic data. Long names, missing values, zero history and a long list.
2. Screenshots at 375 and 1440 at least, and the widths in section 4 for shell changes. A person opens the images.
3. The checklist: one filled button; name leads; first item in the top third on a phone; nothing said twice; every state in section 6; keyboard order; focus ring; no sideways scroll; text at 200%.
4. axe in the browser suite, and the screen's job done once by keyboard.
5. The `apple-ux` audit re-runs the job for any screen whose flow changed.

A screen that fails a check is fixed before release. Baseline screenshots change only with a stated reason.
