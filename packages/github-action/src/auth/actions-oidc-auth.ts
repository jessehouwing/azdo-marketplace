import * as core from '@actions/core';
import type { AuthCredentials, IPlatformAdapter } from '@extension-tasks/core';

const MARKETPLACE_URL = 'https://marketplace.visualstudio.com';
const MARKETPLACE_AUDIENCE = 'marketplace.visualstudio.com';
const TOKEN_EXCHANGE_URL = `${MARKETPLACE_URL}/_apis/gallery/token?api-version=7.2-preview.1`;
const MARKETPLACE_USER_AGENT = 'jessehouwing/azdo-marketplace';
const TOKEN_EXCHANGE_TIMEOUT_MS = 30_000;
const MAX_ERROR_DETAIL_LENGTH = 300;

/**
 * Mint a short-lived Visual Studio Marketplace credential from the GitHub Actions OIDC identity
 * of the running job. No Microsoft Entra app registration, azure/login or Azure CLI is involved.
 *
 * This mirrors `VsixPublisher.exe publish -oidc` (Marketplace "trusted publishing"):
 *
 * 1. Request the job's OIDC token with audience `marketplace.visualstudio.com`.
 * 2. POST it to the Marketplace as `Authorization: FederatedToken <token>` together with the
 *    publisher name. The Marketplace checks it against the publisher's Trusted Publishing policy
 *    (repository, workflow file and optional environment) and answers with a credential that
 *    expires after about 15 minutes.
 * 3. That credential is used like a PAT, so it is returned as `authType: 'pat'` and reaches
 *    tfx-cli through `--auth-type pat --token`.
 *
 * Requirements:
 * - `permissions: id-token: write` on the job
 * - A Trusted Publishing policy on the Marketplace publisher for this repository and workflow
 *
 * Scope: the trust policy lives on the Marketplace publisher, not on an Azure DevOps organization
 * or service connection, so the credential is only valid for Marketplace operations. It cannot
 * authenticate against Azure DevOps organizations (dev.azure.com), unlike a Microsoft Entra token.
 * Even on the Marketplace it only covers uploading, updating and reading extensions: sharing,
 * unsharing and unpublishing are refused with 403 Forbidden.
 *
 * The token exchange endpoint is the one VsixPublisher uses; Microsoft does not document it as
 * a stable public API.
 *
 * @param publisherId - Marketplace publisher to request a credential for
 * @param serviceUrl - Optional service URL; only the public Marketplace is accepted
 * @param platform - Platform adapter for secret masking
 */
export async function getActionsOidcAuth(
  publisherId: string,
  serviceUrl: string | undefined,
  platform: IPlatformAdapter
): Promise<AuthCredentials> {
  if (!publisherId) {
    throw new Error("A publisher ID is required for 'actions-oidc' authentication");
  }

  assertPublicMarketplace(serviceUrl);

  const oidcToken = await requestGitHubOidcToken(platform);

  core.info(
    `Exchanging the GitHub OIDC token for a Marketplace credential for publisher '${publisherId}'...`
  );
  const credential = await exchangeForMarketplaceCredential(oidcToken, publisherId, platform);

  core.info(
    'Successfully obtained a short-lived Marketplace credential (valid for about 15 minutes)'
  );

  return {
    authType: 'pat',
    serviceUrl: MARKETPLACE_URL,
    token: credential,
  };
}

/**
 * The GitHub OIDC token and the credential are only ever sent to the public Marketplace, so a
 * custom service URL would let a misconfiguration (or an untrusted input) redirect them elsewhere.
 */
function assertPublicMarketplace(serviceUrl: string | undefined): void {
  if (!serviceUrl) {
    return;
  }

  let url: URL | undefined;
  try {
    url = new URL(serviceUrl);
  } catch {
    // Reported below with the same guidance
  }

  const isPublicMarketplace =
    url !== undefined &&
    url.origin === MARKETPLACE_URL &&
    !url.username &&
    !url.password &&
    url.pathname === '/' &&
    !url.search &&
    !url.hash;

  if (!isPublicMarketplace) {
    throw new Error(
      `auth-type 'actions-oidc' only works with the public Visual Studio Marketplace (${MARKETPLACE_URL}): ` +
        'its credential is issued by the Marketplace for a publisher and is not valid for Azure DevOps ' +
        "organizations or servers. Remove the 'service-url' input or use a different auth-type."
    );
  }
}

