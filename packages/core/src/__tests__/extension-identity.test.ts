import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { resolvePublisherId } from '../extension-identity.js';
import { createIdentityVsix } from './helpers/create-test-vsix.js';
import { MockPlatformAdapter } from './helpers/mock-platform.js';

describe('resolvePublisherId', () => {
  let platform: MockPlatformAdapter;
  let testDir: string;

  async function writeManifest(fileName: string, manifest: Record<string, unknown>) {
    await writeFile(join(testDir, fileName), JSON.stringify(manifest), 'utf-8');
  }

  beforeEach(async () => {
    platform = new MockPlatformAdapter();
    testDir = await mkdtemp(join(tmpdir(), 'resolve-publisher-'));
  });

  afterEach(async () => {
    await rm(testDir, { recursive: true, force: true });
  });

  it('reads the publisher from a VSIX', async () => {
    const vsix = await createIdentityVsix({ publisher: 'publisher-from-vsix' });

    try {
      await expect(resolvePublisherId({ vsixFile: vsix.vsixFile }, platform)).resolves.toBe(
        'publisher-from-vsix'
      );
    } finally {
      await vsix.cleanup();
    }
  });

  it('prefers the VSIX over a manifest', async () => {
    const vsix = await createIdentityVsix({ publisher: 'publisher-from-vsix' });
    await writeManifest('vss-extension.json', { publisher: 'publisher-from-manifest', id: 'ext' });

    try {
      await expect(
        resolvePublisherId(
          { vsixFile: vsix.vsixFile, rootFolder: testDir, manifestGlobs: ['vss-extension.json'] },
          platform
        )
      ).resolves.toBe('publisher-from-vsix');
    } finally {
      await vsix.cleanup();
    }
  });

  it('reads the publisher from the manifest globs', async () => {
    await writeManifest('custom-manifest.json', {
      publisher: 'publisher-from-manifest',
      id: 'ext',
    });

    await expect(
      resolvePublisherId({ rootFolder: testDir, manifestGlobs: ['custom-manifest.json'] }, platform)
    ).resolves.toBe('publisher-from-manifest');
  });

  it('falls back to vss-extension.json when the glob list is empty', async () => {
    await writeManifest('vss-extension.json', {
      publisher: 'default-manifest-publisher',
      id: 'ext',
    });

    await expect(
      resolvePublisherId({ rootFolder: testDir, manifestGlobs: [] }, platform)
    ).resolves.toBe('default-manifest-publisher');
  });

  it('lets the overrides file replace the manifest publisher like publish does', async () => {
    await writeManifest('vss-extension.json', { publisher: 'publisher-from-manifest', id: 'ext' });
    const overridesFile = join(testDir, 'overrides.json');
    await writeFile(overridesFile, JSON.stringify({ publisher: 'publisher-from-overrides' }));

    await expect(
      resolvePublisherId(
        { rootFolder: testDir, manifestGlobs: ['vss-extension.json'], overridesFile },
        platform
      )
    ).resolves.toBe('publisher-from-overrides');
  });

  it('returns undefined when no source identifies a publisher', async () => {
    await writeManifest('vss-extension.json', { publisher: 'ignored-without-globs', id: 'ext' });

    await expect(resolvePublisherId({ rootFolder: testDir }, platform)).resolves.toBeUndefined();
  });

  it('returns undefined when the manifest has no publisher', async () => {
    await writeManifest('vss-extension.json', { id: 'ext' });

    await expect(
      resolvePublisherId({ rootFolder: testDir, manifestGlobs: [] }, platform)
    ).resolves.toBeUndefined();
  });

  it('surfaces a missing manifest instead of guessing', async () => {
    await expect(
      resolvePublisherId({ rootFolder: testDir, manifestGlobs: ['missing.json'] }, platform)
    ).rejects.toThrow('Extension manifest not found');
  });
});
