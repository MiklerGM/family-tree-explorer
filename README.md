# Family tree: Gramps Web + Explorer

Self-hosted [Gramps Web](https://www.grampsweb.org/) with scripted setup and GEDCOM
import, plus **Explorer** — a custom viewer that puts the whole family graph on one
canvas. Explorer is currently documentation only; see [explorer/](explorer/).

Family data is never committed. Everything private lives in `data/`, which is
ignored in full.

## Requirements

Docker with Compose v2, `curl`, `python3`, and `bash`.

## Quick start

```bash
cp .env.example .env     # adjust PORT, TREE_NAME, MEDIA_DIR, MEDIA_MOUNT, GED_FILE
mkdir -p data
cp /path/to/your.ged data/tree.ged
./setup.sh
```

The script starts the stack, creates a tree, adds an `owner` account with a
generated password, and imports the GEDCOM. Credentials are written to
`data/credentials.txt` (mode 600, ignored by git). Change the password after the
first login.

`./setup.sh --reset` drops the volumes and imports from scratch.

## Backups

Once a tree has been edited in the web interface it exists only in the database
volume, and `data/tree.ged` no longer describes it. `./backup.sh` writes an
archive that does: the full database export together with the photographs that
were uploaded rather than imported, which live nowhere else.

```bash
./backup.sh -l "why this one matters"
./setup.sh --reset --from data/backup/tree-20260101-120000.tar.gz
```

The archive refuses to be written if the export cannot be read back, and it
carries a manifest naming the date, the number of people and the label. Restore
replaces the tree entirely; it was tested by restoring onto a separate stack and
comparing object counts, photographs and sources against the original.

Photographs that came from an Agelong archive are not copied into the backup —
they are read-only in the directory `MEDIA_DIR` points at, which is their home.
Back that directory up where it lives.

## Layout

```
.
├── docker-compose.yml   Gramps Web, celery worker, valkey
├── setup.sh             start, create the owner account, import a tree
├── backup.sh            snapshot the database and the uploaded photographs
├── .env.example         configuration template
├── at5/                 Agelong Tree .at5 -> GEDCOM converter and format notes
├── docs/                method notes: building a tree from a narrative source
├── explorer/            custom graph viewer: requirements, architecture, backlog
└── data/                everything private — gitignored in full
    ├── tree.ged         GEDCOM to import
    ├── backup/          snapshots from backup.sh
    ├── media/           media root bind-mounted to /app/media
    ├── credentials.txt  generated owner account
    └── graph.*          generated relationship graphs
```

## Media files

GEDCOM `FILE` paths are relative, e.g. `2 FILE tree.files/photo.jpg`. Point
`MEDIA_DIR` at the directory holding the photos and set `MEDIA_MOUNT` to the
prefix used inside the GEDCOM. `MEDIA_DIR` may live outside the repository,
which is the recommended way to keep photos out of git.

## The whole-database graph

The Gramps Web UI draws charts relative to the active person. For a graph of the
entire database, use the `rel_graph` report with `filter=0` (entire database).
Option values must be strings — `{"filter":0}` returns HTTP 422.

```bash
TOKEN=$(curl -s -X POST localhost:8080/api/token/ -H 'Content-Type: application/json' \
  -d '{"username":"owner","password":"..."}' | python3 -c 'import sys,json;print(json.load(sys.stdin)["access_token"])')

curl -sG localhost:8080/api/reports/rel_graph/file -H "Authorization: Bearer $TOKEN" \
  --data-urlencode 'options={"filter":"0","color":"filled"}' -o data/graph.dot
```

The report output pins `size` and `ratio=fill`, which squeezes the whole database
onto one printed page, and its SVG converts text to glyph outlines. Strip both
attributes and render locally to keep names as real, searchable text:

```bash
sed -e 's/^  size=.*//' -e 's/^  ratio=.*//' data/graph.dot | dot -Tsvg -o data/graph.svg
```

`rankdir=LR` is considerably more compact than the default `TB`; on a 213-node
graph the aspect ratio is 1.14:1 versus 12.41:1.

## Converting from Agelong Tree

`.at5` files are plain SQLite. [`at5/`](at5/) holds a converter to GEDCOM and a
description of the format, reconstructed from the distribution's localization
files. The `.at5` database itself stays outside the repository.

```bash
python3 at5/at5_to_gedcom.py /path/to/tree.at5 > data/tree.ged
```

## Notes

The Compose project name is pinned to `family-tree-explorer`. Without it the name would be
derived from the directory name, and renaming the directory would orphan the
named volumes.

Port 8080 listens on all interfaces and there is no TLS. Put the stack behind a
reverse proxy with HTTPS before exposing it beyond the local machine.
