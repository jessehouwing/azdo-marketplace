import { cwd } from 'process';
import type { AuthCredentials } from '../auth.js';
import { FilesystemManifestReader } from '../filesystem-manifest-reader.js';
import type { IPlatformAdapter } from '../platform.js';
import type { TfxManager } from '../tfx-manager.js';
import { VsixReader } from '../vsix-reader.js';
import { showExtension } from './show.js';

export type VersionAction = 'None' | 'Major' | 'Minor' | 'Patch' | 'Revision';

/** The source that produced the winning version. */
export type VersionSource = 'marketplace' | 'manifest' | 'vsix' | 'literal';

export interface QueryVersionOptions {
  publisherId?: string;
  extensionId?: string;
  /** Action to apply to the marketplace version only. */
  marketplaceVersionAction?: VersionAction;
  /**
   * Ordered list of version sources. Each entry is one of:
   * - `marketplace` – query the marketplace (applies marketplaceVersionAction)
   * - `manifest` – read version from manifest file(s)
   * - `vsix` – read version from a VSIX file
   * - A semver literal (e.g. `1.0.0`)
   * - Anything else is skipped (handles empty strings, unresolved variables)
   *
   * The highest valid semver across all sources wins.
   * Defaults to `['marketplace']` if empty/undefined.
   */
  versionSource?: string[];

  /** 'vsix' to read identity from a VSIX file; 'manifest' (default) to read from manifest files. */
  use?: 'manifest' | 'vsix';
  vsixFile?: string;
  manifestGlobs?: string[];
  rootFolder?: string;
}

export interface QueryVersionResult {
  currentVersion: string;
  proposedVersion: string;
  version: string;
  source: VersionSource;
}

const SEMVER_REGEX = /^\d+\.\d+\.\d+(?:\.\d+)?$/;

/**
 * Parse a version string into its numeric parts.
 * Returns undefined if the string is not valid semver (major.minor.patch or major.minor.patch.revision).
 */
function parseSemver(version: string): [number, number, number, number | undefined] | undefined {
  if (!SEMVER_REGEX.test(version)) {
    return undefined;
  }
  const parts = version.split('.');
  if (parts.some((p) => Number.isNaN(Number.parseInt(p, 10)))) {
    return undefined;
  }
  return [
    Number.parseInt(parts[0], 10),
    Number.parseInt(parts[1], 10),
    Number.parseInt(parts[2], 10),
    parts[3] !== undefined ? Number.parseInt(parts[3], 10) : undefined,
  ];
}

/**
 * Compare two semver strings. Returns positive if a > b, negative if a < b, 0 if equal.
 * Supports both 3-part (major.minor.patch) and 4-part (major.minor.patch.revision) versions.
 */
function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    return 0;
  }
  for (let i = 0; i < 4; i++) {
    const partA = pa[i] ?? 0;
    const partB = pb[i] ?? 0;
    if (partA !== partB) {
      return partA - partB;
    }
  }
  return 0;
}

function applyVersionAction(version: string, versionAction: VersionAction): string {
  if (versionAction === 'None') {
    return version;
  }

  const parts = parseSemver(version);
  if (!parts) {
    throw new Error(
      `Version '${version}' is not a valid semantic version (major.minor.patch or major.minor.patch.revision)`
    );
  }

  const [major, minor, patch, revision] = parts;
  const is4Part = revision !== undefined;

  switch (versionAction) {
    case 'Major':
      return `${major + 1}.0.0${is4Part ? '.0' : ''}`;
    case 'Minor':
      return `${major}.${minor + 1}.0${is4Part ? '.0' : ''}`;
    case 'Patch':
      return `${major}.${minor}.${patch + 1}${is4Part ? '.0' : ''}`;
    case 'Revision':
      return `${major}.${minor}.${patch}.${(revision ?? 0) + 1}`;
    default:
      return version;
  }
}

/**
 * Resolve publisher/extension identity from manifest or VSIX sources.
 */
