import { AuthCredentials, IPlatformAdapter } from '@extension-tasks/core';
import { getActionsOidcAuth } from './actions-oidc-auth.js';
import { getBasicAuth } from './basic-auth.js';
import { getEntraOidcAuth } from './entra-oidc-auth.js';
import { getPatAuth } from './pat-auth.js';

/**
 * - `oidc` and `entra-oidc`: Microsoft Entra token from an `azure/login` session (`oidc` is the
 *   original name and stays supported)
 * - `actions-oidc`: GitHub Actions OIDC exchanged directly at the Marketplace (trusted publishing)
 */
export type AuthType = 'pat' | 'basic' | 'oidc' | 'entra-oidc' | 'actions-oidc';

export interface AuthOptions {
  token?: string;
  username?: string;
  serviceUrl?: string;
  /** Marketplace publisher to request a credential for; required for `actions-oidc` */
  publisherId?: string;
}

/**
 * Get authentication credentials based on auth type
 */
export async function getAuth(
  authType: AuthType,
  platform: IPlatformAdapter,
  options: AuthOptions
): Promise<AuthCredentials> {
  const finalServiceUrl = options.serviceUrl;

  switch (authType) {
    case 'pat':
      if (!options.token) {
        throw new Error('Token is required for PAT authentication');
      }
      return getPatAuth(options.token, finalServiceUrl, platform);

    case 'basic':
      if (!options.username || !options.token) {
        throw new Error('Username and token are required for basic authentication');
      }
      return getBasicAuth(options.username, options.token, finalServiceUrl, platform);

    case 'oidc':
    case 'entra-oidc':
      return getEntraOidcAuth(finalServiceUrl, platform);

    case 'actions-oidc':
      if (!options.publisherId) {
        throw new Error(
          "A publisher ID is required for 'actions-oidc' authentication. " +
            "Set the 'publisher-id' input."
        );
      }
      return getActionsOidcAuth(options.publisherId, finalServiceUrl, platform);

    default:
      throw new Error(`Unsupported auth type: ${String(authType)}`);
  }
}

export { getActionsOidcAuth, getBasicAuth, getEntraOidcAuth, getPatAuth };
