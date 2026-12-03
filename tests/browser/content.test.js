const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

function setup() {
  const document = new EventTarget();
  document.querySelector = () => null;
  const window = new EventTarget();
  const ports = [];
  const commands = [];
  const listeners = [];
  let clock = 1000;
  const state = { title: 'Song', artist: '', album: '', artwork: '', playing: false, position: 12, duration: 100, rate: 1 };
  const runtime = { id: 'test', getManifest: () => ({ version: '1.2.2' }),
    onMessage: { addListener(listener) { listeners.push(listener); } }, connect({ name }) {
    const port = { name, sent: [], onMessage: { addListener(fn) { port.command = fn; } },
      onDisconnect: { addListener(fn) { port.closed = fn; } }, postMessage(message) { port.sent.push({ ...message }); },
      disconnect() { port.disconnected = true; port.closed(); } };
    ports.push(port);
    return port;
  } };
  const globals = {
    document, window, navigator: {}, crypto, chrome: { runtime }, Date: { now: () => clock },
    CustomEvent, Event, URL, setTimeout, clearTimeout, queueMicrotask, MutationObserver: class { observe() {} disconnect() {} },
    PixelClockPlayer: { playerRoot: '#player', read: () => ({ ...state }), control: (...args) => commands.push(args) }
  };
  const source = fs.readFileSync(path.join(__dirname, '../../browser/shared/content.js'), 'utf8');
  const inject = () => vm.runInNewContext(source, globals);
  inject();
  const settle = () => new Promise(resolve => setImmediate(resolve));
  async function signal(type, target = document) { target.dispatchEvent(new Event(type)); await settle(); }
  return { state, ports, document, window, commands, signal, settle, inject, listeners, time(value) { clock = value; } };
}

test('reattaching the observer keeps one ready listener and one route for the playing document', async () => {
  const p = setup();
  p.state.playing = true;
  await p.signal('playing');
  p.inject();
  await p.settle();
  assert.equal(p.listeners.length, 1);
  let version;
  p.listeners[0]({ type: 'pixel-clock-ready' }, { id: 'test' }, reply => { version = reply.version; });
  assert.equal(version, '1.2.2');
  assert.equal(p.ports.length, 1);
});

test('activation belongs to play/resume; redundant metadata, drift-free progress, pause, and BFCache restore preserve it', async () => {
  const p = setup();
  await p.settle();
  assert.equal(p.ports.length, 0);
  p.state.playing = true;
  await p.signal('playing');
  const port = p.ports[0];
  assert.deepEqual([port.sent.length, port.sent[0].activatedAt, port.sent[0].observedAt], [1,1000,1000]);
  p.time(3000);
  p.state.position += 2;
  await p.signal('durationchange');
  assert.equal(port.sent.length, 1);
  p.state.title = 'Changed';
  await p.signal('loadedmetadata');
  assert.equal(port.sent.at(-1).activatedAt, 1000);
  p.state.playing = false;
  await p.signal('pause');
  assert.equal(port.sent.at(-1).playing, false);
  await p.signal('pagehide', p.window);
  assert.equal(port.disconnected, true);
  await p.signal('pageshow', p.window);
  assert.equal(p.ports.length, 1);
  p.time(4000);
  p.state.playing = true;
  await p.signal('playing');
  assert.equal(p.ports[1].sent.at(-1).activatedAt, 4000);
});

test('a paused document can reconnect to a restarted extension worker', async () => {
  const p = setup();
  p.state.playing = true;
  await p.signal('playing');
  p.state.playing = false;
  await p.signal('pause');
  p.ports[0].disconnect();
  await p.signal('visibilitychange');
  assert.equal(p.ports.length, 2);
  assert.equal(p.ports[1].sent[0].playing, false);
  assert.equal(p.ports[1].sent[0].activatedAt, 1000);
});

test('commands require the displayed playback state and document for both playing and paused players', async () => {
  const p = setup();
  p.state.playing = true;
  await p.signal('playing');
  const port = p.ports[0];
  const id = port.name.slice('pixel-clock:'.length);
  const command = { type: 'command', id, action: 'toggle', expectedPlaying: true };
  p.state.playing = false;
  port.command(command);
  port.command({ ...command, action: 'random' });
  port.command({ ...command, id: 'different-document', expectedPlaying: false });
  assert.equal(p.commands.length, 0);
  port.command({ ...command, expectedPlaying: false });
  for (const action of ['previous', 'random', 'next']) {
    port.command({ ...command, action, expectedPlaying: false });
    port.command({ ...command, action, expectedPlaying: true });
    port.command({ ...command, action, expectedPlaying: undefined });
    port.command({ ...command, action, id: 'different-document', expectedPlaying: false });
  }
  assert.deepEqual(p.commands, [['toggle',false], ['previous',false], ['random',false], ['next',false]]);
  p.state.playing = true;
  port.command({ ...command, action: 'previous', expectedPlaying: false });
  assert.equal(p.commands.length, 4);
});

test('buffering followed by a pause retains the original activation and document', async () => {
  const p = setup();
  p.state.playing = true;
  await p.signal('playing');
  const port = p.ports[0];
  p.state.playing = false;
  p.state.pending = true;
  await p.signal('waiting');
  assert.equal(port.sent.length, 1);
  assert.ok(!port.disconnected);
  p.time(2000);
  delete p.state.pending;
  await p.signal('pause');
  assert.deepEqual([port.sent.at(-1).playing, port.sent.at(-1).activatedAt], [false, 1000]);
});

test('freezing a background tab preserves an established paused session until navigation', async () => {
  const p = setup();
  p.state.playing = true;
  await p.signal('playing');
  p.state.playing = false;
  await p.signal('pause');
  const port = p.ports[0];
  await p.signal('freeze');
  assert.ok(!port.disconnected);
  await p.signal('resume');
  assert.equal(p.ports.length, 1);
  assert.equal(port.sent.at(-1).playing, false);
  await p.signal('pagehide', p.window);
  assert.ok(port.disconnected);
});

test('prolonged buffering releases the route and a later confirmed pause can restore it', async () => {
  const p = setup();
  p.state.playing = true;
  await p.signal('playing');
  const original = p.ports[0];
  p.state.playing = false;
  p.state.pending = true;
  await p.signal('waiting');
  await new Promise(resolve => setTimeout(resolve, 850));
  assert.ok(original.disconnected);
  delete p.state.pending;
  await p.signal('pause');
  assert.equal(p.ports.length, 2);
  assert.equal(p.ports[1].name, original.name);
  assert.deepEqual([p.ports[1].sent[0].playing, p.ports[1].sent[0].activatedAt], [false, 1000]);
});

test('a change in Previous availability publishes a new paused snapshot', async () => {
  const p = setup();
  Object.assign(p.state, { playing: true, canPrevious: false });
  await p.signal('playing');
  const port = p.ports[0];
  p.state.playing = false;
  await p.signal('pause');
  p.state.canPrevious = true;
  await p.signal('visibilitychange');
  assert.equal(port.sent.at(-1).canPrevious, true);
  assert.equal(port.sent.at(-1).playing, false);
});
