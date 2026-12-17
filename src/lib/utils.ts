import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// The design system's own type and shadow names (globals.css), so cn() never mistakes text-headline for a colour.
const twMerge = extendTailwindMerge({
  extend: { theme: { text: ["display", "headline", "meta"], shadow: ["card"] } },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
