import type { AuthCredentials, IPlatformAdapter } from '@extension-tasks/core';
import { afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';

const coreMock = {
  info: jest.fn<(message: string) => void>(),
  setSecret: jest.fn<(value: string) => void>(),
  getIDToken: jest.fn<(audience?: string) => Promise<string>>(),
};

jest.unstable_mockModule('@actions/core', () => coreMock);

const fetchMock = jest.fn<typeof fetch>();

let getActionsOidcAuth: (
  publisherId: string,
  serviceUrl: string | undefined,
  platform: IPlatformAdapter
) => Promise<AuthCredentials>;

const OIDC_TOKEN = 'github.oidc.jwt';
const MARKETPLACE_CREDENTIAL = 'marketplace-credential';
const MANAGED_ENV = [
  'ACTIONS_ID_TOKEN_REQUEST_URL',
  'ACTIONS_ID_TOKEN_REQUEST_TOKEN',
  'GITHUB_ACTION_REF',
  'GITHUB_WORKFLOW_REF',
  'GITHUB_REPOSITORY',
];

// A plain object keeps the body exactly as written; Response.text() would strip a leading BOM
function response(status: number, body: string): Response {
  return { ok: status >= 200 && status < 300, status, text: async () => body } as Response;
}

describe('Actions OIDC Auth', () => {
  const originalFetch = globalThis.fetch;
  const originalEnv = Object.fromEntries(MANAGED_ENV.map((name) => [name, process.env[name]]));
  let platform: jest.Mocked<IPlatformAdapter>;

  beforeAll(async () => {
    ({ getActionsOidcAuth } = await import('../../auth/actions-oidc-auth.js'));
  });

  beforeEach(() => {
    jest.resetAllMocks();

    for (const name of MANAGED_ENV) {
      delete process.env[name];
    }
    process.env.ACTIONS_ID_TOKEN_REQUEST_URL = 'https://actions.example/token?api-version=2.0';
    process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN = 'runtime-request-token';
    process.env.GITHUB_ACTION_REF = 'v6.5.0';

    coreMock.getIDToken.mockResolvedValue(OIDC_TOKEN);
    fetchMock.mockResolvedValue(
      response(200, JSON.stringify({ credential: MARKETPLACE_CREDENTIAL }))
    );
    globalThis.fetch = fetchMock;

    platform = { setSecret: jest.fn() } as unknown as jest.Mocked<IPlatformAdapter>;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    for (const name of MANAGED_ENV) {
      if (originalEnv[name] === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = originalEnv[name];
      }
    }
  });

  it('exchanges the GitHub OIDC token for a Marketplace credential', async () => {
    const result = await getActionsOidcAuth('my-publisher', undefined, platform);

    expect(result).toEqual({
      authType: 'pat',
      serviceUrl: 'https://marketplace.visualstudio.com',
      token: MARKETPLACE_CREDENTIAL,
    });
    expect(coreMock.getIDToken).toHaveBeenCalledWith('marketplace.visualstudio.com');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(
      'https://marketplace.visualstudio.com/_apis/gallery/token?api-version=7.2-preview.1'
    );
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({
      Authorization: `FederatedToken ${OIDC_TOKEN}`,
      'Content-Type': 'application/json',
      'User-Agent': 'jessehouwing/azdo-marketplace/v6.5.0',
    });
    expect(JSON.parse(init.body as string)).toEqual({ publisherName: 'my-publisher' });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('masks both tokens and never logs them', async () => {
    await getActionsOidcAuth('my-publisher', undefined, platform);

    expect(platform.setSecret).toHaveBeenCalledWith(OIDC_TOKEN);
    expect(platform.setSecret).toHaveBeenCalledWith(MARKETPLACE_CREDENTIAL);
    expect(coreMock.setSecret).toHaveBeenCalledWith(MARKETPLACE_CREDENTIAL);

    const logged = coreMock.info.mock.calls.map(([message]) => message).join('\n');
    expect(logged).toContain("publisher 'my-publisher'");
    expect(logged).not.toContain(OIDC_TOKEN);
    expect(logged).not.toContain(MARKETPLACE_CREDENTIAL);
  });

  it('accepts a response that starts with a byte order mark', async () => {
    fetchMock.mockResolvedValue(
      response(200, `\uFEFF${JSON.stringify({ credential: MARKETPLACE_CREDENTIAL })}`)
    );

    const result = await getActionsOidcAuth('my-publisher', undefined, platform);

    expect(result.token).toBe(MARKETPLACE_CREDENTIAL);
  });

  it('requires a publisher', async () => {
    await expect(getActionsOidcAuth('', undefined, platform)).rejects.toThrow(
      "A publisher ID is required for 'actions-oidc' authentication"
    );
    expect(coreMock.getIDToken).not.toHaveBeenCalled();
  });

  describe('service URL', () => {
    it.each([
      undefined,
      'https://marketplace.visualstudio.com',
      'https://marketplace.visualstudio.com/',
    ])('accepts the public Marketplace (%s)', async (serviceUrl) => {
      const result = await getActionsOidcAuth('my-publisher', serviceUrl, platform);

      expect(result.serviceUrl).toBe('https://marketplace.visualstudio.com');
    });

    it.each([
      'https://dev.azure.com/my-org',
      'https://evil.example.com',
      'http://marketplace.visualstudio.com',
      'https://marketplace.visualstudio.com:8443',
      'https://marketplace.visualstudio.com@evil.example.com',
      'https://user:secret@marketplace.visualstudio.com',
      'https://marketplace.visualstudio.com/items',
      'https://marketplace.visualstudio.com/?redirect=https://evil.example.com',
      'not a url',
    ])('refuses %s before any token is requested', async (serviceUrl) => {
      await expect(getActionsOidcAuth('my-publisher', serviceUrl, platform)).rejects.toThrow(
        "auth-type 'actions-oidc' only works with the public Visual Studio Marketplace"
      );

      expect(coreMock.getIDToken).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('GitHub OIDC token request', () => {
    it.each(['ACTIONS_ID_TOKEN_REQUEST_URL', 'ACTIONS_ID_TOKEN_REQUEST_TOKEN'])(
      'explains how to enable OIDC when %s is missing',
      async (name) => {
        delete process.env[name];

        const error = await getActionsOidcAuth('my-publisher', undefined, platform).catch(
          (e: Error) => e
        );

        expect((error as Error).message).toContain(name);
        expect((error as Error).message).toContain('permissions: id-token: write');
        expect(coreMock.getIDToken).not.toHaveBeenCalled();
        expect(fetchMock).not.toHaveBeenCalled();
      }
    );

    it('wraps failures to get the OIDC token', async () => {
      coreMock.getIDToken.mockRejectedValue(new Error('HTTP 403 from the token service'));

      await expect(getActionsOidcAuth('my-publisher', undefined, platform)).rejects.toThrow(
        /Failed to request a GitHub Actions OIDC token.*HTTP 403 from the token service/
      );
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('Marketplace token exchange failures', () => {
    it('points at the Trusted Publishing policy when the Marketplace refuses the token', async () => {
      process.env.GITHUB_WORKFLOW_REF = 'octo/repo/.github/workflows/release.yml@refs/heads/main';
      fetchMock.mockResolvedValue(
        response(401, JSON.stringify({ message: 'No trusted publishing policy matches.' }))
      );

      const error = (await getActionsOidcAuth('my-publisher', undefined, platform).catch(
        (e: Error) => e
      )) as Error;

      expect(error.message).toContain("publisher 'my-publisher'");
      expect(error.message).toContain('HTTP 401');
      expect(error.message).toContain('No trusted publishing policy matches.');
      expect(error.message).toContain('Trusted Publishing policy');
      expect(error.message).toContain('octo/repo/.github/workflows/release.yml@refs/heads/main');
      expect(error.message).not.toContain(OIDC_TOKEN);
      expect(coreMock.setSecret).not.toHaveBeenCalled();
    });

    it('asks to check the publisher ID when the Marketplace does not know the publisher', async () => {
      fetchMock.mockResolvedValue(
        response(404, JSON.stringify({ message: "The requested publisher doesn't exist." }))
      );

      const error = (await getActionsOidcAuth('my-publisher', undefined, platform).catch(
        (e: Error) => e
      )) as Error;

      expect(error.message).toContain("The requested publisher doesn't exist.");
      expect(error.message).toContain(
        "'my-publisher' is the ID of an existing Marketplace publisher"
      );
      expect(error.message).not.toContain('Trusted Publishing policy');
    });

    it('does not blame the policy for server errors and truncates long bodies', async () => {
      fetchMock.mockResolvedValue(response(503, 'x'.repeat(5000)));

      const error = (await getActionsOidcAuth('my-publisher', undefined, platform).catch(
        (e: Error) => e
      )) as Error;

      expect(error.message).toContain('HTTP 503');
      expect(error.message).not.toContain('Trusted Publishing policy');
      expect(error.message.length).toBeLessThan(600);
    });

    it('wraps network failures', async () => {
      fetchMock.mockRejectedValue(new Error('getaddrinfo ENOTFOUND marketplace.visualstudio.com'));

      await expect(getActionsOidcAuth('my-publisher', undefined, platform)).rejects.toThrow(
        /Could not reach the Visual Studio Marketplace.*ENOTFOUND/
      );
    });

    it.each(['{}', '{"credential":""}', '{"credential":42}', 'not json', ''])(
      'fails when the response has no usable credential (%j)',
      async (body) => {
        fetchMock.mockResolvedValue(response(200, body));

        await expect(getActionsOidcAuth('my-publisher', undefined, platform)).rejects.toThrow(
          'did not contain a credential'
        );
        expect(coreMock.setSecret).not.toHaveBeenCalled();
      }
    );
  });
});
