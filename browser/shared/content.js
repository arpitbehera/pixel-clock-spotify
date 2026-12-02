(() => {
  const runtime = (globalThis.browser ?? chrome).runtime;
  const id = crypto.randomUUID();
  let last = null;
  let bridge = {};
  let port = null;
  let retry = null;
  let settling = null;
  let delay = 500;
  let nativeRetryAt = 0;
  let reconnectDelay = 0;
  let suspended = false;
  let scheduled = false;
  let observedRoot = null;

  function disconnect() {
    clearTimeout(retry);
    clearTimeout(settling);
    settling = null;
    retry = null;
    const old = port;
    port = null;
    old?.disconnect();
  }

  function retryPort() {
    if (!last?.playing || suspended || retry !== null || !runtime.id) return;
    retry = setTimeout(() => {
      retry = null;
      openPort();
    }, Math.max(delay, nativeRetryAt - Date.now()));
    delay = Math.min(delay * 2, 10000);
  }

  function sendState() {
    try {
      port.postMessage({ ...last, reconnectDelay });
    } catch {
      disconnect();
      retryPort();
    }
  }

  function openPort() {
    if (port || retry !== null || suspended || !last) return;
    try {
      port = runtime.connect({ name: 'pixel-clock:' + id });
    } catch {
      // An invalidated extension waits for reload; a live context can retry.
      retryPort();
      return;
    }
    const connection = port;
    connection.onMessage.addListener(command => {
      if (suspended || port !== connection) return;
      if (command?.type === 'native-retry') {
        nativeRetryAt = command.deadline;
        reconnectDelay = command.nextDelay;
        return;
      }
      if (command?.type !== 'command' || command.id !== id) return;
      const current = PixelClockPlayer.read(bridge, Date.now());
      if (!current || current.pending) return;
      if (command.action === 'toggle' && typeof command.expectedPlaying === 'boolean' &&
          command.expectedPlaying !== current.playing) return;
      if (command.action !== 'toggle' && !current.playing) return;
      PixelClockPlayer.control(command.action, current.playing);
    });
    connection.onDisconnect.addListener(() => {
      void runtime.lastError;
      if (port !== connection) return;
      port = null;
      // Playing tabs retry on a timer. Paused tabs can reconnect on their next player event.
      retryPort();
    });
    sendState();
  }

  // DOM-only players may update their persistent controls without firing an
  // HTML media event. Watch the player region, and detach when its SPA replaces it.
  let waitingForRoot = false;
  const observer = new MutationObserver(records => {
    if (!observedRoot) {
      const selector = PixelClockPlayer.playerRoot;
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node.nodeType === 1 && (node.matches(selector) || node.querySelector(selector))) {
            schedule();
            return;
          }
        }
      }
    } else if (!observedRoot.isConnected || records.some(record => observedRoot.contains(record.target))) {
      schedule();
    }
  });

  function watchControls(playing) {
    const watch = PixelClockPlayer.zig || !navigator.mediaSession?.metadata || !bridge.timeline;
    const root = watch ? document.querySelector(PixelClockPlayer.playerRoot) : null;
    const waiting = watch && !root && (playing || PixelClockPlayer.soundCloud);
    if (root === observedRoot && waiting === waitingForRoot) return;
    observer.disconnect();
    observedRoot = root;
    waitingForRoot = waiting;
    if (waiting) observer.observe(document, { childList: true, subtree: true });
    if (!root) return;
    observer.observe(root, {
      childList: true, subtree: true, characterData: !PixelClockPlayer.zig, attributes: true,
      attributeFilter: PixelClockPlayer.zig ? ['disabled', 'inert', 'aria-hidden', 'aria-disabled', 'class']
        : ['aria-label', 'title', 'src', 'aria-valuemax', 'aria-valuenow', ...(PixelClockPlayer.soundCloud ? ['class'] : [])]
    });
    // A childList watch on each ancestor catches replacement of the whole player
    // without subscribing to mutations in unrelated feeds or comments.
    for (let parent = root.parentNode; parent; parent = parent.parentNode) {
      observer.observe(parent, { childList: true });
    }
  }

  function significant(state, now) {
    if (!last) return true;
    for (const key of ['playing', 'title', 'artist', 'album', 'artwork', 'duration', 'rate', 'canRandom', 'canNext']) {
      if (state[key] !== last[key]) return true;
    }
    const elapsed = last.playing ? (now - last.observedAt) / 1000 * last.rate : 0;
    return Math.abs(state.position - last.position - elapsed) > 1;
  }

  function sample() {
    scheduled = false;
    if (suspended) return;
    const now = Date.now();
    const state = PixelClockPlayer.read(bridge, now);
    watchControls(state?.playing === true);
    if (state?.pending) {
      // A pause often arrives just after a buffering/empty signal. Give the
      // player a moment to settle before removing it from the desktop.
      if (last && (port || retry !== null) && settling === null) {
        settling = setTimeout(() => {
          settling = null;
          if (PixelClockPlayer.read(bridge, Date.now())?.pending) disconnect();
          else schedule();
        }, 750);
      }
      return;
    }
    clearTimeout(settling);
    settling = null;
    if (!state || (!state.playing && !last)) {
      last = null;
      disconnect();
      return;
    }
    if (significant(state, now)) {
      const startsPlaying = state.playing && !last?.playing;
      const activatedAt = startsPlaying ? now : last.activatedAt;
      if (startsPlaying) {
        nativeRetryAt = 0;
        reconnectDelay = 0;
        clearTimeout(retry);
        retry = null;
      }
      last = { type: 'state', ...state, activatedAt, observedAt: now };
      if (port) sendState();
      else openPort();
    } else openPort();
  }

  function schedule() {
    if (scheduled || suspended) return;
    scheduled = true;
    queueMicrotask(sample);
  }

  document.addEventListener('pixelclock-media-state', event => {
    if (typeof event.detail !== 'string' || event.detail.length > 2048) return;
    try {
      const update = JSON.parse(event.detail);
      if (!update || typeof update !== 'object') return;
      bridge = update;
      schedule();
    } catch { /* Ignore malformed page data. */ }
  });
  for (const type of ['playing', 'pause', 'ended', 'emptied', 'error', 'waiting', 'seeked', 'durationchange', 'ratechange',
    'loadedmetadata', 'DOMContentLoaded', 'visibilitychange', 'yt-navigate-finish']) {
    document.addEventListener(type, schedule, true);
  }

  function suspend(event) {
    suspended = true;
    if (event.type === 'pagehide') {
      if (!last?.playing) last = null;
      disconnect();
    }
    observedRoot = null;
    waitingForRoot = false;
    observer.disconnect();
  }

  function resume() {
    suspended = false;
    delay = 500;
    document.dispatchEvent(new Event('pixelclock-media-query'));
    schedule();
  }

  if (PixelClockPlayer.zig) window.addEventListener('message', event => {
    if (PixelClockPlayer.observeEmbed(event)) schedule();
  });
  window.addEventListener('pagehide', suspend);
  window.addEventListener('pageshow', resume);
  window.addEventListener('popstate', schedule);
  document.addEventListener('freeze', suspend);
  document.addEventListener('resume', resume);
  resume();
})();
