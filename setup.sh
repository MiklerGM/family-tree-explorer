#!/usr/bin/env bash
# Bring up Gramps Web and import the tree named by GED_FILE.
#   ./setup.sh                      start; leaves existing data untouched
#   ./setup.sh --reset              drop the volumes and import from scratch
#   ./setup.sh --reset --from FILE  import FILE instead: a .ged, a .gramps, or
#                                   an archive from ./backup.sh, which carries
#                                   the uploaded photographs as well
set -euo pipefail
cd "$(dirname "$0")"

RESET=""; FROM=""
while [ $# -gt 0 ]; do
  case "$1" in
    --reset) RESET=1; shift;;
    --from) FROM="$2"; shift 2;;
    *) echo "unknown argument: $1"; exit 1;;
  esac
done

[ -f .env ] || { echo "no .env — copy .env.example and adjust"; exit 1; }
set -a; . ./.env; set +a
[ -n "${SECRET_KEY:-}" ] || { echo "set SECRET_KEY in .env (openssl rand -base64 32)"; exit 1; }
PORT="${PORT:-8080}"
GED_FILE="${FROM:-${GED_FILE:-data/tree.ged}}"
URL="http://localhost:$PORT"
CRED=data/credentials.txt

[ -f "$GED_FILE" ] || { echo "not found: $GED_FILE"; exit 1; }

# Docker creates a missing bind-mount source as root:root, and the restore
# below then cannot write into it. Make both before anything starts, owned by
# whoever is running this.
ORIGINALS="${MEDIA_DIR:-./data/originals/files}"
mkdir -p data/media "$ORIGINALS"
# An empty originals directory is not an error — a plain GEDCOM needs none —
# but left unsaid it looks like the import lost the photographs.
if [ "$(find "$ORIGINALS" -type f | wc -l)" = 0 ]; then
  echo "note: $ORIGINALS holds no files, so photographs referenced as" \
       "${MEDIA_MOUNT:-files}/… will not load. See \"Moving to another" \
       "machine\" in the README."
fi

# An archive from backup.sh holds the database export next to the photographs
# that were uploaded rather than imported; both have to come back.
UPLOADS=""
case "$GED_FILE" in
  *.tar.gz)
    STAGE=$(mktemp -d); trap 'rm -rf "$STAGE"' EXIT
    tar -xzf "$GED_FILE" -C "$STAGE"
    [ -f "$STAGE/manifest.txt" ] && sed "s/^/  /" "$STAGE/manifest.txt" || true
    UPLOADS="$STAGE/uploads"
    GED_FILE="$STAGE/tree.gramps";;
esac
case "$GED_FILE" in
  *.gramps) FORMAT=gramps; CTYPE=application/x-gramps;;
  *)        FORMAT=ged;    CTYPE=text/plain;;
esac

# --reset recreates the accounts as well, so anyone signed in has to sign in
# again. The token signing key is pinned in .env and survives.
[ -n "$RESET" ] && docker compose down -v

# grampsweb and celery both create the tree on startup, which yields two trees
# with the same name. Start the web service alone, wait for it, then the rest.
docker compose up -d grampsweb_redis grampsweb
until [ "$(curl -s -o /dev/null -w %{http_code} "$URL/")" = "200" ]; do sleep 3; done
docker compose up -d

# The CLI builds the app itself and needs the signing key; it comes from .env,
# the same value the running container uses.
api() {
  docker compose exec -T -e GRAMPSWEB_SECRET_KEY="$SECRET_KEY" \
    grampsweb python3 -m gramps_webapi "$@"
}
TREE=$(api tree list 2>/dev/null | tail -1 | awk '{print $1}')

# Gramps Web keeps the database mediapath empty and resolves media through
# MEDIA_BASE_DIR, but the GEDCOM importer only looks next to the .ged file and
# in the database mediapath. Without this every photo produces a "Could not
# import ..." note. Setting mediapath hits the branch that returns a RELATIVE
# path; the branch matching next to the .ged would store absolute paths and
# break media once the upload directory is gone.
docker compose exec -T grampsweb python3 -c "
from gramps.gen.db.utils import make_database
db = make_database('sqlite'); db.load('/root/.gramps/grampsdb/$TREE', update=False)
db.set_mediapath('/app/media'); db.close()" 2>/dev/null

if [ ! -f "$CRED" ]; then
  PW=$(python3 -c "import secrets,string;print(''.join(secrets.choice(string.ascii_letters+string.digits) for _ in range(16)))")
  printf 'user: owner\npass: %s\nurl:  %s\n' "$PW" "$URL" > "$CRED"
  chmod 600 "$CRED"
fi
PW=$(awk '/^pass:/{print $2}' "$CRED")
api user add owner "$PW" --fullname Owner --role 4 --tree "$TREE" 2>/dev/null || echo "user 'owner' already exists"

TOKEN=$(curl -s -X POST "$URL/api/token/" -H 'Content-Type: application/json' \
  -d "{\"username\":\"owner\",\"password\":\"$PW\"}" | python3 -c "import sys,json;print(json.load(sys.stdin)['access_token'])")

# Uploaded photographs are restored before the import so that the media objects
# the export refers to find their files already in place.
if [ -n "$UPLOADS" ] && [ -d "$UPLOADS" ]; then
  cp -r "$UPLOADS/." data/media/
  echo "restored $(find "$UPLOADS" -type f | wc -l) photographs"
fi

TASK=$(curl -s -X POST "$URL/api/importers/$FORMAT/file" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: $CTYPE" --data-binary "@$GED_FILE" |
  python3 -c "import sys,json;print(json.load(sys.stdin)['task']['id'])")
while :; do
  ST=$(curl -s "$URL/api/tasks/$TASK" -H "Authorization: Bearer $TOKEN" |
       python3 -c 'import sys,json;print(json.load(sys.stdin).get("state"))')
  case "$ST" in SUCCESS) break;; FAILURE) echo "import failed"; exit 1;; esac
  sleep 2
done

echo "tree: $TREE"
curl -s "$URL/api/metadata/" -H "Authorization: Bearer $TOKEN" |
  python3 -c "import sys,json;print('imported:',json.load(sys.stdin)['object_counts'])"
echo "open $URL  (credentials in $CRED)"
