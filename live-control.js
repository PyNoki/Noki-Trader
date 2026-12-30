// Isolated world. The caller checks the managed tab, route and session.
(() => {
  'use strict';
  const controls = '.livesearch-btn, .live-search-btn, [data-live-search], .search-controls button, .search-bar button';
  const exclude = [
    '.results', '.resultset', '.result', '.listing', '.itemBox', '.row[data-id]', '[data-result-id]', '[data-listing-id]',
    '.travel-btn', '.teleport-btn', '.whisper-btn', '[data-travel]', '[data-teleport]',
    '#poe2-confirm-travel-hud', '#poe2-trade-dashboard', '.hud', '[data-trade-dashboard]',
    'dialog', '[role="dialog"]', '[role="alertdialog"]', '.modal', '.popover', '.tooltip',
    'a', 'input', 'select', 'textarea', '[formaction]', '[popovertarget]', '[contenteditable="true"]',
  ].join(', ');
  const hidden = '[hidden], [inert], [aria-hidden="true" i], template';
  const blocked = ':disabled, [disabled], [aria-disabled="true" i], [aria-busy="true" i], .disabled, .loading';
  const dispatching = new WeakSet();

  function action(label) {
    if (/^(?:activate|start|enable|resume) live search[.!]?$/i.test(label)) return 'start';
    if (/^(?:deactivate|stop|disable|pause) live search[.!]?$/i.test(label)) return 'stop';
    return '';
  }

  function visible(button, style) {
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' ||
        style.contentVisibility === 'hidden' || style.opacity === '0') return false;
    if (button.checkVisibility && !button.checkVisibility({
      opacityProperty: true, visibilityProperty: true, checkOpacity: true, checkVisibilityCSS: true,
    })) return false;
    return Array.from(button.getClientRects()).some(r => r.width > 0 && r.height > 0);
  }

  function find(doc) {
    let found;
    for (const button of doc.querySelectorAll(controls)) {
      if (!button.isConnected || button.ownerDocument !== doc || !button.matches('button, [role="button"]') ||
          button.closest(hidden) || button.closest(exclude) || button.querySelector(exclude + ', button, [role="button"]') ||
          (button.form && button.type !== 'button')) continue;
      const style = doc.defaultView.getComputedStyle(button);
      if (!visible(button, style)) continue;

      // Conflicting labels are unsafe even if one of them matches perfectly.
      const labels = [button.innerText ?? button.textContent, button.getAttribute('aria-label'), button.getAttribute('title')]
        .map(value => (value ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean);
      const actions = labels.map(action);
      if (!actions.some(Boolean)) continue;
      if (found || new Set(actions).size !== 1) return { state: 'ambiguous' };
      const disabled = button.disabled || button.closest(blocked) || style.pointerEvents === 'none' || dispatching.has(button);
      found = { button, state: disabled ? 'disabled' : actions[0] };
    }
    return found ?? { state: 'missing' };
  }

  function inspect(doc) {
    try { return find(doc).state; }
    catch { return 'missing'; }
  }

  function apply(doc, target) {
    if (typeof target !== 'boolean') return 'error';
    try {
      const { button, state } = find(doc);
      if (state !== 'start' && state !== 'stop') return state;
      if ((state === 'start') !== target) return 'already';
      dispatching.add(button);
      try { button.click(); }
      finally { dispatching.delete(button); }
      return 'clicked';
    } catch { return 'error'; }
  }

  globalThis.TradeControl = Object.freeze({ inspect, apply });
})();
