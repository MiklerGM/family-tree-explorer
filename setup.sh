#!/usr/bin/env bash
# Bring up Gramps Web and import the GEDCOM named by GED_FILE.
#   ./setup.sh          start; leaves existing data untouched
#   ./setup.sh --reset  drop the volumes and import from scratch
set -euo pipefail
cd "$(dirname "$0")"

[ -f .env ] || { echo "no .env — copy .env.example and adjust"; exit 1; }
set -a; . ./.env; set +a
PORT="${PORT:-8080}"
GED_FILE="${GED_FILE:-data/tree.ged}"
URL="http://localhost:$PORT"
CRED=data/credentials.txt

[ -f "$GED_FILE" ] || { echo "GEDCOM not found: $GED_FILE"; exit 1; }
[ "${1:-}" = "--reset" ] && docker compose down -v

# grampsweb and celery both create the tree on startup, which yields two trees
# with the same name. Start the web service alone, wait for it, then the rest.
docker compose up -d grampsweb_redis grampsweb
until [ "$(curl -s -o /dev/null -w %{http_code} "$URL/")" = "200" ]; do sleep 3; done
docker compose up -d

api() {
  docker compose exec -T -e GRAMPSWEB_SECRET_KEY="$(docker compose exec -T grampsweb cat /app/secret/secret)" \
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

TASK=$(curl -s -X POST "$URL/api/importers/ged/file" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: text/plain" --data-binary "@$GED_FILE" |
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
