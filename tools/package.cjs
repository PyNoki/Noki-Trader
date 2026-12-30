'use strict';
// Node 24, no install step. Run from any directory with an optional output path.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { crc32 } = require('node:zlib');
const root = path.resolve(__dirname, '..');
const product = 'TradeDashboard';

function read(name) {
  const file = path.join(root, name);
  if (!fs.lstatSync(file).isFile()) throw Error('Expected a regular file: ' + name);
  return fs.readFileSync(file);
}

function channel() {
  const source = process.env.GITHUB_REPOSITORY;
  const repository = source ?? JSON.parse(read('channel.json')).repository;
  const localOnly = source === undefined && repository === '';
  const valid = /^(?![^/]*--)[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?\/(?!\.+$)[a-z0-9_.-]{1,100}$/i;
  if (!localOnly && (typeof repository !== 'string' || !valid.test(repository))) {
    throw Error('Expected a GitHub repository in owner/repo format');
  }
  return Buffer.from(JSON.stringify({ repository }) + '\n');
}

// Classic ZIP, stored entries. Fixed DOS dates and sorted ASCII names make
// identical source bytes reproducible across platforms and time zones.
function archive(files) {
  const entries = [], directory = [];
  let offset = 0;
  for (const [file, data] of files) {
    const name = Buffer.from(product + '/' + file);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(33, 12); // 1980-01-01
    header.writeUInt32LE(crc32(data), 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(name.length, 26);
    const index = Buffer.alloc(46);
    index.writeUInt32LE(0x02014b50, 0);
    index.writeUInt16LE(20, 4);
    header.copy(index, 6, 4); // shared version, flags, dates, CRC and sizes
    index.writeUInt32LE(offset, 42);
    entries.push(header, name, data);
    directory.push(index, name);
    offset += header.length + name.length + data.length;
  }
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...entries, central, end]);
}

function main(args) {
  if (args.length > 1) throw Error('Usage: node tools/package.cjs [output-directory]');
  const output = path.resolve(args[0] || path.dirname(root));
  const manifest = JSON.parse(read('manifest.json'));
  const { version } = manifest;
  if (typeof version !== 'string' || !/^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){2,3}$/.test(version) ||
      !/[1-9]/.test(version) || version.split('.').some(v => +v > 65535)) {
    throw Error('Invalid manifest version');
  }

  // Keep this list explicit so scratch scripts and local settings cannot ship.
  const names = new Set(['manifest.json', 'README.md', 'channel.json', 'bridge.js',
    'dashboard.html', 'desk.css', 'desk.js', 'engine.js', 'feed.js', 'links.js', 'session.js', 'worker.js']);
  for (const file of ['backup.js', 'live-control.js', 'trade-host.js', 'updates.js', 'update-panel.js', 'desktop-client.js', 'localhost-bridge.js', 'desktop-panel.js']) names.add(file);
  const icons = path.join(root, 'icons');
  if (!fs.lstatSync(icons).isDirectory()) throw Error('Expected a regular icons directory');
  for (const file of fs.readdirSync(icons)) {
    if (/^[a-z0-9_-][a-z0-9_.-]*\.png$/i.test(file)) names.add('icons/' + file);
  }
  for (const file of [manifest.background.service_worker, ...Object.values(manifest.icons),
    ...manifest.content_scripts.flatMap(({ js = [], css = [] }) => [...js, ...css])]) {
    if (!names.has(file)) throw Error('Missing or unapproved manifest asset: ' + file);
  }
  const zip = archive([...names].sort().map(file => [file, file === 'channel.json' ? channel() : read(file)]));
  const filename = product + '-' + version + '.zip';
  const sha256 = createHash('sha256').update(zip).digest('hex');
  fs.mkdirSync(output, { recursive: true });
  fs.writeFileSync(path.join(output, filename), zip);
  fs.writeFileSync(path.join(output, 'SHA256SUMS.txt'), sha256 + '  ' + filename + '\n');
  fs.writeFileSync(path.join(output, 'latest.json'), JSON.stringify({ version, sha256 }) + '\n');
  console.log(path.join(output, filename), sha256);
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
