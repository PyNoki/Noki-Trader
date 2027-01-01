// Recovery is deliberately read-only. Never create a second AMO submission.
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const api = new URL('https://addons.mozilla.org/api/v5/');
const id = 'noki-trader@pynoki.github.io';

export async function retrieve(client, version) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('Invalid version.');
  const url = new URL(`addons/addon/${id}/versions/${version}/`, api);
  const response = await client.fetch(url, 'GET');
  if (!response.ok) throw Error(`Mozilla version lookup failed (HTTP ${response.status}).`);
  const result = await response.json();
  const file = result.file;
  if (result.version !== version || result.channel !== 'unlisted' || result.is_disabled ||
      file?.status !== 'public') throw Error('No approved unlisted version available.');
  const download = new URL(file.url);
  if (download.origin !== api.origin || download.username || download.password ||
      !Number.isSafeInteger(file.size) || file.size < 1 || file.size > 8 * 1024 * 1024 ||
      !/^sha256:[0-9a-f]{64}$/.test(file.hash)) throw Error('Unexpected Mozilla download metadata.');
  const xpi = await client.fetch(download, 'GET');
  if (!xpi.ok) throw Error(`Mozilla download failed (HTTP ${xpi.status}).`);
  const bytes = Buffer.from(await xpi.arrayBuffer());
  if (bytes.length !== file.size || 'sha256:' + createHash('sha256').update(bytes).digest('hex') !== file.hash) {
    throw Error('Signed download does not match Mozilla metadata.');
  }
  return bytes;
}

export async function loadClient(prefix) {
  // Reuse the exact web-ext client installed by the signing workflow.
  return import(pathToFileURL(join(prefix, 'node_modules/web-ext/lib/util/submit-addon.js')));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { RUNNER_TEMP, WEB_EXT_API_KEY: apiKey, WEB_EXT_API_SECRET: apiSecret, VERSION } = process.env;
  if (!apiKey || !apiSecret) throw Error('Missing Mozilla credentials.');
  const { default: Client, JwtApiAuth } = await loadClient(join(RUNNER_TEMP, 'lint'));
  const client = new Client({ apiAuth: new JwtApiAuth({ apiKey, apiSecret }), baseUrl: api });
  const bytes = await retrieve(client, VERSION);
  await writeFile('dist/NokiTrader-Firefox.xpi', bytes, { flag: 'wx' });
  console.log(`Retrieved Mozilla-signed Firefox connector v${VERSION}.`);
}
