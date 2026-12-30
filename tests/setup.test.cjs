'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const source = readFileSync(join(__dirname, '..', 'desktop-panel.js'), 'utf8');
const app = {
  version: '0.3.1', status: 'idle',
  folder: 'C:\\Test App\\Connector', firefoxFolder: 'C:\\Test App\\Firefox Connector',
};
const agents = {
  chrome: 'Mozilla/5.0 Chrome/144.0 Safari/537.36',
  edge: 'Mozilla/5.0 Chrome/144.0 Safari/537.36 Edg/144.0',
  firefox: 'Mozilla/5.0 Gecko/20100101 Firefox/145.0',
};
const settle = () => new Promise(resolve => setImmediate(resolve));

// Run the desktop panel with a simulated host and clipboard. No native requests.
async function panel(current, { connected = false, denied = false } = {}) {
  const elements = new Map(), commands = [], copies = [], errors = [];
  function $(id) {
    if (!elements.has(id)) elements.set(id, {
      classList: { toggle() {} }, setAttribute(key, value) { this[key] = value; },
      focus() {}, select() { this.selected = true; },
    });
    return elements.get(id);
  }
  const desktop = {
    version: app.version, wasLinked: connected,
    async host(verb) {
      commands.push(verb);
      return verb === 'state' ? { ...app } : { ok: true };
    },
  };
  vm.runInNewContext(source, {
    desktop, connected, $, label: (id, text) => { $(id).textContent = text; },
    navigator: { userAgent: agents[current], clipboard: { async writeText(text) {
      if (denied) throw Error('Clipboard permission denied');
      copies.push(text);
    } } },
    localStorage: { getItem: key => key === 'noki:daily' ? 'off' : null },
    window: new EventTarget(), s: { queue: [], slots: {} }, clearTimeout,
    toast() {}, problem(error) { errors.push(error.message); },
  });
  await settle();
  assert.deepEqual(commands, ['state'], 'setup must not launch a browser on page load');
  assert.deepEqual(copies, [], 'setup must not write to the clipboard on page load');
  commands.length = 0;
  async function click(id) {
    await $(id).onclick();
    await settle();
    assert.deepEqual(errors, []);
  }
  return { $, click, commands, copies };
}

for (const [name, address] of [
  ['Chrome', 'chrome://extensions/'], ['Edge', 'edge://extensions/'],
  ['Firefox', 'about:debugging#/runtime/this-firefox'],
]) {
  test(name + ' setup copies the address and uses the selected browser’s install path', async () => {
    const { $, click, commands, copies } = await panel(name === 'Chrome' ? 'edge' : 'chrome');
    const firefox = name === 'Firefox';
    const launch = firefox ? 'firefoxDashboard' : name.toLowerCase();
    const file = firefox ? app.firefoxFolder + '\\manifest.json' : app.folder;
    await click('setup' + name);
    assert.deepEqual(commands, [launch]);
    assert.deepEqual(copies, [address]);
    assert.equal($('setupAddress').value, address);
    assert.equal($('connectorPath').value, file);
    assert.equal($('firefoxGuide').hidden, !firefox);
    assert.equal($('unpackedGuide').hidden, firefox);
    await click('copyFolder');
    await click('extensionPage');
    await click('openFolder');
    assert.deepEqual(copies, [address, file, address]);
    assert.deepEqual(commands, [launch, firefox ? 'firefoxFolder' : 'folder']);
  });
}

test('the current Chromium browser stays put while Firefox opens its temporary add-on manager', async () => {
  for (const name of ['Chrome', 'Edge', 'Firefox']) {
    const { click, commands, copies } = await panel(name.toLowerCase());
    await click('setup' + name);
    assert.deepEqual(commands, name === 'Firefox' ? ['firefox'] : []);
    assert.equal(copies.length, 1);
  }
});

test('switching back from Firefox restores the Chromium folder and copy target', async () => {
  const { $, click, commands, copies } = await panel('edge');
  await click('setupFirefox');
  await click('setupEdge');
  await click('copyFolder');
  await click('openFolder');
  assert.equal($('firefoxGuide').hidden, true);
  assert.deepEqual(commands, ['firefoxDashboard', 'folder']);
  assert.deepEqual(copies, ['about:debugging#/runtime/this-firefox', 'edge://extensions/', app.folder]);
});

test('connected users can reopen the setup guide without launching another browser', async () => {
  const { $, click, commands, copies } = await panel('edge', { connected: true });
  assert.equal($('connection').hidden, true);
  assert.equal($('browserSetup').hidden, false);
  await click('browserSetup');
  assert.equal($('connection').hidden, false);
  assert.equal($('browserSetup')['aria-expanded'], 'true');
  await click('browserSetup');
  assert.equal($('connection').hidden, true);
  assert.deepEqual(commands, []);
  assert.deepEqual(copies, []);
});

test('clipboard denial selects the address and connector path for manual copying', async () => {
  const { $, click, copies } = await panel('chrome', { denied: true });
  await click('setupChrome');
  assert.equal($('setupAddress').selected, true);
  await click('copyFolder');
  assert.equal($('connectorPath').selected, true);
  assert.deepEqual(copies, []);
});
