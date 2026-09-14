// Draws the laid-out graph: edges as one SVG layer, people as HTML cards.
//
// Graphviz gives geometry; everything visible is ours, so cards can carry
// portraits and follow the page theme. Pan/zoom writes a single transform on the
// wrapper, never per-node styles, so navigation cost does not grow with the tree.
import { select } from "d3-selection";
import "d3-transition"; // gives d3 selections .transition(), used for camera moves
import { zoom, zoomIdentity, type ZoomBehavior, type ZoomTransform } from "d3-zoom";
import { thumbUrl, type Person } from "./api";
import { CARD_W, CARD_H, surname, givenName, displayName, years, personId } from "./graph";
import type { GvGraph, GvNode } from "./layout.worker";

const SVG_NS = "http://www.w3.org/2000/svg";
// Below this scale a card is a few pixels tall: drop photos and text and draw
// plain marks instead, so zooming out stays cheap and legible.
const DETAIL_THRESHOLD = 0.45;

export interface Scene {
  fit(): void;
  zoomBy(factor: number): void;
  focus(handle: string): void;
  select(handle: string | null): void;
  readonly nodeCount: number;
}

const num = (s: string | undefined, i: number) => Number((s ?? "0,0").split(",")[i]);

function edgePath(points: [number, number][], flipY: number): string {
  const pt = (p: [number, number]) => `${p[0]},${flipY - p[1]}`;
  let d = `M${pt(points[0])}`;
  for (let i = 1; i + 2 < points.length; i += 3) {
    d += `C${pt(points[i])} ${pt(points[i + 1])} ${pt(points[i + 2])}`;
  }
  return d;
}

export function renderScene(
  container: HTMLElement,
  graph: GvGraph,
  people: Person[],
  onSelect: (handle: string | null) => void,
): Scene {
  const [, , bbW, bbH] = graph.bb.split(",").map(Number);
  const byId = new Map(people.map((p) => [personId(p.handle), p]));

  const world = document.createElement("div");
  world.className = "world";
  world.style.width = `${bbW}px`;
  world.style.height = `${bbH}px`;

  // --- edges
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "edges");
  svg.setAttribute("viewBox", `0 0 ${bbW} ${bbH}`);
  svg.setAttribute("width", String(bbW));
  svg.setAttribute("height", String(bbH));
  for (const e of graph.edges ?? []) {
    const b = e._draw_?.find((op) => op.op === "b");
    if (!b?.points?.length) continue;
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", edgePath(b.points, bbH));
    if (e.style === "dashed") path.setAttribute("stroke-dasharray", "5 4");
    svg.appendChild(path);
  }
  world.appendChild(svg);

  // --- nodes
  const cards = new Map<string, HTMLElement>();
  const nodes = document.createElement("div");
  nodes.className = "nodes";
  for (const o of graph.objects ?? []) {
    const el = makeNode(o, byId, bbH);
    if (!el) continue;
    nodes.appendChild(el);
    const p = byId.get(o.name);
    if (p) cards.set(p.handle, el);
  }
  world.appendChild(nodes);

  container.replaceChildren(world);

  // --- camera
  let current: ZoomTransform = zoomIdentity;
  const behavior: ZoomBehavior<HTMLElement, unknown> = zoom<HTMLElement, unknown>()
    .scaleExtent([0.02, 3])
    .on("zoom", (e) => {
      current = e.transform;
      world.style.transform = `translate(${e.transform.x}px,${e.transform.y}px) scale(${e.transform.k})`;
      world.classList.toggle("far", e.transform.k < DETAIL_THRESHOLD);
    });
  const sel = select(container);
  sel.call(behavior as never);
  sel.on("dblclick.zoom", null);

  const apply = (t: ZoomTransform) => sel.transition().duration(350).call(behavior.transform as never, t);

  function fitTransform(): ZoomTransform {
    const k = Math.min(container.clientWidth / bbW, container.clientHeight / bbH) * 0.92;
    return zoomIdentity
      .translate((container.clientWidth - bbW * k) / 2, (container.clientHeight - bbH * k) / 2)
      .scale(k);
  }

  let selected: HTMLElement | null = null;
  container.addEventListener("click", (e) => {
    const card = (e.target as HTMLElement).closest<HTMLElement>(".card");
    onSelect(card?.dataset.handle ?? null);
  });

  const scene: Scene = {
    nodeCount: (graph.objects ?? []).length,
    fit: () => apply(fitTransform()),
    zoomBy: (factor) => sel.transition().duration(200).call(behavior.scaleBy as never, factor),
    focus(handle) {
      const el = cards.get(handle);
      if (!el) return;
      const k = Math.max(current.k, 0.9);
      const cx = el.offsetLeft + CARD_W / 2;
      const cy = el.offsetTop + CARD_H / 2;
      apply(zoomIdentity
        .translate(container.clientWidth / 2 - cx * k, container.clientHeight / 2 - cy * k)
        .scale(k));
    },
    select(handle) {
      selected?.classList.remove("selected");
      selected = handle ? cards.get(handle) ?? null : null;
      selected?.classList.add("selected");
    },
  };

  // Fit immediately, then again on the next frame: the caller writes the metrics
  // line after this returns, which changes the container height. Recomputing once
  // the layout has settled avoids fitting against a stale viewport.
  sel.call(behavior.transform as never, fitTransform());
  requestAnimationFrame(() => sel.call(behavior.transform as never, fitTransform()));
  return scene;
}

function makeNode(o: GvNode, byId: Map<string, Person>, flipY: number): HTMLElement | null {
  if (!o.pos) return null;
  const x = num(o.pos, 0);
  const y = flipY - num(o.pos, 1);
  const person = byId.get(o.name);

  if (!person) {
    // family junction
    const dot = document.createElement("div");
    dot.className = "junction";
    dot.style.left = `${x}px`;
    dot.style.top = `${y}px`;
    return dot;
  }

  const el = document.createElement("div");
  el.className = `card sex-${person.profile?.sex ?? "U"}`;
  el.dataset.handle = person.handle;
  el.style.left = `${x - CARD_W / 2}px`;
  el.style.top = `${y - CARD_H / 2}px`;

  const media = person.media_list[0];
  const avatar = document.createElement(media ? "img" : "div");
  avatar.className = "avatar";
  if (media) {
    const img = avatar as HTMLImageElement;
    img.loading = "lazy";
    img.decoding = "async";
    img.alt = "";
    img.src = thumbUrl(media.ref, 96);
  }
  el.appendChild(avatar);

  const text = document.createElement("div");
  text.className = "text";
  const last = surname(person), first = givenName(person);
  const line1 = document.createElement("div");
  line1.className = "surname";
  line1.textContent = last || displayName(person);
  text.appendChild(line1);
  if (last && first) {
    const line2 = document.createElement("div");
    line2.className = "given";
    line2.textContent = first;
    text.appendChild(line2);
  }
  const y2 = years(person);
  if (y2) {
    const d = document.createElement("div");
    d.className = "years";
    d.textContent = y2;
    text.appendChild(d);
  }
  el.appendChild(text);
  el.title = [displayName(person), y2].filter(Boolean).join("  ");
  return el;
}
