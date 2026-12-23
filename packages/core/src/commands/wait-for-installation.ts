import { WebApi, getPersonalAccessTokenHandler } from 'azure-devops-node-api';
import type { ITaskAgentApi } from 'azure-devops-node-api/TaskAgentApi.js';
import { TaskAgentApiBase } from 'azure-devops-node-api/TaskAgentApiBase.js';
import type { TaskDefinition } from 'azure-devops-node-api/interfaces/TaskAgentInterfaces.js';
import { cwd } from 'process';
import type { AuthCredentials } from '../auth.js';
import { resolveExtensionIdentity } from '../extension-identity.js';
import type { ExtensionManifest } from '../manifest-reader.js';
import { readManifest, resolveManifestPaths, resolveTaskManifestPaths } from '../manifest-utils.js';
import { normalizeAccountsToServiceUrls } from '../organization-utils.js';
import type { IPlatformAdapter } from '../platform.js';
import { classifyServiceError } from '../service-error.js';
import { VsixReader } from '../vsix-reader.js';

export interface ExpectedTask {
  name: string;
  id?: string; // Task UUID (enables per-task querying for all versions)
  versions: string[]; // Expected versions (major.minor.patch)
}

export interface WaitForInstallationOptions {
  publisherId?: string;
  extensionId?: string;
  accounts: string[]; // Target organization names or URLs
  expectedTasks?: ExpectedTask[]; // Tasks with expected versions
  rootFolder?: string; // Root folder for manifest discovery
  manifestFiles?: string[]; // Paths to extension manifests (vss-extension.json) to read task versions
  vsixFile?: string; // Path to VSIX file to read task versions from
  timeoutMinutes?: number; // Default: 10
  pollingIntervalSeconds?: number; // Default: 30
}

export interface InstalledTask {
  name: string;
  id: string;
  version: string;
  friendlyName: string;
  matchesExpected: boolean; // True if this version is one of the expected versions
}

export interface WaitForInstallationResult {
  success: boolean;
  accountResults: {
    accountUrl: string;
    available: boolean;
    installedTasks: InstalledTask[];
    missingTasks: string[]; // Task names that are completely missing
    missingVersions: string[]; // Task/version combinations that are missing (e.g., "TaskName@1.0.0")
    error?: string;
  }[];
  allTasksAvailable: boolean;
}

/**
 * Resolve expected tasks from various sources
 */
