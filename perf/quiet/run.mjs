/**
 * The quiet run: the numbers that the timing limits are judged by (council v2-budgets r6 W5, r7 X4, r8).
 *
 *   node perf/quiet/run.mjs before=9b2cba4 now=HEAD [--judge now] [--rounds 5] [--group-rounds 5]
 *        [--scroll-rounds 5] [--minutes 9] [--out perf/results/quiet/run] [--fresh] [--table] [--all-cores]
 *   bun perf/compare-perf.ts --quiet
 *
 * It builds the pages of each commit (production and profiling React) in a worktree of its own, which it
 * removes again, and measures them in turns, forwards and backwards. The reference build of PF-GROUP
 * (budgets.ts) always takes part. The judged build is the last one that is named, unless `--judge` says
 * otherwise. Before each step it notes the load of the processor, and says when that was above 15%.
 *
 * It works for `--minutes` at most (0: until it is done), then stops between two steps with exit code 3.
 * The same command goes on from there. When all is measured it prints one table, and writes the medians
 * of the judged build to perf/results, where compare-perf.ts reads them, with its name in each file; those
 * of every build are in `<out>/<name>/median`.
 *
 * Cores that are much slower than the others are left out: a short calibration finds them (Windows and
 * Linux). Needs Node 22.18 or later, because it imports TypeScript.
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { cpus, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { extractMetrics } from "../metrics.ts";
import {
  formatResults,
  hasPinnedPage,
  isReference,
  judge,
  mergeRounds,
  parseBuild,
  PINNED_PAGE,
  planSteps,
  QUIET_LOAD,
  ROUND_FILES,
  slowCores,
  stamp,
} from "./plan.ts";
import { GROUP_REFERENCE_BUILD } from "../budgets.ts";

const NOT_DONE = 3;
/** No command inside a step may take longer. */
const COMMAND_MS = 8 * 60_000;
/** What a step is expected to take before one of its kind has run, in seconds. */
const EXPECTED = { build: 120, commits: 60, grid: 150, group: 60, scroll: 120, pinned: 120 };

const fail = (message) => {
  console.error(message);
  process.exit(2);
};
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const writeJson = (file, data) => writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);

// --- What to do ---

const VALUES = ["judge", "rounds", "group-rounds", "scroll-rounds", "minutes", "out"];
const SWITCHES = ["fresh", "table", "all-cores"];
const options = {};
const named = [];
const argv = process.argv.slice(2);
while (argv.length > 0) {
  const arg = argv.shift();
  const flag = arg.replace(/^--/, "");
  if (arg === flag) named.push(arg);
  else if (SWITCHES.includes(flag)) options[flag] = true;
  else if (VALUES.includes(flag) && argv.length > 0) options[flag] = argv.shift();
  else fail(`unknown option ${arg}`);
}
const count = (name, fallback) => {
  const value = Number(options[name] ?? fallback);
  return Number.isInteger(value) && value >= 0 ? value : fail(`--${name} is a whole number`);
};

process.chdir(git("rev-parse", "--show-toplevel"));
const OUT = resolve(options.out ?? "perf/results/quiet/run");
const PAGES = resolve("perf/results/quiet/pages");
const SESSION = join(OUT, "session.json");
const RESULTS = resolve("perf/results");

