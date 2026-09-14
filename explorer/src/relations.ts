// Naming the relationship between two people.
//
// Two people are related by blood when they share an ancestor. Let `a` be the
// number of generations from the first up to that ancestor and `b` the number
// down to the second; every blood term in Russian is a function of those two.
// Terms that have no settled name are described structurally rather than
// invented.
import type { Person, Family } from "./api";

export interface Kin {
  /** Handles from one person to the other, through the connecting people. */
  path: string[];
  label: string;
  /** Closest common ancestor, absent when the link runs through marriage. */
  via?: string;
  byMarriage: boolean;
}

export interface RelationIndex {
  parents: Map<string, string[]>;
  children: Map<string, string[]>;
  partners: Map<string, string[]>;
}

export function indexRelations(people: Person[], families: Family[]): RelationIndex {
  const parents = new Map<string, string[]>();
  const children = new Map<string, string[]>();
  const partners = new Map<string, string[]>();
  const known = new Set(people.map((p) => p.handle));
  const push = (m: Map<string, string[]>, k: string, v: string[]) => {
    if (!v.length) return;
    const cur = m.get(k);
    if (cur) cur.push(...v); else m.set(k, [...v]);
  };
  for (const f of families) {
    const par = [f.father_handle, f.mother_handle].filter((h): h is string => !!h && known.has(h));
    const kids = f.child_ref_list.map((c) => c.ref).filter((h) => known.has(h));
    for (const p of par) {
      push(children, p, kids);
      push(partners, p, par.filter((o) => o !== p));
    }
    for (const k of kids) push(parents, k, par);
  }
  return { parents, children, partners };
}

/** Every ancestor of `start`, with the number of generations up to each. */
function ancestors(start: string, idx: RelationIndex): Map<string, number> {
  const depth = new Map<string, number>([[start, 0]]);
  let frontier = [start];
  for (let d = 1; frontier.length && d < 64; d++) {
    const next: string[] = [];
    for (const h of frontier) {
      for (const p of idx.parents.get(h) ?? []) {
        if (depth.has(p)) continue;
        depth.set(p, d);
        next.push(p);
      }
    }
    frontier = next;
  }
  return depth;
}

/** Shortest chain of people between two handles, through parents and partners. */
function shortestPath(from: string, to: string, idx: RelationIndex): string[] {
  const prev = new Map<string, string | null>([[from, null]]);
  const queue = [from];
  for (let i = 0; i < queue.length; i++) {
    const cur = queue[i];
    if (cur === to) break;
    const step = [
      ...(idx.parents.get(cur) ?? []),
      ...(idx.children.get(cur) ?? []),
      ...(idx.partners.get(cur) ?? []),
    ];
    for (const n of step) {
      if (prev.has(n)) continue;
      prev.set(n, cur);
      queue.push(n);
    }
  }
  if (!prev.has(to)) return [];
  const out: string[] = [];
  for (let at: string | null = to; at; at = prev.get(at) ?? null) out.unshift(at);
  return out;
}

const PRA = (n: number) => "пра".repeat(Math.max(0, n));

/** Russian counts take three forms: 1 шаг, 2–4 шага, 5+ шагов. */
function plural(n: number): string {
  const ten = n % 10, hundred = n % 100;
  const word = hundred >= 11 && hundred <= 14 ? "шагов"
    : ten === 1 ? "шаг" : ten >= 2 && ten <= 4 ? "шага" : "шагов";
  return `${n} ${word}`;
}
const COUSIN = ["", "двоюродн", "троюродн", "четвероюродн", "пятиюродн", "шестиюродн"];
const f = (male: string, female: string, sex?: string) => (sex === "F" ? female : male);

