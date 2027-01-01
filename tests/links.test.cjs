'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { gzipSync, gunzipSync } = require('node:zlib');
require('../links.js');
const { route, parse, reprice, equivalent, currencies } = globalThis.TradeLinks;

const league = 'Conquerors of Wraeclast';
const current = 'https://pathofexile2.com/trade/search/poe2/' + encodeURIComponent(league);
const older = 'https://www.pathofexile.com/trade2/search/poe2/' + encodeURIComponent(league);
const link = data => current + '/' + gzipSync(JSON.stringify(data)).toString('base64url');
const q = data => older + '?q=' + encodeURIComponent(JSON.stringify(data));
const unpack = url => JSON.parse(gunzipSync(Buffer.from(url.replace(/\/live$/, '').split('/').at(-1), 'base64url')));
const item = {
  name: "Belmund's Bane", type: 'Winged Dagger', status: { option: 'securable' },
  stats: [{ type: 'and', filters: [{ id: 'explicit.stat_1', value: { min: 282 } }] }],
  filters: {
    type_filters: { filters: { rarity: { option: 'unique' } } },
    trade_filters: { disabled: false, filters: {
      indexed: { option: '1day' }, price: { option: 'divine', min: 0, max: 8 },
    } },
  },
};

test('normalizes official static and live routes, including opaque IDs', async () => {
  const url = current + '/aBc12_3-X';
  const expected = { url, liveUrl: url + '/live', league };
  for (const input of [url, older + '/aBc12_3-X/live/', '  ' + url + '#fragment  ',
    url.replace('pathofexile2.com/', 'www.pathofexile2.com/en/') + '/live']) {
    assert.deepEqual(route(input), expected);
  }
  const descriptor = await parse(url);
  assert.equal(descriptor.editable, false);
  assert.deepEqual(descriptor.price, { min: null, max: null, currency: '' });
  await assert.rejects(reprice(url, { max: 4 }), /short link/);
});

test('opens and reprices a real Greentusk share without changing its availability, base or stats', async () => {
  const url = 'https://pathofexile2.com/trade/search/poe2/Conquerors%20of%20Wraeclast/H4sIAAAAAAAACjWMUQqAIBAFrxLv2xN4gQ7QZ_Sx1QaSraFrEeLdw6DfmWEKkpLmBFsQTnVBYEEXOU-zZ1QDoYNh0Udm0Zx2GOhzNjSQLJopPt1wh7jCfK8EO5Y_IWl4c145NjHVqb6SyHlTcwAAAA';
  const info = await parse(url);
  assert.equal(info.title, 'Greentusk');
  assert.equal(info.liveUrl, url + '/live');
  assert.equal(info.editable, true);
  assert.deepEqual(info.price, { min: null, max: null, currency: '' });
  const edited = await reprice(url, { max: 2.5, currency: 'divine' });
  assert.deepEqual(unpack(edited), {
    status: { option: 'available' }, name: 'Greentusk', type: 'Sanctuary Sword',
    stats: [{ type: 'and', filters: [] }],
    filters: { trade_filters: { filters: { price: { max: 2.5, option: 'divine' } } } },
  });
  const cleared = await reprice(edited, { min: '', max: '', currency: '' });
  assert.deepEqual(unpack(cleared), unpack(url));
});

test('edits a live share link locally without changing unrelated query settings', async () => {
  const url = link(item);
  const info = await parse(url + '/live');
  assert.equal(info.title, item.name);
  assert.equal(info.url, url);
  assert.equal(info.editable, true);
  assert.deepEqual(info.price, { min: 0, max: 8, currency: 'divine' });
  const output = await reprice(info.liveUrl, { min: '', max: '7.25', currency: 'exalted' });
  const expected = structuredClone(item);
  expected.filters.trade_filters.filters.price = { option: 'exalted', max: 7.25 };
  assert.deepEqual(unpack(output), expected);
  assert.deepEqual((await parse(output)).price, { min: null, max: 7.25, currency: 'exalted' });
  const cleared = await reprice(output, { min: null, max: ' ', currency: '' });
  delete expected.filters.trade_filters.filters.price;
  assert.deepEqual(unpack(cleared), expected);
});

