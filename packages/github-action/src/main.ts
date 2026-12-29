import * as core from '@actions/core';
import {
  AuthCredentials,
  downloadVsix,
  installExtension,
  normalizeAccountToServiceUrl,
  packageExtension,
  patchExtension,
  publishExtension,
  queryVersion,
  resolvePublisherId,
  resolveVsixFile,
  shareExtension,
  showExtension,
  TaskResult,
  TfxManager,
  unpublishExtension,
  unshareExtension,
  validateAccountUrl,
  validateAzureCliAvailable,
  validateExtensionId,
  validateNodeAvailable,
  validateNpmAvailable,
  validatePublisherId,
  validateTfxAvailable,
  validateVersion,
  versionSourceNeedsMarketplace,
  waitForInstallation,
  waitForValidation,
} from '@extension-tasks/core';
import { basename } from 'node:path';
import { AuthType, getAuth } from './auth/index.js';
import { GitHubAdapter } from './github-adapter.js';

async function validateSingleFileInputs(
  platform: GitHubAdapter,
  inputs: Array<{ name: string; value: string | undefined }>
): Promise<void> {
  for (const input of inputs) {
    if (!input.value) {
      continue;
    }

    // Glob patterns are validated later by resolveVsixFile — skip existence check here
    if (input.value.includes('*') || input.value.includes('?')) {
      continue;
    }

    const exists = await platform.fileExists(input.value);
    if (!exists) {
      throw new Error(
        `Input '${input.name}' must reference an existing file. File not found: ${input.value}`
      );
    }
  }
}

/**
 * Determine which publisher to request an `actions-oidc` credential for.
 *
 * The credential is scoped to one publisher and has to be requested before any command runs, so
 * the publisher is taken from `publisher-id` or, like the commands themselves do, from the VSIX
 * or manifest the operation works on.
 */
async function resolveActionsOidcPublisherId(
  platform: GitHubAdapter,
  operation: string
): Promise<string> {
  if (operation === 'install' || operation === 'wait-for-installation') {
    throw new Error(
      `auth-type 'actions-oidc' cannot be used with '${operation}': its trust policy lives on the ` +
        'Marketplace publisher and only yields a Marketplace credential, while this operation talks to ' +
        "Azure DevOps organizations. Use auth-type 'entra-oidc' or 'pat' for this step instead."
    );
  }

  // The Marketplace answers these with 403 "Trusted Publishing credentials only support extension
  // upload and update". Reading (show, query-version, wait-for-validation, download-vsix) works.
  if (operation === 'share' || operation === 'unshare' || operation === 'unpublish') {
    throw new Error(
      `auth-type 'actions-oidc' cannot be used with '${operation}': the Marketplace only accepts ` +
        'Trusted Publishing credentials for uploading, updating and reading extensions. ' +
        "Use auth-type 'entra-oidc' or 'pat' for this step instead."
    );
  }

  if (platform.getInput('token')) {
    platform.warning("The 'token' input is ignored when auth-type is 'actions-oidc'.");
  }

  let publisherId = platform.getInput('publisher-id');

  if (!publisherId) {
    const rootFolder = platform.getInput('working-directory') || undefined;
    const manifestGlobs = platform.getDelimitedInput('manifest-file', '\n');

    if (operation === 'publish' || operation === 'query-version') {
      if ((platform.getInput('use') || 'manifest') === 'vsix') {
        publisherId = await resolvePublisherId(
          {
            vsixFile: await resolveVsixFile(
              operation === 'publish'
                ? platform.getInput('vsix-file', true)
                : platform.getInput('vsix-file'),
              platform
            ),
          },
          platform
        );
      } else {
        publisherId = await resolvePublisherId(
          {
            rootFolder,
            manifestGlobs,
            overridesFile:
              operation === 'publish' ? platform.getInput('overrides-file') : undefined,
          },
          platform
        );
      }
    } else if (operation !== 'show' && operation !== 'download-vsix') {
      publisherId = await resolvePublisherId(
        {
          vsixFile: await resolveVsixFile(platform.getInput('vsix-file') || undefined, platform),
          rootFolder,
          manifestGlobs: manifestGlobs.length > 0 ? manifestGlobs : undefined,
        },
        platform
      );
    }

    if (!publisherId) {
      throw new Error(
        "Could not determine the publisher for auth-type 'actions-oidc'. " +
          "Set the 'publisher-id' input, or provide a 'manifest-file' or 'vsix-file' that contains it."
      );
    }

    validatePublisherId(publisherId);
  }

  return publisherId;
}

