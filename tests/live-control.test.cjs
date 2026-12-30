'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
require('../live-control.js');
const { inspect, apply } = globalThis.TradeControl;
const start = 'Activate Live Search', stop = 'Stop Live Search';

// A small DOM double. Track label reads separately from clicks so a listing
// accidentally inspected and then rejected also fails these tests.
const selectors = value => value.split(',').map(s => s.trim());
function button(text = start, extra = {}) {
  return {
    selector: '.livesearch-btn', tag: 'button', labelsRead: 0, clicks: 0, text, isConnected: true,
    matches(css) { return selectors(css).includes(this.tag); },
    closest(css) { return selectors(css).includes(this.inside) ? this : null; },
    querySelector(css) { return selectors(css).includes(this.child) ? {} : null; },
    getAttribute(name) { this.labelsRead++; return this[name] ?? null; },
    get innerText() { this.labelsRead++; return this.text; },
    getClientRects() { return [{ width: 90, height: 30 }]; },
    checkVisibility(opts) { return opts.opacityProperty && opts.visibilityProperty; },
    click() { this.clicks++; },
    ...extra,
  };
}

function page(...nodes) {
  const doc = {
    get location() { throw Error('No route inference'); },
    get cookie() { throw Error('No session reads'); },
    defaultView: { getComputedStyle: node => node.style ?? {} },
    querySelectorAll(css) { return nodes.filter(node => selectors(css).includes(node.selector)); },
  };
  for (const node of nodes) node.ownerDocument ??= doc;
  return doc;
}

function refuses(result, ...nodes) {
  const doc = page(...nodes);
  assert.equal(inspect(doc), result);
  assert.equal(apply(doc, true), result);
  assert.equal(apply(doc, false), result);
  for (const node of nodes) assert.equal(node.clicks, 0);
}

test('performs a targeted transition once, then recognizes the new state', () => {
  const live = button(start, { click() { this.clicks++; this.text = this.text === start ? stop : start; } });
  const doc = page(live);
  assert.equal(inspect(doc), 'start');
  assert.equal(apply(doc, false), 'already');
  assert.equal(live.clicks, 0);
  assert.equal(apply(doc, true), 'clicked');
  assert.equal(inspect(doc), 'stop');
  assert.equal(apply(doc, true), 'already');
  assert.equal(live.clicks, 1);
  assert.equal(apply(doc, false), 'clicked');
  assert.equal(apply(doc, false), 'already');
  assert.equal(live.clicks, 2);
});

test('accepts only known control selectors, including accessible icon buttons', () => {
  for (const selector of ['.livesearch-btn', '.live-search-btn', '[data-live-search]', '.search-controls button', '.search-bar button']) {
    const live = button('  ACTIVATE\n  LIVE\tSEARCH!  ', { selector, 'aria-label': 'Start Live Search.' });
    const doc = page(live);
    assert.equal(inspect(doc), 'start', selector);
    assert.equal(apply(doc, true), 'clicked');
    assert.equal(live.clicks, 1);
  }
  for (const [verb, expected] of [['Start', 'start'], ['Enable', 'start'], ['Resume', 'start'],
    ['Deactivate', 'stop'], ['Disable', 'stop'], ['Pause', 'stop'], ['Stop', 'stop']]) {
    for (const attr of ['aria-label', 'title']) {
      const live = button('', { tag: '[role="button"]', [attr]: verb + ' Live Search' });
      assert.equal(inspect(page(live)), expected);
      assert.equal(live.clicks, 0);
    }
  }
  refuses('missing', button(start, { selector: 'button' }), button(stop, { tag: 'div' }));
});