const wanted = () => {
  if (named.length === 0) fail("name the builds: node perf/quiet/run.mjs before=<commit> now=HEAD");
  const builds = named.map((text) => {
    const { name, ref } = parseBuild(text);
    return { name, commit: git("rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`) };
  });
  const judged = options.judge ?? builds.at(-1).name;
  if (!builds.some(isReference)) {
    const commit = git("rev-parse", "--verify", `${GROUP_REFERENCE_BUILD}^{commit}`);
    builds.unshift({ name: "reference", commit });
  }
  if (new Set(builds.map(({ name }) => name)).size < builds.length) fail("two builds of one name");
  if (!builds.some(({ name }) => name === judged)) fail(`--judge ${judged}: no build of that name`);
  const grid = count("rounds", 5);
  const rounds = {
    grid,
    group: count("group-rounds", grid),
    scroll: count("scroll-rounds", grid),
  };
  return { builds, judged, rounds };
};

const save = () => writeJson(SESSION, session);
let session;
if (options.fresh) rmSync(OUT, { recursive: true, force: true });
if (existsSync(SESSION)) {
  session = readJson(SESSION);
  if (named.length > 0) {
    const { builds, judged, rounds } = wanted();
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    if (!same([builds, judged, rounds], [session.builds, session.judged, session.rounds])) {
      fail(
        `${OUT} holds another run (${session.builds.map((b) => `${b.name} ${b.commit.slice(0, 7)}`).join(", ")}; judged ${session.judged}; rounds ${JSON.stringify(session.rounds)}). --fresh starts again, --out takes another directory.`,
      );
    }
  }
} else {
  session = { ...wanted(), date: new Date().toISOString(), node: process.version, steps: {} };
  mkdirSync(OUT, { recursive: true });
  save();
}
const { builds, judged, rounds } = session;
const reference = builds.find(isReference);
/** The builds whose scroll page has the pinned column. */
const pinnable = builds.filter(({ commit }) =>
  hasPinnedPage(git("show", `${commit}:apps/examples/perf/bmesh-host.tsx`)),
);
const steps = planSteps(builds, rounds, pinnable.length > 0);
const pagesOf = (build) => join(PAGES, build.commit.slice(0, 12));
const roundDir = (build, round) => join(OUT, build.name, String(round));

// --- The computer ---

const ticks = () =>
  cpus().reduce(
    (sum, { times }) => {
      const total = Object.values(times).reduce((a, b) => a + b, 0);
      return { idle: sum.idle + times.idle, total: sum.total + total };
    },
    { idle: 0, total: 0 },
  );
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
/** Percent of all cores that was in use during two seconds. */
const load = async () => {
  const before = ticks();
  await pause(2_000);
  const after = ticks();
  return Math.round(100 * (1 - (after.idle - before.idle) / (after.total - before.total)));
};

/** Ties this process to some cores, and with it every process that it starts. */
const affinity = () => {
  if (process.platform === "linux") {
    return {
      set: async (cores) => {
        const run = spawnSync("taskset", ["-a", "-cp", cores.join(","), String(process.pid)]);
        if (run.status !== 0) throw new Error("taskset failed");
      },
      close: () => {},
    };
  }
  if (process.platform !== "win32" || cpus().length > 64) return undefined;
  const shell = spawn("powershell", ["-NoProfile", "-NonInteractive", "-Command", "-"], {
    stdio: ["pipe", "pipe", "ignore"],
  });
  return {
    set: (cores) =>
      new Promise((done, reject) => {
        const mask = cores.reduce((bits, core) => bits | (1n << BigInt(core)), 0n);
        const wanted = BigInt.asIntN(64, mask);
        let answer = "";
        const timer = setTimeout(() => reject(new Error("powershell does not answer")), 20_000);
        const listen = (text) => {
          answer += text;
          const set = /affinity:(-?\d+)\s/.exec(answer)?.[1];
          if (set === undefined) return; // it answers in pieces
          clearTimeout(timer);
          shell.stdout.off("data", listen);
          if (set === String(wanted)) done();
          else reject(new Error(`the cores are ${set} and not ${wanted}`));
        };
        shell.stdout.on("data", listen);
        shell.stdin.write(
          `$p = Get-Process -Id ${process.pid}; $p.ProcessorAffinity = [IntPtr]([long]${wanted}); [Console]::Out.WriteLine("affinity:" + $p.ProcessorAffinity.ToInt64())\n`,
        );
      }),
    close: () => shell.stdin.end(),
  };
};

/** Work of about 10 ms for one core: arithmetic and memory. */
const work = () => {
  const cells = new Uint32Array(1 << 16);
  const start = performance.now();
  for (let i = 0, x = 1; i < 4_000_000; i += 1) {
    x = (Math.imul(x, 1_664_525) + 1_013_904_223) >>> 0;
    cells[x >>> 16] += x;
  }
  return performance.now() - start;
};

const chooseCores = async () => {
  const all = cpus().map((_, core) => core);
  if (options["all-cores"]) return console.log(`cores: all ${all.length}, as asked`);
  const control = affinity();
  if (control === undefined) {
    return console.log(
      "cores: all, because this system has no way to choose them; look for slow ones",
    );
  }
  try {
    if (session.cores === undefined) {
      for (let i = 0; i < 20; i += 1) work(); // compiled
      const best = all.map(() => Infinity);
      // Twice around: a moment in which another program had the core does not count against it.
      for (let turn = 0; turn < 2; turn += 1) {
        for (const core of all) {
          await control.set([core]);
          for (let i = 0; i < 6; i += 1) best[core] = Math.min(best[core], work());
        }
      }
      session.cores = { ms: best.map((ms) => Math.round(ms * 10) / 10), slow: slowCores(best) };
      save();
    }
    const { ms, slow } = session.cores;
    await control.set(all.filter((core) => !slow.includes(core)));
    console.log(
      `cores: ${ms.join(" ")} ms for the same work; left out: ${slow.join(", ") || "none"}`,
    );
  } finally {
    control.close();
  }
};

// --- The steps ---

/** Runs a command to its end, its output in a log file. */
const run = (log, command, args, { cwd, env, shell = false } = {}) =>
  new Promise((done, reject) => {
    mkdirSync(join(OUT, "logs"), { recursive: true });
    const file = join(OUT, "logs", `${log.replaceAll(" ", "-")}.log`);
    const output = openSync(file, "w");
    const child = spawn(command, args, {
      cwd,
      env: { ...process.env, OTHER_GRID_ROOT: "none", ...env },
      stdio: ["ignore", output, output],
      shell,
      timeout: COMMAND_MS,
    });
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0 ? done() : reject(new Error(`${log} ended with ${code}: see ${file}`)),
    );
  });
/** `bun` can be a script on Windows, which only a shell starts. No argument has a space in it. */
const bun = (log, args, more) => run(log, ["bun", ...args].join(" "), [], { ...more, shell: true });

// The session knows it too: a run that was killed leaves it behind, and the next one removes it.
let worktree = session.worktree;
const setWorktree = (path) => {
  worktree = path;
  session.worktree = path;
  save();
};
const removeWorktree = () => {
  if (worktree === undefined) return;
  // First without git: node_modules has links to the packages.
  rmSync(dirname(worktree), { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  git("worktree", "prune");
  setWorktree(undefined);
};
process.on("SIGINT", () => {
  removeWorktree();
  process.exit(130);
});
const buildPages = async ({ name, commit }) => {
  const pages = pagesOf({ commit });
  if (existsSync(join(pages, "built.json"))) return;
  if (worktree === undefined) {
    // The real path: vite does not serve files by a short name of Windows (NAME~1).
    const parent = mkdtempSync(join(realpathSync.native(tmpdir()), "bmesh-quiet-"));
    setWorktree(join(parent, "tree"));
    git("worktree", "add", "--detach", worktree, commit);
  } else {
    execFileSync("git", ["checkout", "-q", "--force", "--detach", commit], { cwd: worktree });
  }
  const examples = join(worktree, "apps/examples");
  const built = join(examples, "dist-perf");
  rmSync(built, { recursive: true, force: true });
  await bun(`build ${name} install`, ["install", "--frozen-lockfile"], { cwd: worktree });
  const vite = ["x", "vite", "build", "--config", "vite.perf.config.ts"];
  // How often cells render does not depend on the clock: once per build is enough, beside the build. It
  // may be over the budget of its commit; the counts are written all the same, and judged later.
  const counts = join(worktree, "perf/results/commit-counts.json");
  rmSync(counts, { force: true });
  const tests = ["x", "vitest", "run", "--project", "react", "packages/react/src/__perf__"];
  await Promise.all([
    bun(`build ${name} counts`, tests, { cwd: worktree }).catch((error) => {
      if (!existsSync(counts)) throw error;
      console.log(`  ${error.message}`);
    }),
    // The first build empties the directory of both, so they do not run side by side.
    bun(`build ${name} production`, vite, { cwd: examples }).then(() =>
      bun(`build ${name} profiling`, vite, { cwd: examples, env: { PERF_REACT: "profiling" } }),
    ),
  ]);
  rmSync(pages, { recursive: true, force: true });
  cpSync(built, pages, { recursive: true });
  copyFileSync(counts, join(pages, "commit-counts.json"));
  writeJson(join(pages, "built.json"), { commit });
};

const freePort = () =>
  new Promise((done, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => done(String(port)));
    });
  });