async function resolveIdentity(
  options: QueryVersionOptions,
  platform: IPlatformAdapter
): Promise<{ publisherId: string; extensionId: string }> {
  let publisherId = options.publisherId;
  let extensionId = options.extensionId;

  if (!publisherId || !extensionId) {
    if (options.use === 'vsix') {
      if (!options.vsixFile) {
        throw new Error('vsix-file is required when use is "vsix".');
      }
      platform.debugExternalOutput(
        `Publisher ID or Extension ID not specified, reading from VSIX: ${options.vsixFile}.`,
        { source: 'repository' }
      );
      const reader = await VsixReader.open(options.vsixFile);
      try {
        const metadata = await reader.getMetadata();
        if (!publisherId) {
          publisherId = metadata.publisher;
          platform.debugExternalOutput(`Using publisher ID from VSIX: ${publisherId}`, {
            source: 'repository',
          });
        }
        if (!extensionId) {
          extensionId = metadata.extensionId;
          platform.debugExternalOutput(`Using extension ID from VSIX: ${extensionId}`, {
            source: 'repository',
          });
        }
      } finally {
        await reader.close();
      }
    } else {
      const manifestGlobs =
        options.manifestGlobs && options.manifestGlobs.length > 0
          ? options.manifestGlobs
          : ['vss-extension.json'];
      const rootFolder = options.rootFolder || cwd();

      platform.debugExternalOutput(
        `Publisher ID or Extension ID not specified, reading from manifest (rootFolder: ${rootFolder}, globs: ${manifestGlobs.join(', ')}).`,
        { source: 'repository' }
      );

      const reader = new FilesystemManifestReader({ rootFolder, manifestGlobs, platform });
      try {
        const metadata = await reader.getMetadata();
        if (!publisherId) {
          publisherId = metadata.publisher;
          platform.debugExternalOutput(`Using publisher ID from manifest: ${publisherId}`, {
            source: 'repository',
          });
        }
        if (!extensionId) {
          extensionId = metadata.extensionId;
          platform.debugExternalOutput(`Using extension ID from manifest: ${extensionId}`, {
            source: 'repository',
          });
        }
      } finally {
        await reader.close();
      }
    }
  }

  if (!publisherId) {
    throw new Error(
      'Publisher ID is required. Provide it explicitly or via manifest-file/vsix-file.'
    );
  }
  if (!extensionId) {
    throw new Error(
      'Extension ID is required. Provide it explicitly or via manifest-file/vsix-file.'
    );
  }

  return { publisherId, extensionId };
}

/**
 * Check whether any version-source entry contains the 'marketplace' keyword.
 */
export function versionSourceNeedsMarketplace(versionSource: string[] | undefined): boolean {
  if (!versionSource || versionSource.length === 0) {
    return true; // defaults to ['marketplace']
  }
  return versionSource.some((s) => s.trim().toLowerCase() === 'marketplace');
}