async function run(): Promise<void> {
  try {
    const platform = new GitHubAdapter();

    // Validate node is available (always required)
    await validateNodeAvailable(platform);

    // Get the operation to perform
    const operation = platform.getInput('operation', true);
    if (!operation) {
      throw new Error('Operation is required');
    }

    platform.debugExternalOutput(`Starting operation: ${operation}`, { source: 'remote' });

    // Validate common inputs early to fail fast
    const publisherId = platform.getInput('publisher-id');
    if (publisherId) {
      validatePublisherId(publisherId);
    }

    const extensionId = platform.getInput('extension-id');
    if (extensionId) {
      validateExtensionId(extensionId);
    }

    const extensionVersion = platform.getInput('extension-version');
    if (extensionVersion) {
      if (operation === 'install') {
        throw new Error('install does not support extension-version');
      }
      validateVersion(extensionVersion);
    }

    await validateSingleFileInputs(platform, [
      { name: 'vsix-file', value: platform.getInput('vsix-file') },
      { name: 'manifest-file-js', value: platform.getInput('manifest-file-js') },
      { name: 'overrides-file', value: platform.getInput('overrides-file') },
    ]);

    // Create TfxManager
    const tfxVersion = platform.getInput('tfx-version') || 'built-in';

    // Validate binaries based on tfx version mode
    if (operation !== 'patch' && tfxVersion === 'path') {
      // User wants to use tfx from PATH
      await validateTfxAvailable(platform);
    } else if (operation !== 'patch' && tfxVersion !== 'built-in') {
      // Version spec mode - need npm to download
      await validateNpmAvailable(platform);
    }

    const tfxManager =
      operation === 'patch' ? undefined : new TfxManager({ tfxVersion: tfxVersion, platform });

    // Get authentication if needed (not required for package; conditional for query-version)
    let auth: AuthCredentials | undefined;
    let authType: AuthType | undefined;
    const needsAuth = (() => {
      if (operation === 'package' || operation === 'patch') {
        return false;
      }
      if (operation === 'query-version') {
        const versionSourceLines = platform.getDelimitedInput('version-source', '\n', false);
        return versionSourceNeedsMarketplace(
          versionSourceLines.length > 0 ? versionSourceLines : undefined
        );
      }
      return true;
    })();

    if (needsAuth) {
      authType = (platform.getInput('auth-type') || 'pat') as AuthType;

      // The Entra OIDC flow reads its token from an azure/login session through the Azure CLI
      if (authType === 'oidc' || authType === 'entra-oidc') {
        await validateAzureCliAvailable(platform);
      }

      // Get authentication credentials with optional service/marketplace URLs
      const token = platform.getInput('token');
      const username = platform.getInput('username');
      const serviceUrl =
        operation === 'install' || operation === 'wait-for-installation'
          ? undefined
          : platform.getInput('service-url');
      const oidcPublisherId =
        authType === 'actions-oidc'
          ? await resolveActionsOidcPublisherId(platform, operation)
          : undefined;

      auth = await getAuth(authType, platform, {
        token,
        username,
        serviceUrl,
        publisherId: oidcPublisherId,
      });

      // Secret masking is now handled inside auth providers
      // But we keep this as defense in depth
      if (auth.token) {
        platform.setSecret(auth.token);
      }
      if (auth.password) {
        platform.setSecret(auth.password);
      }

      // Validate service URL if present
      if (operation !== 'install' && operation !== 'wait-for-installation' && auth.serviceUrl) {
        validateAccountUrl(auth.serviceUrl);
      }
    }

    // Validate account URLs for operations that need them
    if (operation === 'install' || operation === 'wait-for-installation') {
      const accounts = platform.getDelimitedInput('accounts', ';', false);
      accounts.forEach((account) => {
        if (account) {
          validateAccountUrl(normalizeAccountToServiceUrl(account));
        }
      });
    }

    // Route to appropriate command
    switch (operation) {
      case 'patch':
        await runPatch(platform);
        break;

      case 'download-vsix':
        await runDownloadVsix(platform, tfxManager, auth);
        break;

      case 'package':
        await runPackage(platform, tfxManager);
        break;

      case 'publish':
        await runPublish(platform, tfxManager, auth, authType);
        break;

      case 'unpublish':
        await runUnpublish(platform, tfxManager, auth);
        break;

      case 'share':
        await runShare(platform, tfxManager, auth);
        break;

      case 'unshare':
        await runUnshare(platform, tfxManager, auth);
        break;

      case 'install':
        await runInstall(platform, tfxManager, auth);
        break;

      case 'show':
        await runShow(platform, tfxManager, auth);
        break;

      case 'query-version':
        await runQueryVersion(platform, tfxManager, auth);
        break;

      case 'wait-for-validation':
        await runWaitForValidation(platform, tfxManager, auth);
        break;

      case 'wait-for-installation':
        await runWaitForInstallation(platform, auth);
        break;

      default:
        throw new Error(`Unknown operation: ${operation}`);
    }

    platform.info('✅ Operation completed successfully');
    platform.setResult(TaskResult.Succeeded, `${operation} completed successfully`);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    core.setFailed(message);
  }
}

