namespace TerminalClockSpotify.Media;

public enum MediaPlaybackKind { Unknown, Playing, Paused, Stopped }

// Values are in display priority order.
public enum MediaPlatform { Spotify, YouTube, YouTubeMusic, SoundCloud, ZigZag }
public enum MediaAction { Toggle, Resume, Random, Next, Previous }

public sealed record MediaTarget(string? Connection, string Id, MediaPlatform Platform);
public sealed record MediaCandidate(MediaTarget Target, MediaPlaybackKind Playback, long ActivatedAt);

public sealed record NowPlayingState(
    string Header,
    string Title,
    string Artist,
    string Album,
    TimeSpan Position,
    TimeSpan Duration,
    MediaPlaybackKind PlaybackKind,
    byte[]? ThumbnailBytes,
    MediaTarget? Target = null,
    double Rate = 1,
    bool CanRandom = true,
    bool CanNext = true,
    bool CanPrevious = false)
{
    public static string SourceHeader(MediaPlatform source, MediaPlaybackKind playback)
    {
        var platform = source switch
        {
            MediaPlatform.YouTubeMusic => "YOUTUBE MUSIC",
            MediaPlatform.ZigZag => "ZIG~ZAG",
            _ => source.ToString().ToUpperInvariant()
        };
        return playback == MediaPlaybackKind.Paused ? $"PAUSED ON {platform}" : $"NOW PLAYING ON {platform}";
    }

    public static NowPlayingState Idle() =>
        new("NOW PLAYING", "NO ACTIVE SESSION", "", "", TimeSpan.Zero, TimeSpan.Zero, MediaPlaybackKind.Stopped, null);
}
