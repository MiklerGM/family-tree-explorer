#!/usr/bin/env bash
# Write a restorable snapshot of the tree.
#   ./backup.sh            snapshot into data/backup/
#   ./backup.sh -l "note"  label it, so the reason survives with the file
#
# The archive holds the whole database plus the photographs that exist nowhere
# else: the ones uploaded through the web interface, which Gramps stores under
# their checksum. Agelong's own photographs are not copied — they stay in the
# read-only directory MEDIA_DIR points at, which is their original home.
set -euo pipefail
cd "$(dirname "$0")"

LABEL=""
[ "${1:-}" = "-l" ] && { LABEL="$2"; shift 2; }

[ -f .env ] || { echo "no .env — copy .env.example and adjust"; exit 1; }
set -a; . ./.env; set +a
URL="http://localhost:${PORT:-8080}"
CRED=data/credentials.txt
[ -f "$CRED" ] || { echo "no $CRED — run ./setup.sh first"; exit 1; }

PW=$(awk '/^pass:/{print $2}' "$CRED")
TOKEN=$(curl -s -X POST "$URL/api/token/" -H 'Content-Type: application/json' \
  -d "{\"username\":\"owner\",\"password\":\"$PW\"}" |
  python3 -c "import sys,json;print(json.load(sys.stdin)['access_token'])")

STAMP=$(date +%Y%m%d-%H%M%S)
STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT

curl -sf "$URL/api/exporters/gramps/file" -H "Authorization: Bearer $TOKEN" \
  -o "$STAGE/tree.gramps"
# Refuse to write a snapshot that cannot be read back.
zcat "$STAGE/tree.gramps" > "$STAGE/.check" 2>/dev/null ||
  { echo "the export is not readable — nothing written"; exit 1; }
PEOPLE=$(grep -c '<person ' "$STAGE/.check")
rm "$STAGE/.check"

mkdir -p "$STAGE/uploads"
# Uploads sit at the top of the media directory; MEDIA_MOUNT below it is the
# read-only mount of the Agelong originals.
find data/media -maxdepth 1 -type f -exec cp {} "$STAGE/uploads/" \;
UPLOADS=$(find "$STAGE/uploads" -type f | wc -l)

printf 'taken: %s\npeople: %s\nuploads: %s\nlabel: %s\n' \
  "$(date -Iseconds)" "$PEOPLE" "$UPLOADS" "${LABEL:-—}" > "$STAGE/manifest.txt"

mkdir -p data/backup
OUT="data/backup/tree-$STAMP.tar.gz"
tar -czf "$OUT" -C "$STAGE" tree.gramps uploads manifest.txt
echo "$OUT  —  $PEOPLE people, $UPLOADS uploaded photographs, $(du -h "$OUT" | cut -f1)"
echo "restore with: ./setup.sh --reset --from $OUT"
