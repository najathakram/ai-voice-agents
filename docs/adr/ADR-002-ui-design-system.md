# ADR-002: Dashboard UI design system

Status: Accepted (2026-12-09). Implements docs/24-dashboard-design-system.md.

## Context
One responsive Next.js app serves the desktop dashboard and the mobile PWA (docs/00). Users are small trade business owners and office staff, often on a phone between jobs. The rules (`.claude/rules/ui-quality.md`) require reusable accessible primitives, semantic tokens, and verified desktop/mobile states.

## Decision
- **Primitives:** shadcn/ui (new-york style) on the unified `radix-ui` package, generated into `src/components/ui/` and owned by this repo. No second component library.
- **Styling:** Tailwind CSS 4 with semantic CSS variables in `src/app/globals.css` (`@theme inline`). Components use semantic names (`primary`, `muted-foreground`, `success-soft`), never raw hex.
- **Theme:** light only for now. The generated `.dark` block was removed; dark mode needs its own contrast pass before it ships.
- **Palette:** neutral surfaces, one accent `#3155c8`, four status pairs (text + soft fill) for success, warning, danger and info. Status is never shown by colour alone; every badge carries a text label.
- **Measured contrast** (WCAG 2.x): foreground on background 15.3:1; muted text 5.95:1; white on primary 6.43:1; status text on soft fills at least 4.76:1; input border on card 3.5:1 (1.4.11 non-text, raised from 1.46:1).
- **Type:** Inter via `next/font`, tabular numbers (`.tabular`) for times, durations and counts.
- **Layout:** collapsible icon sidebar (15rem) from `md` (768 px); below that, a fixed bottom nav with 56 px targets. Content max width 72rem. Flex/grid children that hold tables get `min-w-0` (lesson L-004).
- **Responsive data:** tables from `md`, stacked cards below. Both are rendered; CSS picks one.
- **Order:** primary actions come first in DOM and focus order and are placed visually with grid (call detail), so visual and keyboard order agree (WCAG 2.4.3).
- **States:** every data view has loading (skeleton with `aria-busy`), empty (explains what will appear and when), filtered-empty (offers a reset) and error states. Not-found pages never confirm that another tenant's record exists.
- **Copy:** plain, confident, no en or em dashes, no claims the product does not make (for example, recordings are described as "not stored yet", never as available).

## Verification
- `tests/e2e/calls.spec.ts`: axe (wcag2a/aa, 2.1 AA, 2.2 AA) with no serious or critical violations on sign-in, overview, calls and call detail at desktop and mobile.
- `tests/e2e/screenshots.spec.ts`: zero horizontal overflow at 360, 390, 430, 768, 1280 and 1440 px on every run; `CAPTURE_EVIDENCE=1` saves the images to `factory/evidence/screenshots/`.
- An independent visual review is required before gate D (factory/EVIDENCE.md).

## Consequences
- Generated shadcn files are reviewed like our own code after each `shadcn add` (lesson L-001).
- Adding dark mode, charts or new status colours requires updating this ADR and re-measuring contrast.
