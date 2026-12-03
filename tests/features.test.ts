import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  extractMajorVersion,
  isMajorVersionJump,
  isPluginSource,
  matchesGameVersion,
  PLUGIN_SOURCES,
  type PluginVersion,
  spigetSupportsLoader,
} from '../frontend/src/lib/catalogRules.ts';
import { jarStem, matchConfigFolder } from '../frontend/src/lib/configFolders.ts';
import {
  type DependencyCheckPlugin,
  findMissingDependencies,
  type ResolvedDependencyMeta,
  unresolvedDependencyRefs,
} from '../frontend/src/lib/dependencies.ts';
import { isAllowedDownload } from '../frontend/src/lib/fileRules.ts';
import { isProjectBlocked, normalizePolicyEntry, parsePolicyEntry } from '../frontend/src/lib/policy.ts';
import {
  applyPinnedChange,
  isPluginPinned,
  parseStateFile,
  renamePinnedEntry,
  serializeStateFile,
} from '../frontend/src/lib/stateFormat.ts';
import { newestCandidate } from '../frontend/src/lib/updates-core.ts';

describe('pinned state serialization & helpers', () => {
  const sha = 'a'.repeat(64);

  it('round-trips pinned entries and spiget install records cleanly', () => {
    const raw = serializeStateFile({
      override: null,
      setAt: null,
      installed: [{ source: 'spiget', file: 'Vault-1.7.3.jar', sha256: sha, project: '34315', version: '344916' }],
      pinned: ['worldedit-7.3.jar', 'modrinth:luckperms'],
    });
    assert.ok(raw);
    const { state, problem } = parseStateFile(raw);
    assert.equal(problem, null);
    assert.equal(state.installed.length, 1);
    assert.equal(state.installed[0].source, 'spiget');
    assert.deepEqual(state.pinned, ['worldedit-7.3.jar', 'modrinth:luckperms']);
  });

  it('preserves backwards compatibility when pinned or source is absent', () => {
    const legacy = JSON.stringify({
      installed: [{ file: 'ViaVersion.jar', sha256: sha, project: '31', version: '100' }],
    });
    const { state, problem } = parseStateFile(legacy);
    assert.equal(problem, null);
    assert.deepEqual(state.pinned, []);
    assert.equal(state.installed.length, 1);
    assert.equal(state.installed[0].source, undefined);
  });

  it('matches pinned plugins by jar filename or project key and updates pins cleanly', () => {
    let pinned = applyPinnedChange([], 'WorldEdit-7.3.JAR', true);
    pinned = applyPinnedChange(pinned, 'modrinth:LuckPerms', true);
    assert.deepEqual(pinned, ['worldedit-7.3.jar', 'modrinth:luckperms']);

    assert.ok(isPluginPinned(pinned, 'WorldEdit-7.3.jar'));
    assert.ok(isPluginPinned(pinned, 'LuckPerms-Bukkit.jar', 'modrinth:luckperms'));
    assert.equal(isPluginPinned(pinned, 'EssentialsX.jar', 'modrinth:essentialsx'), false);

    const renamed = renamePinnedEntry(pinned, 'WorldEdit-7.3.jar', 'WorldEdit-7.4.jar');
    assert.ok(isPluginPinned(renamed, 'WorldEdit-7.4.jar'));
    assert.equal(isPluginPinned(renamed, 'WorldEdit-7.3.jar'), false);

    const unpinned = applyPinnedChange(renamed, 'worldedit-7.4.jar', false);
    assert.deepEqual(unpinned, ['modrinth:luckperms']);
  });
});

