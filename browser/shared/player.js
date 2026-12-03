// Keep the adapter for the lifetime of this isolated document, including late attachment.
globalThis.PixelClockPlayer ??= (() => {
  const host = location.hostname;
  const zig = host === 'zig-zag.fm' || host === 'www.zig-zag.fm';
  const soundCloud = host.endsWith('soundcloud.com');
  const spotify = host === 'open.spotify.com';
  const ytMusic = host === 'music.youtube.com';

  // Site controls are scoped to the persistent player, away from search results,
  // track lists, previews, and the next-options dropdown on zig~zag.
  const toggleSelector = zig ? '[data-testid="player-control-bar"] button:is([aria-label="Play"],[aria-label="Pause"])'
    : soundCloud ? 'button.playControls__play'
    : spotify ? 'button[data-testid="control-button-playpause"]'
    : ytMusic ? 'ytmusic-player-bar #play-pause-button' : '#movie_player .ytp-play-button';
  const playerRoot = zig ? '[data-testid="bottom-bar-action-row"], [data-testid="mobile-controls"], ' +
    '[data-testid="unauth-player-strip"], [data-testid="guest-player-popup"]'
    : soundCloud ? '.playControls' : spotify ? '[data-testid="now-playing-bar"]'
    : ytMusic ? 'ytmusic-player-bar' : '#movie_player';

  const find = selector => document.querySelector(selector);
  const clean = text => typeof text === 'string' ? text.trim().slice(0, 512) : '';
  const text = selector => clean(find(selector)?.textContent);

  function artwork(value) {
    if (typeof value !== 'string' || !value || value.length > 4096) return '';
    try {
      const url = new URL(value, location.href);
      return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
    } catch {
      return '';
    }
  }

  function activeMedia() {
    if (zig) return null; // The host page's looping WAV is only a Media Session anchor.
    const selector = soundCloud || spotify ? 'audio, video' : 'video.html5-main-video';
    const candidates = [...document.querySelectorAll(selector)].filter(item => {
      // Spotify Canvas and muted YouTube hover previews can play while the track is paused.
      if ((spotify || soundCloud) && item.localName === 'video' && (item.loop || item.muted)) return false;
      return !item.closest?.('ytd-video-preview, ytd-moving-thumbnail-renderer, #inline-preview-player');
    });
    const active = candidates.find(item => !item.paused && !item.ended && !item.error && item.readyState >= 2);
    if (active) return active;
    const current = candidates.find(item => item.readyState > 0 || !item.paused);
    // A YouTube player can publish "playing" while its actual video is still empty.
    return current ?? (soundCloud || spotify ? undefined : candidates[0]);
  }

  function youtubeThumbnail() {
    const url = new URL(location.href);
    const id = (url.pathname === '/watch' ? url.searchParams.get('v') : null)
      ?? /^\/(?:shorts|live|embed)\/([^/]+)/.exec(url.pathname)?.[1]
      ?? find('ytd-watch-flexy[video-id]')?.getAttribute('video-id');
    return /^[A-Za-z0-9_-]{11}$/.test(id ?? '') ? 'https://i.ytimg.com/vi/' + id + '/mqdefault.jpg' : '';
  }

  function coverArt(entries, fallback) {
    let unknown = '', modern = '';
    for (const image of entries ?? []) {
      const url = artwork(image.src);
      if (!url) continue;
      const source = new URL(url);
      const path = source.pathname;
      // YouTube's sqp transform can serve AVIF even for a declared image/jpeg
      // with a .jpg extension. The same video's plain thumbnail is WIC-decodable.
      if (!soundCloud && !spotify && !zig && /^i[1-4]?\.ytimg\.com$/.test(source.hostname) && source.searchParams.has('sqp')) {
        const video = /^\/vi(?:_webp)?\/([A-Za-z0-9_-]{11})\//.exec(path);
        if (video) return 'https://i.ytimg.com/vi/' + video[1] + '/mqdefault.jpg';
      }
      if (/^image\/(png|jpeg)$/i.test(image.type) || /\.(?:png|jpe?g)$/i.test(path)) return url;
      if (/^image\/(webp|avif)$/i.test(image.type) || /\.(?:webp|avif)$/i.test(path)) modern ||= url;
      else unknown ||= url;
    }
    if (unknown) return unknown;
    if (modern && !soundCloud && !spotify && !zig) return youtubeThumbnail() || artwork(fallback) || modern;
    return artwork(fallback) || modern;
  }

  function siteMetadata() {
    if (zig) return {};
    if (soundCloud) {
      const cover = find('.playbackSoundBadge__avatar .sc-artwork')?.style.backgroundImage;
      return {
        title: clean(find('.playbackSoundBadge__titleLink')?.title) || text('.playbackSoundBadge__titleLink'),
        artist: text('.playbackSoundBadge__lightLink'), artwork: cover?.match(/^url\(["']?(.*?)["']?\)$/)?.[1]
      };
    }
    if (spotify) return {
      title: text('[data-testid="context-item-link"], [data-testid="context-item-info-title"]'),
      artist: text('[data-testid="context-item-info-subtitles"], [data-testid="context-item-info-artist"]'),
      artwork: find('[data-testid="cover-art-image"]')?.src
    };
    return ytMusic ? {
      title: text('ytmusic-player-bar .title'), artist: text('ytmusic-player-bar .byline a'),
      artwork: find('ytmusic-player-bar img.image')?.src || youtubeThumbnail()
    } : {
      title: text('ytd-watch-metadata h1, #title h1, .ytp-title-link') || clean(document.title.replace(/\s*[-–]\s*YouTube$/, '')),
      artist: text('ytd-watch-metadata #owner #channel-name a'), artwork: youtubeThumbnail()
    };
  }

  function projected(sample, now) {
    const elapsed = sample.playing ? Math.max(0, now - sample.at) / 1000 : 0;
    return sample.position + elapsed * sample.rate;
  }

  function clockValue(value) {
    if (!/^\d+(?::\d{2}){1,2}$/.test(value)) return 0;
    return value.split(':').reduce((seconds, part) => seconds * 60 + Number(part), 0);
  }

  const zigButtons = {
    previous: '[data-testid="bottom-bar-action-row"] [data-testid="previous-button-wrapper"] > button[aria-label="Previous"], ' +
      '[data-testid="mobile-controls"] button[data-testid="mobile-previous-button"]',
    random: '[data-testid="bottom-bar-action-row"] button[data-testid="explore-button"]',
    next: '[data-testid="bottom-bar-action-row"] button[data-testid="next-button"], ' +
      ':is([data-testid="unauth-player-strip"], [data-testid="guest-player-popup"]) button[data-testid="guest-page-next-button"], ' +
      '[data-testid="mobile-controls"] button[data-testid="mobile-next-button"]'
  };

  function zigButton(action) {
    for (const button of document.querySelectorAll(zigButtons[action])) {
      // Hidden tutorial slots, passenger controls and the parked guest player stay mounted.
      if (button.disabled || button.closest('[inert], [hidden], [aria-disabled="true"], [aria-hidden="true"], [data-testid$="-button-slot"].pointer-events-none')) continue;
      if (button.checkVisibility({ checkVisibilityCSS: true }) && getComputedStyle(button).pointerEvents !== 'none') return button;
    }
    return null;
  }

  const zigFrameSelector = '[data-testid="youtube-embed"] iframe#youtube-player';
  let embed = null;
  let embedState = null;
  function observeEmbed(event) {
    // The desktop zig player exposes PLAYING for buffering too. Its own IFrame
    // API subscription delivers the exact YouTube state to the top document.
    if (!zig || event.origin !== 'https://www.youtube.com' || typeof event.data !== 'string' ||
        !event.data.includes('"onStateChange"')) return false;
    const frame = find(zigFrameSelector);
    if (!frame || event.source !== frame.contentWindow) return false;
    let message;
    try { message = JSON.parse(event.data); } catch { return false; }
    if (message?.event !== 'onStateChange' || ![-1, 0, 1, 2, 3, 5].includes(message.info)) return false;
    if (frame === embed && message.info === embedState) return false;
    embed = frame;
    embedState = message.info;
    return true;
  }

  let pausedAt = null;
  let usedDetached = false;
  function read(bridge, now) {
    const session = navigator.mediaSession;
    const youtubeState = embed?.isConnected ? embedState : null;
    if (zig && [-1, 0, 5].includes(youtubeState)) return null;
    // The host and iframe report the same transition on independent event queues.
    if (zig && session?.playbackState !== 'paused' && youtubeState !== 2 &&
        (session?.playbackState === 'none' || youtubeState === 3)) return { pending: true };
    const domMedia = activeMedia();
    const detached = zig ? null : bridge.detached;
    const media = detached && (detached.playing || usedDetached) && (domMedia?.paused || domMedia?.ended || domMedia?.error || domMedia?.readyState < 2)
      ? null : domMedia;
    if (media?.ended || media?.error || (!media && detached?.ended)) return null;
    let playing;
    if (media) playing = !media.paused && media.readyState >= 2;
    else if (detached) playing = detached.playing === true;
    else if (session?.playbackState === 'playing') playing = youtubeState === null || youtubeState === 1;
    else playing = soundCloud && session?.playbackState !== 'paused' && !!find('button.playControls__play.playing');

    if (!playing) {
      const paused = media ? media.paused && media.readyState > 0
        : detached ? detached.paused
        : session?.playbackState === 'paused' || youtubeState === 2 || (soundCloud && !!find('button.playControls__play'));
      if (!paused) {
        const buffering = media ? !media.paused : detached && !detached.paused;
        return buffering ? { pending: true } : null;
      }
    }
    usedDetached = !media && !!detached;
    if (playing) pausedAt = null;
    else pausedAt ??= now;

    const advertisement = !zig && !soundCloud && !spotify && !!find('#movie_player.ad-showing');
    const metadata = advertisement ? null : session?.metadata;
    const fallback = advertisement ? { title: text('#movie_player .ytp-ad-title') || 'Advertisement' }
      : metadata?.title && metadata.artist && metadata.artwork.length ? {} : siteMetadata();
    const title = clean(metadata?.title) || fallback.title || '';

    let duration = 0, position = 0, rate = 1;
    const sample = detached ?? bridge.timeline;
    if (media) {
      duration = media.duration;
      position = media.currentTime;
      rate = media.playbackRate;
    } else if (sample) {
      duration = sample.duration;
      position = projected(sample, pausedAt ?? now);
      rate = sample.rate;
    } else if (zig) {
      const slider = find('[data-testid="progress-bar"][role="slider"]');
      duration = Number(slider?.getAttribute('aria-valuemax'));
      position = Number(slider?.getAttribute('aria-valuenow'));
    } else if (soundCloud || spotify) {
      const current = soundCloud ? '.playbackTimeline__timePassed [aria-hidden="true"]' : '[data-testid="playback-position"]';
      const total = soundCloud ? '.playbackTimeline__duration [aria-hidden="true"]' : '[data-testid="playback-duration"]';
      duration = clockValue(text(total));
      position = clockValue(text(current));
    }

    return {
      title, artist: clean(metadata?.artist) || fallback.artist || '', album: clean(metadata?.album),
      artwork: coverArt(metadata?.artwork, fallback.artwork),
      ...(zig ? { canPrevious: !!zigButton('previous'), canRandom: !!zigButton('random'), canNext: !!zigButton('next') } : {}),
      playing: Boolean(playing), position: Number.isFinite(position) ? Math.max(0, position) : 0,
      duration: Number.isFinite(duration) ? Math.max(0, duration) : 0,
      rate: Number.isFinite(rate) ? Math.max(0, rate) : 1
    };
  }

  function control(action, playing) {
    if (Object.hasOwn(zigButtons, action)) {
      if (zig) zigButton(action)?.click();
      return;
    }
    if (action !== 'toggle') return;
    const button = find(toggleSelector);
    if (button) {
      if (!button.disabled && button.getAttribute('aria-disabled') !== 'true') button.click();
      return;
    }
    if (zig) {
      const frame = find(zigFrameSelector);
      if (frame?.closest('[data-testid="unauth-player-strip"], [data-testid="guest-player-popup"]')) {
        if ((embed && embed !== frame) || !frame.src.startsWith('https://www.youtube.com/embed/')) return;
        // Request the site's captured action first. Older page bridges ignore this event.
        const request = new CustomEvent('pixelclock-guest-transport', { detail: playing ? 'pause' : 'play', cancelable: true });
        if (document.dispatchEvent(request)) {
          const func = playing ? 'pauseVideo' : 'playVideo';
          frame.contentWindow?.postMessage(JSON.stringify({ event: 'command', func, args: [] }), 'https://www.youtube.com');
        }
        return;
      }
    }
    const media = activeMedia();
    if (media) {
      if (playing) media.pause();
      else media.play().catch(() => {});
      return;
    }
    document.dispatchEvent(new CustomEvent('pixelclock-media-transport', { detail: playing ? 'pause' : 'play' }));
  }

  return { read, control, observeEmbed, playerRoot, zig, soundCloud };
})();
