// Wires the pieces together: load, lay out in a Worker, render, search, select.
import { login, logout, resume, hasStoredSession, fetchPeople, fetchFamilies, fetchEvents,
  fetchPlaces, fetchMedia, thumbUrl, fileUrl, type Person, type Family,
  type GrampsEvent } from "./api";
import { buildDot, displayName, years } from "./graph";
import { estimateYears, type Chronology, type LifeState } from "./chronology";

// Where the standard interface lives. In production Caddy serves both from one
// origin, so a bare path is right; in development Vite proxies /api to the
// Gramps container but links must name it outright. Vite substitutes
// import.meta.env.DEV at build time, so the unused branch never ships.
const GRAMPS_WEB = import.meta.env.DEV ? "http://localhost:8080" : "";
const grampsLink = (kind: "person" | "event", id: string) =>
  `${GRAMPS_WEB}/${kind}/${encodeURIComponent(id)}`;
import { indexRelations as buildKinIndex, findKin, selfTestKin, type RelationIndex } from "./relations";
import { findIssues, type Issue } from "./issues";
import { renderScene, type Scene } from "./render";
import type { ZoomTransform } from "d3-zoom";
import { syntheticTree } from "./synthetic";
import type { LayoutRequest, LayoutResponse } from "./layout.worker";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const statusEl = $("status"), metricsEl = $("metrics"), canvas = $("canvas"), panel = $("panel");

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

interface Loaded {
  people: Person[]; families: Family[]; source: string; fetchMs: number; chrono: Chronology;
}
let data: Loaded | null = null;
let scene: Scene | null = null;
let byHandle = new Map<string, Person>();
let relations = new Map<string, { parents: string[]; children: string[]; partners: string[] }>();
let kinIndex: RelationIndex | null = null;
/** Events touching each person, their own and those of families they are in. */
let lifeOf = new Map<string, GrampsEvent[]>();
let placeName = new Map<string, string>();
let mediaId = new Map<string, string>();
let mediaDesc = new Map<string, string>();
let issues: Issue[] = [];
/** When set, the next person picked is measured against this one. */
let kinAnchor: string | null = null;

// A person's life is their own events plus those of the families they belong
// to, since a marriage is recorded on the family rather than on either spouse.
/** Gramps keeps the GEDCOM wording ("29 SEP 1954"); the rest of the panel shows
 *  dates the way the profile does, so events are rendered to match. */
function eventDate(e: GrampsEvent): string {
  const [day, month, year] = e.date?.dateval ?? [];
  if (!year) return e.date?.text?.trim() ?? "";
  const pad = (n: number) => String(n).padStart(2, "0");
  if (!month) return String(year);
  return day ? `${year}-${pad(month)}-${pad(day)}` : `${year}-${pad(month)}`;
}

function indexLife(people: Person[], families: Family[], events: GrampsEvent[]) {
  const byHandleEvent = new Map(events.map((e) => [e.handle, e]));
  lifeOf = new Map(people.map((p) => [p.handle, [] as GrampsEvent[]]));
  const add = (who: string, ref: string) => {
    const e = byHandleEvent.get(ref);
    const list = lifeOf.get(who);
    if (e && list && !list.includes(e)) list.push(e);
  };
  for (const p of people) for (const r of p.event_ref_list) add(p.handle, r.ref);
  for (const f of families) {
    for (const who of [f.father_handle, f.mother_handle]) {
      if (who) for (const r of f.event_ref_list) add(who, r.ref);
    }
  }
  // Undated events sort last rather than pretending to be the earliest. A date
  // written only as a phrase ("лето 1940") carries no sort value, Gramps
  // computes none for it, but it still names a year: placing it on the first of
  // that year keeps the life story in order instead of exiling it to the end.
  const when = (e: GrampsEvent) =>
    e.date?.sortval || (e.date?.year ? Date.UTC(e.date.year, 0, 1) / 86_400_000 + 2_440_588 : 0)
    || Infinity;
  for (const list of lifeOf.values()) list.sort((a, b) => when(a) - when(b));
}

