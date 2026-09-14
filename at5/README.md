# The Agelong Tree format — analysis and export

Analysis of the Agelong Tree (`Древо Жизни`) database format, with a converter to
GEDCOM: [`at5_to_gedcom.py`](at5_to_gedcom.py). Based on a real `.at5` file
(7.6 MB, 154 people); the database itself is kept outside this repository.
Field names were **not guessed** — they are extracted from the distribution's
localization files (see section 3).

## 1. The files

Paths below are relative to the directory holding the `.at5` file.

| File | What it is | Readable? |
|---|---|---|
| `tree.at5` | Agelong Tree 5 database — **plain SQLite 3** | yes, directly |
| `old/tree.at4` | Agelong Tree 4 database — **Absolute Database** (Delphi/ComponentAce), signature `ABS0LUTEDATABASE`, `ABSP` pages | closed format, no parser exists |
| `tree.files/` | 170 attachments (114 MB), ordinary JPEGs; the database stores only file names | yes |
| `Agelong Tree Local Data/tree.xml` | tree styling (SVG node templates), not data | yes |
| `Agelong Tree Local Data/globals.ini` | window settings, table column sets | yes |
| `Agelong Tree Local Data/cache/*.bin` | UI table snapshots: headers like `P_2`, `E_1`, `PL_10` plus values in UTF-16LE | yes, but useless |

`.at5` is not a proprietary binary: `file` reports `SQLite 3.x database, UTF-8`, and
`sqlite3 tree.at5 .tables` opens it with no keys and no obfuscation.

Format lineage: `.atd` (v3) → `.at4` (v4) → `.at5` (v5) → **`.atdb` (v6)**.

`.at4` is a dead end: the Absolute Database format is closed. The only route is to open
it in the application and save it again. Not needed here — `.at5` is newer (2025 vs 2018)
and holds the same data.

## 2. Database structure

The schema is **EAV** (entity–attribute–value): entity skeletons live in their own tables
while all fields are moved into four value tables.

### Entity tables
`Persons`, `Events`, `EventTypes`, `EventRoles`, `EventDetails`, `Places`, `Documents`,
`DocumentDetails`, `Sources`, `SourceDetails`, `Notes`, `Families`, `Fields`, `Languages`,
`Global`, `__Recs`, `__Ids`, `Log`.

Every record is addressed by the triple `(rec_id, rec_db_id, rec_table)`, where `rec_table`
is the table code (listed in `__Ids.tcode`):

| code | table |
|---|---|
| 3 | DocumentDetails |
| 4 | **Documents** |
| 5 | EventDetails |
| 7 | **Events** |
| 8 | Notes |
| 9 | Sources |
| 13 | **Persons** |
| 14 | **Places** |

`db_id` identifies the source database, used when merging trees: `0` is the local database,
`-1` is the built-in system dictionary (fields, event types, roles).

### Value tables
| table | contents |
|---|---|
| `ValuesStr` | text: `vstr` up to 150 characters, longer goes to `vblob` (**plain UTF-8**, not compressed, not RTF) |
| `ValuesNum` | `vint` / `vfloat` |
| `ValuesDates` | a parsed date, see below |
| `ValuesLinks` | a reference to another record (`vlink_id`, `vlink_table`) |

All four share the same key: `f_id` (which field) plus `(rec_id, rec_db_id, rec_table)`
(which record). Each value also carries `lconf` (confidentiality), `ltrust` (reliability)
and `comment`.

### Relationships come from events, not from a families table
`Families` is empty in this database. Kinship is derived from `EventDetails`
(participant ↔ event ↔ role):

* `EventTypes.gedname` already holds the **GEDCOM tag** (`BIRT`, `DEAT`, `MARR`, `DIV`,
  `ADOP`, `BURI`, …) — a ready-made bridge to GEDCOM.
* Birth roles: **1 = the person born, 2 = father, 3 = mother**; adoption: 9/10/11;
  marriage: **5 = husband, 6 = wife**. `roletype` and `ismain` express the same thing
  generically.
* `Persons.birth_id` / `death_id` are shortcuts to the birth and death events.

So "the father of person X" is the participant with role 2 in the `BIRT` event where X
participates with role 1.

Marriage-like event types are 3, 4, 24–31, 36 and 37: marriage, divorce, annulment,
divorce filing, engagement, betrothal, marriage contract/licence/settlement, informal
marriage and divorce, and church wedding.

