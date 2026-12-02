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
  let clock = 1000;
  const state = { title: 'Song', artist: '', album: '', artwork: '', playing: false, position: 12, duration: 100, rate: 1 };
  const runtime = { id: 'test', connect({ name }) {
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
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../browser/shared/content.js'), 'utf8'), globals);
  const settle = () => new Promise(resolve => setImmediate(resolve));
  async function signal(type, target = document) { target.dispatchEvent(new Event(type)); await settle(); }
  return { state, ports, document, window, commands, signal, settle, time(value) { clock = value; } };
}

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

test('racing toggle and paused zig controls do nothing and the command never selects a different player', async () => {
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
  assert.deepEqual(p.commands, [['toggle',false]]);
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
