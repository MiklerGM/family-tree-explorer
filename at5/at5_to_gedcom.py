#!/usr/bin/env python3
"""Agelong Tree 5 (.at5, SQLite) -> GEDCOM 5.5.1 UTF-8.

    python3 at5_to_gedcom.py tree.at5 > tree.ged
    python3 at5_to_gedcom.py tree.at5 --audit    # what is left behind
    python3 at5_to_gedcom.py tree.at5 --check    # self-check

The numeric field and role ids are Agelong's built-in dictionary (db_id=-1), identical
in every database. Their names come from Assets/lang/ru.lng of the distribution
(see AGELONG_AT5.md, section 3).
"""
import os, sys, sqlite3, collections

P, E, PL, DOC, NOTE_T = 13, 7, 14, 4, 8              # rec_table
SURNAME, MAIDEN, GIVEN, PATRON, OCCU, PNOTE, RESI_PL = 64, 65, 66, 67, 73, 89, 63
E_TITLE, E_NOTE, E_CAUSE, E_DATE, E_PLACE, E_FROM = 27, 37, 38, 29, 28, 46
PL_NAME, D_DESC, D_DATE, D_PLACE = 93, 9, 10, 8
BIRT, DEAT, MARR, ADOP = 1, 2, 3, 8
FATHER, MOTHER, HUSB, WIFE, CHILD = {2, 10}, {3, 11}, 5, 6, {1, 9}
# marriage, divorce, annulment, divorce filing, engagement, betrothal, marriage
# contract/licence/settlement, informal marriage and divorce, church wedding
MARR_LIKE = {3, 4, 24, 25, 26, 27, 28, 29, 30, 31, 36, 37}
# Directory prefix written into GEDCOM FILE paths; Agelong keeps attachments in
# "<database name>.files" next to the .at5.
MEDIA_SUBDIR = "tree.files"

DB_PATH = next((a for a in sys.argv[1:] if not a.startswith("-")), "tree.at5")
MEDIA_ROOT = os.path.dirname(os.path.abspath(DB_PATH))
db = sqlite3.connect(DB_PATH)
q = lambda s, *a: db.execute(s, a).fetchall()

strs = collections.defaultdict(dict)                 # (table,rec) -> {f_id: text}
for t, r, f, s, b in q("select rec_table,rec_id,f_id,vstr,vblob from ValuesStr"):
    strs[(t, r)][f] = b.decode("utf-8") if b else (s or "")
links = collections.defaultdict(list)                # (table,rec,f_id) -> [target]
for t, r, f, v in q("select rec_table,rec_id,f_id,vlink_id from ValuesLinks"):
    links[(t, r, f)].append(v)

# --- places: maskfull is a bitmask of levels (1=self, 3=+parent, 7=+grandparent, ...)
pl_parent = dict(q("select id,parent_id from Places"))
pl_mask = dict(q("select id,coalesce(maskfull,1) from Places"))
def place(pid):
    out, cur, lvl = [], pid, 0
    while cur and lvl < 16:
        if pl_mask.get(pid, 1) >> lvl & 1:
            out.append(strs.get((PL, cur), {}).get(PL_NAME, ""))
        cur, lvl = pl_parent.get(cur), lvl + 1
    return ", ".join(x for x in out if x)

# --- dates: type -> GEDCOM. Confirmed against ru.lng, where string id = 113 + type:
# about / before / after / between..and / {0} or {1} / calculated / estimated / from / to / from..to
DT = {0: "", 1: "ABT ", 2: "BEF ", 3: "AFT ", 4: "BET", 5: "OR",
      6: "CAL ", 7: "EST ", 8: "FROM ", 9: "TO ", 10: "BET"}
MON = "JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC".split()

def one(d, m, y):
    return " ".join(x for x in (str(d) if d else "", MON[m - 1] if m else "", str(y) if y else "") if x)

def gdate(row):
    d, m, y, d2, m2, y2, typ = row
    a, b, pre = one(d, m, y), one(d2, m2, y2), DT.get(typ, "")
    if not a: return ""
    if pre == "BET": return f"BET {a} AND {b}" if b else a
    # "a or b": GEDCOM has no alternative-date form, so keep both via INT + date phrase
    if pre == "OR":  return f"INT {a} ({a} or {b})" if b else a
    return pre + a

