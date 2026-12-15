# Appointments screen (/appointments, P2): see and move
> Server page loads, one client screen draws ONE layout (matchMedia `(min-width: 1024px)` after mount; skeleton until then, L-034). Writes only through `src/modules/scheduling/actions` (`moveSlot`, `answerCalendarCard`, `resolveSlot`, P53: `holdSlot`+`confirmSlot`, `cancelSlot`, `finishSlot`), then `router.refresh()`. Every shipped string lives in words.ts. FullCalendar v7.1.5 (MIT): one package `@fullcalendar/react`, plugins by sub-path (`/daygrid /timegrid /list /interaction /themes/classic`); never install `@fullcalendar/core` or the v6 plugin packages.

## src/app/(app)/appointments/
- page.tsx: server. `requireMembership`; `parseQuery`+`rangeFor`; in parallel `listAppointments` `listOpenItems` `loadSetup` `listCalendarLeftovers` (user client); contact names in chunks of 100 (RLS); error -> `LoadError`; wraps `ScreenRefresh` + `AppointmentsScreen`
- loading.tsx: heading + `AppointmentsSkeleton`
- actions.ts (builder L): `freeTimes({visitId?, staffId, appointmentTypeId, day})` -> `{ok, slots, externalUnavailable} | {ok:false}` (no visitId for a new visit); `customerChoices()` -> `{ok, customers:[{id,label}]}` (RLS, first 200 by name); `customerForVisit({name,phone})` -> `{ok,contactId} | {ok:false,code}`: live customer with that number (RLS read) else `saveContact`

## src/components/appointments/
- range.ts (L, pure): `parseQuery` `rangeFor` `shiftDate` `rangeLabel` `todayIn` `dayOf`, types `View` `CalendarQuery`
- present.ts (L, pure): `present({status, calendar, startsAt}, now)` -> `Presented {label, line, drawerLine, style, group, movable}`; "Booked" only for confirmed + synced or none
- words.ts (L, pure): all shipped strings (`SCREEN`, `EMPTY`), `setupMissing(role,hasPeople,hasTypes)` -> `{text,link}`, `whenLabel` `spanLabel` `reasonFor` `movedToast` `failedToast(cancel|finish|book, code)` `bookedToast` `undoneToast` `undoRefusedToast` `refusedToast` `cardWords` `revokedBannerText` `eventAccessibleName` `needsALookLabel` `visitCountLabel`
- model.ts (pure): `ScreenData`, `VisitVM`, `buildVisits`, `revokedCounts`, `appointmentsHref`, `eventButtonId`, `openItemButtonId`, `MOVE_BUTTON_ID` `NEW_VISIT_BUTTON_ID`, `FC_VIEW`, `clockLabel`, `weekDays`, `staffColorVar`
- appointments-screen.tsx (client): layout switch, URL state (`?view&date&v` via `router.push`), move/undo/card actions, busy ids, staff chips state, toast, drawer wiring; `DesktopCalendar` is `next/dynamic` (phones never load it)
- desktop-calendar.tsx (client, default export): FullCalendar in the tenant zone; `eventContent` renders a real `<button>` (week tile: icon, time, customer name with ellipsis and dir="auto"; full text in aria-label); `frozen` prop (`eventAllow` refuses a drag, events are not rebuilt, while the screen waits for router.refresh, a useTransition in appointments-screen.tsx that also counts as busy); `eventInteractive` off (one tab stop); `editable` only Day/Week, no resize, per-event `startEditable = movable`; `eventDrop` -> `onDrop`, `revert()` on refusal; `useCalendarController` follows the URL
- phone-views.tsx (client): `WeekStrip` (7 buttons, `week-strip`), `DayAgenda` (`day-agenda`), `NeedsALookToggle`
- toolbar.tsx (client): New visit, Today, previous/next (label per view), range label `aria-live`, view buttons (`aria-pressed`, desktop), people chips
- visit-drawer.tsx (client): `VisitDrawer` (`visit-drawer`; side sheet at lg, full-screen below), `DrawerActions` (+`onCancel` `onFinish`, resolve true on success, the drawer then closes); Move only when `movable`; `VisitActions`: Cancel this visit (inline confirm, held/pending/confirmed not needing a person) and Mark done and No show (confirmed and started; `onFinish(v, outcome)`, toast has Undo = `finishSlot` confirmed); drawer rows: customer link `/customers?c=`, phone, address, notes; every role
- book-visit.ts (pure, injected actions): `bookVisit(a,input,tz,staff)` -> `{ok,toast}`: hold, confirm; `calendar_unavailable` keeps the waiting visit (NOT_BOOKED_YET), a real refusal cancels the hold, a failed cancel says check the calendar. Unit: tests/unit/appointments-book.test.ts
- new-visit-dialog.tsx (client): `NewVisitDialog` (`new-visit-dialog`): customer select (+ "Someone new": name, phone; `contactId=="new"`, screen saves it first), address, notes, type, person selects, date, free times, Book visit; screen `book` runs `bookVisit`; merged customers left out
- move-dialog.tsx (client): `MoveDialog` (`move-dialog`): "Pick a date", radios by clock time from `freeTimes`, Move here, Cancel, Google note
- calendar-card.tsx (client): needs-a-person card; buttons for owner/manager only, staff get the ask line
- open-items.tsx (client): `OpenItems` (`open-items`) rows of time, customer, label, line
- toast-host.tsx (client): `ToastHost` always-mounted `role=status` (`appointments-toast`), 8 s, pauses on hover/focus, Undo
- screen-states.tsx (client): `AppointmentsSkeleton`, `LoadError`
- visit-style.tsx: `surfaceFor` (dashed/striped/solid/alert/muted by staff colour edge), `StatusIcon`, `FOCUS_RING`

## Other
- src/components/app-shell/nav.ts: Appointments entry (every role; on phones in More since the S6 merge, the bar is Today, Calls, Customers, Alerts, More); src/app/globals.css: FullCalendar token block + `--appt-staff-*`
- tests: tests/unit/appointments-{present,range,words}.test.ts, tests/unit/nav.test.ts, tests/e2e/appointments.spec.ts (P53 cancel, mark done, new visit) (+ appointments-world.ts)
