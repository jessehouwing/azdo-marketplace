import {
  ExecOptions,
  ExternalOutputOptions,
  IPlatformAdapter,
  normalizeInput,
  TaskResult,
  validateCommandArguments,
} from '@extension-tasks/core';
import * as tl from 'azure-pipelines-task-lib/task.js';
import * as tr from 'azure-pipelines-task-lib/toolrunner.js';
import * as ttl from 'azure-pipelines-tool-lib/tool.js';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';

/**
 * Azure Pipelines platform adapter
 * Implements IPlatformAdapter using azure-pipelines-task-lib
 */
export class AzdoAdapter implements IPlatformAdapter {
  private async ensureExecutable(tool: string): Promise<void> {
    if (process.platform === 'win32') {
      return;
    }

    if (!tool.includes('/') && !tool.includes('\\')) {
      return;
    }

    try {
      const stats = await fs.stat(tool);
      if (!stats.isFile()) {
        return;
      }

      if ((stats.mode & 0o111) === 0) {
        await fs.chmod(tool, 0o755);
        this.debugExternalOutput(`Set executable bit on tool: ${tool}`, { source: 'repository' });
      }
    } catch {
      // Best-effort only: some paths are command names, symlinks, or immutable files.
    }
  }

  // ===== Input =====

  getInput(name: string, required?: boolean): string | undefined {
    return normalizeInput(tl.getInput(name, required), name, required);
  }

  getPathInput(name: string, required?: boolean): string | undefined {
    const value = normalizeInput(tl.getPathInput(name, required, false), name, required);
    if (!value) {
      return undefined;
    }

    if (!required && !tl.filePathSupplied(name)) {
      return undefined;
    }

    return value;
  }

  getBoolInput(name: string, required?: boolean): boolean {
    return tl.getBoolInput(name, required);
  }

  getDelimitedInput(name: string, delimiter: string, required?: boolean): string[] {
    return tl
      .getDelimitedInput(name, delimiter, required)
      .map((value) => normalizeInput(value, name))
      .filter((value): value is string => value !== undefined);
  }

  // ===== Output =====

  setOutput(name: string, value: string): void {
    tl.setVariable(name, value, false, true);
  }

  setResult(result: TaskResult, message: string): void {
    const tlResult =
      result === TaskResult.Succeeded
        ? tl.TaskResult.Succeeded
        : result === TaskResult.Failed
          ? tl.TaskResult.Failed
          : tl.TaskResult.SucceededWithIssues;
    tl.setResult(tlResult, message);
  }

  setVariable(name: string, value: string, isSecret?: boolean, isOutput?: boolean): void {
    tl.setVariable(name, value, isSecret, isOutput);
  }

  setSecret(value: string): void {
    tl.setSecret(value);
  }

  // ===== Logging =====

  debug(message: string): void {
    tl.debug(message);
  }

  info(message: string): void {
    console.log(message);
  }

  warning(message: string): void {
    tl.warning(message);
  }

  error(message: string): void {
    tl.error(message);
  }

  writeExternalOutput(message: string, options: ExternalOutputOptions): void {
    tl.writeExternalOutput(`${message}\n`, options);
  }

  debugExternalOutput(message: string, options: ExternalOutputOptions): void {
    tl.debugExternalOutput(message, options);
  }

  warningExternalOutput(message: string, options: ExternalOutputOptions): void {
    tl.warningExternalOutput(message, options);
  }

  errorExternalOutput(message: string, options: ExternalOutputOptions): void {
    tl.errorExternalOutput(message, options);
  }

  isDebugEnabled(): boolean {
    const systemDebug = tl.getVariable('system.debug');
    return (systemDebug ?? '').toLowerCase() === 'true';
  }

  // ===== Execution =====

  which(tool: string, check?: boolean): Promise<string> {
    return Promise.resolve(tl.which(tool, check));
  }

  async exec(tool: string, args: string[], options?: ExecOptions): Promise<number> {
    validateCommandArguments(tool, args);
    await this.ensureExecutable(tool);

    const resolvedTool = tl.which(tool, true);
    validateCommandArguments(resolvedTool, args);
    const toolRunner = tl.tool(resolvedTool);
    toolRunner.arg(args);

    const execOptions: tr.IExecOptions = {
      cwd: options?.cwd,
      silent: options?.silent,
      ignoreReturnCode: options?.ignoreReturnCode,
      failOnStdErr: options?.failOnStdErr,
      outStream: options?.outStream,
      errStream: options?.errStream,
    };

    if (options?.env) {
      for (const [key, value] of Object.entries(options.env)) {
        process.env[key] = value;
      }
    }

    return toolRunner.exec(execOptions);
  }

  // ===== Filesystem =====

  findMatch(root: string, patterns: string[]): Promise<string[]> {
    return Promise.resolve(tl.findMatch(root, patterns));
  }

  async fileExists(filePath: string): Promise<boolean> {
    try {
      await fs.access(filePath);
      return true;
    } catch {
      return false;
    }
  }

  async readFile(filePath: string): Promise<string> {
    return fs.readFile(filePath, 'utf8');
  }

  async writeFile(filePath: string, content: string): Promise<void> {
    await fs.writeFile(filePath, content, 'utf8');
  }

  async mkdirP(dirPath: string): Promise<void> {
    await fs.mkdir(dirPath, { recursive: true });
  }

  async rmRF(dirPath: string): Promise<void> {
    await fs.rm(dirPath, { recursive: true, force: true });
  }

  // ===== Environment =====

  getVariable(name: string): string | undefined {
    return tl.getVariable(name);
  }

  getTempDir(): string {
    const agentTemp = tl.getVariable('Agent.TempDirectory');
    return agentTemp || tmpdir();
  }

  // ===== Tool Management =====

  async cacheDir(sourceDir: string, tool: string, version: string): Promise<string> {
    return ttl.cacheDir(sourceDir, tool, version);
  }

  findCachedTool(tool: string, version: string): string | undefined {
    const found = ttl.findLocalTool(tool, version);
    return found || undefined;
  }

  async downloadTool(url: string): Promise<string> {
    return ttl.downloadTool(url);
  }
}
