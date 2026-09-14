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
import type { Chronology } from "./chronology";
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

export interface SceneOptions {
  rankdir: "TB" | "LR";
  chrono?: Chronology;
}

export function renderScene(
  container: HTMLElement,
  graph: GvGraph,
  people: Person[],
  onSelect: (handle: string | null) => void,
  opts: SceneOptions,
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
  const objects = graph.objects ?? [];
  // name -> edges touching it, so a selected person can light up the families
  // they belong to. Edges reference objects by index.
  const incident = new Map<string, { el: SVGPathElement; ends: [string, string] }[]>();
  const touch = (name: string, rec: { el: SVGPathElement; ends: [string, string] }) => {
    const list = incident.get(name);
    if (list) list.push(rec); else incident.set(name, [rec]);
  };
  for (const e of graph.edges ?? []) {
    const b = e._draw_?.find((op) => op.op === "b");
    if (!b?.points?.length) continue;
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", edgePath(b.points, bbH));
    if (e.style === "dashed") path.setAttribute("stroke-dasharray", "5 4");
    svg.appendChild(path);
    const ends: [string, string] = [objects[e.tail]?.name ?? "", objects[e.head]?.name ?? ""];
    const rec = { el: path, ends };
    touch(ends[0], rec);
    touch(ends[1], rec);
  }
  world.appendChild(svg);

  // --- nodes
  const cards = new Map<string, HTMLElement>();
  const cardsByNode = new Map<string, HTMLElement>();
  const nodes = document.createElement("div");
  nodes.className = "nodes";
  const bands = document.createElement("div");
  bands.className = "bands";
  const ticks: { year: string; at: number }[] = [];
  for (const o of graph.objects ?? []) {
    if (o.name.startsWith("year:")) {
      bands.appendChild(makeBand(o, bbW, bbH, opts.rankdir));
      ticks.push({
        year: o.name.slice("year:".length),
        at: opts.rankdir === "TB" ? bbH - num(o.pos, 1) : num(o.pos, 0),
      });
      continue;
    }
    const el = makeNode(o, byId, bbH, opts.chrono);
    if (!el) continue;
    nodes.appendChild(el);
    const p = byId.get(o.name);
    if (p) { cards.set(p.handle, el); cardsByNode.set(o.name, el); }
  }
  world.insertBefore(bands, svg);
  world.appendChild(nodes);

  const axis = document.createElement("div");
  axis.className = `axis ${opts.rankdir === "TB" ? "left" : "top"}`;
  const tickEls = ticks.map((t) => {
    const el = document.createElement("span");
    el.className = "tick";
    el.textContent = t.year;
    axis.appendChild(el);
    return el;
  });

  container.replaceChildren(world);
  if (ticks.length) container.appendChild(axis);

  // Year labels live outside the zoomed scene, so they keep their size. Ticks
  // that would collide or fall outside the viewport are hidden rather than
  // overlapping into noise.
  const MIN_GAP = 16;
  function placeTicks(t: ZoomTransform) {
    const vertical = opts.rankdir === "TB";
    const extent = vertical ? container.clientHeight : container.clientWidth;
    let last = -Infinity;
    for (let i = 0; i < ticks.length; i++) {
      const at = ticks[i].at * t.k + (vertical ? t.y : t.x);
      const visible = at > 4 && at < extent - 4 && at - last >= MIN_GAP;
      tickEls[i].hidden = !visible;
      if (visible) {
        last = at;
        tickEls[i].style[vertical ? "top" : "left"] = `${at}px`;
      }
    }
  }

  // --- camera
  let current: ZoomTransform = zoomIdentity;
  const behavior: ZoomBehavior<HTMLElement, unknown> = zoom<HTMLElement, unknown>()
    .scaleExtent([0.02, 3])
    .on("zoom", (e) => {
      current = e.transform;
      world.style.transform = `translate(${e.transform.x}px,${e.transform.y}px) scale(${e.transform.k})`;
      world.classList.toggle("far", e.transform.k < DETAIL_THRESHOLD);
      placeTicks(e.transform);
    });
  const sel = select(container);
  sel.call(behavior as never);
  sel.on("dblclick.zoom", null);

  // d3-zoom maps the wheel to zoom, which makes a trackpad two-finger swipe zoom
  // when the user means to pan. Follow the convention maps and design tools use:
  // wheel and trackpad swipe pan, ctrl/⌘ + wheel (and pinch, which arrives as
  // ctrlKey) zooms around the pointer.
  sel.on("wheel.zoom", null);
  container.addEventListener(
    "wheel",
    (e: WheelEvent) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        const r = container.getBoundingClientRect();
        behavior.scaleBy(
          sel as never,
          Math.pow(2, -e.deltaY * 0.01),
          [e.clientX - r.left, e.clientY - r.top],
        );
      } else {
        // translateBy works in world units, so undo the current scale
        behavior.translateBy(sel as never, -e.deltaX / current.k, -e.deltaY / current.k);
      }
    },
    { passive: false },
  );

  const apply = (t: ZoomTransform) => sel.transition().duration(350).call(behavior.transform as never, t);

  function fitTransform(): ZoomTransform {
    const k = Math.min(container.clientWidth / bbW, container.clientHeight / bbH) * 0.92;
    return zoomIdentity
      .translate((container.clientWidth - bbW * k) / 2, (container.clientHeight - bbH * k) / 2)
      .scale(k);
  }

  let selected: HTMLElement | null = null;
  const lit: Element[] = [];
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
      for (const el of lit) el.classList.remove("lit");
      lit.length = 0;

      selected = handle ? cards.get(handle) ?? null : null;
      world.classList.toggle("focus", !!selected);
      if (!selected || !handle) return;
      selected.classList.add("selected");

      // One hop reaches the family junctions this person belongs to; the second
      // reaches the partners, parents and children hanging off them.
      const light = (el: Element) => { el.classList.add("lit"); lit.push(el); };
      const seen = new Set<string>([personId(handle)]);
      const queue = [personId(handle)];
      for (let hop = 0; hop < 2 && queue.length; hop++) {
        for (const name of queue.splice(0)) {
          for (const { el, ends } of incident.get(name) ?? []) {
            light(el);
            for (const other of ends) {
              if (seen.has(other)) continue;
              seen.add(other);
              queue.push(other);
              const card = cardsByNode.get(other);
              if (card) light(card);
            }
          }
        }
      }
    },
  };

  // Fit immediately, then again on the next frame: the caller writes the metrics
  // line after this returns, which changes the container height. Recomputing once
  // the layout has settled avoids fitting against a stale viewport.
  sel.call(behavior.transform as never, fitTransform());
  requestAnimationFrame(() => sel.call(behavior.transform as never, fitTransform()));
  return scene;
}

