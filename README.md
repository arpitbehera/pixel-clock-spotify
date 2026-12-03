# Terminal Clock Spotify

A lightweight Windows 10/11 **ambient desktop applet** showing a retro pixel-terminal clock and the currently playing track or video. It sits quietly on the desktop — no taskbar entry, no Alt-Tab, no focus stealing — and stays out of the way of your other windows.

## Preview

![The applet at 12:03 with Ernie Agosto’s “Ni Pito Ni Flauta” paused on zig~zag at 0:26, with Previous, Explore and Next controls below the progress bar](docs/screenshots/applet-preview.png)

## Features

- **Pixel-terminal clock** updated once per second in Dico, the pixel typeface used by zig~zag. Long titles, artists and albums scroll at 24 device-independent pixels per second. As the last character clears the left edge, the first re-enters from the right. Text that fits stays still.
- **Now playing** shows the title, artist or channel, album, artwork and playback progress from desktop Spotify and supported browser players. Chrome and Firefox support Spotify Web Player, YouTube, YouTube Music, SoundCloud and zig~zag through the optional Pixel Clock Media extension.
- **Pixel-art album art** rendered as a sharp, cached `32x32` thumbnail with nearest-neighbor scaling.
- **Ambient by design** — no taskbar button, no Alt-Tab, never takes focus on launch.
- **Stays out of the way** — when click-through is off, nearby windows are nudged beside or below the applet instead of overlapping it.
- **Background playback** follows individual tabs, browser windows and the installed zig~zag Chrome app. The applet leaves other streams playing.

## Resource Usage

The original Spotify-only applet measured about 0.4% CPU idle, below 1% active, a 40 MB working set and a 3–6 MB managed heap on its reference Windows 11 machine. The optional browser integration runs one local relay per connected browser profile. See the Windows comparison for the applet, relay, measurement conditions and validation coverage. [Benchmarks and integration results](docs/media-validation.md)

## Install

Open a regular Windows PowerShell window in this checkout. Run `dotnet --list-sdks` and `dotnet --list-runtimes` to check for an SDK that can build .NET 8 and the `Microsoft.WindowsDesktop.App 8.0.x` runtime. If the applet is running, right-click it and choose **Exit**. Install it for your Windows account and launch it from the new sign-in shortcut.

```powershell
.\scripts\install.ps1
$startup = [Environment]::GetFolderPath('Startup')
Start-Process (Join-Path $startup 'TerminalClockSpotify.lnk')
```

The same shortcut starts the clock at future sign-ins. From a WSL checkout on a Windows drive, the equivalent install command is shown below.

```bash
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$(wslpath -w scripts/install.ps1)"
```

If you start the applet from an administrator shell under your own Windows account, it asks Explorer to open the clock at the desktop’s normal privilege level. Chrome and Firefox can then connect. Opening the applet again uses the existing instance.

For a fresh install with browser playback, run `.\scripts\install.ps1 -BrowserMedia` and launch the shortcut as above. To add browser support to an existing installation of this version, run the following command.

```powershell
.\scripts\install-browser-media.ps1
```

1. **Chrome 111 or later** — Open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked** and select `%LOCALAPPDATA%\TerminalClockSpotify\browser\chrome`.
2. **Firefox 140 or later** — Open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on** and select `%LOCALAPPDATA%\TerminalClockSpotify\browser\firefox\manifest.json`. Repeat after restarting Firefox. Persistent installation in standard Firefox requires a Mozilla-signed extension. This local checkout supplies the unsigned source. [Firefox temporary installation](https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/)
3. On updates, reload **Pixel Clock Media** from each browser’s extension manager. Enable it and grant site access in each profile that plays media. An already-playing zig~zag tab reconnects when you enable the extension or grant site access. The installed zig~zag app uses its owning Chrome profile. Reload other supported player tabs, then check that the clock shows the playing site and track.

On x64 Windows, the installer uses Native AOT for a smaller relay when Visual Studio 2022 or later has the C++ build tools. It uses the framework-dependent relay when those tools are absent or native publishing fails. Both builds support the same extensions.

