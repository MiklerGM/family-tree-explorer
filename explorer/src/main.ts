// Wires the pieces together: load, lay out in a Worker, render, search, select.
import { login, logout, resume, hasStoredSession, fetchPeople, fetchFamilies, thumbUrl,
  type Person, type Family } from "./api";
import { buildDot, displayName, years } from "./graph";
import { estimateYears, type Chronology, type LifeState } from "./chronology";
import { indexRelations as buildKinIndex, findKin, selfTestKin, type RelationIndex } from "./relations";
import { findIssues, type Issue } from "./issues";
import { renderScene, type Scene } from "./render";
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
let issues: Issue[] = [];
/** When set, the next person picked is measured against this one. */
let kinAnchor: string | null = null;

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
  scene = renderScene(canvas, res.graph, people, showPerson,
    { rankdir, chrono: timeline ? data.chrono : undefined });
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

  resetTimeRange();
  applyTime();

  const list = $("people") as HTMLDataListElement;
  list.replaceChildren(...people.map((p) => {
    const o = document.createElement("option");
    o.value = displayName(p);
    return o;
  }));
}

function showPerson(handle: string | null) {
  panel.dataset.view = "";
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
    frag.appendChild(img);
  }
  const h = document.createElement("h2");
  h.textContent = displayName(p);
  frag.appendChild(h);
  const sub = document.createElement("div");
  sub.className = "sub";
  sub.textContent = years(p) || "dates unknown";
  frag.appendChild(sub);

  const dl = document.createElement("dl");
  for (const [k, v] of [
    ["Born", p.profile?.birth?.date],
    ["Died", p.profile?.death?.date],
    ["ID", p.gramps_id],
  ] as const) {
    if (!v) continue;
    const dt = document.createElement("dt"); dt.textContent = k;
    const dd = document.createElement("dd"); dd.textContent = v;
    dl.append(dt, dd);
  }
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
  a.href = `http://localhost:8080/person/${encodeURIComponent(p.gramps_id)}`;
  a.target = "_blank";
  a.rel = "noopener";
  a.textContent = "Open in Gramps Web →";
  frag.appendChild(a);

  panel.replaceChildren(frag);
}

async function loadTree(t: number) {
  const [people, families] = await Promise.all([fetchPeople(), fetchFamilies()]);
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

// A stored session skips the password entirely; a rejected one falls back to
// the form rather than leaving the page looking broken.
if (hasStoredSession()) {
  statusEl.textContent = "resuming…";
  void (async () => {
    try {
      const t = performance.now();
      if (await resume()) await loadTree(t);
      else statusEl.textContent = "session expired, sign in again";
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

// A movable "now". Everyone stays on the canvas; only the marking changes.
const nowOn = $("nowon") as HTMLInputElement;
const nowSlider = $("now") as HTMLInputElement;

function applyTime() {
  if (!scene || !data) return;
  const on = nowOn.checked;
  nowSlider.disabled = !on;
  const year = Number(nowSlider.value);
  $("nowyear").textContent = on ? String(year) : "—";
  const chrono = data.chrono;
  scene.setTime(on ? year : null, (h) => chrono.stateAt(h, year));
  if (!on) { statusEl.textContent = ""; return; }
  const count: Record<string, number> = { alive: 0, dead: 0, presumed: 0, unborn: 0, unknown: 0 };
  for (const p of data.people) {
    const s: LifeState = chrono.stateAt(p.handle, year);
    count[s]++;
  }
  statusEl.textContent = `${count.alive} alive · ${count.dead} dead · ` +
    `${count.presumed} presumed · ${count.unborn} unborn`;
}

function resetTimeRange() {
  if (!data) return;
  const years = [...data.chrono.year.values()];
  if (!years.length) return;
  const min = Math.min(...years), max = Math.max(Math.max(...years), new Date().getFullYear());
  nowSlider.min = String(min);
  nowSlider.max = String(max);
  if (!nowSlider.value || Number(nowSlider.value) < min || Number(nowSlider.value) > max) {
    nowSlider.value = String(max);
  }
}

nowOn.addEventListener("change", applyTime);
nowSlider.addEventListener("input", applyTime);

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
