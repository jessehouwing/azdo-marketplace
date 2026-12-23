import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import type { AuthCredentials } from '../auth.js';
import { waitForValidation } from '../commands/wait-for-validation.js';
import { TfxManager } from '../tfx-manager.js';
import { createIdentityVsix } from './helpers/create-test-vsix.js';
import { MockPlatformAdapter } from './helpers/mock-platform.js';

describe('waitForValidation', () => {
  let platform: MockPlatformAdapter;
  let tfxManager: TfxManager;
  let auth: AuthCredentials;

  beforeEach(() => {
    platform = new MockPlatformAdapter();
    platform.registerTool('tfx', '/usr/bin/tfx');
    tfxManager = new TfxManager({ tfxVersion: 'built-in', platform });
    auth = {
      authType: 'pat',
      serviceUrl: 'https://marketplace.visualstudio.com',
      token: 'test-token',
    };
  });

  it('should validate successfully on first attempt', async () => {
    const mockExecute = jest.spyOn(tfxManager, 'execute');
    mockExecute.mockResolvedValue({
      exitCode: 0,
      json: { status: 'success' },
      stdout: '',
      stderr: '',
    });

    const result = await waitForValidation(
      {
        publisherId: 'pub',
        extensionId: 'ext',
      },
      auth,
      tfxManager,
      platform
    );

    expect(result.isValid).toBe(true);
    expect(result.status).toBe('success');
    expect(result.attempts).toBe(1);
    expect(mockExecute).toHaveBeenCalledTimes(1);
  });

  it('should retry on pending status', async () => {
    const mockExecute = jest.spyOn(tfxManager, 'execute');

    // First two attempts return pending
    mockExecute.mockResolvedValueOnce({
      exitCode: 0,
      json: { status: 'pending' },
      stdout: '',
      stderr: '',
    });
    mockExecute.mockResolvedValueOnce({
      exitCode: 0,
      json: { status: 'pending' },
      stdout: '',
      stderr: '',
    });
    // Third attempt succeeds
    mockExecute.mockResolvedValueOnce({
      exitCode: 0,
      json: { status: 'success' },
      stdout: '',
      stderr: '',
    });

    const result = await waitForValidation(
      {
        publisherId: 'pub',
        extensionId: 'ext',
        timeoutMinutes: 0.00005,
        pollingIntervalSeconds: 0.001,
      },
      auth,
      tfxManager,
      platform
    );

    expect(result.isValid).toBe(true);
    expect(result.status).toBe('success');
    expect(result.attempts).toBe(3);
    expect(mockExecute).toHaveBeenCalledTimes(3);
  });

  it('should retry on tfx request timeout output', async () => {
    const requestTimeout =
      'error: Request timeout: /_apis/gallery/publishers/pub/extensions/ext?flags=15';
    const mockExecute = jest.spyOn(tfxManager, 'execute');
    mockExecute.mockResolvedValueOnce({
      exitCode: 1,
      json: undefined,
      stdout: requestTimeout,
      stderr: '',
    });
    mockExecute.mockResolvedValueOnce({
      exitCode: 0,
      json: { status: 'success' },
      stdout: '',
      stderr: '',
    });

    const result = await waitForValidation(
      {
        publisherId: 'pub',
        extensionId: 'ext',
        timeoutMinutes: 0.00005,
        pollingIntervalSeconds: 0.001,
      },
      auth,
      tfxManager,
      platform
    );

    expect(result.isValid).toBe(true);
    expect(result.status).toBe('success');
    expect(result.attempts).toBe(2);
    expect(mockExecute).toHaveBeenCalledTimes(2);
    expect(platform.warningMessages).toContain('No status in validation response');
  });

  it('should retry when Marketplace returns the Azure DevOps unavailable HTML page', async () => {
    const unavailablePage =
      'error: <title>Azure DevOps Services Unavailable</title>\r\n' +
      "error: <h2>Sorry! Our services aren't available right now.</h2>";
    const mockExecute = jest.spyOn(tfxManager, 'execute');
    mockExecute.mockResolvedValueOnce({
      exitCode: 1,
      json: undefined,
      stdout: unavailablePage,
      stderr: '',
    });
    mockExecute.mockResolvedValueOnce({
      exitCode: 0,
      json: { status: 'success' },
      stdout: '',
      stderr: '',
    });

    const result = await waitForValidation(
      {
        publisherId: 'pub',
        extensionId: 'ext',
        timeoutMinutes: 0.00005,
        pollingIntervalSeconds: 0.001,
      },
      auth,
      tfxManager,
      platform
    );

    expect(result.isValid).toBe(true);
    expect(result.attempts).toBe(2);
    expect(mockExecute).toHaveBeenCalledTimes(2);
  });

  it('should handle failed validation', async () => {
    const mockExecute = jest.spyOn(tfxManager, 'execute');
    mockExecute.mockResolvedValue({
      exitCode: 1,
      json: { status: 'failed' },
      stdout: '',
      stderr: '',
    });

    const result = await waitForValidation(
      {
        publisherId: 'pub',
        extensionId: 'ext',
      },
      auth,
      tfxManager,
      platform
    );

    expect(result.isValid).toBe(false);
    expect(result.status).toBe('failed');
    expect(result.attempts).toBe(1);
  });

  it('throws explicit marketplace errors instead of retrying until timeout', async () => {
    const marketplaceError =
      'error: Error: ﻿{"$id":"1","customProperties":{"Descriptor":null,"IdentityDisplayName":null,"Token":null,"RequestedPermissions":0,"NamespaceId":"00000000-0000-0000-0000-000000000000"},"innerException":null,"message":"Access Denied: The Personal Access Token used has expired.","typeName":"Microsoft.VisualStudio.Services.Security.AccessCheckException, Microsoft.VisualStudio.Services.WebApi","typeKey":"AccessCheckException","errorCode":0,"eventId":3000}';
    const mockExecute = jest.spyOn(tfxManager, 'execute');
    mockExecute.mockResolvedValue({
      exitCode: 1,
      json: undefined,
      stdout: marketplaceError,
      stderr: '',
    });

    await expect(
      waitForValidation(
        {
          publisherId: 'pub',
          extensionId: 'ext',
          timeoutMinutes: 0.00005,
          pollingIntervalSeconds: 0.001,
        },
        auth,
        tfxManager,
        platform
      )
    ).rejects.toThrow('Access Denied: The Personal Access Token used has expired.');

    expect(mockExecute).toHaveBeenCalledTimes(1);
  });

  it.each(['stdout', 'stderr'] as const)(
    'throws revoked PAT request failures from %s on the first attempt',
    async (stream) => {
      const revokedPatError = 'error: Error: Failed request: (401)';
      const mockExecute = jest.spyOn(tfxManager, 'execute');
      mockExecute.mockResolvedValue({
        exitCode: -1,
        json: undefined,
        stdout: '',
        stderr: '',
        [stream]: revokedPatError,
      });

      await expect(
        waitForValidation(
          {
            publisherId: 'pub',
            extensionId: 'ext',
            timeoutMinutes: 0.00005,
            pollingIntervalSeconds: 0.001,
          },
          auth,
          tfxManager,
          platform
        )
      ).rejects.toThrow(revokedPatError);

      expect(mockExecute).toHaveBeenCalledTimes(1);
    }
  );

  it('throws explicit tfx API location errors instead of retrying until timeout', async () => {
    const apiLocationError =
      'error: Error: Failed to find api location for area: gallery id: e11ea35a-16fe-4b80-ab11-c4cab88a0966';
    const mockExecute = jest.spyOn(tfxManager, 'execute');
    mockExecute.mockResolvedValue({
      exitCode: 1,
      json: undefined,
      stdout: apiLocationError,
      stderr: '',
    });

    await expect(
      waitForValidation(
        {
          publisherId: 'pub',
          extensionId: 'ext',
          timeoutMinutes: 0.00005,
          pollingIntervalSeconds: 0.001,
        },
        auth,
        tfxManager,
        platform
      )
    ).rejects.toThrow(apiLocationError);

    expect(mockExecute).toHaveBeenCalledTimes(1);
  });

  it('throws explicit tfx unpublished extension errors instead of retrying until timeout', async () => {
    const unpublishedError = 'error: Error: Extension not published.';
    const mockExecute = jest.spyOn(tfxManager, 'execute');
    mockExecute.mockResolvedValue({
      exitCode: 1,
      json: undefined,
      stdout: unpublishedError,
      stderr: '',
    });

    await expect(
      waitForValidation(
        {
          publisherId: 'pub',
          extensionId: 'missing-ext',
          timeoutMinutes: 0.00005,
          pollingIntervalSeconds: 0.001,
        },
        auth,
        tfxManager,
        platform
      )
    ).rejects.toThrow(unpublishedError);

    expect(mockExecute).toHaveBeenCalledTimes(1);
  });

  it('throws explicit tfx missing extension version errors instead of retrying until timeout', async () => {
    const missingVersionError =
      'error: Error: Could not find extension version 999999.999999.999999';
    const mockExecute = jest.spyOn(tfxManager, 'execute');
    mockExecute.mockResolvedValue({
      exitCode: 1,
      json: undefined,
      stdout: missingVersionError,
      stderr: '',
    });

    await expect(
      waitForValidation(
        {
          publisherId: 'pub',
          extensionId: 'ext',
          extensionVersion: '999999.999999.999999',
          timeoutMinutes: 0.00005,
          pollingIntervalSeconds: 0.001,
        },
        auth,
        tfxManager,
        platform
      )
    ).rejects.toThrow(missingVersionError);

    expect(mockExecute).toHaveBeenCalledTimes(1);
  });

  it('logs nested validation failure details from message payload', async () => {
    const mockExecute = jest.spyOn(tfxManager, 'execute');
    mockExecute.mockResolvedValue({
      exitCode: 1,
      json: {
        status: 'error',
        message: JSON.stringify({
          results: [
            {
              status: 'failure',
              source: 'PackageValidationStep',
              message:
                "Task definition visible rule 'operation = package || operation = publish && use = manifest || operation = wait-for-validation' is invalid. Rule cannot contain both '&&' and '||' operators.",
              reports: [],
              details: [],
            },
            {
              status: 'success',
              source: 'VirusScanStep',
              message: '',
              reports: [],
              details: [],
            },
          ],
        }),
      },
      stdout: '',
      stderr: '',
    });

    const result = await waitForValidation(
      {
        publisherId: 'pub',
        extensionId: 'ext',
      },
      auth,
      tfxManager,
      platform
    );

    expect(result.isValid).toBe(false);
    expect(result.status).toBe('error');
    expect(
      platform.errorMessages.some(
        (m) =>
          m.includes('❌ PackageValidationStep:') &&
          m.includes("Rule cannot contain both '&&' and '||' operators")
      )
    ).toBe(true);
    expect(platform.infoMessages).toContain('✅ VirusScanStep: ');
  });

  it('should timeout after max retries', async () => {
    const mockExecute = jest.spyOn(tfxManager, 'execute');
    // Always return pending
    mockExecute.mockResolvedValue({
      exitCode: 0,
      json: { status: 'pending' },
      stdout: '',
      stderr: '',
    });

    const result = await waitForValidation(
      {
        publisherId: 'pub',
        extensionId: 'ext',
        timeoutMinutes: 0.00005,
        pollingIntervalSeconds: 0.001,
      },
      auth,
      tfxManager,
      platform
    );

    expect(result.isValid).toBe(false);
    expect(result.status).toBe('pending');
    expect(result.attempts).toBe(3);
    expect(mockExecute).toHaveBeenCalledTimes(3);
  }, 10_000);

  it('should derive retry count from timeoutMinutes and pollingIntervalSeconds', async () => {
    const mockExecute = jest.spyOn(tfxManager, 'execute');
    mockExecute.mockResolvedValue({
      exitCode: 0,
      json: { status: 'pending' },
      stdout: '',
      stderr: '',
    });

    const result = await waitForValidation(
      {
        publisherId: 'pub',
        extensionId: 'ext',
        timeoutMinutes: 0.001,
        pollingIntervalSeconds: 0.03,
      },
      auth,
      tfxManager,
      platform
    );

    expect(result.isValid).toBe(false);
    expect(result.status).toBe('pending');
    expect(result.attempts).toBe(2);
    expect(mockExecute).toHaveBeenCalledTimes(2);
  }, 15_000);

  it('should use correct tfx arguments', async () => {
    const mockExecute = jest.spyOn(tfxManager, 'execute');
    mockExecute.mockResolvedValue({
      exitCode: 0,
      json: { status: 'success' },
      stdout: '',
      stderr: '',
    });

    await waitForValidation(
      {
        publisherId: 'pub',
        extensionId: 'ext',
      },
      auth,
      tfxManager,
      platform
    );

    const callArgs = mockExecute.mock.calls[0][0];
    expect(callArgs).toContain('extension');
    expect(callArgs).toContain('isvalid');
    expect(callArgs).toContain('--publisher');
    expect(callArgs).toContain('pub');
    expect(callArgs).toContain('--extension-id');
    expect(callArgs).toContain('ext');
    expect(callArgs).toContain('--json');
  });

  it('should include extension-version argument when provided', async () => {
    const mockExecute = jest.spyOn(tfxManager, 'execute');
    mockExecute.mockResolvedValue({
      exitCode: 0,
      json: { status: 'success' },
      stdout: '',
      stderr: '',
    });

    await waitForValidation(
      {
        publisherId: 'pub',
        extensionId: 'ext',
        extensionVersion: '1.2.3',
      },
      auth,
      tfxManager,
      platform
    );

    const callArgs = mockExecute.mock.calls[0][0];
    expect(callArgs).toContain('--version');
    expect(callArgs).toContain('1.2.3');
  });

  it('should use extension ID as provided', async () => {
    const mockExecute = jest.spyOn(tfxManager, 'execute');
    mockExecute.mockResolvedValue({
      exitCode: 0,
      json: { status: 'success' },
      stdout: '',
      stderr: '',
    });

    await waitForValidation(
      {
        publisherId: 'pub',
        extensionId: 'ext',
      },
      auth,
      tfxManager,
      platform
    );

    const callArgs = mockExecute.mock.calls[0][0];
    expect(callArgs).toContain('--extension-id');
    expect(callArgs).toContain('ext');
  });

  it('should resolve publisher and extension from vsixFile', async () => {
    const vsix = await createIdentityVsix({
      publisher: 'publisher-from-vsix',
      extensionId: 'extension-from-vsix',
    });

    try {
      const mockExecute = jest.spyOn(tfxManager, 'execute');
      mockExecute.mockResolvedValue({
        exitCode: 0,
        json: { status: 'success' },
        stdout: '',
        stderr: '',
      });

      await waitForValidation(
        {
          vsixFile: vsix.vsixFile,
        },
        auth,
        tfxManager,
        platform
      );

      const callArgs = mockExecute.mock.calls[0][0];
      expect(callArgs).toContain('--publisher');
      expect(callArgs).toContain('publisher-from-vsix');
      expect(callArgs).toContain('--extension-id');
      expect(callArgs).toContain('extension-from-vsix');
    } finally {
      await vsix.cleanup();
    }
  });

  it('should resolve extension version from vsixFile when extensionVersion is not provided', async () => {
    const vsix = await createIdentityVsix({
      publisher: 'publisher-from-vsix',
      extensionId: 'extension-from-vsix',
      version: '9.9.9',
    });

    try {
      const mockExecute = jest.spyOn(tfxManager, 'execute');
      mockExecute.mockResolvedValue({
        exitCode: 0,
        json: { status: 'success' },
        stdout: '',
        stderr: '',
      });

      await waitForValidation(
        {
          vsixFile: vsix.vsixFile,
        },
        auth,
        tfxManager,
        platform
      );

      const callArgs = mockExecute.mock.calls[0][0];
      expect(callArgs).toContain('--version');
      expect(callArgs).toContain('9.9.9');
    } finally {
      await vsix.cleanup();
    }
  });

  it('should prefer explicit extensionVersion over the version inferred from vsixFile', async () => {
    const vsix = await createIdentityVsix({
      publisher: 'publisher-from-vsix',
      extensionId: 'extension-from-vsix',
      version: '9.9.9',
    });

    try {
      const mockExecute = jest.spyOn(tfxManager, 'execute');
      mockExecute.mockResolvedValue({
        exitCode: 0,
        json: { status: 'success' },
        stdout: '',
        stderr: '',
      });

      await waitForValidation(
        {
          vsixFile: vsix.vsixFile,
          extensionVersion: '1.2.3',
        },
        auth,
        tfxManager,
        platform
      );

      const callArgs = mockExecute.mock.calls[0][0];
      expect(callArgs).toContain('--version');
      expect(callArgs).toContain('1.2.3');
      expect(callArgs).not.toContain('9.9.9');
    } finally {
      await vsix.cleanup();
    }
  });

  it('should resolve extension version from manifestGlobs when extensionVersion is not provided', async () => {
    const testDir = await mkdtemp(join(tmpdir(), 'wait-validation-manifest-version-'));
    const manifestPath = join(testDir, 'vss-extension.json');
    await writeFile(
      manifestPath,
      JSON.stringify({
        publisher: 'publisher-from-manifest',
        id: 'extension-from-manifest',
        version: '4.5.6',
        name: 'test',
      }),
      'utf-8'
    );

    try {
      const mockExecute = jest.spyOn(tfxManager, 'execute');
      mockExecute.mockResolvedValue({
        exitCode: 0,
        json: { status: 'success' },
        stdout: '',
        stderr: '',
      });

      await waitForValidation(
        {
          rootFolder: testDir,
          manifestGlobs: ['vss-extension.json'],
        },
        auth,
        tfxManager,
        platform
      );

      const callArgs = mockExecute.mock.calls[0][0];
      expect(callArgs).toContain('--version');
      expect(callArgs).toContain('4.5.6');
    } finally {
      await rm(testDir, { recursive: true, force: true });
    }
  });

  it('should not include --version when it cannot be resolved from any source', async () => {
    const mockExecute = jest.spyOn(tfxManager, 'execute');
    mockExecute.mockResolvedValue({
      exitCode: 0,
      json: { status: 'success' },
      stdout: '',
      stderr: '',
    });

    await waitForValidation(
      {
        publisherId: 'pub',
        extensionId: 'ext',
      },
      auth,
      tfxManager,
      platform
    );

    const callArgs = mockExecute.mock.calls[0][0];
    expect(callArgs).not.toContain('--version');
  });

  it('should resolve publisher and extension from manifestGlobs', async () => {
    const testDir = await mkdtemp(join(tmpdir(), 'wait-validation-manifest-'));
    const manifestPath = join(testDir, 'vss-extension.json');
    await writeFile(
      manifestPath,
      JSON.stringify({
        publisher: 'publisher-from-manifest',
        id: 'extension-from-manifest',
        version: '1.0.0',
        name: 'test',
      }),
      'utf-8'
    );

    try {
      const mockExecute = jest.spyOn(tfxManager, 'execute');
      mockExecute.mockResolvedValue({
        exitCode: 0,
        json: { status: 'success' },
        stdout: '',
        stderr: '',
      });

      await waitForValidation(
        {
          rootFolder: testDir,
          manifestGlobs: ['vss-extension.json'],
        },
        auth,
        tfxManager,
        platform
      );

      const callArgs = mockExecute.mock.calls[0][0];
      expect(callArgs).toContain('--publisher');
      expect(callArgs).toContain('publisher-from-manifest');
      expect(callArgs).toContain('--extension-id');
      expect(callArgs).toContain('extension-from-manifest');
    } finally {
      await rm(testDir, { recursive: true, force: true });
    }
  });

  it('should include manifest arguments when provided', async () => {
    const mockExecute = jest.spyOn(tfxManager, 'execute');
    mockExecute.mockResolvedValue({
      exitCode: 0,
      json: { status: 'success' },
      stdout: '',
      stderr: '',
    });

    await waitForValidation(
      {
        publisherId: 'pub',
        extensionId: 'ext',
        rootFolder: '/project',
        manifestGlobs: ['vss-extension.json'],
      },
      auth,
      tfxManager,
      platform
    );

    const callArgs = mockExecute.mock.calls[0][0];
    expect(callArgs).toContain('--root');
    expect(callArgs).toContain('/project');
    expect(callArgs).toContain('--manifest-globs');
    expect(callArgs).toContain('vss-extension.json');
  });

  it('should handle authentication', async () => {
    const mockExecute = jest.spyOn(tfxManager, 'execute');
    mockExecute.mockResolvedValue({
      exitCode: 0,
      json: { status: 'success' },
      stdout: '',
      stderr: '',
    });

    await waitForValidation(
      {
        publisherId: 'pub',
        extensionId: 'ext',
      },
      auth,
      tfxManager,
      platform
    );

    const callArgs = mockExecute.mock.calls[0][0];
    expect(callArgs).toContain('--auth-type');
    expect(callArgs).toContain('pat');
    expect(platform.isSecret('test-token')).toBe(true);
  });

  it('should use basic auth credentials when auth type is basic', async () => {
    const basicAuth: AuthCredentials = {
      authType: 'basic',
      serviceUrl: 'https://marketplace.visualstudio.com',
      username: 'user',
      password: 'pass',
    };

    const mockExecute = jest.spyOn(tfxManager, 'execute');
    mockExecute.mockResolvedValue({
      exitCode: 0,
      json: { status: 'success' },
      stdout: '',
      stderr: '',
    });

    await waitForValidation(
      {
        publisherId: 'pub',
        extensionId: 'ext',
      },
      basicAuth,
      tfxManager,
      platform
    );

    const callArgs = mockExecute.mock.calls[0][0];
    expect(callArgs).toContain('--auth-type');
    expect(callArgs).toContain('basic');
    expect(callArgs).toContain('--username');
    expect(callArgs).toContain('user');
    expect(callArgs).toContain('--password');
    expect(callArgs).toContain('pass');
    expect(platform.isSecret('pass')).toBe(true);
  });

  it('should warn when response has unknown status', async () => {
    const mockExecute = jest.spyOn(tfxManager, 'execute');
    mockExecute.mockResolvedValue({
      exitCode: 0,
      json: { status: 'mystery' },
      stdout: '',
      stderr: '',
    });

    const result = await waitForValidation(
      {
        publisherId: 'pub',
        extensionId: 'ext',
        timeoutMinutes: 0.00001,
        pollingIntervalSeconds: 0.001,
      },
      auth,
      tfxManager,
      platform
    );

    expect(result.isValid).toBe(false);
    expect(result.status).toBe('mystery' as any);
    expect(platform.warningMessages.some((m) => m.includes('Unknown validation status'))).toBe(
      true
    );
  });

  it('should warn when validation response has no status', async () => {
    const mockExecute = jest.spyOn(tfxManager, 'execute');
    mockExecute.mockResolvedValue({
      exitCode: 0,
      json: { unexpected: true },
      stdout: '',
      stderr: '',
    });

    const result = await waitForValidation(
      {
        publisherId: 'pub',
        extensionId: 'ext',
        timeoutMinutes: 0.00001,
        pollingIntervalSeconds: 0.001,
      },
      auth,
      tfxManager,
      platform
    );

    expect(result.isValid).toBe(false);
    expect(result.status).toBe('pending');
    expect(platform.warningMessages).toContain('No status in validation response');
  });

  it.each([
    [
      'has no status',
      { exitCode: 1, json: undefined, stdout: 'error: socket hang up', stderr: '' },
    ],
    ['has an unknown status', { exitCode: 0, json: { status: 'mystery' }, stdout: '', stderr: '' }],
  ])('should wait for the polling interval when the response %s', async (_case, response) => {
    const callTimes: number[] = [];
    jest.spyOn(tfxManager, 'execute').mockImplementation(async () => {
      callTimes.push(performance.now());
      return callTimes.length === 1
        ? response
        : { exitCode: 0, json: { status: 'success' }, stdout: '', stderr: '' };
    });

    const result = await waitForValidation(
      {
        publisherId: 'pub',
        extensionId: 'ext',
        timeoutMinutes: 0.01,
        pollingIntervalSeconds: 0.2,
      },
      auth,
      tfxManager,
      platform
    );

    expect(result.isValid).toBe(true);
    expect(result.attempts).toBe(2);
    // Allow for timer rounding.
    expect(callTimes[1] - callTimes[0]).toBeGreaterThanOrEqual(150);
  });

  it('should throw after repeated execution exceptions at max retries', async () => {
    const mockExecute = jest.spyOn(tfxManager, 'execute');
    mockExecute.mockRejectedValue(new Error('transient failure'));

    await expect(
      waitForValidation(
        {
          publisherId: 'pub',
          extensionId: 'ext',
          timeoutMinutes: 0.00001,
          pollingIntervalSeconds: 0.001,
        },
        auth,
        tfxManager,
        platform
      )
    ).rejects.toThrow('transient failure');
  });
});
