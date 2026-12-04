# create-vibestack

Create a new [Vibestack](https://github.com/lalalune/vibestack) project from the starter template or an official example.

## Usage

```sh
pnpm dlx --package=https://github.com/lalalune/vibestack/releases/latest/download/create-vibestack.tgz create-vibestack my-app
```

It needs Node 26 or later, and refuses an older Node before it writes anything. It runs `git init` in the new
project unless the project is already inside a git repository, so the install's `vibestack link` gives it the hook
that registers each `git worktree add`, and commits the new project once setup is done, so what changes next shows
in `git diff`. Inside another repository the project's `.github/workflows/check.yml` does not run, since GitHub reads
workflows only at a repository's root, and the next steps say that repository's CI must run the check there. Setup installs again after `vibestack init` when init adds to `package.json`, so the committed
`pnpm-lock.yaml` is the one the project's `.github/workflows/check.yml` installs with `--frozen-lockfile`.

### Options

| Flag | Description |
| --- | --- |
| `--example <name>` | Scaffold an example instead of the starter template (`order`, `dashboard`, `fullstack`, `assistant`), with the template's `.github/workflows/check.yml` and the `.nvmrc` it reads |
| `--mode <mode>` | Write `vibestack.json` with `vibelang`, `typescript`, or `specs-only`; where one already exists, as a target's own does, only its `mode` changes |
| `--target <name>` | Scaffold for a target stack instead of the omakase template, from `targets/<name>/` — one directory per target, each carrying its own stack, its `vibestack.json` (mode and stages), and its check workflow. A target's own vibestack version — a root pin or its workspace catalog's entry — is kept unless `--vibestack-version` passes one; a pin that only resolves inside its authoring repository refuses. Adding a target is a directory, not a CLI change |
| `--no-install` | Skip `pnpm install`, `vibestack init`, and `vibestack doctor --install` (which downloads Dafny 4.11 and its Z3, Quint's evaluator and Chromium once, where they are missing); the next steps it prints list them, with a second `pnpm install` for what `vibestack init` adds to `package.json`, and, where it made the repository, a `git add --all && git commit` of the lockfile and agent files they write, which the project's `.github/workflows/check.yml` installs from |
| `--dev` / `--no-dev` | Start `pnpm dev` (Studio and the app) when done, or do not; by default a person in a terminal is asked |
| `--vibestack-version <ver\|path>` | Pin `vibestack` to a specific release URL, `latest`, semver range, local directory, or tarball |
