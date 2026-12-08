#!/usr/bin/env bash
# Write a restorable snapshot of the tree.
#   ./backup.sh            snapshot into data/backup/
#   ./backup.sh -l "note"  label it, so the reason survives with the file
#
# KEEP_BACKUPS=N keeps the newest N archives and deletes the rest, which is what
# gives an unattended nightly run a ceiling. Unset it and nothing is deleted:
# a snapshot taken by hand was taken for a reason, and the scheduled job is the
# only caller that needs a limit. See "Backups" in the README.
#
# The archive holds the whole database plus everything under data/media: the
# photographs uploaded through the web interface, and those a conversion script
# put there. Agelong's own photographs are not copied — they stay in the
# read-only directory MEDIA_DIR points at, which is their original home, and on
# this side its mount point is an empty directory.
#
# So an archive is enough to restore this machine, but not to populate a new
# one. The last line printed says how many photographs the tree refers to that
# the archive does not carry; see "Moving to another machine" in the README.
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
mv "$STAGE/.check" "$STAGE/.export"

mkdir -p "$STAGE/uploads"
# Everything under data/media, subdirectories included: a conversion script may
# have put photographs in one, and before this was recursive they were in no
# backup at all. -r rather than -a because files written by the container are
# owned by root and their ownership is not worth preserving.
cp -r data/media/. "$STAGE/uploads/"
UPLOADS=$(find "$STAGE/uploads" -type f | wc -l)

# What the tree refers to, against what the archive carries, so a shortfall is
# visible rather than discovered at restore time.
MISSING=$(python3 - "$STAGE/.export" "$STAGE/uploads" <<'EOF'
import collections, gzip, sys, xml.etree.ElementTree as ET
from pathlib import Path
raw = Path(sys.argv[1]).read_bytes()
root = ET.fromstring(gzip.decompress(raw) if raw[:2] == b"\x1f\x8b" else raw)
ns = root.tag.split("}")[0].strip("{") if "}" in root.tag else None
tag = lambda x: f"{{{ns}}}{x}" if ns else x
have = {str(p.relative_to(sys.argv[2])) for p in Path(sys.argv[2]).rglob("*") if p.is_file()}
gaps = collections.Counter()
objs = root.find(tag("objects"))
for o in (objs if objs is not None else []):
    f = o.find(tag("file"))
    if f is not None and f.get("src", "") not in have:
        src = f.get("src", "")
        gaps[src.split("/")[0] if "/" in src else "(top level)"] += 1
print("; ".join(f"{v} under {k}/" for k, v in gaps.most_common()) if gaps else "")
EOF
)

printf 'taken: %s\npeople: %s\nphotographs: %s\nnot carried: %s\nlabel: %s\n' \
  "$(date -Iseconds)" "$PEOPLE" "$UPLOADS" "${MISSING:-—}" "${LABEL:-—}" \
  > "$STAGE/manifest.txt"

mkdir -p data/backup
OUT="data/backup/tree-$STAMP.tar.gz"
tar -czf "$OUT" -C "$STAGE" tree.gramps uploads manifest.txt
echo "$OUT  —  $PEOPLE people, $UPLOADS photographs, $(du -h "$OUT" | cut -f1)"
echo "restore with: ./setup.sh --reset --from $OUT"
if [ -n "$MISSING" ]; then
  echo "NOT in this archive: $MISSING — see the README on moving machines"
fi

# Rotation runs last, and only here: everything above either succeeded or the
# script exited, so a failed backup can never cost an old one. The pattern is
# what this script itself writes, so hand-labelled .gramps exports kept in the
# same directory are left alone.
# A glob rather than `ls -t`: the stamped names sort chronologically by
# construction, so the oldest are simply the first, and the date in the name
# beats an mtime that a copy between machines would have reset.
KEEP="${KEEP_BACKUPS:-0}"
if [ "$KEEP" -gt 0 ]; then
  ARCHIVES=(data/backup/tree-*.tar.gz)
  while [ "${#ARCHIVES[@]}" -gt "$KEEP" ]; do
    rm -f "${ARCHIVES[0]}" && echo "rotated out: ${ARCHIVES[0]}"
    ARCHIVES=("${ARCHIVES[@]:1}")
  done
fi
