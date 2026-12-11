#!/data/data/com.termux/files/usr/bin/sh
# Step 95: stop the POS server started by start-termux.sh (also when it was started at phone boot).
cd "$(dirname "$0")" || exit 1
PIDFILE=".termux-loop.pid"
PID="$(cat "$PIDFILE" 2>/dev/null)"
if [ -z "$PID" ] || ! kill -0 "$PID" 2>/dev/null; then
  rm -f "$PIDFILE"
  echo "The POS server is not running."
  exit 0
fi
kill "$PID"
i=0
while kill -0 "$PID" 2>/dev/null && [ "$i" -lt 20 ]; do
  sleep 1
  i=$((i + 1))
done
if kill -0 "$PID" 2>/dev/null; then
  echo "Did not stop in 20 seconds. Try:  kill -9 $PID"
  exit 1
fi
echo "POS server stopped."
