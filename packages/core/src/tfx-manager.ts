/**
 * TfxManager - Manages tfx-cli installation, caching, and execution
 */

import fs from 'fs/promises';
import path from 'path';
import { Writable } from 'stream';
import { JsonOutputStream } from './json-output-stream.js';
import type { IPlatformAdapter } from './platform.js';
import { isTransientServiceUnavailable } from './service-error.js';

const TRANSIENT_MAX_ATTEMPTS = 3;
const TRANSIENT_BASE_DELAY_MS = 5000;

class TextCaptureStream extends Writable {
  public content = '';

  constructor(private readonly lineWriter: (message: string) => void) {
    super();
  }

  _write(
    chunk: Buffer | string,
    _encoding: string,
    callback: (error?: Error | null) => void
  ): void {
    const text = chunk.toString();
    this.content += text;

    text.split('\n').forEach((line) => {
      if (line) {
        this.lineWriter(line);
      }
    });

    callback();
  }
}

/**
 * Options for TfxManager
 */
export interface TfxManagerOptions {
  /**
   * Version of tfx to use:
   * - "built-in": Use tfx-cli JS entrypoint from core package dependencies
   * - "path": Use tfx from system PATH
   * - Version spec: Download and cache (e.g., "0.17.0", "^0.17", "latest")
   */
  tfxVersion: string;
  /** Platform adapter for operations */
  platform: IPlatformAdapter;
}

/**
 * Options for executing tfx
 */
export interface TfxExecOptions {
  /** Working directory */
  cwd?: string;
  /** Additional environment variables */
  env?: Record<string, string>;
  /** Capture JSON output (adds --json and --debug-log-stream stderr flags) */
  captureJson?: boolean;
  /** Override command silence behavior */
  silent?: boolean;
}

/**
 * Result from tfx execution
 */
export interface TfxResult {
  /** Exit code from tfx process */
  exitCode: number;
  /** Parsed JSON output (if captureJson was true and JSON was present) */
  json?: unknown;
  /** Standard output */
  stdout: string;
  /** Standard error */
  stderr: string;
}

/**
 * Manages tfx-cli binary resolution, caching, and execution
 */
export class TfxManager {
  private resolvedPath?: string;
  private readonly tfxVersion: string;
  private readonly platform: IPlatformAdapter;

  constructor(options: TfxManagerOptions) {
    this.tfxVersion = options.tfxVersion;
    this.platform = options.platform;
  }

  /**
   * Resolve tfx binary path using cache-first strategy
   * @returns Path to tfx executable
   */
  async resolve(): Promise<string> {
    // 1. In-memory cache (same process invocation)
    if (this.resolvedPath) {
      this.platform.debugExternalOutput(`Using cached tfx path: ${this.resolvedPath}`, {
        source: 'repository',
      });
      return this.resolvedPath;
    }

    // 2. Built-in mode - use tfx from core package dependencies
    if (this.tfxVersion === 'built-in') {
      this.resolvedPath = await this.resolveBuiltIn();
      return this.resolvedPath;
    }

    // 3. Path mode - use tfx from system PATH (no download)
    if (this.tfxVersion === 'path') {
      this.resolvedPath = await this.resolveFromPath();
      return this.resolvedPath;
    }

    // 4. Version spec - resolve to exact version first
    const exactVersion = await this.resolveVersionSpec(this.tfxVersion);
    this.platform.writeExternalOutput(
      `Resolved tfx-cli version spec '${this.tfxVersion}' to exact version '${exactVersion}'`,
      { source: 'childProcess' }
    );

    // 5. Check platform tool cache (cross-step reuse)
    const cachedPath = this.platform.findCachedTool('tfx-cli', exactVersion);
    if (cachedPath) {
      this.platform.writeExternalOutput(`Found cached tfx-cli@${exactVersion} at ${cachedPath}`, {
        source: 'repository',
      });
      this.resolvedPath = this.getTfxExecutable(cachedPath);
      return this.resolvedPath;
    }

    // 6. Download and cache exact version
    this.resolvedPath = await this.downloadAndCache(exactVersion);
    return this.resolvedPath;
  }