/** One test of the perf specs of this checkout, over the pages of a build. */
const spec = async (step, file, title, dir) => {
  mkdirSync(dir, { recursive: true });
  const cli = resolve("node_modules/@playwright/test/cli.js");
  const args = ["test", "--config", "playwright.perf.config.ts", file, "-g", title];
  await run(step.id, process.execPath, [cli, ...args, "--output", join(OUT, "playwright")], {
    env: {
      PERF_HOSTS: "bmesh",
      PERF_PORT: await freePort(),
      PERF_DIST: pagesOf(step.build),
      PERF_RESULTS_DIR: dir,
    },
  });
};
/** A file that has to be there after its step: a test that was skipped ends well too. */
const written = (file) => {
  if (!existsSync(file)) throw new Error(`${file} was not written`);
};

/** One round of scroll-trace.mjs: these builds in turns, and the floor made from the judged one. */
const traceScroll = async ({ id, kind, round }, some, query, name) => {
  const file = join(OUT, `${kind}-${round}.json`);
  const dirs = some.map((build) => `${build.name}=${pagesOf(build)}${query}`).join(",");
  const of = some.some((build) => build.name === judged) ? judged : some.at(-1).name;
  const turn = ["--rounds", "1", "--turn", String(round), "--floors", "floor"];
  const script = "perf/browser/scroll-trace.mjs";
  const gate = ["--gate", file, "--judge", of];
  await run(id, process.execPath, [script, "--dirs", dirs, ...turn, ...gate]);
  const { builds: measured } = readJson(file);
  for (const build of some) {
    mkdirSync(roundDir(build, round), { recursive: true });
    writeJson(join(roundDir(build, round), name), measured[build.name]);
  }
};

