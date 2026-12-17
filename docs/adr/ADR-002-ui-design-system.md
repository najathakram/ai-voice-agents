# ADR-002: Dashboard UI design system

Status: Accepted (2026-12-09). Implements docs/24-dashboard-design-system.md.

## Context
One responsive Next.js app serves the desktop dashboard and the mobile PWA (docs/00). Users are small trade business owners and office staff, often on a phone between jobs. The rules (`.claude/rules/ui-quality.md`) require reusable accessible primitives, semantic tokens, and verified desktop/mobile states.

## Decision
- **Primitives:** shadcn/ui (new-york style) on the unified `radix-ui` package, generated into `src/components/ui/` and owned by this repo. No second component library.
- **Styling:** Tailwind CSS 4 with semantic CSS variables in `src/app/globals.css` (`@theme inline`). Components use semantic names (`primary`, `muted-foreground`, `success-soft`), never raw hex.
- **Theme:** light only for now. The generated `.dark` block was removed; dark mode needs its own contrast pass before it ships.
- **Palette:** neutral surfaces, one accent `#1c59d8`, four status pairs (text + soft fill) for success, warning, danger and info. Status is never shown by colour alone; every badge carries a text label.
- **Measured contrast** (WCAG 2.x, docs/27-brand.md section 3.5): foreground on background 15.27:1, on card 16.66:1, on secondary 13.97:1; muted text on background 5.83:1, on card 6.36:1, on secondary 5.33:1, on accent 5.51:1; white on primary 6.84:1; primary on card 6.84:1, on background 6.27:1, on secondary 5.73:1; accent text on accent 9.67:1; status text on soft fills at least 5.39:1 and on card at least 6.19:1; warning text on accent 5.48:1; input border on card 3.59:1 (1.4.11 non-text).
- **Revision 3 (2026-12-15, changed 2026-12-16):** the palette follows the website: Clear sky blue (action `#1c59d8`, page `#f7faff`, type `#0a1230`), Figtree via next/font/google, the Pickup logo and icons; the first type, shadow and motion tokens added (the rest of docs/24 sections 3.2 and 3.4 are planned). The copper and patina palette, the device font and the box logo were replaced on owner decision 2026-12-16. See docs/27-brand.md and docs/24 revision 2.
- **Type:** device font stack (no web font), tabular numbers (`.tabular`) for times, durations and counts.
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
