const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function event() {
  const listeners = [];
  return { addListener: fn => listeners.push(fn), fire: (...args) => listeners.forEach(fn => fn(...args)) };
}

function port(host, id, frameId = 0) {
  return {
    name: 'pixel-clock:' + id,
    sender: { url: 'https://' + host + '/', tab: { id: 5 }, frameId },
    sent: [], onMessage: event(), onDisconnect: event(),
    postMessage(value) { this.sent.push(structuredClone(value)); },
    disconnect() { this.disconnected = true; this.onDisconnect.fire(); }
  };
}

function harness({ tabs = { onUpdated: event(), query: async () => [] }, scripting = {} } = {}) {
  const hosts = [];
  const timers = new Set();
  const permissions = { onAdded: event() };
  const runtime = {
    onConnect: event(), onStartup: event(), onInstalled: event(), getManifest: () => ({ version: '1.2.2' }),
    connectNative(name) {
      assert.equal(name, 'org.pixelclock.media');
      const host = port();
      hosts.push(host);
      return host;
    }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../browser/shared/background.js'), 'utf8'), {
    chrome: { runtime, tabs, scripting, permissions }, URL, Date, setTimeout(fn) { timers.add(fn); return fn; }, clearTimeout(fn) { timers.delete(fn); }
  });
  function connect(host, id, frame) {
    const tab = port(host, id, frame);
    runtime.onConnect.fire(tab);
    return tab;
  }
  return { hosts, timers, connect, runtime, permissions };
}
const firstId = '4b4312c7-7683-4324-a632-e79086b189cb';
const otherId = '43c5b696-fae6-4416-aa94-cc9eb0bebf50';
const playback = { type: 'state', playing: true, position: 3, duration: 150, rate: 1, observedAt: 20, activatedAt: 16 };

test('routes commands by document, scopes the reported host, and forgets a closed player', () => {
  const { connect, hosts } = harness();
  const yt = connect('music.youtube.com', firstId);
  const zig = connect('www.zig-zag.fm', otherId);
  assert.equal(hosts.length, 0);
  yt.onMessage.fire({ ...playback, host: 'open.spotify.com' });
  zig.onMessage.fire({ ...playback, canPrevious: true });
  assert.deepEqual(hosts[0].sent.map(m => [m.host,m.id]), [['music.youtube.com',firstId], ['www.zig-zag.fm',otherId]]);
  assert.equal(hosts[0].sent.at(-1).canPrevious, true);
  for (const action of ['previous', 'random', 'next']) {
    hosts[0].onMessage.fire({ type: 'command', id: otherId, action, expectedPlaying: true });
    assert.equal(zig.sent.at(-1).action, action);
  }
  assert.equal(yt.sent.length, 0);
  zig.disconnect();
  assert.deepEqual(hosts[0].sent.at(-1), { type: 'remove', id: otherId });
  hosts[0].onMessage.fire({ type: 'command', id: otherId, action: 'next', expectedPlaying: true });
  assert.equal(zig.sent.length, 3);
  yt.disconnect();
  assert.equal(hosts[0].disconnected, true);
});

test('reconnect replays live and paused documents with the original observation and activation', () => {
  const { connect, hosts, timers } = harness();
  const a = connect('www.youtube.com', firstId);
  const b = connect('soundcloud.com', otherId);
  a.onMessage.fire(playback);
  b.onMessage.fire(playback);
  hosts[0].disconnect();
  b.onMessage.fire({ ...playback, playing: false, position: 13, observedAt: 26 });
  assert.equal(timers.size, 1);
  const [retry] = timers;
  retry();
  const [playing, paused] = hosts[1].sent;
  assert.equal(playing.activatedAt, 16);
  assert.equal(playing.observedAt, 20);
  assert.deepEqual([paused.playing, paused.position, paused.observedAt], [false,13,26]);
});

