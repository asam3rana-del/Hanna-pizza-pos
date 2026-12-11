#!/data/data/com.termux/files/usr/bin/sh
# Step 96: copy the server's backup files to the phone's Downloads folder (outside Termux),
# so the data survives if Termux is cleared or uninstalled.
#   sh copy-backup-termux.sh          (copy now, prints what happened)
#   sh copy-backup-termux.sh quiet    (same, silent unless it fails; used by start-termux.sh)
# Needs  termux-setup-storage  (once). Keeps the newest 14 copies.
cd "$(dirname "$0")" || exit 1
QUIET="$1"
KEEP=14
if [ -n "$PIZZA_BACKUP_DIR" ]; then
  DEST="$PIZZA_BACKUP_DIR"
  mkdir -p "$DEST" || exit 1
else
  if [ ! -d "$HOME/storage/downloads" ]; then
    echo "Phone storage not allowed yet. Run  termux-setup-storage  once, allow, then try again."
    exit 1
  fi
  DEST="$HOME/storage/downloads/pizza-pos-backups"
  mkdir -p "$DEST" || exit 1
fi
N=0
for f in $(ls -1 backups/pizza-*.db 2>/dev/null | sort | tail -n $KEEP); do
  [ -f "$f" ] || continue
  name="$(basename "$f")"
  if [ ! -f "$DEST/$name" ]; then
    cp "$f" "$DEST/$name.tmp" && mv "$DEST/$name.tmp" "$DEST/$name" && N=$((N + 1))
  fi
done
rm -f "$DEST"/*.tmp 2>/dev/null
TOTAL=$(ls -1 "$DEST"/pizza-*.db 2>/dev/null | wc -l)
if [ "$TOTAL" -gt "$KEEP" ]; then
  ls -1 "$DEST"/pizza-*.db | sort | head -n $((TOTAL - KEEP)) | while read -r old; do rm -f "$old"; done
fi
[ "$QUIET" = "quiet" ] || echo "Copied $N new backup(s) to $DEST ($(ls -1 "$DEST"/pizza-*.db 2>/dev/null | wc -l) kept)."
