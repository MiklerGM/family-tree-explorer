// Browser-side measurements for the layout pipeline. A native `dot` run says
// nothing about WASM init, SVG insertion cost or pan/zoom in a real page.
//
//   GRAMPS_PASSWORD=... npm run measure
//
// Assumes the Gramps Web stack is up and `npm run dev` is reachable at VITE_URL.
import { chromium } from "playwright";

const URL_BASE = process.env.VITE_URL ?? "http://localhost:5173";
const PASSWORD = process.env.GRAMPS_PASSWORD;
if (!PASSWORD) { console.error("set GRAMPS_PASSWORD"); process.exit(1); }

// Use the system Chrome rather than downloading a Playwright build.
// Override with PLAYWRIGHT_CHANNEL= to use a bundled chromium instead.
const channel = process.env.PLAYWRIGHT_CHANNEL ?? "chrome";
const browser = await chromium.launch(channel ? { channel } : {});
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
page.on("console", (m) => m.type() === "error" && console.error("  console:", m.text()));
page.on("pageerror", (e) => console.error("  pageerror:", e.message));
page.on("response", (r) => { if (r.status() >= 400) console.error(`  HTTP ${r.status()} ${r.url()}`); });

// Renders are async and a direction change queues one of its own, so waiting for
// "some metrics appeared" reads whichever render happens to finish first. Wait
// for the line that describes the run we actually asked for.
async function metrics(expect) {
  await page.waitForFunction(
    (want) => {
      const t = document.getElementById("metrics").textContent;
      return t.includes("geometry") && want.every((w) => t.includes(w));
    },
    expect, { timeout: 120_000 });
  return page.textContent("#metrics");
}

async function run(label, expect, action) {
  await page.evaluate(() => (document.getElementById("metrics").textContent = ""));
  await action();
  console.log(`\n--- ${label} ---\n${await metrics(expect)}`);
}

// Pan/zoom cost: drive wheel events and measure frames actually produced.
async function panZoom() {
  const t = await page.evaluate(async () => {
    const canvas = document.getElementById("canvas");
    const t0 = performance.now();
    let frames = 0;
    for (let i = 0; i < 60; i++) {
      canvas.dispatchEvent(new WheelEvent("wheel", {
        deltaY: i % 2 ? 120 : -120, clientX: 800, clientY: 500, bubbles: true, cancelable: true,
      }));
      await new Promise(requestAnimationFrame);
      frames++;
    }
    return { ms: performance.now() - t0, frames };
  });
  console.log(`pan/zoom      ${(t.ms / t.frames).toFixed(1)} ms per frame over ${t.frames} frames`);
}

await page.goto(URL_BASE, { waitUntil: "load" });
await page.fill("#pass", PASSWORD);

for (const dir of ["LR", "TB"]) {
  await page.selectOption("#rankdir", dir);
  await run(`real tree, rankdir=${dir}`, ["Gramps Web API", `${dir})`], () =>
    page.click("#login button"));
  await panZoom();
}

await page.selectOption("#rankdir", "LR");
await metrics(["LR)"]);                       // let the direction change settle first
await run("synthetic 1000, rankdir=LR", ["synthetic", "LR)"], () => page.click("#synthetic"));
await panZoom();

await browser.close();