  /**
   * Resolve built-in tfx JS entrypoint from core package dependencies.
   *
   * The tfx-cli package is a direct dependency of the core package.
   * When bundled, tfx-cli is marked as external and will be in node_modules.
   * Built-in mode intentionally does not rely on node_modules/.bin shims.
   */
  private async resolveBuiltIn(): Promise<string> {
    this.platform.info('Using built-in tfx-cli.');

    const entrypoint = process.argv[1];
    if (!entrypoint) {
      throw new Error('Built-in tfx-cli resolution failed: process.argv[1] is not set.');
    }

    const entryDir = path.dirname(path.resolve(entrypoint));
    const candidateDirs = [entryDir];
    const normalizedEntrypoint = path.resolve(entrypoint).replace(/\\/g, '/');

    if (normalizedEntrypoint.includes('/node_modules/')) {
      candidateDirs.push(process.cwd());
    }

    for (const candidateDir of candidateDirs) {
      const jsEntrypoint = path.join(
        candidateDir,
        'node_modules',
        'tfx-cli',
        '_build',
        'tfx-cli.js'
      );
      if (await this.pathExists(jsEntrypoint)) {
        this.platform.debugExternalOutput(
          `Resolved built-in tfx-cli JS entrypoint at: ${jsEntrypoint}`,
          { source: 'repository' }
        );
        return jsEntrypoint;
      }
    }

    throw new Error(
      `Built-in tfx-cli JS entrypoint not found at expected path: ${path.join(entryDir, 'node_modules', 'tfx-cli', '_build', 'tfx-cli.js')}.`
    );
  }

