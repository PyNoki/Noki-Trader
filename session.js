// Content script. Return only the state indicated by the current official page.
(() => {
  'use strict';
  const official = /^https:\/\/(?:www\.)?pathofexile2?\.com$/i;
  const unlocalize = path => path.replace(/^\/[a-z]{2}(?:-[a-z]{2})?(?=\/)/i, '');
  const login = /^\/(?:account\/)?(?:log-?in|sign-?in)\/?$/i;
  const logout = /^\/(?:account\/)?(?:log-?out|sign-?out)\/?$/i;
  const listings = '.results, .resultset, .result, .listing, .itemBox, .row[data-id], [data-listing-id]';
  const notices = '[role="alert"], [role="alertdialog"], .alert, .banner, .login-required, .error-message, .trade-error, .notification';
  const shell = ':is(header, nav, #header, .site-header, .navbar, #account-info, .account-info, [role="banner"], [role="navigation"], [role="menu"])';
  const authLinks = ['login', 'logout', 'log-in', 'log-out', 'signin', 'signout', 'sign-in', 'sign-out']
    .map(name => 'a[href*="/' + name + '" i]:not([href*="/account/view-profile/" i])').join(', ');
  // Match only the account navigation, without reading a name, profile path or link text.
  const accountLinks = shell + ' :is(a[href*="/account/view-profile/" i], a[href$="/account/manage" i], a[href$="/account/settings" i]):not([href*="?"]):not([href*="#"])';
  const buttons = shell + ' :is(button, [role="button"], a):not([href], [aria-haspopup], .account-name, .accountName)';

  function visible(el) {
    if (el.closest('[hidden], [aria-hidden="true"], [inert], template, ' + listings)) return false;
    if (el.checkVisibility && !el.checkVisibility({
      opacityProperty: true, visibilityProperty: true, checkOpacity: true, checkVisibilityCSS: true,
    })) return false;
    return el.getClientRects().length > 0;
  }

  function loginRequired(el) {
    if (!visible(el) || el.querySelector(listings)) return false;
    const text = (el.innerText || '').replace(/\s+/g, ' ').trim();
    // An offline game character does not mean the website session has expired.
    if (/\b(?:in[- ]game|in(?:\s?to)? (?:the )?(?:game|client|realm))\b/i.test(text)) return false;
    return /\byou (?:must|need to|have to) (?:be )?(?:log(?:ged)?|sign(?:ed)?)[ -]?in(?:to)?\b/i.test(text) ||
      /^(?:you(?:['’]re| are) )?not (?:logged|signed) in(?:to)?\b/i.test(text) ||
      /\b(?:log[ -]?in|sign[ -]?in|authentication) (?:is )?required\b/i.test(text) ||
      /\bplease (?:log|sign)[ -]?in(?:to)?\b/i.test(text) ||
      /\b(?:log|sign)[ -]?in to (?:access|use|continue|view|enable)\b/i.test(text);
  }

  function detect(doc, location) {
    if (!official.test(location?.origin) || !location.pathname) return 'unknown';
    const path = unlocalize(location.pathname);
    if (login.test(path)) return 'signedOut';
    const route = /pathofexile2\.com$/i.test(location.origin) ? /^\/trade(?:\/|$)/i : /^\/trade2(?:\/|$)/i;
    if (!route.test(path) || !doc?.querySelectorAll) return 'unknown';

    // A live search can expire while the header still displays its old controls.
    for (const notice of doc.querySelectorAll(notices)) {
      if (loginRequired(notice)) return 'signedOut';
    }

    let signedIn = false, signedOut = false;
    for (const link of doc.querySelectorAll(authLinks)) {
      if (!visible(link) || !official.test(link.origin)) continue;
      const target = unlocalize(link.pathname);
      if (login.test(target)) signedOut = true;
      if (logout.test(target)) signedIn = true;
    }
    for (const button of doc.querySelectorAll(buttons)) {
      if (!visible(button)) continue;
      const label = (button.getAttribute('aria-label') || button.innerText || '').trim();
      if (/^(?:log|sign)[ -]?in$/i.test(label)) signedOut = true;
      if (/^(?:log|sign)[ -]?out$/i.test(label)) signedIn = true;
    }
    if (signedIn && signedOut) return 'unknown';
    if (signedOut) return 'signedOut';
    if (signedIn) return 'signedIn';
    for (const link of doc.querySelectorAll(accountLinks)) {
      if (visible(link) && official.test(link.origin)) return 'signedIn';
    }
    return 'unknown';
  }

  globalThis.TradeSession = Object.freeze({ detect });
})();
