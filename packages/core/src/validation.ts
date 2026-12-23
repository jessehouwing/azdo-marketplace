/**
 * Input validation functions for extension tasks
 */

import type { IPlatformAdapter } from './platform.js';

/**
 * Normalize a platform input without changing whitespace inside its value.
 */
export function normalizeInput(
  value: string | undefined,
  name: string,
  required?: boolean
): string | undefined {
  const normalized = value?.trim();
  if (!normalized) {
    if (required) {
      throw new Error(`Input '${name}' is required`);
    }
    return undefined;
  }
  if (normalized.includes('\0')) {
    throw new Error(`Input '${name}' contains a null character`);
  }
  return normalized;
}

/**
 * Reject values that tfx could interpret as additional options.
 */
export function validateArgumentValue(value: string): void {
  if (value.startsWith('-') || value.includes('\0')) {
    throw new Error('CLI argument value cannot start with a hyphen or contain a null character');
  }
}

/**
 * Batch files are interpreted by cmd.exe, which expands variables even in quoted arguments.
 */
export function validateCommandArguments(
  tool: string,
  args: string[],
  platform = process.platform
): void {
  if (tool.includes('\0') || args.some((arg) => arg.includes('\0'))) {
    throw new Error('Command path or arguments contain a null character');
  }
  if (
    platform === 'win32' &&
    /\.(?:cmd|bat)$/i.test(tool) &&
    [tool, ...args].some((value) => /[%!"\r\n]/.test(value))
  ) {
    throw new Error('Windows batch command path or arguments contain unsafe shell characters');
  }
}

/**
 * Validates an extension ID
 * @param id Extension ID to validate
 * @throws Error if invalid
 */
export function validateExtensionId(id: string): void {
  if (!id || typeof id !== 'string') {
    throw new Error('Extension ID is required and must be a string');
  }

  if (id.trim() !== id) {
    throw new Error('Extension ID cannot have leading or trailing whitespace');
  }

  if (id.length === 0) {
    throw new Error('Extension ID cannot be empty');
  }

  if (id.length > 200) {
    throw new Error('Extension ID cannot exceed 200 characters');
  }

  // Azure DevOps extension IDs can contain letters, numbers, dots, underscores, and hyphens
  const validPattern = /^[a-zA-Z0-9._-]+$/;
  if (!validPattern.test(id)) {
    throw new Error(
      'Extension ID can only contain letters, numbers, dots (.), underscores (_), and hyphens (-)'
    );
  }
}

/**
 * Validates a publisher ID
 * @param id Publisher ID to validate
 * @throws Error if invalid
 */
export function validatePublisherId(id: string): void {
  if (!id || typeof id !== 'string') {
    throw new Error('Publisher ID is required and must be a string');
  }

  if (id.trim() !== id) {
    throw new Error('Publisher ID cannot have leading or trailing whitespace');
  }

  if (id.length === 0) {
    throw new Error('Publisher ID cannot be empty');
  }

  if (id.length > 200) {
    throw new Error('Publisher ID cannot exceed 200 characters');
  }

  // Publisher IDs have same constraints as extension IDs
  const validPattern = /^[a-zA-Z0-9._-]+$/;
  if (!validPattern.test(id)) {
    throw new Error(
      'Publisher ID can only contain letters, numbers, dots (.), underscores (_), and hyphens (-)'
    );
  }
}

/**
 * Validates an Azure DevOps account URL
 * @param url Account URL to validate
 * @throws Error if invalid
 */
export function validateAccountUrl(url: string): void {
  if (!url || typeof url !== 'string') {
    throw new Error('Account URL is required and must be a string');
  }

  if (url.trim() !== url) {
    throw new Error('Account URL cannot have leading or trailing whitespace');
  }

  if (url.length === 0) {
    throw new Error('Account URL cannot be empty');
  }

  // Basic URL validation
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    throw new Error('Account URL must be a valid URL');
  }

  // Must use HTTPS
  if (parsedUrl.protocol !== 'https:') {
    throw new Error('Account URL must use HTTPS protocol');
  }

  // Check for Azure DevOps domains
  const validDomains = ['dev.azure.com', 'visualstudio.com', 'azure.com'];

  const hostname = parsedUrl.hostname.toLowerCase();
  const isValidDomain = validDomains.some(
    (domain) => hostname === domain || hostname.endsWith('.' + domain)
  );

  if (!isValidDomain) {
    throw new Error(
      'Account URL must be an Azure DevOps URL (dev.azure.com, *.visualstudio.com, or *.azure.com)'
    );
  }
}

/**
 * Validates a version string
 * @param version Version string to validate
 * @throws Error if invalid
 */
export function validateVersion(version: string): void {
  if (!version || typeof version !== 'string') {
    throw new Error('Version is required and must be a string');
  }

  if (version.trim() !== version) {
    throw new Error('Version cannot have leading or trailing whitespace');
  }

  if (version.length === 0) {
    throw new Error('Version cannot be empty');
  }

  // Semantic versioning pattern (simplified)
  // Supports: 1.0.0, 1.0.0.0, 1.0, etc.
  const semverPattern = /^\d+(\.\d+){0,3}$/;

  if (!semverPattern.test(version)) {
    throw new Error('Version must follow semantic versioning (e.g., 1.0.0, 1.0.0.0)');
  }

  // Validate each part is within valid range
  const parts = version.split('.');
  for (const part of parts) {
    const num = parseInt(part, 10);
    if (num < 0 || num > 999999) {
      throw new Error('Version numbers must be between 0 and 999999');
    }
  }
}

/**
 * Gets the version of a binary by executing it with --version
 * @param binary Binary name
 * @param platform Platform adapter for executing commands
 * @returns Version string or null if unable to determine
 */
async function getBinaryVersion(
  binary: string,
  platform: IPlatformAdapter
): Promise<string | null> {
  try {
    // Different binaries use different flags for version info
    const versionArgs: { [key: string]: string[] } = {
      node: ['--version'],
      npm: ['--version'],
      az: ['--version'],
      tfx: ['version', '--no-prompt', '--no-color'], // tfx version command with clean output
    };

    const args = versionArgs[binary] || ['--version'];

    // Execute binary to check if it's available
    const exitCode = await platform.exec(binary, args, {
      silent: true,
      ignoreReturnCode: true,
    });

    // If exec succeeds, binary is available
    if (exitCode === 0) {
      return 'available';
    }

    return null;
  } catch {
    return null;
  }
}

/**
 * Validates that a required binary is available
 * @param binary Binary name to check (e.g., 'az', 'tfx', 'npm', 'node')
 * @param platform Platform adapter for executing commands
 * @param logVersion If true, logs the version in debug mode (default: true)
 * @throws Error if binary is not available
 */
export async function validateBinaryAvailable(
  binary: string,
  platform: IPlatformAdapter,
  logVersion: boolean = true
): Promise<void> {
  if (!binary || typeof binary !== 'string') {
    throw new Error('Binary name is required and must be a string');
  }

  platform.debugExternalOutput(`Checking for required binary: ${binary}`, { source: 'repository' });

  try {
    const binaryPath = await platform.which(binary, true);
    platform.debugExternalOutput(`Found ${binary} at: ${binaryPath}`, { source: 'repository' });

    // Log version in debug mode
    if (logVersion) {
      const version = await getBinaryVersion(binary, platform);
      if (version) {
        platform.debugExternalOutput(`${binary} version: ${version}`, { source: 'childProcess' });
      } else {
        platform.debugExternalOutput(`${binary} version: Unable to determine`, {
          source: 'repository',
        });
      }
    }
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    const wrappedError = new Error(
      `Required binary '${binary}' is not available. ` +
        `Please ensure ${binary} is installed and in your PATH. ` +
        `Error: ${errorMessage}`
    ) as Error & { cause?: unknown };
    wrappedError.cause = error;
    throw wrappedError;
  }
}

/**
 * Validates that Node.js is available and logs version in debug mode
 * @param platform Platform adapter for executing commands
 * @param logVersion If true, logs the version in debug mode (default: true)
 * @throws Error if Node.js is not available
 */
export async function validateNodeAvailable(
  platform: IPlatformAdapter,
  logVersion: boolean = true
): Promise<void> {
  await validateBinaryAvailable('node', platform, logVersion);
}

/**
 * Validates that npm is available and logs version in debug mode
 * @param platform Platform adapter for executing commands
 * @param logVersion If true, logs the version in debug mode (default: true)
 * @throws Error if npm is not available
 */
export async function validateNpmAvailable(
  platform: IPlatformAdapter,
  logVersion: boolean = true
): Promise<void> {
  await validateBinaryAvailable('npm', platform, logVersion);
}

/**
 * Validates that tfx is available (for path mode) and logs version in debug mode
 * @param platform Platform adapter for executing commands
 * @param logVersion If true, logs the version in debug mode (default: true)
 * @throws Error if tfx is not available
 */
export async function validateTfxAvailable(
  platform: IPlatformAdapter,
  logVersion: boolean = true
): Promise<void> {
  await validateBinaryAvailable('tfx', platform, logVersion);
}

/**
 * Validates that Azure CLI is available (for OIDC authentication) and logs version in debug mode
 * @param platform Platform adapter for executing commands
 * @param logVersion If true, logs the version in debug mode (default: true)
 * @throws Error if Azure CLI is not available
 */
export async function validateAzureCliAvailable(
  platform: IPlatformAdapter,
  logVersion: boolean = true
): Promise<void> {
  await validateBinaryAvailable('az', platform, logVersion);
}

/**
 * Resolves a vsix file path or glob pattern to a single file path.
 * If the input contains wildcards (* or ?), uses platform.findMatch to expand it and
 * expects exactly one match. Otherwise returns the literal path unchanged.
 * @param pattern Literal path or glob pattern, or undefined
 * @param platform Platform adapter (provides findMatch for glob resolution)
 * @returns Resolved file path, or undefined if no pattern was given
 * @throws Error if a pattern matches zero or more than one file
 */
export async function resolveVsixFile(
  pattern: string | undefined,
  platform: IPlatformAdapter
): Promise<string | undefined> {
  if (!pattern) {
    return undefined;
  }
  if (!pattern.includes('*') && !pattern.includes('?')) {
    return pattern;
  }
  platform.debugExternalOutput(`Pattern found in vsixFile: ${pattern}`, { source: 'repository' });
  const matches = await platform.findMatch(process.cwd(), [pattern]);
  if (matches.length === 0) {
    throw new Error(`No VSIX file found matching pattern: ${pattern}`);
  }
  if (matches.length > 1) {
    throw new Error(
      `Multiple VSIX files found matching pattern: ${pattern}. Expected exactly one match. Found:\n${matches.join('\n')}`
    );
  }
  platform.debugExternalOutput(`Resolved vsixFile pattern to: ${matches[0]}`, {
    source: 'repository',
  });
  return matches[0];
}
