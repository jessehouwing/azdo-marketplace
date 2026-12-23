# v6 in GitHub Actions

This repository ships a **unified JavaScript action** and **composite command wrappers**.

- Unified action: `jessehouwing/azdo-marketplace@v6.5.1`
- Main definition: `action.yml`
- Entry point: `packages/github-action/src/main.ts`

## Minimal usage

```yaml
- uses: jessehouwing/azdo-marketplace@v6.5.1
  with:
    operation: package
```

## Supported operations (unified action)

- `package`
- `patch`
- `download-vsix`
- `publish`
- `unpublish`
- `share`
- `unshare`
- `install`
- `show`
- `query-version`
- `wait-for-validation`
- `wait-for-installation`

## Common inputs

Inputs are trimmed at their edges. CLI option values cannot start with `-`; on Windows, batch command paths and arguments cannot contain `%`, `!`, `"`, or line breaks because `cmd.exe` can interpret them.

### Authentication

- `auth-type`: `pat` | `basic` | `oidc` | `entra-oidc` | `actions-oidc` (default `pat`). `oidc` and `entra-oidc` use a Microsoft Entra token from `azure/login`; `actions-oidc` uses Marketplace Trusted Publishing (Marketplace operations only, see [OIDC note for GitHub Actions](#oidc-note-for-github-actions))
- `token`: secret token when `auth-type=pat` or `auth-type=basic` (not used by the OIDC types)
- `username`: required when `auth-type=basic`
- `service-url`: optional override for Azure DevOps service URL (required for `wait-for-installation` as `https://dev.azure.com/<organization>`; with `auth-type=actions-oidc` it must be unset or `https://marketplace.visualstudio.com`)

### Identity and tooling

- `publisher-id`
- `extension-id`
- `tfx-version`

### Packaging/publish source and overrides

- `manifest-file`
- `working-directory`
- `manifest-file-js`
- `overrides-file`
- `use` (`manifest` or `vsix`)
- `vsix-file`
- `extension-version`, `extension-name`, `extension-visibility`
- `output-path`
- `bypass-validation`
- `share-with`, `unshare-with`
- `no-wait-validation`
- `update-tasks-version`, `update-tasks-id`

### Version resolution (query-version)

- `version-source` (newline-separated list of sources: `marketplace`, `manifest`, `vsix`, or semver literals; highest wins)
- `marketplace-version-action` (`None`, `Major`, `Minor`, `Patch`; applies only to the marketplace source)

### Wait operations

- `max-retries`, `min-timeout`, `max-timeout`
- `accounts`
- `expected-tasks`, `manifest-file`, `vsix-file`
- `timeout-minutes`, `polling-interval-seconds`

## Command reference (unified action)

### `package`

- Required:
  - `operation: package`
- Optional:
  - `publisher-id`, `extension-id`
  - `manifest-file`, `working-directory`, `manifest-file-js`, `overrides-file`
  - `extension-version`, `extension-name`, `extension-visibility`
  - `output-path`
  - `bypass-validation`, `update-tasks-version`, `update-tasks-id`
  - auth/tooling inputs

### `patch`

Edits an existing VSIX without authentication, npm, or tfx-cli.

- Required: `vsix-file` (a path or glob matching exactly one file).
- Optional: `output-path`, `publisher-id`, `extension-id`, `extension-version`,
  `extension-name`, `extension-visibility`, `extension-pricing`,
  `update-tasks-version`, `update-tasks-id`.
- Outputs: `vsix-file`, `vsix-file-name`.
- Identical source bytes and options produce identical patched bytes.

### `download-vsix`

Downloads a published VSIX without patching or re-packaging its bytes.

- Required: `publisher-id`, `extension-id`, usual authentication inputs.
- Optional: `version` (default `latest`), `output-path`, `service-url`, `tfx-version`.
- Outputs: `vsix-file`, `vsix-file-name`.
- `version` selects a published version; `extension-version` is an editing input, not a download selector.
- Missing versions/assets and invalid VSIX responses fail the operation.

Both operations also have composite wrappers: `jessehouwing/azdo-marketplace/patch@v6.5.1`
and `jessehouwing/azdo-marketplace/download-vsix@v6.5.1`.
See [VSIX provenance examples](./vsix-provenance.md) for patch → attest → publish and verified retries.

### `publish`

- Required:
  - `operation: publish`
  - auth inputs (`auth-type` + credentials)
  - `use`
  - `vsix-file` when `use=vsix`
- Optional:
  - identity inputs
  - manifest inputs (`manifest-file`, `working-directory`, `manifest-file-js`, `overrides-file`)
  - metadata override inputs
  - `share-with`, `no-wait-validation`, `update-tasks-version`, `update-tasks-id`

### `unpublish`

- Required:
  - `operation: unpublish`
  - auth inputs
- Optional:
  - `publisher-id`, `extension-id` (can be inferred from `manifest-file` or `vsix-file`)
  - `manifest-file`, `working-directory`, `vsix-file`
  - tooling/service URL overrides

### `share`

- Required:
  - `operation: share`
  - auth inputs
  - `share-with`
- Optional:
  - `publisher-id`, `extension-id` (can be inferred from `manifest-file` or `vsix-file`)
  - `manifest-file`, `working-directory`, `vsix-file`

### `unshare`

- Required:
  - `operation: unshare`
  - auth inputs
  - `unshare-with`
- Optional:
  - `publisher-id`, `extension-id` (can be inferred from `manifest-file` or `vsix-file`)
  - `manifest-file`, `working-directory`, `vsix-file`

### `install`

- Required:
  - `operation: install`
  - auth inputs
  - `accounts`
- Optional:
  - `publisher-id`, `extension-id` (can be inferred from `manifest-file` or `vsix-file`)
  - `manifest-file`, `working-directory`, `vsix-file`
  - `extension-version`

### `show`

- Required:
  - `operation: show`
  - auth inputs
  - `publisher-id`, `extension-id`
- Optional:
  - none

### `query-version`

Resolves the proposed extension version from one or more sources. The highest valid semver wins.

- Required:
  - `operation: query-version`
  - `publisher-id`, `extension-id` (or inferred from manifest/VSIX)
- Conditionally required:
  - auth inputs — only when `marketplace` is in `version-source` (default)
- Optional:
  - `version-source` (default: `marketplace`; newline-separated list of `marketplace`, `manifest`, `vsix`, or semver literals)
  - `marketplace-version-action` (`None`, `Major`, `Minor`, `Patch`; only applies to the marketplace source)
  - `use`, `vsix-file`, `manifest-file`, `working-directory`

### `wait-for-validation`

- Required:
  - `operation: wait-for-validation`
  - auth inputs
- Optional:
  - `publisher-id`, `extension-id` (can be inferred from `manifest-file` or `vsix-file`)
  - `manifest-file`, `working-directory`, `vsix-file`
  - `max-retries`, `min-timeout`, `max-timeout`

### `wait-for-installation`

- Required:
  - `operation: wait-for-installation`
  - auth inputs
  - `accounts`
- Optional:
  - `publisher-id` (if omitted, inferred from `vsix-file` when provided)
  - `extension-id` (if omitted, inferred from `vsix-file` when provided)
  - one of:
    - `expected-tasks` (JSON — see format below)
    - `manifest-file` (task UUID read automatically from manifests)
    - `vsix-file` (task UUID read automatically from VSIX)
  - `working-directory` when `manifest-file` points to manifests under a subfolder
  - `timeout-minutes`, `polling-interval-seconds`

Requests to Azure DevOps during polling suppress interactive sign-in redirects and enable Microsoft account pass-through.

#### `expected-tasks` format

```json
[
  {
    "name": "TaskName",
    "id": "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    "versions": ["1.0.0", "2.0.0"]
  }
]
```

The `id` (task UUID from `task.json`) is optional but strongly recommended. When Azure DevOps already has a higher version of a task installed for the same major version line, the API only returns that higher version by default. Providing `id` allows the action to re-query by UUID to check all installed versions. Without `id`, the action errors immediately when a higher version is detected rather than polling indefinitely.

## Working directory for manifest-based operations

Use `working-directory` when your extension manifest lives in a subfolder and you want `manifest-file` patterns to stay relative to that folder.

```yaml
- uses: jessehouwing/azdo-marketplace@v6.5.1
  with:
    operation: package
    working-directory: tests/sample-extension
    manifest-file: vss-extension.json
```

When `working-directory` is omitted, manifest discovery falls back to the current working directory.

## Unified action outputs

- `vsix-file` (package/patch/publish/download-vsix)
- `vsix-file-name` (package/patch/publish/download-vsix)
- `metadata` (show)
- `proposed-version` (query-version) — highest version from all sources
- `current-version` (query-version) — resolved version before increment (from the winning `version-source`)
- `version-source` (query-version) — which source won: `marketplace`, `manifest`, `vsix`, or `literal`

## Status and control flow

GitHub Actions does not use legacy task status outputs such as `published`, `shared`, `unshared`, `installed`, `waitForValidation`, or `waitForInstallation`.

Use built-in status fields for both the unified action and composite wrappers:

- `${{ steps.<step_id>.outcome }}` (`success`, `failure`, `cancelled`, `skipped`)
- `${{ steps.<step_id>.conclusion }}` (especially useful with `continue-on-error`)
- `if: success()`, `if: failure()`, `if: always()`, `if: cancelled()`

## Composite action availability

The repo provides command-focused composite wrappers that internally call the unified action:

- `package/action.yaml`
- `publish/action.yaml`
- `unpublish/action.yaml`
- `share/action.yaml`
- `unshare/action.yaml`
- `install/action.yaml`
- `show/action.yaml`
- `query-version/action.yaml`
- `wait-for-validation/action.yaml`
- `wait-for-installation/action.yaml`

Use these when you prefer a dedicated command surface over setting `operation` manually.

All wrappers use `$/` internally, so the unified action comes from the same commit
as the wrapper rather than floating on `@main` or `@v6`. This preserves callers'
version or commit pins without requiring a checkout. Self-repository references
require GitHub Actions runner 2.336.0 or newer (including self-hosted runners).

### Example using a composite action

```yaml
- uses: jessehouwing/azdo-marketplace/package@v6.5.1
  id: package

- run: echo "VSIX: ${{ steps.package.outputs.vsix-file }}"
- run: echo "VSIX filename: ${{ steps.package.outputs.vsix-file-name }}"
```

## Recommended publish example (OIDC)

```yaml
permissions:
  contents: read
  id-token: write

steps:
  - uses: actions/checkout@v4

  - uses: azure/login@v2
    with:
      client-id: ${{ secrets.AZURE_CLIENT_ID }}
      tenant-id: ${{ secrets.AZURE_TENANT_ID }}
      subscription-id: ${{ secrets.AZURE_SUBSCRIPTION_ID }}

  - id: package
    uses: jessehouwing/azdo-marketplace@v6.5.1
    with:
      operation: package

  - uses: jessehouwing/azdo-marketplace@v6.5.1
    with:
      operation: publish
      auth-type: entra-oidc
      use: vsix
      vsix-file: ${{ steps.package.outputs.vsix-file }}
```

## Publish example (Marketplace Trusted Publishing)

No Azure app registration, `azure/login` step or token secret is needed: the Marketplace publisher trusts this workflow directly. See [authentication-and-oidc.md](./authentication-and-oidc.md#github-actions-marketplace-trusted-publishing-actions-oidc) for the one-time policy setup.

```yaml
permissions:
  contents: read
  id-token: write

steps:
  - uses: actions/checkout@v4

  - id: package
    uses: jessehouwing/azdo-marketplace@v6.5.1
    with:
      operation: package

  - uses: jessehouwing/azdo-marketplace@v6.5.1
    with:
      operation: publish
      auth-type: actions-oidc
      use: vsix
      vsix-file: ${{ steps.package.outputs.vsix-file }}
```

The publisher is read from the VSIX (or from the manifest when publishing from it). Set `publisher-id` to override that.

## Query-version examples

### Auto-increment marketplace version (default)

```yaml
- id: version
  uses: jessehouwing/azdo-marketplace@v6.5.1
  with:
    operation: query-version
    auth-type: pat
    token: ${{ secrets.MARKETPLACE_PAT }}
    marketplace-version-action: Patch
```

### First publish with fallback (marketplace + literal)

```yaml
- id: version
  uses: jessehouwing/azdo-marketplace@v6.5.1
  with:
    operation: query-version
    auth-type: pat
    token: ${{ secrets.MARKETPLACE_PAT }}
    marketplace-version-action: Patch
    version-source: |
      marketplace
      1.0.0
```

### Use version from manifest only (no auth required)

```yaml
- id: version
  uses: jessehouwing/azdo-marketplace@v6.5.1
  with:
    operation: query-version
    version-source: manifest
```

### GitVersion or external tool integration (no auth required)

```yaml
- id: version
  uses: jessehouwing/azdo-marketplace@v6.5.1
  with:
    operation: query-version
    version-source: |
      ${{ steps.gitversion.outputs.semVer }}
```

### Highest-wins across multiple sources

```yaml
- id: version
  uses: jessehouwing/azdo-marketplace@v6.5.1
  with:
    operation: query-version
    auth-type: pat
    token: ${{ secrets.MARKETPLACE_PAT }}
    marketplace-version-action: Patch
    version-source: |
      marketplace
      ${{ steps.gitversion.outputs.semVer }}
      manifest
```

Use the output for subsequent steps:

```yaml
- run: echo "Proposed version: ${{ steps.version.outputs.proposed-version }} (from ${{ steps.version.outputs.version-source }})"
```

## OIDC note for GitHub Actions

### `entra-oidc` (alias `oidc`)

Authenticate to Azure first (for example using `azure/login@v2`) and ensure your federated identity can request a token for resource `499b84ac-1321-427f-aa17-267ca6975798`.
This works for every operation, including the ones that talk to Azure DevOps organizations (`install`, `wait-for-installation`).

### `actions-oidc`

The Marketplace exchanges the job's GitHub OIDC token for a short-lived credential for one publisher. The trust policy lives on the Marketplace publisher, not on an Azure DevOps organization, so:

- it only works for Marketplace operations: `install` and `wait-for-installation` are rejected, use `entra-oidc` or `pat` in those steps
- the Marketplace only accepts it for uploading, updating and reading extensions: `share`, `unshare` and `unpublish` are rejected too
- `service-url` must be unset or `https://marketplace.visualstudio.com`
- `token` and `username` are ignored
- every step requests its own credential, valid for about 15 minutes

See [authentication-and-oidc.md](./authentication-and-oidc.md) for full setup guidance.
