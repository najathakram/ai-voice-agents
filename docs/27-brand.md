# 27 | oiee brand

Status: owner decision 2026-12-16. The app matches the website: Clear sky blue palette, the Pickup logo, Figtree type. This replaces the copper and patina palette, the device font and the box logo (owner decision 2026-12-16).
Works with `docs/24-dashboard-design-system.md` (how screens are built). This file says who oiee is and how it looks and sounds. Where the two differ on colour or type, this file wins and doc 24 is updated.

## 1. Who oiee is
oiee answers the phone for small trade businesses when they cannot: roofers, plumbers, electricians. The name stands for "On It, Every Inquiry". The promise is one sentence: **every caller is answered, and you know what to do next.**

Three traits, in this order:
1. **Dependable.** It does what it says, every time. It never guesses a price or a booking.
2. **Plain.** Short words. One next step. No tech talk.
3. **Warm.** It sounds like a good front desk, not a machine.

## 2. Voice
- Say what happened, then what to do. "Maria called about a leak. Call her back."
- Use the customer's words: caller, job, visit, call back. Never: lead, ticket, pipeline, AI, agent, tenant.
- Numbers before adjectives. "4 callers need you", not "several callers".
- Never blame. "That did not save. Try again." Never "You entered an invalid value".
- No exclamation marks. No jokes about missed calls: a missed call is lost money to this customer.
- The name is written oiee, lower case, in every sentence.

## 3. Colour: Clear sky
One blue, one navy, quiet blue-tinted surfaces. The app stays calm and flat: no gradients, glass or glow.

### 3.1 Brand colours
| Name | Hex | Use |
|---|---|---|
| Brand blue | `#1C59D8` | The one action colour: main buttons, selected state, focus ring |
| Hover | `#174BBB` | Charts, pressed or hover where a hover token is added |
| Link | `#1646B4` | Links and info text |
| Sky | `#98BCF0` | The lifted arc on the app icon, chart fill |
| Tint | `#E2EAFB` | Tinted buttons, selected rows |
| Soft | `#F0F4FD` | The sidebar, quiet fills, info fill |
| Page | `#F7FAFF` | The page behind cards |
| Type | `#0A1230` | Text, the wordmark letters |
| Navy | `#0B1437` | Secondary buttons on the website, chart series |
| Body | `#3A446E` | Secondary text |

### 3.2 Neutrals (blue-tinted)
| Name | Hex | Use |
|---|---|---|
| Card | `#FFFFFF` | Cards, sheets, inputs |
| Hairline | `#D5DEEF` | Card and row lines  |
| Input outline | `#6F7FA6` | The outline of inputs and checkboxes, 3.99:1 on white |

### 3.3 Meaning colours (always with a dot and a word, never colour alone)
| Meaning | Text | Tint | Use |
|---|---|---|---|
| Done | `#3B6D1F` | `#EAF2E1` | Booked, answered, saved |
| Needs you | `#8A5300` | `#FBF0D9` | Call back, waiting, check this |
| Urgent, failed | `#9F1239` | `#FFF1F3` | Urgent call, failed, delete |

The website uses `#BE123C` on `#FFE4E8` for urgent. The app has no separate urgent token: danger covers it.

### 3.4 Rules
- One action colour. If two things on a screen are blue-filled, one of them is wrong.
- Green, amber and red carry meaning. Never use them for decoration.
- No gradients, no glow, no purple, no neon.
- Dark theme: planned, not built.

### 3.5 Measured contrast (WCAG 2, script: `local-data/design/ds3/contrast.mjs`, all pass)
Type on page 17.58, on card 18.39, on soft 16.69. Body on page 8.99, on card 9.41, on soft 8.54, on tint 7.79. White on brand blue 6.05, on hover 7.61, on navy 17.96. Brand blue on card 6.05, on page 5.78, on soft 5.49. Link on tint 6.77, on soft 7.42. Done 6.19 on card, 5.39 on its tint. Needs you 6.33 on card, 5.60 on its tint. Urgent 8.02 on card, 7.30 on its tint. Input outline 3.99 on card, 3.81 on page.

## 4. Type
- **Figtree** in the app and on the website, loaded with `next/font/google` (self-hosted by Next at build, no runtime request), weights 400, 500, 600 and 700 only. The system stack is the fallback.
- Numbers in tables and money use `font-variant-numeric: tabular-nums`.
- Scale, weights and tracking: doc 24 section 3 (display 28/34 700 to caption 12/16).
- The wordmark is drawn. It is never typed in any font.

## 5. Logo: Pickup
- A ring in type colour `#0A1230` with a lifted arc in brand blue `#1C59D8`, then the oiee wordmark in the same ink. The arc is a piece of the ring lifted off: the call is picked up.
- Files: `public/brand/oiee-logo.svg` (mark and wordmark), `public/icons/favicon.svg` (mark on a blue tile, legible at 16 px), `public/icons/icon.svg` and `icon-maskable.svg` (mark on a blue tile; ring white, arc sky `#98BCF0`; the maskable art is full bleed with the mark inside the safe zone).
- Accessible name: "oiee" on every use of the mark.
- Clear space: the stroke width of the ring on every side. Smallest wordmark: 16 px tall. Below that, the mark alone.
- Never: stretch, outline, shadow, tilt, recolour a part, or set the name in a font.

## 6. Shape and feel (short; doc 24 has the detail)
Controls 10 px corners, groups 14 px, sheets 20 px. White cards on the page colour with a hairline and a soft two-layer shadow tinted with type colour, never pure black. Photography, when used: real hands, real tools, daylight. No stock headsets, no robots, no glowing brains.

## 7. Token map
Semantic tokens stay the shadcn names the code already uses, so components do not change:

| Semantic token | Value |
|---|---|
| `--background` | `#F7FAFF` |
| `--foreground`, `--card-foreground`, `--popover-foreground`, `--accent-foreground` | `#0A1230` |
| `--card`, `--popover` | `#FFFFFF` |
| `--primary`, `--ring`, `--sidebar-primary` | `#1C59D8` |
| `--primary-foreground` | `#FFFFFF` |
| `--secondary`, `--muted`, `--sidebar`, `--info-soft` | `#F0F4FD` |
| `--accent` | `#E2EAFB` |
| `--muted-foreground` | `#3A446E` |
| `--border`, `--sidebar-border` | `#D5DEEF` |
| `--input` | `#6F7FA6` |
| `--info` | `#1646B4` |
| `--success` / `--warning` / `--danger`, `--destructive` | `#3B6D1F` / `#8A5300` / `#9F1239` |
| `--danger-soft` | `#FFF1F3` |
| `--chart-1` to `--chart-5` | `#1C59D8`, `#174BBB`, `#98BCF0`, `#0B1437`, `#3A446E` |
| theme colour (browser bar, manifest) | `#F7FAFF` |
| shadow tint | `rgb(10 18 48 / 0.05)` and `/ 0.04` |
