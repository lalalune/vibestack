#!/usr/bin/env node
import { execFile, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const EXAMPLES = ["order", "dashboard", "fullstack", "assistant"] as const;
const MODES = ["vibelang", "typescript", "specs-only"] as const;
const GITHUB_RELEASES_BASE = "https://github.com/lalalune/vibestack/releases";
const VIBESTACK_LATEST_URL = `${GITHUB_RELEASES_BASE}/latest/download/vibestack.tgz`;
const DOCS_URL = "https://vibestack.fun/docs";
const EXPLAINER_URL = "https://vibestack.fun/#explainer";
const STUDIO_URL = "http://localhost:4321";
const APP_URL = "http://localhost:5173";
const THROUGH_SHELL = process.platform === "win32";
const MIN_NODE = 26;

/** What installs the tools a first `pnpm check` runs beside the packages: Dafny and its Z3, Quint's evaluator and Chromium. */
const INSTALL_TOOLS = ["exec", "vibestack", "doctor", "--install"] as const;
const INSTALL_TOOLS_COMMAND = `pnpm ${INSTALL_TOOLS.join(" ")}`;
/** What writes the agent instructions, SPEC.md and the managed skills into a new project once its packages are installed. */
const INIT = ["exec", "vibestack", "init", "--yes"] as const;
const INIT_COMMAND = `pnpm ${INIT.join(" ")}`;

function releaseTarball(pkg: "vibestack" | "vibestack-studio", version: string): string {
  return `${GITHUB_RELEASES_BASE}/download/v${version}/${pkg}-${version}.tgz`;
}

type ExampleName = (typeof EXAMPLES)[number];
type ProjectMode = (typeof MODES)[number];
type DevStart = "ask" | "start" | "skip";

type ProjectSource =
  | { readonly kind: "template" }
  | { readonly kind: "example"; readonly name: ExampleName };

type CliCommand =
  | { readonly kind: "help" }
  | { readonly kind: "version" }
  | { readonly kind: "error"; readonly message: string }
  | {
      readonly kind: "create";
      readonly targetArg: string;
      readonly targetDir: string;
      readonly projectName: string;
      readonly source: ProjectSource;
      readonly mode: ProjectMode | undefined;
      readonly target: string | undefined;
      readonly install: boolean;
      readonly dev: DevStart;
      readonly vibestackVersion: string | undefined;
    };
type CreateCommand = Extract<CliCommand, { kind: "create" }>;

const EXCLUDED_ENTRIES = new Set([
  "node_modules",
  "dist",
  "gen",
  ".cache",
  ".turbo",
  ".spec-cache",
  ".vibe",
  "generated",
  "storybook-static",
  ".DS_Store",
  ".studio",
  ".lemmascript",
  "_apalache-out",
  "__traces__",
  ".alchemy",
  ".wrangler",
]);

const USAGE = [
  "Usage: create-vibestack <project-name> [options]",
  "",
  "Options:",
  "  --example <order|dashboard|fullstack|assistant>  Scaffold an official example",
  "  --mode <vibelang|typescript|specs-only>          Write vibestack.json with mode",
  "  --target <name>                                 Scaffold for a target stack (targets/<name>; default: the omakase template)",
  "  --no-install                                     Skip pnpm install, init, and doctor --install",
  "  --dev                                            Start pnpm dev (Studio and the app) when done",
  "  --no-dev                                         Do not offer to start pnpm dev",
  "  --vibestack-version <ver|path>                   Pin vibestack version or local path",
  "  -v, --version                                    Show CLI version",
  "  -h, --help                                       Show this help message",
  "",
].join("\n");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJsonFile(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`${file} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}

function isExampleName(value: string): value is ExampleName {
  return EXAMPLES.some((item) => item === value);
}

function isProjectMode(value: string): value is ProjectMode {
  return MODES.some((item) => item === value);
}

function availableTargets(packageRoot: string): string[] {
  const roots = [path.join(packageRoot, "targets"), path.resolve(packageRoot, "..", "..", "targets")].filter((root) => fs.existsSync(root));
  return [...new Set(roots.flatMap((root) => fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory() && /^[a-z][a-z0-9-]*$/.test(entry.name) && fs.existsSync(path.join(root, entry.name, "package.json"))).map((entry) => entry.name)))].sort();
}

function knownTargets(packageRoot: string): string {
  const names = availableTargets(packageRoot);
  return names.length === 0 ? "No targets are bundled in this release." : `Choose one of: ${names.join(", ")}.`;
}

function readPackageVersion(packageRoot: string): string {
  const raw: unknown = JSON.parse(fs.readFileSync(path.join(packageRoot, "package.json"), "utf8"));
  if (isRecord(raw) && typeof raw.version === "string" && raw.version.length > 0) {
    return raw.version;
  }
  return "0.2.0";
}

function sanitizeProjectName(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[._-]+/, "")
    .replace(/[-.]+$/, "");
  return cleaned.length > 0 ? cleaned : "my-vibestack-app";
}

function normalizeVersionSpec(raw: string, cwd: string): string {
  if (raw === "latest") {
    return VIBESTACK_LATEST_URL;
  }
  if (raw.startsWith("file:")) {
    const rest = raw.slice("file:".length);
    return path.isAbsolute(rest) ? raw : `file:${path.resolve(cwd, rest)}`;
  }
  const looksLocal = raw.startsWith(".") || raw.startsWith("/") || path.isAbsolute(raw);
  const resolved = path.resolve(cwd, raw);
  if (looksLocal || fs.existsSync(resolved)) {
    return `file:${resolved}`;
  }
  return raw;
}

function formatYamlScalar(value: string): string {
  if (/[:\s#"'{}[\],&*?|>!%@`]/.test(value)) {
    return JSON.stringify(value);
  }
  return value;
}

