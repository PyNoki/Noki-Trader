'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { crc32 } = require('node:zlib');
const project = path.resolve(__dirname, '..');

function fixture(t) {
  const tmp = fs.mkdtempDisposableSync(path.join(os.tmpdir(), 'trade-dashboard-'));
  t.after(() => tmp.remove());
  const root = path.join(tmp.path, 'extension');
  fs.mkdirSync(path.join(root, 'tools'), { recursive: true });
  fs.copyFileSync(path.join(project, 'tools/package.cjs'), path.join(root, 'tools/package.cjs'));
  fs.cpSync(path.join(project, 'icons'), path.join(root, 'icons'), { recursive: true });
  const files = fs.readdirSync(project).filter(name => /\.(js|html|css)$/.test(name));
  for (const name of [...files, 'manifest.json', 'README.md']) {
    fs.copyFileSync(path.join(project, name), path.join(root, name));
  }
  fs.writeFileSync(path.join(root, 'channel.json'), '{"repository":""}');
  const { version } = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json')));
  function run(args = [], repository) {
    const env = { ...process.env };
    delete env.GITHUB_REPOSITORY;
    if (repository !== undefined) env.GITHUB_REPOSITORY = repository;
    const result = spawnSync(process.execPath, [path.join(root, 'tools/package.cjs'), ...args], {
      cwd: tmp.path, encoding: 'utf8', env,
    });
    if (result.error) throw result.error;
    return result;
  }
  return { root, output: tmp.path, version, name: 'TradeDashboard-' + version + '.zip', run };
}

// Read the ZIP directory, follow offsets and check each stored file's checksum.
function entries(zip) {
  const end = zip.length - 22;
  assert.equal(zip.readUInt32LE(end), 0x06054b50);
  let i = zip.readUInt32LE(end + 16);
  assert.equal(i + zip.readUInt32LE(end + 12), end);
  const files = new Map();
  while (i < end) {
    assert.equal(zip.readUInt32LE(i), 0x02014b50);
    assert.equal(zip.readUInt16LE(i + 10), 0);
    const length = zip.readUInt16LE(i + 28);
    const name = zip.toString('utf8', i + 46, i + 46 + length);
    const local = zip.readUInt32LE(i + 42);
    assert.equal(zip.readUInt32LE(local), 0x04034b50);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    assert.equal(zip.toString('utf8', local + 30, start), name);
    const content = zip.subarray(start, start + zip.readUInt32LE(i + 24));
    assert.equal(crc32(content), zip.readUInt32LE(i + 16));
    assert.match(name, /^TradeDashboard\/(?:icons\/)?[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/);
    files.set(name.slice('TradeDashboard/'.length), content);
    i += 46 + length + zip.readUInt16LE(i + 30) + zip.readUInt16LE(i + 32);
  }
  assert.equal(i, end);
  assert.equal(files.size, zip.readUInt16LE(end + 10));
  return files;
}

test('default build ships only runtime files and matching release metadata', t => {
  const { root, output, version, name, run } = fixture(t);
  for (const file of ['scratch.js', 'personal.css', 'report.html', 'settings.json', 'icons/local.txt']) {
    fs.writeFileSync(path.join(root, file), 'excluded');
  }
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  const zip = fs.readFileSync(path.join(output, name));
  const files = entries(zip);
  assert.deepEqual(JSON.parse(files.get('channel.json')), { repository: '' });
  const expected = ['README.md', 'manifest.json', 'dashboard.html', 'desk.css', 'desk.js',
    'links.js', 'engine.js', 'worker.js', 'bridge.js', 'session.js', 'feed.js',
    ...['live-control.js', 'trade-host.js', 'backup.js', 'updates.js', 'update-panel.js', 'desktop-client.js', 'localhost-bridge.js', 'desktop-panel.js'].filter(file => fs.existsSync(path.join(root, file))),
    ...fs.readdirSync(path.join(root, 'icons')).filter(file => file.endsWith('.png')).map(file => 'icons/' + file)];
  assert.deepEqual([...files.keys()].sort(), [...expected, 'channel.json'].sort());
  for (const file of expected) assert.deepEqual(files.get(file), fs.readFileSync(path.join(root, file)));
  for (const [, src] of files.get('dashboard.html').toString().matchAll(/(?:src|href)=["']([\w./-]+\.(?:js|css|png))["']/g)) {
    assert(files.has(src), 'Missing dashboard asset ' + src);
  }
  for (const [, args] of files.get('worker.js').toString().matchAll(/importScripts\(([^)]*)\)/g)) {
    for (const [, src] of args.matchAll(/["']([^"']+)["']/g)) assert(files.has(src), 'Missing worker asset ' + src);
  }
  const sha256 = createHash('sha256').update(zip).digest('hex');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(output, 'latest.json'))), { version, sha256 });
  assert.equal(fs.readFileSync(path.join(output, 'SHA256SUMS.txt'), 'utf8'), sha256 + '  ' + name + '\n');
});

test('CI selects the repository in memory and output is reproducible from any cwd', t => {
  const { root, output, name, run } = fixture(t);
  const channel = path.join(root, 'channel.json');
  fs.writeFileSync(channel, '{"repository":"local/source","other":"never ship"}');
  const build = repo => {
    const result = run(['new folder'], repo);
    assert.equal(result.status, 0, result.stderr);
    return fs.readFileSync(path.join(output, 'new folder', name));
  };
  assert.deepEqual(JSON.parse(entries(build()).get('channel.json')), { repository: 'local/source' });
  const repo = 'example-org/project_name.v2';
  const first = build(repo);
  assert.deepEqual(JSON.parse(entries(first).get('channel.json')), { repository: repo });
  fs.utimesSync(path.join(root, 'README.md'), new Date(0), new Date(0));
  assert.deepEqual(first, build(repo));
  assert.equal(JSON.parse(fs.readFileSync(channel)).repository, 'local/source');
});

test('rejects malformed repository values, unsafe versions and extra arguments', t => {
  const { root, output, run } = fixture(t);
  for (const repo of ['https://example.com/user/repo', 'org/..', 'a/b/c', 'org/repo?token=value', 'bad--org/repo']) {
    assert.match(run(['dist'], repo).stderr, /owner\/repo/);
  }
  assert.match(run(['dist', 'extra']).stderr, /Usage:/);
  fs.writeFileSync(path.join(root, 'manifest.json'), JSON.stringify({ version: '../oops' }));
  assert.match(run(['dist']).stderr, /Invalid manifest version/);
  assert.equal(fs.existsSync(path.join(output, 'dist')), false);
});
