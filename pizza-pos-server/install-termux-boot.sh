#!/data/data/com.termux/files/usr/bin/sh
# Step 95: make the POS server start by itself when the phone restarts.
#   sh install-termux-boot.sh          (turn on)
#   sh install-termux-boot.sh remove   (turn off)
# Needs the "Termux:Boot" app (same source as Termux, F-Droid), opened ONCE after installing.
cd "$(dirname "$0")" || exit 1
DIR="$(pwd)"
BOOTDIR="$HOME/.termux/boot"
FILE="$BOOTDIR/pizza-pos.sh"
if [ "$1" = "remove" ]; then
  rm -f "$FILE"
  echo "Removed. The server will no longer start at phone boot."
  exit 0
fi
mkdir -p "$BOOTDIR" "$DIR/logs"
cat > "$FILE" <<EOS
#!/data/data/com.termux/files/usr/bin/sh
# Written by install-termux-boot.sh (Pizza POS)
termux-wake-lock
sleep 15
cd "$DIR" || exit 1
sh start-termux.sh >> logs/termux-boot.log 2>&1
EOS
chmod +x "$FILE"
echo "Done. After a phone restart the server starts by itself (about 30 seconds after boot)."
echo "Now: install Termux:Boot, open it once, and set Termux battery to Unrestricted."
echo "Log: $DIR/logs/termux-boot.log   Stop: sh stop-termux.sh"
