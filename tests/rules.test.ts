import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  compatibleVersions,
  fileAvailability,
  fileFor,
  hangarPlatformFor,
  type PluginVersion,
} from '../frontend/src/lib/catalogRules.ts';
import {
  isAllowedDownload,
  isValidJarName,
  jarNameOf,
  safeHref,
  temporaryUploadName,
} from '../frontend/src/lib/fileRules.ts';
import { stripHtmlIndentation } from '../frontend/src/lib/format.ts';
import { compatibleLoaders, runsOn } from '../frontend/src/lib/loaders.ts';
import {
  applyInstalledChange,
  parseStateFile,
  serializeStateFile,
  STATE_FILE_MAX_BYTES,
} from '../frontend/src/lib/stateFormat.ts';
import { newestCandidate } from '../frontend/src/lib/updates-core.ts';

describe('jar names', () => {
  it('accepts a single jar segment in any case', () => {
    assert.ok(isValidJarName('LuckPerms-Bukkit-5.4.jar'));
    assert.ok(isValidJarName('Essentials.JAR'));
  });

  it('rejects paths, dot files, control characters, sources jars and other types', () => {
    for (const name of [
      '',
      '../evil.jar',
      'sub/plugin.jar',
      'sub\\plugin.jar',
      '.hidden.jar',
      'bad\u0007name.jar',
      'plugin-sources.jar',
      'plugin.zip',
      'plugin.jar.disabled',
      `${'a'.repeat(252)}.jar`,
    ]) {
      assert.equal(isValidJarName(name), false, name);
    }
  });

  it('strips the disabled suffix case-insensitively', () => {
    assert.equal(jarNameOf('Foo.jar.disabled'), 'Foo.jar');
    assert.equal(jarNameOf('Foo.JAR.DISABLED'), 'Foo.JAR');
    assert.equal(jarNameOf('Foo.jar'), 'Foo.jar');
  });

  it('makes temporary upload names the backend accepts', () => {
    assert.match(temporaryUploadName(), /^\.mcpi-upload-[a-z0-9]{16}\.tmp$/);
  });
});

describe('download hosts', () => {
  it('allows only https on the exact CDN host of each source', () => {
    assert.ok(isAllowedDownload('modrinth', 'https://cdn.modrinth.com/data/abc/versions/1/a.jar'));
    assert.ok(isAllowedDownload('curseforge', 'https://edge.forgecdn.net/files/1/2/a.jar'));
    assert.ok(isAllowedDownload('curseforge', 'https://mediafilez.forgecdn.net/files/1/2/a.jar'));
    assert.ok(isAllowedDownload('hangar', 'https://hangarcdn.papermc.io/plugins/a/b/versions/1/PAPER/a.jar'));

    assert.equal(isAllowedDownload('modrinth', 'http://cdn.modrinth.com/a.jar'), false);
    assert.equal(isAllowedDownload('modrinth', 'https://cdn.modrinth.com.evil.example/a.jar'), false);
    assert.equal(isAllowedDownload('modrinth', 'https://cdn.modrinth.com:8443/a.jar'), false);
    assert.equal(isAllowedDownload('modrinth', 'https://user@cdn.modrinth.com/a.jar'), false);
    assert.equal(isAllowedDownload('modrinth', 'https://user:pass@cdn.modrinth.com/a.jar'), false);
    assert.equal(isAllowedDownload('modrinth', 'https://:pass@cdn.modrinth.com/a.jar'), false);
    assert.equal(isAllowedDownload('hangar', 'https://cdn.modrinth.com/a.jar'), false);
    assert.equal(isAllowedDownload('curseforge', 'not a url'), false);
  });

  it('keeps only http(s) links', () => {
    assert.equal(safeHref('https://example.com/x'), 'https://example.com/x');
    assert.equal(safeHref('javascript:alert(1)'), null);
    assert.equal(safeHref('data:text/html,hi'), null);
    assert.equal(safeHref('/api/client/servers/1'), null);
    assert.equal(safeHref(null), null);
  });
});

