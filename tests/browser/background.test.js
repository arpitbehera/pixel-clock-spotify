const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function event() {
  const listeners = [];
  return { addListener: fn => listeners.push(fn), fire: value => listeners.forEach(fn => fn(value)) };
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

function harness() {
  const hosts = [];
  const timers = new Set();
  const runtime = {
    onConnect: event(), connectNative(name) {
      assert.equal(name, 'org.pixelclock.media');
      const host = port();
      hosts.push(host);
      return host;
    }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../browser/shared/background.js'), 'utf8'), {
    chrome: { runtime }, URL, Date, setTimeout(fn) { timers.add(fn); return fn; }, clearTimeout(fn) { timers.delete(fn); }
  });
  function connect(host, id, frame) {
    const tab = port(host, id, frame);
    runtime.onConnect.fire(tab);
    return tab;
  }
  return { hosts, timers, connect };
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
  zig.onMessage.fire(playback);
  assert.deepEqual(hosts[0].sent.map(m => [m.host,m.id]), [['music.youtube.com',firstId], ['www.zig-zag.fm',otherId]]);
  hosts[0].onMessage.fire({ type: 'command', id: otherId, action: 'random' });
  assert.equal(yt.sent.length, 0);
  assert.equal(zig.sent.at(-1).action, 'random');
  zig.disconnect();
  assert.deepEqual(hosts[0].sent.at(-1), { type: 'remove', id: otherId });
  hosts[0].onMessage.fire({ type: 'command', id: otherId, action: 'next' });
  assert.equal(zig.sent.length, 1);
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