test('ignores results, HUD, dialogs, navigation and trade actions before reading labels', () => {
  const nodes = ['.results', '.resultset', '.listing', '.itemBox', '[data-listing-id]', '[data-result-id]',
    '.row[data-id]', '.travel-btn', '.teleport-btn', '.whisper-btn', '[data-travel]', '#poe2-confirm-travel-hud',
    '#poe2-trade-dashboard', '.modal', 'dialog', '[role="alertdialog"]', '[role="dialog"]', 'a', '[formaction]']
    .map(inside => button(stop, { inside }));
  nodes.push(button(stop, { child: '.resultset' }), button(stop, { child: 'a' }), button(start, { form: {}, type: 'submit' }));
  const live = button();
  const doc = page(...nodes, live);
  assert.equal(inspect(doc), 'start');
  assert.equal(apply(doc, true), 'clicked');
  assert.equal(live.clicks, 1);
  for (const node of nodes) assert.equal(node.labelsRead + node.clicks, 0);
});

test('hidden, detached, foreign and zero-area controls do not compete with a visible button', () => {
  const nodes = [
    { isConnected: false }, { ownerDocument: {} }, { inside: '[hidden]' }, { inside: '[aria-hidden="true" i]' },
    { inside: '[inert]' }, { inside: 'template' }, { style: { opacity: '0' } },
    { style: { visibility: 'hidden' } }, { style: { visibility: 'collapse' } }, { style: { display: 'none' } },
    { style: { contentVisibility: 'hidden' } }, { checkVisibility: () => false }, { getClientRects: () => [] },
    { getClientRects: () => [{ width: 0, height: 20 }] },
  ].map(props => button(start, props));
  const live = button(stop);
  assert.equal(apply(page(...nodes, live), false), 'clicked');
  assert.equal(live.clicks, 1);
  for (const node of nodes) assert.equal(node.labelsRead + node.clicks, 0);
});

test('does not infer an action from generic buttons, partial labels, status or unrelated commands', () => {
  refuses('missing');
  for (const text of ['', 'Search', 'Live Search', 'Live Search Active', 'Live Search: Reconnecting',
    'Activate Live Search + Travel', 'Activate Live Search (beta)', 'Stop Live Search?', 'Click to Stop Live Search',
    'Travel to Hideout', "Travel to Seller's Hideout", 'Teleport anyway?', 'Whisper', 'Buy Now', 'Activer la recherche en direct']) {
    refuses('missing', button(text));
  }
});

test('conflicting labels and multiple candidates fail closed', () => {
  refuses('ambiguous', button(start), button(stop));
  refuses('ambiguous', button(start), button(start));
  refuses('ambiguous', button(start), button(stop, { disabled: true }));
  refuses('ambiguous', button(start, { 'aria-label': stop }));
  refuses('ambiguous', button('Travel to Hideout', { title: start }));
  refuses('ambiguous', button(start, { title: 'Buy Now' }));
});

test('disabled and transitioning controls cannot be clicked in either direction', () => {
  for (const inside of [':disabled', '[disabled]', '[aria-disabled="true" i]', '[aria-busy="true" i]', '.disabled', '.loading']) {
    refuses('disabled', button(start, { inside }));
  }
  refuses('disabled', button(stop, { disabled: true }));
  refuses('disabled', button(start, { style: { pointerEvents: 'none' } }));
});

test('rejects non-boolean targets and fails safely on lost DOM or click errors', () => {
  const live = button();
  const doc = page(live);
  for (const value of [undefined, null, 0, 1, 'true', 'stop', {}]) assert.equal(apply(doc, value), 'error');
  assert.equal(live.clicks, 0);
  assert.equal(inspect(null), 'missing');
  assert.equal(apply(null, true), 'error');
  live.click = () => { throw Error('detached'); };
  assert.equal(apply(doc, true), 'error');
  assert.equal(inspect(doc), 'start');
});

test('a synchronous event listener cannot re-enter and click the live button twice', () => {
  let nested;
  const live = button(start, { click() { this.clicks++; nested = apply(doc, true); } });
  const doc = page(live);
  assert.equal(apply(doc, true), 'clicked');
  assert.equal(nested, 'disabled');
  assert.equal(live.clicks, 1);
});
