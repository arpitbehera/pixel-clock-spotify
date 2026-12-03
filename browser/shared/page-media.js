// Position state and detached HTMLAudioElements have no public getters on the
// isolated-world navigator. Observe the site's own writes at document start.
// Only playback data crosses this DOM boundary; native messaging lives elsewhere.
(() => {
  // Both document_start and recovery of an open player can reach this page.
  const installed = Symbol.for('org.pixelclock.media.pageBridge');
  if (globalThis[installed]) return;
  const session = navigator.mediaSession;
  const handlers = new Map();
  let timeline = null;
  let detached = null;
  let detachedListeners;
  let scheduled = false;

  function publish() {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      const audio = detached && !detached.isConnected ? detached : null;
      const sample = audio && {
        playing: !audio.paused && !audio.ended && audio.readyState >= 2,
        paused: audio.paused && audio.readyState > 0, ended: audio.ended || !!audio.error, duration: audio.duration, position: audio.currentTime,
        rate: audio.playbackRate, at: Date.now()
      };
      document.dispatchEvent(new CustomEvent('pixelclock-media-state', {
        detail: JSON.stringify({ timeline, detached: sample })
      }));
    });
  }

  if (session) {
    const prototype = Object.getPrototypeOf(session);
    for (const name of ['metadata', 'playbackState']) {
      const property = Object.getOwnPropertyDescriptor(prototype, name);
      if (!property?.set) continue;
      Object.defineProperty(session, name, {
        ...property,
        set(value) {
          property.set.call(this, value);
          if (name === 'playbackState' && timeline) {
            const now = Date.now();
            if (timeline.playing) {
              timeline.position = Math.min(timeline.duration, timeline.position + (now - timeline.at) / 1000 * timeline.rate);
            }
            timeline.playing = value === 'playing';
            timeline.at = now;
          }
          publish();
        }
      });
    }

    const setPosition = session.setPositionState;
    if (setPosition) {
      session.setPositionState = function (state) {
        const result = setPosition.apply(this, arguments);
        timeline = state?.duration > 0 ? {
          duration: state.duration, position: state.position ?? 0, rate: state.playbackRate ?? 1,
          playing: session.playbackState === 'playing', at: Date.now()
        } : null;
        publish();
        return result;
      };
    }

    const setAction = session.setActionHandler;
    session.setActionHandler = function (action, handler) {
      const result = setAction.apply(this, arguments);
      if (action === 'play' || action === 'pause') {
        if (handler) handlers.set(action, handler);
        else handlers.delete(action);
      }
      return result;
    };
  }

  // These players can create an off-DOM Audio(). Its events never bubble to
  // document, and its time is more precise than the visible progress label.
  if (location.hostname.endsWith('soundcloud.com') || location.hostname === 'open.spotify.com') {
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      if (!this.isConnected && this !== detached) {
        detachedListeners?.abort();
        detached = this;
        detachedListeners = new AbortController();
        for (const type of ['playing', 'pause', 'ended', 'emptied', 'error', 'waiting', 'seeked', 'durationchange', 'ratechange']) {
          this.addEventListener(type, publish, { signal: detachedListeners.signal });
        }
      }
      return play.apply(this, arguments);
    };
  }

  document.addEventListener('pixelclock-media-query', publish);
  function transport(event) {
    const action = event.detail;
    if (action !== 'play' && action !== 'pause') return;
    if (handlers.has(action)) {
      event.preventDefault(); // A cancelable guest request was handled by the site's own action.
      handlers.get(action)({ action });
    } else if (detached && !detached.isConnected) {
      if (action === 'pause') detached.pause();
      else detached.play().catch(() => {});
    }
  }
  document.addEventListener('pixelclock-media-transport', transport);
  if (['zig-zag.fm', 'www.zig-zag.fm'].includes(location.hostname))
    document.addEventListener('pixelclock-guest-transport', transport);
  globalThis[installed] = true;
})();
