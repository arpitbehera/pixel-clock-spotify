namespace TerminalClockSpotify.Media;

public interface IMediaSessionService : IDisposable
{
    event Action? Changed;
    Task<NowPlayingState> GetNowPlayingAsync(IReadOnlyList<string> spotifyTokens, CancellationToken cancellationToken);
    Task<bool> ControlAsync(MediaTarget target, MediaAction action, CancellationToken cancellationToken);
}
