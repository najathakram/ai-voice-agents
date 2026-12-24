"use client";

// All motion of the home page (docs/28 section 7). The page is complete without it (only the hero's picture is held back
// for it, by CSS with its own fallback), and "reduce motion" skips every block. Only transform and opacity move.
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { useRef } from "react";
import { gsap, useGSAP } from "@/components/today/motion";

gsap.registerPlugin(ScrollTrigger);

const MOTION = "(prefers-reduced-motion: no-preference)";
/** Keep in step with the media query in site-motion.module.css. */
const PINNED = `(min-width: 64rem) and (min-height: 40rem) and (not (pointer: coarse)) and ${MOTION} and (scripting: enabled)`;

export function SiteMotion({ children }: { children: React.ReactNode }) {
  const root = useRef<HTMLDivElement>(null);

  useGSAP(
    () => {
      const q = gsap.utils.selector(root);
      const mm = gsap.matchMedia();

      // 1. The hero plays once, when its picture is on screen (at once on a desktop, after a little scroll on a phone).
      mm.add(MOTION, () => {
        const hero = q<HTMLElement>("[data-hero]")[0];
        const [lines, head, land, arc] = ["[data-line]", "[data-head]", "[data-land]", "[data-hero] [data-arc]"].map((s) => q<HTMLElement>(s));
        if (!hero || !lines?.[0]) return;
        // CSS holds these back. If its 2.5 s fallback already showed them to someone looking, leave them (slow connection).
        if (getComputedStyle(lines[0]).opacity !== "0" && hero.getBoundingClientRect().top < window.innerHeight) return;
        gsap.set([lines, head, land, arc], { animation: "none", translate: "none" });
        gsap
          .timeline({ defaults: { ease: "power2.out" }, scrollTrigger: { trigger: hero, start: "center 70%", once: true } })
          .fromTo(arc!, { x: -6, y: 6 }, { x: 0, y: 0, duration: 0.45, ease: "back.out(2.5)" }, 0.25)
          .fromTo(lines, { opacity: 0, y: 10 }, { opacity: 1, y: 0, duration: 0.3, stagger: 0.5 }, ">-0.1")
          .fromTo(land!, { opacity: 0, y: -48, scale: 0.94 }, { opacity: 1, y: 0, scale: 1, duration: 0.55, ease: "power3.out" }, ">0.1")
          // The phone's "1 caller needs you" and its filter arrive with the card, never before it.
          .fromTo(head!, { opacity: 0 }, { opacity: 1, duration: 0.3 }, "<");
      });

      // 2. The steps hold still while their pictures change.
      mm.add(PINNED, () => {
        const [track, pin] = [q<HTMLElement>("[data-track]")[0], q<HTMLElement>("[data-pin]")[0]];
        if (!track || !pin) return;
        const steps = q<HTMLElement>("[data-step]");
        const show = (n: number) => steps.forEach((s, i) => s.toggleAttribute("data-active", i === n));
        // The scroll distance goes in only while all that follows the steps is below the screen, so nothing a reader can
        // see moves. Once in, it stays (back navigation returns to the same page).
        if (pin.getBoundingClientRect().bottom >= window.innerHeight) track.setAttribute("data-live", "");
        // Held: from the moment the steps stick until the added distance has gone by.
        const hold = { trigger: track, start: () => `top ${parseFloat(getComputedStyle(pin).top)}px`, end: () => `+=${track.offsetHeight - pin.offsetHeight}` };
        // Already past them (a late script, a link to #how): no holding, the pictures change as the steps scroll by.
        const pass = { trigger: pin, start: "top 10%", end: "+=360" };
        ScrollTrigger.create({
          ...(track.hasAttribute("data-live") ? hold : pass),
          onUpdate: (self) => show(Math.min(steps.length - 1, Math.floor(self.progress * steps.length))),
        });
        // Narrowed below the query: decide again if it is widened. Leaving the page does not count.
        return () => {
          if (!window.matchMedia(PINNED).matches) track.removeAttribute("data-live");
        };
      });

      // 3. Everything else rises in once. What is already on screen is left alone.
      mm.add({ motion: MOTION, pinned: PINNED }, (context) => {
        const { motion, pinned } = context.conditions as { motion: boolean; pinned: boolean };
        if (!motion) return;
        for (const el of q<HTMLElement>(pinned ? '[data-reveal]:not([data-step])' : "[data-reveal]")) {
          if (el.getBoundingClientRect().top < window.innerHeight) continue;
          gsap.from(el, { opacity: 0, y: 12, duration: 0.35, ease: "power2.out", scrollTrigger: { trigger: el, start: "top 92%", once: true } });
        }
      });
    },
    { scope: root },
  );

  return <div ref={root}>{children}</div>;
}
