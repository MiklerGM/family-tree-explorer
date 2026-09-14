// Data-quality findings.
//
// Reading a tree keeps turning up things worth fixing — in this database a
// mother 11 years older than her daughter, which is a wrong link rather than a
// wrong date. Collecting them turns the viewer into something that improves the
// data instead of only displaying it.
import type { Person, Family } from "./api";

export type Severity = "impossible" | "doubtful" | "missing";

export interface Issue {
  severity: Severity;
  kind: string;
  detail: string;
  /** People to jump to, most relevant first. */
  people: string[];
}

const MIN_PARENT_AGE = 15;
const MAX_GENERATION_GAP = 55;
const MAX_AGE = 105;

const year = (s?: string) => {
  const m = /\d{4}/.exec(s ?? "");
  return m ? Number(m[0]) : null;
};

export function findIssues(people: Person[], families: Family[]): Issue[] {
  const byHandle = new Map(people.map((p) => [p.handle, p]));
  const name = (h: string) => byHandle.get(h)?.profile?.name_display ?? h;
  const birth = (h: string) => year(byHandle.get(h)?.profile?.birth?.date);
  const death = (h: string) => year(byHandle.get(h)?.profile?.death?.date);
  const out: Issue[] = [];

  for (const p of people) {
    const b = birth(p.handle), d = death(p.handle);
    if (b && d && d < b) {
      out.push({ severity: "impossible", kind: "died before being born",
        detail: `${name(p.handle)}: ${b} – ${d}`, people: [p.handle] });
    } else if (b && d && d - b > MAX_AGE) {
      out.push({ severity: "doubtful", kind: `lived past ${MAX_AGE}`,
        detail: `${name(p.handle)}: ${d - b} years`, people: [p.handle] });
    }
    if (!p.parent_family_list.length && !p.family_list.length) {
      out.push({ severity: "missing", kind: "no relatives at all",
        detail: name(p.handle), people: [p.handle] });
    }
    if (!b && !d) {
      out.push({ severity: "missing", kind: "no dates at all",
        detail: name(p.handle), people: [p.handle] });
    }
  }

  for (const f of families) {
    const par = [f.father_handle, f.mother_handle].filter((h): h is string => !!h);
    const kids = f.child_ref_list.map((c) => c.ref);
    for (const p of par) {
      const pb = birth(p), pd = death(p);
      for (const k of kids) {
        const kb = birth(k);
        if (pb && kb) {
          const gap = kb - pb;
          if (gap < MIN_PARENT_AGE) {
            out.push({ severity: "impossible",
              kind: `parent under ${MIN_PARENT_AGE} at the child's birth`,
              detail: `${name(p)} ${pb} → ${name(k)} ${kb} (${gap} years)`,
              people: [p, k] });
          } else if (gap > MAX_GENERATION_GAP) {
            out.push({ severity: "doubtful", kind: "generation gap over 55 years",
              detail: `${name(p)} ${pb} → ${name(k)} ${kb} (${gap} years)`,
              people: [p, k] });
          }
        }
        // A year of grace: a child can be born after the father dies.
        if (pd && kb && kb > pd + 1) {
          out.push({ severity: "impossible", kind: "child born after the parent died",
            detail: `${name(p)} † ${pd} → ${name(k)} ${kb}`, people: [p, k] });
        }
      }
    }
    if (par.length === 1 && kids.length) {
      out.push({ severity: "missing", kind: "only one parent known",
        detail: `${name(par[0])}: ${kids.length} child(ren)`, people: [par[0], ...kids] });
    }
  }

  const order: Severity[] = ["impossible", "doubtful", "missing"];
  return out.sort((a, b) =>
    order.indexOf(a.severity) - order.indexOf(b.severity) || a.kind.localeCompare(b.kind));
}
