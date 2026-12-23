import { TaskResult } from '@extension-tasks/core';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Writable } from 'stream';
import { GitHubAdapter } from '../github-adapter.js';

function restoreEnvVar(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];
    return;
  }

  process.env[name] = value;
}

describe('GitHubAdapter', () => {
  let adapter: GitHubAdapter;
  let originalInputName: string | undefined;
  let originalInputItems: string | undefined;
  let originalInputBypassValidation: string | undefined;
  let originalToken: string | undefined;
  let originalExitCode: string | number | undefined;
  let originalActionsStepDebug: string | undefined;
  let originalActionsRunnerDebug: string | undefined;
  let originalRunnerDebug: string | undefined;

  beforeEach(() => {
    adapter = new GitHubAdapter();
    originalInputName = process.env.INPUT_NAME;
    originalInputItems = process.env.INPUT_ITEMS;
    originalInputBypassValidation = process.env['INPUT_BYPASS-VALIDATION'];
    originalToken = process.env.TOKEN;
    originalExitCode = process.exitCode;
    originalActionsStepDebug = process.env.ACTIONS_STEP_DEBUG;
    originalActionsRunnerDebug = process.env.ACTIONS_RUNNER_DEBUG;
    originalRunnerDebug = process.env.RUNNER_DEBUG;
  });

  afterEach(() => {
    restoreEnvVar('INPUT_NAME', originalInputName);
    restoreEnvVar('INPUT_ITEMS', originalInputItems);
    restoreEnvVar('INPUT_BYPASS-VALIDATION', originalInputBypassValidation);
    restoreEnvVar('TOKEN', originalToken);
    process.exitCode = typeof originalExitCode === 'number' ? originalExitCode : undefined;
    restoreEnvVar('ACTIONS_STEP_DEBUG', originalActionsStepDebug);
    restoreEnvVar('ACTIONS_RUNNER_DEBUG', originalActionsRunnerDebug);
    restoreEnvVar('RUNNER_DEBUG', originalRunnerDebug);
  });

  it('detects debug mode from GitHub debug environment variables', () => {
    process.env.RUNNER_DEBUG = '0';

    process.env.ACTIONS_STEP_DEBUG = 'true';
    process.env.ACTIONS_RUNNER_DEBUG = 'false';
    expect(adapter.isDebugEnabled()).toBe(true);

    process.env.ACTIONS_STEP_DEBUG = 'false';
    process.env.ACTIONS_RUNNER_DEBUG = 'true';
    expect(adapter.isDebugEnabled()).toBe(false);

    process.env.ACTIONS_STEP_DEBUG = 'false';
    process.env.ACTIONS_RUNNER_DEBUG = 'false';
    expect(adapter.isDebugEnabled()).toBe(false);
  });

  it('reads string input values', () => {
    process.env.INPUT_NAME = '  abc  ';

    const result = adapter.getInput('name', true);

    expect(result).toBe('abc');
  });

  describe.each(['remote', 'repository', 'childProcess'] as const)(
    'external source %s',
    (source) => {
      it.each([
        ['writeExternalOutput', 'info'],
        ['debugExternalOutput', 'debug'],
        ['warningExternalOutput', 'warning'],
        ['errorExternalOutput', 'error'],
      ] as const)('preserves existing Actions logging through %s', (externalMethod, method) => {
        let output = '';
        const spy = jest.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
          output += String(chunk);
          return true;
        });
        const message = 'version 1.2.3\n::error::external value ##vso[task.complete]';

        try {
          adapter[method](message);
          const expectedOutput = output;
          output = '';

          adapter[externalMethod](message, { source });

          expect(output).toBe(expectedOutput);
          expect(output).toContain('version 1.2.3');
          expect(output).toContain('##vso[task.complete]');
        } finally {
          spy.mockRestore();
        }
      });
    }
  );

  it('rejects unsafe Windows batch arguments before launching the command', async () => {
    if (process.platform !== 'win32') return;
    await expect(adapter.exec('npm.cmd', ['%PATH%'])).rejects.toThrow('unsafe shell characters');
  });

  it('validates extensionless commands after resolving them on PATH', async () => {
    if (process.platform !== 'win32') return;
    const dir = await fs.mkdtemp(join(tmpdir(), 'github-resolve-'));
    const marker = join(dir, 'executed.txt');
    const originalPath = process.env.PATH;
    try {
      await fs.writeFile(join(dir, 'test-resolved.cmd'), `@echo executed > "${marker}"`);
      process.env.PATH = `${dir};${originalPath ?? ''}`;
      await expect(adapter.exec('test-resolved', ['%PATH%'])).rejects.toThrow(
        'unsafe shell characters'
      );
      await expect(fs.access(marker)).rejects.toThrow();
      expect(await adapter.exec('test-resolved', ['safe'], { silent: true })).toBe(0);
      expect(await fs.readFile(marker, 'utf8')).toContain('executed');
    } finally {
      restoreEnvVar('PATH', originalPath);
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('resolves relative commands against the execution working directory', async () => {
    if (process.platform !== 'win32') return;
    const dir = await fs.mkdtemp(join(tmpdir(), 'github-cwd-'));
    const marker = join(dir, 'executed.txt');
    try {
      await fs.mkdir(join(dir, 'tools'));
      await fs.writeFile(join(dir, 'tools', 'test-cwd.cmd'), `@echo executed > "${marker}"`);
      await expect(adapter.exec('.\\tools\\test-cwd', ['%PATH%'], { cwd: dir })).rejects.toThrow(
        'unsafe shell characters'
      );
      expect(await adapter.exec('.\\tools\\test-cwd', ['safe'], { cwd: dir, silent: true })).toBe(
        0
      );
      expect(await fs.readFile(marker, 'utf8')).toContain('executed');
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('passes quoted Windows batch arguments without changing them', async () => {
    if (process.platform !== 'win32') return;
    const dir = await fs.mkdtemp(join(tmpdir(), 'github-cmd-'));
    const script = join(dir, 'args.cmd');
    let output = '';
    const outStream = new Writable({
      write(chunk, _encoding, callback) {
        output += chunk.toString();
        callback();
      },
    });
    try {
      await fs.writeFile(
        script,
        `@"${process.execPath}" -e "process.stdout.write(JSON.stringify(process.argv.slice(1)))" %*`
      );
      const args = ['path (x86)', '^0.17', 'name & other'];
      expect(await adapter.exec(script, args, { silent: true, outStream })).toBe(0);
      expect(JSON.parse(output)).toEqual(args);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('returns false for optional boolean input when not set', () => {
    delete process.env['INPUT_BYPASS-VALIDATION'];

    const result = adapter.getBoolInput('bypass-validation', false);

    expect(result).toBe(false);
  });

  it('returns false for optional boolean input when empty string is provided', () => {
    process.env['INPUT_BYPASS-VALIDATION'] = '';

    const result = adapter.getBoolInput('bypass-validation', false);

    expect(result).toBe(false);
  });

  it('throws for invalid boolean input values', () => {
    process.env['INPUT_BYPASS-VALIDATION'] = 'not-a-bool';

    expect(() => adapter.getBoolInput('bypass-validation', false)).toThrow(
      /Core Schema|boolean input list/
    );
  });

  it('throws when required boolean input is undefined', () => {
    delete process.env['INPUT_BYPASS-VALIDATION'];

    expect(() => adapter.getBoolInput('bypass-validation', true)).toThrow(
      /Input required and not supplied/
    );
  });

  it('throws when required boolean input is empty', () => {
    process.env['INPUT_BYPASS-VALIDATION'] = '';

    expect(() => adapter.getBoolInput('bypass-validation', true)).toThrow(
      /Input required and not supplied/
    );
  });

  it('parses delimited input values', () => {
    process.env.INPUT_ITEMS = 'a, b, c';

    const result = adapter.getDelimitedInput('items', ',', true);

    expect(result).toEqual(['a', 'b', 'c']);
  });

  it('exports non-output variables to environment', () => {
    adapter.setVariable('TOKEN', 'value', false, false);

    expect(process.env.TOKEN).toBe('value');
  });

  it('sets failed result via process exit code', () => {
    adapter.setResult(TaskResult.Failed, 'failed');

    expect(process.exitCode).toBe(1);
  });

  it('sets succeeded and warning results without throwing', () => {
    expect(() => adapter.setResult(TaskResult.Succeeded, 'ok')).not.toThrow();
    expect(() => adapter.setResult(TaskResult.Warning, 'warn')).not.toThrow();
  });

  it('returns empty delimited input when not set', () => {
    delete process.env.INPUT_ITEMS;
    expect(adapter.getDelimitedInput('items', ',', false)).toEqual([]);
  });

  it('handles setVariable secret and output modes', () => {
    adapter.setVariable('SECRET_VAR', 'secret', true, false);
    adapter.setVariable('OUTPUT_VAR', 'output', false, true);

    expect(process.env.SECRET_VAR).toBe('secret');
  });

  it('findMatch returns matching files for glob patterns', async () => {
    const baseDir = await fs.mkdtemp(join(tmpdir(), 'github-adapter-findmatch-'));
    const nestedDir = join(baseDir, 'nested');
    const tsFile = join(nestedDir, 'sample.ts');
    const txtFile = join(nestedDir, 'sample.txt');

    await fs.mkdir(nestedDir, { recursive: true });
    await fs.writeFile(tsFile, 'export const sample = 1;', 'utf-8');
    await fs.writeFile(txtFile, 'sample', 'utf-8');

    const result = await adapter.findMatch(baseDir, ['**/*.ts']);

    expect(result).toContain(tsFile);
    expect(result).not.toContain(txtFile);

    await fs.rm(baseDir, { recursive: true, force: true });
  });

  it('handles filesystem read/write/mkdir/rm and existence', async () => {
    const baseDir = await fs.mkdtemp(join(tmpdir(), 'github-adapter-'));
    const nestedDir = join(baseDir, 'nested');
    const filePath = join(nestedDir, 'file.txt');

    await adapter.mkdirP(nestedDir);
    await adapter.writeFile(filePath, 'hello');

    expect(await adapter.fileExists(filePath)).toBe(true);
    expect(await adapter.readFile(filePath)).toBe('hello');

    await adapter.rmRF(baseDir);
    expect(await adapter.fileExists(filePath)).toBe(false);
  });

  it('reads env variables and temp directory fallback', () => {
    process.env.TEST_GH_VAR = 'x';
    const originalRunnerTemp = process.env.RUNNER_TEMP;
    delete process.env.RUNNER_TEMP;

    expect(adapter.getVariable('TEST_GH_VAR')).toBe('x');
    expect(adapter.getTempDir()).toBeTruthy();

    process.env.RUNNER_TEMP = originalRunnerTemp;
    delete process.env.TEST_GH_VAR;
  });

  it('returns undefined for missing cached tool', () => {
    process.env.RUNNER_TOOL_CACHE = tmpdir();
    expect(adapter.findCachedTool('definitely-missing-tool', '0.0.0')).toBeUndefined();
    delete process.env.RUNNER_TOOL_CACHE;
  });

  it('resolves existing tools through which', async () => {
    const result = await adapter.which('node', true);

    expect(result).toBeTruthy();
  });

  it('exec writes stdout to outStream and returns code', async () => {
    let captured = '';
    const outStream = new Writable({
      write(chunk, _encoding, callback) {
        captured += chunk.toString();
        callback();
      },
    });

    const code = await adapter.exec(process.execPath, ['-e', "process.stdout.write('ok')"], {
      outStream: outStream as unknown as NodeJS.WritableStream,
    });

    expect(code).toBe(0);
    expect(captured).toContain('ok');
  });

  it('exec throws when failOnStdErr is true and stderr is written', async () => {
    await expect(
      adapter.exec(process.execPath, ['-e', "process.stderr.write('boom')"], {
        failOnStdErr: true,
        ignoreReturnCode: true,
      })
    ).rejects.toThrow('Command failed with stderr: boom');
  });
});
