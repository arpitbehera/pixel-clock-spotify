const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function page(hostname) {
  const elements = new Map();
  const media = [];
  const metadata = { title: 'Song', artist: 'Artist', album: 'Album', artwork: [{ src: 'https://images.zig-zag.fm/art.jpg' }] };
  const context = vm.createContext({
    document: {
      title: 'Page title',
      querySelector: selector => elements.get(selector) ?? null,
      querySelectorAll: selector => ['audio, video', 'video.html5-main-video'].includes(selector)
        ? media : selector.split(', ').flatMap(match => elements.get(match) ?? [])
    },
    navigator: { mediaSession: { metadata, playbackState: 'none' } },
    location: { hostname, href: 'https://' + hostname + '/' },
    getComputedStyle: () => ({ pointerEvents: 'auto' }), Date, URL, CustomEvent: class {}, dispatchEvent() {},
  });
  const script = readFileSync(path.join(__dirname, '../../browser/shared/player.js'), 'utf8');
  const inject = () => vm.runInContext(script + '\nPixelClockPlayer', context);
  return { media, player: inject(), inject, elements, location: context.location, session: context.navigator.mediaSession };
}

test('a second injection reuses the document player and the page media hooks', () => {
  const p = page('www.zig-zag.fm');
  assert.equal(p.inject(), p.player);

  const session = { setPositionState() {}, setActionHandler() {} };
  const context = vm.createContext({ navigator: { mediaSession: session }, location: p.location, document: new EventTarget() });
  const bridge = readFileSync(path.join(__dirname, '../../browser/shared/page-media.js'), 'utf8');
  vm.runInContext(bridge, context);
  const first = session.setPositionState;
  vm.runInContext(bridge, context);
  assert.equal(session.setPositionState, first);
});

test('zig~zag uses the site timeline instead of its looping one-second audio anchor', () => {
  const { player, media, session } = page('www.zig-zag.fm');
  media.push({ paused: false, duration: 1, currentTime: 0.4 });
  session.playbackState = 'playing';
  const snapshot = player.read({ timeline: { duration: 129, position: 43, rate: 1, playing: true, at: 1000 } }, 2000);
  assert.deepEqual([snapshot.title, snapshot.album, snapshot.duration, snapshot.position, snapshot.playing],
    ['Song','Album',129,44,true]);
  session.playbackState = 'none';
  assert.equal(player.read({}, 2000).pending, true);
});

test('YouTube reads local video progress and clears ended sessions regardless of lingering Media Session state', () => {
  const { player, media, session } = page('www.youtube.com');
  session.playbackState = 'playing';
  const video = { paused: false, ended: false, readyState: 4, playbackRate: 1.5, duration: 120, currentTime: 50 };
  media.push(video);
  const state = player.read({}, 1000);
  assert.deepEqual([state.playing, state.duration, state.position, state.rate], [true,120,50,1.5]);
  video.ended = true;
  assert.equal(player.read({}, 1000), null);
});

test('a page that loses its player and retains only a document title has no paused session', () => {
  const { player, media, session } = page('www.youtube.com');
  session.metadata = null;
  const video = { paused: true, ended: false, readyState: 4, duration: 120, currentTime: 50 };
  media.push(video);
  assert.equal(player.read({}, 1000).playing, false);
  media.pop();
  assert.equal(player.read({}, 2000), null);
});

test('detached SoundCloud audio and unsupported artwork URLs', () => {
  const { player, session } = page('soundcloud.com');
  session.metadata.artwork = [{ src: 'http://unsafe.invalid/cover' }];
  const detached = { playing: true, duration: 140, position: 12, rate: 1.5, at: 2000 };
  const state = player.read({ detached }, 4000);
  assert.deepEqual([state.playing, state.position, state.duration, state.artwork], [true,15,140,'']);
});

test('Spotify Web does not claim local playback based on a remote device control', () => {
  const { player } = page('open.spotify.com');
  assert.equal(player.read({}, 2000), null);
});

test('zig~zag advertises and clicks the exact enabled site buttons, including site mode changes', () => {
  const { player, session, elements } = page('zig-zag.fm');
  session.playbackState = 'playing';
  let clicks = 0;
  const button = { disabled: false, closest: () => null, checkVisibility: () => true, click: () => clicks++ };
  elements.set('[data-testid="bottom-bar-action-row"] button[data-testid="explore-button"]', button);
  let current = player.read({}, 2000);
  assert.deepEqual([current.canRandom, current.canNext], [true, false]);
  player.control('random', true);
  assert.equal(clicks, 1);
  button.disabled = true;
  current = player.read({}, 2000);
  assert.equal(current.canRandom, false);
  player.control('random', true);
  player.control('next', true);
  assert.equal(clicks, 1);
});

test('paused DOM media cannot hide a playing detached SoundCloud track', () => {
  const { player, media } = page('soundcloud.com');
  media.push({ localName: 'video', paused: true, readyState: 4, duration: 12, currentTime: 4 });
  const state = player.read({ detached: { playing: true, position: 3, duration: 144, rate: 1, at: 1000 } }, 2000);
  assert.deepEqual([state.playing, state.duration, state.position], [true,144,4]);
});