## 3. Where the field names come from

`Fields.namelocale`, `EventTypes.namelocale` and `EventRoles.mnamelocale/fnamelocale` are
**not text but numeric ids of strings in the application's resources**. Reverse-engineering
the binary is unnecessary: the distribution ships plain-text localization files.

```
drevozhizni6/Assets/lang/{ru,en,de,fr,es,pl,uk,be,bg,cs,sk,hu,lt,lv,ba,cv,tt,ar}.lng
```

The format is a plain `id=string`, UTF-8, 890 lines in `ru.lng`:

```
114=Около {0}
115=До {0}
...
```

Resolving them takes one line:

```python
loc = dict(l.rstrip('\n').split('=', 1) for l in open('ru.lng', encoding='utf-8'))
# then loc[str(Fields.namelocale)]
```

Download: `https://dl.genery.com/v6/download/drevo-linux-x64`, no registration required
(~62 MB). Only `drevozhizni6/Assets/lang/` needs to be extracted — the vendor
distribution is third-party proprietary software and is not kept in this repository.

## 4. Field dictionary (confirmed against ru.lng)

`*` marks fields actually populated in this database.
`dt` (`Fields.datatype`) says which value table to look in: 1 and 12 → `ValuesStr`
(1 multi-line, 12 single-line), 2 → computed, not stored; 4 → `ValuesDates`,
5 → boolean in `ValuesNum`, 6 → `ValuesLinks`, 7 → URL, 8 → email, 9 → system
created/modified timestamp, 11/13 → latitude/longitude.

### People (`rec_table` = 13)
| | f_id | dt | field |
|---|---|---|---|
| | 58 | 2 | Sex → `Persons.sex` (1=male, 2=female) |
| | 59 | 2 | Lifespan → `Persons.lifespan` |
| | 62 | 12 | Full name (computed) |
| `*` | 63 | 6→14 | Place of residence |
| `*` | **64** | 12 | **Surname** |
| `*` | **65** | 12 | **Surname at birth** |
| `*` | **66** | 12 | **Given name** |
| `*` | **67** | 12 | **Patronymic** |
| `*` | 68 | 6→4 | Photo |
| | 69 / 70 | 12 | Name prefix / suffix |
| | 71 / 72 | 9 | Created / Modified |
| `*` | 73 | 12 | Main occupation |
| | 74 | 2 | Age |
| | 75–78 | 4/6 | Birth and death date/place (computed from events) |
| | 79 | 12 | Cause of death |
| | 80 | 6→14 | Burial place |
| | 83 | 6→9 | Lineage (reference to a source) |
| `*` | 84 | 5 | No children |
| | 85 / 86 | 12/8 | Phone / Email |
| | 87 / 88 | 2 | Confidentiality / reliability level |
| `*` | 89 | 1 | Comment |
| | 136 | 12 | Code |

### Events (`rec_table` = 7)
| | f_id | dt | field |
|---|---|---|---|
| | 23 | 6→8 | Event type |
| | 26 | 12 | Main participants (computed) |
| `*` | 27 | 12 | Additional fields (summary) |
| `*` | 28 | 6→14 | Place |
| `*` | 29 | 4 | **Date** |
| `*` | 32 | 6→4 | Photo |
| `*` | 37 | 1 | Comment |
| `*` | 38 | 12 | Cause of death |
| | 39–45 | 12 | Branch of service, military rank, workplace, position, educational institution, speciality, education level |
| `*` | 46 | 6→14 | Origin (for emigration) |

### Places (14) and Documents (4)
Places: `*`93 place name, `*`94 short name, 95 naming date, `*`96 photo, 97/98
latitude/longitude, 99 URL, 104 comment. The hierarchy lives in `Places.parent_id`.

Documents: 6 file name (duplicates `Documents.path`), `*`8 place, `*`9 description,
`*`10 date, 11 type, 128/129 latitude/longitude, 143 photo/icon.

