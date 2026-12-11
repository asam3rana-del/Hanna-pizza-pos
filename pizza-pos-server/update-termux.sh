#!/data/data/com.termux/files/usr/bin/sh
# Step 101 (+103, 105, 106, 107, 108, 109): install a newer Pizza POS zip on the phone WITHOUT touching your data.
#   sh update-termux.sh                 (uses the pizza-pos-full-*.zip with the HIGHEST step number in the phone's Downloads;
#                                        zips without a step number in the name count as lowest, newest file first)
#   sh update-termux.sh /path/to/x.zip  (a zip you name)
#   sh update-termux.sh x.zip force     (also allow an OLDER zip than the one installed)
#   sh update-termux.sh undo            (Step 108: put the PROGRAM back as it was before the last update; data is not touched)
#   sh update-termux.sh status          (Step 109: only LOOKS and changes nothing: installed step, last update, undo ready?, newer zip in Downloads?)
# Stop the server first (sh stop-termux.sh). Kept as they are: pizza.db, printers.json, backup.json, cloud.json,
# cloud-state.json, backups/, logs/, node_modules/. A safety copy of pizza.db goes to backups/before-update-<date>.db (newest 5 kept).
# Step 108: the program files an update replaces are also packed into backups/program-before-update-<date>-step<N>.tar.gz (newest 3 kept) for undo.
ZIP=""; FORCE=""; UNDO=""; STATUS=""
for a in "$@"; do
  if [ "$a" = "force" ]; then FORCE=1
  elif [ "$a" = "undo" ]; then UNDO=1
  elif [ "$a" = "status" ]; then STATUS=1
  else case "$a" in /*) ZIP="$a" ;; *) ZIP="$PWD/$a" ;; esac; fi
done
cd "$(dirname "$0")" || exit 1

# Your data and settings: never replaced by an update, never part of the program copy.
is_data() {
  case "$1" in
    pizza.db|pizza.db-*|printers.json|backup.json|cloud.json|cloud-state.json|*.json.bak|*.json.tmp|check-mute.json|backups|logs|node_modules|installed-version.txt|update-log.txt) return 0 ;;
  esac
  return 1
}

# Step 108: put back the program files saved by the last update (newest backups/program-before-update-*.tar.gz).
undo_program() {
  LASTP="$(ls -1 backups/program-before-update-*.tar.gz 2>/dev/null | sort | tail -n 1)"
  if [ -z "$LASTP" ]; then
    echo "No program copy found in backups/ (every update makes one, starting from step 108). Nothing was changed."; return 1
  fi
  command -v tar >/dev/null 2>&1 || { echo "tar is not installed (pkg install tar). Nothing was changed."; return 1; }
  tar -tzf "$LASTP" >/dev/null 2>&1 || { echo "$LASTP is damaged. Nothing was changed."; return 1; }
  OLD="$(basename "$LASTP" | sed -n 's/.*-step\([0-9][0-9]*\)\.tar\.gz$/\1/p')"
  CUR="$(sed -n 's/.*[Ss]tep *\([0-9][0-9]*\).*/\1/p' version.txt 2>/dev/null | head -n 1)"
  UT=".undo-tmp"; rm -rf "$UT"; mkdir -p "$UT"
  tar -xzf "$LASTP" -C "$UT" 2>/dev/null || { echo "Could not open $LASTP. Nothing was changed."; rm -rf "$UT"; return 1; }
  [ -f "$UT/server.js" ] || { echo "$LASTP does not hold a program (no server.js). Nothing was changed."; rm -rf "$UT"; return 1; }
  NEEDNPM=""; cmp -s package.json "$UT/package.json" || NEEDNPM=1
  N=0
  for p in "$UT"/*; do
    name="$(basename "$p")"
    is_data "$name" && continue
    if [ -d "$p" ]; then rm -rf "./$name"; cp -R "$p" "./$name"; else cp -f "$p" "./$name"; fi
    N=$((N + 1))
  done
  rm -rf "$UT"
  if [ -n "$OLD" ]; then echo "restored-step$OLD" > installed-version.txt; else rm -f installed-version.txt; fi
  echo "$(date '+%Y-%m-%d %H:%M') step ${CUR:-?} -> step ${OLD:-?} (undo, $(basename "$LASTP"))" >> update-log.txt
  tail -n 50 update-log.txt > update-log.tmp 2>/dev/null && mv -f update-log.tmp update-log.txt
  if [ -n "$NEEDNPM" ]; then
    if command -v npm >/dev/null 2>&1; then
      echo "Installing server parts (npm install)..."
      npm install --omit=optional || echo "npm install did not finish. Check the internet and run:  npm install --omit=optional"
    else echo "npm not found. Run  pkg install nodejs  then  npm install --omit=optional"; fi
  fi
  echo "Undone ($N items from $(basename "$LASTP")). Your data was not touched."
  if [ -n "$CUR" ] && [ -n "$OLD" ]; then echo "Program: step $CUR -> step $OLD"; fi
  echo "If the newer step changed your data and this older one cannot read it, put the safety copy back:  sh restore-backup-termux.sh"
  echo "Start the server again:  sh start-termux.sh"
  return 0
}

# Is the POS server (start-termux.sh loop) running right now?
server_running() {
  PIDFILE=".termux-loop.pid"
  [ -f "$PIDFILE" ] || return 1
  OLDP="$(cat "$PIDFILE" 2>/dev/null)"
  if [ -n "$OLDP" ] && kill -0 "$OLDP" 2>/dev/null; then
    if [ ! -r "/proc/$OLDP/cmdline" ] || grep -q start-termux "/proc/$OLDP/cmdline" 2>/dev/null; then return 0; fi
  fi
  return 1
}

# Choose the zip from Downloads: sets ZIP and COUNT. Step 107: the highest step number wins (not the file that happened to be
# saved last); equal numbers: newest file.
pick_zip() {
  DIR="${PIZZA_ZIP_DIR:-$HOME/storage/downloads}"
  if [ -z "$PIZZA_ZIP_DIR" ] && [ ! -d "$DIR" ]; then
    echo "Phone storage not allowed yet. Run  termux-setup-storage  once, allow, then try again."; return 1
  fi
  TAB="$(printf '\t')"
  ZIP="$(ls -1t "$DIR"/pizza-pos-full-*.zip 2>/dev/null | while IFS= read -r f; do
    n="$(basename "$f" | sed -n 's/.*step\([0-9][0-9]*\).*/\1/p')"; printf '%s\t%s\n' "${n:-0}" "$f"
  done | sort -s -t "$TAB" -k1,1nr | head -n 1 | cut -f2-)"
  COUNT="$(ls -1 "$DIR"/pizza-pos-full-*.zip 2>/dev/null | wc -l | tr -d ' ')"
  if [ -z "$ZIP" ]; then echo "No pizza-pos-full-*.zip found in $DIR. Put the new zip in Downloads, or name it:  sh update-termux.sh /path/x.zip"; return 1; fi
  return 0
}

