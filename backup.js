// Portable watchlists contain only public search links, display names and filter settings.
(() => {
  'use strict';
  const format = 'trade-dashboard-presets';
  const version = 1;
  const maxBytes = 4 * 1024 * 1024;
  const maxPresets = 500;
  const exactKeys = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj) &&
    Object.keys(obj).length === keys.length && keys.every(key => Object.hasOwn(obj, key));

  function checkSize(text) {
    if (typeof text !== 'string') throw Error('Choose a Trade Dashboard JSON backup.');
    if (text.length > maxBytes || new TextEncoder().encode(text).length > maxBytes) {
      throw Error('A backup can contain at most 4 MiB of JSON.');
    }
  }

  function validate(data) {
    if (!exactKeys(data, ['format', 'version', 'settings', 'presets']) ||
        data.format !== format || data.version !== version || !Array.isArray(data.presets)) {
      throw Error('Unsupported Trade Dashboard backup. Choose a version 1 JSON backup.');
    }
    if (data.presets.length > maxPresets) throw Error('A backup can contain at most 500 presets.');
    const settings = data.settings;
    const validGap = n => Number.isSafeInteger(n) && n >= 0 && n <= 120000;
    if (!exactKeys(settings, ['enabled', 'cap', 'spacing', 'globalGap']) ||
        typeof settings.enabled !== 'boolean' || !Number.isSafeInteger(settings.cap) ||
        settings.cap < 1 || settings.cap > 30 || !validGap(settings.spacing) || !validGap(settings.globalGap)) {
      throw Error('The backup contains invalid filter settings.');
    }
    data.presets.forEach((p, index) => {
      if (!exactKeys(p, ['name', 'url', 'previousUrl', 'originalUrl']) ||
          typeof p.name !== 'string' || !p.name.trim() || p.name.length > 120 || /[\x00-\x1f\x7f]/.test(p.name) ||
          typeof p.url !== 'string' || typeof p.originalUrl !== 'string' || typeof p.previousUrl !== 'string') {
        throw Error('Invalid preset at position ' + (index + 1) + '.');
      }
    });
  }

  function exportData(s) {
    const { enabled, cap, spacing, globalGap } = s.settings;
    const data = {
      format, version, settings: { enabled, cap, spacing, globalGap },
      presets: s.presets.map(({ name, url, previousUrl, originalUrl }) =>
        ({ name, url, previousUrl: previousUrl || '', originalUrl: originalUrl || url })),
    };
    validate(data);
    const text = JSON.stringify(data, null, 2);
    checkSize(text);
    return text;
  }

  async function restore(s, text) {
    checkSize(text);
    let data;
    try { data = JSON.parse(text.replace(/^\uFEFF/, '')); }
    catch { throw Error('This file is not valid JSON. Choose a Trade Dashboard backup.'); }
    validate(data);

    // Stage everything before committing. Even skipped duplicates must have valid history.
    const seen = new Set(s.presets.map(p => p.liveUrl));
    const additions = [];
    const links = new Map();
    for (const [index, preset] of data.presets.entries()) {
      async function parse(url) {
        if (!links.has(url)) {
          try { links.set(url, await TradeLinks.parse(url)); }
          catch { throw Error('Invalid search link in preset ' + (index + 1) + '.'); }
        }
        return links.get(url);
      }
      const current = await parse(preset.url);
      const originalUrl = (await parse(preset.originalUrl)).url;
      const previousUrl = preset.previousUrl ? (await parse(preset.previousUrl)).url : '';
      if (seen.has(current.liveUrl)) continue;
      seen.add(current.liveUrl);
      additions.push({
        ...current, id: crypto.randomUUID(), name: preset.name, originalUrl, previousUrl, updated: Date.now(),
      });
    }
    if (!s.presets.length) s.settings = data.settings;
    s.presets.push(...additions);
    return { added: additions.length, existing: data.presets.length - additions.length };
  }

  globalThis.TradeBackup = Object.freeze({ exportData, restore, maxBytes });
})();