### Event types (`EventTypes`, 37 in total)
`BIRT` birth · `DEAT` death · `MARR` marriage · `DIV` divorce · `RESI` residence ·
`OCCU` start of employment · `CHR` christening · `ADOP` adoption · `BAPM` baptism ·
`BARM`/`BASM` bar/bat mitzvah · `BLES` blessing · `CHRA` adult christening ·
`CONF` confirmation · `FCOM` first communion · `ORDN` ordination ·
`NATU` naturalization · `EMIG`/`IMMI` emigration/immigration ·
`PROB`/`WILL` probate/will · `GRAD` graduation · `RETI` retirement ·
`ANUL` annulment · `DIVF` divorce filing · `ENGA` engagement · `MARB` betrothal ·
`MARC`/`MARL`/`MARS` marriage contract/licence/settlement · `EDUC` education ·
`BURI` burial · `CREM` cremation.

Four types have **no gedname**: 31 informal marriage, 33 military service,
36 informal divorce, 37 church wedding.

### Dates (`ValuesDates`)
Not a string: separate `d/m/y`, a second date `d2/m2/y2`, the flags `isjulian`, `isdateBC`
and `unknownyeardigits`, precomputed bounds `sortdate1..4`, and a `type` modifier.

`type` decodes to localization string `113 + type`, confirmed against the `sortdate` ranges:

| type | ru.lng | GEDCOM |
|---|---|---|
| 0 | exact | `29 SEP 1954` |
| 1 | about | `ABT 1940` |
| 2 | before | `BEF 1941` |
| 3 | after | `AFT 1906` |
| 4 | between {0} and {1} | `BET 1991 AND 1992` |
| 5 | {0} or {1} | no equivalent → `INT a (a or b)` |
| 6 | calculated | `CAL 1894` |
| 7 | estimated | `EST 1900` |
| 8 | from {0} | `FROM 1940` |
| 9 | to {0} | `TO 1998` |
| 10 | from {0} to {1} | `BET 1914 AND 1924` |

## 5. Reading the database

```bash
sqlite3 tree.at5 ".tables"
sqlite3 tree.at5 ".schema Persons"

# every person with their name parts
sqlite3 tree.at5 "
select p.id,
  max(case when v.f_id=64 then v.vstr end) surname,
  max(case when v.f_id=66 then v.vstr end) given,
  max(case when v.f_id=67 then v.vstr end) patronymic
from Persons p left join ValuesStr v
  on v.rec_table=13 and v.rec_id=p.id
group by p.id;"
```

There are no obstacles: the database is not encrypted and the blobs are not compressed.

## 6. Conversion targets

| Target | How | Assessment |
|---|---|---|
| **GEDCOM 5.5.1** | the application's own export, or `at5_to_gedcom.py` | the main option: Gramps, MyHeritage, FamilySearch, Ancestry, GeneaNet, webtrees |
| **GEDCOM 7** | 5.5.1 first, then the Gramps converter | when a modern tag set is required |
| **Gramps XML / `.gramps`** | import the GEDCOM into Gramps (Linux, GPL) | the best working format on Linux |
| **`.atdb` (Agelong Tree 6)** | open the `.at5` in v6 and save again | to stay in the native ecosystem |
| **JSON / CSV** | SQL directly against the `.at5` | analysis, graphs, scripts |
| **Neo4j / graphviz / d3** | from JSON | relationship visualization |
| **webtrees (MySQL)** | GEDCOM import | web access |

### Is the application's own export needed?

**No.** Verified file by file: nothing in the database fails to reach the GEDCOM. The
`--audit` mode walks every value in all four `Values*` tables and prints what is not covered:

```
$ python3 at5_to_gedcom.py tree.at5 --audit
not exported:
  rec_table=8 f_id=134  1 values
documents: 170 in the database, 170 in the GEDCOM
document files missing on disk: 0
```

The only remainder is a single `Notes` record ("Награждение" — award) linked to no person
and no event: an orphaned row, unreachable in the application itself.

Documents need no separate export: `Documents.path` holds plain file names and all 170
files are physically present in `tree.files/`, verified. A portable bundle:

```bash
tar czf tree-export.tar.gz tree.ged tree.files/
```

`lconf`/`ltrust` and per-value comments are at their defaults throughout this database,
so nothing is lost there.

**Agelong Tree 6 has a native Linux build** (amd64, ~62 MB, `.tar.gz` or `.deb`, plus
macOS arm64/x64), so the built-in export is available without Windows or wine:
File → Export → Gedcom file, UTF-8 encoding, with the option to store photos in a separate
folder. The free version is limited to 40 people, so a database of 154 needs a licence —
which is why the script below remains the practical route. Whether v6 opens `.at5` files
directly can only be confirmed by running the GUI; no explicit `.at5` importer is visible
in the binary's strings.

