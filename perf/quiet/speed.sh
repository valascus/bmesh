# usage: speed.sh <outdir> <rounds>: every version once per round, in turns; notes the load before each run.
W="$QUIET_WORKTREE"; cd "$W" || exit 1; powershell -NoProfile -c "(Get-Process -Id $(cat /proc/$$/winpid)).ProcessorAffinity=0x3FFF"
O=$1; R=$2; mkdir -p $O; V=$(ls builds)
load() { powershell -NoProfile -c "[int]((Get-Counter '\Processor(_Total)\% Processor Time' -SampleInterval 2).CounterSamples[0].CookedValue)"; }
for r in $(seq ${3:-1} $R); do
  [ $((r % 2)) = 0 ] && L=$(echo $V | tr ' ' '\n' | tac) || L=$V
  for v in $L; do
    rm -rf apps/examples/dist-perf; cp -r builds/$v apps/examples/dist-perf
    a=$(load); s=$(date +%s)
    PERF_HOSTS=bmesh PERF_PORT=5391 timeout 150 bunx playwright test --config playwright.perf.config.ts grid.perf -g "scenarios: bmesh" >$O/g-$v-$r.log 2>&1; cp perf/results/browser-bmesh.json $O/grid-$v-$r.json
    if [ $r -le 3 ]; then PERF_HOSTS=bmesh PERF_PORT=5391 timeout 150 bunx playwright test --config playwright.perf.config.ts finance-split -g grouped >$O/s-$v-$r.log 2>&1; cp perf/results/browser-finance-split-grouped.json $O/group-$v-$r.json; fi
    echo "$r $v load $a $(( $(date +%s)-s ))s $(tail -1 $O/g-$v-$r.log)" | tee -a $O/load.txt
  done
done
