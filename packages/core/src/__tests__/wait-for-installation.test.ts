import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import type { AuthCredentials } from '../auth.js';
import { MockPlatformAdapter } from './helpers/mock-platform.js';

const getTaskDefinitionsMock = jest.fn<() => Promise<any[]>>();
const getTaskAgentApiMock = jest.fn(async () => ({
  getTaskDefinitions: getTaskDefinitionsMock,
}));
const webApiCtorMock = jest.fn().mockImplementation(() => ({
  getTaskAgentApi: getTaskAgentApiMock,
}));
const getPersonalAccessTokenHandlerMock = jest.fn((token: string) => {
  void token;
  return { kind: 'pat-handler' };
});

// Separate mock for TaskAgentApiBase.prototype.getTaskDefinitions.
// The concrete TaskAgentApi class drops the allVersions param, so production code
// calls the base class prototype directly to pass allVersions=true.
const taskAgentApiBaseGetTaskDefinitionsMock = jest.fn<() => Promise<any[]>>();

const readManifestMock = jest.fn<() => Promise<any>>();
const resolveTaskManifestPathsMock = jest.fn<() => string[]>();
const resolveManifestPathsMock = jest.fn<() => Promise<string[]>>();

const vsixReaderCloseMock = jest.fn<() => Promise<void>>();
const vsixReaderGetTasksInfoMock =
  jest.fn<() => Promise<Array<{ name: string; version: string }>>>();
const vsixReaderGetMetadataMock =
  jest.fn<() => Promise<{ publisher: string; extensionId: string; version: string }>>();
const vsixReaderOpenMock = jest.fn<(path: string) => Promise<any>>();

jest.unstable_mockModule('azure-devops-node-api', () => ({
  WebApi: webApiCtorMock,
  getPersonalAccessTokenHandler: getPersonalAccessTokenHandlerMock,
}));

// Mock the base class so that TaskAgentApiBase.prototype.getTaskDefinitions.call(...)
// routes through our controllable mock instead of making real HTTP calls.
jest.unstable_mockModule('azure-devops-node-api/TaskAgentApiBase.js', () => ({
  TaskAgentApiBase: class {
    getTaskDefinitions(...args: any[]) {
      return taskAgentApiBaseGetTaskDefinitionsMock(...args);
    }
  },
}));

// Mock the base class so that TaskAgentApiBase.prototype.getTaskDefinitions.call(...)
// routes through our controllable mock instead of making real HTTP calls
jest.unstable_mockModule('azure-devops-node-api/TaskAgentApiBase.js', () => ({
  TaskAgentApiBase: class {
    getTaskDefinitions(...args: any[]) {
      return taskAgentApiBaseGetTaskDefinitionsMock(...args);
    }
  },
}));

jest.unstable_mockModule('../manifest-utils.js', () => ({
  readManifest: readManifestMock,
  resolveTaskManifestPaths: resolveTaskManifestPathsMock,
  resolveManifestPaths: resolveManifestPathsMock,
}));

jest.unstable_mockModule('../vsix-reader.js', () => ({
  VsixReader: {
    open: vsixReaderOpenMock,
  },
}));

let waitForInstallation: (typeof import('../commands/wait-for-installation.js'))['waitForInstallation'];

