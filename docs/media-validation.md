# Media validation on Windows

Measurements on 2026-12-02 used Windows 10 Enterprise LTSC 21H2 (build 19044), an Intel Core i7-10700 with 16 logical processors, the x64 .NET 8.0.34 desktop runtime and Release builds. The comparison used commit `b7f1c65` and the multi-platform feature branch. Applet measurements used isolated configuration and profile directories on a private Windows desktop. Browser integration first used disposable profiles. Later checks used explicitly approved, newly opened test tabs in the existing signed-in Chrome and Firefox profiles. The native Spotify desktop session was observed read-only.

The baseline passed 69/69 .NET tests. The complete feature branch passed 105/105 .NET tests, 20/20 Node tests and the optional Chromium extension integration suite, including the leave-page confirmation and reset scenarios. The Windows Release build finished with zero warnings and zero errors.

## Applet measurements

Each row is one applet process. The SHA-256 prefixes of the baseline and feature applet DLLs were `de7313d327af109d` and `62abec53893a3592` respectively. Both builds used the same clock, progress and five-second media polling intervals with click-through enabled. The active source was a muted Windows MediaPlayer fixture registered with the real Windows media session manager, with art, track metadata and a two-hour timeline. The test configured both applets to match only this source. Windows UI Automation confirmed both windows displayed the fixture title, artist, album and advancing elapsed time. The idle runs used an unmatched source token.

| Scenario | Mean CPU, % of machine | Mean total working set, MiB | Mean private working set, MiB | Mean managed heap, MB |
| --- | ---: | ---: | ---: | ---: |
| Baseline idle | 0.024 | 131.54 | — | 3.74 |
| Feature idle | 0.027 | 132.91 | — | 4.25 |
| Baseline active native source | 0.078 | 148.57 | 44.09 | 5.19 |
| Feature active native source | 0.066 | 146.50 | 41.28 | 3.84 |

After a 15-second warmup, the sampler collected 24 samples per row. The idle runs lasted 120 seconds. Collection of the private-memory counter extended the two active runs to 135 seconds. CPU uses actual elapsed time. The heap figures use the final 24 five-second `System.Runtime` EventCounter samples. Sampled active heap ranged from 3.59 to 6.42 MB on the baseline and 2.23 to 7.51 MB on the feature. Private working set was first collected for the active runs.

The historical ~40 MB value is comparable in magnitude to the **private** working set in this comparison. Total resident memory exceeded 130 MiB even for the idle baseline. Both mean CPU values were below the project's 0.4% idle and 1% active targets. The mean active heap was within 3–6 MB for both releases, with individual observations outside that range.

### Hour-long applet measurement

The extended WPF run used the Release applet DLL with SHA-256 prefix `da8404542818a5e8`, before the album-art button accessibility change. It ran on the isolated Windows desktop with click-through disabled. The opening workload exercised platform switching, player controls, disconnects and public sites. A real YouTube video then played continuously from 13:35:29 to 13:55:52 UTC. The benchmark checked both the player time and applet title every two minutes. Closing the tab returned the applet to idle at 13:55:57 UTC.

The one-hour sample window ran from 13:20:06 to 14:20:06 UTC. Each row below uses measurements from that phase. All 720 process samples and all 720 in-window heap readings were present. The heap CSV also includes three warmup readings.

| Phase | Process samples | Mean CPU, % of machine | Mean total working set, MiB | Mean private working set, MiB | Mean valid heap estimate, MB |
| --- | ---: | ---: | ---: | ---: | ---: |
| Entire mixed workload | 720 | 0.036 | 167.24 | 44.48 | 5.55 |
| Continuous YouTube playback | 245 | 0.043 | 175.27 | 51.12 | 5.71 |
| Idle after the tab closed | 290 | 0.024 | 162.05 | 37.38 | 4.64 |

The individual peaks across the hour were **0.644% CPU, 182.43 MiB total working set, 57.95 MiB private working set and 13.80 MB estimated heap**. The final sample was 0.039% CPU, 165.04 MiB total, 40.93 MiB private and 6.36 MB estimated heap. The final five minutes averaged 161.50 MiB total and 37.53 MiB private, compared with 157.97 and 45.04 MiB during the first five minutes. Both memory measures fell from their playback peaks during the final idle period. Total resident memory finished above its initial level. This run supports the CPU target and shows that individual heap and working-set observations can exceed the historical targets.