# Step 109: a read-only look at where things stand. Changes nothing, works while the server is running.
status_report() {
  CUR="$(sed -n 's/.*step\([0-9][0-9]*\).*/\1/p' installed-version.txt 2>/dev/null | head -n 1)"
  [ -n "$CUR" ] || CUR="$(sed -n 's/.*[Ss]tep *\([0-9][0-9]*\).*/\1/p' version.txt 2>/dev/null | head -n 1)"
  if [ -n "$CUR" ]; then echo "Installed now: step $CUR"; else echo "Installed now: step unknown (no version.txt)"; fi
  LASTLINE="$(tail -n 1 update-log.txt 2>/dev/null)"
  if [ -n "$LASTLINE" ]; then echo "Last update:   $LASTLINE"; else echo "Last update:   none recorded yet"; fi
  if server_running; then echo "Server:        running (stop it before an update:  sh stop-termux.sh)"; else echo "Server:        stopped"; fi
  LASTP="$(ls -1 backups/program-before-update-*.tar.gz 2>/dev/null | sort | tail -n 1)"
  if [ -n "$LASTP" ]; then
    UO="$(basename "$LASTP" | sed -n 's/.*-step\([0-9][0-9]*\)\.tar\.gz$/\1/p')"
    if [ -n "$UO" ]; then UT="step $UO"; else UT="the older program"; fi
    if [ -n "$UO" ] && [ "$UO" = "$CUR" ]; then echo "Undo:          already done (the program is at step $UO; the copy is still kept)"
    else echo "Undo:          ready, goes back to $UT  (sh update-termux.sh undo)"; fi
  else echo "Undo:          no program copy yet (the next update makes one)"; fi
  ZIP=""; COUNT=""
  if pick_zip >/dev/null 2>&1 && [ -n "$ZIP" ]; then
    ZN="$(basename "$ZIP" | sed -n 's/.*step\([0-9][0-9]*\).*/\1/p')"
    if [ -z "$ZN" ]; then echo "Downloads:     $(basename "$ZIP") (no step number in the name)"
    elif [ -z "$CUR" ]; then echo "Downloads:     $(basename "$ZIP") (step $ZN)"
    elif [ "$ZN" -gt "$CUR" ]; then echo "Downloads:     $(basename "$ZIP") is NEWER (step $ZN). To install:  sh stop-termux.sh  then  sh update-termux.sh"
    elif [ "$ZN" -eq "$CUR" ]; then echo "Downloads:     $(basename "$ZIP") is the same step as installed"
    else echo "Downloads:     newest is $(basename "$ZIP") (step $ZN), older than installed; it would be refused"; fi
  else echo "Downloads:     no pizza-pos-full-*.zip found (or phone storage not allowed yet:  termux-setup-storage)"; fi
  return 0
}

