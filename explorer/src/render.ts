// Draws the laid-out graph: edges as one SVG layer, people as HTML cards.
//
// Graphviz gives geometry; everything visible is ours, so cards can carry
// portraits and follow the page theme. Pan/zoom writes a single transform on the
// wrapper, never per-node styles, so navigation cost does not grow with the tree.
import { select } from "d3-selection";
import "d3-transition"; // gives d3 selections .transition(), used for camera moves
import { zoom, zoomIdentity, type ZoomBehavior, type ZoomTransform } from "d3-zoom";
import { thumbUrl, type Person } from "./api";
import { CARD_W, CARD_H, surname, surnameGrouper, givenName, displayName, years, personId } from "./graph";
import type { Chronology, LifeState } from "./chronology";
import type { GvGraph, GvNode } from "./layout.worker";

const SVG_NS = "http://www.w3.org/2000/svg";
// Three levels of detail. Below FAR a card is a few pixels tall, so cards become
// plain marks and surname zones take over as the way to navigate. Between FAR
// and MID the portrait still reads while the second name line does not.
const FAR = 0.3;
const MID = 0.55;
/** A surname needs at least this many people before it earns a zone label. */
const ZONE_MIN = 3;

export interface Scene {
  fit(): void;
  zoomBy(factor: number): void;
  focus(handle: string): void;
  select(handle: string | null): void;
  /** Lights the chain of people linking a pair, leaving the rest dimmed. */
  highlightPath(handles: string[]): void;
  /** Marks everyone as of a given year, or clears the marking when null. */
  setTime(year: number | null, state: (handle: string) => LifeState): void;
  /** The current camera, so a reload can put it back where it was. */
  camera(): ZoomTransform;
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
  /** Fired when the reading year is dragged on the axis, or cleared. */
  onTimeChange?: (year: number | null) => void;
  /** Restores a previous camera instead of fitting; used when refreshing data. */
  initialCamera?: ZoomTransform;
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
  world.style.setProperty("--zoom", "1");
  world.style.height = `${bbH}px`;