The extension requests native messaging and access to the listed player sites. Browser media state stays on this PC. To display artwork the applet downloads the selected cover or thumbnail from a supported image host. Desktop Spotify works without the extension.

Remove **Pixel Clock Media** in each browser's extensions UI. Run `.\scripts\uninstall-browser-media.ps1` to unregister the relay, or `.\scripts\uninstall.ps1` to also remove the applet’s startup shortcut. Add `-RemoveAppFiles` to either command to delete its installed files.

User config is created at `%APPDATA%\TerminalClockSpotify\appsettings.json`. Runtime state (display and dock position) lives alongside it in `state.json`. Logs go to `%LOCALAPPDATA%\TerminalClockSpotify\logs\app.log`.

Launch the applet and browsers normally under the same Windows account. The per-user pipe requires the same elevation level on both ends. [Windows pipe options](https://learn.microsoft.com/dotnet/api/System.IO.Pipes.PipeOptions)

If the clock stays idle or keeps showing a paused track from another source, check that **Pixel Clock Media** is enabled in the profile playing the music. For an open zig~zag player, check site access to its exact origin. For other supported players, reload the tab after updating the extension. To see relay errors, inspect the extension’s service worker from `chrome://extensions` or choose **Inspect** in Firefox’s `about:debugging`. If the relay reports **Access denied**, exit the clock and open its shortcut from **Win+R** → `shell:startup` while signed in as the browser user.

## Playback selection

When more than one source plays, the order is **Spotify → YouTube → YouTube Music → SoundCloud → zig~zag**. Within a platform, the last session to start or resume wins. Switching browser focus leaves the selection alone. When the displayed player pauses and nothing else is playing, the applet keeps its title, artwork and elapsed time under **PAUSED ON**. The wall clock continues ticking. Closing that player clears the display if no other source is playing.

## Controls

When **click-through mode is off**:

- **Short click on album art** — pause the displayed session or resume it from the paused display. This also works after pausing in the player itself.
- **zig~zag navigation** mirrors the selected player. The double-left arrow goes back in your exploration history, the sailboat explores a random record, and the double-right arrow runs the site's current Next action. Each button is available whenever the corresponding site control is enabled, including while paused.
- **Drag from album art** — move the applet; it snaps to the top-left or top-right corner of a display (a *dock position*).
- **Right-click** — menu for always-on-top, open config, reload, and exit.

When **click-through mode is on**, all pointer input passes through to the windows behind the applet (album-art control and dragging are unavailable).

## Configuration

Edit `%APPDATA%\TerminalClockSpotify\appsettings.json`, then reload from the right-click menu. Common settings:

| Key | Default | Meaning |
| --- | --- | --- |
| `targetDisplayLabel` | `"2"` | Monitor to show on, matching the label in Windows Display Settings. |
| `dockPosition` | `"top-left"` | Starting corner: `top-left` or `top-right`. |
| `clickThrough` | `false` | Pass all pointer input through to windows behind the applet. |
| `alwaysOnTop` | `true` | Keep the applet above other windows. |
| `opacity` | `0.8` | Window opacity, `0.0`–`1.0`. |
| `clockUpdateIntervalMs` | `1000` | Clock refresh interval. |
| `mediaUpdateIntervalMs` | `5000` | Interval for reconciling Windows media sessions alongside event-driven updates. |
| `spotifySourceAppIdContains` | `["Spotify"]` | Substrings for the **desktop** Spotify application ID. Keep these specific to Spotify. The extension identifies browser players by site. |

## Build & Test

```powershell
dotnet build TerminalClockSpotify.sln
dotnet test TerminalClockSpotify.sln
node --test tests/browser/*.test.js
```

Use Node.js 22 or later for the JavaScript tests. With Playwright and its Chromium browser installed, run `node tests/browser/chromium-smoke.cjs` to exercise the extension in two background-capable document contexts. The Windows app and relay run without Node.js. See the provider design, installation trade-offs and Windows acceptance matrix for further detail. [Architecture](docs/media-integration.md) · [Validation](docs/media-validation.md)