describe('HTML indentation stripping', () => {
  it('strips leading whitespace outside pre/code while preserving code blocks', () => {
    const html = [
      '    <div>',
      '      <p>Hello</p>',
      '      <pre><code>  function hi() {',
      '    return 1;',
      '  }</code></pre>',
      '      <p>Inline <code>  kept  </code>  after</p>',
      '    </div>',
    ].join('\n');
    assert.equal(
      stripHtmlIndentation(html),
      [
        '<div>',
        '<p>Hello</p>',
        '<pre><code>  function hi() {',
        '    return 1;',
        '  }</code></pre>',
        '<p>Inline <code>  kept  </code>  after</p>',
        '</div>',
      ].join('\n'),
    );
  });
});

describe('BungeeCord & Hangar Waterfall compatibility', () => {
  const waterfallFile = {
    url: 'https://hangarcdn.papermc.io/plugins/a/b/versions/2/WATERFALL/b.jar',
    externalUrl: null,
    filename: 'Plugin-2.0.jar',
    size: 1000,
    hashes: { sha256: 'b'.repeat(64) },
    fingerprint: null,
  };
  const waterfallVersion: PluginVersion = {
    source: 'hangar',
    id: '2',
    projectId: '10',
    name: '2.0.0',
    versionNumber: '2.0.0',
    channel: 'release',
    loaders: ['waterfall'],
    gameVersions: [],
    downloads: 10,
    published: '2026-06-01T00:00:00Z',
    file: waterfallFile,
    platformFiles: { waterfall: waterfallFile },
    dependencies: [],
  };

  it('accepts Waterfall builds on BungeeCord across loaders, catalog and updates', () => {
    assert.ok(compatibleLoaders('bungeecord').includes('waterfall'));
    assert.ok(runsOn(['waterfall'], 'bungeecord'));
    assert.ok(runsOn(['bungeecord'], 'waterfall'));
    assert.equal(runsOn(['waterfall'], 'velocity'), false);
    assert.equal(hangarPlatformFor('bungeecord'), 'waterfall');
    assert.equal(fileFor(waterfallVersion, 'bungeecord'), waterfallFile);
    assert.equal(compatibleVersions([waterfallVersion], 'bungeecord', null).length, 1);

    const oldVersion: PluginVersion = {
      ...waterfallVersion,
      id: '1',
      versionNumber: '1.0.0',
      published: '2026-01-01T00:00:00Z',
    };
    const update = newestCandidate(oldVersion, [waterfallVersion, oldVersion], {
      loader: 'bungeecord',
      gameVersion: null,
      channels: ['release'],
    });
    assert.equal(update?.id, '2');
  });
});

describe('Update candidate selection', () => {
  const makeVersion = (overrides: Partial<PluginVersion>): PluginVersion => ({
    source: 'hangar',
    id: '2',
    projectId: '1',
    name: '2.0',
    versionNumber: '2.0',
    channel: 'release',
    loaders: ['paper'],
    gameVersions: ['1.21.4'],
    downloads: 10,
    published: '2026-06-01T00:00:00Z',
    file: {
      url: 'https://hangarcdn.papermc.io/plugins/a/b/versions/2/PAPER/b.jar',
      externalUrl: null,
      filename: 'b.jar',
      size: 100,
      hashes: { sha256: 'a'.repeat(64) },
      fingerprint: null,
    },
    platformFiles: null,
    dependencies: [],
    ...overrides,
  });

  it('ignores candidates with empty gameVersions when a non-proxy MC version is known', () => {
    const current = makeVersion({ id: '1', published: '2026-01-01T00:00:00Z', gameVersions: ['1.21.4'] });
    const emptyVersions = makeVersion({ id: '2', published: '2026-06-01T00:00:00Z', gameVersions: [] });
    assert.equal(
      newestCandidate(current, [emptyVersions], { loader: 'paper', gameVersion: '1.21.4', channels: ['release'] }),
      null,
    );
    // When the server MC version is unknown, it still matches.
    assert.equal(
      newestCandidate(current, [emptyVersions], { loader: 'paper', gameVersion: null, channels: ['release'] })?.id,
      '2',
    );
  });

  it('skips versions with none availability', () => {
    const current = makeVersion({ id: '1', published: '2026-01-01T00:00:00Z' });
    const unavailable = makeVersion({
      id: '3',
      published: '2026-07-01T00:00:00Z',
      file: { url: null, externalUrl: null, filename: 'c.jar', size: 0, hashes: {}, fingerprint: null },
    });
    const downloadable = makeVersion({ id: '2', published: '2026-06-01T00:00:00Z' });
    assert.equal(fileAvailability('hangar', unavailable.file), 'none');
    assert.equal(
      newestCandidate(current, [unavailable, downloadable], {
        loader: 'paper',
        gameVersion: '1.21.4',
        channels: ['release'],
      })?.id,
      '2',
    );
  });

  it('detects Hangar updates when the installed version is older than the newest 250 versions', () => {
    const latest = makeVersion({ id: '500', published: '2026-06-01T00:00:00Z' });
    const older = makeVersion({ id: '400', published: '2026-03-01T00:00:00Z' });
    const update = newestCandidate(
      null,
      [older, latest],
      { loader: 'paper', gameVersion: '1.21.4', channels: ['release'] },
      '10',
    );
    assert.equal(update?.id, '500');
  });
});