async function runPatch(platform: GitHubAdapter): Promise<void> {
  const pricing = platform.getInput('extension-pricing');
  const result = await patchExtension(
    {
      vsixFile: await resolveVsixFile(platform.getInput('vsix-file', true), platform),
      outputPath: platform.getInput('output-path') || undefined,
      publisherId: platform.getInput('publisher-id'),
      extensionId: platform.getInput('extension-id'),
      extensionVersion: platform.getInput('extension-version'),
      extensionName: platform.getInput('extension-name'),
      extensionVisibility: platform.getInput('extension-visibility') as
        'private' | 'public' | 'private_preview' | 'public_preview' | undefined,
      extensionPricing:
        pricing && pricing !== 'default' ? (pricing as 'free' | 'paid' | 'trial') : undefined,
      updateTasksVersion: getUpdateTasksVersionMode(platform),
      updateTasksId: platform.getBoolInput('update-tasks-id'),
    },
    platform
  );
  platform.setOutput('vsix-file', result.vsixFile);
  platform.setOutput('vsix-file-name', basename(result.vsixFile));
}

async function runDownloadVsix(
  platform: GitHubAdapter,
  tfxManager: TfxManager,
  auth: AuthCredentials
): Promise<void> {
  const result = await downloadVsix(
    {
      publisherId: platform.getInput('publisher-id', true),
      extensionId: platform.getInput('extension-id', true),
      version: platform.getInput('version') || 'latest',
      outputPath: platform.getInput('output-path') || undefined,
    },
    auth,
    tfxManager,
    platform
  );
  platform.setOutput('vsix-file', result.vsixFile);
  platform.setOutput('vsix-file-name', basename(result.vsixFile));
}

function getUpdateTasksVersionMode(
  platform: GitHubAdapter
): 'none' | 'major' | 'minor' | 'patch' | undefined {
  const value = platform.getInput('update-tasks-version');
  if (!value) {
    return undefined;
  }

  if (value === 'none' || value === 'major' || value === 'minor' || value === 'patch') {
    return value;
  }

  throw new Error(
    `Invalid update-tasks-version value '${value}'. Expected one of: none, major, minor, patch.`
  );
}

