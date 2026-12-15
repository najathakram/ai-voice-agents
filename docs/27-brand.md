# 27 | oiee brand

Status: APPROVED by the owner 2026-12-15 (palette "copper and patina", and the four-letter box as the logo). The app changes in the token slice (redesign slice 1).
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

## 3. Colour: copper and patina
The palette comes from the customers' own work. A new copper pipe or roof is warm orange-brown. Left to the weather it turns a deep blue-green, called patina, and that layer protects it for a hundred years. So: **copper is the signal, patina is the trust that lasts, and the paper behind them is warm stone.**

Why not blue: software blue and purple are what every new AI product wears. A trade owner has seen that blue on a hundred tools that did not last. Deep green reads as settled and safe, and green also means "go" and "on it". Copper is a colour this customer handles every week.

### 3.1 Brand colours
| Name | Hex | Use |
|---|---|---|
| Patina | `#0F665B` | The one action colour: main buttons, links, selected state, focus ring |
| Patina deep | `#0A433C` | App icon tile; text on tinted fills |
| Patina pressed | `#0B5249` | Main button pressed and hover |
| Patina tint | `#E6F1EE` | Tinted buttons, selected rows |
| Patina tint pressed | `#CFE5DF` | Tinted button pressed |
| Patina light | `#7DBDAF` | Links and marks on ink |
| Copper | `#B85A1E` | The logo dot on light surfaces. Nothing else in the product |
| Copper lit | `#E58A4A` | The logo dot on patina deep and on ink |
| Copper text | `#964714` | Rare: copper-coloured words in print or marketing |
| Copper tint | `#FBEFE6` | Rare: marketing highlights |
| Ink | `#17201D` | Text, the wordmark letters |

### 3.2 Neutrals (warm stone, never blue-grey)
| Name | Hex | Use |
|---|---|---|
| Card | `#FFFFFF` | Cards, sheets, inputs |
| Canvas | `#F6F5F1` | The page behind cards |
| Fill | `#EDEBE5` | Quiet buttons, the sidebar, skeletons |
| Hairline | `#E2DFD7` | Card and row lines |
| Line | `#CFCBC1` | Stronger dividers |
| Input outline | `#8A877E` | The outline of inputs and checkboxes |
| Muted | `#5A615D` | Secondary text |
| Ink soft | `#2B3431` | Headings on tinted fills, dark surfaces |

### 3.3 Meaning colours (always with a dot and a word, never colour alone)
| Meaning | Text | Tint | Use |
|---|---|---|---|
| Done | `#3B6D1F` | `#EAF2E1` | Booked, answered, saved |
| Needs you | `#8A5300` | `#FBF0D9` | Call back, waiting, check this |
| Urgent | `#B3261E` | `#FBE9E7` | Urgent call, failed, delete |

### 3.4 Rules
- One action colour. If two things on a screen are patina-filled, one of them is wrong.
- Copper is the dot. It is not a button colour, not a warning colour, not a chart colour. This keeps it special, and keeps it away from "needs you" and "urgent", which are also warm.
- Warm colours mean "look here". Patina and stone mean "all is well". Never use red or ochre for decoration.
- No gradients, no glow, no purple, no neon.
- Dark theme: planned, not built. Ink `#101614` page, `#18201E` cards, Patina light for actions, Copper lit for the dot.

### 3.5 Measured contrast (WCAG 2, script: `local-data/design/ds3/contrast.mjs`, 35 pairs, all pass)
Ink on canvas 15.27, on card 16.66, on fill 13.97. Muted on canvas 5.83, on card 6.36, on fill 5.33, on patina tint 5.51. White on patina 6.84, on patina pressed 9.06. Patina on card 6.84, on canvas 6.27, on fill 5.73. Patina deep on tint 9.67, on tint pressed 8.47. Done 6.19 on card, 5.39 on its tint. Needs you 6.33 on card, 5.60 on its tint, 5.48 on patina tint. Urgent 6.54 on card, 5.58 on its tint, 5.66 on patina tint. White on urgent 6.54. Input outline on card 3.59. Copper dot on card 4.65, on canvas 4.26. Copper lit on patina deep (app icon) 4.29; it was 2.63 on patina, which is why the icon tile is patina deep. White on patina deep 11.16. Copper lit on ink 6.40. Patina light on ink 7.75.

