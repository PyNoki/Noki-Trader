'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { gzipSync } = require('node:zlib');
require('../links.js');
require('../engine.js');
require('../backup.js');

const backup = globalThis.TradeBackup;
const blank = globalThis.TradeEngine.blank;
const prefix = 'https://pathofexile2.com/trade/search/poe2/Example/';
const search = name => prefix + gzipSync(JSON.stringify({
  name, status: { option: 'available' }, filters: {
    trade_filters: { filters: { price: { max: 7, option: 'divine' } } },
  },
})).toString('base64url');

async function sample() {
  const s = blank();
  const first = await TradeLinks.parse(search('Greentusk'));
  s.presets.push({
    ...first, name: 'Weapons ⚔', id: 'private-id', previousUrl: prefix + 'prior',
    originalUrl: prefix + 'original', updated: 100, account: 'private-account',
  });
  s.settings = { enabled: false, spacing: 1000, globalGap: 2000, cap: 7 };
  s.auth = 'signedIn';
  s.slots['private-id'] = { tab: 4, status: 'live', document: 'private-document' };
  s.queue = ['private-id'];
  s.limited = true;
  s.group = 123;
  return s;
}

test('portable backup preserves names, editable queries and history only, with new IDs and no launch', async () => {
  const s = await sample();
  s.settings.extensionId = 'private-extension';
  const before = structuredClone(s);
  const text = backup.exportData(s);
  const data = JSON.parse(text);
  assert.deepEqual(s, before);
  assert.deepEqual(Object.keys(data).sort(), ['format', 'presets', 'settings', 'version']);
  assert.deepEqual(Object.keys(data.settings).sort(), ['cap', 'enabled', 'globalGap', 'spacing']);
  assert.deepEqual(Object.keys(data.presets[0]).sort(), ['name', 'originalUrl', 'previousUrl', 'url']);
  assert.doesNotMatch(text, /private-|signedIn|lastAt|updated|activity|document|retryAt|queue/);
  const target = blank();
  const runtime = structuredClone(target);
  assert.deepEqual(await backup.restore(target, '\ufeff' + text), { added: 1, existing: 0 });
  const [p] = target.presets;
  assert.notEqual(p.id, s.presets[0].id);
  assert.match(p.id, /^[a-f0-9-]{36}$/i);
  assert.equal(p.editable, true);
  assert.deepEqual(p.price, { min: null, max: 7, currency: 'divine' });
  assert.equal(p.liveUrl, s.presets[0].liveUrl);
  assert.equal(backup.exportData(target), text);
  assert.deepEqual({ ...target, presets: [], settings: runtime.settings }, runtime);
});

test('merges canonical links across domains, deduplicates the file and preserves existing settings and runtime', async () => {
  const target = await sample();
  const before = structuredClone(target);
  const incoming = JSON.parse(backup.exportData(target));
  incoming.settings.cap = 30;
  const old = incoming.presets[0];
  old.name = 'Replacement';
  old.url = old.url.replace('pathofexile2.com/trade/', 'www.pathofexile.com/trade2/') + '/live';
  const next = { name: 'New', url: prefix + 'another', previousUrl: '', originalUrl: prefix + 'another' };
  incoming.presets.push(next, { ...next, url: next.url + '/live' });
  const text = JSON.stringify(incoming);
  assert.deepEqual(await backup.restore(target, text), { added: 1, existing: 2 });
  assert.deepEqual({ ...target, presets: target.presets.slice(0, 1) }, before);
  assert.equal(target.presets[1].name, 'New');
  assert.equal(target.presets[1].liveUrl, next.url + '/live');
  assert.notEqual(target.presets[0].id, target.presets[1].id);
  const after = structuredClone(target);
  assert.deepEqual(await backup.restore(target, text), { added: 0, existing: 3 });
  assert.deepEqual(target, after);
});

test('rejects invalid current and history URLs, including duplicates, before making any changes', async () => {
  const source = await sample();
  for (const key of ['url', 'previousUrl', 'originalUrl']) {
    for (const invalid of ['https://example.org/ignored', 'javascript:void(0)', prefix + 'H4sI' + 'z'.repeat(35)]) {
      const data = JSON.parse(backup.exportData(source));
      data.presets.push({ ...data.presets[0], [key]: invalid });
      const target = blank();
      await assert.rejects(backup.restore(target, JSON.stringify(data)), /preset 2/i);
      assert.deepEqual(target, blank());
    }
  }
});

test('rejects malformed, overlong and unexpected inputs including forged IDs, settings and runtime keys', async () => {
  const original = await sample(), json = backup.exportData(original);
  const target = blank();
  const wrong = [
    o => { o.version = 2; }, o => { o.format = 'other'; }, o => { o.queue = ['fake']; },
    o => { o.presets[0].id = 'adopt'; }, o => { o.presets[0].name = ' '; },
    o => { o.presets[0].name = 'x'.repeat(121); }, o => { o.presets[0].previousUrl = {}; },
    o => { o.presets[0].originalUrl = ''; }, o => { o.presets = Array(501).fill(o.presets[0]); },
    o => { o.settings = null; }, o => { o.settings.cap = 31; }, o => { o.settings.cap = 0; },
    o => { o.settings.enabled = 1; }, o => { o.settings.spacing = 1.5; },
    o => { o.settings.spacing = '1000'; }, o => { o.settings.globalGap = -1; },
    o => { o.settings.globalGap = 120001; }, o => { o.settings.extra = 'unknown'; },
  ];
  for (const edit of wrong) {
    const data = JSON.parse(json);
    edit(data);
    await assert.rejects(backup.restore(target, JSON.stringify(data)));
    assert.deepEqual(target, blank());
  }
  for (const text of [null, '', '{}', 'null', '[]', '{', '{"__proto__":{},' + json.slice(1)]) {
    await assert.rejects(backup.restore(target, text));
  }
  await assert.rejects(backup.restore(target, '⚔'.repeat(backup.maxBytes / 2)), /MiB/);
  assert.deepEqual(target, blank());
});

test('validates settings even on a merge with an existing watchlist', async () => {
  const target = await sample();
  const before = structuredClone(target);
  const data = JSON.parse(backup.exportData(target));
  data.settings.enabled = 'false';
  await assert.rejects(backup.restore(target, JSON.stringify(data)), /settings/);
  assert.deepEqual(target, before);
});