describe('state file', () => {
  const sha = 'a'.repeat(64);

  it('round-trips the override and install records', () => {
    const raw = serializeStateFile({
      override: { software: 'folia', minecraftVersion: '1.21.4', loaderVersion: null },
      setAt: '2026-11-24T10:00:00.000Z',
      installed: [{ file: 'ViaVersion.jar', sha256: sha, project: '31', version: '34581' }],
      pinned: [],
    });
    assert.ok(raw);
    const { state, problem } = parseStateFile(raw);
    assert.equal(problem, null);
    assert.deepEqual(state.override, { software: 'folia', minecraftVersion: '1.21.4', loaderVersion: null });
    assert.equal(state.setAt, '2026-11-24T10:00:00.000Z');
    assert.equal(state.installed.length, 1);
    assert.deepEqual(state.pinned, []);
  });

  it('serializes to nothing when there is nothing to keep', () => {
    assert.equal(serializeStateFile({ override: null, setAt: null, installed: [], pinned: [] }), null);
  });

  it('reports invalid overrides and drops broken records', () => {
    const { state, problem } = parseStateFile(
      JSON.stringify({
        override: { software: 'craftbukkit-9000' },
        installed: [{ file: 'a.jar', sha256: 'short', project: '1', version: '2' }, { nonsense: true }],
      }),
    );
    assert.equal(problem, 'invalid');
    assert.equal(state.override, null);
    assert.deepEqual(state.installed, []);

    assert.equal(parseStateFile('not json').problem, 'invalid');
    assert.equal(parseStateFile('[]').problem, 'invalid');
    assert.equal(parseStateFile(' '.repeat(STATE_FILE_MAX_BYTES + 1)).problem, 'too_large');
  });

  it('updates installed records atomically with case-insensitive jar matching', () => {
    const initial = [
      { file: 'ViaVersion.jar', sha256: sha, project: '31', version: '1' },
      { file: 'Other.jar', sha256: 'b'.repeat(64), project: '99', version: '2' },
    ];
    const replaced = applyInstalledChange(initial, {
      remove: ['viaversion.JAR'],
      add: { file: 'ViaVersion-5.jar', sha256: 'c'.repeat(64), project: '31', version: '2' },
    });
    assert.deepEqual(
      replaced.map((entry) => entry.file),
      ['Other.jar', 'ViaVersion-5.jar'],
    );

    const sameNameDifferentCase = applyInstalledChange(initial, {
      add: { file: 'viaversion.jar', sha256: 'd'.repeat(64), project: '31', version: '3' },
    });
    assert.equal(sameNameDifferentCase.length, 2);
    assert.equal(sameNameDifferentCase.find((e) => e.project === '31')?.version, '3');
  });
});