## 4. Type
- **In the product: the device's own font** (San Francisco on iPhone and Mac, Segoe on Windows, Roboto on Android). It is the sharpest text each screen can draw, it follows the person's text size setting, it loads nothing, and the app feels like part of the phone. Inter, used today, is removed: it is the default face of generated software.
- Stack: `ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`. Numbers in tables and money use `font-variant-numeric: tabular-nums`.
- Scale, weights and tracking: unchanged from doc 24 section 3 (display 28/34 700 to caption 12/16).
- **In print and on the website: Atkinson Hyperlegible Next** (free, Open Font License), for headings and text. It was drawn for people who read in poor light, and trade owners read on a roof in the sun. Chosen now, licensed and added when the website is built. Not loaded in the app.
- The wordmark is drawn. It is never typed in any font.

## 5. Logo
- Built from three parts: a ring, a stem and a dot. Letters in ink, dot in copper.
- The logo (owner's pick): the box. A patina deep plate with rounded corners holds all four letters in white, with the dot in copper lit. It needs no symbol beside it. The app icon is the same box as a square. At 32 px and below (browser tab) the box shows only "o" and "i".
- Not chosen, kept as drawings: the desk bell, the box around "oie", ring and dot.
- Domain lockup: the box, then ".io" outside it in ink with a copper dot.
- Clear space: the height of the o on every side. Smallest wordmark: 16 px tall. Below that, the symbol.
- On patina or ink: letters white, dot copper lit. On photographs: only on a patina deep or white plate.
- Never: stretch, outline, shadow, tilt, recolour a letter, put the copper dot on a red or orange ground, or set the name in a font.
- Motion: the mirror (oie | eio) opens from the middle once, when the app opens. Under one second. Reduced motion: a fade.
- Source files: `local-data/design/brand/gen.mjs` and `study2.mjs` draw every mark as SVG. They move into `public/brand/` with the token slice, after the owner's yes.

## 6. Shape and feel (short; doc 24 has the detail)
Controls 10 px corners, groups 14 px, sheets 20 px. White cards on the stone canvas with a hairline and a soft two-layer shadow tinted with ink, never pure black. Photography, when used: real hands, real tools, daylight. No stock headsets, no robots, no glowing brains.

## 7. Token map (for the token slice)
Primitive names are the names above (`--patina-600`, `--copper-600`, `--stone-50` and so on). Semantic tokens stay the shadcn names the code already uses, so components do not change:

| Semantic token | Value |
|---|---|
| `--background` | `#F6F5F1` |
| `--foreground`, `--card-foreground`, `--popover-foreground` | `#17201D` |
| `--card`, `--popover` | `#FFFFFF` |
| `--primary` | `#0F665B` |
| `--primary-foreground` | `#FFFFFF` |
| `--secondary`, `--muted`, `--sidebar` | `#EDEBE5` |
| `--muted-foreground` | `#5A615D` |
| `--accent` | `#E6F1EE` |
| `--accent-foreground` | `#0A433C` |
| `--border`, `--sidebar-border` | `#E2DFD7` |
| `--input` | `#8A877E` |
| `--ring` | `#0F665B` |
| `--success` / `--warning` / `--danger` | `#3B6D1F` / `#8A5300` / `#B3261E` |
| `--sidebar-accent` | `#FFFFFF` |
| theme colour (browser bar, manifest) | `#F6F5F1` |
| shadow tint | `rgb(23 32 29 / 0.05)` and `/ 0.04` |

Component tokens: none are added. A component reads semantic tokens only. Calendar staff colours and charts need a set of six that sit beside patina without copying it: decided in the Calendar slice, not here.