// A timeline interval: a rule across the whole canvas with the year at its edge.
// Without it the vertical position carries meaning nobody can read.
function makeBand(o: GvNode, bbW: number, bbH: number, rankdir: "TB" | "LR"): HTMLElement {
  const el = document.createElement("div");
  el.className = `band ${rankdir === "TB" ? "horizontal" : "vertical"}`;
  const x = num(o.pos, 0);
  const y = bbH - num(o.pos, 1);
  if (rankdir === "TB") {
    el.style.top = `${y}px`;
    el.style.width = `${bbW}px`;
  } else {
    el.style.left = `${x}px`;
    el.style.height = `${bbH}px`;
  }
  return el;
}

function makeNode(
  o: GvNode,
  byId: Map<string, Person>,
  flipY: number,
  chrono?: Chronology,
): HTMLElement | null {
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
  const estimated = chrono?.source.get(person.handle) === "estimated";
  // Someone with no recorded death, born recently enough to plausibly be alive.
  const deceased = !!person.profile?.death?.date
    || (chrono?.year.get(person.handle) ?? 0) < new Date().getFullYear() - 110;
  el.className = `card sex-${person.profile?.sex ?? "U"}` +
    (estimated ? " estimated" : "") + (deceased ? " deceased" : " living");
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
  const real = years(person);
  const guess = chrono?.year.get(person.handle);
  // "≈" so an inferred year is never mistaken for a recorded one.
  const y2 = real || (estimated && guess !== undefined ? `≈ ${guess}` : "");
  if (y2) {
    const d = document.createElement("div");
    d.className = estimated && !real ? "years guess" : "years";
    d.textContent = y2;
    text.appendChild(d);
  }
  el.appendChild(text);
  el.title = [displayName(person), y2, estimated && !real ? "(estimated year)" : ""]
    .filter(Boolean).join("  ");
  return el;
}