/** Describes the second person from the first person's point of view. */
export function describeKin(a: number, b: number, sexB?: string): string | null {
  if (a === 0 && b === 0) return "тот же человек";
  if (a === 0) {
    if (b === 1) return f("сын", "дочь", sexB);
    return PRA(b - 2) + f("внук", "внучка", sexB);
  }
  if (b === 0) {
    if (a === 1) return f("отец", "мать", sexB);
    return PRA(a - 2) + f("дед", "бабушка", sexB);
  }
  if (a === 1 && b === 1) return f("брат", "сестра", sexB);
  if (a === 1) {
    // descendant of a sibling
    if (b === 2) return f("племянник", "племянница", sexB);
    return PRA(b - 3) + "внучат" + f("ый племянник", "ая племянница", sexB);
  }
  if (b === 1) {
    // sibling of an ancestor
    if (a === 2) return f("дядя", "тётя", sexB);
    return PRA(a - 3) + f("двоюродный дед", "двоюродная бабушка", sexB);
  }
  const degree = Math.min(a, b) - 1;
  const removed = Math.abs(a - b);
  const word = COUSIN[degree];
  if (!word) return null; // beyond the terms that have settled names
  if (removed === 0) return word + f("ый брат", "ая сестра", sexB);
  if (removed === 1) {
    return a > b
      ? word + f("ый дядя", "ая тётя", sexB)
      : word + f("ый племянник", "ая племянница", sexB);
  }
  return null;
}

export function findKin(
  from: string,
  to: string,
  idx: RelationIndex,
  sexOf: (h: string) => string | undefined,
  nameOf: (h: string) => string,
): Kin | null {
  if (from === to) return null;
  const up = ancestors(from, idx);
  const down = ancestors(to, idx);

  let via: string | undefined;
  let best = Infinity;
  let pair: [number, number] = [0, 0];
  for (const [h, a] of up) {
    const b = down.get(h);
    if (b === undefined) continue;
    if (a + b < best) { best = a + b; via = h; pair = [a, b]; }
  }

  const path = shortestPath(from, to, idx);
  if (!path.length) return null;

  if (via !== undefined) {
    const label = describeKin(pair[0], pair[1], sexOf(to))
      ?? `общий предок ${nameOf(via)}: ${pair[0]} поколений вверх, ${pair[1]} вниз`;
    return { path, label, via, byMarriage: false };
  }
  // No shared ancestor: the two are linked only through one or more marriages.
  return { path, label: `родство через брак, ${plural(path.length - 1)}`, byMarriage: true };
}

/** Runs in development only; reports through the console, which `npm run check` fails on. */
export function selfTestKin(): void {
  const cases: [number, number, string | undefined, string][] = [
    [1, 1, "M", "брат"],
    [1, 1, "F", "сестра"],
    [0, 1, "F", "дочь"],
    [1, 0, "M", "отец"],
    [0, 2, "M", "внук"],
    [2, 0, "F", "бабушка"],
    [0, 3, "M", "правнук"],
    [0, 4, "M", "праправнук"],
    [3, 0, "M", "прадед"],
    [2, 2, "M", "двоюродный брат"],
    [3, 3, "F", "троюродная сестра"],
    [2, 1, "F", "тётя"],
    [1, 2, "M", "племянник"],
    [3, 2, "M", "двоюродный дядя"],
    [2, 3, "F", "двоюродная племянница"],
    [1, 3, "M", "внучатый племянник"],
  ];
  for (const [a, b, sex, want] of cases) {
    const got = describeKin(a, b, sex);
    if (got !== want) console.error(`describeKin(${a},${b},${sex}) = ${got}, expected ${want}`);
  }
  for (const [n, want] of [[1, "1 шаг"], [3, "3 шага"], [5, "5 шагов"], [11, "11 шагов"],
                           [21, "21 шаг"], [22, "22 шага"]] as [number, string][]) {
    if (plural(n) !== want) console.error(`plural(${n}) = ${plural(n)}, expected ${want}`);
  }
  // Degrees without a settled name must say so rather than invent one.
  if (describeKin(4, 2, "M") !== null) console.error("describeKin(4,2) should fall back");
}
