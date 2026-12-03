// Each browser profile owns a native port. Each live document owns its command port.
(() => {
  const api = globalThis.browser ?? chrome;
  const runtime = api.runtime;
  const hosts = new Set([
    'youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com',
    'soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com',
    'zig-zag.fm', 'www.zig-zag.fm', 'open.spotify.com'
  ]);
  const sessions = new Map();
  const zigOrigins = ['https://zig-zag.fm', 'https://www.zig-zag.fm'];
  const attaching = new Map();

  // This function runs in the exact top document being considered for recovery.
  // A 1.2.0 MAIN bridge survives an extension update and answers on a microtask.
  async function inspectZigDocument() {
    if (window !== window.top || !['https://zig-zag.fm', 'https://www.zig-zag.fm'].includes(location.origin)) return null;
    let bridge = false;
    const receive = () => { bridge = true; };
    document.addEventListener('pixelclock-media-state', receive);
    try {
      document.dispatchEvent(new Event('pixelclock-media-query'));
      await Promise.resolve();
      return { bridge };
    } finally {
      document.removeEventListener('pixelclock-media-state', receive);
    }
  }

  async function attachToZig(tabId) {
    const frame = { tabId, frameIds: [0] };
    const ready = await api.tabs.sendMessage(tabId, { type: 'pixel-clock-ready' }, { frameId: 0 }).catch(() => null);
    if (ready?.version === runtime.getManifest().version) return;

    // Playback can start before DOMContentLoaded while another resource is still pending.
    const [document] = await api.scripting.executeScript({ target: frame, injectImmediately: true, func: inspectZigDocument });
    if (!document?.result) return;
    // Firefox before 153 supports only frame IDs. Its two host permissions still
    // restrict each injection if a navigation replaces the top document.
    const target = document.documentId ? { tabId, documentIds: [document.documentId] } : frame;
    if (!document.result.bridge)
      await api.scripting.executeScript({ target, injectImmediately: true, world: 'MAIN', files: ['page-media.js'] });
    await api.scripting.executeScript({ target, injectImmediately: true, world: 'ISOLATED', files: ['player.js', 'content.js'] });
  }

  async function ensureZig(tab, retryPending = false) {
    if (tab.id == null || tab.discarded ||
        !zigOrigins.some(origin => tab.url?.startsWith(origin + '/'))) return;
    const pending = attaching.get(tab.id);
    if (pending) {
      // A navigation or permission grant can make a previously unreachable document eligible.
      if (retryPending) pending.again = true;
      return;
    }
    const request = { again: false };
    attaching.set(tab.id, request);
    try {
      do {
        request.again = false;
        try { await attachToZig(tab.id); }
        catch { /* Tab closed, navigated or site access was withheld. */ }
      } while (request.again);
    } finally {
      attaching.delete(tab.id);
    }
  }

  async function checkOpenZigTabs(origins = zigOrigins, retryPending = false) {
    const tabs = await api.tabs.query({ url: origins.map(origin => origin + '/*') });
    await Promise.all(tabs.map(tab => ensureZig(tab, retryPending)));
  }

  function grantsHost(pattern, host) {
    if (pattern === '<all_urls>') return true;
    const granted = /^(?:https|\*):\/\/([^/]+)\//.exec(pattern)?.[1];
    return granted === '*' || granted === host ||
      (granted?.startsWith('*.') && ('.' + host).endsWith(granted.slice(1)));
  }

  runtime.onStartup.addListener(() => checkOpenZigTabs());
  runtime.onInstalled.addListener(() => checkOpenZigTabs());
  api.permissions.onAdded.addListener(({ origins = [] }) => {
    const granted = zigOrigins.filter(origin => {
      const host = new URL(origin).hostname;
      return origins.some(pattern => grantsHost(pattern, host));
    });
    if (granted.length) void checkOpenZigTabs(granted, true);
  });
  api.tabs.onUpdated.addListener((_id, change, tab) => {
    if (change.status === 'complete') void ensureZig(tab, true);
  });
  let native = null;
  let retry = null;
  let delay = 1000;

  let pausedRetryUsed = false;
  let lastHostError = '';

  function reportHostError(message) {
    if (message && message !== lastHostError) {
      console.warn('Pixel Clock native messaging:', message);
      lastHostError = message;
    }
  }

  function anyPlaying() {
    for (const { state } of sessions.values()) if (state.playing) return true;
    return false;
  }

  function clearRetry() {
    clearTimeout(retry);
    retry = null;
  }

  function closeHost() {
    clearRetry();
    delay = 1000;
    pausedRetryUsed = false;
    const old = native;
    native = null;
    old?.disconnect();
  }

  function sendDocument(port, message) {
    try { port.postMessage(message); } catch { /* Its disconnect event will follow. */ }
  }

  function reconnect() {
    if (retry !== null) return;
    if (!anyPlaying()) {
      if (!sessions.size || pausedRetryUsed) return;
      pausedRetryUsed = true;
    }
    const deadline = Date.now() + delay;
    const nextDelay = Math.min(delay * 2, 60000);
    // A dormant MV3 worker loses timers. A still-playing page can wake it at
    // the same deadline instead of re-spawning the unavailable host immediately.
    for (const { port, state } of sessions.values()) {
      if (state.playing) sendDocument(port, { type: 'native-retry', deadline, nextDelay });
    }
    retry = setTimeout(() => {
      retry = null;
      openHost();
    }, delay);
    delay = nextDelay;
  }

  function sendNative(message) {
    if (!native) return;
    try {
      native.postMessage(message);
    } catch {
      // A write may race EOF before the browser delivers onDisconnect.
      const old = native;
      native = null;
      old.disconnect();
      reconnect();
    }
  }

  function openHost() {
    if (native || retry !== null || !sessions.size) return;
    let port;
    try {
      port = runtime.connectNative('org.pixelclock.media');
    } catch (error) {
      reportHostError(error.message);
      reconnect();
      return;
    }
    native = port;
    const started = Date.now();
    port.onDisconnect.addListener(() => {
      const reason = runtime.lastError?.message ?? port.error?.message;
      if (port !== native) return;
      reportHostError(reason);
      native = null;
      if (Date.now() - started > 10000) delay = 1000;
      reconnect();
    });
    port.onMessage.addListener(command => {
      if (native !== port || command?.type !== 'command') return;
      if (!['toggle', 'previous', 'random', 'next'].includes(command.action)) return;
      const session = sessions.get(command.id);
      if (!session) return;
      sendDocument(session.port, command);
    });
    // The desktop removes the entire connection on EOF, including paused sessions.
    // Replaying both timestamps preserves ordering and extrapolates a stale position.
    for (const { state } of sessions.values()) sendNative(state);
  }

  runtime.onConnect.addListener(port => {
    const sender = port.sender;
    const match = /^pixel-clock:([a-f0-9-]{36})$/.exec(port.name);
    if (sender?.frameId !== 0 || !sender.tab || !match || !sender.url) return;
    const origin = new URL(sender.url);
    if (origin.protocol !== 'https:' || !hosts.has(origin.hostname)) return;
    const id = match[1];

    port.onMessage.addListener(state => {
      if (state?.type !== 'state' || !(state.activatedAt > 0)) return;
      if (typeof state.playing !== 'boolean') return;
      const shortText = (value, limit) => typeof value === 'string' ? value.slice(0, limit) : '';
      const message = {
        type: 'state', host: origin.hostname, id, playing: state.playing,
        title: shortText(state.title, 512), artist: shortText(state.artist, 512), album: shortText(state.album, 512),
        artwork: shortText(state.artwork, 4096), position: Number(state.position), duration: Number(state.duration),
        rate: Number(state.rate), observedAt: Number(state.observedAt), activatedAt: Number(state.activatedAt)
      };
      if (typeof state.canPrevious === 'boolean') message.canPrevious = state.canPrevious;
      if (typeof state.canRandom === 'boolean') message.canRandom = state.canRandom;
      if (typeof state.canNext === 'boolean') message.canNext = state.canNext;
      const firstDocument = sessions.size === 0;
      const startsPlaying = state.playing && !sessions.get(id)?.state.playing;
      sessions.set(id, { port, state: message });
      if (startsPlaying) {
        pausedRetryUsed = false;
        delay = Math.min(60000, Math.max(1000, Number(state.reconnectDelay) || 1000));
        clearRetry();
      }
      if (native) sendNative(message);
      else if (firstDocument || startsPlaying || (anyPlaying() && retry === null)) openHost();
    });
    port.onDisconnect.addListener(() => {
      void runtime.lastError;
      if (sessions.get(id)?.port !== port) return;
      sessions.delete(id);
      sendNative({ type: 'remove', id });
      if (!sessions.size) closeHost();
    });
  });

  // Re-enabling an extension starts its background script without firing onStartup or onInstalled.
  void checkOpenZigTabs();
})();
