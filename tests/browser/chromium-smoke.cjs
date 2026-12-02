// Optional integration check. With Playwright and its Chromium installed, run
// node tests/browser/chromium-smoke.cjs. CHROMIUM_PATH can override the binary.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { chromium } = require('playwright');

const source = path.resolve(__dirname, '../../browser');
const pageMarkup = `<div data-testid="player-control-bar">
  <button aria-label="Pause" onclick="navigator.mediaSession.playbackState='paused'">Pause</button>
</div>
<div data-testid="bottom-bar-action-row">
  <button data-testid="explore-button" onclick="document.body.dataset.random='yes'">Explore</button>
  <button data-testid="next-button" onclick="document.body.dataset.next='yes'">Next</button>
</div>`;

// Substitute only the native endpoint inside the temporary extension. Chromium
// runs the installed manifests, both JS worlds, service worker and document ports.
function installRecordingHost() {
  globalThis.messages = [];
  let commandHandler;
  globalThis.issueCommand = command => commandHandler(command);
  chrome.runtime.connectNative = () => ({
    onMessage: { addListener(fn) { commandHandler = fn; } },
    onDisconnect: { addListener() {} },
    postMessage(message) { messages.push(message); },
    disconnect() {}
  });
}

async function eventually(check, description) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await wait(40);
  }
  throw Error('Timed out waiting for ' + description);
}

async function play(page, title, position) {
  await page.evaluate(({ title, position }) => {
    navigator.mediaSession.metadata = new MediaMetadata({
      title, artist: 'Test artist', album: 'Release',
      artwork: [{ src: 'https://i.ytimg.com/vi/abc/hqdefault.jpg' }]
    });
    navigator.mediaSession.playbackState = 'playing';
    navigator.mediaSession.setPositionState({ duration: 156, position, playbackRate: 1.25 });
  }, { title, position });
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pixel-clock-extension-'));
  let context;
  try {
    const extension = path.join(dir, 'extension');
    fs.cpSync(path.join(source, 'shared'), extension, { recursive: true });
    fs.copyFileSync(path.join(source, 'chrome/manifest.json'), path.join(extension, 'manifest.json'));
    const workerScript = path.join(extension, 'background.js');
    fs.writeFileSync(workerScript, '(' + installRecordingHost.toString() + ')();\n' + fs.readFileSync(workerScript, 'utf8'));
    context = await chromium.launchPersistentContext(path.join(dir, 'profile'), {
      channel: 'chromium', executablePath: process.env.CHROMIUM_PATH, headless: true,
      args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension],
      ignoreDefaultArgs: ['--disable-extensions']
    });
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    assert.equal(new URL(worker.url()).hostname, 'oaljlicmoijijlkkdaklodmdiffnfpel');
    const snapshots = () => worker.evaluate(() => messages);
    await context.route('**/*', route => route.fulfill({ contentType: 'text/html', body: pageMarkup }));
    const zig = await context.newPage();
    const music = await context.newPage();
    await zig.goto('https://www.zig-zag.fm/');
    await music.goto('https://music.youtube.com/');
    assert.equal((await snapshots()).length, 0);
    await play(zig, 'Zig song', 11);
    await play(music, 'YouTube Music song', 45);
    await music.bringToFront();
    await eventually(async () => new Set((await snapshots()).map(m => m.host)).size === 2, 'both documents');
    const lastZig = async () => (await snapshots()).filter(m => m.host === 'www.zig-zag.fm').at(-1);
    const state = await lastZig();
    assert.deepEqual([state.title, state.artist, state.album, state.duration, state.rate],
      ['Zig song', 'Test artist', 'Release', 156, 1.25]);
    assert.ok(state.position >= 11 && state.position < 15);
    assert.ok(state.canRandom && state.canNext);

    const send = action => worker.evaluate(command => issueCommand(command),
      { type: 'command', id: state.id, action, expectedPlaying: true });
    await send('random');
    await send('next');
    await eventually(() => zig.evaluate(() => document.body.dataset.random && document.body.dataset.next), 'Zig controls');
    assert.equal(await music.evaluate(() => document.body.dataset.random), undefined);
    await zig.evaluate(() => { document.querySelector('[data-testid="next-button"]').disabled = true; });
    await eventually(async () => (await lastZig()).canNext === false, 'disabled Next');
    await send('toggle');
    await eventually(async () => (await lastZig()).playing === false, 'targeted pause');
    assert.equal(await music.evaluate(() => navigator.mediaSession.playbackState), 'playing');
    await zig.close();
    await eventually(async () => (await snapshots()).some(m => m.type === 'remove' && m.id === state.id), 'document removal');
    // YouTube Music may ask for confirmation when leaving during playback.
    // A cancelled close keeps the original document and its control route alive.
    const musicId = (await snapshots()).find(m => m.host === 'music.youtube.com').id;
    await music.evaluate(() => addEventListener('beforeunload', event => {
      event.preventDefault();
      event.returnValue = '';
    }));
    await music.locator('[data-testid="explore-button"]').click(); // Required user activation for a browser prompt.
    async function closeMusic(leave) {
      const pending = music.waitForEvent('dialog', { timeout: 8000 });
      await music.close({ runBeforeUnload: true });
      const dialog = await pending;
      assert.equal(dialog.type(), 'beforeunload');
      if (leave) await dialog.accept();
      else await dialog.dismiss();
    }
    await closeMusic(false);
    await play(music, 'Still playing', 51);
    await eventually(async () => (await snapshots()).some(m => m.id === musicId && m.title === 'Still playing' && m.playing),
      'same playing document after cancelling navigation');
    assert.ok(!(await snapshots()).some(m => m.id === musicId && m.type === 'remove'));
    await closeMusic(true);
    await eventually(async () => (await snapshots()).some(m => m.id === musicId && m.type === 'remove'),
      'document removed after confirming navigation');

    // SoundCloud may mount its playback bar well after DOMContentLoaded. A
    // class-only play transition on that bar must wake an otherwise idle page.
    const soundCloud = await context.newPage();
    await soundCloud.goto('https://soundcloud.com/');
    await soundCloud.evaluate(() => {
      const bar = document.createElement('div');
      bar.className = 'playControls';
      bar.innerHTML = '<button class="playControls__play"></button><a class="playbackSoundBadge__titleLink">Late mount</a>';
      document.body.append(bar);
      bar.querySelector('button').addEventListener('click', event => event.currentTarget.classList.toggle('playing'));
    });
    await soundCloud.evaluate(() => document.querySelector('.playControls__play').classList.add('playing'));
    await eventually(async () => (await snapshots()).some(m => m.host === 'soundcloud.com' && m.playing && m.title === 'Late mount'),
      'SoundCloud late player mount and class-only playback');
    const soundCloudId = (await snapshots()).find(m => m.host === 'soundcloud.com').id;
    await soundCloud.locator('button.playControls__play').click();
    await eventually(async () => (await snapshots()).at(-1).playing === false, 'external pause of the last player');
    await worker.evaluate(id => issueCommand({ type: 'command', id, action: 'toggle', expectedPlaying: false }), soundCloudId);
    await eventually(async () => (await snapshots()).at(-1).id === soundCloudId && (await snapshots()).at(-1).playing,
      'resume of the externally paused document');
    console.log('Chromium extension smoke passed for independent playback, external pause and resume, controls, and cleanup.');
  } finally {
    await context?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
