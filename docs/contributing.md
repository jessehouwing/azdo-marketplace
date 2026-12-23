# Contributing Guide

This repo is an npm workspace monorepo for v6 Azure DevOps extension automation.

## Prerequisites

- Node.js (see `.node-version`)
- npm
- Optional for local end-to-end checks: `tfx-cli` in PATH (not required when using built-in mode, which runs the bundled JS entrypoint)

## Initial setup

```bash
npm install
npm run build
npm run test
python -m pip install --user pre-commit
pre-commit install --install-hooks
```

### Windows PATH setup

On Windows, add user-level paths for `pre-commit` and `actionlint`:

```powershell
npm run setup:windows:path
```

Open a new terminal after running this command.

## Pre-commit hooks

Run hooks manually across the repository:

```bash
pre-commit run --all-files
```

## Workspace structure

- `packages/core`: shared logic
- `packages/azdo-task`: Azure Pipelines adapter
- `packages/github-action`: GitHub Actions adapter
- `packages/azdo-server-task`: server task definition

## Development workflow

1. Implement changes in `packages/core/src` or adapter package as needed.
1. Build all workspaces:

```bash
npm run build
```

1. Run tests:

```bash
npm run test
```

To run a subset of tests, use `--testPathPatterns` (not the deprecated `--testPathPattern`):

```bash
npm test -- --testPathPatterns='query-version'
npm test -- --testPathPatterns='packages/core'
```

1. Lint and format:

```bash
npm run lint
npm run format:check
```

1. Bundle adapters:

```bash
npm run bundle
```

CI, Check Dist, and release builds use `npm run bundle:frozen` to restore the
committed runtime dependency locks without resolving dependency updates. Use the
regular bundle command when intentionally updating those dependencies, and commit
the resulting distribution changes.

## Debugging

### Unit-level debugging

- Run focused tests for the changed area, for example:

```bash
npm test -- --testPathPatterns='query-version'
```

Or run a specific test file directly:

```bash
$env:NODE_OPTIONS='--experimental-vm-modules'; npx jest packages/core/src/__tests__/query-version.test.ts --runInBand
```

> **Note:** Use `--testPathPatterns` (plural). The older `--testPathPattern` is deprecated and no longer works.

- Use the mock platform adapter test helpers in `packages/core/src/__tests__/helpers` to isolate behavior.

### Adapter debugging

- Azure Pipelines adapter entry: `packages/azdo-task/src/main.ts`
- GitHub adapter entry: `packages/github-action/src/main.ts`
- Confirm input mapping and routing logic first before changing core command behavior.

### Auth/OIDC debugging

- Verify secret masking happens immediately after token acquisition.
- Verify service connection/auth-type selection matches operation.
- For OIDC issues, verify tenant, audience, and federated credential subject conditions.

## Testing strategy

Use a narrow-to-broad progression:

1. Run impacted unit tests first.
2. Run all tests once local fixes are stable.
3. Rebuild and rebundle to ensure distribution outputs stay in sync.

## Required end-of-job verification

Before opening a PR, run:

```bash
npm run format
npm run lint:fix
npm run test
npm run bundle
```

## Coding conventions

- Keep `packages/core` platform-agnostic.
- Use adapter abstractions (`IPlatformAdapter`) instead of platform SDKs in core.
- Use ESM import paths with `.js` suffix in TypeScript source where required by project config.
- Keep changes minimal and aligned with existing patterns.

### Logging external values

Use `IPlatformAdapter.writeExternalOutput`, `debugExternalOutput`, `warningExternalOutput`,
or `errorExternalOutput` whenever a log message includes inputs, paths, manifest metadata,
remote responses, child-process output, or error details. Reserve `info`, `debug`, `warning`,
and `error` for task-authored messages without external values.

Every call requires an explicit source, for example
`platform.debugExternalOutput(message, { source: 'repository' })`. Use `repository` for local
files, paths, manifests, and VSIX metadata; `childProcess` for tool diagnostics and captured
stdout/stderr; and `remote` for service response data and task inputs. For derived values,
retain the originating source. Mixed diagnostics use the source of the operation being
reported; entrypoint errors without known provenance use `remote`. The source is attribution
only and does not change filtering.

These methods accept complete messages and preserve the corresponding log level.
`writeExternalOutput` writes an info line, including a trailing newline; callers should not
append one. Azure Pipelines delegates to task-lib's external-output APIs with VSO commands
blocked. GitHub Actions currently has no equivalent API, so its adapter forwards to the
existing Actions core loggers without additional filtering. These methods are not a
replacement for secret masking.

## Documentation updates

If you add or change inputs/operations:

- update `packages/azdo-task/task.json` and/or `action.yml`
- update command composite wrappers (`*/action.yaml`) if relevant
- update docs in this `docs/` folder