function takeFlagValue(argv: readonly string[], index: number, flag: string): { value: string; nextIndex: number } | undefined {
  const token = argv[index];
  if (token === undefined) return undefined;
  const eq = token.indexOf("=");
  if (eq >= 0) {
    const value = token.slice(eq + 1);
    return value.length > 0 ? { value, nextIndex: index } : undefined;
  }
  const next = argv[index + 1];
  if (next === undefined || next.startsWith("-")) {
    return undefined;
  }
  if (token !== flag) return undefined;
  return { value: next, nextIndex: index + 1 };
}

function parseArgs(argv: readonly string[], cwd: string): CliCommand {
  let targetArg: string | undefined;
  let source: ProjectSource = { kind: "template" };
  let mode: ProjectMode | undefined;
  let target: string | undefined;
  let install = true;
  let dev: DevStart = "ask";
  let vibestackVersion: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) continue;
    if (arg === "-h" || arg === "--help") return { kind: "help" };
    if (arg === "-v" || arg === "--version") return { kind: "version" };
    if (arg === "--no-install") {
      install = false;
      continue;
    }
    if (arg === "--dev" || arg === "--no-dev") {
      dev = arg === "--dev" ? "start" : "skip";
      continue;
    }
    if (arg === "--example" || arg.startsWith("--example=")) {
      const taken = takeFlagValue(argv, i, "--example");
      if (!taken) return { kind: "error", message: `Missing value for --example. Choose one of: ${EXAMPLES.join(", ")}.` };
      if (!isExampleName(taken.value)) {
        return { kind: "error", message: `Unknown example "${taken.value}". Choose one of: ${EXAMPLES.join(", ")}.` };
      }
      source = { kind: "example", name: taken.value };
      i = taken.nextIndex;
      continue;
    }
    if (arg === "--mode" || arg.startsWith("--mode=")) {
      const taken = takeFlagValue(argv, i, "--mode");
      if (!taken) return { kind: "error", message: `Missing value for --mode. Choose one of: ${MODES.join(", ")}.` };
      if (!isProjectMode(taken.value)) {
        return { kind: "error", message: `Unknown mode "${taken.value}". Choose one of: ${MODES.join(", ")}.` };
      }
      mode = taken.value;
      i = taken.nextIndex;
      continue;
    }
    if (arg === "--target" || arg.startsWith("--target=")) {
      const taken = takeFlagValue(argv, i, "--target");
      if (!taken) return { kind: "error", message: `Missing value for --target. ${knownTargets(PACKAGE_ROOT)}` };
      if (!availableTargets(PACKAGE_ROOT).includes(taken.value)) {
        return { kind: "error", message: `Unknown target "${taken.value}". ${knownTargets(PACKAGE_ROOT)}` };
      }
      target = taken.value;
      i = taken.nextIndex;
      continue;
    }
    if (arg === "--vibestack-version" || arg.startsWith("--vibestack-version=")) {
      const taken = takeFlagValue(argv, i, "--vibestack-version");
      if (!taken) return { kind: "error", message: "Missing value for --vibestack-version." };
      vibestackVersion = normalizeVersionSpec(taken.value, cwd);
      i = taken.nextIndex;
      continue;
    }
    if (arg.startsWith("-")) {
      return { kind: "error", message: `Unknown option "${arg}".` };
    }
    if (targetArg !== undefined) {
      return { kind: "error", message: `Unexpected extra argument "${arg}".` };
    }
    targetArg = arg;
  }

  if (targetArg === undefined) {
    return { kind: "error", message: "Missing project name." };
  }
  if (dev === "start" && !install) {
    return { kind: "error", message: "--dev starts the project, which needs its install: drop --no-install." };
  }
  if (target !== undefined && source.kind === "example") {
    return { kind: "error", message: "Examples scaffold the default template; drop --example to scaffold a target." };
  }

  const targetDir = path.resolve(cwd, targetArg);
  const projectName = sanitizeProjectName(path.basename(targetDir));
  return {
    kind: "create",
    targetArg,
    targetDir,
    projectName,
    source,
    mode,
    target,
    install,
    dev,
    vibestackVersion,
  };
}

