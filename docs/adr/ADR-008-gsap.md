# ADR-008: GSAP for website motion

Status: accepted (owner request, 2026-12-15)

- **What:** the `gsap` npm package 3.15.1, official, from https://github.com/greensock/GSAP. Pinned in package.json and the lockfile; installed with install scripts off.
- **License:** GSAP Standard "no charge" license (https://gsap.com/standard-license), not MIT. Free for commercial sites, plugins included. It excludes use in a tool that competes with Webflow's visual animation builder; oiee is not one.
- **Use:** the three motion moments in `docs/28-website-plan.md` (logo bell, the call built on scroll, the before/after resolve). Every animation honours prefers-reduced-motion, and content shows with scripts off. The dashboard keeps CSS motion.
- **Files reused:** none copied; the package is imported, not vendored.