test('legacy ?q= preserves static sort and produces a valid synchronous gzip live route', async () => {
  const body = { query: { type: { option: 'Épée 雪' }, stats: [] }, sort: { price: 'desc' } };
  const legacy = q(body);
  const { liveUrl } = route(legacy);
  assert.match(liveUrl, /\/H4sI[A-Za-z0-9_-]+\/live$/);
  assert.deepEqual(unpack(liveUrl), body.query);
  assert.equal((await parse(liveUrl)).title, body.query.type.option);
  const result = await reprice(legacy, { min: 1, max: 3.5, currency: 'chaos' });
  assert.deepEqual(JSON.parse(new URL(result).searchParams.get('q')).sort, body.sort);
  const info = await parse(result);
  assert.equal(info.liveUrl, route(result).liveUrl);
  assert.deepEqual(unpack(info.liveUrl).filters.trade_filters.filters.price, { min: 1, max: 3.5, option: 'chaos' });
  const raw = await parse(q(body.query));
  assert.deepEqual(unpack(raw.liveUrl), body.query);
});

test('adds missing filters, preserves omitted values, clears all bounds and handles custom currencies', async () => {
  const query = { term: 'Rare shield', stats: [] };
  let output = await reprice(link(query), { min: 2, max: 4, currency: 'custom-orb' });
  output = await reprice(output, { max: 5 });
  assert.deepEqual((await parse(output)).price, { min: 2, max: 5, currency: 'custom-orb' });
  output = await reprice(output, { min: '', max: null, currency: '' });
  assert.deepEqual(unpack(output), query);
  const only = await reprice(link({ filters: {} }), { max: 1 });
  const cleared = await reprice(only, { max: '' });
  assert.deepEqual((await parse(cleared)).price, { min: null, max: null, currency: '' });
  assert.ok(['', 'divine', 'exalted', 'chaos'].every(id => currencies.some(c => c.id === id && c.label)));
});

test('rejects malformed bounds, ranges and currency IDs', async () => {
  const input = link(item);
  for (const edits of [{ max: -1 }, { min: '12' }, { min: Infinity }, { min: [] }, { min: NaN },
    { max: '0x10' }, { max: '3 div' }, { currency: 'js:html' }, { currency: {} }]) {
    await assert.rejects(reprice(input, edits));
  }
});

test('rejects fake origins, redirects, malformed routes, dangerous object keys and oversized payloads', async () => {
  for (const input of [null, 'javascript:alert(1)', current, current + '/live',
    current.replace('https:', 'http:') + '/x', current.replace('https://', 'https://you:secret@') + '/x',
    current.replace('.com/', '.com.example/') + '/x', current.replace('.com/', '.com:8000/') + '/x',
    current.replace('/trade/', '/trade2/') + '/x', current.replace('/poe2/', '/poe1/') + '/x',
    current + '/x/other', current + '/x%2fy', current + '/%2e%2e/abc', current + '/%zz',
    older + '?q=bad', q({ status: {} }) + '&q=another', q({ filters: [] }),
    q({ name: 'x', nested: { ['__proto__']: {} } }), current + '/' + 'a'.repeat(200000)]) {
    assert.throws(() => route(input));
  }
  let nested = {};
  for (let i = 0; i < 50; i++) nested = { next: nested };
  for (const input of [link({ stats: [], constructor: 'unsafe' }), link({ stats: [], nested }),
    link({ name: 'x'.repeat(300000) }), link({ filters: { trade_filters: { filters: { price: [] } } } }),
    current + '/H4sI' + 'A'.repeat(100)]) {
    await assert.rejects(parse(input));
  }
});

test('host landings are distinct from item, login and query URLs', () => {
  const {landing}=TradeLinks;
  const hash='#noki-host-'+'a'.repeat(32);
  const root=current.slice(0,current.lastIndexOf('/'));
  assert.deepEqual(landing(root),{league:'',hash:''});
  assert.deepEqual(landing(current+'/'+hash),{league,hash});
  assert.deepEqual(landing(older+hash),{league,hash});
  for(const bad of [current+'/abc',current+'/live',current+'?q=',current+'?q=x'+hash,root+'/%2e%2E',
      root+'/Bad%2FLeague',root+'/%23',root+'/%20',root+'/%',root+'/a//',root+'//abc',
      root.replace('.com/','.com@e.test/'),root.replace('/trade/','/login/'),root.replace('https:','http:')]){
    assert.equal(landing(bad),null,bad);
  }
});

