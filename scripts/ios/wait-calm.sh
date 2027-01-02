#!/bin/bash
# Waits until the Mac is calm after its simulator started, eight minutes at
# most. The first screen tests ran at a load of 444 and 571 (2027-01-01): the
# app was held for half a minute and a press went nowhere.
for _ in $(seq 48); do
  load=$(sysctl -n vm.loadavg | awk '{ print int($2) }')
  [ "$load" -lt 20 ] && break
  sleep 10
done
echo "the Mac's load before the screen tests: $(sysctl -n vm.loadavg)"
