const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { join } = require('node:path');
const helper = import('../tools/Get-SignedFirefox.mjs');

const version = '0.5.0';
const body = Buffer.from('test signed file');
const file = {
  status: 'public', url: 'https://addons.mozilla.org/firefox/downloads/file/123/connector.xpi',
  size: body.length, hash: 'sha256:' + createHash('sha256').update(body).digest('hex')
};
const metadata = { version, channel: 'unlisted', file };

async function simulate(result, content = body, allowDownload = false) {
  const { retrieve } = await helper;
  let calls = 0;
  return retrieve({ async fetch(url, method) {
    assert.equal(method, 'GET');
    if (++calls === 1) {
      assert.equal(url.href, 'https://addons.mozilla.org/api/v5/addons/addon/noki-trader@pynoki.github.io/versions/0.5.0/');
      return Response.json(result);
    }
    assert.ok(allowDownload);
    assert.equal(url.href, file.url);
    return new Response(content);
  } }, version);
}

test('retrieves only the requested signed version without submitting', async () => {
  assert.deepEqual(await simulate(metadata, body, true), body);
  await assert.rejects(simulate(metadata, Buffer.alloc(body.length), true), /does not match/);
  await assert.rejects(simulate(metadata, Buffer.alloc(0), true), /does not match/);
});

test('blocks incorrect versions, unsigned files and external links before downloading', async () => {
  for (const change of [{version:'0.6.0'}, {channel:'listed'}, {is_disabled:true},
    {file:{...file,status:'unreviewed'}}, {file:{...file,url:'https://example.org/a.xpi'}},
    {file:{...file,hash:''}}, {file:{...file,size:9000000}}]) {
    await assert.rejects(simulate({...metadata, ...change}), /No approved|Unexpected Mozilla/);
  }
});

test('web-ext recovery client is present in the Firefox job', {skip: !process.env.FIREFOX_CLIENT_PREFIX}, async () => {
  const { loadClient } = await helper;
  const {default: Client, JwtApiAuth} = await loadClient(join(process.env.FIREFOX_CLIENT_PREFIX));
  assert.equal(typeof Client.prototype.fetch, 'function');
  assert.equal(typeof JwtApiAuth, 'function');
});
