// Synthetic tree for scale measurements: the validation target is ~1000 people
// plus families, several generations, some remarriages and a few isolated people.
import type { Person, Family } from "./api";

export function syntheticTree(peopleCount: number): { people: Person[]; families: Family[] } {
  const people: Person[] = [];
  const families: Family[] = [];
  const p = (i: number): Person => ({
    handle: `p${i}`,
    gramps_id: `I${String(i).padStart(4, "0")}`,
    family_list: [],
    parent_family_list: [],
    media_list: [],
    event_ref_list: [],
    person_ref_list: [],
    profile: {
      name_display: `Фамилия${i}, Имя Отчество${i % 97}`,
      sex: i % 2 ? "M" : "F",
      birth: { date: String(1800 + (i % 200)) },
      death: { date: String(1850 + (i % 200)) },
    },
  });
  for (let i = 0; i < peopleCount; i++) people.push(p(i));

  // Couples from consecutive pairs; children taken from the next generation.
  let fi = 0;
  const perGen = Math.max(4, Math.floor(peopleCount / 8));
  for (let gen = 0; gen * perGen + perGen < peopleCount; gen++) {
    const base = gen * perGen;
    const next = base + perGen;
    for (let k = 0; k + 1 < perGen && next + k < peopleCount; k += 2) {
      const kids: string[] = [];
      for (let c = 0; c < 3 && next + k + c < peopleCount; c++) kids.push(`p${next + k + c}`);
      families.push({
        handle: `f${fi}`,
        gramps_id: `F${String(fi).padStart(4, "0")}`,
        father_handle: `p${base + k}`,
        mother_handle: `p${base + k + 1}`,
        child_ref_list: kids.map((ref, n) => ({
          ref,
          frel: n === 2 ? "Adopted" : "Birth",
          mrel: n === 2 ? "Adopted" : "Birth",
        })),
        event_ref_list: [],
        type: "Married",
      });
      fi++;
      // every 7th person remarries, producing a second family
      if (k % 14 === 0 && next + k + 3 < peopleCount) {
        families.push({
          handle: `f${fi}`,
          gramps_id: `F${String(fi).padStart(4, "0")}`,
          father_handle: `p${base + k}`,
          mother_handle: null,
          child_ref_list: [{ ref: `p${next + k + 3}`, frel: "Birth", mrel: "Unknown" }],
          event_ref_list: [],
          type: "Unmarried",
        });
        fi++;
      }
    }
  }
  return { people, families };
}