describe('SpigotMC (Spiget) source & compatibility rules', () => {
  it('registers spiget as a plugin source with allowed CDN download hosts', () => {
    assert.ok(PLUGIN_SOURCES.includes('spiget'));
    assert.ok(isPluginSource('spiget'));
    assert.ok(isAllowedDownload('spiget', 'https://cdn.spiget.org/file/spiget-resources/34315.jar'));
    assert.ok(isAllowedDownload('spiget', 'https://api.spiget.org/v2/resources/34315/download'));
    assert.equal(isAllowedDownload('spiget', 'http://cdn.spiget.org/file/spiget-resources/34315.jar'), false);
    assert.equal(isAllowedDownload('spiget', 'https://spigotmc.org/resources/34315/download'), false);
    assert.equal(isAllowedDownload('spiget', 'https://evil.com/34315.jar'), false);
  });

  it('supports Bukkit/Spigot/Paper/Purpur/Folia/BungeeCord/Waterfall but not Velocity or Sponge', () => {
    for (const loader of ['paper', 'purpur', 'spigot', 'bukkit', 'folia', 'bungeecord', 'waterfall'] as const) {
      assert.ok(spigetSupportsLoader(loader), `${loader} should be supported`);
    }
    assert.equal(spigetSupportsLoader('velocity'), false);
    assert.equal(spigetSupportsLoader('sponge'), false);
  });

  it('matches Spiget major.minor testedVersions and empty lists against patch MC versions', () => {
    assert.ok(matchesGameVersion('spiget', ['1.20', '1.21'], '1.21.4'));
    assert.ok(matchesGameVersion('spiget', [], '1.21.4'));
    assert.equal(matchesGameVersion('spiget', ['1.19', '1.20'], '1.21.4'), false);
    // Modrinth/Hangar remain exact-match only.
    assert.equal(matchesGameVersion('modrinth', ['1.21'], '1.21.4'), false);
    assert.equal(matchesGameVersion('hangar', [], '1.21.4'), false);
  });

  it('detects newer Spiget versions cleanly', () => {
    const oldVer: PluginVersion = {
      source: 'spiget',
      id: '100',
      projectId: '34315',
      name: '1.7.2',
      versionNumber: '1.7.2',
      channel: 'release',
      loaders: ['spigot', 'bukkit', 'paper', 'purpur'],
      gameVersions: ['1.20', '1.21'],
      downloads: 500,
      published: '2025-01-01T00:00:00Z',
      file: {
        url: null,
        externalUrl: 'https://www.spigotmc.org/resources/34315/history',
        filename: 'Vault-1.7.2.jar',
        size: 0,
        hashes: {},
        fingerprint: null,
      },
      platformFiles: null,
      dependencies: [],
    };
    const newVer: PluginVersion = {
      ...oldVer,
      id: '101',
      name: '1.7.3',
      versionNumber: '1.7.3',
      published: '2026-01-01T00:00:00Z',
      file: {
        url: 'https://cdn.spiget.org/file/spiget-resources/34315.jar',
        externalUrl: null,
        filename: 'Vault-1.7.3.jar',
        size: 270000,
        hashes: {},
        fingerprint: null,
      },
    };

    const candidate = newestCandidate(oldVer, [newVer, oldVer], {
      loader: 'paper',
      gameVersion: '1.21.4',
      channels: ['release'],
    });
    assert.equal(candidate?.id, '101');
  });
});