const runStep = {
  build: ({ build }) => buildPages(build),
  async commits(step) {
    const dir = join(OUT, step.build.name);
    await spec(step, "grid.perf", "commit counts", dir);
    written(join(dir, "browser-bmesh-commits.json"));
  },
  async grid(step) {
    const dir = roundDir(step.build, step.round);
    await spec(step, "grid.perf", "scenarios: bmesh", dir);
    written(join(dir, "browser-bmesh.json"));
  },
  async group(step) {
    const dir = roundDir(step.build, step.round);
    await spec(step, "finance-split", "grouped", dir);
    written(join(dir, "browser-finance-split-grouped.json"));
  },
  scroll: (step) => traceScroll(step, builds, "", "scroll-trace.json"),
  pinned: (step) => traceScroll(step, pinnable, `?${PINNED_PAGE}`, "scroll-trace-pinned.json"),
};

const expected = (kind) => {
  const past = Object.entries(session.steps).filter(([id]) => id.startsWith(`${kind} `));
  return past.length > 0 ? Math.max(...past.map(([, { seconds }]) => seconds)) : EXPECTED[kind];
};

/** Works through the steps that are left. False when the time was up first. */
const measure = async () => {
  const minutes = count("minutes", 9);
  const start = Date.now();
  const left = steps.filter(({ id }) => session.steps[id] === undefined);
  if (left.length === 0) return true;
  removeWorktree();
  console.log(`${left.length} of ${steps.length} steps left`);
  await chooseCores();
  for (const step of left) {
    const seconds = (Date.now() - start) / 1_000;
    if (minutes > 0 && seconds > 0 && seconds + 1.2 * expected(step.kind) > minutes * 60) {
      if (step !== left[0]) return false;
      console.log(`${step.id} may take longer than --minutes ${minutes}`);
    }
    if (step.kind !== "build") removeWorktree();
    const percent = await load();
    const began = Date.now();
    await runStep[step.kind](step);
    const took = Math.round((Date.now() - began) / 1_000);
    session.steps[step.id] = { load: percent, seconds: took, at: new Date(began).toISOString() };
    save();
    const loud = percent > QUIET_LOAD && step.kind !== "build" ? `  ABOVE ${QUIET_LOAD}%` : "";
    console.log(`${step.id}: ${took} s, load before it ${percent}%${loud}`);
  }
  return true;
};