## 7. The converter

`at5_to_gedcom.py` is 196 lines of plain Python (stdlib only; `sqlite3` is built in):

```bash
python3 at5_to_gedcom.py /path/to/tree.at5 > ../data/tree.ged
python3 at5_to_gedcom.py /path/to/tree.at5 --audit     # what is left behind
python3 at5_to_gedcom.py /path/to/tree.at5 --check > ../data/tree.ged
```

Attachment paths are resolved next to the `.at5` file, so the converter can be run
from anywhere. The `--check` mode exercises the date logic on synthetic input and
then asserts invariants that hold for any database; it encodes no facts about a
particular family.

Result on this database: **154 INDI, 59 FAM, 218 OBJE, 146 dates, 105 places, 56 RESI** —
all 170 documents reach the output, every path resolves, 57 KB.

It carries over: name parts (with the surname at birth as a second `NAME`), sex, birth and
death with dates, places, cause of death and comments, other events as `EVEN`, residence
(`RESI`), occupation (`OCCU`), "no children" (`NCHI 0`), notes (`NOTE`), every document
with its description and date (`OBJE/FILE/TITL`), unattached documents as top-level
`@O..@` records, families with `FAMC`/`FAMS` and marriage events, all 11 date modifiers,
and full place paths.

Three things that are easy to get wrong:

* **Documents come from `DocumentDetails`, not from `ValuesLinks`.** `ValuesLinks` with
  `f_id=68` (person) and `f_id=32` (event) hold only the main photo — 88 links against 201
  in `DocumentDetails`. Using `ValuesLinks` silently loses more than half the attachments.
* **A `BIRT` event is not necessarily somebody's birth.** In this database, awards are
  recorded as events with `et_id=1` where the person takes the generic "participant" role
  (26). Events must not be filtered by type: skip only the person's own birth and death
  (`Persons.birth_id`/`death_id`), marriage events, and parent/child roles in `BIRT`/`ADOP`.
* **An empty "Фамилия" does not mean the person has no surname.** Agelong leaves
  `f_id=64` empty when only the birth surname `f_id=65` is recorded — 10 people
  here. Writing `f_id=64` into the GEDCOM name verbatim produces a nameless
  primary name with the real one demoted to an alias, which then propagates into
  every downstream tool. Fall back to `f_id=65`, and emit a separate birth name
  only when both are present and differ.
* **`Places.maskfull` is a bitmask of levels**, not a flag: `1` = the place itself,
  `3` = plus its parent, `7` = plus the grandparent, then `15` and `31`. Field `f_id=93`
  stores only the place's own name ("Воронеж"); the full path ("Воронеж, Россия") is
  assembled by walking `parent_id` according to the mask.

Not carried over, all empty in this database: sources (`SOUR`/`SourceDetails`),
`lconf`/`ltrust` levels, documents attached to places (GEDCOM `PLAC` has no attachments, so
these become top-level `@O..@` records), place coordinates (`ValuesCoords`), Julian dates
(`isjulian`), BC dates, name prefix and suffix, phone, email, face regions on photos
(`DocumentDetails.x1..y2`), and the change log (`Log`).

## 8. Recommended route

1. `python3 at5_to_gedcom.py /path/to/tree.at5 > ../data/tree.ged`
   (or the built-in export from Agelong Tree 6 — more complete, but it needs a licence
   above 40 people).
2. Import into **Gramps**, check the relationships, save as `.gramps`.
3. Keep `tree.files/` next to the `.ged` — the references are relative.
4. Keep the `.at5`: it is the most complete carrier, and any SQLite tool can read it.

## Sources

- [Agelong Tree downloads, including Linux and macOS builds](https://genery.com/ru/download/)
- [Agelong Tree 5 — GEDCOM export (ru)](https://genery.com/wiki/ru:file_gedcom)
- [Agelong Tree — GEDCOM (en)](https://genery.com/wiki/en:file_gedcom)
- [Getting a GEDCOM out of Agelong Tree 5](https://gedcom.familio.org/help/agelong_tree/) · [version 6](https://gedcom.familio.org/help/agelong_tree_6/)
- [Agelong Tree on Wikipedia (ru)](https://ru.wikipedia.org/wiki/Древо_Жизни_(программа))
- [Agelong Tree 4.0 — Tamura Jones](https://www.tamurajones.net/AgelongTree4.0.xhtml)
