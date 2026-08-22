import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listPublishablePackages } from "./list-publishable-packages.ts";

const sh = (command: string, args: readonly string[], cwd: string): void => {
  const result = spawnSync(command, args, { cwd, stdio: "inherit" });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed in ${cwd}`);
  }
};

// Vendor peers some package entries import at module load (verified against the
// built dist entries):
//   - @bmesh/base-ui: top-level `import ... from "@base-ui/react/..."`.
//   - @bmesh/export-excel: top-level `import ExcelJS from "exceljs"`.
// The remaining entries import only react / react-dom / @bmesh/* (covered by
// the tarballs + react peers). @bmesh/i18n-i18next imports i18next type-only,
// so it needs no runtime i18next install.
const VENDOR_PEERS = ["react", "react-dom", "@base-ui/react", "exceljs"] as const;

const main = (): void => {
  const packages = listPublishablePackages();
  const workdir = mkdtempSync(join(tmpdir(), "bmesh-smoke-"));
  process.stdout.write(`smoke dir: ${workdir}\n`);

  // 1. Pack each package into the temp dir; collect tarball paths.
  const tarballs: string[] = [];
  for (const pkg of packages) {
    sh("npm", ["pack", "--pack-destination", workdir], pkg.dir);
  }
  for (const file of readdirSync(workdir)) {
    if (file.endsWith(".tgz")) tarballs.push(join(workdir, file));
  }

  // 2. A minimal ESM consumer project so `node` resolves bare specifiers. The
  //    @bmesh/* tarballs reference each other via `workspace:*`, which npm
  //    cannot resolve from a registry. Declaring every @bmesh name as a direct
  //    `file:` dependency (plus an `overrides` block) pins each cross-package
  //    edge to its local tarball, so the whole graph installs offline without
  //    reaching for the unpublished `workspace:*` specifiers.
  const dependencies: Record<string, string> = {};
  const overrides: Record<string, string> = {};
  for (const tarball of tarballs) {
    // npm pack names files like "bmesh-core-0.0.0.tgz" (scope flattened with a
    // dash). Map back to the package name via the publishable roster.
    for (const pkg of packages) {
      const flat = `${pkg.name.replace("@", "").replace("/", "-")}-`;
      if (tarball.split("/").at(-1)?.startsWith(flat)) {
        dependencies[pkg.name] = `file:${tarball}`;
        overrides[pkg.name] = `file:${tarball}`;
      }
    }
  }
  writeFileSync(
    join(workdir, "package.json"),
    `${JSON.stringify(
      {
        name: "bmesh-smoke-consumer",
        private: true,
        type: "module",
        dependencies,
        overrides,
      },
      null,
      2,
    )}\n`,
  );

  // 3. Install the declared @bmesh file: deps plus the vendor peers. The
  //    @bmesh graph comes from package.json `dependencies`; pass only the
  //    vendor peers on the command line.
  sh("npm", ["install", "--no-package-lock", "--no-save", ...VENDOR_PEERS], workdir);

  // 4. Import each package entry from the installed copy.
  const importLines = packages.map((pkg) => `await import(${JSON.stringify(pkg.name)});`);
  const smokeEntry = join(workdir, "smoke.mjs");
  writeFileSync(smokeEntry, `${importLines.join("\n")}\nconsole.log("smoke import OK");\n`);
  sh("node", [smokeEntry], workdir);

  process.stdout.write("fresh-tarball install smoke OK\n");
};

main();
