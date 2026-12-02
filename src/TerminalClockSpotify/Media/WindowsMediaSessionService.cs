using TerminalClockSpotify.Art;

namespace TerminalClockSpotify.Media;

public sealed class WindowsMediaSessionService : IMediaSessionService
{
    private readonly SpotifySessions _spotify;
    private readonly BrowserSessions _browser = new();
    private readonly BrowserPipeServer _pipe = new();
    private readonly BrowserArtwork _artwork = new();
    private bool _disposed;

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
        var native = await _spotify.BestPlayingAsync(spotifyTokens, token);
        token.ThrowIfCancellationRequested();
        var web = _browser.BestPlaying();
        if (native != null && MediaSessionSelector.Prefer(web?.Candidate, native.Value.Candidate) == native.Value.Candidate)
        {
            var snapshot = await native.Value.Player.SnapshotAsync(token);
            if (snapshot != null)
            {
                _artwork.Select("");
                return snapshot;
            }
            web = _browser.BestPlaying();
        }
        var bytes = _artwork.Select(web?.Artwork ?? "");
        return web?.Snapshot(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), bytes) ?? NowPlayingState.Idle();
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