export async function queryVersion(
  options: QueryVersionOptions,
  auth: AuthCredentials | undefined,
  tfx: TfxManager,
  platform: IPlatformAdapter
): Promise<QueryVersionResult> {
  // Resolve effective marketplaceVersionAction
  const marketplaceVersionAction = options.marketplaceVersionAction ?? 'None';

  // Determine effective version sources
  const rawSources =
    options.versionSource && options.versionSource.length > 0
      ? options.versionSource
      : ['marketplace'];

  // Normalize: trim, skip empty
  const sources = rawSources.map((s) => s.trim()).filter((s) => s.length > 0);

  if (sources.length === 0) {
    throw new Error('No version sources specified. Provide at least one entry in version-source.');
  }

  // Collect version candidates
  const candidates: Array<{ version: string; source: VersionSource }> = [];
  let marketplaceVersion: string | undefined;

  for (const entry of sources) {
    const keyword = entry.toLowerCase();

    if (keyword === 'marketplace') {
      // Requires auth
      if (!auth) {
        throw new Error(
          'Authentication is required when "marketplace" is listed in version-source. Provide auth credentials or remove "marketplace" from version-source.'
        );
      }

      const { publisherId, extensionId } = await resolveIdentity(options, platform);

      try {
        const showResult = await showExtension({ publisherId, extensionId }, auth, tfx, platform);

        const version = showResult.metadata.version;
        if (!version) {
          platform.warning('Marketplace returned no version; skipping marketplace source.');
        } else {
          marketplaceVersion = version;
          const incrementedVersion = applyVersionAction(version, marketplaceVersionAction);

          platform.writeExternalOutput(`Marketplace version : ${version}`, { source: 'remote' });
          if (incrementedVersion !== version) {
            platform.writeExternalOutput(
              `After ${marketplaceVersionAction}   : ${incrementedVersion}`,
              { source: 'remote' }
            );
          }

          if (parseSemver(incrementedVersion)) {
            candidates.push({ version: incrementedVersion, source: 'marketplace' });
          } else {
            platform.warningExternalOutput(
              `Marketplace version '${incrementedVersion}' is not valid semver; skipping.`,
              { source: 'remote' }
            );
          }
        }
      } catch (error) {
        // Extension not found (first publish) — skip marketplace source
        const message = error instanceof Error ? error.message : String(error);
        platform.warningExternalOutput(
          `Could not query marketplace version: ${message}. Skipping marketplace source.`,
          { source: 'remote' }
        );
      }
    } else if (keyword === 'manifest') {
      const manifestGlobs =
        options.manifestGlobs && options.manifestGlobs.length > 0
          ? options.manifestGlobs
          : ['vss-extension.json'];
      const rootFolder = options.rootFolder || cwd();

      try {
        const reader = new FilesystemManifestReader({ rootFolder, manifestGlobs, platform });
        try {
          const metadata = await reader.getMetadata();
          if (metadata.version && parseSemver(metadata.version)) {
            platform.writeExternalOutput(`Manifest version    : ${metadata.version}`, {
              source: 'repository',
            });
            candidates.push({ version: metadata.version, source: 'manifest' });
          } else {
            platform.debugExternalOutput(
              `Manifest version '${metadata.version ?? ''}' is not valid semver; skipping.`,
              { source: 'repository' }
            );
          }
        } finally {
          await reader.close();
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        platform.warningExternalOutput(
          `Could not read manifest version: ${message}. Skipping manifest source.`,
          { source: 'repository' }
        );
      }
    } else if (keyword === 'vsix') {
      if (!options.vsixFile) {
        platform.warning('vsix-file is required for "vsix" version source; skipping.');
      } else {
        try {
          const reader = await VsixReader.open(options.vsixFile);
          try {
            const metadata = await reader.getMetadata();
            if (metadata.version && parseSemver(metadata.version)) {
              platform.writeExternalOutput(`VSIX version        : ${metadata.version}`, {
                source: 'repository',
              });
              candidates.push({ version: metadata.version, source: 'vsix' });
            } else {
              platform.debugExternalOutput(
                `VSIX version '${metadata.version ?? ''}' is not valid semver; skipping.`,
                { source: 'repository' }
              );
            }
          } finally {
            await reader.close();
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          platform.warningExternalOutput(
            `Could not read VSIX version: ${message}. Skipping vsix source.`,
            { source: 'repository' }
          );
        }
      }
    } else if (parseSemver(entry)) {
      // Valid semver literal
      platform.writeExternalOutput(`Literal version     : ${entry}`, { source: 'remote' });
      candidates.push({ version: entry, source: 'literal' });
    } else {
      // Not a recognized keyword and not valid semver — skip silently (debug only)
      platform.debugExternalOutput(`Skipping unrecognized version source: '${entry}'`, {
        source: 'remote',
      });
    }
  }

  if (candidates.length === 0) {
    throw new Error(
      'No valid version candidates found from the specified version sources. ' +
        'Ensure at least one source provides a valid semver version (major.minor.patch or major.minor.patch.revision).'
    );
  }

  // Select highest version
  let winner = candidates[0];
  for (let i = 1; i < candidates.length; i++) {
    if (compareSemver(candidates[i].version, winner.version) > 0) {
      winner = candidates[i];
    }
  }

  platform.writeExternalOutput(`Resolved version    : ${winner.version} (from ${winner.source})`, {
    source: winner.source === 'manifest' || winner.source === 'vsix' ? 'repository' : 'remote',
  });

  // Set outputs
  const currentVersion = marketplaceVersion ?? winner.version;
  platform.setVariable('currentVersion', currentVersion, false, true);
  platform.setVariable('proposedVersion', winner.version, false, true);

  return {
    currentVersion,
    proposedVersion: winner.version,
    version: winner.version,
    source: winner.source,
  };
}
