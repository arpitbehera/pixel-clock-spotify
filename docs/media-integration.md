# Media integration

The applet combines native Spotify sessions with individual browser documents. Both feed the same session selector and WPF view model.

```mermaid
flowchart LR
    S[Spotify desktop] --> G[Windows GSMTC]
    B[Supported browser document] <--> E[Extension in its browser profile]
    E <-->|native messaging| H[BrowserMediaHost]
    H <-->|current-user named pipe| A[Applet]
    G <--> A
    A --> V[Pixel clock and media controls]
```

## Session identity and selection

GSMTC supplies an application ID, playback status, media properties, timeline and transport controls. Its public session interface exposes neither a tab identifier nor its URL. A Chrome app launched by `chrome_proxy.exe` also needs its document origin to identify the service. Desktop Spotify uses the existing configurable application ID tokens. Browser documents identify themselves through a port whose sender supplies the origin, frame and tab. This allows a YouTube tab and the zig~zag app containing a YouTube player to coexist in one Chrome profile. [Windows media session API](https://learn.microsoft.com/en-us/uwp/api/windows.media.control.globalsystemmediatransportcontrolssession)

**Spotify, YouTube, YouTube Music, SoundCloud, zig~zag** is the priority order. Each playable target carries its platform, its last activation time and a control route. The applet retains activation order across metadata updates and reconnects. For a native session already playing when the applet starts, GSMTC's last timeline update is the initial estimate. Ties retain a stable enumeration order. If every player pauses, the last displayed session stays on screen with its track, artwork and frozen progress. A playing source always takes precedence, including a lower-priority platform. A stopped or closed player clears the display when no other source is playing. Players already paused at startup leave the applet idle.

A browser route combines the native connection with a random document ID. Navigation creates a new route. Losing a port removes its document, and losing a pipe removes every route on that connection. A reconnect replays the retained documents’ latest observations and their original timestamps. After a relay restart the applet can recognize the same paused document by its unique ID. Clicking the artwork pauses or resumes the displayed session, including a session paused in its own player. The command checks that the player still has the playback state shown at the time of the click.

## Browser players

The two manifests use shared JavaScript, with exact HTTPS player hosts and top-frame content scripts. The background script verifies the sender, forwards state to the local relay and dispatches replies through that document's port. Multiple tabs share the profile relay. It starts on first playback, keeps paused documents connected for resume and exits when the last participating player ends or closes. If the applet is closed, active players back off to a one-minute retry interval. Chrome uses a service worker and Firefox uses a background script. [Chrome content scripts](https://developer.chrome.com/docs/extensions/develop/concepts/content-scripts) · [Chrome native messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging) · [Firefox native messaging](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Native_messaging)

When the extension starts, is re-enabled, or receives access to a zig~zag site, it checks already-open players for its content script. If a page missed the initial injection, the extension attaches to that document and reads its current media session. This also covers the standalone Chrome app. Recovery uses scripting access to the two zig~zag origins and preserves the current track and playback position.

Media element events supply playback transitions, seeks, duration and rate. A small page script observes Media Session updates and detached audio elements. Some sites set position state or action handlers that have no corresponding public getter. The isolated content script combines these observations with the page's media metadata and scoped player controls. Playback time advances locally between observations. An unknown duration leaves the progress bar empty. [Media Session API](https://developer.mozilla.org/en-US/docs/Web/API/MediaSession)

The zig~zag player embeds YouTube and can maintain a short looping audio element for its top-level Media Session. The adapter checks playback events from the selected embedded player to distinguish buffering and cued videos from playing media. It reads the top-level track and player timeline. The three applet buttons invoke the displayed document's own Previous, Explore random and Next controls. Previous follows the site's exploration history. Next uses the mode selected on the site. The extension reports each control's availability during playback and pause, and the applet dims unavailable actions. Guest pages can expose fewer controls. For artwork clicks, the guest adapter uses the site’s play or pause handler when the extension observed its registration. If the extension attached later, it sends that action to the selected guest YouTube player. [zig~zag](https://www.zig-zag.fm/)

## Costs and failure handling

- The additional install step provides per-document identity and background control. Title matching cannot reliably distinguish simultaneous sessions, localized names or two copies of the same track. A browser debugging port would require different launch settings and broader access.
- The registry entries and pipe are scoped to the current Windows user. The native manifest names the allowed extension ID. The host relays bounded UTF-8 messages between standard I/O and the pipe and exits when either side closes. Each connected profile adds one process. See the measured cost for this checkout. [Windows benchmarks](media-validation.md)
- Native change events and browser transitions request coalesced refreshes. The configured media timer also reconciles Windows state. The applet subscribes to media changes on matching native sessions and discards their subscriptions on removal or shutdown.
- The selected browser cover downloads asynchronously from a known HTTPS image host, with a size limit of 2 MiB. The cache retains one result, including a temporary negative entry on failure. Switching sources cancels obsolete work. The browser adapter prefers JPEG or PNG when available. For YouTube videos it can request the current video’s JPEG thumbnail directly. Links requiring credentials, redirects or unsupported hosts fall back to the existing placeholder. Image decoding uses bounded dimensions before the existing crop and 32 × 32 pixel rendering.
- In standard Firefox, a source checkout can be installed temporarily for a browser session. Persistent installation requires a signed package. [Firefox temporary installation](https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/) · [Add-on signing](https://support.mozilla.org/en-US/kb/add-on-signing-in-firefox)

## Adding a platform

Add the exact origins to both manifests, the background sender allowlist and `BrowserSessions.Platform`. Give the new platform a priority in `MediaPlatform`. Put site-specific extraction and control selection in `browser/shared/player.js`. Add the site's artwork CDN to `BrowserArtwork.IsAllowed` when needed. Exercise a realistic player fixture, cross-platform priority, two concurrent documents and navigation. Validate the player in both browsers with a background tab.