test('ignores unsupported senders and never opens the native host for a never-playing page', () => {
  const { connect, hosts } = harness();
  for (const [host, frame] of [['youtube.com.example.org', 0], ['www.youtube.com',1]]) {
    connect(host, firstId, frame).onMessage.fire(playback);
  }
  connect('soundcloud.com', otherId).onMessage.fire({ ...playback, playing: false, activatedAt: 0 });
  assert.equal(hosts.length, 0);
});

test('a disconnect between native writes replays the newest state on the next connection', () => {
  const { connect, hosts, timers } = harness();
  const tab = connect('www.zig-zag.fm', firstId);
  tab.onMessage.fire(playback);
  hosts[0].postMessage = () => { throw Error('port closed'); };
  tab.onMessage.fire({ ...playback, title: 'replacement' });
  const [retry] = timers;
  retry();
  assert.equal(hosts[1].sent.at(-1).title, 'replacement');
});

test('an external pause retains its document route until the player closes', () => {
  const { connect, hosts, timers } = harness();
  const tab = connect('open.spotify.com', firstId);
  tab.onMessage.fire(playback);
  tab.onMessage.fire({ ...playback, playing: false });
  assert.ok(!hosts[0].disconnected);
  assert.equal(timers.size, 0);
  hosts[0].onMessage.fire({ type: 'command', id: firstId, action: 'toggle', expectedPlaying: false });
  assert.equal(tab.sent.at(-1).expectedPlaying, false);
  tab.onMessage.fire({ ...playback, activatedAt: 61 });
  assert.equal(hosts.length, 1);
  assert.equal(hosts[0].sent.at(-1).activatedAt, 61);
  tab.disconnect();
  assert.ok(hosts[0].disconnected);
});

test('an applet pause keeps a command route but only retries a lost paused-only relay once', () => {
  const { connect, hosts, timers } = harness();
  const tab = connect('www.youtube.com', firstId);
  tab.onMessage.fire(playback);
  hosts[0].onMessage.fire({ type: 'command', id: firstId, action: 'toggle', expectedPlaying: true });
  tab.onMessage.fire({ ...playback, playing: false });
  assert.ok(!hosts[0].disconnected);
  hosts[0].disconnect();
  const [retry] = timers;
  timers.delete(retry);
  retry();
  assert.equal(hosts.length, 2);
  hosts[1].disconnect();
  assert.equal(timers.size, 0);
  tab.onMessage.fire({ ...playback, playing: false, title: 'Still paused' });
  assert.equal(hosts.length, 2);
  tab.onMessage.fire(playback);
  assert.equal(hosts.length, 3);
});

test('active retry backs off to a minute; a new playing document bypasses the pending retry', () => {
  const { connect, hosts, timers } = harness();
  const tab = connect('www.youtube.com', firstId);
  tab.onMessage.fire(playback);
  for (const nextDelay of [2000, 4000, 8000, 16000, 32000, 60000, 60000]) {
    hosts.at(-1).disconnect();
    assert.equal(tab.sent.at(-1).nextDelay, nextDelay);
    const [retry] = timers;
    timers.delete(retry);
    retry();
  }
  hosts.at(-1).disconnect();
  assert.equal(timers.size, 1);
  connect('soundcloud.com', otherId).onMessage.fire(playback);
  assert.equal(timers.size, 0);
  assert.deepEqual(hosts.at(-1).sent.map(state => state.id), [firstId, otherId]);
});