/** Refuse before writing anything on a Node older than the project's tools need, since its install would fail half done. */
function refuseOlderNode(version: string): void {
  if (Number(version.split(".")[0]) >= MIN_NODE) return;
  throw new Error(`Vibestack needs Node ${MIN_NODE} or later, and this is Node ${version}; nothing was written. Install Node ${MIN_NODE} (for example \`nvm install ${MIN_NODE}\`) and run create-vibestack again.`);
}

function validateTargetDir(targetDir: string): void {
  if (fs.existsSync(targetDir)) {
    const stats = fs.statSync(targetDir);
    if (!stats.isDirectory()) {
      throw new Error(`Target path exists and is not a directory: ${targetDir}`);
    }
    if (fs.readdirSync(targetDir).length > 0) {
      throw new Error(`Target directory is not empty: ${targetDir}`);
    }
    return;
  }
  fs.mkdirSync(targetDir, { recursive: true });
}

async function copyDirectory(srcDir: string, destDir: string, options: { readonly skipLockfile: boolean }): Promise<void> {
  const files: { readonly srcPath: string; readonly destPath: string }[] = [];
  const collect = (fromDir: string, toDir: string): void => {
    fs.mkdirSync(toDir, { recursive: true });
    for (const entry of fs.readdirSync(fromDir, { withFileTypes: true })) {
      if (EXCLUDED_ENTRIES.has(entry.name)) continue;
      if (options.skipLockfile && entry.name === "pnpm-lock.yaml") continue;
      const srcPath = path.join(fromDir, entry.name);
      const destName = entry.name === "_gitignore" ? ".gitignore" : entry.name;
      const destPath = path.join(toDir, destName);
      if (entry.isDirectory()) {
        collect(srcPath, destPath);
      } else if (entry.isFile()) {
        files.push({ srcPath, destPath });
      }
    }
  };
  collect(srcDir, destDir);

  const concurrency = 16;
  let nextIndex = 0;
  const worker = async (): Promise<void> => {
    while (nextIndex < files.length) {
      const item = files[nextIndex++];
      if (!item) break;
      await fs.promises.copyFile(item.srcPath, item.destPath, fs.constants.COPYFILE_FICLONE);
      const { mode } = await fs.promises.stat(item.srcPath);
      if ((mode & 0o111) !== 0) {
        await fs.promises.chmod(item.destPath, mode);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, files.length) }, () => worker()));
}

