# Builds the measuring pages of each landing into builds/<name>, from a detached worktree of their own.
cd "$QUIET_WORKTREE" || exit 1
mkdir -p builds
for pair in 0-before:9b2cba4 1-selection:eca584b 2-query:c2e0bbf 3-scroll:cf60cd6 4-live:38b8077 5-keys:4357456 6-now:c5177d7 7-views:d8fbb8d; do
  n=${pair%%:*}; c=${pair##*:}; [ -f builds/$n/bmesh.html ] && continue
  git checkout -q --detach $c || exit 1
  rm -rf apps/examples/dist-perf
  (cd apps/examples && OTHER_GRID_ROOT=none bun x vite build --config vite.perf.config.ts && OTHER_GRID_ROOT=none PERF_REACT=profiling bun x vite build --config vite.perf.config.ts) >/tmp/bn/pre-$n 2>&1 || { echo "$n failed"; tail -5 /tmp/bn/pre-$n; continue; }
  mv apps/examples/dist-perf builds/$n; echo "$n $c $(du -sh builds/$n | cut -f1)"
done
git checkout -q --detach 38b8077
