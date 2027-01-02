// Local trade link editor. Only public item search URLs are accepted.
(() => {
  'use strict';
  const root = 'https://pathofexile2.com/trade/search/poe2/';
  const maxUrl = 128 * 1024;
  const maxJson = 256 * 1024;
  const encoder = new TextEncoder();
  const currencies = [
    ['', 'Any currency'], ['divine', 'Divine Orb'], ['exalted', 'Exalted Orb'],
    ['chaos', 'Chaos Orb'], ['mirror', 'Mirror of Kalandra'], ['annul', 'Orb of Annulment'],
    ['vaal', 'Vaal Orb'], ['regal', 'Regal Orb'], ['alch', 'Orb of Alchemy'], ['chance', 'Orb of Chance'],
  ].map(([id, label]) => Object.freeze({ id, label }));

  const invalid = () => Error('Paste a complete HTTPS PoE2 item search link from the official trade site.');
  const malformed = () => Error('This trade link contains an invalid or unsupported search.');
  const tooLarge = () => Error('This search is too large. Simplify its filters on the trade site.');
  const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);

  function base64url(bytes) {
    let binary = '';
    for (let i = 0; i < bytes.length; i += 8192) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    }
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  // route() must work synchronously inside a user click. For legacy ?q= links,
  // wrap the query in a gzip member with one uncompressed DEFLATE block.
  function legacyToken(query) {
    const data = encoder.encode(JSON.stringify(query));
    if (data.length > 65535) throw tooLarge();
    const bytes = new Uint8Array(data.length + 23);
    const view = new DataView(bytes.buffer);
    bytes.set([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 255, 1]);
    view.setUint16(11, data.length, true);
    view.setUint16(13, ~data.length, true);
    bytes.set(data, 15);
    let crc = -1;
    for (const byte of data) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    view.setUint32(15 + data.length, ~crc, true);
    view.setUint32(19 + data.length, data.length, true);
    return base64url(bytes);
  }

  async function unpack(token) {
    if (!globalThis.DecompressionStream) throw Error('Use a browser with gzip support to read this link.');
    const binary = atob(token.replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = Uint8Array.from(binary, c => c.charCodeAt(0));
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    const reader = stream.getReader();
    const chunks = [];
    let size = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxJson) {
        await reader.cancel();
        throw tooLarge();
      }
      chunks.push(value);
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(await new Blob(chunks).arrayBuffer());
  }

  const path = ['filters', 'trade_filters', 'filters', 'price'];
  function search(json) {
    let body;
    try { body = JSON.parse(json); } catch { throw malformed(); }
    function check(obj, depth) {
      if (obj === null || typeof obj !== 'object') return;
      if (depth > 32) throw malformed();
      for (const key of Object.keys(obj)) {
        if (['__proto__', 'constructor', 'prototype'].includes(key)) throw malformed();
        check(obj[key], depth + 1);
      }
    }
    check(body, 0);
    const query = record(body) && Object.hasOwn(body, 'query') ? body.query : body;
    if (!record(query) || !['status', 'name', 'type', 'term', 'stats', 'filters'].some(k => Object.hasOwn(query, k))) {
      throw malformed();
    }
    let price = query;
    for (const key of path) {
      price = price[key] ?? {};
      if (!record(price)) throw malformed();
    }
    return { body, query, price };
  }

  // A container may only occupy an empty Trade landing page. It is never a
  // saved query, a login redirect, or the result of opening a seller link.
  function landing(input) {
    if (typeof input !== 'string' || input.length>2048 || /[\\\x00-\x1f\x7f?]/.test(input)) return null;
    const parts=/^https:\/\/(?:www\.)?(pathofexile2?\.com)\/(trade2?)\/search\/poe2(?:\/([^/#]+))?\/?(#[^#]*)?$/.exec(input);
    if(!parts || parts[2] !== (parts[1]==='pathofexile2.com'?'trade':'trade2'))return null;
    try {
      const league=decodeURIComponent(parts[3]||'');
      if(league && (!league.trim() || league.length>128 || league==='.' || league==='..' ||
        /[\/\\%?#<>\x00-\x1f\x7f]/.test(league)))return null;
      return {league,hash:parts[4]||''};
    } catch { return null; }
  }

  function split(input) {
    if (typeof input !== 'string' || input.length > maxUrl) throw invalid();
    const text = input.trim();
    if (!/^https:\/\/(?:www\.)?pathofexile2?\.com(?::443)?\//i.test(text) ||
        /[\\\x00-\x1f\x7f]/.test(text) || /\/(?:\.|%2e){1,2}(?:\/|[?#]|$)/i.test(text)) throw invalid();
    const u = new URL(text);
    const site = u.hostname.replace(/^www\./, '');
    const expected = site === 'pathofexile2.com' ? 'trade' : 'trade2';
    const match = u.pathname.match(/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(trade2?)\/search\/poe2\/([^/]+)(?:\/([^/]+))?(?:\/live)?\/?$/i);
    if (!match || match[1].toLowerCase() !== expected) throw invalid();
    let league, token;
    try {
      league = decodeURIComponent(match[2]);
      token = decodeURIComponent(match[3] ?? '');
    } catch { throw invalid(); }
    if (!league.trim() || league.length > 128 || /[\/\\%?#<>\x00-\x1f\x7f]/.test(league)) throw invalid();
    const prefix = root + encodeURIComponent(league);
    const params = u.searchParams;
    if (params.has('q')) {
      if ((token && token !== 'live') || params.getAll('q').length !== 1) throw invalid();
      const data = search(params.get('q'));
      const url = prefix + '?q=' + encodeURIComponent(JSON.stringify(data.body));
      if (url.length > maxUrl) throw tooLarge();
      return { prefix, url, league, liveUrl: prefix + '/' + legacyToken(data.query) + '/live', data };
    }
    if (!/^[a-zA-Z0-9_-]+={0,2}$/.test(token) || token === 'live') throw invalid();
    token = token.replace(/=+$/, '');
    const packed = token.startsWith('H4sI');
    if (packed ? token.length < 28 || token.length % 4 === 1 : token.length > 64) throw invalid();
    const url = prefix + '/' + token;
    if (url.length + 5 > maxUrl) throw tooLarge();
    return { prefix, url, league, liveUrl: url + '/live', token, packed };
  }

  function route(input) {
    const { url, league, liveUrl } = split(input);
    return { url, league, liveUrl };
  }

  async function read(input) {
    const link = split(input);
    if (link.packed) {
      try { link.data = search(await unpack(link.token)); }
      catch (error) {
        if (error instanceof TypeError || error instanceof DOMException) throw malformed();
        throw error;
      }
    }
    return link;
  }

  // Compare decoded queries independently of gzip bytes and object key order.
  function sameJSON(a, b) {
    if (typeof a === 'number') return a === b && Number.isFinite(a) && Math.abs(a) <= Number.MAX_SAFE_INTEGER;
    if (a === b) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length &&
      keys.every(key => Object.hasOwn(b, key) && sameJSON(a[key], b[key]));
  }

  function blankBounds(range) {
    if (!record(range)) return;
    for (const key of ['min','max']) {
      if (range[key] === null || range[key] === '') delete range[key];
    }
  }

  function normalizeStat(entry) {
    if (entry.disabled === false) delete entry.disabled;
    blankBounds(entry.value);
    // A stat without bounds still requires that stat to be present.
    if (entry.value === null || (record(entry.value) && !Object.keys(entry.value).length)) delete entry.value;
  }

  // Only modify the temporary decoded comparison copies. Trade can add
  // blank form fields, even to a price that specifies only the currency.
  function comparableBody(data) {
    getPrice(data.price);
    const { query } = data;
    for (const group of Object.values(query.filters || {})) {
      if (!record(group) || !record(group.filters)) continue;
      if (group.disabled === false) delete group.disabled;
      for (const filter of Object.values(group.filters)) blankBounds(filter);
    }
    if (Array.isArray(query.stats)) for (const group of query.stats) {
      if (!record(group) || !Array.isArray(group.filters)) continue;
      normalizeStat(group);
      for (const row of group.filters) if (record(row)) normalizeStat(row);
      // Every row of an AND group must match, in any display order. Keep
      // duplicates and leave group order and positional lists untouched.
      if (group.type === 'and' && group.filters.every(row => typeof row?.id === 'string')) {
        group.filters.sort((a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      }
    }
    return data.body === query ? { query } : data.body;
  }

  async function equivalent(firstURL, secondURL) {
    try {
      const [a, b] = await Promise.all([read(firstURL), read(secondURL)]);
      if (a.league !== b.league) return false;
      // route() drops extra URL parameters for display. Do not silently
      // disregard unknown parameters when authorizing a changed search.
      for (const input of [firstURL, secondURL]) {
        for (const [key, value] of new URL(input).searchParams) {
          if (key !== 'q' && !(key === 'live' && (value === 'true' || value === '1'))) return false;
        }
      }
      if (!a.data || !b.data) return !a.data && !b.data && a.token === b.token;
      return sameJSON(comparableBody(a.data), comparableBody(b.data));
    } catch { return false; }
  }

  function amount(value) {
    if (value == null || (typeof value === 'string' && !value.trim())) return null;
    if (typeof value !== 'number' && !(typeof value === 'string' && /^(?:\d+\.?\d*|\.\d+)$/.test(value.trim()))) {
      throw Error('Use a number for each price, or leave it blank.');
    }
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0 || n > Number.MAX_SAFE_INTEGER) throw Error('Enter a valid non-negative price.');
    return n;
  }

  function getPrice(saved, edits = {}) {
    const min = amount(Object.hasOwn(edits, 'min') ? edits.min : saved.min);
    const max = amount(Object.hasOwn(edits, 'max') ? edits.max : saved.max);
    const option = (Object.hasOwn(edits, 'currency') ? edits.currency : saved.option) ?? '';
    if (typeof option !== 'string' || !/^[a-z0-9_-]{0,80}$/i.test(option.trim())) throw Error('Invalid currency.');
    if (min !== null && max !== null && min > max) throw Error('The minimum price exceeds the maximum.');
    return { min, max, currency: option.trim() };
  }

  function label(value) {
    const s = record(value) ? value.option : value;
    return typeof s === 'string' ? s.replace(/[<>\x00-\x1f\x7f]/g, '').trim().slice(0, 120) : '';
  }

  async function parse(input) {
    const { url, league, liveUrl, token, data } = await read(input);
    const query = data?.query;
    const title = !query ? 'Search ' + token :
      label(query.name) || label(query.type) || label(query.term) || 'Trade search';
    return { url, league, liveUrl, title, editable: !!data, price: getPrice(data?.price ?? {}) };
  }

  async function reprice(input, edits) {
    const { data, prefix, packed } = await read(input);
    if (!data) throw Error('Open this short link and copy the complete search URL to edit its price.');
    if (!record(edits)) throw Error('Specify price changes.');
    const { min, max, currency } = getPrice(data.price, edits);
    const price = { ...data.price };
    for (const [key, value] of Object.entries({ min, max, option: currency })) {
      if (value === null || value === '') delete price[key];
      else price[key] = value;
    }
    // Preserve neighbouring filters. A price-only search becomes { filters: {} }.
    function setPrice(parent, index) {
      const key = path[index];
      const value = index === path.length - 1 ? price : setPrice(parent[key] ?? {}, index + 1);
      if (Object.keys(value).length || (index === 0 && Object.keys(parent).length === 1 && key in parent)) {
        parent[key] = value;
      } else {
        delete parent[key];
      }
      return parent;
    }
    setPrice(data.query, 0);
    const json = JSON.stringify(data.body);
    if (!packed) return route(prefix + '?q=' + encodeURIComponent(json)).url;
    const bytes = encoder.encode(json);
    if (bytes.length > maxJson) throw tooLarge();
    const zipped = new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'));
    const token = base64url(new Uint8Array(await new Response(zipped).arrayBuffer()));
    return route(prefix + '/' + token).url;
  }

  globalThis.TradeLinks = Object.freeze({ parse, reprice, route, landing, equivalent, currencies: Object.freeze(currencies) });
})();