async function requestGitHubOidcToken(platform: IPlatformAdapter): Promise<string> {
  const missing = ['ACTIONS_ID_TOKEN_REQUEST_URL', 'ACTIONS_ID_TOKEN_REQUEST_TOKEN'].filter(
    (name) => !process.env[name]
  );
  if (missing.length > 0) {
    throw new Error(
      `GitHub Actions did not provide an OIDC token (missing ${missing.join(' and ')}). ` +
        "Add 'permissions: id-token: write' to the job that runs this action."
    );
  }

  core.info(`Requesting a GitHub Actions OIDC token for audience '${MARKETPLACE_AUDIENCE}'...`);

  let oidcToken: string;
  try {
    oidcToken = await core.getIDToken(MARKETPLACE_AUDIENCE);
  } catch (error: unknown) {
    throw wrapError(
      `Failed to request a GitHub Actions OIDC token for audience '${MARKETPLACE_AUDIENCE}': ${errorMessage(error)}`,
      error
    );
  }

  // core.getIDToken already masks the token; this keeps the adapter's masking authoritative too
  platform.setSecret(oidcToken);
  return oidcToken;
}

async function exchangeForMarketplaceCredential(
  oidcToken: string,
  publisherId: string,
  platform: IPlatformAdapter
): Promise<string> {
  const actionRef = process.env.GITHUB_ACTION_REF || 'unknown';
  const userAgent = `${MARKETPLACE_USER_AGENT}/${actionRef}`;
  let response: Response;
  let body: string;
  try {
    response = await fetch(TOKEN_EXCHANGE_URL, {
      method: 'POST',
      headers: {
        Authorization: `FederatedToken ${oidcToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': userAgent,
      },
      body: JSON.stringify({ publisherName: publisherId }),
      signal: AbortSignal.timeout(TOKEN_EXCHANGE_TIMEOUT_MS),
    });
    body = await response.text();
  } catch (error: unknown) {
    throw wrapError(
      `Could not reach the Visual Studio Marketplace to exchange the GitHub OIDC token: ${errorMessage(error)}`,
      error
    );
  }

  if (!response.ok) {
    throw new Error(describeExchangeFailure(response.status, body, publisherId));
  }

  const credential = readCredential(body);
  if (!credential) {
    throw new Error(
      'The Visual Studio Marketplace token exchange response did not contain a credential.'
    );
  }

  // Mask before the credential can reach any log or error message
  core.setSecret(credential);
  platform.setSecret(credential);
  return credential;
}

function readCredential(body: string): string | undefined {
  try {
    // Visual Studio services sometimes prefix their JSON with a byte order mark
    const parsed = JSON.parse(body.replace(/^\uFEFF/, '')) as { credential?: unknown };
    return typeof parsed?.credential === 'string' && parsed.credential.length > 0
      ? parsed.credential
      : undefined;
  } catch {
    return undefined;
  }
}

function describeExchangeFailure(status: number, body: string, publisherId: string): string {
  const detail = summarizeResponseBody(body);
  let message =
    `The Visual Studio Marketplace rejected the GitHub OIDC token exchange for publisher '${publisherId}' ` +
    `(HTTP ${status})${detail ? `: ${detail}` : ''}`;

  if (status === 404) {
    message += `\n\nCheck that '${publisherId}' is the ID of an existing Marketplace publisher (its ID, not its display name).`;
  } else if (status >= 400 && status < 500) {
    const workflowRef = process.env.GITHUB_WORKFLOW_REF || process.env.GITHUB_REPOSITORY;
    message +=
      `\n\nMake sure publisher '${publisherId}' has a Trusted Publishing policy that matches this job` +
      `${workflowRef ? ` (${workflowRef})` : ''}: the exact repository owner, repository name, workflow file name ` +
      'and, if the job uses one, the environment name. Private repositories must run the workflow ' +
      'within 48 hours of creating the policy to activate it.';
  }

  return message;
}

function summarizeResponseBody(body: string): string {
  let text = body.replace(/^\uFEFF/, '').trim();
  try {
    const parsed = JSON.parse(text) as { message?: unknown };
    if (typeof parsed?.message === 'string') {
      text = parsed.message;
    }
  } catch {
    // Not JSON; use the raw text
  }

  text = text.replace(/\s+/g, ' ').trim();
  return text.length > MAX_ERROR_DETAIL_LENGTH
    ? `${text.slice(0, MAX_ERROR_DETAIL_LENGTH)}...`
    : text;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function wrapError(message: string, cause: unknown): Error {
  const wrapped = new Error(message) as Error & { cause?: unknown };
  wrapped.cause = cause;
  return wrapped;
}