  private async pathExists(filePath: string): Promise<boolean> {
    try {
      await fs.access(filePath);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Resolve tfx from system PATH
   * No download, uses whatever tfx is installed on the system
   */
  private async resolveFromPath(): Promise<string> {
    this.platform.info('Using tfx-cli from system PATH');

    // Find tfx on PATH
    const tfxPath = await this.platform.which('tfx', true);

    this.platform.debugExternalOutput(`Resolved tfx from PATH at: ${tfxPath}`, {
      source: 'repository',
    });
    return tfxPath;
  }

  /**
   * Resolve a version spec to an exact version
   * Uses npm to resolve version specs like "^0.17", "latest", etc.
   * @param versionSpec - Version spec to resolve (e.g., "^0.17", "latest", "0.17.0")
   * @returns Exact version string (e.g., "0.17.3")
   */
  private async resolveVersionSpec(versionSpec: string): Promise<string> {
    this.platform.debugExternalOutput(`Resolving version spec: ${versionSpec}`, {
      source: 'remote',
    });

    try {
      // Use npm view to get the exact version
      const npmPath = await this.platform.which('npm', true);

      // Create a temp buffer to capture output
      let output = '';
      const outStream: any = {
        write: (data: string) => {
          output += data;
        },
      };

      const exitCode = await this.platform.exec(
        npmPath,
        ['view', `tfx-cli@${versionSpec}`, 'version', '--json'],
        { outStream }
      );

      if (exitCode !== 0) {
        throw new Error(`npm view failed with exit code ${exitCode}`);
      }

      // Parse the output
      const trimmed = output.trim();
      let exactVersion: string;

      if (trimmed.startsWith('[')) {
        // Multiple versions returned, take the last one (latest)
        const versions = JSON.parse(trimmed) as string[];
        exactVersion = versions[versions.length - 1];
      } else if (trimmed.startsWith('"')) {
        // Single version as JSON string
        exactVersion = JSON.parse(trimmed) as string;
      } else {
        // Plain version string
        exactVersion = trimmed;
      }

      this.platform.debugExternalOutput(
        `Resolved '${versionSpec}' to exact version '${exactVersion}'`,
        { source: 'childProcess' }
      );
      return exactVersion;
    } catch (error) {
      const wrappedError = new Error(
        `Failed to resolve tfx-cli version spec '${versionSpec}': ${
          error instanceof Error ? error.message : String(error)
        }`
      ) as Error & { cause?: unknown };
      wrappedError.cause = error;
      throw wrappedError;
    }
  }

  /**
   * Download tfx from npm and cache it
   * Uses npm install to download tfx-cli and all its dependencies
   * This matches the behavior of the previous tfxinstaller task
   * @param exactVersion - Exact version to download (e.g., "0.17.3")
   */
  private async downloadAndCache(exactVersion: string): Promise<string> {
    this.platform.writeExternalOutput(`Installing tfx-cli@${exactVersion} from npm...`, {
      source: 'childProcess',
    });

    const npmPath = await this.platform.which('npm', true);
    const maxAttempts = 2;
    const attemptFailures: string[] = [];

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      // Use a fresh, attempt-specific directory each try. Reusing a directory
      // across retries would let a killed/partial install from a previous
      // attempt (corrupt node_modules, half-written files, npm lock files)
      // contaminate the next attempt or, worse, get silently packaged and
      // cached below.
      const tempDir = this.platform.getTempDir();
      const installDir = path.join(tempDir, `tfx-install-${Date.now()}-${attempt}`);
      await fs.mkdir(installDir, { recursive: true });

      try {
        this.platform.debugExternalOutput(
          `Running npm install tfx-cli@${exactVersion} in ${installDir} (attempt ${attempt}/${maxAttempts})`,
          { source: 'childProcess' }
        );
        const exitCode = await this.platform.exec(
          npmPath,
          [
            'install',
            `tfx-cli@${exactVersion}`,
            '--production',
            '--no-save',
            '--no-package-lock',
            // Skip audit/fund network round-trips: they add extra registry
            // calls that have been observed to stall npm install on
            // windows-latest CI runners, causing repeated timeouts.
            '--no-audit',
            '--no-fund',
          ],
          { cwd: installDir }
        );

        if (exitCode !== 0) {
          throw new Error(
            `npm install exited with code ${exitCode}. This usually indicates a network/registry ` +
              `problem (e.g. connectivity to the npm registry, DNS resolution, a proxy, or the ` +
              `process being killed after taking too long) rather than an invalid tfx-cli version.`
          );
        }

        // Step 2: Verify node_modules/tfx-cli exists before trusting/caching
        // it (matches the original check). A process that was killed
        // mid-install can exit non-zero but still leave a plausible-looking
        // directory tree, so we still check even though npm reported success.
        const tfxPackageDir = path.join(installDir, 'node_modules', 'tfx-cli');
        try {
          await fs.access(tfxPackageDir);
        } catch (verifyError) {
          throw new Error(
            `npm install reported success but tfx-cli is missing at ${tfxPackageDir} ` +
              `(${verifyError instanceof Error ? verifyError.message : String(verifyError)}). ` +
              `The install was likely interrupted (e.g. killed after a timeout) rather than a genuine ` +
              `npm error.`,
            { cause: verifyError }
          );
        }

        this.platform.writeExternalOutput(
          `Successfully installed tfx-cli@${exactVersion} with dependencies`,
          { source: 'childProcess' }
        );

        // Step 3: Make tfx executable on Unix systems
        await this.ensureExecutable(tfxPackageDir);

        // Step 4: Cache the entire node_modules directory structure
        // This preserves the full dependency tree for tfx to work correctly
        this.platform.writeExternalOutput(`Caching tfx-cli@${exactVersion}...`, {
          source: 'childProcess',
        });
        const nodeModulesDir = path.join(installDir, 'node_modules');
        const cachedDir = await this.platform.cacheDir(nodeModulesDir, 'tfx-cli', exactVersion);
        this.platform.writeExternalOutput(`Cached tfx-cli@${exactVersion} to ${cachedDir}`, {
          source: 'repository',
        });

        // Step 5: Return path to tfx executable
        // The tfx executable is in tfx-cli/bin/ within the cached node_modules
        const binDir = path.join(cachedDir, 'tfx-cli', 'bin');
        return this.getTfxExecutable(binDir);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        attemptFailures.push(`attempt ${attempt}/${maxAttempts}: ${message}`);

        if (attempt < maxAttempts) {
          const delayMs = 2000 * attempt;
          this.platform.warningExternalOutput(
            `Installing tfx-cli@${exactVersion} failed (${message}); retrying in ${delayMs}ms...`,
            { source: 'childProcess' }
          );
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
      } finally {
        // Always discard this attempt's directory immediately, whether it
        // succeeded or failed, so a corrupt/partial install can never be
        // reused by a later attempt or left behind to confuse future runs.
        try {
          await this.platform.rmRF(installDir);
          this.platform.debugExternalOutput(`Cleaned up temp directory: ${installDir}`, {
            source: 'repository',
          });
        } catch (cleanupError) {
          this.platform.warningExternalOutput(
            `Failed to clean up temp directory ${installDir}: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`,
            { source: 'repository' }
          );
        }
      }
    }

    // All attempts exhausted: fall back to PATH as last resort, but surface a
    // clear, actionable error that points at the real underlying cause(s)
    // rather than a bare "exit code 1".
    const diagnostics = attemptFailures.join(' | ');
    this.platform.warningExternalOutput(
      `Failed to install tfx-cli@${exactVersion} after ${maxAttempts} attempt(s): ${diagnostics}`,
      { source: 'childProcess' }
    );
    this.platform.warning('Falling back to tfx from PATH');

    try {
      const tfxPath = await this.platform.which('tfx', true);
      return tfxPath;
    } catch {
      throw new Error(
        `Failed to install tfx-cli@${exactVersion} after ${maxAttempts} attempt(s) and no tfx ` +
          `was found on PATH as a fallback. This is most often caused by a transient network/npm ` +
          `registry issue or a slow/killed install process, not by a bad tfx-cli version. ` +
          `Details: ${diagnostics}`
      );
    }
  }

  /**
   * Ensure tfx binary is executable on Unix systems
   * @param tfxPackageDir - Path to tfx-cli package directory
   */
  private async ensureExecutable(tfxPackageDir: string): Promise<void> {
    // Only needed on Unix systems
    if (process.platform === 'win32') {
      this.platform.debug('Skipping chmod on Windows');
      return;
    }

    try {
      const tfxBin = path.join(tfxPackageDir, 'bin', 'tfx');
      await fs.chmod(tfxBin, 0o755);
      this.platform.debugExternalOutput(`Made tfx executable: ${tfxBin}`, { source: 'repository' });
    } catch (error) {
      this.platform.warningExternalOutput(`Failed to chmod tfx: ${error}`, {
        source: 'repository',
      });
    }
  }

  /**
   * Get tfx executable path from directory
   * On Windows, uses tfx.cmd or tfx.ps1
   * On Unix, uses tfx (made executable via chmod)
   */
  private getTfxExecutable(dir: string): string {
    // On Windows, prefer .cmd wrapper, fallback to .ps1
    const isWindows = process.platform === 'win32';
    if (isWindows) {
      const cmdPath = path.join(dir, 'tfx.cmd');
      // Note: We return tfx.cmd even if it doesn't exist yet
      // npm install will create it
      return cmdPath;
    }
    // On Unix, use the tfx binary (will be made executable)
    return path.join(dir, 'tfx');
  }

  private logCapturedOutput(streamName: 'stdout' | 'stderr', content: string): void {
    this.platform.debugExternalOutput(`Captured tfx ${streamName}:`, { source: 'childProcess' });
    const normalized = content.replace(/\r\n/g, '\n').trim();
    if (!normalized) {
      this.platform.debugExternalOutput(`[tfx ${streamName}] <empty>`, { source: 'childProcess' });
      return;
    }

    normalized.split('\n').forEach((line) => {
      this.platform.debugExternalOutput(`[tfx ${streamName}] ${line}`, { source: 'childProcess' });
    });
  }

  private emitFailureErrorLines(stdout: string, stderr: string): void {
    const combined = `${stdout}\n${stderr}`;
    if (isTransientServiceUnavailable(combined)) {
      const ref = /Ref A:\s*([0-9A-F]+)/i.exec(combined)?.[1];
      this.platform.errorExternalOutput(
        `Azure DevOps Marketplace reported the service is unavailable (transient outage)` +
          `${ref ? ` [Ref A: ${ref}]` : ''}. Re-run the job later.`,
        { source: 'childProcess' }
      );
      return;
    }

    const seen = new Set<string>();
    const allLines = combined.replace(/\r\n/g, '\n').split('\n');

    for (const line of allLines) {
      const trimmed = line.trim();
      if (!trimmed) {
        continue;
      }

      if (!/^error\b/i.test(trimmed)) {
        continue;
      }

      if (seen.has(trimmed)) {
        continue;
      }

      seen.add(trimmed);
      this.platform.errorExternalOutput(trimmed, { source: 'childProcess' });
    }
  }

  /**
   * Execute tfx with given arguments
   * @param args Arguments to pass to tfx
   * @param options Execution options
   * @returns Result with exit code and output
   */
  async execute(args: string[], options?: TfxExecOptions): Promise<TfxResult> {
    const maxAttempts = TRANSIENT_MAX_ATTEMPTS;
    for (let attempt = 1; ; attempt++) {
      const result = await this.executeOnce(args, options, attempt >= maxAttempts);
      if (result.exitCode === 0 || attempt >= maxAttempts) {
        return result;
      }
      if (!isTransientServiceUnavailable(`${result.stdout}\n${result.stderr}`)) {
        this.emitFailureErrorLines(result.stdout, result.stderr);
        return result;
      }
      const delayMs = TRANSIENT_BASE_DELAY_MS * 2 ** (attempt - 1);
      this.platform.warningExternalOutput(
        `Azure DevOps Marketplace reported the service is temporarily unavailable. ` +
          `Retrying in ${Math.round(delayMs / 1000)}s (attempt ${attempt + 1}/${maxAttempts})...`,
        { source: 'childProcess' }
      );
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }

  private async executeOnce(
    args: string[],
    options: TfxExecOptions | undefined,
    emitFailure: boolean
  ): Promise<TfxResult> {
    const tfxPath = await this.resolve();

    // Add JSON output flags if requested
    const finalArgs = [...args];
    let jsonStream: JsonOutputStream | undefined;
    const stdoutStream = new TextCaptureStream((msg) =>
      this.platform.debugExternalOutput(msg, { source: 'childProcess' })
    );
    const stderrStream = new TextCaptureStream((msg) =>
      this.platform.debugExternalOutput(msg, { source: 'childProcess' })
    );

    if (options?.captureJson) {
      // Add tfx flags for JSON output
      if (!finalArgs.includes('--json')) {
        finalArgs.push('--json');
      }
      if (!finalArgs.includes('--debug-log-stream')) {
        finalArgs.push('--debug-log-stream', 'stderr');
      }

      // Create JSON output stream
      jsonStream = new JsonOutputStream((msg) =>
        this.platform.debugExternalOutput(msg, { source: 'childProcess' })
      );
    }

    // Build exec options
    const forceNonSilentFromEnv = process.env.AZDO_TASK_FORCE_TFX_VERBOSE === 'true';
    const defaultSilent = forceNonSilentFromEnv ? false : !this.platform.isDebugEnabled();
    const execOptions = {
      cwd: options?.cwd,
      env: options?.env,
      silent: options?.silent ?? defaultSilent,
      ignoreReturnCode: true,
      outStream: (jsonStream ?? stdoutStream) as unknown as NodeJS.WritableStream,
      errStream: stderrStream as unknown as NodeJS.WritableStream,
    };

    // Execute tfx
    let executable = tfxPath;
    let executableArgs = [...finalArgs];
    if (tfxPath.endsWith('.js') || tfxPath.endsWith('.cjs')) {
      const discoveredNodePath = await this.platform.which('node', false);
      const nodePath = discoveredNodePath || process.execPath;
      if (!nodePath) {
        throw new Error('Unable to locate Node.js runtime to execute built-in tfx-cli');
      }
      executable = nodePath;
      executableArgs = [tfxPath, ...finalArgs];
    }

    this.platform.debugExternalOutput(`Executing: ${executable} ${executableArgs.join(' ')}`, {
      source: 'childProcess',
    });
    const exitCode = await this.platform.exec(executable, executableArgs, execOptions);

    // Parse JSON if captured
    let parsedJson: unknown | undefined;
    if (jsonStream) {
      parsedJson = jsonStream.parseJson();
    }

    const stdout = jsonStream
      ? `${jsonStream.messages.join('')}${jsonStream.jsonString}`
      : stdoutStream.content;
    const stderr = stderrStream.content;

    if (exitCode !== 0 && emitFailure) {
      this.emitFailureErrorLines(stdout, stderr);
    }

    if (this.platform.isDebugEnabled()) {
      this.logCapturedOutput('stdout', stdout);
      this.logCapturedOutput('stderr', stderr);
    }

    return {
      exitCode,
      json: parsedJson,
      stdout,
      stderr,
    };
  }
}
