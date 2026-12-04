import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, test } from "vitest";

const execFileAsync = promisify(execFile);
const pkgDir = path.resolve(import.meta.dirname, "..");
const cliPath = path.join(pkgDir, "dist", "cli.js");
const pkgVersion = (JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf8")) as { version: string }).version;
const repoRoot = path.resolve(pkgDir, "..", "..");

/** pnpm 10's own commands and their aliases, which `pnpm <name>` runs in place of a script of that name; `test` and `start` run the script. */
const PNPM_OWN_COMMANDS = new Set([
  "add", "approve-builds", "audit", "bin", "c", "cache", "cat-file", "cat-index", "config", "create", "dedupe", "deploy", "dlx", "doctor",
  "env", "exec", "fetch", "find-hash", "help", "i", "ignored-builds", "import", "init", "install", "install-test", "it", "licenses", "link",
  "list", "ln", "ls", "outdated", "pack", "patch", "patch-commit", "patch-remove", "prune", "publish", "rb", "rebuild", "recursive", "remove",
  "rm", "root", "self-update", "server", "setup", "store", "un", "uninstall", "unlink", "up", "update", "upgrade", "why",
]);
/** pnpm's own commands a README names meaning pnpm's own. */
const PNPM_COMMANDS_MEANT = new Set(["add", "dlx", "exec", "install", "run"]);
/** Template scripts named after a pnpm command all the same: `deploy`, which the examples name too, run as `pnpm run deploy`. */
const SCRIPTS_SHADOWED_ON_PURPOSE = new Set(["deploy"]);

async function withTempDir<T>(run: (dir: string) => Promise<T>): Promise<T> {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "create-vibestack-test-")));
  try {
    return await run(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const gitIdentity = {
  GIT_CONFIG_GLOBAL: os.devNull,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Newcomer",
  GIT_AUTHOR_EMAIL: "newcomer@example.com",
  GIT_COMMITTER_NAME: "Newcomer",
  GIT_COMMITTER_EMAIL: "newcomer@example.com",
};

async function runNode(args: string[], cwd?: string, env: NodeJS.ProcessEnv = {}): Promise<string> {
  const { stdout } = await execFileAsync(process.execPath, args, { cwd, encoding: "utf8", env: { ...process.env, ...gitIdentity, ...env } });
  return stdout;
}

async function commitsIn(dir: string): Promise<string[]> {
  const { stdout } = await execFileAsync("git", ["log", "--format=%s"], { cwd: dir, encoding: "utf8", env: { ...process.env, ...gitIdentity } });
  return stdout.trim().split("\n");
}

function shellQuote(word: string): string {
  return `'${word.replaceAll("'", "'\\''")}'`;
}

/** A `pnpm` on PATH, ahead of the real one, that runs `script` in its place; the PATH that finds it. */
function stubPnpm(cwd: string, script: string): string {
  const bin = path.join(cwd, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "pnpm"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return `${bin}${path.delimiter}${process.env.PATH ?? ""}`;
}

async function answerDevPrompt(cwd: string, answer: string): Promise<{ out: string; pnpm: string[]; commits: string[] }> {
  const calls = path.join(cwd, "pnpm-calls");
  const PATH = stubPnpm(cwd, `if [ "$1" = install ] && [ -d .git ]; then echo "install, in a git repository" >> ${shellQuote(calls)}; else echo "$*" >> ${shellQuote(calls)}; fi`);
  const cli = `${shellQuote(process.execPath)} ${shellQuote(cliPath)} tty-app; echo "[exit $?]"`;
  const terminal = process.platform === "darwin" ? `script -q /dev/null sh -c ${shellQuote(cli)}` : `script -qec ${shellQuote(cli)} /dev/null`;
  const { CI: _ci, ...env } = process.env;
  const child = spawn("sh", ["-c", `cat | ${terminal}`], { cwd, env: { ...env, ...gitIdentity, PATH } });
  let out = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    const before = out;
    out += chunk;
    if (!before.includes("(Y/n)") && out.includes("(Y/n)")) child.stdin.write(answer);
    if (!before.includes("[exit") && out.includes("[exit")) child.stdin.end();
  });
  await new Promise((resolve) => child.once("close", resolve));
  return { out, pnpm: fs.readFileSync(calls, "utf8").trim().split("\n"), commits: await commitsIn(path.join(cwd, "tty-app")) };
}

function readJson(filePath: string): unknown {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function expectDirectVibestackPin(target: string, expectedSpec: string): void {
  const workspace = fs.readFileSync(path.join(target, "pnpm-workspace.yaml"), "utf8");
  expect(workspace).not.toMatch(/^\s*vibestack:/m);
  for (const rel of ["package.json", "apps/app/package.json", "packages/cli/package.json", "packages/ui/package.json", "packages/design-system/package.json"]) {
    expect(readJson(path.join(target, rel))).toMatchObject({
      devDependencies: { vibestack: expectedSpec },
    });
  }
}

describe.concurrent("create-vibestack CLI", () => {
  test("scaffolds the starter template with placeholders replaced, restores .gitignore, and commits the workflow that runs pnpm check --frozen", () => withTempDir(async (cwd) => {
    const out = await runNode([cliPath, "My Cool App", "--no-install", "--vibestack-version", "0.2.0"], cwd);
    const target = path.join(cwd, "My Cool App");
    const workspace = fs.readFileSync(path.join(target, "pnpm-workspace.yaml"), "utf8");
    const readme = fs.readFileSync(path.join(target, "README.md"), "utf8");

    expect(readJson(path.join(target, "package.json"))).toMatchObject({
      name: "my-cool-app",
      scripts: { cli: "node packages/cli/src/main.ts" },
      devDependencies: { vibestack: "catalog:" },
    });
    expect(workspace).toContain("vibestack: 0.2.0");
    expect(workspace).toContain("effect: 4.1.1");
    expect(workspace).toContain("vibelang: 0.0.13");
    expect(readJson(path.join(target, "apps/app/package.json"))).toMatchObject({
      dependencies: { effect: "catalog:", "vibelang-runtime": "catalog:" },
      devDependencies: { "@effect/vitest": "catalog:", "@antithesishq/bombadil": "catalog:", vibelang: "catalog:", "vibelang-vite": "catalog:" },
    });
    expect(readJson(path.join(target, "packages/ui/package.json"))).toMatchObject({
      devDependencies: { typescript: "catalog:", vibestack: "catalog:" },
    });
    expect(readme).toContain("# my-cool-app");
    expect(readme).not.toContain("my-vibestack-app");
    const { scripts } = readJson(path.join(target, "package.json")) as { scripts: Record<string, string> };
    const builtIns = [...readme.matchAll(/\bpnpm ([a-z][\w:-]*)/g)].flatMap(([, name]) => name ?? []).filter((name) => PNPM_OWN_COMMANDS.has(name) && !PNPM_COMMANDS_MEANT.has(name));
    expect(builtIns, "a README command that pnpm runs as its own command, never a script of that name").toEqual([]);
    expect(Object.keys(scripts).filter((name) => PNPM_OWN_COMMANDS.has(name) && !SCRIPTS_SHADOWED_ON_PURPOSE.has(name)), "a script `pnpm <name>` never runs, since pnpm runs its own command of that name").toEqual([]);
    expect(fs.existsSync(path.join(target, ".gitignore"))).toBe(true);
    expect(fs.existsSync(path.join(target, "_gitignore"))).toBe(false);
    expect(fs.existsSync(path.join(target, "apps/app/.gitignore"))).toBe(true);
    expect(fs.existsSync(path.join(target, "spec/index.md"))).toBe(true);
    expect(fs.existsSync(path.join(target, "packages/cli/src/main.ts"))).toBe(true);
    expect(await commitsIn(target)).toEqual(["Create my-cool-app with create-vibestack"]);
    const { stdout: workflow } = await execFileAsync("git", ["show", "HEAD:.github/workflows/check.yml"], { cwd: target, encoding: "utf8" });
    expect(workflow).toMatch(/^ +- run: pnpm check --frozen$/m);
    const [cliStatus, cliHelp] = await Promise.all([
      runNode([path.join(target, "packages/cli/src/main.ts"), "status", "--json"], target),
      runNode([path.join(target, "packages/cli/src/main.ts"), "--help"], target),
    ]);
    expect(JSON.parse(cliStatus)).toMatchObject({
      ok: true,
      command: "status",
      data: {
        project: "my-cool-app",
        packages: expect.arrayContaining([
          expect.objectContaining({ name: "@repo/app" }),
          expect.objectContaining({ name: "@repo/cli" }),
        ]),
      },
    });
    expect(cliHelp).toContain("Usage: pnpm cli <command> [options]");
    expect(out).toContain("\n  cd \"My Cool App\"\n  pnpm install\n  pnpm exec vibestack init --yes\n  pnpm install\n  pnpm exec vibestack doctor --install\n  git add --all && git commit -m \"Install\"\n  pnpm dev\n");
    expect(out).toContain("pnpm dev serves Studio on http://localhost:4321 and the app on http://localhost:5173");
    expect(out).toContain("pnpm cli device puts the app on your phone, from the QR code it prints, or with --ios or --android in a simulator or emulator, with hot reload.");
    expect(out).toContain("https://vibestack.fun/docs");
    expect(out).toContain("Three-minute video: https://vibestack.fun/#explainer");
  }));

  test.skipIf(process.platform === "win32")("compiles a scaffold's root, outside any repository, against no package but those it declares", () => withTempDir(async (cwd) => {
    await runNode([cliPath, "declared-app", "--no-install"], cwd);
    const target = path.join(cwd, "declared-app");
    const { devDependencies } = readJson(path.join(target, "package.json")) as { devDependencies: Record<string, string> };
    for (const name of Object.keys(devDependencies)) {
      const installed = path.join(repoRoot, "node_modules", name);
      if (!fs.existsSync(installed)) continue;
      fs.mkdirSync(path.dirname(path.join(target, "node_modules", name)), { recursive: true });
      fs.symlinkSync(installed, path.join(target, "node_modules", name), "dir");
    }
    await runNode([path.join(repoRoot, "packages/vibestack/src/spec.ts"), "gen"], target);
    const typecheck = execFileAsync(path.join(repoRoot, "node_modules/.bin/vibelang"), ["--noEmit", "-p", "tsconfig.json"], { cwd: target, encoding: "utf8" });
    expect(await typecheck.then(() => ({ ok: true, out: "" }), (error: { stdout: string; stderr: string }) => ({ ok: false, out: `${error.stdout}${error.stderr}` }))).toEqual({ ok: true, out: "" });
  }), 180_000);

  test("defaults vibestack dependency to the matching GitHub Release tarball URL", () => withTempDir(async (cwd) => {
    await runNode([cliPath, "release-app", "--no-install"], cwd);
    expectDirectVibestackPin(
      path.join(cwd, "release-app"),
      `https://github.com/lalalune/vibestack/releases/download/v${pkgVersion}/vibestack-${pkgVersion}.tgz`,
    );
  }));

  test("rewrites catalog vibestack refs directly into manifests for file: version specs", () => withTempDir(async (cwd) => {
    await runNode([cliPath, "local-tarball-app", "--no-install", "--vibestack-version", "./vibestack-0.2.0.tgz"], cwd);
    expectDirectVibestackPin(
      path.join(cwd, "local-tarball-app"),
      `file:${path.join(cwd, "vibestack-0.2.0.tgz")}`,
    );
  }));

  test("scaffolds an example with the release tarball when no version is passed, never the example's own in-repository pin", () => withTempDir(async (cwd) => {
    await runNode([cliPath, "order-demo", "--example", "order", "--no-install"], cwd);
    expect(readJson(path.join(cwd, "order-demo", "package.json")).devDependencies.vibestack).toBe(`https://github.com/lalalune/vibestack/releases/download/v${pkgVersion}/vibestack-${pkgVersion}.tgz`);
  }));

  test("writes vibestack.json when --mode is specified", () => withTempDir(async (cwd) => {
    await runNode([cliPath, "plain-ts-app", "--mode", "typescript", "--no-install"], cwd);
    expect(readJson(path.join(cwd, "plain-ts-app", "vibestack.json"))).toEqual({ mode: "typescript" });
  }));

  test.skipIf(process.platform === "win32")("scaffolds an example from monorepo sibling, pins vibestack version, and says the enclosing repository's CI must run the check, and makes its first commit outside a repository, copied or downloaded from GitHub, with the template's workflow and .nvmrc, a lockfile installed after what init adds to package.json, and without node_modules, which an install after --no-install leaves untracked too", () => withTempDir(async (cwd) => {
    await execFileAsync("git", ["init", "--quiet"], { cwd });
    const out = await runNode([cliPath, "order-demo", "--example", "order", "--no-install", "--vibestack-version", "./local-vibestack.tgz"], cwd);
    const target = path.join(cwd, "order-demo");
    expect(out).toContain(`\n  pnpm dlx --package=https://github.com/lalalune/vibestack/releases/download/v${pkgVersion}/vibestack-studio-${pkgVersion}.tgz vibestack-studio\n`);
    expect(out).not.toMatch(/releases\/latest|pnpm cli device|git commit/);
    expect(out).toContain(`\nThis project is inside the git repository at ${cwd}, and GitHub runs only the workflows in that repository's root .github/workflows, so the project's own .github/workflows/check.yml does not run: have that repository's CI run pnpm exec vibestack doctor --install and pnpm check --frozen in order-demo.\n`);
    expect(readJson(path.join(target, "package.json"))).toMatchObject({
      name: "order-demo",
      devDependencies: { vibestack: `file:${path.join(cwd, "local-vibestack.tgz")}` },
    });
    expect(fs.existsSync(path.join(target, "pnpm-lock.yaml"))).toBe(false);
    expect(fs.existsSync(path.join(target, "spec/index.md"))).toBe(true);
    expect(fs.existsSync(path.join(target, ".git"))).toBe(false);

    await withTempDir(async (outside) => {
      const vibestack = path.join(repoRoot, "packages/vibestack/src/spec.ts");
      const PATH = stubPnpm(outside, [
        `if [ "$1" = install ]; then mkdir -p node_modules/.pnpm/effect && echo "export {};" > node_modules/.pnpm/effect/index.js && cp package.json ${shellQuote(path.join(outside, "installed-package.json"))}; fi`,
        `if [ "$1 $2 $3" = "exec vibestack init" ]; then shift 2; exec ${shellQuote(process.execPath)} ${shellQuote(vibestack)} "$@"; fi`,
      ].join("\n"));
      await runNode([cliPath, "installed-order", "--example", "order", "--no-dev"], outside, { PATH });
      const installed = path.join(outside, "installed-order");
      const { stdout: committed } = await execFileAsync("git", ["ls-tree", "-r", "--name-only", "HEAD"], { cwd: installed, encoding: "utf8" });
      expect(fs.existsSync(path.join(installed, "node_modules/.pnpm/effect/index.js"))).toBe(true);
      expect(committed.split("\n").filter((file) => file.split("/").includes("node_modules"))).toEqual([]);
      expect([committed.split("\n").includes("spec/index.md"), await commitsIn(installed)]).toEqual([true, ["Create installed-order with create-vibestack"]]);
      const { stdout: committedManifest } = await execFileAsync("git", ["show", "HEAD:package.json"], { cwd: installed, encoding: "utf8" });
      expect(fs.readFileSync(path.join(outside, "installed-package.json"), "utf8"), "the last install read the package.json init left, which the committed lockfile follows").toEqual(committedManifest);
      const fromTemplate = [".github/workflows/check.yml", ".nvmrc"];
      const committedFromTemplate = (dir: string) => Promise.all(fromTemplate.map(async (file) => (await execFileAsync("git", ["show", `HEAD:${file}`], { cwd: dir, encoding: "utf8" })).stdout));
      const templateFiles = fromTemplate.map((file) => fs.readFileSync(path.join(repoRoot, "template", file), "utf8"));
      expect(await committedFromTemplate(installed)).toEqual(templateFiles);

      await runNode([cliPath, "uninstalled-order", "--example", "order", "--no-install"], outside, { PATH });
      const uninstalled = path.join(outside, "uninstalled-order");
      await execFileAsync(path.join(outside, "bin", "pnpm"), ["install"], { cwd: uninstalled });
      const { stdout: pending } = await execFileAsync("git", ["status", "--porcelain", "--untracked-files=all"], { cwd: uninstalled, encoding: "utf8" });
      expect([fs.existsSync(path.join(uninstalled, "node_modules/.pnpm/effect/index.js")), pending, await commitsIn(uninstalled)]).toEqual([true, "", ["Create uninstalled-order with create-vibestack"]]);

      const published = path.join(outside, "registry", "node_modules", "create-vibestack");
      for (const entry of ["package.json", "dist", "template"]) fs.cpSync(path.join(pkgDir, entry), path.join(published, entry), { recursive: true });
      const archive = path.join(outside, "vibestack.tar.gz");
      await execFileAsync("git", ["archive", "--format=tar.gz", `--prefix=vibestack-${pkgVersion}/`, `--output=${archive}`, "HEAD", "examples/order"], { cwd: repoRoot });
      const github = `data:text/javascript,${encodeURIComponent(`import fs from "node:fs";
globalThis.fetch = async (url) => url === "https://github.com/lalalune/vibestack/archive/refs/tags/v${pkgVersion}.tar.gz" ? new Response(fs.readFileSync(${JSON.stringify(archive)})) : new Response(null, { status: 404 });`)}`;
      await runNode(["--import", github, path.join(published, "dist", "cli.js"), "downloaded-order", "--example", "order", "--no-install"], outside);
      const downloaded = path.join(outside, "downloaded-order");
      expect([fs.existsSync(path.join(downloaded, "spec/index.md")), await committedFromTemplate(downloaded)]).toEqual([true, templateFiles]);
    });
  }), 120_000);

  test("refuses non-empty target directory and unknown options", () => withTempDir(async (cwd) => {
    const existing = path.join(cwd, "taken");
    fs.mkdirSync(existing);
    fs.writeFileSync(path.join(existing, "file.txt"), "occupied\n");

    await Promise.all([
      expect(runNode([cliPath, "taken", "--no-install"], cwd)).rejects.toThrow(),
      expect(runNode([cliPath, "app", "--example", "nonexistent", "--no-install"], cwd)).rejects.toThrow(),
      expect(runNode([cliPath, "app", "--dev", "--no-install"], cwd)).rejects.toThrow("--dev starts the project"),
    ]);
  }));

  test.skipIf(process.platform === "win32")("asks a person at a terminal whether to start Studio and the app, and starts pnpm dev only on yes", async () => {
    const setup = ["install, in a git repository", "exec vibestack init --yes", "--filter @repo/design-system build", "exec vibestack doctor --install"];
    const normalize = (calls: readonly string[]) => [...calls.slice(0, 2), ...calls.slice(2, 4).toSorted(), ...calls.slice(4)];
    const [yes, no, endOfInput] = await Promise.all(["\r", "n\r", "\x04"].map((answer) => withTempDir((cwd) => answerDevPrompt(cwd, answer))));
    expect(yes.out).toMatch(/Docs: https:\/\/vibestack\.fun\/docs[\s\S]*Start Studio and the app now\? \(Y\/n\)[\s\S]*Running pnpm dev in [\s\S]*\[exit 0\]/);
    expect({ yes: normalize(yes.pnpm), no: normalize(no.pnpm), endOfInput: normalize(endOfInput.pnpm) }).toEqual({ yes: [...setup, "dev"], no: setup, endOfInput: setup });
    expect([no.out, endOfInput.out]).toEqual([expect.stringContaining("[exit 0]"), expect.stringContaining("[exit 0]")]);
    expect([yes.commits, no.commits]).toEqual([["Create tty-app with create-vibestack"], ["Create tty-app with create-vibestack"]]);
    expect(no.out + endOfInput.out).not.toContain("Running pnpm dev");
  });

  test("help documents that default scaffolding runs install, init, and doctor", async () => {
    const out = await runNode([cliPath, "--help"]);
    expect(out).toContain("Skip pnpm install, init, and doctor --install");
  });

  test("refuses a Node older than 26 before writing anything, and says how to get Node 26", () => withTempDir(async (cwd) => {
    const olderNode = `data:text/javascript,Object.defineProperty(process,"versions",{value:{...process.versions,node:"24.15.0"}})`;
    await expect(runNode(["--import", olderNode, cliPath, "old-node-app", "--no-install"], cwd)).rejects.toThrow("this is Node 24.15.0; nothing was written. Install Node 26 (for example `nvm install 26`)");
    expect(fs.readdirSync(cwd)).toEqual([]);
    const withoutDirname = `data:text/javascript,${encodeURIComponent(`import { registerHooks } from "node:module";
Object.defineProperty(process, "versions", { value: { ...process.versions, node: "20.10.0" } });
registerHooks({ load(url, context, next) {
  const loaded = next(url, context);
  if (!url.endsWith("/dist/cli.js")) return loaded;
  const source = String(loaded.source);
  const body = source.indexOf("\\n") + 1;
  return { ...loaded, source: \`\${source.slice(0, body)}delete import.meta.dirname; delete import.meta.filename;\${source.slice(body)}\` };
} });`)}`;
    await expect(runNode(["--import", withoutDirname, cliPath, "dirnameless-app", "--no-install"], cwd)).rejects.toThrow("this is Node 20.10.0; nothing was written. Install Node 26");
    expect(fs.readdirSync(cwd)).toEqual([]);
  }));

  test("refuses an unknown target, naming the available ones, and writes nothing", () => withTempDir(async (cwd) => {
    await expect(runNode([cliPath, "no-such-stack", "--target", "python", "--no-install"], cwd)).rejects.toThrow('Unknown target "python". Choose one of: everything-dev');
    expect(fs.readdirSync(cwd)).toEqual([]);
  }));

  test("scaffolds an everything-dev app for --target everything-dev: authored config, the owned spec, and the aligned manifest", () => withTempDir(async (cwd) => {
    await runNode([cliPath, "ed-app", "--target", "everything-dev", "--no-install"], cwd);
    const target = path.join(cwd, "ed-app");
    expect(fs.existsSync(path.join(target, "apps/app/bos.app.ts"))).toBe(true);
    expect(fs.readFileSync(path.join(target, "apps/app/bos.app.ts"), "utf8")).toContain('release: "2.0.0-rc.46"');
    expect(fs.readFileSync(path.join(target, "vibestack.json"), "utf8")).toContain('"apps/app"');
    expect(fs.existsSync(path.join(target, "apps/app/api/src/index.ts"))).toBe(true);
    expect(fs.existsSync(path.join(target, "apps/app/test/drivers/counter.ts"))).toBe(true);
    expect(fs.existsSync(path.join(target, "apps/app/ui/src/routes/_authenticated/counter.tsx"))).toBe(true);
    expect(readJson(path.join(target, "package.json")).dependencies.vibestack).toContain("/lalalune/vibestack/releases/");
  }));
});