dates = {(t, r): gdate(x) for t, r, *x in
         q("select rec_table,rec_id,d,m,y,d2,m2,y2,type from ValuesDates")}

# --- documents: DocumentDetails holds every attachment (ValuesLinks 68/32 is the main photo only)
docpath = dict(q("select id,path from Documents"))
docs = collections.defaultdict(list)                 # (table,rec) -> [d_id]
for t, r, d in q("select rec_table,rec_id,d_id from DocumentDetails order by r_ord,d_ord"):
    docs[(t, r)].append(d)
attached = {d for (t, _), v in docs.items() if t in (P, E) for d in v}

nochild = {r: v for r, v in q("select rec_id,vint from ValuesNum where f_id=84") if v}

# EventTypes.gedname already holds the GEDCOM tag for most types; using it beats
# emitting a generic EVEN with a made-up label. The four types Agelong leaves
# without a tag are named here, since their names live in the .lng resources
# rather than in the database.
gedname = {i: (g or "").strip() for i, g in q("select id,gedname from EventTypes where db_id=-1")}
UNTAGGED = {31: "Неофициальный брак", 33: "Служба в армии",
            36: "Неофициальный развод", 37: "Венчание"}

# An Agelong event is shared between its participants, each in a role. GEDCOM
# events belong to one person, so writing the event to everyone would claim that
# all eight people at a christening were christened. Roles marked `ismain` own
# the event; the rest become ASSO links carrying the role name. Role names live
# in the .lng resources, so the ones that occur as non-main are named here.
ismain = dict(q("select id,ismain from EventRoles where db_id=-1"))
ROLE_NAME = {26: "Участник", 27: "Свидетель", 31: "Крёстный отец",
             32: "Крёстная мать", 2: "Отец", 3: "Мать"}

parts = collections.defaultdict(list)                # e_id -> [(role, p_id)]
for e, p, r in q("select e_id,p_id,er_id from EventDetails"): parts[e].append((r, p))
etype = dict(q("select id,et_id from Events"))

def out(lvl, tag, val=""):
    head, *rest = (val or "").replace("\r\n", "\n").split("\n")
    print(f"{lvl} {tag} {head}".rstrip())
    for line in rest: print(f"{lvl + 1} CONT {line}".rstrip())

def objes(lvl, key, prefix=None):
    prefix = MEDIA_SUBDIR + "/" if prefix is None else prefix
    for did in docs.get(key, []):
        out(lvl, "OBJE")
        out(lvl + 1, "FILE", prefix + docpath.get(did, ""))
        t = strs.get((DOC, did), {}).get(D_DESC, "")
        if dates.get((DOC, did)): t = f"{t} [{dates[(DOC, did)]}]".strip()
        if t: out(lvl + 1, "TITL", t)

def event(lvl, tag, eid, subtype=None):
    out(lvl, tag)
    if subtype: out(lvl + 1, "TYPE", subtype)
    s = strs.get((E, eid), {})
    if dates.get((E, eid)): out(lvl + 1, "DATE", dates[(E, eid)])
    for f, t in ((E_PLACE, "PLAC"), (E_FROM, "NOTE")):
        for pid in links.get((E, eid, f), []):
            out(lvl + 1, t, ("from: " if t == "NOTE" else "") + place(pid))
    if s.get(E_CAUSE): out(lvl + 1, "CAUS", s[E_CAUSE])
    if s.get(E_NOTE) or s.get(E_TITLE): out(lvl + 1, "NOTE", s.get(E_NOTE) or s[E_TITLE])
    objes(lvl + 1, (E, eid))

# --- families, keyed by (father, mother)
fam = {}
for eid, et in etype.items():
    ps = parts[eid]
    if et in (BIRT, ADOP):
        ch = [p for r, p in ps if r in CHILD]
        f = next((p for r, p in ps if r in FATHER), None)
        m = next((p for r, p in ps if r in MOTHER), None)
        if ch and (f or m): fam.setdefault((f, m), {"chil": [], "ev": []})["chil"] += ch
    elif et in MARR_LIKE:
        h = next((p for r, p in ps if r == HUSB), None)
        w = next((p for r, p in ps if r == WIFE), None)
        if h or w: fam.setdefault((h, w), {"chil": [], "ev": []})["ev"].append(eid)