test('startup and update recover only missing zig documents, preserve an existing bridge and pin the top document', async () => {
  const tab = (id, url) => ({ id, url, status: 'complete' });
  const open = [tab(1, 'https://zig-zag.fm/'), tab(2, 'https://www.zig-zag.fm/path'), tab(3, 'https://zig-zag.fm/'),
    tab(4, 'https://evil.zig-zag.fm/'), tab(5, 'https://example.org/'), tab(6, 'http://zig-zag.fm/')];
  const pings = [], injected = [], queries = [];
  const tabs = {
    onUpdated: event(),
    async query(filter) { queries.push([...filter.url]); return open; },
    async sendMessage(id, message, options) {
      pings.push([id, message.type, options.frameId]);
      if (id === 1) return { version: '1.2.2' };
      if (id === 2) throw Error('No receiving end');
      return { version: '1.2.0' };
    }
  };
  const scripting = { async executeScript({ target, world, files, func }) {
    const id = target.tabId;
    if (!files) {
      assert.deepEqual([...target.frameIds], [0]);
      const document = new EventTarget();
      if (id === 3) document.addEventListener('pixelclock-media-query', () =>
        queueMicrotask(() => document.dispatchEvent(new Event('pixelclock-media-state'))));
      const location = new URL(open[id - 1].url);
      const window = {}; window.top = window;
      const result = await vm.runInNewContext('(' + func.toString() + ')()', { document, window, location, Event });
      return [{ documentId: 'doc-' + id, frameId: 0, result }];
    }
    injected.push([id, [...target.documentIds], world, [...files]]);
    return [{ frameId: 0, documentId: 'doc-' + id }];
  } };
  const { runtime } = harness({ tabs, scripting });
  runtime.onStartup.fire();
  runtime.onInstalled.fire({ reason: 'update' });
  tabs.onUpdated.fire(2, { status: 'complete' }, open[1]);
  tabs.onUpdated.fire(5, { status: 'complete' }, open[4]);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(queries.length > 0);
  assert.deepEqual(queries[0].sort(), ['https://www.zig-zag.fm/*', 'https://zig-zag.fm/*']);
  assert.deepEqual(new Set(pings.map(([id]) => id)), new Set([1, 2, 3]));
  assert.ok(pings.every(([, type, frame]) => type === 'pixel-clock-ready' && frame === 0));
  assert.deepEqual(injected.filter(([id]) => id === 2), [
    [2, ['doc-2'], 'MAIN', ['page-media.js']],
    [2, ['doc-2'], 'ISOLATED', ['player.js', 'content.js']]
  ]);
  assert.deepEqual(injected.filter(([id]) => id === 3), [[3, ['doc-3'], 'ISOLATED', ['player.js', 'content.js']]]);
  assert.ok(injected.every(([id]) => id === 2 || id === 3));
});

test('a site grant retries an attach that started before access was available', async () => {
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const queries = [];
  let rejectInspection;
  const files = [];
  const tabs = {
    onUpdated: event(),
    async query({ url }) {
      queries.push([...url]);
      return [{ id: 1, url: 'https://www.zig-zag.fm/player', status: 'complete' }];
    },
    async sendMessage() { return null; }
  };
  const scripting = { async executeScript(injection) {
    if (injection.files) { files.push(...injection.files); return []; }
    if (!rejectInspection) return new Promise((_resolve, reject) => { rejectInspection = reject; });
    return [{ documentId: 'open-player', result: { bridge: false } }];
  } };
  const { permissions } = harness({ tabs, scripting });
  await settle();
  assert.equal(typeof rejectInspection, 'function', 'worker activation checks open players');
  permissions.onAdded.fire({ permissions: ['storage'] });
  permissions.onAdded.fire({ origins: ['https://evil.zig-zag.fm/*', 'http://www.zig-zag.fm/*'] });
  await settle();
  assert.equal(queries.length, 1);
  permissions.onAdded.fire({ origins: ['*://www.zig-zag.fm/*'] });
  await settle();
  rejectInspection(Error('Site access was withheld'));
  await settle();
  assert.deepEqual(queries.at(-1), ['https://www.zig-zag.fm/*']);
  assert.deepEqual(files, ['page-media.js', 'player.js', 'content.js']);
});

test('broad HTTPS grants scan only the two supported zig origins', async () => {
  const queries = [];
  const tabs = { onUpdated: event(), async query({ url }) { queries.push([...url]); return []; } };
  const { permissions } = harness({ tabs });
  for (const pattern of ['https://*.zig-zag.fm/*', '*://*/*', '<all_urls>']) {
    queries.length = 0;
    permissions.onAdded.fire({ origins: [pattern] });
    assert.deepEqual(queries, [['https://zig-zag.fm/*', 'https://www.zig-zag.fm/*']]);
  }
});