function indexRelations(people: Person[], families: Family[]) {
  kinIndex = buildKinIndex(people, families);
  issues = findIssues(people, families);
  byHandle = new Map(people.map((p) => [p.handle, p]));
  relations = new Map(people.map((p) => [p.handle, { parents: [], children: [], partners: [] }]));
  for (const f of families) {
    const parents = [f.father_handle, f.mother_handle].filter((h): h is string => !!h && byHandle.has(h));
    const kids = f.child_ref_list.map((c) => c.ref).filter((h) => byHandle.has(h));
    for (const p of parents) {
      const r = relations.get(p)!;
      r.children.push(...kids);
      r.partners.push(...parents.filter((o) => o !== p));
    }
    for (const k of kids) relations.get(k)!.parents.push(...parents);
  }
}

const ms = (n: number) => `${n.toFixed(0)} ms`;

async function render() {
  if (!data) return;
  const { people, families, source, fetchMs } = data;
  const rankdir = ($("rankdir") as HTMLSelectElement).value as "TB" | "LR";
  const step = Number(($("step") as HTMLSelectElement).value);
  const timeline = step > 0 ? { chrono: data.chrono, step } : undefined;
  statusEl.textContent = "laying out…";

  let t = performance.now();
  const dot = buildDot(people, families, rankdir, timeline);
  const buildMs = performance.now() - t;

  const res = await layout(dot);
  if (res.error || !res.graph) { statusEl.textContent = `layout failed: ${res.error}`; return; }

  t = performance.now();
  scene = renderScene(canvas, res.graph, people, showPerson, {
    rankdir, chrono: timeline ? data.chrono : undefined, onTimeChange: applyTime,
    initialCamera: keepCamera,
  });
  keepCamera = undefined;
  const drawMs = performance.now() - t;

  const [, , bbW, bbH] = res.graph.bb.split(",").map(Number);
  metricsEl.textContent = [
    `source ${source}   people ${people.length}   families ${families.length}` +
      `   nodes ${scene.nodeCount}   dom ${canvas.querySelectorAll("*").length}`,
    `geometry ${bbW.toFixed(0)}x${bbH.toFixed(0)} (${(bbW / bbH).toFixed(2)}:1 ${rankdir})   ` +
      `fetch ${ms(fetchMs)}   dot ${ms(buildMs)}   wasm ${ms(res.initMs)}   ` +
      `layout ${ms(res.layoutMs)}   draw ${ms(drawMs)}`,
  ].join("\n");
  statusEl.textContent = "";

  applyTime(nowYear);
  selectFromHash(false);

  const list = $("people") as HTMLDataListElement;
  list.replaceChildren(...people.map((p) => {
    const o = document.createElement("option");
    o.value = displayName(p);
    return o;
  }));
}

// Explorer's own address for a person, so a view can be sent to somebody.
// A hash keeps it working from any static host without server rewrites.
let applyingHash = false;

function hashFor(handle: string | null): string {
  const p = handle ? byHandle.get(handle) : null;
  return p ? `#/person/${encodeURIComponent(p.gramps_id)}` : "";
}