The managed heap series uses the runtime's estimate of allocated bytes. Nine consecutive counter values were negative (15:48:56–15:49:36 local). These physically invalid values are omitted from the heap means. The original counter data retains them. [Microsoft's EventCounter reference](https://learn.microsoft.com/en-us/dotnet/core/diagnostics/available-counters#systemruntime-counters)

![Hourly applet CPU, working set and managed heap](benchmarks/windows-soak.png)

The shaded interval shows continuous YouTube playback. The nine invalid heap readings appear as a gap. [Process samples](benchmarks/windows-soak-process.csv) · [Runtime heap samples](benchmarks/windows-soak-heap.csv)

## Browser and native-host costs

The host runs once per connected browser profile. Separate 12-sample idle-relay measurements on the same Windows host used two fresh Release builds and the same private pipe. Each relay forwarded one state and one command, then waited on stdin and the pipe. Neither process recorded CPU above the timer's resolution in those samples.

| Windows relay | Mean total working set, MiB | Mean private working set, MiB | Median launch to first relayed state |
| --- | ---: | ---: | ---: |
| Framework-dependent .NET | 27.96 | 5.87 | 219 ms |
| Native AOT | 16.92 | 4.38 | 146 ms |

Launch times used ten alternating warm-cache launches per build. A separate diagnostic-counter run of the framework-dependent host showed a mean 0.32 MB managed heap and 35.21 MiB total working set with EventPipe attached. The AOT release does not expose that heap counter. Shared resident pages make adding the applet's and relay's total working sets an unreliable estimate of combined memory use.

An independent controlled comparison used headless Chromium for Testing 159 on Linux/WSL, fresh profiles and a local zig fixture. Idle warmup was 35 seconds, active warmup five seconds. The table gives means over 15 samples at approximately one-second intervals. Proportional set size (PSS) apportions shared pages between processes. Page JavaScript heap is a single endpoint reading. Enabled runs included the extension and a temporary Python native-host fixture in the measured browser process family.

| Chromium workload | CPU off / on, % of one core | Browser process family PSS off / on, MiB | Page JS heap off / on, MiB | Processes off / on |
| --- | ---: | ---: | ---: | ---: |
| Idle | 0.0 / 0.0 | 327.4 / 343.1 | 0.8 / 1.0 | 9 / 10 |
| Active, looping HTML audio | 1.9 / 1.8 | 352.0 / 373.9 | 1.1 / 1.4 | 10 / 12 |

The differences in process-family PSS were 15.7 and 21.9 MiB. Summed RSS was 903.6 / 1012.2 MiB idle and 1009.9 / 1133.3 MiB active, which counts shared pages in each process. The fixture received zero messages while idle, one at playback start and zero further messages over the steady active interval. The short comparison cannot resolve a CPU difference of one tenth of one core-percent from browser variance.

On Windows, four counterbalanced extension-off/on pairs used Firefox 161.0 headless and eight fresh profiles. Each run measured all 12 Firefox processes, excluding its diagnostic native recorder. A silent 180-second WAV played through a controlled HTML video on an HTTPS YouTube origin mapped only in the test profile. Its position advanced by 30.1 seconds in every active window. The recorder used a distinct host name with the production JavaScript.

| Firefox workload | CPU off / on, % of machine | Browser process family private working set off / on, MiB |
| --- | ---: | ---: |
| Fresh idle, 15–45 seconds after loading | 0.886 / 1.081 | 427.79 / 434.00 |
| Active, 30 seconds after a 15-second warmup | 0.0747 / 0.0690 | 391.19 / 403.52 |

Each run sampled private resident pages (USS) every five seconds. The paired active differences ranged from −0.0195 to +0.0065 CPU percentage points and +0.68 to +32.22 MiB of memory. Each enabled run launched zero hosts before playback and one on playback, with one initial state and zero subsequent native frames during 30 seconds of 1 Hz Media Session updates. Firefox startup work affected the fresh-idle samples. Extended steady-idle Firefox measurements are unavailable.

## Windows integration

Chrome for Testing 158.0.8127.91 and Firefox 161.0 used disposable profiles and a unique host registration. The released JavaScript used the staged native host name. Windows UI Automation read the applet window, and the test compared it with the browser's Media Session and local media time. Chrome first connected using the framework-dependent host. Subsequent connections used the Native AOT host.

- Public YouTube playback displayed the video title, channel, advancing elapsed time and duration in both browsers.
- Guest zig~zag playback displayed the actual record in both browsers. Chrome displayed album, artist and a decoded pixel-art cover. The guest home exposes Shuffle. The authenticated map has separate Explore Random and Next actions.
- Two genuine YouTube tabs and a live zig tab played concurrently. The applet switched to the newer YouTube playback, kept it through Chrome minimize, then returned to the older YouTube track, zig and idle as the selected tabs closed.
- A disposable web app with a unique manifest identity was installed through Chrome for Testing's own UI. The real Windows `chrome_proxy.exe --app-id` launched it into a new standalone window. After navigating the app window to the real zig site, the extension and native host delivered the playing record, artist, album and 0:06 / 3:07 progress. The site's existing installed app and its shortcuts were left alone. The tested shell identity belonged to the disposable web app.
- Two standalone AOT relay connections simulated all five platforms at once. The real WPF window followed the entire priority order, selected the more recently activated document across clients sharing the same document ID, and recovered through pause, removal, EOF and reconnect. Missing title and duration yielded `UNKNOWN TRACK` and `--:--`. An unavailable image displayed the existing fallback. Invoking both zig buttons through UI Automation produced the correct action, document ID and playback guard on the selected connection. A 1280×360 window capture showed the progress bar, elapsed time, duration and both buttons.
- With a real silent Windows MediaPlayer fixture selected, the latest production WPF album-art button paused the fixture, showed idle and resumed the same track. Invoking it with click-through on left playback running. The test checked the actual `WS_EX_TRANSPARENT` window style in both configurations. Control testing used the button's UI Automation action. A physical pointer gesture and drag on the interactive user's desktop were not exercised. The user's real Spotify desktop session was paused and was observed read-only. The control operations ran against the test player.
- A Chromium YouTube Music fixture raised a real beforeunload confirmation. Dismissing it preserved the connected document and its subsequent playback reports. Confirming it emitted the document's removal.

### Platform coverage and controls

A separate test used the regular Chrome 158 and Firefox 161 installations with permission to control newly opened test tabs. A temporary extension bound a specific tab ID on an opt-in page and loaded the production player scripts only for that tab on supported domains. The test used a distinct native-host registration and a temporary build with a different pipe name. This kept the controls separate from the running soak. The test adapter injected scripts after navigation and started playback using the selected tab's own player button. The applet controls used the app's normal return path.

Both Windows processes must run at the same elevation. The first attempt with an elevated test applet and ordinary browsers failed at the native messaging boundary. Running the checker under the same ordinary user token restored communication.

| Site or action | Chrome | Firefox |
| --- | --- | --- |
| YouTube | A public developer video in disposable Chrome for Testing showed title, channel, advancing elapsed time and duration. | The same video and progress appeared using a disposable Firefox profile. |
| Spotify Web | *Get Lucky*, its three artists, *Random Access Memories* and 6:09 appeared in the applet. Elapsed time advanced. Applet pause and resume reached the same track. A window capture confirmed the actual pixel-art cover. | The same track, artists, album and duration appeared and advanced. Applet pause cleared the display and resume restored the same track. |
| SoundCloud | Starting the selected *Hobnotropic* track from the persistent player populated its artist and 8:11 duration. Applet pause and resume changed the actual player state. | Same track, artist and duration. The applet paused and resumed the real player while Win32 confirmed the Firefox test window stayed minimized throughout both commands. |
| Signed-in zig~zag | Applet and real player advanced together. Explore Random and Next each selected a different track. The album-art action paused playback to idle and resumed the same record. | Same results. Explore Random selected *Freaky Chakra – Sincere* and Next selected *Move In Motion (Part 2)*. |
| YouTube Music | *One More Time* by Daft Punk displayed with a 5:21 duration and advancing time. The applet paused the real player. Chrome resume was not independently verified for this site. | Same title, artist and duration. The applet paused and resumed the real player. |
| YouTube Music exit confirmation | The live Chrome navigation check occurred after pausing. The separate Chromium fixture covered both confirmation outcomes. | With the track playing, cancelling the real leave confirmation kept the track selected. Confirming the next leave removed it and the applet displayed idle. |

The browser checks ended with the original Chrome and Firefox windows still open. Both temporary extensions, all four native-host registrations and the disposable web app were removed. The Chrome Developer mode setting was already enabled.

## Repeating the process measurements

On Windows, obtain the running applet PID in Task Manager or `Get-Process TerminalClockSpotify`. Use an unused results directory per condition and repeat with the same Release build settings, source, media state and monitor arrangement. The sampler reads only the selected process. `WorkingSetMiB` includes shared pages and `PrivateWorkingSetMiB` comes from the Windows process performance provider. CPU divides the process CPU-time change by elapsed wall time and logical processor count.

```powershell
dotnet tool install --global dotnet-counters
$applet = Get-Process TerminalClockSpotify | Select-Object -First 1
.\scripts\measure-process.ps1 -ProcessId $applet.Id -Seconds 3600 -OutputDirectory .\measurements\active
```

The script writes one process sample per row and a separate `heap.csv` with GC heap size in decimal MB. Discard the 15 seconds of warmup heap samples when comparing with the process file. Use `-SkipManagedHeap` for Native AOT or native browser processes.
