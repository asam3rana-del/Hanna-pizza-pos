#!/data/data/com.termux/files/usr/bin/sh
# Step 94/95: start the POS server on an Android phone (Termux). Run with:  sh start-termux.sh
# - keeps the phone awake for Termux (wakelock) so the server is not put to sleep
# - starts the server again by itself if it ever stops or crashes
# - Step 96: every 6 hours the backup files are also copied to the phone's Downloads (copy-backup-termux.sh)
# - Step 95: only one copy can run; one Ctrl + C (or  sh stop-termux.sh ) stops it cleanly
# - Step 112: if the server keeps stopping within 30 seconds, the wait before each new try doubles (3, 6, 12 ... up to 60 s) instead
#   of hammering the phone every 3 seconds forever; and logs/termux-boot.log (written by the boot script, Step 95) is cut back to
#   its newest 512 KB whenever it passes 1 MB, so a crash loop cannot fill the phone.
cd "$(dirname "$0")" || exit 1
PIDFILE=".termux-loop.pid"
mkdir -p logs

if [ -f "$PIDFILE" ]; then
  OLD="$(cat "$PIDFILE" 2>/dev/null)"
  if [ -n "$OLD" ] && kill -0 "$OLD" 2>/dev/null; then
    if [ ! -r "/proc/$OLD/cmdline" ] || grep -q start-termux "/proc/$OLD/cmdline" 2>/dev/null; then
      echo "The POS server is already running (pid $OLD)."
      echo "To stop it:  sh stop-termux.sh"
      exit 0
    fi
  fi
fi
echo $$ > "$PIDFILE"

NODE_PID=""
SLEEP_PID=""
COPY_PID=""

# Step 112: keep logs/termux-boot.log small. It is only written when the phone's boot script started us (Step 95); written to with
# >> by that script, so it is cut IN PLACE (same file, new lines keep going to the end).
trim_boot_log() {
  F="logs/termux-boot.log"
  [ -f "$F" ] || return 0
  SZ="$(wc -c < "$F" 2>/dev/null | tr -d ' ')"
  if [ "${SZ:-0}" -gt 1048576 ]; then
    tail -c 524288 "$F" 2>/dev/null | sed '1d' > "$F.tmp" && cat "$F.tmp" > "$F"
    rm -f "$F.tmp"
  fi
}
RESTART_BASE="${PIZZA_RESTART_DELAY:-3}"; RESTART_MAX="${PIZZA_RESTART_MAX:-60}"; STABLE_SECS="${PIZZA_STABLE_SECS:-30}"; FAILS=0
stop() {
  [ -n "$COPY_PID" ] && kill "$COPY_PID" 2>/dev/null
  [ -n "$SLEEP_PID" ] && kill "$SLEEP_PID" 2>/dev/null
  if [ -n "$NODE_PID" ]; then
    kill "$NODE_PID" 2>/dev/null
    wait "$NODE_PID" 2>/dev/null
  fi
  rm -f "$PIDFILE"
  echo "POS server stopped."
  exit 0
}
trap stop INT TERM HUP

termux-wake-lock 2>/dev/null
( trap 'kill $SP 2>/dev/null; exit 0' TERM INT HUP
  while true; do sleep 600 & SP=$!; wait $SP; sh copy-backup-termux.sh quiet; trim_boot_log; sleep 21000 & SP=$!; wait $SP; done ) &
COPY_PID=$!
echo "Starting Pizza POS server. Stop it with Ctrl + C (or: sh stop-termux.sh)."
while true; do
  trim_boot_log
  T0="$(date +%s)"
  node server.js &
  NODE_PID=$!
  wait "$NODE_PID"
  NODE_PID=""
  T1="$(date +%s)"
  # Step 112: stopped again soon after starting = something is wrong; wait longer each time (base, 2x, 4x ... up to the max).
  if [ $((T1 - T0)) -lt "$STABLE_SECS" ]; then FAILS=$((FAILS + 1)); else FAILS=0; fi
  DELAY="$RESTART_BASE"; i=1
  while [ "$i" -lt "$FAILS" ] && [ "$DELAY" -lt "$RESTART_MAX" ]; do DELAY=$((DELAY * 2)); i=$((i + 1)); done
  [ "$DELAY" -gt "$RESTART_MAX" ] && DELAY="$RESTART_MAX"
  echo ""
  if [ "$FAILS" -ge 2 ]; then
    echo "Server stopped again within $STABLE_SECS seconds ($FAILS times in a row). Trying again in $DELAY seconds. Read the newest file in the logs folder to see why."
  else
    echo "Server stopped. Starting again in $DELAY seconds... (Ctrl + C now to quit)"
  fi
  sleep "$DELAY" &
  SLEEP_PID=$!
  wait "$SLEEP_PID"
  SLEEP_PID=""
done
