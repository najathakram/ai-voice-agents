// Renders the install icons from public/icons/*.svg with the installed Playwright (chromium).
// Run once after changing the art: node scripts/render-icons.mjs. The PNGs are committed.
// If the matching browser build is missing, point CHROMIUM_PATH at any installed chromium executable.
import { readFileSync, writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";

const dir = new URL("../public/icons/", import.meta.url);
const jobs = [
  ["icon.svg", "icon-192.png", 192],
  ["icon.svg", "icon-512.png", 512],
  ["icon-maskable.svg", "icon-maskable-512.png", 512],
  ["icon-maskable.svg", "apple-touch-icon.png", 180], // iOS rounds the corners itself, so it takes the full-bleed art
];

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
try {
  for (const [svg, png, size] of jobs) {
    const page = await browser.newPage({ viewport: { width: size, height: size } });
    const markup = readFileSync(new URL(svg, dir), "utf8");
    await page.setContent(
      `<style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${markup}`,
    );
    writeFileSync(new URL(png, dir), await page.screenshot({ omitBackground: true, type: "png" }));
    await page.close();
    console.log(`${png} ${size}x${size}`);
  }
} finally {
  await browser.close();
}