function selectFromHash(focus: boolean) {
  const id = decodeURIComponent((/^#\/person\/(.+)$/.exec(location.hash) ?? [])[1] ?? "");
  if (!id || !data) return;
  const hit = data.people.find((p) => p.gramps_id === id);
  if (!hit) { statusEl.textContent = `no person ${id}`; return; }
  applyingHash = true;
  showPerson(hit.handle);
  applyingHash = false;
  if (focus) scene?.focus(hit.handle);
}

window.addEventListener("hashchange", () => selectFromHash(true));

// A thumbnail is enough to recognise a photograph but not to look at one.
const viewer = $<HTMLDialogElement>("viewer");
const viewerImg = viewer.querySelector("img") as HTMLImageElement;
function openViewer(mediaHandle: string, caption: string) {
  viewerImg.src = fileUrl(mediaHandle);
  $("viewer-caption").textContent = caption;
  const id = mediaId.get(mediaHandle);
  const link = $<HTMLAnchorElement>("viewer-link");
  link.hidden = !id;
  if (id) link.href = `${GRAMPS_WEB}/media/${encodeURIComponent(id)}`;
  viewer.showModal();
}
$("viewer-close").addEventListener("click", () => viewer.close());
viewer.addEventListener("click", (e) => { if (e.target === viewer) viewer.close(); });

function showPerson(handle: string | null) {
  panel.dataset.view = "";
  if (!applyingHash) {
    const next = hashFor(handle);
    if (next !== location.hash) history.replaceState(null, "", next || location.pathname);
  }
  if (!(kinAnchor && handle && kinAnchor !== handle)) scene?.select(handle);
  if (!handle) { panel.replaceChildren(); return; }
  const p = byHandle.get(handle);
  if (!p) return;
  const rel = relations.get(handle)!;

  const frag = document.createDocumentFragment();
  const media = p.media_list[0];
  if (media) {
    const img = document.createElement("img");
    img.className = "portrait";
    img.src = thumbUrl(media.ref, 400);
    img.alt = "";
    img.onclick = () => openViewer(media.ref, displayName(p));
    frag.appendChild(img);
  }
  const h = document.createElement("h2");
  h.textContent = displayName(p);
  frag.appendChild(h);
  const sub = document.createElement("div");
  sub.className = "sub";
  sub.textContent = years(p) || "dates unknown";
  frag.appendChild(sub);

  // Birth and death are already in the heading and again in Life below, so the
  // only thing left worth its own row is the identifier.
  const dl = document.createElement("dl");
  const dt = document.createElement("dt"); dt.textContent = "ID";
  const dd = document.createElement("dd"); dd.textContent = p.gramps_id;
  dl.append(dt, dd);
  frag.appendChild(dl);

  for (const [title, handles] of [
    ["Parents", rel.parents], ["Partners", [...new Set(rel.partners)]], ["Children", rel.children],
  ] as const) {
    if (!handles.length) continue;
    const hd = document.createElement("div");
    hd.className = "sub";
    hd.textContent = title;
    const ul = document.createElement("ul");
    for (const h2 of handles) {
      const li = document.createElement("li");
      li.textContent = displayName(byHandle.get(h2)!);
      li.onclick = () => { showPerson(h2); scene?.focus(h2); };
      ul.appendChild(li);
    }
    frag.append(hd, ul);
  }

  const life = lifeOf.get(handle) ?? [];
  if (life.length) {
    const hd = document.createElement("div");
    hd.className = "sub";
    hd.textContent = "Life";
    const ul = document.createElement("ul");
    ul.className = "life";
    for (const e of life) {
      const li = document.createElement("li");
      // The event page in the standard interface carries everything this
      // summary leaves out — sources, notes, every participant.
      const head = document.createElement("a");
      head.className = "life-type";
      head.textContent = e.type;
      head.href = grampsLink("event", e.gramps_id);
      head.target = "_blank";
      head.rel = "noopener";
      li.appendChild(head);
      const when = eventDate(e);
      if (when) {
        const d = document.createElement("span");
        d.className = "life-date";
        d.textContent = when;
        li.appendChild(d);
      }
      const where = e.place ? placeName.get(e.place) : "";
      const what = e.description?.trim();
      if (where || what) {
        const detail = document.createElement("div");
        detail.className = "life-detail";
        detail.textContent = [what, where].filter(Boolean).join(" · ");
        li.appendChild(detail);
      }
      // Photographs taken at the event rather than of the person.
      if (e.media_list.length) {
        const strip = document.createElement("div");
        strip.className = "life-photos";
        for (const m of e.media_list) {
          const img = document.createElement("img");
          img.loading = "lazy";
          img.alt = "";
          img.src = thumbUrl(m.ref, 240);
          img.onclick = () => openViewer(m.ref, `${e.type}${when ? ` · ${when}` : ""}`);
          strip.appendChild(img);
        }
        li.appendChild(strip);
      }
      ul.appendChild(li);
    }
    frag.append(hd, ul);
  }

  // Photographs of the person rather than of one of their events. The portrait
  // at the top is the first of these, so the strip carries the rest.
  const gallery = p.media_list.slice(1);
  if (gallery.length) {
    const hd = document.createElement("div");
    hd.className = "sub";
    hd.textContent = "Photographs";
    const strip = document.createElement("div");
    strip.className = "life-photos";
    for (const m of gallery) {
      const caption = mediaDesc.get(m.ref) || displayName(p);
      const img = document.createElement("img");
      img.loading = "lazy";
      img.alt = "";
      img.title = caption;
      img.src = thumbUrl(m.ref, 240);
      img.onclick = () => openViewer(m.ref, caption);
      strip.appendChild(img);
    }
    frag.append(hd, strip);
  }

  // People tied to this person by a role at a shared event: godparents and the
  // like, which GEDCOM records as an association rather than as an event.
  if (p.person_ref_list?.length) {
    const hd = document.createElement("div");
    hd.className = "sub";
    hd.textContent = "Associated";
    const ul = document.createElement("ul");
    for (const ref of p.person_ref_list) {
      const other = byHandle.get(ref.ref);
      if (!other) continue;
      const li = document.createElement("li");
      li.textContent = `${displayName(other)} — ${ref.rel}`;
      li.onclick = () => { showPerson(ref.ref); scene?.focus(ref.ref); };
      ul.appendChild(li);
    }
    if (ul.childElementCount) frag.append(hd, ul);
  }

  // Relationship between two people: pick an anchor, then pick anyone else.
  const kinBox = document.createElement("div");
  kinBox.className = "kin";
  if (kinAnchor && kinAnchor !== handle && kinIndex) {
    const other = byHandle.get(kinAnchor)!;
    const kin = findKin(kinAnchor, handle, kinIndex,
      (h) => byHandle.get(h)?.profile?.sex, (h) => displayName(byHandle.get(h)!));
    const from = document.createElement("div");
    from.className = "sub";
    from.textContent = `от: ${displayName(other)}`;
    const line = document.createElement("div");
    line.className = "kin-label";
    line.textContent = kin ? kin.label : "родство не найдено";
    kinBox.append(from, line);
    if (kin) {
      const steps = document.createElement("div");
      steps.className = "sub";
      steps.textContent = kin.path.map((h) => displayName(byHandle.get(h)!)).join(" → ");
      kinBox.appendChild(steps);
      scene?.highlightPath(kin.path);
    }
    const clear = document.createElement("button");
    clear.textContent = "Clear";
    clear.onclick = () => { kinAnchor = null; showPerson(handle); };
    kinBox.appendChild(clear);
  } else {
    const btn = document.createElement("button");
    btn.textContent = kinAnchor === handle ? "Pick the other person…" : "Relate from here";
    btn.onclick = () => { kinAnchor = handle; showPerson(handle); };
    kinBox.appendChild(btn);
  }
  frag.appendChild(kinBox);

  const a = document.createElement("a");
  a.href = grampsLink("person", p.gramps_id);
  a.target = "_blank";
  a.rel = "noopener";
  a.textContent = "Open in Gramps Web →";
  frag.appendChild(a);

  panel.replaceChildren(frag);
}

async function loadTree(t: number) {
  const [people, families, events, places, media] = await Promise.all(
    [fetchPeople(), fetchFamilies(), fetchEvents(), fetchPlaces(), fetchMedia()]);
  placeName = new Map(places.map((p) => [p.handle, p.name?.value ?? ""]));
  mediaId = new Map(media.map((m) => [m.handle, m.gramps_id]));
  mediaDesc = new Map(media.map((m) => [m.handle, m.desc]));
  indexLife(people, families, events);
  indexRelations(people, families);
  data = {
    people, families, source: "Gramps Web API",
    fetchMs: performance.now() - t, chrono: estimateYears(people, families),
  };
  await render();
  $("login").hidden = true;
  $("logout").hidden = false;
}

$("login").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    statusEl.textContent = "loading…";
    const t = performance.now();
    await login(($("user") as HTMLInputElement).value, ($("pass") as HTMLInputElement).value);
    await loadTree(t);
  } catch (err) {
    statusEl.textContent = String(err);
  }
});

