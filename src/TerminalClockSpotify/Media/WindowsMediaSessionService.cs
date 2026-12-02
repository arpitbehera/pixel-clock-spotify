using TerminalClockSpotify.Art;

namespace TerminalClockSpotify.Media;

public sealed class WindowsMediaSessionService : IMediaSessionService
{
    private readonly SpotifySessions _spotify;
    private readonly BrowserSessions _browser = new();
    private readonly BrowserPipeServer _pipe = new();
    private readonly BrowserArtwork _artwork = new();
    private bool _disposed;
    private MediaTarget? _lastDisplayed;

    public WindowsMediaSessionService()
    {
        _spotify = new SpotifySessions(Notify);
        _pipe.MessageReceived += Receive;
        _pipe.Disconnected += Disconnect;
        _artwork.Changed += Notify;
        _pipe.Start();
    }

    public event Action? Changed;

    public async Task<NowPlayingState> GetNowPlayingAsync(IReadOnlyList<string> spotifyTokens, CancellationToken token)
    {
        var native = await _spotify.BestForDisplayAsync(spotifyTokens, _lastDisplayed, token);
        token.ThrowIfCancellationRequested();
        var web = _browser.BestForDisplay(_lastDisplayed);
        if (native is { } selected &&
            ReferenceEquals(MediaSessionSelector.Prefer(web?.Candidate, selected.Candidate, _lastDisplayed), selected.Candidate))
        {
            var snapshot = await selected.Player.SnapshotAsync(token);
            token.ThrowIfCancellationRequested();
            // Browser events and native playback can both change while the artwork is loading.
            web = _browser.BestForDisplay(_lastDisplayed);
            if (snapshot != null)
            {
                var observed = selected.Candidate with { Playback = snapshot.PlaybackKind };
                if (ReferenceEquals(MediaSessionSelector.Prefer(web?.Candidate, observed, _lastDisplayed), observed))
                {
                    _artwork.Select("");
                    _lastDisplayed = snapshot.Target;
                    return snapshot;
                }
            }
        }
        var bytes = _artwork.Select(web?.Artwork ?? "");
        if (web == null)
        {
            // A browser relay can replay the same document UUID after reconnecting.
            // A stopped or removed native session must play again to become eligible.
            if (_lastDisplayed?.Connection == null) _lastDisplayed = null;
            return NowPlayingState.Idle();
        }
        _lastDisplayed = web.Candidate.Target;
        return web.Snapshot(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), bytes);
    }

    public async Task<bool> ControlAsync(MediaTarget target, MediaAction action, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        if (_disposed) return false;
        if (target.Connection == null)
        {
            var player = _spotify.Find(target);
            return player != null && action is MediaAction.Toggle or MediaAction.Resume &&
                await player.ToggleAsync(action == MediaAction.Resume, token);
        }
        if (action == MediaAction.Resume)
        {
            var current = _browser.ResumeRoute(target);
            if (current?.Connection == null) return false;
            target = current;
        }
        var command = _browser.Command(target, action);
        return command != null && await _pipe.SendAsync(target.Connection, command, token);
    }

    private void Receive(string connection, string json)
    {
        if (_browser.Receive(connection, json, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds())) Notify();
    }

    private void Disconnect(string connection)
    {
        if (_browser.Disconnect(connection)) Notify();
    }

    private void Notify() => Changed?.Invoke();

    public void Dispose()
    {
        _disposed = true;
        _pipe.MessageReceived -= Receive;
        _pipe.Disconnected -= Disconnect;
        _artwork.Changed -= Notify;
        _pipe.Dispose();
        _artwork.Dispose();
        _spotify.Dispose();
    }
}
