#!/data/data/com.termux/files/usr/bin/sh
# Step 97 (+104): put a backup back as the live database (pizza.db), on a phone running the server in Termux.
#   sh restore-backup-termux.sh              (shows the backups you can use, changes nothing)
#   sh restore-backup-termux.sh latest       (newest backup)
#   sh restore-backup-termux.sh 3            (number from the list)
#   sh restore-backup-termux.sh pizza-2026-10-05_0400-auto.db   (by name)
# Looks in the phone's Downloads/pizza-pos-backups (Step 96) and in ./backups. Step 104: the safety copies that
# update-termux.sh (before-update-...) and this script (before-restore-...) make in ./backups are listed too, after the
# normal backups, so a bad update or a wrong restore can be undone from here. "latest" is always the newest normal backup.
# The server must be stopped first (sh stop-termux.sh). The current pizza.db is saved
# to backups/before-restore-<date>.db first (newest 5 of those are kept), so a wrong choice can be undone.
cd "$(dirname "$0")" || exit 1
PIDFILE=".termux-loop.pid"
KEEP_SAFETY=5

if [ -n "$PIZZA_BACKUP_DIR" ]; then
  PHONE_DIR="$PIZZA_BACKUP_DIR"
else
  PHONE_DIR="$HOME/storage/downloads/pizza-pos-backups"
fi

# one line per backup: "<name> <full path>", newest first, same name only once
LIST="$(mktemp 2>/dev/null || echo ".restore-list.tmp")"
trap 'rm -f "$LIST"' EXIT
for d in "$PHONE_DIR" "backups"; do
  [ -d "$d" ] || continue
  for f in "$d"/pizza-*.db; do
    [ -f "$f" ] || continue
    echo "$(basename "$f") $f"
  done
done | sort -r | awk '!seen[$1]++' > "$LIST"
for f in backups/before-update-*.db; do [ -f "$f" ] && echo "$(basename "$f") $f"; done | sort -r >> "$LIST"
for f in backups/before-restore-*.db; do [ -f "$f" ] && echo "$(basename "$f") $f"; done | sort -r >> "$LIST"

if [ ! -s "$LIST" ]; then
  echo "No backups found."
  echo "Looked in: $PHONE_DIR"
  echo "      and: $(pwd)/backups"
  if [ -z "$PIZZA_BACKUP_DIR" ] && [ ! -d "$HOME/storage/downloads" ]; then
    echo "Phone storage is not allowed yet. Run  termux-setup-storage  once, allow, then try again."
  fi
  exit 1
fi

if [ -z "$1" ]; then
  echo "Backups you can restore (newest first):"
  i=0; HIDDEN=0
  while read -r name path; do
    i=$((i + 1))
    note=""
    case "$name" in
      before-update-*) note="  <- safety copy made before an update" ;;
      before-restore-*) note="  <- safety copy made before a restore" ;;
      *) if [ "$i" -gt 15 ]; then HIDDEN=$((HIDDEN + 1)); continue; fi ;;
    esac
    size=$(wc -c < "$path" 2>/dev/null | tr -d ' ')
    echo "  $i) $name  ($((size / 1024)) KB)$note"
  done < "$LIST"
  [ "$HIDDEN" -eq 0 ] || echo "  ($HIDDEN older backups are not shown; restore one by its file name)"
  echo ""
  echo "To restore one:  sh restore-backup-termux.sh latest   (or a number, or a name)"
  exit 0
fi

# pick the file
PICK=""
case "$1" in
  latest) PICK="$(head -n 1 "$LIST" | cut -d' ' -f2-)" ;;
  *[!0-9]*) PICK="$(awk -v n="$1" '$1 == n { sub(/^[^ ]+ /, ""); print; exit }' "$LIST")" ;;
  *) PICK="$(sed -n "${1}p" "$LIST" | cut -d' ' -f2-)" ;;
esac
if [ -z "$PICK" ] || [ ! -f "$PICK" ]; then
  echo "Could not find '$1'. Run  sh restore-backup-termux.sh  to see the list."
  exit 1
fi
NAME="$(basename "$PICK")"

# it must be a real SQLite file
if [ ! -s "$PICK" ] || [ "$(head -c 15 "$PICK" 2>/dev/null)" != "SQLite format 3" ]; then
  echo "$NAME is not a valid database file (empty or damaged). Pick another one."
  exit 1
fi

# the server must not be running
RUNNING=""
if [ -f "$PIDFILE" ]; then
  OLD="$(cat "$PIDFILE" 2>/dev/null)"
  if [ -n "$OLD" ] && kill -0 "$OLD" 2>/dev/null; then RUNNING="yes"; fi
fi
if [ -z "$RUNNING" ] && command -v pgrep >/dev/null 2>&1 && pgrep -f "node server.js" >/dev/null 2>&1; then
  RUNNING="yes"
fi
if [ -n "$RUNNING" ]; then
  echo "The POS server is running. Stop it first:  sh stop-termux.sh"
  echo "(If it still shows as running: close Termux completely and open it again.)"
  exit 1
fi

echo "Restore  $NAME"
echo "  from   $PICK"
echo "This REPLACES everything in the live database (orders, menu, staff, stock) with that backup."
echo "The current database is saved first, so you can undo this."
printf "Type YES (capital letters) to continue: "
read -r ANSWER
if [ "$ANSWER" != "YES" ]; then
  echo "Cancelled. Nothing was changed."
  exit 0
fi

# save the current database
mkdir -p backups || exit 1
if [ -f pizza.db ]; then
  STAMP="$(date +%Y-%m-%d_%H%M%S)"
  SAFE="backups/before-restore-$STAMP.db"
  cp pizza.db "$SAFE" || { echo "Could not save the current database. Nothing was changed."; exit 1; }
  echo "Current database saved as $SAFE"
  ls -1 backups/before-restore-*.db 2>/dev/null | sort | head -n -$KEEP_SAFETY 2>/dev/null | while read -r old; do rm -f "$old"; done
fi

# put the backup in place (copy to a temp name first, then rename)
cp "$PICK" pizza.db.restoring || { rm -f pizza.db.restoring; echo "Copy failed. Nothing was changed."; exit 1; }
rm -f pizza.db-wal pizza.db-shm
mv pizza.db.restoring pizza.db || { echo "Could not put the backup in place."; exit 1; }
echo "Done. Restored $NAME."
echo "Start the server again:  sh start-termux.sh"
