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
  <div data-testid="previous-button-slot"><div data-testid="previous-button-wrapper">
    <button aria-label="Previous" onclick="document.body.dataset.previousClicks=1+Number(document.body.dataset.previousClicks||0)">Previous</button>
  </div></div>
  <button data-testid="explore-button" onclick="document.body.dataset.randomClicks=1+Number(document.body.dataset.randomClicks||0)">Explore</button>
  <button data-testid="next-button" onclick="document.body.dataset.nextClicks=1+Number(document.body.dataset.nextClicks||0)">Next</button>
</div>`;

// Substitute only the native endpoint inside the temporary extension. Chromium
// runs the installed manifests, both JS worlds, service worker and document ports.
function installRecordingHost() {
  globalThis.messages = [];
  globalThis.injectedFiles = [];
  if (chrome.scripting) {
    const execute = chrome.scripting.executeScript.bind(chrome.scripting);
    chrome.scripting.executeScript = options => {
      if (options.files) injectedFiles.push([...options.files]);
      return execute(options);
    };
  }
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
    const manifestPath = path.join(extension, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(path.join(source, 'chrome/manifest.json'), 'utf8'));
    // The fixture's old install has normal coverage on www and no access to the bare
    // host. This leaves both a legacy bridge and a genuinely untouched document open.
    const oldInstall = structuredClone(manifest);
    oldInstall.version = '1.2.0';
    const bareHost = 'https://zig-zag.fm/*';
    oldInstall.host_permissions = manifest.host_permissions.filter(host => host !== bareHost);
    for (const script of oldInstall.content_scripts) script.matches = script.matches.filter(host => host !== bareHost);
    fs.writeFileSync(manifestPath, JSON.stringify(oldInstall));
    const workerScript = path.join(extension, 'background.js');
    fs.writeFileSync(workerScript, '(' + installRecordingHost.toString() + ')();\n' + fs.readFileSync(workerScript, 'utf8'));
    context = await chromium.launchPersistentContext(path.join(dir, 'profile'), {
      channel: 'chromium', executablePath: process.env.CHROMIUM_PATH, headless: true,
      args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension],
      ignoreDefaultArgs: ['--disable-extensions']
    });
    let worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    const extensionId = 'oaljlicmoijijlkkdaklodmdiffnfpel';
    assert.equal(new URL(worker.url()).hostname, extensionId);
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
    assert.deepEqual([state.canPrevious, state.canRandom, state.canNext], [true, true, true]);
    const send = (action, expectedPlaying = true) => worker.evaluate(command => issueCommand(command),
      { type: 'command', id: state.id, action, expectedPlaying });
    const navigation = ['previous', 'random', 'next'];
    const clicks = page => page.evaluate(() => ['previousClicks', 'randomClicks', 'nextClicks']
      .map(key => Number(document.body.dataset[key] || 0)));
    for (const action of navigation) await send(action);
    await eventually(async () => (await clicks(zig)).every(count => count === 1), 'three targeted playing actions');
    assert.deepEqual(await clicks(music), [0, 0, 0]);

    await send('toggle');
    await eventually(async () => (await lastZig()).playing === false, 'targeted pause');
    assert.equal(await music.evaluate(() => navigator.mediaSession.playbackState), 'playing');
    for (const action of navigation) {
      await send(action, true); // A command from the old playing snapshot must have no effect.
      await send(action, false);
    }
    await eventually(async () => (await clicks(zig)).every(count => count === 2), 'three targeted paused actions');

    await zig.locator('[data-testid="previous-button-slot"]').evaluate(slot => slot.classList.add('pointer-events-none'));
    await eventually(async () => (await lastZig()).canPrevious === false, 'hidden Previous slot');
    await send('previous', false);
    await zig.locator('[data-testid="next-button"]').evaluate(button => { button.disabled = true; });
    await eventually(async () => (await lastZig()).canNext === false, 'disabled Next');
    await send('next', false);
    await send('random', false);
    await eventually(async () => (await clicks(zig))[1] === 3, 'remaining available action');
    assert.deepEqual(await clicks(zig), [2, 3, 2]);
    await zig.locator('[data-testid="bottom-bar-action-row"]').evaluate(row => { row.inert = true; });
    await eventually(async () => (await lastZig()).canRandom === false, 'inert party controls');
    // The guest strip lives inside a popup that can remain mounted offscreen.
    await zig.locator('[data-testid="bottom-bar-action-row"]').evaluate(row => {
      row.outerHTML = `<div data-testid="guest-player-popup"><div class="player-card">
        <button data-testid="unauth-shuffle-button" onclick="document.body.dataset.guestShuffle='clicked'">Shuffle</button>
        <button data-testid="guest-page-next-button" onclick="document.body.dataset.guestNext='clicked'">Next</button>
      </div></div>`;
    });
    await eventually(async () => {
      const state = await lastZig();
      return !state.canPrevious && !state.canRandom && state.canNext;
    }, 'guest Next without a substitute for Explore');
    await send('random', false);
    await send('next', false);
    await eventually(() => zig.evaluate(() => document.body.dataset.guestNext === 'clicked'), 'guest Next action');
    assert.equal(await zig.evaluate(() => document.body.dataset.guestShuffle), undefined);
    await zig.locator('[data-testid="guest-player-popup"]').evaluate(popup => { popup.inert = true; });
    await eventually(async () => (await lastZig()).canNext === false, 'parked guest popup');

    await zig.locator('[data-testid="guest-player-popup"]').evaluate(popup => {
      popup.outerHTML = `<div data-testid="mobile-controls">
        <button data-testid="mobile-previous-button" onclick="document.body.dataset.mobilePrevious='clicked'">Previous</button>
        <button data-testid="mobile-next-button" onclick="document.body.dataset.mobileNext='clicked'">Next</button>
      </div>`;
    });
    await eventually(async () => {
      const state = await lastZig();
      return state.canPrevious && !state.canRandom && state.canNext;
    }, 'responsive Previous and Next controls');
    await send('previous', false);
    await send('next', false);
    await eventually(() => zig.evaluate(() => document.body.dataset.mobilePrevious && document.body.dataset.mobileNext),
      'responsive site actions');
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
    // Reload the installed extension with a zig player already running in a background tab.
    // Use a real audio element as well as the site's Media Session so a pause or reload is observable.
    const openPlayer = await context.newPage();
    await openPlayer.goto('https://www.zig-zag.fm/');
    await openPlayer.locator('[data-testid="explore-button"]').click(); // User activation for the audio engine.
    const token = await openPlayer.evaluate(async () => {
      const audioContext = new AudioContext();
      const oscillator = audioContext.createOscillator();
      const destination = audioContext.createMediaStreamDestination();
      oscillator.connect(destination);
      oscillator.start();
      const audio = document.createElement('audio');
      audio.muted = true;
      audio.srcObject = destination.stream;
      document.body.append(audio);
      await audioContext.resume();
      await audio.play();
      return document.body.dataset.documentToken = crypto.randomUUID();
    });
    await play(openPlayer, 'Uninterrupted player', 21);
    await eventually(async () => (await snapshots()).some(m => m.title === 'Uninterrupted player' && m.playing),
      'ordinary static attachment');
    assert.deepEqual(await worker.evaluate(() => injectedFiles), []);
    const elapsed = await openPlayer.locator('audio').evaluate(audio => audio.currentTime);

    const untouched = await context.newPage();
    await untouched.route('https://zig-zag.fm/', route => route.fulfill({ contentType: 'text/html', body:
      '<div data-testid="guest-player-popup"><div data-testid="youtube-embed">' +
      '<iframe id="youtube-player" src="https://www.youtube.com/embed/AbcDE234_k-?enablejsapi=1"></iframe></div></div>' }));
    await untouched.goto('https://zig-zag.fm/');
    const guestFrame = untouched.frameLocator('#youtube-player').locator('body');
    await guestFrame.evaluate(body => {
      body.dataset.commands = '';
      window.addEventListener('message', event => {
        if (event.source !== parent || event.origin !== 'https://zig-zag.fm') return;
        const { func } = JSON.parse(event.data);
        if (!['pauseVideo', 'playVideo'].includes(func)) return;
        body.dataset.commands += func + ' ';
        parent.postMessage(JSON.stringify({ event: 'onStateChange', info: func === 'pauseVideo' ? 2 : 1 }), event.origin);
      });
    });
    await untouched.evaluate(() => {
      for (const action of ['play', 'pause']) navigator.mediaSession.setActionHandler(action, () => {});
    });
    await play(untouched, 'Previously unattached', 15);
    const untouchedToken = await untouched.evaluate(() => document.body.dataset.documentToken = crypto.randomUUID());
    assert.ok(!(await snapshots()).some(m => m.title === 'Previously unattached'));

    const unrelated = await context.newPage();
    await unrelated.goto('https://unrelated.example/');
    const manager = await context.newPage();
    await manager.goto('chrome://extensions');
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    const replacementWorker = context.waitForEvent('serviceworker');
    await manager.evaluate(async id => {
      await chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true });
      await chrome.developerPrivate.reload(id, {});
    }, extensionId);
    worker = await replacementWorker;
    await eventually(async () => (await snapshots()).some(m => m.host === 'www.zig-zag.fm' && m.title === 'Uninterrupted player' && m.playing),
      'reattachment after a real extension reload without changing the open tab');
    assert.equal(await openPlayer.evaluate(() => document.body.dataset.documentToken), token);
    assert.equal(await openPlayer.locator('audio').evaluate(audio => !audio.paused && !audio.ended), true);
    await eventually(() => openPlayer.locator('audio').evaluate((audio, before) => audio.currentTime > before, elapsed), 'continuing audio');
    await eventually(async () => (await snapshots()).some(m => m.host === 'zig-zag.fm' && m.title === 'Previously unattached' && m.playing),
      'both worlds attached to the untouched open document');
    assert.equal(await untouched.evaluate(() => document.body.dataset.documentToken), untouchedToken);
    const files = await worker.evaluate(() => injectedFiles.map(group => group.join(' ')).sort());
    assert.deepEqual(files, ['page-media.js', 'player.js content.js', 'player.js content.js']);
    const guestId = (await snapshots()).find(m => m.title === 'Previously unattached').id;
    for (const playing of [true, false]) {
      await worker.evaluate(command => issueCommand(command),
        { type: 'command', id: guestId, action: 'toggle', expectedPlaying: playing });
      await eventually(async () => (await snapshots()).filter(m => m.id === guestId).at(-1)?.playing === !playing,
        playing ? 'late guest pause' : 'late guest resume');
    }
    assert.equal((await guestFrame.getAttribute('data-commands')).trim(), 'pauseVideo playVideo');
    const unrelatedBridge = await unrelated.evaluate(async () => {
      let seen = false;
      document.addEventListener('pixelclock-media-state', () => { seen = true; }, { once: true });
      document.dispatchEvent(new Event('pixelclock-media-query'));
      await Promise.resolve();
      return seen;
    });
    assert.equal(unrelatedBridge, false);

    async function recoverOpenPlayer(url, title, grantAccess) {
      const page = await context.newPage();
      // The player is usable while a later script keeps the document from finishing its load.
      await page.route('**/pending-script.js', () => {});
      await page.route(url, route => route.fulfill({ contentType: 'text/html', body: pageMarkup + '<script src="/pending-script.js"></script>' }));
      await page.goto(url, { waitUntil: 'commit' });
      await page.locator('[data-testid="player-control-bar"]').waitFor();
      await play(page, title, 10);
      assert.equal(await page.evaluate(() => !!window[Symbol.for('org.pixelclock.media.pageBridge')]), false);
      const token = await page.evaluate(() => document.body.dataset.documentToken = crypto.randomUUID());
      await manager.bringToFront();
      await grantAccess();
      await eventually(async () => (await snapshots()).some(m => m.title === title && m.playing), title);
      assert.equal(await page.evaluate(() => document.body.dataset.documentToken), token);
      assert.equal(await page.evaluate(() => document.readyState), 'loading');
      await page.close();
    }
    await manager.evaluate(id => chrome.management.setEnabled(id, false), extensionId);
    await recoverOpenPlayer('https://www.zig-zag.fm/', 'Playing when re-enabled', async () => {
      const enabledWorker = context.waitForEvent('serviceworker');
      await manager.evaluate(id => chrome.management.setEnabled(id, true), extensionId);
      worker = await enabledWorker;
    });

    const setHostAccess = hostAccess => manager.evaluate(config => chrome.developerPrivate.updateExtensionConfiguration(config),
      { extensionId, hostAccess });
    await setHostAccess('ON_CLICK');
    await recoverOpenPlayer('https://www.zig-zag.fm/', 'Playing when this site is granted', () =>
      manager.evaluate(id => chrome.developerPrivate.addHostPermission(id, '*://www.zig-zag.fm/*'), extensionId));
    await recoverOpenPlayer('https://zig-zag.fm/', 'Playing when all sites are granted', () => setHostAccess('ON_ALL_SITES'));
    console.log('Chromium extension smoke passed for playback, controls, cleanup, reload, re-enable and site-access grants.');
  } finally {
    await context?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
