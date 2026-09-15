// Places people on a time axis by birth year.
//
// Only about half the people in a real tree have a recorded birth year, so the
// rest are estimated from relatives. An estimate is a guess standing next to
// facts, so its source travels with it and the UI marks it; nothing here is ever
// written back to Gramps.
import type { Person, Family } from "./api";

export type YearSource = "known" | "estimated" | "unknown";
export type LifeState = "unborn" | "alive" | "dead" | "presumed" | "unknown";

/** Beyond this, someone with no recorded death is presumed gone. */
export const PRESUMED_LIFESPAN = 100;

export interface Chronology {
  year: Map<string, number>;
  source: Map<string, YearSource>;
  /** Recorded year of death, where there is one. */
  death: Map<string, number>;
  /** Where a person stood at a given year. */
  stateAt(handle: string, year: number): LifeState;
  /** Buckets in ascending order, each holding the people placed in it. */
  buckets(step: number): { year: number; people: string[] }[];
}

/** Median parent-to-child gap in this tree is 29 years; a generation step. */
const GENERATION = 29;
/** Crude fallback when only a death year is known and no relative helps. */
const LIFESPAN = 60;

const year4 = (s?: string) => {
  const m = /\d{4}/.exec(s ?? "");
  return m ? Number(m[0]) : null;
};

export function estimateYears(people: Person[], families: Family[]): Chronology {
  const parents = new Map<string, string[]>();
  const children = new Map<string, string[]>();
  const peers = new Map<string, string[]>(); // partners and siblings: same generation
  const push = (m: Map<string, string[]>, k: string, v: string[]) => {
    const cur = m.get(k);
    if (cur) cur.push(...v); else m.set(k, [...v]);
  };
  const known = new Set(people.map((p) => p.handle));
  for (const f of families) {
    const par = [f.father_handle, f.mother_handle].filter((h): h is string => !!h && known.has(h));
    const kids = f.child_ref_list.map((c) => c.ref).filter((h) => known.has(h));
    for (const p of par) {
      push(children, p, kids);
      push(peers, p, par.filter((o) => o !== p));
    }
    for (const k of kids) {
      push(parents, k, par);
      push(peers, k, kids.filter((o) => o !== k));
    }
  }

  const year = new Map<string, number>();
  const source = new Map<string, YearSource>();
  const death = new Map<string, number>();
  for (const p of people) {
    const b = year4(p.profile?.birth?.date);
    const d = year4(p.profile?.death?.date);
    if (d !== null) death.set(p.handle, d);
    if (b !== null) { year.set(p.handle, b); source.set(p.handle, "known"); }
  }

  // Relatives first, then the death-year fallback, then relatives again so the
  // fallback can propagate too. Known years always win.
  const propagate = () => {
    for (let pass = 0; pass < 40; pass++) {
      let changed = false;
      for (const p of people) {
        if (year.has(p.handle)) continue;
        const guesses: number[] = [];
        for (const par of parents.get(p.handle) ?? []) {
          const v = year.get(par); if (v !== undefined) guesses.push(v + GENERATION);
        }
        for (const ch of children.get(p.handle) ?? []) {
          const v = year.get(ch); if (v !== undefined) guesses.push(v - GENERATION);
        }
        for (const pe of peers.get(p.handle) ?? []) {
          const v = year.get(pe); if (v !== undefined) guesses.push(v);
        }
        if (!guesses.length) continue;
        let v = Math.round(guesses.reduce((a, b) => a + b, 0) / guesses.length);
        const d = death.get(p.handle);
        if (d !== undefined && v > d) v = d; // cannot be born after dying
        year.set(p.handle, v);
        source.set(p.handle, "estimated");
        changed = true;
      }
      if (!changed) return;
    }
  };
  propagate();
  for (const p of people) {
    const d = death.get(p.handle);
    if (!year.has(p.handle) && d !== undefined) {
      year.set(p.handle, d - LIFESPAN);
      source.set(p.handle, "estimated");
    }
  }
  propagate();
  for (const p of people) if (!source.has(p.handle)) source.set(p.handle, "unknown");

  return {
    year,
    source,
    death,
    stateAt(handle, at) {
      const born = year.get(handle);
      if (born === undefined) return "unknown";
      if (born > at) return "unborn";
      const died = death.get(handle);
      if (died !== undefined) return died < at ? "dead" : "alive";
      // No recorded death. Past a plausible lifetime the person is surely gone,
      // but that is inference, not record: only 43 of 154 people here have a
      // death year, so more than half of "gone" would otherwise be a guess
      // wearing the same colour as a fact.
      return at - born > PRESUMED_LIFESPAN ? "presumed" : "alive";
    },
    buckets(step) {
      const map = new Map<number, string[]>();
      for (const [handle, y] of year) {
        const b = Math.floor(y / step) * step;
        const list = map.get(b);
        if (list) list.push(handle); else map.set(b, [handle]);
      }
      return [...map.entries()].sort((a, b) => a[0] - b[0])
        .map(([y, people]) => ({ year: y, people }));
    },
  };
}
