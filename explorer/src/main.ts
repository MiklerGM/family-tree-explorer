// Measurement harness and the beginnings of the viewer: load the tree, lay it
// out in a Worker, insert the SVG, and pan/zoom it. Every stage is timed
// separately, because a native `dot` run says nothing about the browser.
import { select } from "d3-selection";
import { zoom, zoomIdentity, type ZoomBehavior } from "d3-zoom";
import { login, fetchPeople, fetchFamilies, type Person, type Family } from "./api";
import { buildDot, defaultLabel } from "./graph";
import { syntheticTree } from "./synthetic";
import type { LayoutRequest, LayoutResponse } from "./layout.worker";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const statusEl = $("status"), metricsEl = $("metrics"), canvas = $("canvas");

const worker = new Worker(new URL("./layout.worker.ts", import.meta.url), { type: "module" });
let requestId = 0;
const pending = new Map<number, (r: LayoutResponse) => void>();
worker.onmessage = (e: MessageEvent<LayoutResponse>) => {
  // A stale response must never replace a newer one.
  pending.get(e.data.id)?.(e.data);
  pending.delete(e.data.id);
};
const layout = (dot: string) =>
  new Promise<LayoutResponse>((resolve) => {
    const id = ++requestId;
    pending.set(id, resolve);
    worker.postMessage({ id, dot } satisfies LayoutRequest);
  });

let zoomBehavior: ZoomBehavior<HTMLElement, unknown> | null = null;
let fitTransform = zoomIdentity;

function mount(svgText: string) {
  // Graphviz output is inserted as markup, so strip anything active first.
  const doc = new DOMParser().parseFromString(svgText, "image/svg+xml");
  doc.querySelectorAll("script, foreignObject, a[*|href^='javascript']").forEach((n) => n.remove());
  const svg = doc.documentElement as unknown as SVGSVGElement;
  svg.removeAttribute("width");
  svg.removeAttribute("height");
  canvas.replaceChildren(svg);

  const root = svg.querySelector("g") as SVGGElement;
  const base = root.getAttribute("transform") ?? "";
  zoomBehavior = zoom<HTMLElement, unknown>()
    .scaleExtent([0.02, 8])
    // Pan/zoom only changes a transform; it never re-runs layout and never
    // touches individual nodes.
    .on("zoom", (e) => root.setAttribute("transform", `${e.transform.toString()} ${base}`));
  select(canvas as HTMLElement).call(zoomBehavior as never);

  const box = svg.getBBox();
  const scale = Math.min(canvas.clientWidth / box.width, canvas.clientHeight / box.height) * 0.95;
  fitTransform = zoomIdentity
    .translate(
      (canvas.clientWidth - box.width * scale) / 2,
      (canvas.clientHeight - box.height * scale) / 2,
    )
    .scale(scale);
  fit();
}

function fit() {
  if (zoomBehavior) select(canvas as HTMLElement).call(zoomBehavior.transform as never, fitTransform);
}

const ms = (n: number) => `${n.toFixed(0)} ms`;

async function render(people: Person[], families: Family[], source: string, fetchMs: number) {
  const rankdir = ($("rankdir") as HTMLSelectElement).value as "TB" | "LR";
  statusEl.textContent = "laying out…";

  let t = performance.now();
  const dot = buildDot(people, families, { rankdir, label: defaultLabel });
  const buildMs = performance.now() - t;

  const res = await layout(dot);
  if (res.error) { statusEl.textContent = `layout failed: ${res.error}`; return; }

  t = performance.now();
  mount(res.svg!);
  const mountMs = performance.now() - t;

  const svg = canvas.querySelector("svg")!;
  const box = svg.getBBox();
  metricsEl.textContent = [
    `source        ${source}`,
    `people        ${people.length}    families ${families.length}` +
      `    nodes ${people.length + families.length}`,
    `dom elements  ${svg.querySelectorAll("*").length}`,
    `geometry      ${box.width.toFixed(0)} x ${box.height.toFixed(0)}` +
      `  (ratio ${(box.width / box.height).toFixed(2)}:1, rankdir ${rankdir})`,
    `fetch         ${ms(fetchMs)}`,
    `build dot     ${ms(buildMs)}   ${(dot.length / 1024).toFixed(0)} KiB`,
    `wasm init     ${ms(res.initMs)}`,
    `layout        ${ms(res.layoutMs)}`,
    `mount svg     ${ms(mountMs)}   ${(res.svg!.length / 1024).toFixed(0)} KiB`,
    `total         ${ms(fetchMs + buildMs + res.initMs + res.layoutMs + mountMs)}`,
  ].join("\n");
  statusEl.textContent = "";
}

$("login").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    statusEl.textContent = "loading…";
    const t = performance.now();
    await login(($("user") as HTMLInputElement).value, ($("pass") as HTMLInputElement).value);
    const [people, families] = await Promise.all([fetchPeople(), fetchFamilies()]);
    await render(people, families, "Gramps Web API", performance.now() - t);
  } catch (err) {
    statusEl.textContent = String(err);
  }
});

$("synthetic").addEventListener("click", async () => {
  const t = performance.now();
  const { people, families } = syntheticTree(1000);
  await render(people, families, "synthetic", performance.now() - t);
});

$("fit").addEventListener("click", fit);
