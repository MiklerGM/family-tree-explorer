// Selects every person in turn and lets the development-only invariant in
// render.ts verify that each highlight is a connected subgraph. The traversal
// has twice lit a node while leaving the edge that reaches it dark, which looks
// like a card attached to nothing; this catches that whole class.
//
//   GRAMPS_PASSWORD=... npm run check
import { chromium } from "playwright";

const URL_BASE = process.env.VITE_URL ?? "http://localhost:5173";
const PASSWORD = process.env.GRAMPS_PASSWORD;
if (!PASSWORD) { console.error("set GRAMPS_PASSWORD"); process.exit(1); }

const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL ?? "chrome" });
const page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
let failures = 0;
page.on("console", (m) => { if (m.type() === "error") { failures++; console.error(" ", m.text()); } });
page.on("pageerror", (e) => { failures++; console.error("  pageerror:", e.message); });

await page.goto(URL_BASE, { waitUntil: "load" });
await page.fill("#pass", PASSWORD);
await page.click("#login button");
await page.waitForFunction(
  () => document.getElementById("metrics").textContent.includes("geometry"),
  null, { timeout: 120_000 });
await page.waitForTimeout(800);

const count = await page.evaluate(() => {
  const cards = [...document.querySelectorAll(".card")];
  for (const c of cards) c.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  return cards.length;
});
await page.waitForTimeout(800);
await browser.close();

console.log(`${count} people selected, ${failures} problem(s)`);
process.exit(failures ? 1 : 0);