main() {
  if [ -n "$STATUS" ]; then status_report; return $?; fi
  if server_running; then echo "The POS server is running. Stop it first:  sh stop-termux.sh"; return 1; fi
  if [ -n "$UNDO" ]; then undo_program; return $?; fi
  if [ -z "$ZIP" ]; then pick_zip || return 1; fi
  [ -f "$ZIP" ] || { echo "File not found: $ZIP"; return 1; }
  echo "Zip: $ZIP"
  [ "${COUNT:-1}" -gt 1 ] 2>/dev/null && echo "($COUNT zips found in Downloads; using the highest step number. To use another:  sh update-termux.sh /path/x.zip)"
  unzip -tq "$ZIP" >/dev/null 2>&1 || { echo "This zip is damaged or not a zip. Nothing was changed."; return 1; }
  PFX="$(unzip -Z1 "$ZIP" 2>/dev/null | grep 'pizza-pos-server/server\.js$' | head -n 1 | sed 's#server\.js$##')"
  [ -n "$PFX" ] || { echo "This is not a Pizza POS zip (no pizza-pos-server/server.js). Nothing was changed."; return 1; }

  # Step 103: the step numbers come from the file names, and when a name has no number, from version.txt (inside the zip / on the phone).
  NEW="$(basename "$ZIP" | sed -n 's/.*step\([0-9][0-9]*\).*/\1/p')"
  [ -n "$NEW" ] || NEW="$(unzip -p "$ZIP" "${PFX}version.txt" 2>/dev/null | sed -n 's/.*[Ss]tep *\([0-9][0-9]*\).*/\1/p' | head -n 1)"
  CUR="$(sed -n 's/.*step\([0-9][0-9]*\).*/\1/p' installed-version.txt 2>/dev/null | head -n 1)"
  [ -n "$CUR" ] || CUR="$(sed -n 's/.*[Ss]tep *\([0-9][0-9]*\).*/\1/p' version.txt 2>/dev/null | head -n 1)"
  if [ -n "$CUR" ]; then CURT="step $CUR"; else CURT="unknown"; fi
  if [ -n "$NEW" ]; then NEWT="step $NEW"; else NEWT="unknown"; fi
  echo "Installed now: $CURT.  This zip: $NEWT."
  if [ -n "$NEW" ] && [ -n "$CUR" ] && [ "$NEW" -lt "$CUR" ] && [ -z "$FORCE" ]; then
    echo "This zip is step $NEW but step $CUR is installed. An older version may not understand newer data."
    echo "Nothing was changed. To go back anyway:  sh update-termux.sh $ZIP force"; return 1
  fi
  if [ -n "$NEW" ] && [ -n "$CUR" ] && [ "$NEW" -eq "$CUR" ]; then echo "Same step as installed: the program files will just be put back."; fi

  TMP=".update-tmp"; rm -rf "$TMP"; mkdir -p "$TMP"
  unzip -q "$ZIP" "${PFX}*" -d "$TMP" || { echo "Could not unpack the zip."; rm -rf "$TMP"; return 1; }
  SRC="$TMP/${PFX%/}"
  [ -f "$SRC/server.js" ] || { echo "Unpacked zip looks wrong. Nothing was changed."; rm -rf "$TMP"; return 1; }

  # Step 105: before anything is touched, every .js file in the zip must at least load without a syntax error (a zip that was
  # cut short or edited wrongly would otherwise break the server that runs the shop). Skipped if node is not installed.
  if command -v node >/dev/null 2>&1; then
    BADJS=""
    for f in "$SRC"/*.js "$SRC"/public/*.js; do
      [ -f "$f" ] || continue
      node --check "$f" >/dev/null 2>&1 || BADJS="$BADJS ${f#$SRC/}"
    done
    if [ -n "$BADJS" ]; then
      echo "These files in the zip have errors:$BADJS"
      echo "Nothing was changed. Get the zip again (or ask for it again)."; rm -rf "$TMP"; return 1
    fi
  fi

  mkdir -p backups
  if [ -f pizza.db ]; then
    SAFE="backups/before-update-$(date +%Y-%m-%d_%H%M%S).db"
    cp pizza.db "$SAFE" || { echo "Could not make the safety copy. Nothing was changed."; rm -rf "$TMP"; return 1; }
    echo "Safety copy of your data: $SAFE"
    TOTAL=$(ls -1 backups/before-update-*.db 2>/dev/null | wc -l)
    if [ "$TOTAL" -gt 5 ]; then ls -1 backups/before-update-*.db | sort | head -n $((TOTAL - 5)) | while read -r old; do rm -f "$old"; done; fi
  fi

  # Step 108: pack the program files this update is about to replace, so  sh update-termux.sh undo  can bring them back.
  # (Not for a same-step reinstall: the files are the same, and it would push a useful older copy out of the 3 kept.)
  if [ -n "$NEW" ] && [ -n "$CUR" ] && [ "$NEW" -eq "$CUR" ]; then :; else
    KEEP=""
    for p in "$SRC"/*; do
      name="$(basename "$p")"
      is_data "$name" && continue
      [ -e "./$name" ] && KEEP="$KEEP $name"
    done
    PROG="backups/program-before-update-$(date +%Y-%m-%d_%H%M%S)-step${CUR:-x}.tar.gz"
    if [ -n "$KEEP" ] && command -v tar >/dev/null 2>&1 && tar -czf "$PROG" $KEEP 2>/dev/null; then
      echo "Program copy (for undo): $PROG"
      TOTALP=$(ls -1 backups/program-before-update-*.tar.gz 2>/dev/null | wc -l)
      if [ "$TOTALP" -gt 3 ]; then ls -1 backups/program-before-update-*.tar.gz | sort | head -n $((TOTALP - 3)) | while read -r old; do rm -f "$old"; done; fi
    else
      rm -f "$PROG"; echo "Could not make a program copy, so  undo  will not work for this update. Continuing."
    fi
  fi

  NEEDNPM=""
  [ -d node_modules ] || NEEDNPM=1
  cmp -s package.json "$SRC/package.json" || NEEDNPM=1
  N=0
  for p in "$SRC"/*; do
    name="$(basename "$p")"
    is_data "$name" && continue
    if [ -d "$p" ]; then rm -rf "./$name"; cp -R "$p" "./$name"; else cp -f "$p" "./$name"; fi
    N=$((N + 1))
  done
  rm -rf "$TMP"
  basename "$ZIP" > installed-version.txt
  # Step 106: one line per update in update-log.txt (newest last, last 50 kept); Shop check shows the newest one.
  echo "$(date '+%Y-%m-%d %H:%M') step ${CUR:-?} -> step ${NEW:-?} ($(basename "$ZIP"))" >> update-log.txt
  tail -n 50 update-log.txt > update-log.tmp 2>/dev/null && mv -f update-log.tmp update-log.txt

  if [ -n "$NEEDNPM" ]; then
    if command -v npm >/dev/null 2>&1; then
      echo "Installing server parts (npm install)..."
      npm install --omit=optional || echo "npm install did not finish. Check the internet and run:  npm install --omit=optional"
    else echo "npm not found. Run  pkg install nodejs  then  npm install --omit=optional"; fi
  fi
  echo "Updated ($N items from $(basename "$ZIP")). Your data was not touched."
  if [ -n "$CUR" ] && [ -n "$NEW" ] && [ "$CUR" != "$NEW" ]; then echo "Program: step $CUR -> step $NEW"; elif [ -n "$NEW" ]; then echo "Program: step $NEW"; fi
  echo "Start the server again:  sh start-termux.sh"
  return 0
}
main; exit $?