async function runPackage(platform: GitHubAdapter, tfxManager: TfxManager): Promise<void> {
  const extensionPricingInput = platform.getInput('extension-pricing');

  const options = {
    rootFolder: platform.getInput('working-directory') || undefined,
    localizationRoot: platform.getInput('localization-root'),
    manifestGlobs: platform.getDelimitedInput('manifest-file', '\n'),
    manifestFileJs: platform.getInput('manifest-file-js'),
    overridesFile: platform.getInput('overrides-file'),
    publisherId: platform.getInput('publisher-id'),
    extensionId: platform.getInput('extension-id'),
    extensionVersion: platform.getInput('extension-version'),
    extensionName: platform.getInput('extension-name'),
    extensionVisibility: platform.getInput('extension-visibility') as
      'private' | 'public' | 'private_preview' | 'public_preview' | undefined,
    extensionPricing:
      extensionPricingInput && extensionPricingInput !== 'default'
        ? (extensionPricingInput as 'free' | 'paid' | 'trial')
        : undefined,
    updateTasksVersion: getUpdateTasksVersionMode(platform),
    updateTasksId: platform.getBoolInput('update-tasks-id'),
    outputPath: platform.getInput('output-path'),
    bypassValidation: platform.getBoolInput('bypass-validation'),
  };

  const result = await packageExtension(options, tfxManager, platform);

  if (result.vsixFile) {
    platform.setOutput('vsix-file', result.vsixFile);
    platform.setOutput('vsix-file-name', basename(result.vsixFile));
  }
}

async function runPublish(
  platform: GitHubAdapter,
  tfxManager: TfxManager,
  auth: AuthCredentials,
  authType: AuthType | undefined
): Promise<void> {
  if (authType === 'actions-oidc' && !platform.getBoolInput('no-wait-validation')) {
    platform.warning(
      'The Trusted Publishing credential is valid for about 15 minutes. ' +
        "Set 'no-wait-validation: true' on publish and use 'wait-for-validation' in a separate step " +
        'to avoid validation polling after the credential expires.'
    );
  }

  const useInput = platform.getInput('use');
  const publishSource = (useInput || 'manifest') as 'manifest' | 'vsix';
  const extensionPricingInput = platform.getInput('extension-pricing');

  const result = await publishExtension(
    {
      publishSource,
      rootFolder:
        publishSource === 'manifest'
          ? platform.getInput('working-directory') || undefined
          : undefined,
      vsixFile:
        publishSource === 'vsix'
          ? await resolveVsixFile(platform.getInput('vsix-file', true), platform)
          : undefined,
      manifestGlobs:
        publishSource === 'manifest'
          ? platform.getDelimitedInput('manifest-file', '\n')
          : undefined,
      manifestFileJs:
        publishSource === 'manifest' ? platform.getInput('manifest-file-js') : undefined,
      overridesFile: publishSource === 'manifest' ? platform.getInput('overrides-file') : undefined,
      localizationRoot:
        publishSource === 'manifest' ? platform.getInput('localization-root') : undefined,
      publisherId: platform.getInput('publisher-id'),
      extensionId: platform.getInput('extension-id'),
      extensionVersion: platform.getInput('extension-version'),
      extensionName: platform.getInput('extension-name'),
      extensionVisibility: platform.getInput('extension-visibility') as any,
      extensionPricing:
        extensionPricingInput && extensionPricingInput !== 'default'
          ? (extensionPricingInput as 'free' | 'paid' | 'trial')
          : undefined,
      outputPath: platform.getInput('output-path'),
      noWaitValidation: platform.getBoolInput('no-wait-validation'),
      bypassValidation: platform.getBoolInput('bypass-validation'),
      updateTasksVersion: getUpdateTasksVersionMode(platform),
      updateTasksId: platform.getBoolInput('update-tasks-id'),
    },
    auth,
    tfxManager,
    platform
  );

  if (result.vsixFile) {
    platform.setOutput('vsix-file', result.vsixFile);
    platform.setOutput('vsix-file-name', basename(result.vsixFile));
  }

  platform.debugExternalOutput(`Published: ${JSON.stringify(result)}`, { source: 'remote' });
}