describe('missing-dependency detection', () => {
  const makeVersion = (overrides: Partial<PluginVersion>): PluginVersion => ({
    source: 'modrinth',
    id: 'v1',
    projectId: 'p-shop',
    name: '1.0',
    versionNumber: '1.0',
    channel: 'release',
    loaders: ['paper'],
    gameVersions: ['1.21.4'],
    downloads: 100,
    published: '2026-01-01T00:00:00Z',
    file: null,
    platformFiles: null,
    dependencies: [],
    ...overrides,
  });

  it('flags missing and disabled required dependencies while cross-matching installed plugins by name/slug', () => {
    const shop: DependencyCheckPlugin = {
      fileName: 'QuickShop.jar',
      jarName: 'QuickShop.jar',
      enabled: true,
      project: { source: 'modrinth', id: 'p-shop', slug: 'quickshop', title: 'QuickShop' },
      version: makeVersion({
        dependencies: [
          { projectId: 'p-vault', name: null, kind: 'required', externalUrl: null, platform: null },
          { projectId: 'p-papi', name: null, kind: 'required', externalUrl: null, platform: null },
          { projectId: 'p-proto', name: null, kind: 'required', externalUrl: null, platform: null },
          { projectId: 'p-opt', name: null, kind: 'optional', externalUrl: null, platform: null },
          { projectId: 'p-shop', name: null, kind: 'required', externalUrl: null, platform: null },
        ],
      }),
    };
    // Vault is installed from SpigotMC (different source & id, matched by normalized name/jar stem!).
    const vaultSpiget: DependencyCheckPlugin = {
      fileName: 'Vault-1.7.3.jar',
      jarName: 'Vault-1.7.3.jar',
      enabled: true,
      project: { source: 'spiget', id: '34315', slug: 'vault', title: 'Vault' },
      version: null,
    };
    // PlaceholderAPI is installed, but disabled.
    const papiDisabled: DependencyCheckPlugin = {
      fileName: 'PlaceholderAPI-2.11.jar.disabled',
      jarName: 'PlaceholderAPI-2.11.jar',
      enabled: false,
      project: { source: 'modrinth', id: 'p-papi', slug: 'placeholderapi', title: 'PlaceholderAPI' },
      version: null,
    };

    const refs = unresolvedDependencyRefs([shop, vaultSpiget, papiDisabled], 'paper');
    assert.deepEqual(
      refs.map((r) => r.projectId),
      ['p-vault', 'p-papi', 'p-proto'],
    );

    const resolved = new Map<string, ResolvedDependencyMeta>([
      ['modrinth:p-vault', { title: 'Vault', slug: 'vault', iconUrl: null }],
      ['modrinth:p-papi', { title: 'PlaceholderAPI', slug: 'placeholderapi', iconUrl: null }],
      ['modrinth:p-proto', { title: 'ProtocolLib', slug: 'protocollib', iconUrl: null }],
    ]);

    const missing = findMissingDependencies([shop, vaultSpiget, papiDisabled], 'paper', resolved);
    const shopMissing = missing.get('QuickShop.jar') ?? [];
    assert.equal(shopMissing.length, 2);
    assert.deepEqual(
      shopMissing.map((d) => ({ name: d.name, status: d.status })),
      [
        { name: 'PlaceholderAPI', status: 'disabled' },
        { name: 'ProtocolLib', status: 'missing' },
      ],
    );
  });

  it('ignores disabled plugins and respects Hangar platform dependencies', () => {
    const disabledPlugin: DependencyCheckPlugin = {
      fileName: 'Shop.jar.disabled',
      jarName: 'Shop.jar',
      enabled: false,
      project: { source: 'hangar', id: '10', slug: 'shop', title: 'Shop' },
      version: makeVersion({
        source: 'hangar',
        projectId: '10',
        dependencies: [{ projectId: '20', name: 'Vault', kind: 'required', externalUrl: null, platform: 'paper' }],
      }),
    };
    assert.equal(findMissingDependencies([disabledPlugin], 'paper').size, 0);

    const velocityPlugin: DependencyCheckPlugin = {
      fileName: 'ProxyChat.jar',
      jarName: 'ProxyChat.jar',
      enabled: true,
      project: { source: 'hangar', id: '11', slug: 'proxychat', title: 'ProxyChat' },
      version: makeVersion({
        source: 'hangar',
        projectId: '11',
        dependencies: [
          { projectId: '20', name: 'Vault', kind: 'required', externalUrl: null, platform: 'paper' },
          { projectId: '30', name: 'LuckPerms', kind: 'required', externalUrl: null, platform: 'velocity' },
        ],
      }),
    };
    const velocityMissing = findMissingDependencies([velocityPlugin], 'velocity').get('ProxyChat.jar') ?? [];
    assert.deepEqual(
      velocityMissing.map((d) => d.name),
      ['LuckPerms'],
    );
  });
});