function resolveTemplateDir(packageRoot: string, target?: string): string {
  const dirName = target === undefined ? "template" : path.join("targets", target);
  const candidates = [
    path.join(packageRoot, dirName),
    path.resolve(packageRoot, "..", "..", dirName),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, "package.json"))) {
      return candidate;
    }
  }
  throw new Error(`Bundled template directory could not be found${target === undefined ? "" : ` for target "${target}"`}.`);
}

async function detectTarFlavor(): Promise<"bsd" | "gnu" | "other"> {
  try {
    const { stdout, stderr } = await execFileAsync("tar", ["--version"], { encoding: "utf8" });
    const text = `${stdout}\n${stderr}`;
    if (/bsdtar/i.test(text)) return "bsd";
    if (/GNU tar/i.test(text)) return "gnu";
  } catch {
    // Unknown tar flavor; fall back to two-pass extraction via temp file.
  }
  return "other";
}

async function extractExampleStream(
  body: ReadableStream<Uint8Array>,
  name: ExampleName,
  targetDir: string,
  flavor: "bsd" | "gnu",
): Promise<void> {
  const args = flavor === "bsd"
    ? ["-xzf", "-", "--strip-components=3", "-C", targetDir, `--include=*/examples/${name}/*`]
    : ["-xzf", "-", "--strip-components=3", "-C", targetDir, "--wildcards", `*/examples/${name}/*`];
  const child = spawn("tar", args, { stdio: ["pipe", "ignore", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
  const exitPromise = new Promise<number>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
  const streamPromise = pipeline(
    Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0]),
    child.stdin,
  ).catch(() => {});
  const [status] = await Promise.all([exitPromise, streamPromise]);
  if (status !== 0) {
    throw new Error(`Failed to extract example "${name}": ${stderr.trim()}`);
  }
  if (fs.readdirSync(targetDir).length === 0) {
    throw new Error(`Example "${name}" was not found in the downloaded archive.`);
  }
}

async function downloadExampleFromGitHub(name: ExampleName, version: string, targetDir: string): Promise<void> {
  const urls = [
    `https://github.com/lalalune/vibestack/archive/refs/tags/v${version}.tar.gz`,
    "https://github.com/lalalune/vibestack/archive/refs/heads/main.tar.gz",
  ];
  const flavorPromise = detectTarFlavor();
  let response: Response | undefined;
  for (const url of urls) {
    const attempt = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(60_000) });
    if (attempt.ok) {
      response = attempt;
      break;
    }
  }
  if (!response) {
    throw new Error(`Failed to download example "${name}" from GitHub.`);
  }
  const flavor = await flavorPromise;
  if (flavor !== "other" && response.body) {
    await extractExampleStream(response.body, name, targetDir, flavor);
    fs.rmSync(path.join(targetDir, "pnpm-lock.yaml"), { force: true });
    return;
  }

  const archiveBytes = Buffer.from(await response.arrayBuffer());
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "create-vibestack-"));
  const tarballPath = path.join(tmpDir, "vibestack.tar.gz");
  try {
    fs.writeFileSync(tarballPath, archiveBytes);
    const listed = spawnSync("tar", ["-tzf", tarballPath], { encoding: "utf8" });
    if (listed.status !== 0) {
      throw new Error(`Failed to read downloaded archive: ${listed.stderr.trim()}`);
    }
    const firstEntry = listed.stdout.split("\n").find((line) => line.includes(`/examples/${name}/`));
    if (!firstEntry) {
      throw new Error(`Example "${name}" was not found in the downloaded archive.`);
    }
    const archiveRoot = firstEntry.split("/", 1)[0];
    if (!archiveRoot) {
      throw new Error(`Unexpected archive layout for example "${name}".`);
    }
    const member = `${archiveRoot}/examples/${name}`;
    const extracted = spawnSync("tar", ["-xzf", tarballPath, "--strip-components=3", "-C", targetDir, member], {
      encoding: "utf8",
    });
    if (extracted.status !== 0) {
      throw new Error(`Failed to extract example "${name}": ${extracted.stderr.trim()}`);
    }
    fs.rmSync(path.join(targetDir, "pnpm-lock.yaml"), { force: true });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/** The template's files every project takes, an example too: the workflow that runs `pnpm check --frozen` on each push and pull request, and the Node version it sets up. */
const EVERY_PROJECT_FROM_TEMPLATE = [".github/workflows/check.yml", ".nvmrc"] as const;

async function populateTarget(source: ProjectSource, packageRoot: string, pkgVersion: string, targetDir: string, target?: string): Promise<void> {
  const templateDir = resolveTemplateDir(packageRoot, target);
  if (source.kind === "template") {
    await copyDirectory(templateDir, targetDir, { skipLockfile: false });
    return;
  }
  const localExampleDir = path.resolve(packageRoot, "..", "..", "examples", source.name);
  if (fs.existsSync(path.join(localExampleDir, "package.json"))) {
    await copyDirectory(localExampleDir, targetDir, { skipLockfile: true });
  } else {
    await downloadExampleFromGitHub(source.name, pkgVersion, targetDir);
  }
  for (const file of EVERY_PROJECT_FROM_TEMPLATE) {
    fs.mkdirSync(path.dirname(path.join(targetDir, file)), { recursive: true });
    fs.copyFileSync(path.join(templateDir, file), path.join(targetDir, file));
  }
}

function isCatalogAllowedVersion(spec: string): boolean {
  return !/^(?:file:|link:|workspace:|https?:|git\+|git:|github:)/i.test(spec);
}

function rewriteManifest(
  pkgPath: string,
  vibestackVersion: string,
  replaceCatalog: boolean,
  projectName?: string,
): void {
  if (!fs.existsSync(pkgPath)) return;
  const parsed: unknown = parseJsonFile(pkgPath);
  if (!isRecord(parsed)) return;
  if (projectName !== undefined) {
    parsed.name = projectName;
  }
  for (const field of ["dependencies", "devDependencies"] as const) {
    const group = parsed[field];
    if (isRecord(group) && typeof group.vibestack === "string" && (replaceCatalog || group.vibestack !== "catalog:")) {
      group.vibestack = vibestackVersion;
    }
  }
  fs.writeFileSync(pkgPath, `${JSON.stringify(parsed, null, 2)}\n`);
}

function yamlCatalogEntry(workspacePath: string): string | undefined {
  const match = fs.readFileSync(workspacePath, "utf8").match(/^\s*vibestack:\s*(.+?)\s*$/m);
  if (match === null) return undefined;
  const quoted = match[1]?.match(/^"(.*)"$/) ?? match[1]?.match(/^'(.*)'$/);
  return quoted ? quoted[1] : match[1];
}

function pinnedVibestack(targetDir: string, target: string): string | undefined {
  const parsed: unknown = parseJsonFile(path.join(targetDir, "package.json"));
  let spec: string | undefined;
  for (const field of ["dependencies", "devDependencies"] as const) {
    const group = isRecord(parsed) ? parsed[field] : undefined;
    if (isRecord(group) && typeof group.vibestack === "string") {
      spec = group.vibestack;
      break;
    }
  }
  if (spec !== undefined && !spec.startsWith("catalog:")) {
    if (/^(?:file|link|workspace):/i.test(spec) || spec.startsWith(".") || spec.startsWith("/")) {
      throw new Error(`Target "${target}" pins vibestack as "${spec}", which only resolves inside its authoring repository. A target must pin a published version or an absolute URL.`);
    }
    return spec;
  }
  const workspacePath = path.join(targetDir, "pnpm-workspace.yaml");
  return spec === "catalog:" && fs.existsSync(workspacePath) ? yamlCatalogEntry(workspacePath) : undefined;
}

function applyProjectCustomizations(
  targetDir: string,
  projectName: string,
  vibestackVersion: string,
  mode: ProjectMode | undefined,
): void {
  const useCatalog = isCatalogAllowedVersion(vibestackVersion);
  rewriteManifest(path.join(targetDir, "package.json"), vibestackVersion, !useCatalog, projectName);

  if (!useCatalog) {
    for (const container of ["apps", "packages"]) {
      const containerDir = path.join(targetDir, container);
      if (!fs.existsSync(containerDir)) continue;
      for (const entry of fs.readdirSync(containerDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        rewriteManifest(path.join(containerDir, entry.name, "package.json"), vibestackVersion, true);
      }
    }
  }

  const workspacePath = path.join(targetDir, "pnpm-workspace.yaml");
  if (fs.existsSync(workspacePath)) {
    const current = fs.readFileSync(workspacePath, "utf8");
    const updated = useCatalog
      ? current.replace(/^(\s*vibestack:\s*).+$/m, (_match, prefix: string) => `${prefix}${formatYamlScalar(vibestackVersion)}`)
      : current.replace(/^\s*vibestack:.*\r?\n/m, "");
    fs.writeFileSync(workspacePath, updated);
  }

  const readmePath = path.join(targetDir, "README.md");
  if (fs.existsSync(readmePath)) {
    const current = fs.readFileSync(readmePath, "utf8");
    const updated = current.replaceAll("my-vibestack-app", projectName);
    fs.writeFileSync(readmePath, updated);
  }

  if (mode !== undefined) {
    const configPath = path.join(targetDir, "vibestack.json");
    const existing: unknown = fs.existsSync(configPath) ? parseJsonFile(configPath) : undefined;
    fs.writeFileSync(configPath, `${JSON.stringify({ ...(isRecord(existing) ? existing : {}), mode }, null, 2)}\n`);
  }
}

function pnpm(args: readonly string[]): readonly [file: string, args: readonly string[]] {
  return THROUGH_SHELL ? [["pnpm", ...args].join(" "), []] : ["pnpm", args];
}

function runPnpmAsync(args: readonly string[], cwd: string): Promise<number> {
  const child = spawn(...pnpm(args), { cwd, stdio: "inherit", shell: THROUGH_SHELL });
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
}

/** Where the new project's history lives: a repository create-vibestack made at its root, the repository it already sat inside, whose root GitHub reads workflows from, or none, where there is no git. */
type Repository =
  | { readonly kind: "made" }
  | { readonly kind: "enclosing"; readonly root: string }
  | { readonly kind: "none" };

/** Make the project a git repository, unless it is already inside one or there is no git, so the install's `vibestack link` gives it the worktree hook. */
function initRepository(targetDir: string): Repository {
  const enclosing = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd: targetDir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  if (enclosing.error) return { kind: "none" };
  if (enclosing.status === 0) return { kind: "enclosing", root: enclosing.stdout.trim() };
  return spawnSync("git", ["init", "--quiet"], { cwd: targetDir, stdio: "ignore" }).status === 0 ? { kind: "made" } : { kind: "none" };
}

/** What a project inside another repository must ask of that repository's CI, since GitHub runs only the workflows at a repository's root. */
function enclosingRepositoryCi(targetDir: string, repository: Repository): readonly string[] {
  if (repository.kind !== "enclosing") return [];
  const project = path.relative(repository.root, fs.realpathSync(targetDir));
  return [`This project is inside the git repository at ${repository.root}, and GitHub runs only the workflows in that repository's root .github/workflows, so the project's own .github/workflows/check.yml does not run: have that repository's CI run ${INSTALL_TOOLS_COMMAND} and pnpm check --frozen in ${shellWord(project)}.`];
}

/** Commit the new project, so what the agent and `pnpm check` change next shows in `git diff`. */
function commitProject(targetDir: string, projectName: string): void {
  const git = (args: readonly string[]) => spawnSync("git", args, { cwd: targetDir, encoding: "utf8", stdio: ["ignore", "ignore", "pipe"] });
  const failed = [["add", "--all"], ["commit", "--quiet", "--message", `Create ${projectName} with create-vibestack`]]
    .map((args) => git(args))
    .find((result) => result.status !== 0);
  if (failed) {
    process.stderr.write(`\nWarning: git could not make the project's first commit: ${failed.stderr.trim()}\nMake it with: git add --all && git commit\n`);
  }
}

async function installAndSetup(targetDir: string): Promise<void> {
  const hasWorkspace = fs.existsSync(path.join(targetDir, "pnpm-workspace.yaml"));
  const installArgs = ["install", "--no-frozen-lockfile", ...(hasWorkspace ? [] : ["--ignore-workspace"])];

  const install = async (): Promise<void> => {
    const installStatus = await runPnpmAsync(installArgs, targetDir);
    if (installStatus !== 0) {
      throw new Error(`pnpm ${installArgs.join(" ")} exited with status ${installStatus}.`);
    }
  };
  const manifest = (): string => fs.readFileSync(path.join(targetDir, "package.json"), "utf8");

  await install();
  const installedManifest = manifest();
  const initStatus = await runPnpmAsync(INIT, targetDir);
  if (initStatus !== 0) {
    throw new Error(`${INIT_COMMAND} exited with status ${initStatus}.`);
  }
  if (manifest() !== installedManifest) await install();
  const hasTokens = fs.existsSync(path.join(targetDir, "packages", "design-system", "tokens.json"));
  const [tokensStatus, toolsStatus] = await Promise.all([
    hasTokens ? runPnpmAsync(["--filter", "@repo/design-system", "build"], targetDir) : Promise.resolve(0),
    runPnpmAsync(INSTALL_TOOLS, targetDir),
  ]);
  if (tokensStatus !== 0) {
    throw new Error(`pnpm --filter @repo/design-system build exited with status ${tokensStatus}.`);
  }
  if (toolsStatus !== 0) {
    process.stderr.write(`\nWarning: ${INSTALL_TOOLS_COMMAND} exited with status ${toolsStatus}.\nRetry later with: ${INSTALL_TOOLS_COMMAND}\n`);
  }
}

type DevServes = "studio-and-app" | "studio" | "app" | "none";

function devServes(targetDir: string): DevServes {
  const parsed: unknown = JSON.parse(fs.readFileSync(path.join(targetDir, "package.json"), "utf8"));
  const dev = isRecord(parsed) && isRecord(parsed.scripts) ? parsed.scripts.dev : undefined;
  if (typeof dev !== "string") return "none";
  const studio = /\/\/#studio\b|\b(?:spec|vibestack) studio\b|\bvibestack-studio\b/.test(dev);
  if (!studio) return "app";
  return /\bturbo run dev\b/.test(dev) ? "studio-and-app" : "studio";
}

/** The package's root, from `import.meta.url`, which a Node too old to run the tools still has, so the Node check can answer it. */
const PACKAGE_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PACKAGE_VERSION = readPackageVersion(PACKAGE_ROOT);
const STUDIO_ALONE = `pnpm dlx --package=${releaseTarball("vibestack-studio", PACKAGE_VERSION)} vibestack-studio`;

const SERVES: Record<DevServes, { readonly run: string; readonly says: string; readonly starts: string }> = {
  "studio-and-app": { run: "pnpm dev", says: `pnpm dev serves Studio on ${STUDIO_URL} and the app on ${APP_URL} (or the next free ports).`, starts: "Studio and the app" },
  studio: { run: "pnpm dev", says: `pnpm dev serves Studio on ${STUDIO_URL} (or the next free port).`, starts: "Studio" },
  app: { run: "pnpm dev", says: `pnpm dev starts the app's dev server. ${STUDIO_ALONE} serves Studio beside it on ${STUDIO_URL} (or the next free port).`, starts: "the app" },
  none: { run: STUDIO_ALONE, says: `That serves Studio on ${STUDIO_URL} (or the next free port).`, starts: "Studio" },
};

function shellWord(word: string): string {
  return /^[\w./:@+-]+$/.test(word) ? word : `"${word}"`;
}

/** What commits the lockfile and agent files the steps after `--no-install` write onto the first commit create-vibestack made: the workflow's `pnpm install --frozen-lockfile` needs the lockfile, and the second `pnpm install` brings it in step with what init adds to package.json. */
const COMMIT_INSTALL_COMMAND = 'git add --all && git commit -m "Install"';

function printNextSteps(command: CreateCommand, serves: DevServes, repository: Repository): void {
  const { run, says } = SERVES[serves];
  const lines = [
    "",
    `Created ${command.projectName} in ${command.targetDir}`,
    "",
    "Next steps:",
    `  cd ${shellWord(command.targetArg)}`,
    ...(command.install ? [] : ["  pnpm install", `  ${INIT_COMMAND}`, "  pnpm install", `  ${INSTALL_TOOLS_COMMAND}`, ...(repository.kind === "made" ? [`  ${COMMIT_INSTALL_COMMAND}`] : [])]),
    `  ${run}`,
    "",
    says,
    ...enclosingRepositoryCi(command.targetDir, repository),
    ...(fs.existsSync(path.join(command.targetDir, "packages/cli/src/commands/device.ts"))
      ? ["pnpm cli device puts the app on your phone, from the QR code it prints, or with --ios or --android in a simulator or emulator, with hot reload."]
      : []),
    "Studio is where you read and edit the stories, rules and state machines in spec/.",
    "pnpm check verifies the spec, code and tests, and records or asks for your sign-off.",
    `Three-minute video: ${EXPLAINER_URL}`,
    `Docs: ${DOCS_URL}`,
    "",
  ];
  process.stdout.write(lines.join("\n"));
}

async function confirmDev(serves: DevServes): Promise<boolean> {
  if (!process.stdin.isTTY || !process.stdout.isTTY || process.env.CI) return false;
  const prompt = readline.createInterface({ input: process.stdin, output: process.stdout });
  const stop = new AbortController();
  prompt.once("SIGINT", () => stop.abort());
  prompt.once("close", () => stop.abort());
  const question = `\nStart ${SERVES[serves].starts} now? (Y/n) `;
  const answer = await prompt.question(question, { signal: stop.signal }).catch(() => "n");
  prompt.close();
  return /^(y|yes)?$/i.test(answer.trim());
}

async function wantsDev(command: CreateCommand, serves: DevServes): Promise<boolean> {
  if (serves === "none") {
    if (command.dev === "start") {
      process.stderr.write("--dev: the project has no dev script to start.\n");
      process.exitCode = 1;
    }
    return false;
  }
  switch (command.dev) {
    case "start":
      return true;
    case "skip":
      return false;
    case "ask":
      return command.install && confirmDev(serves);
    default: {
      const _exhaustive: never = command.dev;
      throw new Error(`Unhandled dev choice: ${String(_exhaustive)}`);
    }
  }
}

function runDev(targetDir: string): Promise<number> {
  process.stdout.write(`\nRunning pnpm dev in ${targetDir}; Ctrl-C stops it.\n\n`);
  let stopped = false;
  process.on("SIGINT", () => {
    stopped = true;
  });
  const child = spawn(...pnpm(["dev"]), { cwd: targetDir, stdio: "inherit", shell: THROUGH_SHELL });
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve(stopped ? 0 : (code ?? (signal ? 1 : 0))));
  });
}

