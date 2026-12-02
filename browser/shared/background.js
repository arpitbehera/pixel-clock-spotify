// Each browser profile owns a native port. Each live document owns its command port.
(() => {
  const runtime = (globalThis.browser ?? chrome).runtime;
  const hosts = new Set([
    'youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com',
    'soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com',
    'zig-zag.fm', 'www.zig-zag.fm', 'open.spotify.com'
  ]);
  const sessions = new Map();
  let native = null;
  let retry = null;
  let delay = 1000;

  let resumeId = null;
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
      if (!resumeId || pausedRetryUsed) return;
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
    if (native || retry !== null || (!anyPlaying() && !resumeId)) return;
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
      if (!['toggle', 'random', 'next'].includes(command.action)) return;
      const session = sessions.get(command.id);
      if (!session) return;
      if (command.action === 'toggle' && command.expectedPlaying === true && session.state.playing) {
        resumeId = command.id;
        pausedRetryUsed = false;
      }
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
      if (typeof state.canRandom === 'boolean') message.canRandom = state.canRandom;
      if (typeof state.canNext === 'boolean') message.canNext = state.canNext;
      const startsPlaying = state.playing && !sessions.get(id)?.state.playing;
      sessions.set(id, { port, state: message });
      if (startsPlaying) {
        if (resumeId === id) resumeId = null;
        pausedRetryUsed = false;
        delay = Math.min(60000, Math.max(1000, Number(state.reconnectDelay) || 1000));
        clearRetry();
      }
      if (native) sendNative(message);
      if (!anyPlaying() && !resumeId) closeHost();
      else if (!native && (startsPlaying || (anyPlaying() && retry === null))) openHost();
    });
    port.onDisconnect.addListener(() => {
      void runtime.lastError;
      if (sessions.get(id)?.port !== port) return;
      sessions.delete(id);
      if (id === resumeId) resumeId = null;
      sendNative({ type: 'remove', id });
      if (!anyPlaying() && !resumeId) closeHost();
    });
  });
})();
