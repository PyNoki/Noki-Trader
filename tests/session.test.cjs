'use strict';
// Offline fixtures. Explicitly fail if the detector tries to read page content,
// a profile link, login parameters, cookies or any listing text.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const context = vm.createContext({});
vm.runInContext(readFileSync(join(__dirname, '..', 'session.js'), 'utf8'), context);
const { detect } = context.TradeSession;
const current = 'https://pathofexile2.com/trade/search/poe2/Standard/key/live';
const legacy = 'https://www.pathofexile.com/trade2/search/poe2/Standard';
const forbidden = () => assert.fail('unexpected read');

function element(extra = {}) {
  return {
    closest: () => null,
    querySelector: () => null,
    getClientRects: () => [{}],
    checkVisibility: ({ visibilityProperty, opacityProperty }) => visibilityProperty && opacityProperty,
    getAttribute: name => { assert.equal(name, 'aria-label'); return null; },
    ...extra,
  };
}

function link(path, extra) {
  const { origin, pathname } = new URL(path, current);
  return Object.defineProperties(element({ origin, pathname, ...extra }), {
    href: { get: forbidden }, search: { get: forbidden }, innerText: { get: forbidden },
  });
}

function state({ notices = [], auth = [], buttons = [], accounts = [] } = {}, url = current) {
  const doc = {
    get body() { return forbidden(); },
    get cookie() { return forbidden(); },
    querySelectorAll(selector) {
      if (selector.includes('[role="alert"]')) return notices;
      if (selector.includes('a[href*="/login"')) return auth;
      if (selector.includes('header') && selector.includes('nav')) {
        if (selector.includes('/account/view-profile/')) return accounts;
        if (selector.includes('button')) return buttons;
      }
      throw Error('unexpected selector: ' + selector);
    },
  };
  const { pathname, origin } = new URL(url);
  return detect(doc, { pathname, origin, get href() { return forbidden(); } });
}

test('only the official trade routes and login pages qualify, including locale prefixes', () => {
  for (const url of [current, legacy, 'https://www.pathofexile2.com/de/trade',
    'https://pathofexile.com/pt-br/trade2/exchange/poe2']) {
    assert.equal(state({ auth: [link('/logout')] }, url), 'signedIn');
  }
  for (const url of ['https://www.pathofexile.com/login?redirect=/trade2', 'https://pathofexile2.com/fr/login/',
    'https://pathofexile2.com/account/login']) {
    assert.equal(detect(null, new URL(url)), 'signedOut');
  }
  for (const url of ['https://pathofexile2.com.example/login', 'http://pathofexile2.com/login',
    'https://pathofexile.com/trade', 'https://pathofexile2.com/trade2', 'https://pathofexile2.com/trader',
    'https://pathofexile.com/login-history', 'https://pathofexile2.com:8443/trade']) {
    assert.equal(state({ auth: [link('/logout')] }, url), 'unknown');
  }
  assert.equal(state(), 'unknown');
  assert.equal(detect(undefined, undefined), 'unknown');
});

test('recognizes official login and logout controls without reading query or profile data', () => {
  assert.equal(state({ auth: [link('https://www.pathofexile.com/login?redirect=/trade2')] }), 'signedOut');
  assert.equal(state({ auth: [link('/zh-tw/logout/')] }, legacy), 'signedIn');
  assert.equal(state({ buttons: [element({ innerText: ' SIGN IN ' })] }), 'signedOut');
  assert.equal(state({ buttons: [element({ getAttribute: () => 'Log Out' })] }), 'signedIn');
  const profile = Object.defineProperty(link('/'), 'pathname', { get: forbidden });
  assert.equal(state({ accounts: [profile] }), 'signedIn');
  assert.equal(state({ accounts: [profile], auth: [link('/login')] }), 'signedOut');
});

test('ambiguous or external controls never count as confirmation', () => {
  assert.equal(state({ auth: [link('/logout'), link('/login')] }), 'unknown');
  assert.equal(state({ buttons: [element({ innerText: 'Login history' })] }), 'unknown');
  assert.equal(state({ auth: [link('https://example.com/login'), link('/help/login'),
    link('/docs?redirect=/logout'), link('/logins')], accounts: [link('https://example.com/account/manage')] }), 'unknown');
});

test('a visible sign-in requirement overrides a stale header', () => {
  for (const innerText of ['You must be logged in to use Live Search.', 'Sign in required',
    'Please log in.', 'You are not logged in.', 'You need to sign in to continue.',
    'Authentication is required', 'Login to access this page', 'You must be\nsigned in.',
    'You must be logged into the website to use this feature.']) {
    assert.equal(state({ notices: [element({ innerText })], auth: [link('/logout')] }), 'signedOut', innerText);
  }
  for (const innerText of ['Rate limit exceeded', 'No results', 'Login history', 'Service unavailable',
    'A search result has expired.', 'There was an error logging in.', 'Please log in to the game.',
    'You must be logged into the game client.', 'Account is not logged in.']) {
    assert.equal(state({ notices: [element({ innerText })] }), 'unknown', innerText);
  }
});

test('ignores hidden controls, invisible notices and listings before inspecting labels', () => {
  const ignored = [
    { closest: selector => selector.includes('[hidden]') },
    { closest: selector => selector.includes('.results') },
    { getClientRects: () => [] },
    { checkVisibility: () => false },
  ];
  const notices = [...ignored, { querySelector: selector => selector.includes('.listing') }]
    .map(props => Object.defineProperty(element(props), 'innerText', { get: forbidden }));
  assert.equal(state({ notices, auth: ignored.map(props => link('/logout', props)),
    accounts: ignored.map(props => link('/account/manage', props)) }), 'unknown');
  assert.equal(state({ notices, auth: [link('/logout'), link('/login', { checkVisibility: () => false })] }), 'signedIn');
});
