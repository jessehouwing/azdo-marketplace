# Authentication and OIDC

This project supports multiple authentication methods across Azure Pipelines and GitHub Actions.

## Mechanisms

### PAT (Personal Access Token)

- Best for quick setup and local experimentation.
- Azure Pipelines: `connectionType: PAT` with a cloud marketplace endpoint service connection (`connectionNamePAT`).
- GitHub Actions: `auth-type: pat` with `token`.
- Typical required scopes depend on operation (publish/share/install/etc.).

### Basic Auth

- Intended for on-prem Azure DevOps Server/TFS scenarios.
- Azure Pipelines: `connectionType: Basic`.
- GitHub Actions: `auth-type: basic` with `username` and `token`.

### OIDC / Workload Identity Federation

- Preferred for CI/CD in cloud environments.
- Avoids long-lived PAT secrets by minting short-lived tokens at runtime.
- Azure Pipelines:
  - `connectionType: WorkloadIdentity` with `connectionNameWorkloadIdentity` (Azure DevOps Workload Identity service connection)
  - `connectionType: AzureRM` with `connectionNameAzureRm` (Azure Resource Manager OIDC connection)
- GitHub Actions, in two flavours:
  - `auth-type: entra-oidc` (`oidc` is the original name and still works): a Microsoft Entra token from an `azure/login` session. See [GitHub Actions OIDC setup (Microsoft Entra)](#github-actions-oidc-setup-microsoft-entra).
  - `auth-type: actions-oidc`: Marketplace Trusted Publishing, using the GitHub job's OIDC token directly. See [GitHub Actions Marketplace Trusted Publishing](#github-actions-marketplace-trusted-publishing-actions-oidc).

|                                                                               | `entra-oidc` (`oidc`)                                                                                                 | `actions-oidc`                                                       |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Trust is configured on                                                        | Entra app registration (federated credential), the Azure DevOps organization and the Marketplace publisher membership | The Marketplace publisher (Trusted Publishing policy)                |
| Needs `azure/login` and the Azure CLI                                         | Yes                                                                                                                   | No                                                                   |
| Needs `permissions: id-token: write`                                          | Yes                                                                                                                   | Yes                                                                  |
| Marketplace uploads and reads (`publish`, `show`, `wait-for-validation`, ...) | Yes                                                                                                                   | Yes                                                                  |
| Marketplace sharing and removal (`share`, `unshare`, `unpublish`)             | Yes                                                                                                                   | No                                                                   |
| Azure DevOps organization operations (`install`, `wait-for-installation`)     | Yes                                                                                                                   | No                                                                   |
| Credential                                                                    | Microsoft Entra access token                                                                                          | Marketplace credential for one publisher, valid for about 15 minutes |

---

## Azure Pipelines OIDC setup (service principal + marketplace access)

This section follows the approach from Jesse Houwing’s guide:
<https://jessehouwing.net/publish-azure-devops-extensions-using-workload-identity-oidc/>.

### 1) Enable workload identity capability in Azure DevOps

- In Azure DevOps organization preview features, enable Workload Identity federation for ARM service connections (if your org still requires this toggle).

### 2) Create an Azure RM service connection using Workload Identity Federation

- In Project Settings → Service connections → New service connection.
- Select **Azure Resource Manager**.
- Choose **Workload Identity Federation** (automatic or manual).
- Save the service connection.

### 3) Ensure the generated service principal exists and is usable

- In Azure Portal, confirm app/service principal details.
- Ensure it has access required for your tenant/subscription context.

### 4) Add the service principal to your Azure DevOps organization users

- Organization Settings → Users → Add users.
- Add the service principal identity.

### 5) Resolve the Azure DevOps identity GUID for that principal

- Run token-based profile query as the principal:

```yaml
- task: AzureCLI@2
  displayName: Fetch profile id
  inputs:
    azureSubscription: <your-oidc-arm-service-connection>
    scriptType: pscore
    scriptLocation: inlineScript
    inlineScript: |
      az rest -u https://app.vssps.visualstudio.com/_apis/profile/profiles/me --resource 499b84ac-1321-427f-aa17-267ca6975798
```

- Capture the identity GUID from the response.

### 6) Grant marketplace publisher access to the service principal

- Open Marketplace publisher management (Publish Extensions → Members).
- Add the service principal identity GUID as member.
- Assign role (`Reader` for validation, then elevate to `Contributor` for publishing if needed).

### 7) Configure the pipeline to request a token and use it

For modern v6 task usage, the recommended approach is to use `connectionType: AzureRM` directly on `azdo-marketplace@6` with your OIDC ARM connection.

```yaml
- task: azdo-marketplace@6
  inputs:
    operation: publish
    connectionType: AzureRM
    connectionNameAzureRm: azure-devops-marketplace-oidc
    use: manifest
```

If you are integrating with legacy steps expecting PAT-backed service connections, you can use the token-override pattern from Jesse’s article (`task.setendpoint` with a runtime token), but this is generally a migration/compatibility path.

---

## GitHub Actions OIDC setup (Microsoft Entra)

Use this when you want one identity for both Marketplace and Azure DevOps organization operations, or when you already manage a service principal for publishing.

### 1) Create an Entra app registration + service principal

- Create/register an app in Microsoft Entra ID.
- Create corresponding service principal.

### 2) Add federated credentials for your GitHub repo/environment

- Configure federated credential subject to match your workflow context (branch/tag/environment).

### 3) Grant Marketplace publisher membership to the service principal identity

- Same requirement as Azure Pipelines: the principal identity must be a member of the Marketplace publisher.

### 4) Authenticate with `azure/login` and run this action with `auth-type: entra-oidc`

`oidc` is the original name for the same behavior and keeps working.

```yaml
permissions:
  id-token: write
  contents: read

steps:
  - uses: azure/login@v2
    with:
      client-id: ${{ secrets.AZURE_CLIENT_ID }}
      tenant-id: ${{ secrets.AZURE_TENANT_ID }}
      subscription-id: ${{ secrets.AZURE_SUBSCRIPTION_ID }}

  - uses: jessehouwing/azdo-marketplace@v6.5.0
    with:
      operation: publish
      auth-type: entra-oidc
      publisher-id: mypublisher
      extension-id: myextension
```

---

## GitHub Actions Marketplace Trusted Publishing (`actions-oidc`)

Trusted Publishing lets a Marketplace publisher trust a specific GitHub workflow. The job's OIDC token is exchanged at the Marketplace for a short-lived credential, so no Entra app registration, `azure/login` step, Azure CLI or stored token is involved. It is the same mechanism Microsoft's `VsixPublisher.exe publish -oidc` uses.

### How it works

1. The action requests the job's GitHub OIDC token for the audience `marketplace.visualstudio.com`.
2. It sends that token, together with the publisher name, to the Marketplace. The Marketplace checks it against the Trusted Publishing policies of that publisher.
3. When a policy matches, the Marketplace returns a credential for that publisher. The action masks it immediately and hands it to tfx-cli the same way as a PAT.

### Setup

1. On the Marketplace, open your publisher and add a policy on its **Trusted Publishing** page. A policy names the repository owner, the repository, the workflow file name (for example `release.yml`) and, optionally, an environment. Policies for private repositories must be used within 48 hours of creating them.
2. Give the job `id-token: write`. This is required, but not sufficient: the Marketplace still needs a matching policy.
3. Use `auth-type: actions-oidc`. No `token` is needed.

```yaml
permissions:
  contents: read
  id-token: write

steps:
  - uses: actions/checkout@v4

  - uses: jessehouwing/azdo-marketplace@v6.5.0
    with:
      operation: publish
      auth-type: actions-oidc
      # publisher-id is optional: it is read from the manifest (or the VSIX) when omitted
```

### Scope and limitations

- **Marketplace only.** The trust is configured on the Marketplace publisher, not on an Azure DevOps organization or a service connection (as it is for Entra and workload identity connections), and the credential is issued by the Marketplace. It cannot authenticate against Azure DevOps organizations (`dev.azure.com`). `install` and `wait-for-installation` are therefore rejected with `actions-oidc`, and `service-url` must be unset or `https://marketplace.visualstudio.com`.
- **Upload, update and read only.** Even on the Marketplace, the credential is only accepted for uploading, updating and reading extensions: `publish`, `query-version`, `show`, `wait-for-validation` and `download-vsix`. The Marketplace refuses `share`, `unshare` and `unpublish` with `403 Forbidden` ("Trusted Publishing credentials only support extension upload and update"), so the action rejects them with `actions-oidc`.

  Use `entra-oidc` or `pat` for the rejected steps, for example:

  ```yaml
  - uses: jessehouwing/azdo-marketplace@v6.5.0
    with:
      operation: publish
      auth-type: actions-oidc

  - uses: azure/login@v2
    with:
      client-id: ${{ secrets.AZURE_CLIENT_ID }}
      tenant-id: ${{ secrets.AZURE_TENANT_ID }}
      subscription-id: ${{ secrets.AZURE_SUBSCRIPTION_ID }}

  - uses: jessehouwing/azdo-marketplace@v6.5.0
    with:
      operation: share
      auth-type: entra-oidc
      publisher-id: mypublisher
      extension-id: myextension
      accounts: my-organization

  - uses: jessehouwing/azdo-marketplace@v6.5.0
    with:
      operation: install
      auth-type: entra-oidc
      publisher-id: mypublisher
      extension-id: myextension
      accounts: my-organization
  ```

- **One publisher per credential.** The publisher is taken from `publisher-id`, otherwise from the VSIX or manifest the operation works on (honoring `overrides-file` when publishing from a manifest). `show` and `download-vsix` require `publisher-id`.
- **Short-lived.** Every step requests its own credential, valid for about 15 minutes. Keep long validation waits short or in a separate step, for example `no-wait-validation: true` on `publish` followed by `wait-for-validation`.
- **No fallback.** When the exchange fails the step fails. A `token` input is ignored (with a warning); it is never used as a fallback.
- **Not a documented API.** The token exchange endpoint is the one `VsixPublisher.exe -oidc` calls; Microsoft does not document it as a stable public API. VsixPublisher only offers `-oidc` for `publish`.
- **Azure Pipelines.** The Azure Pipelines task does not offer this option; use a Workload Identity or Azure RM service connection there.

---

## Troubleshooting checklist

- Azure DevOps org linked to the same Entra tenant as the service principal.
- Service principal added as Azure DevOps org user.
- Service principal identity GUID added to Marketplace publisher members.
- Workflow/pipeline principal can request token for resource `499b84ac-1321-427f-aa17-267ca6975798`.
- OIDC trust conditions (audience/subject/issuer) match actual pipeline/workflow context.

For `actions-oidc`:

- The job has `permissions: id-token: write` (otherwise `ACTIONS_ID_TOKEN_REQUEST_URL` is missing).
- The publisher has a Trusted Publishing policy whose repository owner, repository, workflow file name and environment match the running job exactly.
- A policy for a private repository was used within 48 hours of creating it.
- The publisher in the policy is the one being published to (`publisher-id`, or the publisher in the manifest/VSIX).
- The step does not use `install`, `wait-for-installation`, `share`, `unshare` or `unpublish`, and `service-url` is not set to an Azure DevOps URL.
