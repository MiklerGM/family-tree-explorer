// Builds the DOT source for the whole tree.
//
// One node per person, one junction node per family. Edges run parent -> family
// and family -> child. Every person is emitted whether or not they have edges,
// otherwise isolated people and disconnected components would silently vanish.
//
// Graphviz is used for layout only: nodes are declared at the exact size of the
// card the application draws, so the reserved space matches what the user sees.
import type { Person, Family } from "./api";

export const CARD_W = 208; // px, must match .card in style.css
export const CARD_H = 68;
const PT_PER_PX = 1 / 72; // Graphviz sizes are inches at 72 points per inch

export const personId = (handle: string) => `person:${handle}`;
export const familyId = (handle: string) => `family:${handle}`;

// DOT string literal: escape backslashes and quotes. Genealogical data is user
// input and reaches the layout engine verbatim.
const q = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

export function buildDot(people: Person[], families: Family[], rankdir: "TB" | "LR"): string {
  const known = new Set(people.map((p) => p.handle));
  const lines = [
    "digraph FamilyTree {",
    `  rankdir=${rankdir};`,
    "  graph [ranksep=0.55, nodesep=0.22];",
    `  node [shape=box, fixedsize=true, width=${(CARD_W * PT_PER_PX).toFixed(3)},` +
      ` height=${(CARD_H * PT_PER_PX).toFixed(3)}];`,
    "  edge [arrowhead=none];",
  ];

  for (const p of people) lines.push(`  ${q(personId(p.handle))};`);

  for (const f of families) {
    lines.push(`  ${q(familyId(f.handle))} [shape=point, width=0.12, height=0.12];`);
    for (const parent of [f.father_handle, f.mother_handle]) {
      // A family may reference a person the current user cannot see; skip the
      // edge rather than inventing a node for someone permissions hid.
      if (parent && known.has(parent)) {
        lines.push(`  ${q(personId(parent))} -> ${q(familyId(f.handle))};`);
      }
    }
    for (const c of f.child_ref_list) {
      if (!known.has(c.ref)) continue;
      // Non-birth parenthood is dashed; frel/mrel apply per parent.
      const adopted = c.frel !== "Birth" || c.mrel !== "Birth";
      lines.push(`  ${q(familyId(f.handle))} -> ${q(personId(c.ref))}${adopted ? " [style=dashed]" : ""};`);
    }
  }

  lines.push("}");
  return lines.join("\n");
}

export function years(p: Person): string {
  const b = p.profile?.birth?.date?.match(/\d{4}/)?.[0] ?? "";
  const d = p.profile?.death?.date?.match(/\d{4}/)?.[0] ?? "";
  return b || d ? `${b} – ${d}` : "";
}

// Gramps' display name is "Surname, Given Patronymic". Cards show the parts on
// separate lines, which fits long Russian names far better than one clamped run.
export const surname = (p: Person) => p.profile?.name_surname?.trim() ?? "";
export const givenName = (p: Person) => p.profile?.name_given?.trim() ?? "";

export function displayName(p: Person): string {
  const parts = [surname(p), givenName(p)].filter(Boolean);
  return parts.length ? parts.join(", ") : p.profile?.name_display?.replace(/^,\s*/, "").trim() || p.gramps_id;
}