async function resolveExpectedTasks(
  options: WaitForInstallationOptions,
  platform: IPlatformAdapter
): Promise<ExpectedTask[]> {
  // If expectedTasks is provided directly, use it
  if (options.expectedTasks && options.expectedTasks.length > 0) {
    platform.debugExternalOutput(
      `Using ${options.expectedTasks.length} expected tasks from options`,
      { source: 'remote' }
    );
    return options.expectedTasks;
  }

  // If manifestFiles are provided, read task versions from all manifests
  if (options.manifestFiles && options.manifestFiles.length > 0) {
    platform.debugExternalOutput(
      `Reading task versions from ${options.manifestFiles.length} manifest file(s)`,
      { source: 'repository' }
    );
    const rootFolder = options.rootFolder || cwd();
    const manifestFiles = await resolveManifestPaths(rootFolder, options.manifestFiles, platform);

    if (manifestFiles.length === 0) {
      const patternsStr = options.manifestFiles.join(', ');
      platform.warningExternalOutput(
        `No manifest files found matching patterns [${patternsStr}] in '${rootFolder}'.`,
        { source: 'repository' }
      );
      if (!options.vsixFile) {
        throw new Error(
          `manifestFiles was provided but no files matched patterns [${patternsStr}] in '${rootFolder}'. ` +
            `Provide valid manifest file patterns, a vsixFile, or use expectedTasks directly.`
        );
      }
      // vsixFile is available as fallback; fall through to the vsixFile block below
    } else {
      try {
        const expectedByTask = new Map<string, { id?: string; versions: Set<string> }>();

        for (const manifestFile of manifestFiles) {
          try {
            const manifest = (await readManifest(manifestFile, platform)) as ExtensionManifest;
            const taskPaths = resolveTaskManifestPaths(manifest, manifestFile, platform);

            for (const taskPath of taskPaths) {
              try {
                const taskManifest = (await readManifest(taskPath, platform)) as any;
                if (taskManifest.name && taskManifest.version) {
                  const version = `${taskManifest.version.Major}.${taskManifest.version.Minor}.${taskManifest.version.Patch}`;
                  const existing = expectedByTask.get(taskManifest.name as string) ?? {
                    versions: new Set<string>(),
                  };
                  existing.versions.add(version);
                  if (taskManifest.id) {
                    existing.id = taskManifest.id as string;
                  }
                  expectedByTask.set(taskManifest.name as string, existing);
                  platform.debugExternalOutput(`Found task ${taskManifest.name} v${version}`, {
                    source: 'repository',
                  });
                }
              } catch (error: unknown) {
                const errorMessage = error instanceof Error ? error.message : String(error);
                platform.warningExternalOutput(
                  `Failed to read task manifest ${taskPath}: ${errorMessage}`,
                  { source: 'repository' }
                );
              }
            }
          } catch (error: unknown) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            platform.warningExternalOutput(
              `Failed to read manifest ${manifestFile}: ${errorMessage}`,
              { source: 'repository' }
            );
          }
        }

        const tasks: ExpectedTask[] = [...expectedByTask.entries()].map(
          ([name, { id, versions }]) => ({
            name,
            id,
            versions: [...versions],
          })
        );

        if (tasks.length > 0) {
          platform.debugExternalOutput(`Resolved ${tasks.length} task(s) from manifest file(s)`, {
            source: 'repository',
          });
          return tasks;
        }
      } catch (error: unknown) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        platform.warningExternalOutput(
          `Failed to resolve tasks from manifest files: ${errorMessage}`,
          { source: 'repository' }
        );
      }
    }
  }

  // If vsixFile is provided, read task versions from VSIX
  if (options.vsixFile) {
    try {
      platform.debugExternalOutput(`Reading task versions from VSIX: ${options.vsixFile}`, {
        source: 'repository',
      });
      const reader = await VsixReader.open(options.vsixFile);

      try {
        const tasksInfo = await reader.getTasksInfo();
        const tasks: ExpectedTask[] = tasksInfo.map((task) => ({
          name: task.name,
          id: task.id,
          versions: [task.version],
        }));

        platform.debugExternalOutput(`Resolved ${tasks.length} tasks from VSIX`, {
          source: 'repository',
        });
        return tasks;
      } finally {
        await reader.close();
      }
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      platform.warningExternalOutput(`Failed to read VSIX ${options.vsixFile}: ${errorMessage}`, {
        source: 'repository',
      });
    }
  }

  // No expected tasks specified
  return [];
}

/**
 * Verify that an extension's tasks are installed and available in Azure DevOps organizations.
 * Uses Azure DevOps REST API to poll for task availability.
 */
