import { cwd } from 'process';
import { resolveTaskUpdateOptionPrecedence } from './commands/manifest-option-precedence.js';
import { FilesystemManifestReader } from './filesystem-manifest-reader.js';
import type { IPlatformAdapter } from './platform.js';
import { VsixReader } from './vsix-reader.js';

export interface ExtensionIdentityOptions {
  publisherId?: string;
  extensionId?: string;
  vsixFile?: string;
  rootFolder?: string;
  manifestGlobs?: string[];
}

export interface PublisherResolutionOptions {
  /** VSIX file that identifies the publisher; takes precedence over manifests */
  vsixFile?: string;
  /** Root folder manifest globs are resolved against (defaults to the current directory) */
  rootFolder?: string;
  /** Manifest globs that identify the publisher; an empty list falls back to `vss-extension.json` */
  manifestGlobs?: string[];
  /** tfx overrides file whose `publisher` replaces the manifest's, as it does when publishing */
  overridesFile?: string;
}

/**
 * Resolve which publisher an operation will act on when no publisher was specified explicitly.
 * Used by authentication that must request a publisher-scoped credential before any command runs.
 *
 * @returns The publisher, or undefined when no supplied source identifies one
 */
export async function resolvePublisherId(
  options: PublisherResolutionOptions,
  platform: IPlatformAdapter
): Promise<string | undefined> {
  if (options.vsixFile) {
    platform.debugExternalOutput(`Reading publisher from VSIX: ${options.vsixFile}`, {
      source: 'repository',
    });

    const reader = await VsixReader.open(options.vsixFile);
    try {
      const { publisher } = await reader.getMetadata();
      if (publisher) {
        return publisher;
      }
    } finally {
      await reader.close();
    }
  }

  if (options.manifestGlobs !== undefined) {
    const rootFolder = options.rootFolder ?? cwd();
    platform.debugExternalOutput(
      `Reading publisher from manifest (rootFolder: ${rootFolder}, globs: ${options.manifestGlobs.join(', ') || 'vss-extension.json'}).`,
      { source: 'repository' }
    );

    const reader = new FilesystemManifestReader({
      rootFolder,
      manifestGlobs: options.manifestGlobs.length > 0 ? options.manifestGlobs : undefined,
      platform,
    });
    try {
      const resolved = await resolveTaskUpdateOptionPrecedence({
        reader,
        platform,
        overridesFile: options.overridesFile,
      });
      return resolved.publisherId;
    } finally {
      await reader.close();
    }
  }

  return undefined;
}

export async function resolveExtensionIdentity(
  options: ExtensionIdentityOptions,
  platform: IPlatformAdapter,
  operationName: string
): Promise<{ publisherId: string; extensionId: string; version?: string }> {
  let publisherId = options.publisherId;
  let extensionId = options.extensionId;
  let version: string | undefined;

  // Whether identity was already fully known before consulting vsix/manifest sources.
  // When true, a failure to read those sources only means the (optional) version
  // fallback couldn't be resolved, and should not fail the whole operation.
  const identityAlreadyKnown = !!(publisherId && extensionId);

  if ((!publisherId || !extensionId || !version) && options.vsixFile) {
    platform.debugExternalOutput(`Reading extension identity from VSIX: ${options.vsixFile}`, {
      source: 'repository',
    });

    try {
      const reader = await VsixReader.open(options.vsixFile);
      try {
        const metadata = await reader.getMetadata();
        publisherId = publisherId || metadata.publisher;
        extensionId = extensionId || metadata.extensionId;
        version = version || metadata.version;
      } finally {
        await reader.close();
      }
    } catch (error: unknown) {
      if (!identityAlreadyKnown) {
        throw error;
      }
      const errorMessage = error instanceof Error ? error.message : String(error);
      platform.debugExternalOutput(
        `Could not resolve extension version from VSIX: ${errorMessage}`,
        { source: 'repository' }
      );
    }
  }

  if (
    (!publisherId || !extensionId || !version) &&
    options.manifestGlobs !== undefined &&
    options.manifestGlobs.length > 0
  ) {
    const rootFolder = options.rootFolder ?? cwd();
    platform.debugExternalOutput(
      `Reading extension identity from manifest (rootFolder: ${rootFolder}, globs: ${options.manifestGlobs.join(', ')}).`,
      { source: 'repository' }
    );

    try {
      const reader = new FilesystemManifestReader({
        rootFolder,
        manifestGlobs: options.manifestGlobs,
        platform,
      });
      try {
        const metadata = await reader.getMetadata();
        publisherId = publisherId || metadata.publisher;
        extensionId = extensionId || metadata.extensionId;
        version = version || metadata.version;
      } finally {
        await reader.close();
      }
    } catch (error: unknown) {
      if (!identityAlreadyKnown) {
        throw error;
      }
      const errorMessage = error instanceof Error ? error.message : String(error);
      platform.debugExternalOutput(
        `Could not resolve extension version from manifest: ${errorMessage}`,
        { source: 'repository' }
      );
    }
  }

  if (!publisherId || !extensionId) {
    throw new Error(
      `publisherId and extensionId are required for ${operationName}. Provide them directly, or provide vsixFile/manifestGlobs so they can be inferred from VSIX or manifest metadata.`
    );
  }

  return { publisherId, extensionId, version };
}