async function main(): Promise<void> {
  const command = parseArgs(process.argv.slice(2), process.cwd());

  switch (command.kind) {
    case "help":
      process.stdout.write(USAGE);
      return;
    case "version":
      process.stdout.write(`${PACKAGE_VERSION}\n`);
      return;
    case "error":
      process.stderr.write(`Error: ${command.message}\n\n${USAGE}`);
      process.exitCode = 1;
      return;
    case "create": {
      refuseOlderNode(process.versions.node);
      validateTargetDir(command.targetDir);
      const pinned = command.target !== undefined ? pinnedVibestack(resolveTemplateDir(PACKAGE_ROOT, command.target), command.target) : undefined;
      await populateTarget(command.source, PACKAGE_ROOT, PACKAGE_VERSION, command.targetDir, command.target);
      const vibestackVersion = command.vibestackVersion ?? pinned ?? releaseTarball("vibestack", PACKAGE_VERSION);
      applyProjectCustomizations(command.targetDir, command.projectName, vibestackVersion, command.mode);
      const repository = initRepository(command.targetDir);
      if (command.install) {
        await installAndSetup(command.targetDir);
      }
      if (repository.kind === "made") commitProject(command.targetDir, command.projectName);
      const serves = devServes(command.targetDir);
      printNextSteps(command, serves, repository);
      if (await wantsDev(command, serves)) {
        process.exitCode = await runDev(command.targetDir);
      }
      return;
    }
    default: {
      const _exhaustive: never = command;
      throw new Error(`Unhandled command: ${String(_exhaustive)}`);
    }
  }
}

await main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`Error: ${message}\n`);
  process.exitCode = 1;
});