  // --- edges
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "edges");
  svg.setAttribute("viewBox", `0 0 ${bbW} ${bbH}`);
  svg.setAttribute("width", String(bbW));
  svg.setAttribute("height", String(bbH));
  const objects = graph.objects ?? [];
  // Directed adjacency. Edges run parent -> family -> child, so following
  // out-edges walks descendants and following in-edges walks ancestors.
  type Link = { el: SVGPathElement; to: string };
  const out = new Map<string, Link[]>();
  const inn = new Map<string, Link[]>();
  const add = (m: Map<string, Link[]>, from: string, link: Link) => {
    const list = m.get(from);
    if (list) list.push(link); else m.set(from, [link]);
  };
  for (const e of graph.edges ?? []) {
    const b = e._draw_?.find((op) => op.op === "b");
    if (!b?.points?.length) continue;
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", edgePath(b.points, bbH));
    if (e.style === "dashed") path.setAttribute("stroke-dasharray", "5 4");
    svg.appendChild(path);
    const tail = objects[e.tail]?.name ?? "", head = objects[e.head]?.name ?? "";
    add(out, tail, { el: path, to: head });
    add(inn, head, { el: path, to: tail });
  }
  world.appendChild(svg);

  // --- nodes
  const cards = new Map<string, HTMLElement>();
  const cardsByNode = new Map<string, HTMLElement>();
  // Centres in world coordinates, taken from the layout rather than from DOM
  // offsets: the cards are not in the document yet when zones are computed.
  const centre = new Map<string, { x: number; y: number }>();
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
    if (p) {
      cards.set(p.handle, el);
      cardsByNode.set(o.name, el);
      centre.set(p.handle, { x: num(o.pos, 0), y: bbH - num(o.pos, 1) });
    }
  }
  world.insertBefore(bands, svg);
  world.appendChild(nodes);

  // Surname zones: at overview scale the cards are anonymous marks, so the only
  // way to aim a zoom is to know which part of the canvas holds which family.
  interface Zone { name: string; cx: number; cy: number; x1: number; y1: number; x2: number; y2: number; n: number }
  const groups = new Map<string, Zone>();
  const groupOf = surnameGrouper(people);
  for (const p of people) {
    const c = centre.get(p.handle);
    const key = groupOf(p);
    if (!c || !key) continue;
    const { x, y } = c;
    const z = groups.get(key);
    if (!z) groups.set(key, { name: key, cx: x, cy: y, x1: x, y1: y, x2: x, y2: y, n: 1 });
    else {
      z.cx += x; z.cy += y; z.n++;
      z.x1 = Math.min(z.x1, x); z.y1 = Math.min(z.y1, y);
      z.x2 = Math.max(z.x2, x); z.y2 = Math.max(z.y2, y);
    }
  }
  // Hues spread far enough apart to tell apart, at a lightness that reads on
  // both themes. Assigned by group size so the largest families are the most
  // distinct; smaller ones wrap around and repeat, which is acceptable because
  // they sit far apart on the canvas.
  const HUES = [8, 32, 52, 86, 122, 152, 176, 200, 224, 258, 288, 320];
  const ranked = [...groups.values()].sort((a, b) => b.n - a.n);
  const groupColour = new Map<string, string>(
    ranked.map((z, i) => [z.name, `hsl(${HUES[i % HUES.length]} 52% 52%)`]),
  );
  for (const p of people) {
    const el = cards.get(p.handle);
    const colour = groupColour.get(groupOf(p));
    if (el && colour) el.style.setProperty("--group", colour);
  }

  const zones = [...groups.values()].filter((z) => z.n >= ZONE_MIN)
    .map((z) => ({ ...z, cx: z.cx / z.n, cy: z.cy / z.n }))
    .sort((a, b) => b.n - a.n);

  const zoneLayer = document.createElement("div");
  zoneLayer.className = "zones";
  const zoneEls = zones.map((z) => {
    const el = document.createElement("button");
    el.className = "zone";
    el.type = "button";
    el.textContent = `${z.name} · ${z.n}`;
    el.style.setProperty("--group", groupColour.get(z.name) ?? "var(--line)");
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      zoomToBox(z.x1 - CARD_W, z.y1 - CARD_H, z.x2 + CARD_W, z.y2 + CARD_H);
    });
    zoneLayer.appendChild(el);
    return el;
  });

  // A movable "now": the year the tree is being read at. Drawn across the
  // canvas like a band, so it reads against the same axis as the birth years.
  const nowLine = document.createElement("div");
  nowLine.className = `now ${opts.rankdir === "TB" ? "horizontal" : "vertical"}`;
  nowLine.hidden = true;
  const nowLabel = document.createElement("span");
  nowLine.appendChild(nowLabel);

  const axis = document.createElement("div");
  axis.className = `axis ${opts.rankdir === "TB" ? "left" : "top"}`;
  // The axis is the control for the reading year: the scale is already drawn
  // here, so a separate slider would be a second copy of the same thing.
  const handle = document.createElement("div");
  handle.className = "now-handle";
  handle.hidden = true;
  const handleYear = document.createElement("b");
  const handleOff = document.createElement("button");
  handleOff.type = "button";
  handleOff.textContent = "×";
  handleOff.title = "Clear the reading year";
  handle.append(handleYear, handleOff);
  const tickEls = ticks.map((t) => {
    const el = document.createElement("span");
    el.className = "tick";
    el.textContent = t.year;
    axis.appendChild(el);
    return el;
  });

  axis.appendChild(handle);
  world.appendChild(nowLine);
  container.replaceChildren(world);
  if (zones.length) container.appendChild(zoneLayer);
  if (ticks.length) container.appendChild(axis);

  // Year labels live outside the zoomed scene, so they keep their size. Ticks
  // that would collide or fall outside the viewport are hidden rather than
  // overlapping into noise.
  // Labels are placed largest-group-first and later ones yield, so the overview
  // shows the families that matter rather than a pile of overlapping text.
  function placeZones(t: ZoomTransform) {
    const on = t.k < FAR;
    zoneLayer.hidden = !on;
    if (!on) return;
    const taken: { left: number; right: number; top: number; bottom: number }[] = [];
    for (let i = 0; i < zones.length; i++) {
      const el = zoneEls[i];
      const x = zones[i].cx * t.k + t.x, y = zones[i].cy * t.k + t.y;
      el.hidden = false;
      el.style.left = `${x}px`;
      el.style.top = `${y}px`;
      // getBoundingClientRect is viewport-relative while x/y are container-
      // relative; compare like with like.
      const w = el.offsetWidth, h = el.offsetHeight;
      const r = { left: x - w / 2, right: x + w / 2, top: y - h / 2, bottom: y + h / 2 };
      if (r.right < 0 || r.left > container.clientWidth || r.bottom < 0 || r.top > container.clientHeight
        || taken.some((o) => !(r.right < o.left || r.left > o.right || r.bottom < o.top || r.top > o.bottom))) {
        el.hidden = true;
      } else taken.push(r);
    }
  }

  let nowYear: number | null = null;
  let camera: ZoomTransform = zoomIdentity;

  function placeHandle(t: ZoomTransform) {
    camera = t;
    if (nowYear === null) { handle.hidden = true; return; }
    const at = positionOfYear(nowYear);
    if (at === null) { handle.hidden = true; return; }
    const vertical = opts.rankdir === "TB";
    handle.hidden = false;
    handle.style[vertical ? "top" : "left"] = `${at * t.k + (vertical ? t.y : t.x)}px`;
  }

  // Dragging anywhere on the axis moves the year; clicking sets it.
  const yearFromPointer = (e: PointerEvent): number | null => {
    const r = container.getBoundingClientRect();
    const vertical = opts.rankdir === "TB";
    const screen = vertical ? e.clientY - r.top : e.clientX - r.left;
    const world = (screen - (vertical ? camera.y : camera.x)) / camera.k;
    return yearAtPosition(world);
  };
  axis.addEventListener("pointerdown", (e) => {
    if ((e.target as HTMLElement).tagName === "BUTTON") return;
    axis.setPointerCapture(e.pointerId);
    const y = yearFromPointer(e);
    if (y !== null) opts.onTimeChange?.(y);
  });
  axis.addEventListener("pointermove", (e) => {
    if (!axis.hasPointerCapture(e.pointerId)) return;
    const y = yearFromPointer(e);
    if (y !== null) opts.onTimeChange?.(y);
  });
  axis.addEventListener("pointerup", (e) => axis.releasePointerCapture(e.pointerId));
  handleOff.addEventListener("click", () => opts.onTimeChange?.(null));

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
      // Line widths divide by this so they stay constant on screen; see style.css.
      world.style.setProperty("--zoom", String(e.transform.k));
      world.classList.toggle("far", e.transform.k < FAR);
      world.classList.toggle("mid", e.transform.k >= FAR && e.transform.k < MID);
      placeTicks(e.transform);
      placeZones(e.transform);
      placeHandle(e.transform);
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

  const sortedTicks = ticks.map((t) => ({ year: Number(t.year), at: t.at }))
    .sort((a, b) => a.year - b.year);

  /** World position -> year, for turning a click on the axis into a year. */
  function yearAtPosition(at: number): number | null {
    const pts = sortedTicks;
    if (pts.length < 2) return null;
    let lo = pts[0], hi = pts[1];
    for (let i = 1; i < pts.length; i++) {
      if (pts[i].at >= at) { lo = pts[i - 1]; hi = pts[i]; break; }
      if (i === pts.length - 1) { lo = pts[i - 1]; hi = pts[i]; }
    }
    if (hi.at === lo.at) return lo.year;
    return Math.round(lo.year + ((at - lo.at) / (hi.at - lo.at)) * (hi.year - lo.year));
  }

  /** Interpolates between the laid-out year bands; outside them, extrapolates
   *  from the nearest pair so the marker still moves at the ends. */
  function positionOfYear(y: number): number | null {
    if (ticks.length < 2) return null;
    const pts = sortedTicks;
    let lo = pts[0], hi = pts[pts.length - 1];
    for (let i = 1; i < pts.length; i++) {
      if (pts[i].year >= y) { lo = pts[i - 1]; hi = pts[i]; break; }
    }
    if (y <= pts[0].year) { lo = pts[0]; hi = pts[1]; }
    if (y >= pts[pts.length - 1].year) { lo = pts[pts.length - 2]; hi = pts[pts.length - 1]; }
    if (hi.year === lo.year) return lo.at;
    return lo.at + ((y - lo.year) / (hi.year - lo.year)) * (hi.at - lo.at);
  }

  function zoomToBox(x1: number, y1: number, x2: number, y2: number) {
    const k = Math.min(
      container.clientWidth / Math.max(x2 - x1, 1),
      container.clientHeight / Math.max(y2 - y1, 1),
      1.2,
    ) * 0.9;
    apply(zoomIdentity
      .translate(container.clientWidth / 2 - ((x1 + x2) / 2) * k,
                 container.clientHeight / 2 - ((y1 + y2) / 2) * k)
      .scale(k));
  }

  function fitTransform(): ZoomTransform {
    const k = Math.min(container.clientWidth / bbW, container.clientHeight / bbH) * 0.92;
    return zoomIdentity
      .translate((container.clientWidth - bbW * k) / 2, (container.clientHeight - bbH * k) / 2)
      .scale(k);
  }

  let selected: HTMLElement | null = null;
  const lit: Element[] = [];

  function clearHighlight() {
    selected?.classList.remove("selected");
    selected = null;
    for (const el of lit) {
      el.classList.remove("lit", "up", "down", "side");
      (el as HTMLElement).style.removeProperty("opacity");
    }
    lit.length = 0;
    world.classList.remove("focus");
  }
  const mark = (el: Element, kind: "up" | "down" | "side", opacity: number) => {
    el.classList.add("lit", kind);
    (el as HTMLElement).style.opacity = String(opacity);
    lit.push(el);
  };
  /** The edges joining two people through the family that connects them. */
  function linkEdges(x: string, y: string): SVGPathElement[] {
    for (const [from, to] of [[x, y], [y, x]] as const) {
      for (const { el, to: family } of out.get(from) ?? []) {
        for (const { el: second, to: end } of out.get(family) ?? []) {
          if (end === to) return [el, second];
        }
      }
    }
    // partners: both point into the same family
    for (const { el, to: family } of out.get(x) ?? []) {
      for (const { el: second, to: end } of inn.get(family) ?? []) {
        if (end === y) return [el, second];
      }
    }
    return [];
  }
  container.addEventListener("click", (e) => {
    const card = (e.target as HTMLElement).closest<HTMLElement>(".card");
    onSelect(card?.dataset.handle ?? null);
  });

  const scene: Scene = {
    nodeCount: (graph.objects ?? []).length,
    fit: () => apply(fitTransform()),
    camera: () => current,
    zoomBy: (factor) => sel.transition().duration(200).call(behavior.scaleBy as never, factor),
    focus(handle) {
      const c = centre.get(handle);
      if (!c) return;
      const k = Math.max(current.k, 0.9);
      apply(zoomIdentity
        .translate(container.clientWidth / 2 - c.x * k, container.clientHeight / 2 - c.y * k)
        .scale(k));
    },
    highlightPath(handles) {
      clearHighlight();
      if (handles.length < 2) return;
      world.classList.add("focus");
      for (const h of handles) {
        const card = cardsByNode.get(personId(h));
        if (card) mark(card, "down", 1);
      }
      for (let i = 1; i < handles.length; i++) {
        for (const el of linkEdges(personId(handles[i - 1]), personId(handles[i]))) {
          mark(el, "down", 1);
        }
      }
      selected = cards.get(handles[0]) ?? null;
      selected?.classList.add("selected");
    },

    setTime(year, state) {
      for (const [handle, el] of cards) {
        el.classList.remove("unborn", "alive", "dead", "presumed");
        if (year !== null) el.classList.add(state(handle));
      }
      world.classList.toggle("timed", year !== null);
      nowYear = year;
      handleYear.textContent = year === null ? "" : String(year);
      placeHandle(camera);
      if (year === null) { nowLine.hidden = true; return; }
      const at = positionOfYear(year);
      nowLine.hidden = at === null;
      if (at === null) return;
      nowLabel.textContent = String(year);
      if (opts.rankdir === "TB") { nowLine.style.top = `${at}px`; nowLine.style.width = `${bbW}px`; }
      else { nowLine.style.left = `${at}px`; nowLine.style.height = `${bbH}px`; }
    },

    select(handle) {
      clearHighlight();
      selected = handle ? cards.get(handle) ?? null : null;
      world.classList.toggle("focus", !!selected);
      if (!selected || !handle) return;
      selected.classList.add("selected");

      // Blood relatives, not just the direct line. Descendants are the
      // out-walk, ancestors the in-walk, and everyone else who shares blood is
      // a descendant of some ancestor — which covers siblings, half-siblings,
      // nephews, aunts and cousins under one rule instead of a special case per
      // kind of relative.
      //
      // Direct lines fade slowly so a long line stays readable. Collateral kin
      // fade faster and to a lower floor: for the youngest people in a tree
      // almost everyone is a distant cousin, and without that falloff the
      // highlight would cover four fifths of the canvas evenly.
      // Hops count graph edges, and a generation is two of them (person ->
      // family -> person), so the falloff is per edge and gentle: a sibling is
      // four hops away and must still look like close family.
      const directFade = (hop: number) => Math.max(0.75, 1 - hop * 0.03);
      const sideFade = (hop: number) => Math.max(0.4, 1 - hop * 0.045);

      // Recorded alongside the styling so a development-only check can verify
      // that the highlight is a connected subgraph: every bug this traversal has
      // had was a node lit while the edge reaching it stayed dark.
      const litNodes = new Set<string>([personId(handle)]);
      const litEdges: [string, string][] = [];

      const kindOf = new Map<string, "up" | "down" | "side">();
      // An edge can be reached by more than one walk. Styling it twice leaves
      // both class names on the element and the later CSS rule wins, which
      // painted ancestor lines in the collateral colour.
      const styled = new Set<Element>();
      const light = (el: Element, kind: "up" | "down" | "side", hop: number) =>
        mark(el, kind, kind === "side" ? sideFade(hop) : directFade(hop));
      const lightNode = (name: string, kind: "up" | "down" | "side", hop: number) => {
        litNodes.add(name);
        const card = cardsByNode.get(name);
        if (card) light(card, kind, hop);
      };
      const lightEdge = (el: SVGPathElement, a: string, b: string,
                         kind: "up" | "down" | "side", hop: number) => {
        litEdges.push([a, b]);          // recorded for the connectivity check
        if (styled.has(el)) return;     // first walk to arrive decides the look
        styled.add(el);
        light(el, kind, hop);
      };

      const me = personId(handle);
      /** Breadth-first over one direction, returning what it reached and when. */
      const walk = (
        edges: Map<string, Link[]>,
        kind: "up" | "down" | "side",
        from: string,
        startHop = 0,
        skip: (name: string) => boolean = () => false,
      ) => {
        const reached = new Map<string, number>([[from, startHop]]);
        let frontier = [from];
        for (let hop = startHop; frontier.length && hop < 128; hop++) {
          const next: string[] = [];
          for (const name of frontier) {
            for (const { el, to } of edges.get(name) ?? []) {
              if (skip(to)) continue;
              lightEdge(el, name, to, kind, hop);
              if (reached.has(to)) continue;
              reached.set(to, hop + 1);
              next.push(to);
              if (!kindOf.has(to)) { kindOf.set(to, kind); lightNode(to, kind, hop); }
            }
          }
          frontier = next;
        }
        return reached;
      };

      kindOf.set(me, "down");
      walk(out, "down", me);
      const ancestors = walk(inn, "up", me);

      // Partners share a family but sit on an in-edge of it, so neither walk
      // reaches them; they are kin by marriage, shown as part of the near family.
      for (const { to: family } of out.get(me) ?? []) {
        for (const { el, to } of inn.get(family) ?? []) {
          if (to === me) continue;
          lightEdge(el, to, family, "down", 0);
          if (!kindOf.has(to)) { kindOf.set(to, "down"); lightNode(to, "down", 0); }
        }
      }

      // Everyone descending from an ancestor: siblings and their lines, aunts,
      // uncles and cousins all fall out of this. Nearest ancestors first, so the
      // closest route to a relative is the one that sets their strength.
      for (const [ancestor, upHops] of [...ancestors].sort((a, b) => a[1] - b[1])) {
        if (ancestor === me) continue;
        walk(out, "side", ancestor, upHops, (to) => to === me);
      }

      if (import.meta.env.DEV) assertConnected(handle, litNodes, litEdges);
    },
  };

  // Fit immediately, then again on the next frame: the caller writes the metrics
  // line after this returns, which changes the container height. Recomputing once
  // the layout has settled avoids fitting against a stale viewport.
  const start = opts.initialCamera ?? fitTransform();
  sel.call(behavior.transform as never, start);
  // Refit on the next frame only when fitting: a restored camera is exact and
  // must not be overwritten by a fit computed against a stale viewport.
  if (!opts.initialCamera) {
    requestAnimationFrame(() => sel.call(behavior.transform as never, fitTransform()));
  }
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

/** Every highlighted node must be reachable from the selection through
 *  highlighted edges only. A node lit while the edge leading to it stays dark
 *  looks like a floating card attached to nothing. */
function assertConnected(
  handle: string,
  nodes: Set<string>,
  edges: [string, string][],
): void {
  const adj = new Map<string, string[]>();
  for (const [a, b] of edges) {
    (adj.get(a) ?? adj.set(a, []).get(a)!).push(b);
    (adj.get(b) ?? adj.set(b, []).get(b)!).push(a);
  }
  const seen = new Set([personId(handle)]);
  const queue = [personId(handle)];
  while (queue.length) {
    for (const next of adj.get(queue.pop()!) ?? []) {
      if (!seen.has(next)) { seen.add(next); queue.push(next); }
    }
  }
  const orphans = [...nodes].filter((n) => !seen.has(n));
  if (orphans.length) {
    console.error("highlight is disconnected; lit but unreachable:", orphans);
  }
}