test('YouTube fallback artwork follows the current video and excludes underlying track metadata during ads', () => {
  const { player, media, session, location, elements } = page('www.youtube.com');
  session.metadata = null;
  media.push({ paused: false, readyState: 4, duration: 140, currentTime: 3, playbackRate: 1 });
  for (const id of ['AbcDE234_k-', 'bAAAAAA1222']) {
    location.href = 'https://www.youtube.com/watch?v=' + id;
    assert.equal(player.read({}, 1000).artwork, 'https://i.ytimg.com/vi/' + id + '/mqdefault.jpg');
  }
  elements.set('#movie_player.ad-showing', {});
  const ad = player.read({}, 1000);
  assert.deepEqual([ad.title,ad.artwork], ['Advertisement','']);
});

test('prefers WIC-compatible artwork and substitutes the current YouTube JPEG for WebP-only metadata', () => {
  const { player, session, location } = page('music.youtube.com');
  location.href = 'https://music.youtube.com/watch?v=5NV6Rdv1a3I';
  session.playbackState = 'playing';
  session.metadata.artwork = [
    { src: 'https://i.ytimg.com/vi_webp/5NV6Rdv1a3I/mqdefault.webp', type: 'image/webp' },
    { src: 'https://i.ytimg.com/vi/5NV6Rdv1a3I/album.png', type: 'image/png' }
  ];
  assert.equal(player.read({}, 1000).artwork, session.metadata.artwork[1].src);
  session.metadata.artwork.pop();
  assert.equal(player.read({}, 1000).artwork, 'https://i.ytimg.com/vi/5NV6Rdv1a3I/mqdefault.jpg');
});

test('the selected zig embed must be playing; ignore preview frames, buffering, and cued videos', () => {
  const { player, session, elements } = page('www.zig-zag.fm');
  const frame = { contentWindow: {}, isConnected: true };
  elements.set('[data-testid="youtube-embed"] iframe#youtube-player', frame);
  session.playbackState = 'playing'; // zig mirrors buffering as "playing" on the silent anchor.
  const event = (source, state) => ({ source, origin: 'https://www.youtube.com', data: JSON.stringify({ event: 'onStateChange', info: state }) });
  assert.equal(player.observeEmbed(event({}, 3)), false);
  assert.equal(player.observeEmbed(event(frame.contentWindow, 3)), true);
  assert.equal(player.read({}, 1000).pending, true);
  assert.equal(player.observeEmbed(event(frame.contentWindow, 1)), true);
  assert.equal(player.read({}, 1000).playing, true);
  assert.equal(player.observeEmbed(event(frame.contentWindow, 5)), true);
  assert.equal(player.read({}, 1000), null);
});

test('YouTube transformed jpg URLs may serve AVIF despite a declared JPEG MIME type', () => {
  const { player, session, location } = page('www.youtube.com');
  location.href = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';
  session.playbackState = 'playing';
  session.metadata.artwork = [{ src: 'https://i.ytimg.com/vi/jNQXAC9IVRw/hqdefault.jpg?sqp=transform', type: 'image/jpeg' }];
  assert.equal(player.read({}, 1200).artwork, 'https://i.ytimg.com/vi/jNQXAC9IVRw/mqdefault.jpg');
});

test('a stale YouTube Music playback flag cannot promote an empty or failed video', () => {
  const { player, media, session } = page('music.youtube.com');
  session.playbackState = 'playing';
  const video = { paused: true, ended: false, readyState: 0, currentTime: 0, playbackRate: 1 };
  media.push(video);
  assert.equal(player.read({}, 2000), null);

  Object.assign(video, { paused: false, readyState: 4, error: { code: 3 } });
  assert.equal(player.read({}, 2000), null);
});

test('zig accepts an explicit pause before its iframe confirms it and freezes a stale playing timeline', () => {
  const { player, session, elements } = page('zig-zag.fm');
  const frame = { contentWindow: {}, isConnected: true };
  elements.set('[data-testid="youtube-embed"] iframe#youtube-player', frame);
  const embed = info => player.observeEmbed({ source: frame.contentWindow, origin: 'https://www.youtube.com',
    data: JSON.stringify({ event: 'onStateChange', info }) });
  session.playbackState = 'playing';
  const bridge = { timeline: { duration: 129, position: 20, rate: 1, playing: true, at: 1000 } };
  embed(1);
  assert.equal(player.read(bridge, 1000).playing, true);
  session.playbackState = 'paused';
  assert.equal(player.read(bridge, 2000)?.playing, false);
  session.playbackState = 'none';
  assert.equal(player.read(bridge, 2100)?.pending, true);
  embed(2);
  session.playbackState = 'playing';
  assert.equal(player.read(bridge, 3000).position, 21);
  assert.equal(player.read(bridge, 10000).position, 21);
  bridge.timeline = { duration: 129, position: 50, rate: 1, playing: false, at: 11000 };
  assert.equal(player.read(bridge, 12000).position, 50);
  embed(0);
  assert.equal(player.read(bridge, 12000), null);
});
