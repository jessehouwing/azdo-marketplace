import type { AuthCredentials, IPlatformAdapter } from '@extension-tasks/core';
import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';

const getPatAuthMock =
  jest.fn<
    (
      token: string,
      serviceUrl: string | undefined,
      platform: IPlatformAdapter
    ) => Promise<AuthCredentials>
  >();
const getBasicAuthMock =
  jest.fn<
    (
      username: string,
      token: string,
      serviceUrl: string | undefined,
      platform: IPlatformAdapter
    ) => Promise<AuthCredentials>
  >();
const getEntraOidcAuthMock =
  jest.fn<
    (serviceUrl: string | undefined, platform: IPlatformAdapter) => Promise<AuthCredentials>
  >();
const getActionsOidcAuthMock =
  jest.fn<
    (
      publisherId: string,
      serviceUrl: string | undefined,
      platform: IPlatformAdapter
    ) => Promise<AuthCredentials>
  >();

jest.unstable_mockModule('../../auth/pat-auth.js', () => ({
  getPatAuth: getPatAuthMock,
}));

jest.unstable_mockModule('../../auth/basic-auth.js', () => ({
  getBasicAuth: getBasicAuthMock,
}));

jest.unstable_mockModule('../../auth/entra-oidc-auth.js', () => ({
  getEntraOidcAuth: getEntraOidcAuthMock,
}));

jest.unstable_mockModule('../../auth/actions-oidc-auth.js', () => ({
  getActionsOidcAuth: getActionsOidcAuthMock,
}));

let getAuth: (typeof import('../../auth/index.js'))['getAuth'];

describe('GitHub Action getAuth router', () => {
  const platform = {} as IPlatformAdapter;

  beforeAll(async () => {
    ({ getAuth } = await import('../../auth/index.js'));
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('routes PAT auth using serviceUrl', async () => {
    getPatAuthMock.mockResolvedValue({
      authType: 'pat',
      serviceUrl: 'https://custom.marketplace',
      token: 'pat-token',
    });

    const result = await getAuth('pat', platform, {
      token: 'pat-token',
      serviceUrl: 'https://custom.marketplace',
    });

    expect(getPatAuthMock).toHaveBeenCalledWith(
      'pat-token',
      'https://custom.marketplace',
      platform
    );
    expect(result.serviceUrl).toBe('https://custom.marketplace');
  });

  it('routes basic auth using serviceUrl', async () => {
    getBasicAuthMock.mockResolvedValue({
      authType: 'basic',
      serviceUrl: 'https://fallback.marketplace',
      username: 'user',
      password: 'token-value',
    });

    const result = await getAuth('basic', platform, {
      username: 'user',
      token: 'token-value',
      serviceUrl: 'https://custom.server/tfs',
    });

    expect(getBasicAuthMock).toHaveBeenCalledWith(
      'user',
      'token-value',
      'https://custom.server/tfs',
      platform
    );
    expect(result.authType).toBe('basic');
  });

  it('throws when PAT token is missing', async () => {
    await expect(getAuth('pat', platform, {})).rejects.toThrow(
      'Token is required for PAT authentication'
    );
  });

  it('throws when basic credentials are missing', async () => {
    await expect(getAuth('basic', platform, { username: 'user' })).rejects.toThrow(
      'Username and token are required for basic authentication'
    );
  });

  it.each(['oidc', 'entra-oidc'] as const)('routes %s auth to the Entra provider', async (type) => {
    getEntraOidcAuthMock.mockResolvedValue({
      authType: 'pat',
      serviceUrl: 'https://marketplace.visualstudio.com',
      token: 'oidc-token',
    });

    const result = await getAuth(type, platform, {
      serviceUrl: 'https://marketplace.visualstudio.com',
    });

    expect(getEntraOidcAuthMock).toHaveBeenCalledWith(
      'https://marketplace.visualstudio.com',
      platform
    );
    expect(getActionsOidcAuthMock).not.toHaveBeenCalled();
    expect(result.token).toBe('oidc-token');
  });

  it('routes actions-oidc auth with the publisher and without a PAT', async () => {
    getActionsOidcAuthMock.mockResolvedValue({
      authType: 'pat',
      serviceUrl: 'https://marketplace.visualstudio.com',
      token: 'marketplace-credential',
    });

    const result = await getAuth('actions-oidc', platform, {
      publisherId: 'my-publisher',
      token: 'ignored-pat',
    });

    expect(getActionsOidcAuthMock).toHaveBeenCalledWith('my-publisher', undefined, platform);
    expect(getPatAuthMock).not.toHaveBeenCalled();
    expect(getEntraOidcAuthMock).not.toHaveBeenCalled();
    expect(result.token).toBe('marketplace-credential');
  });

  it('throws when actions-oidc has no publisher', async () => {
    await expect(getAuth('actions-oidc', platform, {})).rejects.toThrow(
      "A publisher ID is required for 'actions-oidc' authentication"
    );
    expect(getActionsOidcAuthMock).not.toHaveBeenCalled();
  });

  it('throws on unsupported auth type', async () => {
    await expect(getAuth('unsupported' as any, platform, {})).rejects.toThrow(
      'Unsupported auth type: unsupported'
    );
  });
});