// --- The results ---

const readRound = (build, round) =>
  Object.fromEntries(
    ROUND_FILES.map((name) => [name, join(roundDir(build, round), name)])
      .filter(([, file]) => existsSync(file))
      .map(([name, file]) => [name, readJson(file)]),
  );
const writeFiles = (dir, files) => {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  for (const [name, data] of Object.entries(files)) writeJson(join(dir, name), data);
};

const collect = () =>
  builds.map((build) => {
    const last = Math.max(rounds.grid, rounds.group, rounds.scroll);
    const of = Array.from({ length: last }, (_, i) =>
      stamp(readRound(build, i + 1), build, {
        build: reference,
        files: readRound(reference, i + 1),
      }),
    );
    const scratch = join(OUT, build.name, "round");
    const perRound = of.map((files) => {
      writeFiles(scratch, files);
      return extractMetrics(scratch);
    });
    rmSync(scratch, { recursive: true, force: true });
    const dir = join(OUT, build.name, "median");
    writeFiles(dir, mergeRounds(of));
    const once = [
      [join(pagesOf(build), "commit-counts.json"), "commit-counts.json"],
      [join(OUT, build.name, "browser-bmesh-commits.json"), "browser-bmesh-commits.json"],
    ];
    for (const [from, name] of once) if (existsSync(from)) copyFileSync(from, join(dir, name));
    return { build, dir, metrics: extractMetrics(dir), rounds: perRound };
  });

const report = (done) => {
  const results = collect();
  const { dir, metrics } = results.find(({ build }) => build.name === judged);
  console.log(
    `\nquiet run of ${session.date}, medians (lowest-highest round), rounds ${JSON.stringify(rounds)}`,
  );
  for (const { name, commit } of builds) {
    const subject = git("log", "-1", "--format=%s", commit);
    const roles = [name === judged && "judged", name === reference.name && "reference of PF-GROUP"];
    console.log(
      `  ${name}: ${commit.slice(0, 7)} ${subject} ${roles
        .filter(Boolean)
        .map((role) => `(${role})`)
        .join(" ")}`,
    );
  }
  console.log(`\n${formatResults(results, judged)}\n`);
  const loads = Object.entries(session.steps).filter(([id]) => !id.startsWith("build "));
  const loud = loads.filter(([, step]) => step.load > QUIET_LOAD);
  console.log(
    loud.length === 0
      ? `load before every run at most ${QUIET_LOAD}%`
      : `NOT QUIET: ${loud.length} of ${loads.length} runs began above ${QUIET_LOAD}% load: ${loud.map(([id, step]) => `${id} (${step.load}%)`).join(", ")}`,
  );
  if (rounds.grid < 5 || rounds.group < 5 || rounds.scroll < 5) {
    console.log("FEWER THAN 5 ROUNDS: the council judges medians of 5");
  }
  if (!done)
    return console.log("NOT DONE: the numbers are of the rounds so far, and nothing is judged");
  const { failures } = judge(metrics);
  for (const failure of failures) console.log(`MISSED  ${judged}: ${failure}`);
  if (failures.length === 0) console.log(`all quiet limits are met by ${judged}`);
  rmSync(join(RESULTS, "commit-counts.json"), { force: true });
  cpSync(dir, RESULTS, { recursive: true });
  console.log(`${judged} is in perf/results: bun perf/compare-perf.ts --quiet`);
};

let done = steps.every(({ id }) => session.steps[id] !== undefined);
if (!options.table) {
  try {
    done = await measure();
  } finally {
    removeWorktree();
  }
}
if (done || options.table) report(done);
else {
  const finished = Object.keys(session.steps).length;
  console.log(`${finished} of ${steps.length} steps done. The same command goes on.`);
  process.exitCode = NOT_DONE;
}
