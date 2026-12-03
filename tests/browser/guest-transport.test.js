const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const script = name => fs.readFileSync(path.join(__dirname, '../../browser/shared', name), 'utf8');

function guest() {
  const document = new EventTarget();
  const commands = [];
  const siteActions = [];
  let legacyCalls = 0;
  let alternateGuest = null;
  let frame = {
    src: 'https://www.youtube.com/embed/AbcDE234_k-?enablejsapi=1',
    contentWindow: { postMessage(message, origin) { commands.push([JSON.parse(message), origin]); } },
    closest: () => ({}), isConnected: true
  };
  document.addEventListener('pixelclock-media-transport', () => { legacyCalls++; });
  document.querySelector = selector => {
    if (selector.includes('guest-player-popup')) return alternateGuest ?? frame;
    return selector === '[data-testid="youtube-embed"] iframe#youtube-player' ? frame : null;
  };
  class MediaSession { setActionHandler() {} }
  const session = new MediaSession();
  const globals = { document, location: new URL('https://www.zig-zag.fm/'), navigator: { mediaSession: session },
    Event, CustomEvent, URL, Date, queueMicrotask };
  const player = vm.runInNewContext(script('player.js') + '\nglobalThis.PixelClockPlayer', globals);
  const bridge = () => vm.runInNewContext(script('page-media.js'), globals);
  const register = () => {
    for (const action of ['play', 'pause']) session.setActionHandler(action, () => siteActions.push(action));
  };
  return { player, frame, commands, siteActions, bridge, register,
    replaceFrame(next) { frame = next; }, secondGuest(next) { alternateGuest = next; }, legacyCalls: () => legacyCalls };
}

test('late guest transport pauses and resumes its selected YouTube player when the site registered first', () => {
  const g = guest();
  g.register();
  g.bridge();
  g.player.control('toggle', true);
  g.player.control('toggle', false);
  assert.deepEqual(g.commands, [
    [{ event: 'command', func: 'pauseVideo', args: [] }, 'https://www.youtube.com'],
    [{ event: 'command', func: 'playVideo', args: [] }, 'https://www.youtube.com']
  ]);
  assert.equal(g.legacyCalls(), 0);
});

test('captured site handlers receive a single guest action without an extra iframe or legacy command', () => {
  const g = guest();
  g.bridge();
  g.register();
  g.player.control('toggle', true);
  g.player.control('toggle', false);
  assert.deepEqual(g.siteActions, ['pause', 'play']);
  assert.equal(g.legacyCalls(), 0);
  assert.deepEqual(g.commands, []);
});

test('an older surviving bridge cannot double-send a repaired guest command', () => {
  const g = guest();
  g.player.control('toggle', true);
  assert.equal(g.legacyCalls(), 0);
  assert.equal(g.commands.length, 1);
  assert.equal(g.commands[0][0].func, 'pauseVideo');
});

test('guest fallback rejects another frame origin and a replacement that has not reported its state', () => {
  const g = guest();
  g.frame.src = 'https://www.youtube.com.example/embed/AbcDE234_k-';
  g.player.control('toggle', true);
  assert.deepEqual(g.commands, []);
  g.frame.src = 'https://www.youtube.com/embed/AbcDE234_k-';
  g.player.observeEmbed({ origin: 'https://www.youtube.com', source: g.frame.contentWindow,
    data: JSON.stringify({ event: 'onStateChange', info: 1 }) });
  g.replaceFrame({ ...g.frame, contentWindow: { postMessage() { assert.fail('targeted replacement'); } } });
  g.player.control('toggle', true);
  assert.equal(g.legacyCalls(), 0);
});

test('a secondary guest frame cannot take over transport from the selected site player during layout replacement', () => {
  const g = guest();
  g.frame.closest = () => null; // The selected main player is outside a guest strip.
  g.secondGuest({ ...g.frame, closest: () => ({}),
    contentWindow: { postMessage() { assert.fail('targeted secondary guest frame'); } } });
  g.player.control('toggle', true);
  assert.equal(g.legacyCalls(), 1);
  assert.deepEqual(g.commands, []);
});