fid = {k: i + 1 for i, k in enumerate(fam)}
famof = collections.defaultdict(list)
for (h, w), f in fam.items():
    for p in [h, w]:
        if p: famof[p].append(((h, w), False))
    for c in dict.fromkeys(f["chil"]): famof[c].append(((h, w), True))

def emit():
    print("0 HEAD\n1 SOUR AGELONG_AT5\n1 GEDC\n2 VERS 5.5.1\n2 FORM LINEAGE-LINKED\n1 CHAR UTF-8")
    for pid, sex, b, d in q("select id,sex,birth_id,death_id from Persons"):
        s = strs.get((P, pid), {})
        out(0, f"@I{pid}@", "INDI")
        name = f"{s.get(GIVEN,'')} {s.get(PATRON,'')}".strip()
        # Agelong leaves "Фамилия" empty when only the birth surname is recorded,
        # so taking it blindly produces a nameless primary name with the real one
        # demoted to an alias.
        last = s.get(SURNAME) or s.get(MAIDEN, "")
        out(1, "NAME", f"{name} /{last}/")
        if s.get(SURNAME) and s.get(MAIDEN) and s[SURNAME] != s[MAIDEN]:
            out(1, "NAME", f"{name} /{s[MAIDEN]}/"); out(2, "TYPE", "birth")
        out(1, "SEX", {1: "M", 2: "F"}.get(sex, "U"))
        if b: event(1, "BIRT", b)
        if d: event(1, "DEAT", d)
        for eid, role in {(e, r) for e, ps in parts.items() for r, p in ps if p == pid}:
            # skip only what is already expressed elsewhere: the person's own birth and
            # death, marriage events (they go to FAM), and parent/child roles in
            # BIRT/ADOP (they go to FAMC/FAMS)
            if eid in (b, d) or etype[eid] in MARR_LIKE: continue
            if etype[eid] in (BIRT, ADOP) and role in FATHER | MOTHER | CHILD: continue
            # Only a main participant owns the event. When no role on the event
            # is main — a family emigrating together, say — everyone owns it.
            mains = [r for r, _ in parts[eid] if ismain.get(r)]
            if mains and not ismain.get(role): continue
            tag = gedname.get(etype[eid])
            # A person is born and dies once. Any further event of that type is
            # the type being reused for something else -- war decorations are
            # recorded here as births -- so it is written as a generic event
            # rather than a second BIRT the vital records would have to share.
            if tag in ("BIRT", "DEAT"):
                tag = None
            if tag:
                event(1, tag, eid)
            else:
                es = strs.get((E, eid), {})
                label = (es.get(E_TITLE) or es.get(E_NOTE, "").split("\n")[0]
                         or UNTAGGED.get(etype[eid]))
                event(1, "EVEN", eid, label or "Событие")
            # Only worth linking when the event has an owner: if nobody's role is
            # main then everyone already carries the event, and cross-links would
            # just repeat that.
            for r2, p2 in (parts[eid] if mains else []):
                if p2 == pid or ismain.get(r2): continue
                out(1, "ASSO", f"@I{p2}@")
                out(2, "RELA", ROLE_NAME.get(r2, "Участник"))
        for plid in links.get((P, pid, RESI_PL), []):
            out(1, "RESI"); out(2, "PLAC", place(plid))
        if s.get(OCCU): out(1, "OCCU", s[OCCU])
        if nochild.get(pid): out(1, "NCHI", "0")
        if s.get(PNOTE): out(1, "NOTE", s[PNOTE])
        objes(1, (P, pid))
        for k, is_child in famof.get(pid, []):
            out(1, "FAMC" if is_child else "FAMS", f"@F{fid[k]}@")
    for (h, w), f in fam.items():
        out(0, f"@F{fid[(h, w)]}@", "FAM")
        if h: out(1, "HUSB", f"@I{h}@")
        if w: out(1, "WIFE", f"@I{w}@")
        for c in dict.fromkeys(f["chil"]): out(1, "CHIL", f"@I{c}@")
        for e in f["ev"]: event(1, "MARR" if etype[e] == MARR else "EVEN", e)
    for did, path in docpath.items():                # unattached ones become top-level records
        if did not in attached:
            out(0, f"@O{did}@", "OBJE"); out(1, "FILE", MEDIA_SUBDIR + "/" + path)
            if strs.get((DOC, did), {}).get(D_DESC): out(1, "TITL", strs[(DOC, did)][D_DESC])
    print("0 TRLR")

