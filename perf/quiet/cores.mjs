/** Which cores a measuring run uses: a page that gets a slow one looks like a slow page. */
import { spawn, spawnSync } from "node:child_process";
import { cpus } from "node:os";

/** Ties this process to some cores, and with it every process that it starts. */
export const affinity = () => {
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

/** How long each core takes for the same work, ms. Leaves the process on the last one. */
export const timeCores = async (control) => {
  const all = cpus().map((_, core) => core);
  for (let i = 0; i < 20; i += 1) work(); // compiled
  const best = all.map(() => Infinity);
  // Twice around: a moment in which another program had the core does not count against it.
  for (let turn = 0; turn < 2; turn += 1) {
    for (const core of all) {
      await control.set([core]);
      for (let i = 0; i < 6; i += 1) best[core] = Math.min(best[core], work());
    }
  }
  return best;
};
