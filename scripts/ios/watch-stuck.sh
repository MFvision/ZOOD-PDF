#!/bin/bash
# Says when the app in the simulator stops answering, and what it was doing.
# The Debug app touches /tmp/warraq-pulse-<process> every second from its main
# thread (PDFEditor/App/MainPulse.swift). Runs beside the tests until the job
# ends; what it finds is printed by the workflow's "Where the app stopped
# answering". Usage: watch-stuck.sh <report file>
report="$1"
: > "$report"
told=""
# Stops written down so far, apart for a busy Mac and a calm one: on a busy Mac
# the app is often only waiting for its turn, and six of those left none for a
# real stop late in run 53087769517. "answers again" is not counted.
busy=0
calm=0
while sleep 2; do
  for file in /tmp/warraq-pulse-*; do
    [ -f "$file" ] || continue
    pid=${file##*-}
    if ! kill -0 "$pid" 2>/dev/null; then rm -f "$file"; continue; fi
    beat=$(stat -f %m "$file" 2>/dev/null) || continue
    now=$(date +%s)
    still=$(( now - beat ))
    if [ "$still" -ge 8 ] && [ "$told" != "$pid-$beat" ]; then
      told="$pid-$beat"
      load=$(sysctl -n vm.loadavg)
      echo "STUCK $(date -u +%H:%M:%S) process $pid: no answer for $still s, processor $(ps -o %cpu= -p "$pid" | tr -d ' ')%, load $load" >> "$report"
      # A few are enough to tell one cause from another.
      if [ "$(echo "$load" | awk '{ print int($2) }')" -lt 100 ]; then
        calm=$(( calm + 1 )); written=$(( calm <= 10 ))
      else
        busy=$(( busy + 1 )); written=$(( busy <= 4 ))
      fi
      if [ "$written" -eq 1 ]; then
        sample "$pid" 2 10 -mayDie -file /tmp/warraq-stuck.txt > /dev/null 2>&1
        # The main thread is the first; the others, for who holds what it waits for.
        sed -n '/^Call graph:/,/^Total number in stack/p' /tmp/warraq-stuck.txt | cut -c1-230 | head -420 >> "$report"
        rm -f /tmp/warraq-stuck.txt
      fi
    elif [ "$told" = "$pid-over" ]; then
      :
    elif [ -n "$told" ] && [ "$still" -lt 3 ] && [ "${told%%-*}" = "$pid" ]; then
      echo "STUCK $(date -u +%H:%M:%S) process $pid: answers again" >> "$report"
      told="$pid-over"
    fi
  done
done