describe('config folder matching', () => {
  const dirs = ['LuckPerms', 'Essentials', 'WorldGuard', 'PlaceholderAPI', 'bStats'];

  it('strips platform and version suffixes from jar stems', () => {
    assert.equal(jarStem('LuckPerms-Bukkit-5.4.145.jar'), 'LuckPerms');
    assert.equal(jarStem('WorldGuard-7.0.9.jar'), 'WorldGuard');
    assert.equal(jarStem('Vault.jar'), 'Vault');
  });

  it('matches plugins to subdirectories case-insensitively and via normalization', () => {
    assert.equal(
      matchConfigFolder(
        { jarName: 'LuckPerms-Bukkit-5.4.145.jar', project: { title: 'LuckPerms', slug: 'luckperms' } },
        dirs,
      ),
      'LuckPerms',
    );
    assert.equal(
      matchConfigFolder(
        { jarName: 'EssentialsX-2.20.1.jar', project: { title: 'EssentialsX', slug: 'essentialsx' } },
        dirs,
      ),
      'Essentials',
    );
    assert.equal(matchConfigFolder({ jarName: 'world-guard-7.0.jar', project: null }, dirs), 'WorldGuard');
    assert.equal(matchConfigFolder({ jarName: 'UnknownPlugin-1.0.jar', project: null }, dirs), null);
  });
});

describe('major-version bump detection', () => {
  it('detects major-version jumps cleanly without false positives', () => {
    assert.equal(extractMajorVersion('v2.1.0'), 2);
    assert.equal(extractMajorVersion('worldedit-bukkit-7.4.6'), 7);
    assert.equal(extractMajorVersion('SNAPSHOT'), null);

    assert.equal(isMajorVersionJump('1.9.4', '2.0.0'), true);
    assert.equal(isMajorVersionJump('v1.2.3', 'v2.0.0-beta.1'), true);
    assert.equal(isMajorVersionJump('worldedit-bukkit-7.4.6', 'worldedit-bukkit-8.0.0'), true);

    assert.equal(isMajorVersionJump('1.9.4', '1.10.0'), false);
    assert.equal(isMajorVersionJump('2.0.0', '1.9.9'), false);
    assert.equal(isMajorVersionJump('2.0.0', '2.0.1'), false);
    assert.equal(isMajorVersionJump(null, '2.0.0'), false);
    assert.equal(isMajorVersionJump('build-42', 'build-43'), false);
  });
});

describe('admin policy helpers', () => {
  it('validates and normalizes source:id policy entries', () => {
    assert.equal(normalizePolicyEntry(' Modrinth:WorldEdit '), 'modrinth:worldedit');
    assert.equal(normalizePolicyEntry('Hangar:ViaVersion/ViaVersion'), 'hangar:viaversion/viaversion');
    assert.equal(normalizePolicyEntry('SPIGET:34315'), 'spiget:34315');
    assert.deepEqual(parsePolicyEntry('curseforge:31043'), { source: 'curseforge', id: '31043' });

    for (const bad of ['', 'worldedit', 'unknown:123', 'modrinth:', 'modrinth:a/b', 'hangar:a/b/c']) {
      assert.equal(normalizePolicyEntry(bad), null, bad);
    }
  });

  it('matches blocked projects by id, slug, or Hangar author/slug', () => {
    const blocked = ['modrinth:worldedit', 'curseforge:31043', 'hangar:viaversion/viaversion', 'spiget:34315'];
    assert.ok(isProjectBlocked(blocked, { source: 'modrinth', id: '1u6U3', slug: 'WorldEdit' }));
    assert.ok(isProjectBlocked(blocked, { source: 'curseforge', id: '31043', slug: 'worldedit' }));
    assert.ok(isProjectBlocked(blocked, { source: 'hangar', id: '31', slug: 'ViaVersion', author: 'ViaVersion' }));
    assert.ok(isProjectBlocked(blocked, { source: 'spiget', id: '34315', slug: 'vault' }));
    assert.equal(isProjectBlocked(blocked, { source: 'modrinth', id: 'abc', slug: 'luckperms' }), false);
  });
});