$("logout").addEventListener("click", () => { logout(); location.reload(); });

// Reload the tree in place. The camera and the selected person are kept, so
// checking an edit made in Gramps Web does not cost you your place.
$("refresh").addEventListener("click", async () => {
  if (!data) return;
  const selected = panel.dataset.view === "issues" ? null : location.hash;
  keepCamera = scene?.camera();
  statusEl.textContent = "refreshing…";
  try {
    await loadTree(performance.now());
    if (selected) { location.hash = selected; selectFromHash(false); }
    statusEl.textContent = "";
  } catch (err) {
    keepCamera = undefined;
    statusEl.textContent = String(err);
  }
});

// A stored session skips the password entirely; a rejected one falls back to
// the form rather than leaving the page looking broken.
if (hasStoredSession()) {
  statusEl.textContent = "resuming…";
  void (async () => {
    try {
      const t = performance.now();
      if (await resume()) await loadTree(t);
      else {
        statusEl.textContent = "session expired, sign in again";
        ($("pass") as HTMLInputElement).focus();
      }
    } catch (err) {
      statusEl.textContent = String(err);
    }
  })();
}

$("synthetic").addEventListener("click", async () => {
  const t = performance.now();
  const { people, families } = syntheticTree(1000);
  indexRelations(people, families);
  data = {
    people, families, source: "synthetic",
    fetchMs: performance.now() - t, chrono: estimateYears(people, families),
  };
  await render();
});

