// One serialized writer in the extension worker. No timer can start more than one page.
(() => {
  'use strict';
  const gap = 5000;
  const defaults = {cap:20, enabled:true, spacing:3000, globalGap:1500, packed:false};
  const blank = () => ({
    presets: [], settings: {...defaults},
    retryAt: 0, limited: false, nextAt: 0, pressureUntil: 0,
    armed: false, armOnStart: false, armSince: 0, travelUntil: 0, lastTravel: null,
    slots: {}, queue: [], external: 0, until: 0, group: null, windowId: null, auth: 'unknown',
    errors: {}, activity: [], held: false
  });
  const integer = (v, lo, hi) => {
    if (!Number.isSafeInteger(v) || v < lo || v > hi) throw Error('Enter a whole number from ' + lo + ' to ' + hi + '.');
    return v;
  };
  // Whitelist portable settings. Older watchlists omit the packed option.
  function readSettings(input) {
    const {enabled,cap,spacing,globalGap,packed} = {...defaults,...input};
    if (typeof enabled !== 'boolean' || typeof packed !== 'boolean') throw Error('Invalid search settings.');
    return {
      enabled, cap:integer(cap,1,100), spacing:integer(spacing,0,120000),
      globalGap:integer(globalGap,0,120000), packed
    };
  }
  const active = s => Object.keys(s.slots).length;
  const find = (s,id) => s.presets.find(p => p.id === id);
  function get(s, id) {
    const p = find(s, id);
    if (!p) throw Error('This preset no longer exists.');
    return p;
  }
  const config = s => ({
    managed: true, enabled: s.settings.enabled, spacing: s.settings.spacing,
    globalGap: s.settings.globalGap, armed:!!s.armed, armSince:s.armSince||0, travelUntil:s.travelUntil||0,
    until: s.limited ? Number.MAX_SAFE_INTEGER : Math.max(s.pressureUntil,s.until,s.travelUntil||0)
  });
  function arm(s,on,now) {
    if (typeof on !== 'boolean') throw Error('Choose whether to arm travel.');
    s.armed = on;
    s.armSince = on ? now : 0;
    // A fresh session must re-establish its link in each live page.
    for (const slot of Object.values(s.slots)) {
      delete slot.linkedArm;
      delete slot.linkError;
    }
  }
  function queue(s, id) {
    get(s,id);
    if (!s.slots[id] && !s.queue.includes(id)) {
      delete s.errors[id];
      s.queue.push(id);
    }
  }
  function forget(s,id) {
    delete s.slots[id];
    if (!active(s)) s.group = null;
  }
  async function stop(s, id, adapter) {
    const slot = s.slots[id];
    if (slot) await adapter.close(slot, get(s,id));
    forget(s,id);
    s.queue = s.queue.filter(k => k !== id);
    delete s.errors[id];
  }
  async function save(s, cmd, adapter) {
    const old = cmd.id ? get(s,cmd.id) : null;
    const input = await TradeLinks.parse(cmd.url);
    const parsed = cmd.price ? await TradeLinks.parse(await TradeLinks.reprice(input.url,cmd.price)) : input;
    const match = s.presets.find(p => p.id !== old?.id && p.liveUrl === parsed.liveUrl);
    if (match) {
      if (cmd.dedupe) return {id:match.id, duplicate:true};
      throw Error('Already saved as “' + match.name + '”. Edit that preset instead.');
    }
    const id = old?.id || crypto.randomUUID();
    const changed = old && old.url !== parsed.url;
    const restart = changed && Boolean(s.slots[id]);
    const name = String(cmd.name ?? old?.name ?? '').trim().slice(0,100) || parsed.title;
    const p = { ...parsed, id, name,
      originalUrl: old?.originalUrl || input.url,
      previousUrl: changed ? old.url : (old?.previousUrl || (input.url !== parsed.url ? input.url : '')),
      updated: adapter.now()
    };
    if (restart) await stop(s,id,adapter);
    if (old) Object.assign(old,p); else s.presets.push(p);
    // A successfully re-saved, detached preset has no failed tab to inspect.
    if (old && !s.slots[id]) delete s.errors[id];
    if (restart) queue(s,id);
    return {id, duplicate:false, restart};
  }
  function holdRate(s, ms, now) {
    if (!s.limited || ms > 0) s.retryAt = Math.max(s.retryAt, now + (ms > 0 ? ms : 60000));
    s.limited = true;
  }
  function retryMs(value, now) {
    if (!value) return 0;
    const n = Number(value);
    const ms = Number.isFinite(n) ? n * 1000 : Date.parse(value) - now;
    return Number.isFinite(ms) && ms > 0 ? Math.ceil(ms) : 0;
  }
  // Respect the tightest advertised period. These are usage hints, not a request budget.
  function headroom(headers=[]) {
    const rates = new Map();
    for (const {name,value} of headers) {
      if (/^x-rate-limit-/i.test(name) && typeof value==='string') rates.set(name.toLowerCase(),value);
    }
    const triples = key => (rates.get(key)||'').split(',').map(v=>v.trim())
      .filter(v=>/^\d+:\d+:\d+$/.test(v)).map(v=>v.split(':').map(Number))
      .filter(nums=>nums.every(Number.isSafeInteger) && nums[1]>0 && nums[1]<=86400 && nums[2]<=86400);
    let pause=0, restricted=0;
    for (const value of (rates.get('x-rate-limit-rules')||'').split(',')) {
      const rule = value.trim().toLowerCase();
      if (!/^[a-z0-9_-]+$/.test(rule)) continue;
      const key = 'x-rate-limit-'+rule;
      const limits = triples(key);
      for (const [n,seconds,hold] of triples(key+'-state')) {
        restricted=Math.max(restricted,hold*1000);
        if (limits.some(([cap,period])=>cap>0 && period===seconds && n>=cap*0.8)) {
          pause=Math.max(pause,seconds*1000);
        }
      }
    }
    return {pause,restricted};
  }
  function report(s,id,r,now) {
    const slot = s.slots[id];
    if (!slot) return;
    const safe = v => Number.isSafeInteger(v) && v >= 0 ? v : 0;
    const count = safe(r.passed);
    if (count > slot.passed) {
      s.activity.unshift({id, time:now, count:count - slot.passed});
      s.activity = s.activity.slice(0,60);
    }
    slot.passed = count;
    slot.skipped = safe(r.skipped);
    slot.lastAt = Math.min(now,safe(r.lastAt));
    slot.until = safe(r.until);
    slot.reason = ['spacing','travel','manual','global','pause','duplicate','429','1013','unavailable','socket'].includes(r.reason) ? r.reason : '';
    slot.status = ['connecting','waiting','live','closed','error','limited','signedOut'].includes(r.status) ? r.status : 'waiting';
    if (slot.status !== 'waiting') slot.activateBy = 0;
    if (slot.status === 'limited') holdRate(s,0,now);
    if (slot.status === 'signedOut') s.auth = 'signedOut';
    if (slot.status === 'live' && s.auth !== 'signedOut') s.auth = 'signedIn';
  }
  function gate(s) {
    if (s.limited) return 'rate';
    if (s.auth === 'signedOut') return 'login';
    if (s.held) return 'hold';
    if (!s.queue.length) return '';
    if (active(s) + (s.external || 0) >= s.settings.cap) return 'cap';
    if (s.auth !== 'signedIn' && active(s)) return 'verify';
    return 'ready';
  }
  // A slowly rendered page must not activate near the next preset's start.
  function launchAt(s) {
    return Math.max(s.nextAt,s.travelUntil||0,...Object.values(s.slots).map(slot=>slot.activateBy||0));
  }
  async function tick(s,adapter) {
    if (gate(s) !== 'ready' || adapter.now() < launchAt(s)) return;
    const id = s.queue.shift();
    const p = get(s,id);
    try {
      const tab = await adapter.open(p,s);
      if (!tab) { s.queue.unshift(id); return; }
      s.slots[id] = {tab:tab.id, status:'waiting', since:adapter.now(), passed:0, skipped:0, lastAt:0};
      if (tab.frameKey != null) s.slots[id].frameKey=tab.frameKey;
      if (tab.control) s.slots[id].activateBy=adapter.now()+20000;
      s.group = tab.groupId;
    } catch (error) {
      s.errors[id] = error.message || 'Could not start this search.';
      if (!error.duplicate) s.held = true;
    } finally {
      // Also enforce the spacing after an interrupted or failed opening.
      s.nextAt = adapter.now() + gap;
    }
  }
  async function command(s, c, adapter) {
    let result;
    switch(c.type) {
      case 'save': result = await save(s,c,adapter); break;
      case 'start':
      case 'startAll':
        if (c.type==='start') queue(s,c.id);
        else for (const p of s.presets) queue(s,p.id);
        if(s.armOnStart && !s.armed && s.queue.length)arm(s,true,adapter.now());
        break;
      case 'cancel': s.queue = []; s.held = false; break;
      case 'stop': await stop(s,c.id,adapter); break;
      case 'delete': {
        get(s,c.id);
        await stop(s,c.id,adapter);
        s.presets = s.presets.filter(p => p.id !== c.id);
        s.activity = s.activity.filter(a => a.id !== c.id);
        break;
      }
      case 'stopAll': {
        arm(s,false,adapter.now());
        s.queue = [];
        s.held = false;
        for (const id of Object.keys(s.slots)) await stop(s,id,adapter);
        s.errors = {};
        break;
      }
      case 'resume': {
        if (s.limited && adapter.now() < s.retryAt) throw Error('Wait for the site cooldown to finish.');
        for (const [id,slot] of Object.entries(s.slots)) {
          if (['limited','signedOut'].includes(slot.status)) {
            await stop(s,id,adapter);
            queue(s,id);
          }
        }
        s.limited = s.held = false;
        s.retryAt = 0;
        if (s.auth === 'signedOut') s.auth = 'unknown';
        break;
      }
      case 'pause': s.until = c.on ? adapter.now() + 30000 : 0; break;
      case 'arm':
        arm(s,c.on,adapter.now());
        s.armOnStart=c.on && c.remember===true;
        break;
      case 'settings': {
        const next = readSettings({...s.settings,...c});
        if (next.packed !== (s.settings.packed ?? defaults.packed) && (active(s) || s.queue.length))
          throw Error('Stop all searches before changing how Trade pages are opened.');
        s.settings = next;
        break;
      }
      case 'tick': break;
      default: throw Error('Unknown dashboard action.');
    }
    await tick(s,adapter);
    return result;
  }
  globalThis.TradeEngine = {blank,readSettings,find,gate,launchAt,tick,command,forget,report,holdRate,retryMs,headroom,config};
})();
