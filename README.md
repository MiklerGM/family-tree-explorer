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
archive that does: the full database export together with everything under
`data/media`, which lives nowhere else.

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
Back that directory up where it lives. `backup.sh` prints, and the manifest
records, how many referenced photographs the archive does not carry; see
*Moving to another machine*.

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

Gramps Web listens on `127.0.0.1:8080` only. On a development machine the Vite
proxy reaches it there; on a server the way in is Caddy. See *Serving it from a
server* below.

## Serving it from a server

The `caddy` service puts both interfaces on one origin and gets its own
certificate, so there is no separate nginx or certbot to keep running:

| path | served by |
|------|-----------|
| `/` | Gramps Web — the editing interface, and `/api` under it |
| `/tree/` | the explorer, built into the Caddy image |

One origin is what lets the explorer call `/api/...` with no CORS and no token
baked into the bundle — the same arrangement the Vite proxy gives in
development.

Point the hostname's A record at the server, open ports 80 and 443, then:

```bash
echo 'SITE_ADDRESS=tree.example.org'      >> .env
echo 'BASE_URL=https://tree.example.org/' >> .env
docker compose up -d --build
```

Changing the explorer means rebuilding that image: `docker compose up -d --build caddy`.

`SITE_ADDRESS` is the only knob, and the Caddyfile needs no editing for any of
these:

| value | port | TLS | answers for |
|---|---|---|---|
| `:80` (the default) | 80 | none | any hostname |
| `http://tree.example.org` | 80 | none | that hostname only |
| `tree.example.org` | 80 and 443 | Let's Encrypt, automatic | that hostname only |

The first two were checked by running them: with a hostname in the value,
a request carrying any other `Host` is served nothing. Without TLS passwords
cross the network in the clear, so the plain-HTTP values suit a trusted network
or a first run before the firewall is open, not a public address.

### Behind NAT, without giving up the host's privileged ports

The CA connects to the public port 80 or 443; which port this host publishes is
its own business. So forward them on the router and Caddy still manages its own
certificate:

```bash
CADDY_HTTP=8081:80
CADDY_HTTPS=8444:443
SITE_ADDRESS=tree.example.org
```

with the router mapping public 80 to this host's 8081 and public 443 to 8444.
Note the absence of `127.0.0.1:` — a forward from the router arrives on a
routable interface, so a loopback-only bind would find nothing listening.

### Behind a reverse proxy that already exists

By default Caddy publishes the machine's 80 and 443, which is only right when
nothing else wants them. If the server already terminates TLS for other things,
do not stack two certificate managers: give this stack an unprivileged loopback
port and point the existing proxy at it.

```bash
CADDY_HTTP=127.0.0.1:8081:80
CADDY_HTTPS=127.0.0.1:8444:443
SITE_ADDRESS=:80
BASE_URL=https://tree.example.org/
```

Then one rule in the front proxy, forwarding everything to `127.0.0.1:8081`.

This is the shape to prefer for an internet-facing deployment, because it keeps
two concerns apart. The edge proxy owns TLS, the hostnames and the access
policy, and serves whatever else the machine runs. This stack owns one port and
knows nothing about any of that.

Caddy stays inside the stack even so, and earns it: it serves the built
explorer and puts it on the same origin as the API. Hand that job to the edge
instead and the edge has to know where `dist` was built to, which paths are
static and which belong to Gramps Web — the app's internals leaking into the
machine's shared configuration. One port leaks nothing.

**Keeping outsiders out is the edge's job, not the application's.** This is an
intranet service that happens to be reachable through a controlled door, and
deciding who may come through that door is what the outward-facing proxy is
for. Consistently with that, `gramps-webapi` reads no `X-Forwarded-For` and
installs no ProxyFix: it sees the proxy's address and makes no decision from
it. Worth knowing for one reason only — its rate limits are therefore
collective rather than per-client, the 1/second on `/api/token/` included.

The path split is arranged so such a rule is easy to write. The explorer lives
under `/tree/` and calls `/api/`; everything else is Gramps Web's own editing
interface. So an edge that allows `/tree/*` and `/api/*` from outside and
leaves the rest to the local network publishes the tree for reading without
putting the editing interface on the internet at all.

If the edge is nginx rather than Caddy, check its body-size limit before
importing or uploading anything: the default is around a megabyte, which is
smaller than a tree export or a photograph. Caddy imposes no such limit.

## Moving to another machine

A backup archive restores *this* machine. It does not populate a new one,
because the tree refers to photographs from three places and the archive
carries only two of them:

| referenced as | how many | lives in | in the archive |
|---|---|---|---|
| `(top level)` | 15 | `data/media/` | yes |
| `fidelman/` | 121 | `data/media/fidelman/` | yes |
| `tree.files/` | 170 | `MEDIA_DIR`, outside the repository | **no** |

`backup.sh` prints what it left behind, and records it in the archive's
manifest, so the gap is visible before the restore rather than after.

Four things have to travel. Only the first is in git:

1. **The repository.** `git clone https://github.com/MiklerGM/family-tree-explorer`
   — it carries no family data, by design (see `.gitignore`).
2. **`.env`** — gitignored, so copy it by hand. `SECRET_KEY` has to be set or
   Compose refuses to start. Point `MEDIA_DIR` at wherever step 4 landed.
3. **A fresh backup**, made with `./backup.sh`.
4. **The originals `MEDIA_DIR` points at**, which no backup contains:
   `tar -czf originals.tar.gz -C ../drevo tree.files`

On the new machine they belong in `data/originals/`, not in a home directory
and not in `/tmp`, which on many systems is tmpfs and is emptied on reboot.
`data/` is gitignored, so the whole project stays one directory to move. Keep
them out of `data/media`: `backup.sh` copies that whole tree, and 114 MB of
unchanging originals in every snapshot is waste.

Do not copy `data/credentials.txt`: `setup.sh` writes a new one, and an
internet-facing machine is better off with its own owner password. Then, on the
new machine:

```bash
mkdir -p data/originals
tar -xzf originals.tar.gz -C data/originals     # -> data/originals/tree.files
./setup.sh --reset --from data/backup/tree-STAMP.tar.gz
```

`setup.sh` brings the whole stack up, Caddy included, and builds the explorer
image on the way. A later `docker compose up -d --build` is only needed when
the explorer itself changes.

The restore reports how many people and photographs came back; compare it with
the archive's manifest before opening the firewall.

## Accounts and what each one sees

Self-registration is switched off (`GRAMPSWEB_REGISTRATION_DISABLED`), because
otherwise anyone who finds the site can create an account. Accounts are made by
hand:

```bash
docker compose exec grampsweb python3 -m gramps_webapi \
  --config /app/config/config.cfg user add NAME PASSWORD --role 0
```

The roles that matter here:

| `--role` | name | sees | can |
|---|---|---|---|
| 0 | guest | public records only | read |
| 1 | member | everything, private included | read |
| 3 | editor | everything | edit, delete |
| 4 | owner | everything | the above, plus manage users and import |

Giving relatives role 0 and keeping role 4 for yourself is the usual split.
Role 0 is the only one without the `ViewPrivate` permission, and every object
endpoint runs through Gramps' private proxy for anyone lacking it. The explorer
drops people it cannot see rather than drawing a gap where they were.

**That filter only works on records actually marked private.** A fresh import
marks nothing, so until the flag is set, a guest and the owner see the same
tree — including living relatives' names, dates and photographs. Decide what
should be visible before the hostname goes live.