// The reading year is dragged on the year axis itself — the scale is already
// drawn there, and a slider would be a second copy of it.
let nowYear: number | null = null;
/** Set just before a re-render that should not move the view. */
let keepCamera: ZoomTransform | undefined;
const lifeEl = $("life");

function applyTime(year: number | null) {
  nowYear = year;
  if (!scene || !data) return;
  const chrono = data.chrono;
  scene.setTime(year, (h) => chrono.stateAt(h, year ?? 0));
  lifeEl.hidden = year === null;
  if (year === null) return;
  const count: Record<string, number> = { alive: 0, dead: 0, presumed: 0, unborn: 0, unknown: 0 };
  for (const p of data.people) count[chrono.stateAt(p.handle, year) as LifeState]++;
  // Fixed slots, so the numbers changing cannot shift the rest of the header.
  const slot = (n: number) => String(n).padStart(3, "\u2007");
  lifeEl.textContent = `${slot(count.alive)} alive ${slot(count.dead)} dead ` +
    `${slot(count.presumed)} presumed ${slot(count.unborn)} unborn`;
}

$("rankdir").addEventListener("change", render);
$("step").addEventListener("change", render);
$("issues").addEventListener("click", () => {
  if (panel.dataset.view === "issues") { panel.dataset.view = ""; panel.replaceChildren(); return; }
  panel.dataset.view = "issues";
  const frag = document.createDocumentFragment();
  // Contradictions and gaps are different things: a missing date is not an error,
  // and counting them together would bury the one link that cannot be true.
  const suspect = issues.filter((i) => i.severity !== "missing").length;
  const h = document.createElement("h2");
  h.textContent = "Data problems";
  const sum = document.createElement("div");
  sum.className = "sub";
  sum.textContent = `${suspect} to check · ${issues.length - suspect} gaps`;
  frag.append(h, sum);
  if (!issues.length) {
    const none = document.createElement("div");
    none.className = "sub";
    none.textContent = "nothing found";
    frag.appendChild(none);
  }
  let lastKind = "";
  for (const issue of issues) {
    if (issue.kind !== lastKind) {
      lastKind = issue.kind;
      const hd = document.createElement("div");
      hd.className = `sub issue-${issue.severity}`;
      hd.textContent = issue.kind;
      frag.appendChild(hd);
    }
    const li = document.createElement("div");
    li.className = "issue";
    li.textContent = issue.detail;
    li.onclick = () => {
      panel.dataset.view = "";
      showPerson(issue.people[0]);
      scene?.focus(issue.people[0]);
    };
    frag.appendChild(li);
  }
  panel.replaceChildren(frag);
});

$("fit").addEventListener("click", () => scene?.fit());
$("zoomin").addEventListener("click", () => scene?.zoomBy(1.4));
$("zoomout").addEventListener("click", () => scene?.zoomBy(1 / 1.4));

if (import.meta.env.DEV) selfTestKin();

$("search").addEventListener("change", (e) => {
  const value = (e.target as HTMLInputElement).value.trim().toLowerCase();
  if (!value || !data) return;
  const hit = data.people.find((p) => displayName(p).toLowerCase() === value)
    ?? data.people.find((p) => displayName(p).toLowerCase().includes(value));
  if (hit) { showPerson(hit.handle); scene?.focus(hit.handle); }
  else statusEl.textContent = "not found";
});
