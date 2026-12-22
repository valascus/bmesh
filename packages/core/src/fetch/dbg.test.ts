import { it } from "vitest";
import { soak } from "./review2-soak.harness";
import { configs } from "./review2-soak.test";
it("dbg", async () => {
  const env = (globalThis as any).process.env;
  const d: string[] = [];
  (globalThis as any).REVIEW2_DEBUG = d;
  const out = await soak(configs[env.CFG]!, Number(env.SEED), Number(env.STEPS ?? 60));
  if (env.GREP)
    console.log(
      d
        .filter((x) => x.includes(env.GREP))
        .slice(-Number(env.N))
        .join("\n"),
    );
  else
    console.log(
      d
        .slice(-Number(env.N ?? 40))
        .map((x) => x.replace(/"queryKey":"(.*?)","scope/, '"scope'))
        .join("\n"),
    );
  console.log(out.failure, "\n", out.trace.join("\n "));
}, 60000);