describe('waitForInstallation', () => {
  let platform: MockPlatformAdapter;
  let auth: AuthCredentials;

  beforeAll(async () => {
    ({ waitForInstallation } = await import('../commands/wait-for-installation.js'));
  });

  beforeEach(() => {
    jest.clearAllMocks();
    platform = new MockPlatformAdapter();
    auth = {
      authType: 'pat',
      serviceUrl: 'https://dev.azure.com/org1',
      token: 'test-token',
    };

    // By default the base-class mock delegates to the same mock as the concrete class.
    // This means tests that only configure getTaskDefinitionsMock automatically cover
    // both the UUID-discovery call (getTaskDefinitions()) and the allVersions call
    // (TaskAgentApiBase.prototype.getTaskDefinitions(..., true)).
    taskAgentApiBaseGetTaskDefinitionsMock.mockImplementation((...args: any[]) =>
      getTaskDefinitionsMock(...args)
    );

    // By default the base-class mock delegates to the same function as the concrete mock.
    // This means tests that only set up getTaskDefinitionsMock work for both the UUID
    // discovery call (getTaskDefinitions()) and the allVersions call
    // (TaskAgentApiBase.prototype.getTaskDefinitions(..., allVersions=true)).
    taskAgentApiBaseGetTaskDefinitionsMock.mockImplementation((...args: any[]) =>
      getTaskDefinitionsMock(...args)
    );

    vsixReaderOpenMock.mockResolvedValue({
      getTasksInfo: vsixReaderGetTasksInfoMock,
      getMetadata: vsixReaderGetMetadataMock,
      close: vsixReaderCloseMock,
    });
    vsixReaderGetMetadataMock.mockResolvedValue({
      publisher: 'vsix-publisher',
      extensionId: 'vsix-extension',
      version: '1.0.0',
    });
  });

  afterAll(() => {
    jest.restoreAllMocks();
  });

  it('returns success when all expected task versions are installed', async () => {
    getTaskDefinitionsMock.mockResolvedValue([
      {
        name: 'PublishExtension',
        id: 'task-id-1',
        version: { major: 6, minor: 0, patch: 0 },
        friendlyName: 'Publish Extension',
      },
    ]);

    const result = await waitForInstallation(
      {
        publisherId: 'pub',
        extensionId: 'ext',
        accounts: ['https://dev.azure.com/org1'],
        expectedTasks: [{ name: 'PublishExtension', versions: ['6.0.0'] }],
      },
      auth,
      platform
    );

    expect(result.success).toBe(true);
    expect(result.allTasksAvailable).toBe(true);
    expect(result.accountResults[0].available).toBe(true);
    expect(result.accountResults[0].missingTasks).toEqual([]);
    expect(result.accountResults[0].missingVersions).toEqual([]);
    expect(result.accountResults[0].installedTasks[0].matchesExpected).toBe(true);
    expect(getPersonalAccessTokenHandlerMock).toHaveBeenCalledWith('test-token');
    expect(webApiCtorMock).toHaveBeenCalled();
  });

  it('resolves expected tasks from manifestFiles and verifies versions', async () => {
    resolveManifestPathsMock.mockResolvedValue(['vss-extension.json']);
    readManifestMock
      .mockResolvedValueOnce({
        contributes: [{ type: 'ms.vss-distributed-task.task', properties: { name: 'Task1' } }],
      })
      .mockResolvedValueOnce({
        name: 'Task1',
        version: { Major: 1, Minor: 2, Patch: 3 },
      });
    resolveTaskManifestPathsMock.mockReturnValue(['tasks/task1/task.json']);

    getTaskDefinitionsMock.mockResolvedValue([
      {
        name: 'Task1',
        id: 'task-1',
        version: { major: 1, minor: 2, patch: 3 },
        friendlyName: 'Task 1',
      },
    ]);

    const result = await waitForInstallation(
      {
        publisherId: 'pub',
        extensionId: 'ext',
        accounts: ['https://dev.azure.com/org1'],
        manifestFiles: ['vss-extension.json'],
      },
      auth,
      platform
    );

    expect(result.success).toBe(true);
    expect(resolveTaskManifestPathsMock).toHaveBeenCalled();
    expect(readManifestMock).toHaveBeenCalledTimes(2);
  });

  it('resolves tasks across multiple manifest files and verifies all referenced task versions', async () => {
    resolveManifestPathsMock.mockResolvedValue(['vss-extension.a.json', 'vss-extension.b.json']);
    readManifestMock
      .mockResolvedValueOnce({
        contributes: [{ type: 'ms.vss-distributed-task.task', properties: { name: 'TaskA' } }],
      })
      .mockResolvedValueOnce({
        name: 'TaskA',
        version: { Major: 1, Minor: 0, Patch: 0 },
      })
      .mockResolvedValueOnce({
        contributes: [{ type: 'ms.vss-distributed-task.task', properties: { name: 'TaskB' } }],
      })
      .mockResolvedValueOnce({
        name: 'TaskB',
        version: { Major: 2, Minor: 1, Patch: 0 },
      });

    resolveTaskManifestPathsMock
      .mockReturnValueOnce(['tasks/taskA/task.json'])
      .mockReturnValueOnce(['tasks/taskB/task.json']);

    getTaskDefinitionsMock.mockResolvedValue([
      {
        name: 'TaskA',
        id: 'task-a',
        version: { major: 1, minor: 0, patch: 0 },
      },
      {
        name: 'TaskB',
        id: 'task-b',
        version: { major: 2, minor: 1, patch: 0 },
      },
    ]);

    const result = await waitForInstallation(
      {
        publisherId: 'pub',
        extensionId: 'ext',
        accounts: ['https://dev.azure.com/org1'],
        manifestFiles: ['vss-extension.a.json', 'vss-extension.b.json'],
      },
      auth,
      platform
    );

    expect(result.success).toBe(true);
    expect(resolveTaskManifestPathsMock).toHaveBeenCalledTimes(2);
    expect(readManifestMock).toHaveBeenCalledTimes(4);
  });

  it('resolves expected tasks from vsixFile and closes reader', async () => {
    vsixReaderGetTasksInfoMock.mockResolvedValue([{ name: 'TaskFromVsix', version: '2.1.0' }]);
    getTaskDefinitionsMock.mockResolvedValue([
      {
        name: 'TaskFromVsix',
        id: 'task-vsix',
        version: { major: 2, minor: 1, patch: 0 },
      },
    ]);

    const result = await waitForInstallation(
      {
        publisherId: 'pub',
        extensionId: 'ext',
        accounts: ['https://dev.azure.com/org1'],
        vsixFile: 'extension.vsix',
      },
      auth,
      platform
    );

    expect(result.success).toBe(true);
    expect(vsixReaderOpenMock).toHaveBeenCalledWith('extension.vsix');
    expect(vsixReaderCloseMock).toHaveBeenCalled();
  });

  it('falls back to VSIX metadata when publisherId is omitted', async () => {
    vsixReaderGetTasksInfoMock.mockResolvedValue([{ name: 'TaskFromVsix', version: '2.1.0' }]);
    getTaskDefinitionsMock.mockResolvedValue([
      {
        name: 'TaskFromVsix',
        id: 'task-vsix',
        version: { major: 2, minor: 1, patch: 0 },
      },
    ]);

    const result = await waitForInstallation(
      {
        extensionId: 'explicit-extension',
        accounts: ['https://dev.azure.com/org1'],
        vsixFile: 'extension.vsix',
      },
      auth,
      platform
    );

    expect(result.success).toBe(true);
    expect(
      platform.debugMessages.some((m) => m.includes('vsix-publisher.explicit-extension'))
    ).toBe(true);
  });

  it('falls back to VSIX metadata when extensionId is omitted', async () => {
    vsixReaderGetTasksInfoMock.mockResolvedValue([{ name: 'TaskFromVsix', version: '2.1.0' }]);
    getTaskDefinitionsMock.mockResolvedValue([
      {
        name: 'TaskFromVsix',
        id: 'task-vsix',
        version: { major: 2, minor: 1, patch: 0 },
      },
    ]);

    const result = await waitForInstallation(
      {
        publisherId: 'explicit-publisher',
        accounts: ['https://dev.azure.com/org1'],
        vsixFile: 'extension.vsix',
      },
      auth,
      platform
    );

    expect(result.success).toBe(true);
    expect(
      platform.debugMessages.some((m) => m.includes('explicit-publisher.vsix-extension'))
    ).toBe(true);
  });

  it('resolves both identity fields from a manifest when omitted', async () => {
    const rootFolder = await mkdtemp(join(tmpdir(), 'wait-install-identity-'));
    try {
      await writeFile(
        join(rootFolder, 'vss-extension.json'),
        JSON.stringify({
          publisher: 'manifest-publisher',
          id: 'manifest-extension',
          version: '1.0.0',
        })
      );
      getTaskDefinitionsMock.mockResolvedValue([
        { name: 'Task1', id: 'task-1', version: { major: 1, minor: 0, patch: 0 } },
      ]);

      const result = await waitForInstallation(
        {
          accounts: ['https://dev.azure.com/org1'],
          rootFolder,
          manifestFiles: ['vss-extension.json'],
          expectedTasks: [{ name: 'Task1', versions: ['1.0.0'] }],
        },
        auth,
        platform
      );

      expect(result.success).toBe(true);
      expect(platform.debugMessages).toContain(
        'Verifying installation of manifest-publisher.manifest-extension in 1 account(s)'
      );
    } finally {
      await rm(rootFolder, { recursive: true, force: true });
    }
  });

  it('fails when identity is missing and no vsixFile is provided', async () => {
    await expect(
      waitForInstallation(
        {
          accounts: ['https://dev.azure.com/org1'],
          expectedTasks: [{ name: 'Task1', versions: ['1.0.0'] }],
        },
        auth,
        platform
      )
    ).rejects.toThrow('publisherId and extensionId are required for wait-for-installation');
  });

  it('returns unavailable when token is missing', async () => {
    const result = await waitForInstallation(
      {
        publisherId: 'pub',
        extensionId: 'ext',
        accounts: ['https://dev.azure.com/org1'],
        expectedTasks: [{ name: 'Task1', versions: ['1.0.0'] }],
      },
      {
        authType: 'pat',
        serviceUrl: 'https://dev.azure.com/org1',
        token: '',
      },
      platform
    );

    expect(result.success).toBe(false);
    expect(result.accountResults[0].available).toBe(false);
    expect(result.accountResults[0].error).toContain('PAT token is required');
    expect(result.accountResults[0].missingVersions).toContain('Task1@1.0.0');
  });

  it('handles missing versions and timeout result', async () => {
    let now = 1000;
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => now);

    getTaskDefinitionsMock.mockImplementation(async () => {
      now = 70_000;
      return [
        {
          name: 'Task1',
          id: 'task-1',
          version: { major: 1, minor: 0, patch: 0 },
        },
      ];
    });

    const result = await waitForInstallation(
      {
        publisherId: 'pub',
        extensionId: 'ext',
        accounts: ['https://dev.azure.com/org1'],
        expectedTasks: [{ name: 'Task1', versions: ['1.2.0'] }],
        timeoutMinutes: 1,
        pollingIntervalSeconds: 0,
      },
      auth,
      platform
    );

    expect(result.success).toBe(false);
    expect(result.accountResults[0].available).toBe(false);
    expect(result.accountResults[0].missingVersions).toContain('Task1@1.2.0');

    nowSpy.mockRestore();
  });

  it.each(['no tasks', 'undiscovered task', 'missing version', 'transient error'])(
    'waits before retrying after %s',
    async (scenario) => {
      jest.useFakeTimers();
      try {
        const installedTask = {
          name: 'Task1',
          id: 'task-1',
          version: { major: 1, minor: 0, patch: 0 },
        };
        getTaskDefinitionsMock.mockResolvedValue([installedTask]);
        const expectedTasks =
          scenario === 'no tasks'
            ? undefined
            : [
                {
                  name: 'Task1',
                  versions: ['1.0.0'],
                  ...(scenario === 'missing version' && { id: 'task-1' }),
                },
              ];
        const firstPoll =
          scenario === 'missing version'
            ? taskAgentApiBaseGetTaskDefinitionsMock
            : getTaskDefinitionsMock;
        if (scenario === 'transient error') {
          firstPoll.mockRejectedValueOnce(new Error('Temporary failure'));
        } else {
          firstPoll.mockResolvedValueOnce([]);
        }

        const resultPromise = waitForInstallation(
          {
            publisherId: 'pub',
            extensionId: 'ext',
            accounts: ['https://dev.azure.com/org1'],
            expectedTasks,
            timeoutMinutes: 1,
            pollingIntervalSeconds: 2,
          },
          auth,
          platform
        );

        await jest.advanceTimersByTimeAsync(0);
        expect(firstPoll).toHaveBeenCalledTimes(1);
        await jest.advanceTimersByTimeAsync(1999);
        expect(firstPoll).toHaveBeenCalledTimes(1);
        await jest.advanceTimersByTimeAsync(1);
        expect((await resultPromise).success).toBe(true);
        expect(firstPoll).toHaveBeenCalledTimes(
          scenario === 'undiscovered task' || scenario === 'transient error' ? 3 : 2
        );
      } finally {
        jest.useRealTimers();
      }
    }
  );

  it('returns success with discovered tasks when no expected tasks are provided', async () => {
    getTaskDefinitionsMock.mockResolvedValue([
      {
        name: 'DiscoveredTask',
        id: 'task-id-discovered',
        version: { major: 3, minor: 4, patch: 5 },
        friendlyName: 'Discovered Task',
      },
    ]);

    const result = await waitForInstallation(
      {
        publisherId: 'pub',
        extensionId: 'ext',
        accounts: ['https://dev.azure.com/org1'],
      },
      auth,
      platform
    );

    expect(result.success).toBe(true);
    expect(result.accountResults[0].available).toBe(true);
    expect(result.accountResults[0].installedTasks).toHaveLength(1);
    expect(result.accountResults[0].installedTasks[0].matchesExpected).toBe(true);
    expect(result.accountResults[0].missingTasks).toEqual([]);
    expect(result.accountResults[0].missingVersions).toEqual([]);
  });

  it('includes last polling error in timeout message', async () => {
    let now = 0;
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => now);

    getTaskDefinitionsMock.mockImplementation(async () => {
      now = 120_000;
      throw new Error('Task API temporarily unavailable');
    });

    const result = await waitForInstallation(
      {
        publisherId: 'pub',
        extensionId: 'ext',
        accounts: ['https://dev.azure.com/org1'],
        expectedTasks: [{ name: 'Task1', versions: ['1.0.0'] }],
        timeoutMinutes: 1,
        pollingIntervalSeconds: 0,
      },
      auth,
      platform
    );

    expect(result.success).toBe(false);
    expect(result.accountResults[0].available).toBe(false);
    expect(result.accountResults[0].error).toContain(
      'Last error: Task API temporarily unavailable'
    );

    nowSpy.mockRestore();
  });

  it('fails fast on terminal task API authentication errors', async () => {
    getTaskDefinitionsMock.mockRejectedValue({
      statusCode: 401,
      message: 'Unauthorized',
    });

    const result = await waitForInstallation(
      {
        publisherId: 'pub',
        extensionId: 'ext',
        accounts: ['https://dev.azure.com/org1'],
        expectedTasks: [{ name: 'Task1', versions: ['1.0.0'] }],
        timeoutMinutes: 1,
        pollingIntervalSeconds: 0,
      },
      auth,
      platform
    );

    expect(result.success).toBe(false);
    expect(result.accountResults[0].available).toBe(false);
    expect(result.accountResults[0].error).toContain('401 Unauthorized');
    expect(result.accountResults[0].error).not.toContain('Timeout waiting for tasks');
    expect(getTaskDefinitionsMock).toHaveBeenCalledTimes(1);
  });

  it('falls back when individual task manifest read fails', async () => {
    resolveManifestPathsMock.mockResolvedValue(['vss-extension.json']);
    readManifestMock
      .mockResolvedValueOnce({
        contributes: [{ type: 'ms.vss-distributed-task.task', properties: { name: 'Task1' } }],
      })
      .mockRejectedValueOnce(new Error('task manifest unreadable'));
    resolveTaskManifestPathsMock.mockReturnValue(['tasks/task1/task.json']);

    getTaskDefinitionsMock.mockResolvedValue([
      {
        name: 'TaskFromServer',
        id: 'task-server',
        version: { major: 1, minor: 0, patch: 0 },
      },
    ]);

    const result = await waitForInstallation(
      {
        publisherId: 'pub',
        extensionId: 'ext',
        accounts: ['https://dev.azure.com/org1'],
        manifestFiles: ['vss-extension.json'],
      },
      auth,
      platform
    );

    expect(result.success).toBe(true);
    expect(platform.warningMessages.some((m) => m.includes('Failed to read task manifest'))).toBe(
      true
    );
  });

  it('throws when manifestFiles patterns resolve to empty list and no vsixFile is available', async () => {
    resolveManifestPathsMock.mockResolvedValue([]);

    await expect(
      waitForInstallation(
        {
          publisherId: 'pub',
          extensionId: 'ext',
          accounts: ['https://dev.azure.com/org1'],
          manifestFiles: ['no-match-*.json'],
          rootFolder: '/some/root',
        },
        auth,
        platform
      )
    ).rejects.toThrow("no files matched patterns [no-match-*.json] in '/some/root'");

    expect(platform.warningMessages.some((m) => m.includes('no-match-*.json'))).toBe(true);
    expect(platform.warningMessages.some((m) => m.includes('/some/root'))).toBe(true);
  });

  it('warns and falls through to vsixFile when manifestFiles patterns resolve to empty list', async () => {
    resolveManifestPathsMock.mockResolvedValue([]);
    vsixReaderGetTasksInfoMock.mockResolvedValue([{ name: 'TaskFromVsix', version: '1.0.0' }]);
    getTaskDefinitionsMock.mockResolvedValue([
      {
        name: 'TaskFromVsix',
        id: 'task-vsix',
        version: { major: 1, minor: 0, patch: 0 },
      },
    ]);

    const result = await waitForInstallation(
      {
        publisherId: 'pub',
        extensionId: 'ext',
        accounts: ['https://dev.azure.com/org1'],
        manifestFiles: ['no-match-*.json'],
        vsixFile: 'extension.vsix',
      },
      auth,
      platform
    );

    expect(result.success).toBe(true);
    expect(platform.warningMessages.some((m) => m.includes('no-match-*.json'))).toBe(true);
    expect(vsixReaderOpenMock).toHaveBeenCalledWith('extension.vsix');
  });

  it('does not require auth.serviceUrl and uses account URLs instead', async () => {
    getTaskDefinitionsMock.mockResolvedValue([
      {
        name: 'Task1',
        id: 'task-1',
        version: { major: 1, minor: 0, patch: 0 },
      },
    ]);

    const result = await waitForInstallation(
      {
        publisherId: 'pub',
        extensionId: 'ext',
        accounts: ['https://dev.azure.com/org1'],
        expectedTasks: [{ name: 'Task1', versions: ['1.0.0'] }],
      },
      {
        authType: 'pat',
        serviceUrl: 'https://marketplace.visualstudio.com',
        token: 'test-token',
      },
      platform
    );

    expect(result.success).toBe(true);
    expect(webApiCtorMock).toHaveBeenCalledWith(
      'https://dev.azure.com/org1',
      expect.anything(),
      expect.objectContaining({
        headers: {
          'X-TFS-FedAuthRedirect': 'Suppress',
          'X-VSS-ForceMsaPassThrough': 'true',
        },
      })
    );
  });

  it('allows Azure DevOps Server account URLs in accounts list', async () => {
    getTaskDefinitionsMock.mockResolvedValue([
      {
        name: 'Task1',
        id: 'task-1',
        version: { major: 1, minor: 0, patch: 0 },
      },
    ]);

    const result = await waitForInstallation(
      {
        publisherId: 'pub',
        extensionId: 'ext',
        accounts: ['https://myserver.local/tfs/DefaultCollection'],
        expectedTasks: [{ name: 'Task1', versions: ['1.0.0'] }],
      },
      {
        authType: 'pat',
        serviceUrl: 'https://marketplace.visualstudio.com',
        token: 'test-token',
      },
      platform
    );

    expect(result.success).toBe(true);
  });

  it('expands plain organization names to dev.azure.com URLs', async () => {
    getTaskDefinitionsMock.mockResolvedValue([
      {
        name: 'Task1',
        id: 'task-1',
        version: { major: 1, minor: 0, patch: 0 },
      },
    ]);

    const result = await waitForInstallation(
      {
        publisherId: 'pub',
        extensionId: 'ext',
        accounts: ['org1'],
        expectedTasks: [{ name: 'Task1', versions: ['1.0.0'] }],
      },
      {
        authType: 'pat',
        serviceUrl: 'https://marketplace.visualstudio.com',
        token: 'test-token',
      },
      platform
    );

    expect(result.success).toBe(true);
    expect(webApiCtorMock).toHaveBeenCalledWith(
      'https://dev.azure.com/org1',
      expect.anything(),
      expect.objectContaining({
        headers: {
          'X-TFS-FedAuthRedirect': 'Suppress',
          'X-VSS-ForceMsaPassThrough': 'true',
        },
      })
    );
  });

  it('emits higher-version warning once after polling ends, not per poll', async () => {
    let now = 0;
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => now);

    // UUID is pre-known — the all-tasks endpoint is never called (no discovery needed).
    // Only the base-class allVersions call is made each poll.
    let baseCallCount = 0;
    taskAgentApiBaseGetTaskDefinitionsMock.mockImplementation(async () => {
      baseCallCount++;
      if (baseCallCount >= 2) {
        now = 120_000; // trigger timeout on second call
      }
      return [
        {
          name: 'MyTask',
          id: 'task-1',
          version: { major: 1, minor: 5, patch: 0 },
          friendlyName: 'My Task',
        },
      ];
    });

    const result = await waitForInstallation(
      {
        publisherId: 'pub',
        extensionId: 'ext',
        accounts: ['https://dev.azure.com/org1'],
        expectedTasks: [{ name: 'MyTask', id: 'task-1', versions: ['1.2.0'] }],
        timeoutMinutes: 1,
        pollingIntervalSeconds: 0,
      },
      auth,
      platform
    );

    expect(result.success).toBe(false);

    // Warning should mention the higher installed version and be emitted exactly once
    const higherVersionWarnings = platform.warningMessages.filter(
      (m) => m.includes('MyTask@1.2.0') && m.includes('1.5.0')
    );
    expect(higherVersionWarnings).toHaveLength(1);

    // All-tasks endpoint not called — UUID was pre-known
    expect(getTaskDefinitionsMock).not.toHaveBeenCalled();

    nowSpy.mockRestore();
  });

  it('emits higher-version warning via UUID re-query path and only once', async () => {
    let now = 0;
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => now);

    let baseCallCount = 0;
    taskAgentApiBaseGetTaskDefinitionsMock.mockImplementation(async () => {
      baseCallCount++;
      if (baseCallCount >= 2) {
        now = 120_000; // trigger timeout on second call
      }
      return [
        {
          name: 'MyTask',
          id: 'task-uuid-1',
          version: { major: 2, minor: 3, patch: 0 },
          friendlyName: 'My Task',
        },
      ];
    });

    const result = await waitForInstallation(
      {
        publisherId: 'pub',
        extensionId: 'ext',
        accounts: ['https://dev.azure.com/org1'],
        expectedTasks: [{ name: 'MyTask', id: 'task-uuid-1', versions: ['2.1.0'] }],
        timeoutMinutes: 1,
        pollingIntervalSeconds: 0,
      },
      auth,
      platform
    );

    expect(result.success).toBe(false);

    const higherVersionWarnings = platform.warningMessages.filter(
      (m) => m.includes('MyTask@2.1.0') && m.includes('2.3.0')
    );
    expect(higherVersionWarnings).toHaveLength(1);

    // All-tasks endpoint not called — UUID was pre-known
    expect(getTaskDefinitionsMock).not.toHaveBeenCalled();

    nowSpy.mockRestore();
  });

  it('errors when version is found but contributionIdentifier belongs to a different extension', async () => {
    let now = 0;
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => now);

    taskAgentApiBaseGetTaskDefinitionsMock.mockImplementation(async () => {
      now = 120_000; // expire after first poll
      return [
        {
          name: 'MyTask',
          id: 'task-uuid-1',
          version: { major: 1, minor: 0, patch: 0 },
          friendlyName: 'My Task',
          // contributionIdentifier points to a different publisher/extension
          contributionIdentifier: 'other-publisher.other-extension.some-task',
          contributionVersion: '1.0.0',
        },
      ];
    });

    const result = await waitForInstallation(
      {
        publisherId: 'pub',
        extensionId: 'ext',
        accounts: ['https://dev.azure.com/org1'],
        expectedTasks: [{ name: 'MyTask', id: 'task-uuid-1', versions: ['1.0.0'] }],
        timeoutMinutes: 1,
        pollingIntervalSeconds: 0,
      },
      auth,
      platform
    );

    expect(result.success).toBe(false);
    expect(result.accountResults[0].missingVersions).toContain('MyTask@1.0.0');
    expect(platform.errorMessages.some((m) => m.includes('other-publisher.other-extension'))).toBe(
      true
    );
    expect(platform.errorMessages.some((m) => m.includes('pub.ext.'))).toBe(true);

    nowSpy.mockRestore();
  });

  it('accepts version when contributionIdentifier matches expected extension', async () => {
    taskAgentApiBaseGetTaskDefinitionsMock.mockResolvedValue([
      {
        name: 'MyTask',
        id: 'task-uuid-1',
        version: { major: 1, minor: 0, patch: 0 },
        friendlyName: 'My Task',
        contributionIdentifier: 'pub.ext.some-task-contribution',
        contributionVersion: '1.0.0',
      },
    ]);

    const result = await waitForInstallation(
      {
        publisherId: 'pub',
        extensionId: 'ext',
        accounts: ['https://dev.azure.com/org1'],
        expectedTasks: [{ name: 'MyTask', id: 'task-uuid-1', versions: ['1.0.0'] }],
        timeoutMinutes: 1,
        pollingIntervalSeconds: 0,
      },
      auth,
      platform
    );

    expect(result.success).toBe(true);
    expect(platform.infoMessages.some((m) => m.includes('✅ MyTask@1.0.0'))).toBe(true);
  });

  it('accepts version when contributionIdentifier is absent', async () => {
    taskAgentApiBaseGetTaskDefinitionsMock.mockResolvedValue([
      {
        name: 'MyTask',
        id: 'task-uuid-1',
        version: { major: 1, minor: 0, patch: 0 },
        friendlyName: 'My Task',
        // no contributionIdentifier — older tasks may not have this field
      },
    ]);

    const result = await waitForInstallation(
      {
        publisherId: 'pub',
        extensionId: 'ext',
        accounts: ['https://dev.azure.com/org1'],
        expectedTasks: [{ name: 'MyTask', id: 'task-uuid-1', versions: ['1.0.0'] }],
        timeoutMinutes: 1,
        pollingIntervalSeconds: 0,
      },
      auth,
      platform
    );

    expect(result.success).toBe(true);
    expect(platform.errorMessages).toHaveLength(0);
  });

  it('tracks both versions independently when two tasks share the same name and UUID', async () => {
    // Real-world case: an extension ships two major versions of the same task
    // (e.g. MsBuildHelperTask v0 and v1). Both entries have the same name and
    // same UUID. The old Map<string, ...> implementation keyed by name caused
    // the second entry to silently overwrite the first, so one version was never
    // checked and the function returned success prematurely.
    let now = 0;
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => now);

    taskAgentApiBaseGetTaskDefinitionsMock.mockImplementation(async () => {
      now = 120_000; // expire after first poll
      return [
        {
          name: 'MsBuildHelperTask',
          id: 'shared-uuid',
          version: { major: 1, minor: 5, patch: 10 },
          friendlyName: 'MSBuild Helper Task',
        },
        // v0 is NOT returned — simulates it not yet being installed
      ];
    });

    const result = await waitForInstallation(
      {
        publisherId: 'pub',
        extensionId: 'ext',
        accounts: ['https://dev.azure.com/org1'],
        expectedTasks: [
          { name: 'MsBuildHelperTask', id: 'shared-uuid', versions: ['0.5.10'] },
          { name: 'MsBuildHelperTask', id: 'shared-uuid', versions: ['1.5.10'] },
        ],
        timeoutMinutes: 1,
        pollingIntervalSeconds: 0,
      },
      auth,
      platform
    );

    // v1.5.10 is found but v0.5.10 is not — should NOT be success
    expect(result.success).toBe(false);
    expect(result.accountResults[0].missingVersions).toContain('MsBuildHelperTask@0.5.10');
    expect(result.accountResults[0].missingVersions).not.toContain('MsBuildHelperTask@1.5.10');

    nowSpy.mockRestore();
  });

  it('succeeds when both versions of a same-name same-UUID task are installed', async () => {
    // Counterpart to the regression test above: both versions are present.
    taskAgentApiBaseGetTaskDefinitionsMock.mockResolvedValue([
      {
        name: 'MsBuildHelperTask',
        id: 'shared-uuid',
        version: { major: 0, minor: 5, patch: 10 },
        friendlyName: 'MSBuild Helper Task',
      },
      {
        name: 'MsBuildHelperTask',
        id: 'shared-uuid',
        version: { major: 1, minor: 5, patch: 10 },
        friendlyName: 'MSBuild Helper Task',
      },
    ]);

    const result = await waitForInstallation(
      {
        publisherId: 'pub',
        extensionId: 'ext',
        accounts: ['https://dev.azure.com/org1'],
        expectedTasks: [
          { name: 'MsBuildHelperTask', id: 'shared-uuid', versions: ['0.5.10'] },
          { name: 'MsBuildHelperTask', id: 'shared-uuid', versions: ['1.5.10'] },
        ],
        timeoutMinutes: 1,
        pollingIntervalSeconds: 0,
      },
      auth,
      platform
    );

    expect(result.success).toBe(true);
    expect(result.accountResults[0].missingVersions).toEqual([]);
    expect(platform.infoMessages.some((m) => m.includes('✅ MsBuildHelperTask@0.5.10'))).toBe(true);
    expect(platform.infoMessages.some((m) => m.includes('✅ MsBuildHelperTask@1.5.10'))).toBe(true);
  });
});