async function runUnpublish(
  platform: GitHubAdapter,
  tfxManager: TfxManager,
  auth: AuthCredentials
): Promise<void> {
  await unpublishExtension(
    {
      publisherId: platform.getInput('publisher-id'),
      extensionId: platform.getInput('extension-id'),
      vsixFile: await resolveVsixFile(platform.getInput('vsix-file'), platform),
      rootFolder: platform.getInput('working-directory') || undefined,
      manifestGlobs: platform.getDelimitedInput('manifest-file', '\n'),
    },
    auth,
    tfxManager,
    platform
  );
}

async function runShare(
  platform: GitHubAdapter,
  tfxManager: TfxManager,
  auth: AuthCredentials
): Promise<void> {
  await shareExtension(
    {
      publisherId: platform.getInput('publisher-id'),
      extensionId: platform.getInput('extension-id'),
      vsixFile: await resolveVsixFile(platform.getInput('vsix-file'), platform),
      rootFolder: platform.getInput('working-directory') || undefined,
      manifestGlobs: platform.getDelimitedInput('manifest-file', '\n'),
      shareWith: platform.getDelimitedInput('accounts', '\n', true),
    },
    auth,
    tfxManager,
    platform
  );
}

async function runUnshare(
  platform: GitHubAdapter,
  tfxManager: TfxManager,
  auth: AuthCredentials
): Promise<void> {
  await unshareExtension(
    {
      publisherId: platform.getInput('publisher-id'),
      extensionId: platform.getInput('extension-id'),
      vsixFile: await resolveVsixFile(platform.getInput('vsix-file'), platform),
      rootFolder: platform.getInput('working-directory') || undefined,
      manifestGlobs: platform.getDelimitedInput('manifest-file', '\n'),
      unshareWith: platform.getDelimitedInput('accounts', '\n', true),
    },
    auth,
    tfxManager,
    platform
  );
}

async function runInstall(
  platform: GitHubAdapter,
  tfxManager: TfxManager,
  auth: AuthCredentials
): Promise<void> {
  const result = await installExtension(
    {
      publisherId: platform.getInput('publisher-id'),
      extensionId: platform.getInput('extension-id'),
      vsixFile: await resolveVsixFile(platform.getInput('vsix-file'), platform),
      rootFolder: platform.getInput('working-directory') || undefined,
      manifestGlobs: platform.getDelimitedInput('manifest-file', '\n'),
      accounts: platform.getDelimitedInput('accounts', '\n', true),
    },
    auth,
    tfxManager,
    platform
  );

  if (!result.allSuccess) {
    throw new Error(`Some accounts failed to install the extension`);
  }
}

async function runShow(
  platform: GitHubAdapter,
  tfxManager: TfxManager,
  auth: AuthCredentials
): Promise<void> {
  const options = {
    publisherId: platform.getInput('publisher-id', true),
    extensionId: platform.getInput('extension-id', true),
  };

  const result = await showExtension(options, auth, tfxManager, platform);

  if (result.metadata) {
    platform.setOutput('metadata', JSON.stringify(result.metadata));
  }
}

