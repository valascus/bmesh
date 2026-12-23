import { spawn } from "node:child_process";

export interface CommandResult {
  readonly status: number;
  readonly output: string;
}

// npm and npx are `.cmd` files on Windows, which start through a shell only.
const needsShell = (command: string): boolean =>
  process.platform === "win32" && (command === "npm" || command === "npx");

const quoteForCmd = (arg: string): string => (/[\s&()^|<>]/.test(arg) ? `"${arg}"` : arg);

/** Runs a command and resolves with its exit code and what it printed; it never rejects on a failure. */
export const runCommand = (
  command: string,
  args: readonly string[],
  cwd: string,
): Promise<CommandResult> =>
  new Promise((resolve) => {
    const shell = needsShell(command);
    // One string and no argument list: Node warns about the list when there is a shell.
    const child = shell
      ? spawn([command, ...args.map(quoteForCmd)].join(" "), { cwd, shell })
      : spawn(command, args, { cwd });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.on("error", (error) => resolve({ status: 1, output: `${output}${error.message}\n` }));
    child.on("close", (code) => resolve({ status: code ?? 1, output }));
  });

/** As `runCommand`, and throws with the output when the command fails. */
export const runOrThrow = async (
  command: string,
  args: readonly string[],
  cwd: string,
): Promise<string> => {
  const { status, output } = await runCommand(command, args, cwd);
  if (status !== 0) throw new Error(`${command} ${args.join(" ")} failed in ${cwd}\n${output}`);
  return output;
};
