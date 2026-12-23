import { TaskResult } from '@extension-tasks/core';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import externalOutput from 'azure-pipelines-task-lib/externaloutput.js';
import taskInternal from 'azure-pipelines-task-lib/internal.js';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Writable } from 'stream';
import { AzdoAdapter } from '../azdo-adapter.js';

describe('AzdoAdapter', () => {
  let adapter: AzdoAdapter;
  let originalInputMyInput: string | undefined;
  let originalInputMyFlag: string | undefined;
  let originalInputItems: string | undefined;
  let originalToken: string | undefined;
  let originalSystemDebug: string | undefined;

  beforeEach(() => {
    adapter = new AzdoAdapter();
    originalInputMyInput = process.env.INPUT_MYINPUT;
    originalInputMyFlag = process.env.INPUT_MYFLAG;
    originalInputItems = process.env.INPUT_ITEMS;
    originalToken = process.env.TOKEN;
    originalSystemDebug = process.env.SYSTEM_DEBUG;
  });

  afterEach(() => {
    process.env.INPUT_MYINPUT = originalInputMyInput;
    process.env.INPUT_MYFLAG = originalInputMyFlag;
    process.env.INPUT_ITEMS = originalInputItems;
    process.env.TOKEN = originalToken;
    process.env.SYSTEM_DEBUG = originalSystemDebug;
  });

  it('detects debug mode from system.debug variable', () => {
    process.env.SYSTEM_DEBUG = 'true';
    expect(adapter.isDebugEnabled()).toBe(true);

    process.env.SYSTEM_DEBUG = 'false';
    expect(adapter.isDebugEnabled()).toBe(false);
  });

  it('sets variables through task-lib', () => {
    adapter.setVariable('TOKEN', 'value', false, false);

    expect(process.env.TOKEN).toBe('value');
  });

  it('logs info to console', () => {
    const spy = jest.spyOn(console, 'log').mockImplementation(() => {});

    adapter.info('hello');

    expect(spy).toHaveBeenCalledWith('hello');
  });

  describe.each(['remote', 'repository', 'childProcess'] as const)(
    'external source %s',
    (source) => {
      it.each([
        ['writeExternalOutput', ''],
        ['debugExternalOutput', '##vso[task.debug]'],
        ['warningExternalOutput', '##vso[task.issue type=warning;'],
        ['errorExternalOutput', '##vso[task.issue type=error;'],
      ] as const)(
        'filters external commands through %s without losing the log level',
        (method, prefix) => {
          let output = '';
          const spy = jest.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
            output += String(chunk);
            return true;
          });

          try {
            const delegate = jest.spyOn(externalOutput, method);
            const message = 'version 1.2.3\n##vso[task.complete result=Succeeded;]injected ##vso[';
            try {
              adapter[method](message, { source });

              expect(delegate).toHaveBeenCalledWith(
                method === 'writeExternalOutput' ? `${message}\n` : message,
                { source }
              );
            } finally {
              delegate.mockRestore();
            }

            expect(output.startsWith(prefix)).toBe(true);
            expect(output).toContain('version 1.2.3');
            expect(output).toContain('##_vso[task.complete result=Succeeded;]injected ##_vso[');
            expect(output).not.toContain('\n##vso[task.complete');
            if (method === 'writeExternalOutput') {
              expect(output).toBe(
                'version 1.2.3\n##_vso[task.complete result=Succeeded;]injected ##_vso[\n'
              );
            }
          } finally {
            spy.mockRestore();
          }
        }
      );
    }
  );

  it('maps warning setResult without throwing', () => {
    expect(() => adapter.setResult(TaskResult.Warning, 'warning')).not.toThrow();
  });

  it('maps succeeded and failed setResult without throwing', () => {
    expect(() => adapter.setResult(TaskResult.Succeeded, 'ok')).not.toThrow();
    expect(() => adapter.setResult(TaskResult.Failed, 'nope')).not.toThrow();
  });

  it('reads boolean and delimited inputs', () => {
    process.env.INPUT_MYFLAG = 'true';
    process.env.INPUT_ITEMS = 'a,b,c';

    expect(typeof adapter.getBoolInput('myFlag', false)).toBe('boolean');
    expect(Array.isArray(adapter.getDelimitedInput('items', ',', false))).toBe(true);
  });

  it('uses task library boolean parsing and validates delimited values', () => {
    taskInternal._vault.storeSecret('INPUT_ADAPTERBOOL', ' true ');
    taskInternal._vault.storeSecret('INPUT_ADAPTERLIST', ' a, b ,,c ');
    try {
      expect(adapter.getBoolInput('adapterBool', true)).toBe(false);
      expect(adapter.getDelimitedInput('adapterList', ',', true)).toEqual(['a', 'b', 'c']);
      taskInternal._vault.storeSecret('INPUT_ADAPTERLIST', 'valid,unsafe\0value');
      expect(() => adapter.getDelimitedInput('adapterList', ',', true)).toThrow(/null character/);
    } finally {
      taskInternal._vault.storeSecret('INPUT_ADAPTERBOOL', '');
      taskInternal._vault.storeSecret('INPUT_ADAPTERLIST', '');
    }
  });

  it('writes output variables and secrets', () => {
    adapter.setOutput('myOutput', 'value');
    adapter.setSecret('secret-value');
    adapter.debug('debug');
    adapter.warning('warning');
    adapter.error('error');

    expect(process.env.MYOUTPUT).toBe('value');
  });

  it('handles filesystem read/write/mkdir/rm and existence', async () => {
    const baseDir = await fs.mkdtemp(join(tmpdir(), 'azdo-adapter-'));
    const nestedDir = join(baseDir, 'nested');
    const filePath = join(nestedDir, 'file.txt');

    await adapter.mkdirP(nestedDir);
    await adapter.writeFile(filePath, 'hello');

    expect(await adapter.fileExists(filePath)).toBe(true);
    expect(await adapter.readFile(filePath)).toBe('hello');

    await adapter.rmRF(baseDir);
    expect(await adapter.fileExists(filePath)).toBe(false);
  });

  it('reads variables and temp dir value', () => {
    adapter.setVariable('TEST_AZDO_VAR', 'x', false, false);
    process.env.AGENT_TEMPDIRECTORY = tmpdir();

    expect(adapter.getVariable('TEST_AZDO_VAR')).toBe('x');
    expect(adapter.getTempDir()).toBeTruthy();
    delete process.env.TEST_AZDO_VAR;
    delete process.env.AGENT_TEMPDIRECTORY;
  });

  it('returns undefined for missing cached tool', () => {
    process.env.AGENT_TOOLSDIRECTORY = tmpdir();
    expect(adapter.findCachedTool('definitely-missing-tool', '0.0.0')).toBeUndefined();
    delete process.env.AGENT_TOOLSDIRECTORY;
  });

  it('finds node via which', async () => {
    const result = await adapter.which('node', true);

    expect(result).toBeTruthy();
  });

  it('executes node command and returns success code', async () => {
    const code = await adapter.exec(process.execPath, ['-e', "process.stdout.write('ok')"]);

    expect(code).toBe(0);
  });

  it('rejects unsafe Windows batch arguments before launching the command', async () => {
    if (process.platform !== 'win32') return;
    await expect(adapter.exec('npm.cmd', ['%PATH%'])).rejects.toThrow('unsafe shell characters');
  });

  it('validates extensionless commands after resolving them on PATH', async () => {
    if (process.platform !== 'win32') return;
    const dir = await fs.mkdtemp(join(tmpdir(), 'azdo-resolve-'));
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
      if (originalPath === undefined) delete process.env.PATH;
      else process.env.PATH = originalPath;
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('passes quoted Windows batch arguments without changing them', async () => {
    if (process.platform !== 'win32') return;
    const dir = await fs.mkdtemp(join(tmpdir(), 'azdo-cmd-'));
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
      expect(await adapter.exec(script, args, { outStream })).toBe(0);
      expect(JSON.parse(output.slice(output.lastIndexOf('[')))).toEqual(args);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('exec applies env options when provided', async () => {
    await adapter.exec(process.execPath, ['-e', "process.stdout.write('ok')"], {
      env: { ADAPTER_TEST_ENV: 'set-value' },
      ignoreReturnCode: true,
      silent: true,
      failOnStdErr: false,
    });

    expect(process.env.ADAPTER_TEST_ENV).toBe('set-value');
    delete process.env.ADAPTER_TEST_ENV;
  });

  it('sets execute bit for Unix script tools before exec', async () => {
    if (process.platform === 'win32') {
      expect(true).toBe(true);
      return;
    }

    const baseDir = await fs.mkdtemp(join(tmpdir(), 'azdo-adapter-exec-'));
    const scriptPath = join(baseDir, 'test-script.sh');

    try {
      await fs.writeFile(scriptPath, '#!/usr/bin/env sh\necho ok\n', 'utf-8');
      await fs.chmod(scriptPath, 0o644);

      const code = await adapter.exec(scriptPath, [], { silent: true });
      const stats = await fs.stat(scriptPath);

      expect(code).toBe(0);
      expect((stats.mode & 0o111) !== 0).toBe(true);
    } finally {
      await fs.rm(baseDir, { recursive: true, force: true });
    }
  });
});