async function runQueryVersion(
  platform: GitHubAdapter,
  tfxManager: TfxManager,
  auth: AuthCredentials | undefined
): Promise<void> {
  // Handle marketplace-version-action
  const versionActionRaw = platform.getInput('marketplace-version-action');

  const normalizedVersionAction = (() => {
    const input = (versionActionRaw ?? 'none').trim().toLowerCase();
    if (input === 'major') {
      return 'Major' as const;
    }
    if (input === 'minor') {
      return 'Minor' as const;
    }
    if (input === 'patch') {
      return 'Patch' as const;
    }
    if (input === 'revision') {
      return 'Revision' as const;
    }
    return 'None' as const;
  })();

  // Parse version-source (newline-separated)
  const versionSourceLines = platform.getDelimitedInput('version-source', '\n', false);
  const versionSource = versionSourceLines.length > 0 ? versionSourceLines : undefined;

  const result = await queryVersion(
    {
      publisherId: platform.getInput('publisher-id') || undefined,
      extensionId: platform.getInput('extension-id') || undefined,
      marketplaceVersionAction: normalizedVersionAction,
      versionSource,
      use: (platform.getInput('use') || 'manifest') as 'manifest' | 'vsix',
      vsixFile: await resolveVsixFile(platform.getInput('vsix-file') || undefined, platform),
      rootFolder: platform.getInput('working-directory') || undefined,
      manifestGlobs: platform.getDelimitedInput('manifest-file', '\n'),
    },
    auth,
    tfxManager,
    platform
  );

  platform.setOutput('proposed-version', result.proposedVersion);
  platform.setOutput('current-version', result.currentVersion);
  platform.setOutput('version-source', result.source);
}

async function runWaitForValidation(
  platform: GitHubAdapter,
  tfxManager: TfxManager,
  auth: AuthCredentials
): Promise<void> {
  const timeoutMinutesInput = platform.getInput('timeout-minutes');
  const pollingIntervalSecondsInput = platform.getInput('polling-interval-seconds');

  const result = await waitForValidation(
    {
      publisherId: platform.getInput('publisher-id'),
      extensionId: platform.getInput('extension-id'),
      vsixFile: await resolveVsixFile(platform.getInput('vsix-file'), platform),
      extensionVersion: platform.getInput('extension-version'),
      rootFolder: platform.getInput('working-directory') || undefined,
      manifestGlobs: platform.getDelimitedInput('manifest-file', '\n'),
      timeoutMinutes: timeoutMinutesInput ? parseInt(timeoutMinutesInput, 10) : undefined,
      pollingIntervalSeconds: pollingIntervalSecondsInput
        ? parseInt(pollingIntervalSecondsInput, 10)
        : undefined,
    },
    auth,
    tfxManager,
    platform
  );

  if (result.status !== 'success') {
    throw new Error(`Validation failed with status: ${result.status}`);
  }
}

async function runWaitForInstallation(
  platform: GitHubAdapter,
  auth: AuthCredentials
): Promise<void> {
  const expectedTasksInput = platform.getInput('expected-tasks');
  let expectedTasks;
  if (expectedTasksInput) {
    try {
      expectedTasks = JSON.parse(expectedTasksInput);
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      const wrappedError = new Error(`Failed to parse expected-tasks: ${errorMessage}`) as Error & {
        cause?: unknown;
      };
      wrappedError.cause = error;
      throw wrappedError;
    }
  }

  const result = await waitForInstallation(
    {
      publisherId: platform.getInput('publisher-id'),
      extensionId: platform.getInput('extension-id'),
      accounts: platform.getDelimitedInput('accounts', '\n', true),
      expectedTasks,
      rootFolder: platform.getInput('working-directory') || undefined,
      manifestFiles: platform.getDelimitedInput('manifest-file', '\n'),
      vsixFile: await resolveVsixFile(platform.getInput('vsix-file'), platform),
      timeoutMinutes: parseInt(platform.getInput('timeout-minutes') || '10'),
      pollingIntervalSeconds: parseInt(platform.getInput('polling-interval-seconds') || '30'),
    },
    auth,
    platform
  );

  if (!result.success) {
    throw new Error(`Verification failed - not all tasks are available`);
  }
}

// Run the action
void run();
