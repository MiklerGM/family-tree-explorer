// Builds the DOT source for the whole tree.
//
// One node per person, one junction node per family. Edges run parent -> family
// and family -> child. Every person is emitted whether or not they have edges,
// otherwise isolated people and disconnected components would silently vanish.
import type { Person, Family } from "./api";

export type NodeId = string; // "person:<handle>" | "family:<handle>"

export const personId = (handle: string): NodeId => `person:${handle}`;
export const familyId = (handle: string): NodeId => `family:${handle}`;

// DOT string literal: escape backslashes and quotes. Genealogical data is user
// input and reaches the layout engine verbatim.
const q = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

export interface BuildOptions {
  rankdir: "TB" | "LR";
  label: (p: Person) => string;
}

export function buildDot(people: Person[], families: Family[], opt: BuildOptions): string {
  const known = new Set(people.map((p) => p.handle));
  const lines: string[] = [
    "digraph FamilyTree {",
    `  rankdir=${opt.rankdir};`,
    "  graph [ranksep=0.35, nodesep=0.20];",
    '  node [shape=box, style="rounded,filled", fontname="sans-serif", fontsize=10];',
    "  edge [arrowhead=none];",
  ];

  for (const p of people) {
    const sex = p.profile?.sex;
    const fill = sex === "M" ? "#d7e8f7" : sex === "F" ? "#f7dfe8" : "#eeeeee";
    lines.push(`  ${q(personId(p.handle))} [label=${q(opt.label(p))}, fillcolor=${q(fill)}];`);
  }

  for (const f of families) {
    lines.push(`  ${q(familyId(f.handle))} [shape=point, width=0.08, fillcolor="#888888"];`);
    for (const parent of [f.father_handle, f.mother_handle]) {
      // A family may reference a person the current user cannot see; skip the
      // edge rather than inventing a node for someone permissions hid.
      if (parent && known.has(parent)) {
        lines.push(`  ${q(personId(parent))} -> ${q(familyId(f.handle))};`);
      }
    }
    for (const c of f.child_ref_list) {
      if (!known.has(c.ref)) continue;
      // Non-birth parenthood is shown dashed; frel/mrel apply per parent.
      const adopted = c.frel !== "Birth" || c.mrel !== "Birth";
      const style = adopted ? ' [style=dashed]' : "";
      lines.push(`  ${q(familyId(f.handle))} -> ${q(personId(c.ref))}${style};`);
    }
  }

  lines.push("}");
  return lines.join("\n");
}

export function defaultLabel(p: Person): string {
  const name = p.profile?.name_display ?? p.gramps_id;
  const b = p.profile?.birth?.date?.match(/\d{4}/)?.[0] ?? "";
  const d = p.profile?.death?.date?.match(/\d{4}/)?.[0] ?? "";
  return b || d ? `${name}\n${b}–${d}` : name;
}