test('a re-encoded Live URL keeps the full query despite different gzip bytes and key order', async () => {
  const packed = (data, level) => current + '/' + gzipSync(JSON.stringify(data), { level }).toString('base64url');
  const original = packed(item, 1);
  const recompressed = packed(item, 9);
  assert.notEqual(original, recompressed);
  assert.equal(await equivalent(original, recompressed + '/live'), true);
  const reordered = Object.fromEntries(Object.entries(structuredClone(item)).reverse());
  reordered.filters.trade_filters.filters.price = { max: 8, min: 0, option: 'divine' };
  assert.equal(await equivalent(original, link(reordered)), true);
  assert.equal(await equivalent(q({ query: reordered }), original), true);
  assert.equal(await equivalent(q(item), link({ query: reordered }) + '?live=true'), true);
  assert.equal(await equivalent(route(q(item)).liveUrl, original), true);
  assert.equal(await equivalent(link({ query: item, sort: {price:'asc'} }),
    q({ sort: {price:'asc'}, query: reordered })), true);
});

test('an omitted price bound can round-trip as null without changing any active filters', async () => {
  const edited=await reprice(link(item),{min:'',max:'35',currency:'divine'});
  const restored=unpack(edited);
  const group=restored.filters.trade_filters;
  delete group.disabled;
  group.filters.price.min=null;
  assert.equal(await equivalent(edited,link(restored)),true);
  for(const changed of [{min:0},{max:25},{max:null},{option:'chaos'},{extra:null}]){
    const copy=structuredClone(restored);
    Object.assign(copy.filters.trade_filters.filters.price,changed);
    assert.equal(await equivalent(edited,link(copy)),false);
  }
  group.disabled=true;
  assert.equal(await equivalent(edited,link(restored)),false);
});

test('a different league, filter, sort, array order or metadata never inherits the saved search', async () => {
  const body = { query: structuredClone(item), sort: {price:'desc'}, extra: { flag: true } };
  body.query.stats.push({ type: 'not', filters: [] });
  const original = q(body);
  for (const change of [
    x => { x.query.filters.trade_filters.filters.price.max = 9; },
    x => { x.query.filters.trade_filters.filters.price.max = '8'; },
    x => { delete x.query.filters.trade_filters.filters.price.min; },
    x => { x.query.filters.trade_filters.disabled = true; },
    x => { x.query.stats[0].filters[0].value.min++; },
    x => { x.query.stats.reverse(); },
    x => { x.query.stats[1].filters = {}; },
    x => { x.query.status.option = 'available'; },
    x => { x.sort.price = 'asc'; }, x => { delete x.sort; },
    x => { x.extra.flag = 1; }, x => { x.extra.other = null; },
  ]) {
    const copy = structuredClone(body);
    change(copy);
    assert.equal(await equivalent(original, link(copy) + '/live'), false);
  }
  assert.equal(await equivalent(original, link(body.query)), false);
  assert.equal(await equivalent(original, link(body).replace(encodeURIComponent(league), 'Standard')), false);
  assert.equal(await equivalent(original, link(body) + '?sort=asc'), false);
});

test('equivalence rejects invalid links and never guesses what a short link resolves to', async () => {
  const short = current + '/aBc12_3-X';
  assert.equal(await equivalent(short, older + '/aBc12_3-X/live'), true);
  assert.equal(await equivalent(short, current + '/aBc12_3-Y'), false);
  assert.equal(await equivalent(short, link(item)), false);
  assert.equal(await equivalent(q(item), short), false);
  for (const bad of [null, current, current + '/live', current + '/H4sI' + 'A'.repeat(100),
    current.replace('pathofexile2.com', 'example.com') + '/id', q({ query: null }), q({ stats: [], constructor: 'unsafe' }),
    link({ filters: { trade_filters: { filters: { price: { max: -1 } } } } }), link({ name: 'x'.repeat(300000) })]) {
    assert.equal(await equivalent(bad, bad), false);
    assert.equal(await equivalent(link(item), bad), false);
  }
});