def audit():
    """Report what of the database does NOT reach the GEDCOM."""
    covered = {(P, SURNAME), (P, MAIDEN), (P, GIVEN), (P, PATRON), (P, OCCU), (P, PNOTE),
               (P, RESI_PL), (P, 68), (E, E_TITLE), (E, E_NOTE), (E, E_CAUSE), (E, E_DATE),
               (E, E_PLACE), (E, E_FROM), (E, 32), (PL, PL_NAME), (PL, 94), (PL, 96),
               (DOC, D_DESC), (DOC, D_DATE), (DOC, 8), (P, 84)} | {
               # 39..45 (branch of service, rank, workplace, ...) are folded into f27 by the program
               (E, f) for f in range(39, 46)}
    rows = q("""select rec_table,f_id,count(*) from (
                 select rec_table,f_id from ValuesStr union all select rec_table,f_id from ValuesNum
                 union all select rec_table,f_id from ValuesDates
                 union all select rec_table,f_id from ValuesLinks) group by 1,2""")
    names = {r[0]: r[1] for r in q("select id,ifnull(namelocale,0) from Fields")}
    print("not exported:", file=sys.stderr)
    for t, f, n in rows:
        if (t, f) not in covered:
            print(f"  rec_table={t} f_id={f}  {n} values", file=sys.stderr)
    for tbl in ("Sources", "SourceDetails", "Notes", "Families"):
        n = q(f"select count(*) from {tbl}")[0][0]
        if n: print(f"  {tbl}: {n} rows", file=sys.stderr)
    import io, contextlib
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf): emit()
    ged = buf.getvalue()
    n_doc = sum(1 for p in docpath.values() if MEDIA_SUBDIR + "/" + p in ged)
    n_ev = sum(1 for e in etype if f"@E{e}@" in ged) or None
    print(f"documents: {len(docpath)} in the database, {n_doc} in the GEDCOM", file=sys.stderr)
    print(f"people: {len(q('select 1 from Persons'))}, families: {len(fam)}, "
          f"events in the database: {len(etype)}", file=sys.stderr)
    miss = [p for p in docpath.values()
            if not os.path.exists(os.path.join(MEDIA_ROOT, MEDIA_SUBDIR, p))]
    print(f"document files missing on disk: {len(miss)}", file=sys.stderr)

def check():
    """Date logic on synthetic input, then invariants that hold for any database."""
    assert gdate((0, 0, 1941, 0, 0, 1945, 10)) == "BET 1941 AND 1945"
    assert gdate((29, 9, 1954, None, None, None, 0)) == "29 SEP 1954"
    assert gdate((None, None, 1998, None, None, None, 9)) == "TO 1998"
    assert gdate((None, None, 1940, None, None, None, 1)) == "ABT 1940"
    assert gdate((None, None, 1906, None, None, None, 3)) == "AFT 1906"
    assert gdate((2, 5, 1927, 2, 5, 1926, 5)).startswith("INT 2 MAY 1927 (")
    assert gdate((None, None, None, None, None, None, 0)) == ""

    import io, contextlib
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf): emit()
    ged = buf.getvalue()

    n_i = len(q("select 1 from Persons"))
    # every person and every document reaches the output exactly once
    assert ged.count("\n0 @I") == n_i, (ged.count("\n0 @I"), n_i)
    assert all(MEDIA_SUBDIR + "/" + p in ged for p in docpath.values())
    # a place with a parent renders deeper than the mask-1 root it hangs from
    deep = [i for i, par in pl_parent.items() if par and pl_mask.get(i, 1) > 1]
    assert all("," in place(i) for i in deep), [i for i in deep if "," not in place(i)]
    print(f"ok: {n_i} INDI, {len(fam)} FAM, {len(attached)} attached documents",
          file=sys.stderr)

if "--audit" in sys.argv: audit()
else:
    if "--check" in sys.argv: check()
    emit()