export async function waitForInstallation(
  options: WaitForInstallationOptions,
  auth: AuthCredentials,
  platform: IPlatformAdapter
): Promise<WaitForInstallationResult> {
  const identity = await resolveExtensionIdentity(
    { ...options, manifestGlobs: options.manifestFiles },
    platform,
    'wait-for-installation'
  );
  const accountUrls = normalizeAccountsToServiceUrls(options.accounts);

  const timeoutMs = (options.timeoutMinutes ?? 10) * 60_000;
  const pollingIntervalMs = (options.pollingIntervalSeconds ?? 30) * 1000;

  platform.debugExternalOutput(
    `Verifying installation of ${identity.publisherId}.${identity.extensionId} in ${accountUrls.length} account(s)`,
    { source: options.publisherId && options.extensionId ? 'remote' : 'repository' }
  );

  // Resolve expected tasks with versions
  const expectedTasks = await resolveExpectedTasks(options, platform);

  const accountResults: WaitForInstallationResult['accountResults'] = [];

  for (const accountUrl of accountUrls) {
    platform.debugExternalOutput(`Checking account: ${accountUrl}`, { source: 'remote' });
    platform.writeExternalOutput(
      `Polling for task availability (timeout: ${options.timeoutMinutes ?? 10} minutes, interval: ${options.pollingIntervalSeconds ?? 30} seconds)`,
      { source: 'remote' }
    );

    try {
      // Create Azure DevOps API connection
      if (!auth.token) {
        throw new Error('PAT token is required for waitForInstallation command');
      }

      const handler = getPersonalAccessTokenHandler(auth.token);
      // Suppress interactive login redirects and allow Microsoft account pass-through.
      const connection = new WebApi(accountUrl, handler, {
        headers: {
          'X-TFS-FedAuthRedirect': 'Suppress',
          'X-VSS-ForceMsaPassThrough': 'true',
        },
      });
      const taskAgentApi: ITaskAgentApi = await connection.getTaskAgentApi();

      // Poll until tasks appear or timeout
      const deadline = Date.now() + timeoutMs;
      let lastError: Error | undefined;
      let found = false;
      let finalInstalledTasks: InstalledTask[] = [];
      let finalMissingTasks: string[] = [];
      let finalMissingVersions: string[] = [];
      let pollCount = 0;

      // Track which versions are still pending per task entry (keyed by object reference so that
      // multi-version extensions with the same task name but different UUIDs are tracked separately)
      const pendingVersionsByTask = new Map<ExpectedTask, Set<string>>();
      for (const task of expectedTasks) {
        if (task.versions.length > 0) {
          pendingVersionsByTask.set(task, new Set(task.versions));
        }
      }

      // Track UUIDs discovered at runtime (keyed by object reference for the same reason)
      const discoveredUuids = new Map<ExpectedTask, string>();
      for (const task of expectedTasks) {
        if (task.id) {
          discoveredUuids.set(task, task.id);
        }
      }

      // Collect "higher version installed" warnings; keyed by TaskName@version, emitted once after polling ends
      const higherVersionWarnings = new Map<string, string>();

      while (Date.now() < deadline && !found) {
        pollCount++;
        const remainingMs = deadline - Date.now();
        const remainingMinutes = Math.ceil(remainingMs / 60_000);

        platform.writeExternalOutput(
          `Poll attempt ${pollCount} (${remainingMinutes} minute(s) remaining)`,
          { source: 'remote' }
        );

        try {
          const installedTasks: InstalledTask[] = [];
          const missingTasks: string[] = [];
          const missingVersions: string[] = [];

          if (expectedTasks.length > 0) {
            // Determine which tasks still need UUID discovery
            const tasksNeedingDiscovery = expectedTasks.filter((t) => !discoveredUuids.has(t));

            // Fetch the all-tasks payload (highest version per task, no allVersions)
            // only when at least one task UUID is still unknown
            let allTasksPayload: TaskDefinition[] | undefined;
            if (tasksNeedingDiscovery.length > 0) {
              platform.debugExternalOutput(
                `Querying all task definitions to discover UUIDs for: ${tasksNeedingDiscovery.map((t) => t.name).join(', ')}`,
                { source: options.expectedTasks?.length ? 'remote' : 'repository' }
              );
              allTasksPayload = (await taskAgentApi.getTaskDefinitions()) ?? [];
            }

            for (const expectedTask of expectedTasks) {
              const pendingVersions = pendingVersionsByTask.get(expectedTask);
              if (!pendingVersions || pendingVersions.size === 0) {
                continue; // already fully satisfied
              }

              // Resolve UUID — either already known or just discovered from the all-tasks payload
              let uuid = discoveredUuids.get(expectedTask);
              if (!uuid && allTasksPayload) {
                const found = allTasksPayload.find(
                  (t) => t.name?.toLowerCase() === expectedTask.name.toLowerCase() && t.id
                );
                if (found?.id) {
                  uuid = found.id;
                  discoveredUuids.set(expectedTask, uuid);
                  platform.debugExternalOutput(
                    `Discovered UUID ${uuid} for task ${expectedTask.name}`,
                    { source: 'remote' }
                  );
                }
              }

              if (!uuid) {
                // Task not found in the all-tasks payload yet — still waiting
                missingTasks.push(expectedTask.name);
                for (const ver of pendingVersions) {
                  missingVersions.push(`${expectedTask.name}@${ver}`);
                }
                continue;
              }

              // Query all versions for this specific task via UUID
              platform.debugExternalOutput(
                `Querying all versions for task ${expectedTask.name} (UUID: ${uuid})`,
                { source: 'remote' }
              );
              // The concrete TaskAgentApi class drops the allVersions param when forwarding to super,
              // so we call the base class prototype directly to pass allVersions=true.
              const taskVersionsRaw: TaskDefinition[] | null =
                await TaskAgentApiBase.prototype.getTaskDefinitions.call(
                  taskAgentApi,
                  uuid,
                  undefined,
                  undefined,
                  true
                );
              // API returns null when the task UUID is not (yet) found
              const taskVersions: TaskDefinition[] = taskVersionsRaw ?? [];

              for (const expectedVer of [...pendingVersions]) {
                const [expectedMajor, expectedMinor, expectedPatch] = expectedVer
                  .split('.')
                  .map(Number);

                const exactMatchTask = taskVersions.find(
                  (t) =>
                    t.version &&
                    t.version.major === expectedMajor &&
                    t.version.minor === expectedMinor &&
                    t.version.patch === expectedPatch
                );

                if (exactMatchTask) {
                  // Validate contributionIdentifier when present — it must start with
                  // "{publisherId}.{extensionId}." to confirm the task belongs to our extension.
                  const expectedContribPrefix = `${identity.publisherId}.${identity.extensionId}.`;
                  if (
                    exactMatchTask.contributionIdentifier &&
                    !exactMatchTask.contributionIdentifier
                      .toLowerCase()
                      .startsWith(expectedContribPrefix.toLowerCase())
                  ) {
                    platform.errorExternalOutput(
                      `Task ${expectedTask.name}@${expectedVer} version was found but its ` +
                        `contributionIdentifier '${exactMatchTask.contributionIdentifier}' does not match ` +
                        `expected extension '${expectedContribPrefix}*'. ` +
                        `This task belongs to a different extension.`,
                      { source: 'remote' }
                    );
                    missingVersions.push(`${expectedTask.name}@${expectedVer}`);
                    continue;
                  }

                  pendingVersions.delete(expectedVer);
                  platform.writeExternalOutput(
                    `✅ ${expectedTask.name}@${expectedVer} is now available`,
                    { source: 'remote' }
                  );
                  continue;
                }

                // Check if a higher minor/patch is already installed for the same major version line
                const higherInstalled = taskVersions
                  .filter((t) => t.version?.major === expectedMajor)
                  .some((t) => {
                    if (t.version.minor > expectedMinor) return true;
                    if (t.version.minor < expectedMinor) return false;
                    return t.version.patch > expectedPatch;
                  });

                if (higherInstalled) {
                  const highest = taskVersions
                    .filter((t) => t.version?.major === expectedMajor)
                    .sort((a, b) => {
                      if (a.version.minor !== b.version.minor)
                        return b.version.minor - a.version.minor;
                      return b.version.patch - a.version.patch;
                    })[0];
                  const highestVer = `${highest.version.major}.${highest.version.minor}.${highest.version.patch}`;
                  const warnKey = `${expectedTask.name}@${expectedVer}`;

                  // Record warning once; keep polling — the exact version may still appear
                  higherVersionWarnings.set(
                    warnKey,
                    `Task ${expectedTask.name}@${expectedVer} was not found, ` +
                      `but a higher version ${highestVer} is already installed. ` +
                      `The requested version is lower than what is currently installed.`
                  );
                }

                // Version not yet present — keep polling
                missingVersions.push(`${expectedTask.name}@${expectedVer}`);
                platform.debugExternalOutput(
                  `Version ${expectedVer} not yet available for task ${expectedTask.name}`,
                  { source: options.expectedTasks?.length ? 'remote' : 'repository' }
                );
              }

              // Record installed versions for reporting
              for (const installedTask of taskVersions) {
                if (!installedTask.name || !installedTask.id || !installedTask.version) continue;
                const installedVersion = `${installedTask.version.major}.${installedTask.version.minor}.${installedTask.version.patch}`;
                installedTasks.push({
                  name: installedTask.name,
                  id: installedTask.id,
                  version: installedVersion,
                  friendlyName: installedTask.friendlyName || installedTask.name,
                  matchesExpected: expectedTask.versions.includes(installedVersion),
                });
              }
            }

            if (missingTasks.length === 0 && missingVersions.length === 0) {
              found = true;
              finalInstalledTasks = installedTasks;
              finalMissingTasks = missingTasks;
              finalMissingVersions = missingVersions;

              const uniqueTasks = new Set(expectedTasks.map((t) => t.name));
              const totalExpectedVersions = expectedTasks.reduce(
                (sum, t) => sum + t.versions.length,
                0
              );
              platform.writeExternalOutput(
                `✓ All ${uniqueTasks.size} expected task(s) with ${totalExpectedVersions} version(s) found in ${accountUrl}`,
                { source: 'remote' }
              );
            } else if (missingTasks.length > 0) {
              platform.writeExternalOutput(
                `Missing ${missingTasks.length} task(s): ${missingTasks.join(', ')}`,
                { source: options.expectedTasks?.length ? 'remote' : 'repository' }
              );
            } else if (missingVersions.length > 0) {
              platform.writeExternalOutput(
                `Missing ${missingVersions.length} version(s): ${missingVersions.join(', ')}`,
                { source: options.expectedTasks?.length ? 'remote' : 'repository' }
              );
            }
          } else {
            // No expected tasks — query all and succeed on first non-empty response
            const taskDefinitions = (await taskAgentApi.getTaskDefinitions()) ?? [];
            for (const task of taskDefinitions) {
              if (task.name && task.id && task.version) {
                installedTasks.push({
                  name: task.name,
                  id: task.id,
                  version: `${task.version.major}.${task.version.minor}.${task.version.patch}`,
                  friendlyName: task.friendlyName || task.name,
                  matchesExpected: true,
                });
              }
            }

            if (installedTasks.length > 0) {
              found = true;
              finalInstalledTasks = installedTasks;
              finalMissingTasks = missingTasks;
              finalMissingVersions = missingVersions;
              platform.writeExternalOutput(
                `✓ Found ${installedTasks.length} task(s) from extension in ${accountUrl}`,
                { source: 'remote' }
              );
            }
          }

          if (!found && Date.now() < deadline) {
            // Wait before next poll
            platform.writeExternalOutput(
              `Waiting ${pollingIntervalMs / 1000}s before next poll...`,
              { source: 'remote' }
            );
            await new Promise((resolve) => setTimeout(resolve, pollingIntervalMs));
          }
        } catch (error: unknown) {
          lastError = error instanceof Error ? error : new Error(String(error));
          const fatalError = classifyServiceError(error);
          if (fatalError) {
            throw fatalError;
          }

          platform.debugExternalOutput(
            `Error polling for tasks: ${lastError.message}. Retrying...`,
            { source: 'remote' }
          );

          if (Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, pollingIntervalMs));
          }
        }
      }

      // Emit any higher-version warnings now that polling has finished
      for (const msg of higherVersionWarnings.values()) {
        platform.warningExternalOutput(msg, { source: 'remote' });
      }

      if (found) {
        accountResults.push({
          accountUrl,
          available: true,
          installedTasks: finalInstalledTasks,
          missingTasks: finalMissingTasks,
          missingVersions: finalMissingVersions,
        });
      } else {
        const errorMsg = lastError
          ? `Timeout waiting for tasks. Last error: ${lastError.message}`
          : `Timeout waiting for tasks after ${options.timeoutMinutes ?? 10} minutes`;

        platform.warningExternalOutput(errorMsg, { source: 'remote' });

        // Report only the versions that were never confirmed
        const allMissingVersions: string[] = [];
        for (const [task, pending] of pendingVersionsByTask) {
          for (const ver of pending) {
            allMissingVersions.push(`${task.name}@${ver}`);
          }
        }

        accountResults.push({
          accountUrl,
          available: false,
          installedTasks: [],
          missingTasks: [
            ...new Set(
              [...pendingVersionsByTask.entries()]
                .filter(([, pending]) => pending.size > 0)
                .map(([task]) => task.name)
            ),
          ],
          missingVersions: allMissingVersions,
          error: errorMsg,
        });
      }
    } catch (error: unknown) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      platform.errorExternalOutput(`Failed to verify installation in ${accountUrl}: ${errorMsg}`, {
        source: 'remote',
      });

      // Calculate all missing versions for expected tasks
      const allMissingVersions: string[] = [];
      for (const task of expectedTasks) {
        for (const ver of task.versions) {
          allMissingVersions.push(`${task.name}@${ver}`);
        }
      }

      accountResults.push({
        accountUrl,
        available: false,
        installedTasks: [],
        missingTasks: expectedTasks.map((t) => t.name),
        missingVersions: allMissingVersions,
        error: errorMsg,
      });
    }
  }

  const allTasksAvailable = accountResults.every(
    (r) => r.available && r.missingVersions.length === 0
  );

  // Log summary
  if (allTasksAvailable) {
    platform.writeExternalOutput(
      `✅ All tasks verified successfully across ${options.accounts.length} account(s)`,
      { source: 'remote' }
    );
  } else {
    const failedAccounts = accountResults.filter((r) => !r.available);
    const missingVersionAccounts = accountResults.filter(
      (r) => r.available && r.missingVersions.length > 0
    );

    if (failedAccounts.length > 0) {
      platform.warningExternalOutput(
        `❌ Failed to verify tasks in ${failedAccounts.length} account(s)`,
        { source: 'remote' }
      );
    }
    if (missingVersionAccounts.length > 0) {
      platform.warningExternalOutput(
        `⚠️ Missing versions found in ${missingVersionAccounts.length} account(s)`,
        { source: 'remote' }
      );
    }
  }

  return {
    success: allTasksAvailable,
    accountResults,
    allTasksAvailable,
  };
}
