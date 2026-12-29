import { beforeEach, describe, expect, it, jest } from '@jest/globals';

const setFailedMock = jest.fn();

const getAuthMock = jest.fn();
const githubAdapterCtorMock = jest.fn();

const tfxManagerCtorMock = jest.fn();
const packageExtensionMock = jest.fn();
const patchExtensionMock = jest.fn();
const downloadVsixMock = jest.fn();
const resolveVsixFileMock = jest.fn(async (pattern: string | undefined) => pattern);
const resolvePublisherIdMock = jest.fn<
  (options: unknown, platform: unknown) => Promise<string | undefined>
>(async () => undefined);
const publishExtensionMock = jest.fn();
const unpublishExtensionMock = jest.fn();
const shareExtensionMock = jest.fn();
const unshareExtensionMock = jest.fn();
const installExtensionMock = jest.fn();
const showExtensionMock = jest.fn();
const queryVersionMock = jest.fn();
const waitForValidationMock = jest.fn();
const waitForInstallationMock = jest.fn();

const validateExtensionIdMock = jest.fn();
const validatePublisherIdMock = jest.fn();
const validateVersionMock = jest.fn();
const validateAccountUrlMock = jest.fn();
const normalizeAccountToServiceUrlMock = jest.fn((value: string) => value);
const validateNodeAvailableMock = jest.fn();
const validateNpmAvailableMock = jest.fn();
const validateTfxAvailableMock = jest.fn();
const validateAzureCliAvailableMock = jest.fn();
const versionSourceNeedsMarketplaceMock = jest.fn((_s?: string[]) => true);

jest.unstable_mockModule('@actions/core', () => ({
  setFailed: setFailedMock,
}));

jest.unstable_mockModule('../github-adapter.js', () => ({
  GitHubAdapter: githubAdapterCtorMock,
}));

jest.unstable_mockModule('../auth/index.js', () => ({
  getAuth: getAuthMock,
  AuthType: {},
}));

jest.unstable_mockModule('@extension-tasks/core', () => ({
  TaskResult: {
    Succeeded: 'Succeeded',
    Failed: 'Failed',
  },
  TfxManager: tfxManagerCtorMock,
  packageExtension: packageExtensionMock,
  patchExtension: patchExtensionMock,
  downloadVsix: downloadVsixMock,
  publishExtension: publishExtensionMock,
  unpublishExtension: unpublishExtensionMock,
  shareExtension: shareExtensionMock,
  unshareExtension: unshareExtensionMock,
  installExtension: installExtensionMock,
  showExtension: showExtensionMock,
  queryVersion: queryVersionMock,
  waitForValidation: waitForValidationMock,
  waitForInstallation: waitForInstallationMock,
  validateExtensionId: validateExtensionIdMock,
  validatePublisherId: validatePublisherIdMock,
  validateVersion: validateVersionMock,
  validateAccountUrl: validateAccountUrlMock,
  normalizeAccountToServiceUrl: normalizeAccountToServiceUrlMock,
  validateNodeAvailable: validateNodeAvailableMock,
  validateNpmAvailable: validateNpmAvailableMock,
  validateTfxAvailable: validateTfxAvailableMock,
  validateAzureCliAvailable: validateAzureCliAvailableMock,
  versionSourceNeedsMarketplace: versionSourceNeedsMarketplaceMock,
  resolveVsixFile: resolveVsixFileMock,
  resolvePublisherId: resolvePublisherIdMock,
}));

type PlatformConfig = {
  inputs?: Record<string, string | undefined>;
  boolInputs?: Record<string, boolean>;
  delimitedInputs?: Record<string, string[]>;
  fileExists?: Record<string, boolean>;
};

function createPlatformMock(config: PlatformConfig = {}) {
  const inputValues = config.inputs ?? {};
  const boolValues = config.boolInputs ?? {};
  const delimitedValues = config.delimitedInputs ?? {};
  const fileExistsValues = config.fileExists ?? {};

  return {
    getInput: jest.fn((name: string, _required?: boolean) => inputValues[name]),
    getBoolInput: jest.fn((name: string) => boolValues[name] ?? false),
    getDelimitedInput: jest.fn((name: string, delimiter: string) => {
      return delimitedValues[`${name}|${delimiter}`] ?? [];
    }),
    getPathInput: jest.fn(),
    setSecret: jest.fn(),
    setVariable: jest.fn(),
    info: jest.fn(),
    warning: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
    writeExternalOutput: jest.fn(),
    debugExternalOutput: jest.fn(),
    warningExternalOutput: jest.fn(),
    errorExternalOutput: jest.fn(),
    exec: jest.fn(),
    which: jest.fn(),
    getVariable: jest.fn(),
    setOutput: jest.fn(),
    setResult: jest.fn(),
    fileExists: jest.fn(async (filePath: string) => fileExistsValues[filePath] ?? true),
  };
}

async function importMainAndFlush(): Promise<void> {
  jest.resetModules();
  await import('../main.js');
  await new Promise<void>((resolve) => setImmediate(resolve));
}

function expectNoLegacyStatusOutputs(platform: ReturnType<typeof createPlatformMock>): void {
  const legacyOutputs = [
    'published',
    'shared',
    'unshared',
    'installed',
    'waitForValidation',
    'waitForInstallation',
  ];

  for (const outputName of legacyOutputs) {
    expect(platform.setOutput).not.toHaveBeenCalledWith(outputName, expect.anything());
  }
}

describe('GitHub Action main entrypoint', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    normalizeAccountToServiceUrlMock.mockImplementation((value: string) => value);
    validateNodeAvailableMock.mockImplementation(async () => undefined);
    validateNpmAvailableMock.mockImplementation(async () => undefined);
    validateTfxAvailableMock.mockImplementation(async () => undefined);
    validateAzureCliAvailableMock.mockImplementation(async () => undefined);
    getAuthMock.mockImplementation(async () => ({
      token: 'token',
      serviceUrl: 'https://dev.azure.com/org',
    }));
    packageExtensionMock.mockImplementation(async () => ({ vsixFile: '/tmp/ext.vsix' }));
    publishExtensionMock.mockImplementation(async () => ({}));
    patchExtensionMock.mockImplementation(async () => ({ vsixFile: 'patched.vsix' }));
    downloadVsixMock.mockImplementation(async () => ({ vsixFile: 'downloaded.vsix' }));
    resolveVsixFileMock.mockImplementation(async (pattern: string | undefined) => pattern);
    resolvePublisherIdMock.mockImplementation(async () => undefined);
    installExtensionMock.mockImplementation(async () => ({ allSuccess: true }));
    waitForInstallationMock.mockImplementation(async () => ({ success: true }));
  });

  it.each(['path', '^0.17.0'])('patches without auth or tfx tooling (%s)', async (tfxVersion) => {
    resolveVsixFileMock.mockImplementation(async () => 'source.vsix');
    const platform = createPlatformMock({
      inputs: {
        operation: 'patch',
        'tfx-version': tfxVersion,
        'vsix-file': 'artifacts/*.vsix',
        'output-path': 'patched',
        'publisher-id': 'publisher',
        'extension-id': 'preview',
        'extension-version': '1.2.3',
        'extension-name': 'Preview',
        'extension-visibility': 'private',
        'extension-pricing': 'free',
        'update-tasks-version': 'minor',
      },
      boolInputs: { 'update-tasks-id': true },
    });
    githubAdapterCtorMock.mockReturnValue(platform);

    await importMainAndFlush();

    expect(resolveVsixFileMock).toHaveBeenCalledWith('artifacts/*.vsix', platform);
    expect(patchExtensionMock).toHaveBeenCalledWith(
      {
        vsixFile: 'source.vsix',
        outputPath: 'patched',
        publisherId: 'publisher',
        extensionId: 'preview',
        extensionVersion: '1.2.3',
        extensionName: 'Preview',
        extensionVisibility: 'private',
        extensionPricing: 'free',
        updateTasksVersion: 'minor',
        updateTasksId: true,
      },
      platform
    );
    expect(getAuthMock).not.toHaveBeenCalled();
    expect(tfxManagerCtorMock).not.toHaveBeenCalled();
    expect(validateTfxAvailableMock).not.toHaveBeenCalled();
    expect(validateNpmAvailableMock).not.toHaveBeenCalled();
    expect(platform.setOutput).toHaveBeenCalledWith('vsix-file', 'patched.vsix');
    expect(platform.setOutput).toHaveBeenCalledWith('vsix-file-name', 'patched.vsix');
    expect(setFailedMock).not.toHaveBeenCalled();
  });

  it.each([undefined, '2.3.4'])(
    'downloads the selected published version (%s)',
    async (version) => {
      const platform = createPlatformMock({
        inputs: {
          operation: 'download-vsix',
          'publisher-id': 'publisher',
          'extension-id': 'extension',
          'extension-version': '9.9.9',
          version,
          'output-path': 'download',
          'auth-type': 'pat',
          token: 'token',
        },
      });
      githubAdapterCtorMock.mockReturnValue(platform);

      await importMainAndFlush();

      expect(getAuthMock).toHaveBeenCalled();
      expect(downloadVsixMock).toHaveBeenCalledWith(
        {
          publisherId: 'publisher',
          extensionId: 'extension',
          version: version || 'latest',
          outputPath: 'download',
        },
        expect.objectContaining({ token: 'token' }),
        expect.anything(),
        platform
      );
      expect(platform.getInput).toHaveBeenCalledWith('publisher-id', true);
      expect(platform.getInput).toHaveBeenCalledWith('extension-id', true);
      expect(platform.setOutput).toHaveBeenCalledWith('vsix-file', 'downloaded.vsix');
      expect(platform.setOutput).toHaveBeenCalledWith('vsix-file-name', 'downloaded.vsix');
      expect(publishExtensionMock).not.toHaveBeenCalled();
      expect(patchExtensionMock).not.toHaveBeenCalled();
    }
  );

  it.each(['patch', 'download-vsix'])('reports %s failures', async (operation) => {
    patchExtensionMock.mockImplementation(async () => {
      throw new Error('VSIX failure');
    });
    downloadVsixMock.mockImplementation(async () => {
      throw new Error('VSIX failure');
    });
    const platform = createPlatformMock({
      inputs: { operation, 'vsix-file': 'source.vsix' },
    });
    githubAdapterCtorMock.mockReturnValue(platform);

    await importMainAndFlush();

    expect(setFailedMock).toHaveBeenCalledWith('VSIX failure');
    expect(platform.setResult).not.toHaveBeenCalledWith('Succeeded', expect.anything());
  });

  it('executes package operation successfully', async () => {
    const platform = createPlatformMock({
      inputs: {
        operation: 'package',
        'tfx-version': 'built-in',
      },
      delimitedInputs: {
        'manifest-file|\n': ['vss-extension.json'],
      },
    });
    githubAdapterCtorMock.mockReturnValue(platform);

    await importMainAndFlush();

    expect(validateNodeAvailableMock).toHaveBeenCalledWith(platform);
    expect(packageExtensionMock).toHaveBeenCalled();
    expect(platform.setOutput).toHaveBeenCalledWith('vsix-file', '/tmp/ext.vsix');
    expect(platform.setOutput).toHaveBeenCalledWith('vsix-file-name', 'ext.vsix');
    expect(getAuthMock).not.toHaveBeenCalled();
    expect(platform.setResult).toHaveBeenCalledWith('Succeeded', 'package completed successfully');
  });

  it('forwards package task update flags and overrides', async () => {
    const platform = createPlatformMock({
      inputs: {
        operation: 'package',
        'tfx-version': 'built-in',
        'working-directory': 'tests/sample-extension',
        'publisher-id': 'publisher',
        'extension-id': 'extension',
        'extension-version': '1.2.3',
        'extension-name': 'Name',
        'extension-visibility': 'private',
        'output-path': '/out',
        'manifest-file-js': 'manifests/build-manifest.js',
        'overrides-file': 'manifests/overrides.json',
        'update-tasks-version': 'major',
      },
      boolInputs: {
        'update-tasks-id': true,
        'bypass-validation': false,
      },
      delimitedInputs: {
        'manifest-file|\n': ['vss-extension.json'],
      },
    });
    githubAdapterCtorMock.mockReturnValue(platform);

    await importMainAndFlush();

    expect(packageExtensionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        rootFolder: 'tests/sample-extension',
        publisherId: 'publisher',
        extensionId: 'extension',
        extensionVersion: '1.2.3',
        extensionName: 'Name',
        extensionVisibility: 'private',
        manifestFileJs: 'manifests/build-manifest.js',
        overridesFile: 'manifests/overrides.json',
        updateTasksVersion: 'major',
        updateTasksId: true,
        outputPath: '/out',
      }),
      expect.anything(),
      platform
    );
  });

  it('executes publish operation with oidc auth and version-spec tfx', async () => {
    publishExtensionMock.mockImplementation(async () => ({ vsixFile: '/tmp/published.vsix' }));

    const platform = createPlatformMock({
      inputs: {
        operation: 'publish',
        'tfx-version': '^0.17.0',
        'auth-type': 'oidc',
        'working-directory': 'tests/sample-extension',
        use: 'manifest',
        'output-path': '/out',
        'manifest-file-js': 'manifests/build-manifest.js',
        'overrides-file': 'manifests/overrides.json',
      },
      delimitedInputs: {
        'manifest-file|\n': ['vss-extension.json'],
      },
    });
    githubAdapterCtorMock.mockReturnValue(platform);

    await importMainAndFlush();

    expect(validateNpmAvailableMock).toHaveBeenCalledWith(platform);
    expect(validateAzureCliAvailableMock).toHaveBeenCalledWith(platform);
    expect(getAuthMock).toHaveBeenCalledWith('oidc', platform, {
      token: undefined,
      username: undefined,
      serviceUrl: undefined,
    });
    expect(platform.setSecret).toHaveBeenCalledWith('token');
    expect(validateAccountUrlMock).toHaveBeenCalledWith('https://dev.azure.com/org');
    expect(publishExtensionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        rootFolder: 'tests/sample-extension',
        outputPath: '/out',
        manifestFileJs: 'manifests/build-manifest.js',
        overridesFile: 'manifests/overrides.json',
      }),
      expect.anything(),
      expect.anything(),
      platform
    );
    expect(platform.setOutput).toHaveBeenCalledWith('vsix-file', '/tmp/published.vsix');
    expect(platform.setOutput).toHaveBeenCalledWith('vsix-file-name', 'published.vsix');
  });

  it('defaults publish source to manifest when use is omitted', async () => {
    publishExtensionMock.mockImplementation(async () => ({ vsixFile: '/tmp/published.vsix' }));

    const platform = createPlatformMock({
      inputs: {
        operation: 'publish',
        'tfx-version': 'built-in',
        'auth-type': 'pat',
        'output-path': '/out',
      },
      delimitedInputs: {
        'manifest-file|\n': ['vss-extension.json'],
      },
    });
    githubAdapterCtorMock.mockReturnValue(platform);

    await importMainAndFlush();

    expect(publishExtensionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        publishSource: 'manifest',
      }),
      expect.anything(),
      expect.anything(),
      platform
    );
    expect(setFailedMock).not.toHaveBeenCalled();
  });

  it('executes publish from vsix and emits modified vsix path output', async () => {
    publishExtensionMock.mockImplementation(async () => ({
      vsixFile: '/tmp/temp-12345.vsix',
    }));

    const platform = createPlatformMock({
      inputs: {
        operation: 'publish',
        'tfx-version': 'built-in',
        'auth-type': 'pat',
        use: 'vsix',
        'vsix-file': '/repo/original.vsix',
      },
    });
    githubAdapterCtorMock.mockReturnValue(platform);

    await importMainAndFlush();

    expect(publishExtensionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        publishSource: 'vsix',
        vsixFile: '/repo/original.vsix',
      }),
      expect.anything(),
      expect.anything(),
      platform
    );
    expect(platform.setOutput).toHaveBeenCalledWith('vsix-file', '/tmp/temp-12345.vsix');
    expect(platform.setOutput).toHaveBeenCalledWith('vsix-file-name', 'temp-12345.vsix');
    expectNoLegacyStatusOutputs(platform);
  });

  it('fails early when vsix-file does not exist', async () => {
    const missingPath = '/repo/missing.vsix';
    const platform = createPlatformMock({
      inputs: {
        operation: 'publish',
        'tfx-version': 'built-in',
        'auth-type': 'pat',
        use: 'vsix',
        'vsix-file': missingPath,
      },
      fileExists: {
        [missingPath]: false,
      },
    });
    githubAdapterCtorMock.mockReturnValue(platform);

    await importMainAndFlush();

    expect(publishExtensionMock).not.toHaveBeenCalled();
    expect(setFailedMock).toHaveBeenCalledWith(
      expect.stringContaining(
        `Input 'vsix-file' must reference an existing file. File not found: ${missingPath}`
      )
    );
  });

  it('fails early when manifest-file-js does not exist', async () => {
    const missingPath = '/repo/missing-manifest.js';
    const platform = createPlatformMock({
      inputs: {
        operation: 'package',
        'tfx-version': 'built-in',
        'manifest-file-js': missingPath,
      },
      delimitedInputs: {
        'manifest-file|\n': ['vss-extension.json'],
      },
      fileExists: {
        [missingPath]: false,
      },
    });
    githubAdapterCtorMock.mockReturnValue(platform);

    await importMainAndFlush();

    expect(packageExtensionMock).not.toHaveBeenCalled();
    expect(setFailedMock).toHaveBeenCalledWith(
      expect.stringContaining(
        `Input 'manifest-file-js' must reference an existing file. File not found: ${missingPath}`
      )
    );
  });

  it('fails early when overrides-file does not exist', async () => {
    const missingPath = '/repo/missing-overrides.json';
    const platform = createPlatformMock({
      inputs: {
        operation: 'package',
        'tfx-version': 'built-in',
        'overrides-file': missingPath,
      },
      delimitedInputs: {
        'manifest-file|\n': ['vss-extension.json'],
      },
      fileExists: {
        [missingPath]: false,
      },
    });
    githubAdapterCtorMock.mockReturnValue(platform);

    await importMainAndFlush();

    expect(packageExtensionMock).not.toHaveBeenCalled();
    expect(setFailedMock).toHaveBeenCalledWith(
      expect.stringContaining(
        `Input 'overrides-file' must reference an existing file. File not found: ${missingPath}`
      )
    );
  });

  it('does not emit legacy status outputs for operation-only commands', async () => {
    const cases: Array<{
      operation: 'share' | 'unshare' | 'install' | 'wait-for-validation' | 'wait-for-installation';
      delimitedInputs?: Record<string, string[]>;
      inputs?: Record<string, string | undefined>;
    }> = [
      {
        operation: 'share',
        delimitedInputs: {
          'accounts|\n': ['org1'],
        },
      },
      {
        operation: 'unshare',
        delimitedInputs: {
          'accounts|\n': ['org1'],
        },
      },
      {
        operation: 'install',
        delimitedInputs: {
          'accounts|;': ['https://dev.azure.com/org1'],
          'accounts|\n': ['https://dev.azure.com/org1'],
        },
      },
      {
        operation: 'wait-for-validation',
        delimitedInputs: {
          'manifest-file|\n': ['vss-extension.json'],
        },
      },
      {
        operation: 'wait-for-installation',
        delimitedInputs: {
          'accounts|;': ['https://dev.azure.com/org1'],
          'accounts|\n': ['https://dev.azure.com/org1'],
        },
      },
    ];

    waitForValidationMock.mockImplementation(async () => ({ status: 'success' }));

    for (const testCase of cases) {
      const platform = createPlatformMock({
        inputs: {
          operation: testCase.operation,
          'auth-type': 'pat',
          'publisher-id': 'publisher',
          'extension-id': 'extension',
          ...testCase.inputs,
        },
        delimitedInputs: testCase.delimitedInputs,
      });
      githubAdapterCtorMock.mockReturnValue(platform);

      await importMainAndFlush();

      expect(setFailedMock).not.toHaveBeenCalled();
      expectNoLegacyStatusOutputs(platform);
    }
  });

  it('fails wait-for-installation when expected-tasks JSON is invalid', async () => {
    const platform = createPlatformMock({
      inputs: {
        operation: 'wait-for-installation',
        'auth-type': 'pat',
        'publisher-id': 'publisher',
        'extension-id': 'extension',
        'expected-tasks': '{invalid-json',
      },
      delimitedInputs: {
        'accounts|;': ['https://dev.azure.com/org1'],
        'accounts|\n': ['https://dev.azure.com/org1'],
      },
    });
    githubAdapterCtorMock.mockReturnValue(platform);

    await importMainAndFlush();

    expect(getAuthMock).toHaveBeenCalledWith('pat', platform, {
      token: undefined,
      username: undefined,
      serviceUrl: undefined,
    });
    expect(waitForInstallationMock).not.toHaveBeenCalled();
    expect(setFailedMock).toHaveBeenCalled();
    expect(String(setFailedMock.mock.calls[0][0])).toContain('Failed to parse expected-tasks');
  });

  it('fails on unknown operation', async () => {
    const platform = createPlatformMock({
      inputs: {
        operation: 'nope',
        'auth-type': 'pat',
      },
    });
    githubAdapterCtorMock.mockReturnValue(platform);

    await importMainAndFlush();

    expect(setFailedMock).toHaveBeenCalledWith('Unknown operation: nope');
  });

  it('forwards vsix-file for identity fallback in unpublish', async () => {
    const platform = createPlatformMock({
      inputs: {
        operation: 'unpublish',
        'auth-type': 'pat',
        'working-directory': 'tests/sample-extension',
        'vsix-file': '/tmp/extension.vsix',
      },
    });
    githubAdapterCtorMock.mockReturnValue(platform);

    await importMainAndFlush();

    expect(unpublishExtensionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        publisherId: undefined,
        extensionId: undefined,
        rootFolder: 'tests/sample-extension',
        vsixFile: '/tmp/extension.vsix',
      }),
      expect.anything(),
      expect.anything(),
      platform
    );
  });

  it('forwards manifest-file for identity fallback in install', async () => {
    const platform = createPlatformMock({
      inputs: {
        operation: 'install',
        'auth-type': 'pat',
        'working-directory': 'tests/sample-extension',
      },
      delimitedInputs: {
        'manifest-file|\n': ['vss-extension.json'],
        'accounts|\n': ['org1'],
        'accounts|;': ['org1'],
      },
    });
    githubAdapterCtorMock.mockReturnValue(platform);

    await importMainAndFlush();

    expect(installExtensionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        rootFolder: 'tests/sample-extension',
        manifestGlobs: ['vss-extension.json'],
      }),
      expect.anything(),
      expect.anything(),
      platform
    );
  });

  it.each([
    ['unpublish', unpublishExtensionMock],
    ['share', shareExtensionMock],
    ['unshare', unshareExtensionMock],
    ['install', installExtensionMock],
    ['wait-for-validation', waitForValidationMock],
  ])('allows missing identity for %s with either source', async (operation, command) => {
    for (const source of ['vsix', 'manifest']) {
      jest.clearAllMocks();
      waitForValidationMock.mockImplementation(async () => ({ status: 'success' }));
      const platform = createPlatformMock({
        inputs: {
          operation,
          'auth-type': 'pat',
          'vsix-file': source === 'vsix' ? 'extension.vsix' : undefined,
        },
        delimitedInputs: {
          'manifest-file|\n': source === 'manifest' ? ['vss-extension.json'] : [],
          'accounts|\n': ['org'],
          'accounts|;': ['org'],
        },
      });
      platform.getInput.mockImplementation((name: string, required?: boolean) => {
        const values: Record<string, string | undefined> = {
          operation,
          'auth-type': 'pat',
          'vsix-file': source === 'vsix' ? 'extension.vsix' : undefined,
        };
        const value = values[name];
        if (required && !value) throw new Error(`Input required: ${name}`);
        return value;
      });
      githubAdapterCtorMock.mockReturnValue(platform);

      await importMainAndFlush();

      expect(setFailedMock).not.toHaveBeenCalled();
      expect(validatePublisherIdMock).not.toHaveBeenCalled();
      expect(validateExtensionIdMock).not.toHaveBeenCalled();
      expect(platform.getInput).not.toHaveBeenCalledWith('publisher-id', true);
      expect(platform.getInput).not.toHaveBeenCalledWith('extension-id', true);
      expect(command).toHaveBeenCalledWith(
        expect.objectContaining({
          publisherId: undefined,
          extensionId: undefined,
          vsixFile: source === 'vsix' ? 'extension.vsix' : undefined,
          manifestGlobs: source === 'manifest' ? ['vss-extension.json'] : [],
        }),
        expect.anything(),
        expect.anything(),
        platform
      );
    }
  });

  it.each(['vsix', 'manifest'])(
    'allows missing identity for wait-for-installation from %s',
    async (source) => {
      const platform = createPlatformMock({
        inputs: {
          operation: 'wait-for-installation',
          'auth-type': 'pat',
          'vsix-file': source === 'vsix' ? 'extension.vsix' : undefined,
        },
        delimitedInputs: {
          'manifest-file|\n': source === 'manifest' ? ['vss-extension.json'] : [],
          'accounts|\n': ['org'],
          'accounts|;': ['org'],
        },
      });
      githubAdapterCtorMock.mockReturnValue(platform);
      await importMainAndFlush();

      expect(setFailedMock).not.toHaveBeenCalled();
      expect(platform.getInput).not.toHaveBeenCalledWith('publisher-id', true);
      expect(platform.getInput).not.toHaveBeenCalledWith('extension-id', true);
      expect(waitForInstallationMock).toHaveBeenCalledWith(
        expect.objectContaining({
          publisherId: undefined,
          extensionId: undefined,
          vsixFile: source === 'vsix' ? 'extension.vsix' : undefined,
          manifestFiles: source === 'manifest' ? ['vss-extension.json'] : [],
        }),
        expect.anything(),
        platform
      );
    }
  );

  it('executes query-version and sets outputs', async () => {
    queryVersionMock.mockImplementation(async () => ({
      proposedVersion: '2.0.0',
      currentVersion: '1.0.0',
    }));

    const platform = createPlatformMock({
      inputs: {
        operation: 'query-version',
        'auth-type': 'pat',
        'working-directory': 'tests/sample-extension',
        'publisher-id': 'publisher',
        'extension-id': 'extension',
        'marketplace-version-action': 'major',
      },
    });
    githubAdapterCtorMock.mockReturnValue(platform);

    await importMainAndFlush();

    expect(queryVersionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        rootFolder: 'tests/sample-extension',
        marketplaceVersionAction: 'Major',
      }),
      expect.anything(),
      expect.anything(),
      platform
    );
    expect(platform.setOutput).toHaveBeenCalledWith('proposed-version', '2.0.0');
    expect(platform.setOutput).toHaveBeenCalledWith('current-version', '1.0.0');
  });

  it('skips auth when query-version version-source excludes marketplace', async () => {
    versionSourceNeedsMarketplaceMock.mockReturnValue(false);
    queryVersionMock.mockImplementation(async () => ({
      proposedVersion: '3.0.0',
      currentVersion: '3.0.0',
    }));

    const platform = createPlatformMock({
      inputs: {
        operation: 'query-version',
        'publisher-id': 'publisher',
        'extension-id': 'extension',
      },
      delimitedInputs: {
        'version-source|\n': ['manifest'],
      },
    });
    githubAdapterCtorMock.mockReturnValue(platform);

    await importMainAndFlush();

    expect(versionSourceNeedsMarketplaceMock).toHaveBeenCalledWith(['manifest']);
    expect(getAuthMock).not.toHaveBeenCalled();
    expect(queryVersionMock).toHaveBeenCalledWith(
      expect.anything(),
      undefined,
      expect.anything(),
      platform
    );
    expect(platform.setOutput).toHaveBeenCalledWith('proposed-version', '3.0.0');
    expect(platform.setResult).toHaveBeenCalledWith(
      'Succeeded',
      'query-version completed successfully'
    );
  });

  it('executes show and sets extension metadata output', async () => {
    const metadata = {
      id: 'extension',
      publisher: 'publisher',
      version: '1.2.3',
    };
    showExtensionMock.mockImplementation(async () => ({ metadata }));

    const platform = createPlatformMock({
      inputs: {
        operation: 'show',
        'auth-type': 'pat',
        'publisher-id': 'publisher',
        'extension-id': 'extension',
      },
    });
    githubAdapterCtorMock.mockReturnValue(platform);

    await importMainAndFlush();

    expect(showExtensionMock).toHaveBeenCalled();
    expect(platform.setOutput).toHaveBeenCalledWith('metadata', JSON.stringify(metadata));
  });

  it('fails wait-for-validation when status is not success', async () => {
    waitForValidationMock.mockImplementation(async () => ({ status: 'failed' }));

    const platform = createPlatformMock({
      inputs: {
        operation: 'wait-for-validation',
        'auth-type': 'pat',
        'working-directory': 'tests/sample-extension',
        'publisher-id': 'publisher',
        'extension-id': 'extension',
        'extension-version': '1.2.3',
        'timeout-minutes': '14',
        'polling-interval-seconds': '40',
      },
      delimitedInputs: {
        'manifest-file|\n': ['vss-extension.json'],
      },
    });
    githubAdapterCtorMock.mockReturnValue(platform);

    await importMainAndFlush();

    expect(waitForValidationMock).toHaveBeenCalledWith(
      expect.objectContaining({
        rootFolder: 'tests/sample-extension',
        extensionVersion: '1.2.3',
        timeoutMinutes: 14,
        pollingIntervalSeconds: 40,
      }),
      expect.anything(),
      expect.anything(),
      platform
    );
    expect(setFailedMock).toHaveBeenCalledWith('Validation failed with status: failed');
  });

  it('forwards working-directory to wait-for-installation', async () => {
    const platform = createPlatformMock({
      inputs: {
        operation: 'wait-for-installation',
        'auth-type': 'pat',
        'working-directory': 'tests/sample-extension',
        'publisher-id': 'publisher',
        'extension-id': 'extension',
      },
      delimitedInputs: {
        'manifest-file|\n': ['vss-extension.json'],
        'accounts|\n': ['org1'],
        'accounts|;': ['org1'],
      },
    });
    githubAdapterCtorMock.mockReturnValue(platform);

    await importMainAndFlush();

    expect(waitForInstallationMock).toHaveBeenCalledWith(
      expect.objectContaining({
        rootFolder: 'tests/sample-extension',
        manifestFiles: ['vss-extension.json'],
      }),
      expect.anything(),
      platform
    );
  });

  describe('actions-oidc authentication', () => {
    const marketplaceAuth = {
      authType: 'pat',
      serviceUrl: 'https://marketplace.visualstudio.com',
      token: 'marketplace-credential',
    };

    beforeEach(() => {
      getAuthMock.mockImplementation(async () => marketplaceAuth);
      publishExtensionMock.mockResolvedValue({
        exitCode: 0,
        publisherId: 'publisher',
        extensionId: 'extension',
        version: '1.0.0',
      });
    });

    it('requests a credential for the publisher in the manifest, honoring overrides', async () => {
      resolvePublisherIdMock.mockResolvedValue('publisher-from-manifest');
      const platform = createPlatformMock({
        inputs: {
          operation: 'publish',
          'auth-type': 'actions-oidc',
          'working-directory': 'tests/sample-extension',
          'overrides-file': 'manifests/overrides.json',
        },
        delimitedInputs: { 'manifest-file|\n': ['vss-extension.json'] },
      });
      githubAdapterCtorMock.mockReturnValue(platform);

      await importMainAndFlush();

      expect(resolvePublisherIdMock).toHaveBeenCalledWith(
        {
          rootFolder: 'tests/sample-extension',
          manifestGlobs: ['vss-extension.json'],
          overridesFile: 'manifests/overrides.json',
        },
        platform
      );
      expect(validatePublisherIdMock).toHaveBeenCalledWith('publisher-from-manifest');
      expect(getAuthMock).toHaveBeenCalledWith(
        'actions-oidc',
        platform,
        expect.objectContaining({ publisherId: 'publisher-from-manifest' })
      );
      expect(validateAzureCliAvailableMock).not.toHaveBeenCalled();
      expect(publishExtensionMock).toHaveBeenCalledWith(
        expect.anything(),
        marketplaceAuth,
        expect.anything(),
        platform
      );
      expect(validateAccountUrlMock).toHaveBeenCalledWith('https://marketplace.visualstudio.com');
      expect(setFailedMock).not.toHaveBeenCalled();
    });

    it('prefers the explicit publisher-id over inference', async () => {
      const platform = createPlatformMock({
        inputs: {
          operation: 'publish',
          'auth-type': 'actions-oidc',
          'publisher-id': 'explicit-publisher',
        },
        delimitedInputs: { 'manifest-file|\n': ['vss-extension.json'] },
      });
      githubAdapterCtorMock.mockReturnValue(platform);

      await importMainAndFlush();

      expect(resolvePublisherIdMock).not.toHaveBeenCalled();
      expect(getAuthMock).toHaveBeenCalledWith(
        'actions-oidc',
        platform,
        expect.objectContaining({ publisherId: 'explicit-publisher' })
      );
    });

    it('warns about validation polling outlasting the short-lived credential', async () => {
      const platform = createPlatformMock({
        inputs: {
          operation: 'publish',
          'auth-type': 'actions-oidc',
          'publisher-id': 'explicit-publisher',
        },
      });
      githubAdapterCtorMock.mockReturnValue(platform);

      await importMainAndFlush();

      expect(platform.warning).toHaveBeenCalledWith(
        expect.stringContaining("Set 'no-wait-validation: true'")
      );
    });

    it('requests a credential for the publisher in the VSIX when publishing a VSIX', async () => {
      resolvePublisherIdMock.mockResolvedValue('publisher-from-vsix');
      const platform = createPlatformMock({
        inputs: {
          operation: 'publish',
          use: 'vsix',
          'vsix-file': 'artifacts/ext.vsix',
          'auth-type': 'actions-oidc',
          'overrides-file': 'manifests/overrides.json',
        },
        delimitedInputs: { 'manifest-file|\n': ['vss-extension.json'] },
      });
      githubAdapterCtorMock.mockReturnValue(platform);

      await importMainAndFlush();

      expect(resolvePublisherIdMock).toHaveBeenCalledWith(
        { vsixFile: 'artifacts/ext.vsix' },
        platform
      );
      expect(getAuthMock).toHaveBeenCalledWith(
        'actions-oidc',
        platform,
        expect.objectContaining({ publisherId: 'publisher-from-vsix' })
      );
    });

    it('infers the publisher for wait-for-validation from the VSIX before the manifest', async () => {
      resolvePublisherIdMock.mockResolvedValue('publisher-from-vsix');
      const platform = createPlatformMock({
        inputs: {
          operation: 'wait-for-validation',
          'auth-type': 'actions-oidc',
          'vsix-file': 'artifacts/ext.vsix',
          'working-directory': 'tests/sample-extension',
        },
      });
      githubAdapterCtorMock.mockReturnValue(platform);

      await importMainAndFlush();

      expect(resolvePublisherIdMock).toHaveBeenCalledWith(
        {
          vsixFile: 'artifacts/ext.vsix',
          rootFolder: 'tests/sample-extension',
          manifestGlobs: undefined,
        },
        platform
      );
      expect(getAuthMock).toHaveBeenCalledWith(
        'actions-oidc',
        platform,
        expect.objectContaining({ publisherId: 'publisher-from-vsix' })
      );
    });

    it('fails with guidance when the publisher cannot be determined', async () => {
      const platform = createPlatformMock({
        inputs: { operation: 'publish', 'auth-type': 'actions-oidc' },
      });
      githubAdapterCtorMock.mockReturnValue(platform);

      await importMainAndFlush();

      expect(setFailedMock).toHaveBeenCalledWith(
        expect.stringContaining("Set the 'publisher-id' input")
      );
      expect(getAuthMock).not.toHaveBeenCalled();
      expect(publishExtensionMock).not.toHaveBeenCalled();
    });

    it.each(['show', 'download-vsix'])('requires publisher-id for %s', async (operation) => {
      const platform = createPlatformMock({
        inputs: {
          operation,
          'auth-type': 'actions-oidc',
          'extension-id': 'extension',
          'vsix-file': 'artifacts/ext.vsix',
        },
      });
      githubAdapterCtorMock.mockReturnValue(platform);

      await importMainAndFlush();

      expect(resolvePublisherIdMock).not.toHaveBeenCalled();
      expect(setFailedMock).toHaveBeenCalledWith(
        expect.stringContaining("Set the 'publisher-id' input")
      );
      expect(getAuthMock).not.toHaveBeenCalled();
    });

    it.each(['install', 'wait-for-installation'])(
      'rejects %s because it targets Azure DevOps organizations',
      async (operation) => {
        const platform = createPlatformMock({
          inputs: { operation, 'auth-type': 'actions-oidc', 'publisher-id': 'publisher' },
          delimitedInputs: { 'accounts|\n': ['org1'], 'accounts|;': ['org1'] },
        });
        githubAdapterCtorMock.mockReturnValue(platform);

        await importMainAndFlush();

        expect(setFailedMock).toHaveBeenCalledWith(
          expect.stringContaining(`cannot be used with '${operation}'`)
        );
        expect(getAuthMock).not.toHaveBeenCalled();
        expect(installExtensionMock).not.toHaveBeenCalled();
        expect(waitForInstallationMock).not.toHaveBeenCalled();
      }
    );

    it.each(['share', 'unshare', 'unpublish'])(
      'rejects %s because the Marketplace refuses Trusted Publishing credentials for it',
      async (operation) => {
        const platform = createPlatformMock({
          inputs: {
            operation,
            'auth-type': 'actions-oidc',
            'publisher-id': 'publisher',
            'vsix-file': 'artifacts/ext.vsix',
          },
          delimitedInputs: { 'accounts|\n': ['org1'] },
        });
        githubAdapterCtorMock.mockReturnValue(platform);

        await importMainAndFlush();

        expect(setFailedMock).toHaveBeenCalledWith(
          expect.stringContaining(`cannot be used with '${operation}'`)
        );
        expect(getAuthMock).not.toHaveBeenCalled();
        expect(shareExtensionMock).not.toHaveBeenCalled();
        expect(unshareExtensionMock).not.toHaveBeenCalled();
        expect(unpublishExtensionMock).not.toHaveBeenCalled();
      }
    );

    it('warns that a supplied token is ignored', async () => {
      const platform = createPlatformMock({
        inputs: {
          operation: 'publish',
          'auth-type': 'actions-oidc',
          'publisher-id': 'publisher',
          token: 'unused-pat',
        },
      });
      githubAdapterCtorMock.mockReturnValue(platform);

      await importMainAndFlush();

      expect(platform.warning).toHaveBeenCalledWith(
        "The 'token' input is ignored when auth-type is 'actions-oidc'."
      );
      expect(setFailedMock).not.toHaveBeenCalled();
    });

    it.each(['oidc', 'entra-oidc'])('still requires the Azure CLI for %s', async (authType) => {
      const platform = createPlatformMock({
        inputs: { operation: 'publish', 'auth-type': authType, 'publisher-id': 'publisher' },
      });
      githubAdapterCtorMock.mockReturnValue(platform);

      await importMainAndFlush();

      expect(validateAzureCliAvailableMock).toHaveBeenCalledWith(platform);
      expect(resolvePublisherIdMock).not.toHaveBeenCalled();
    });
  });
});
