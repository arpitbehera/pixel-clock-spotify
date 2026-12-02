using TerminalClockSpotify.Media;

namespace TerminalClockSpotify.Tests;

public sealed class MediaSessionSelectorTests
{
    [Fact]
    public void EachPlatformBeatsEveryLowerPriorityPlatformEvenWhenOlder()
    {
        MediaPlatform[] platforms = [MediaPlatform.Spotify, MediaPlatform.YouTube, MediaPlatform.YouTubeMusic,
            MediaPlatform.SoundCloud, MediaPlatform.ZigZag];
        for (var i = 0; i < platforms.Length - 1; i++)
        {
            var higher = Candidate(platforms[i], 1);
            foreach (var lower in platforms.Skip(i + 1))
            {
                Assert.Equal(higher, MediaSessionSelector.Prefer(Candidate(lower, 9), higher));
                Assert.Equal(higher, MediaSessionSelector.Prefer(higher, Candidate(lower, 9)));
            }
        }
    }

    [Theory]
    [InlineData(MediaPlaybackKind.Paused)]
    [InlineData(MediaPlaybackKind.Unknown)]
    [InlineData(MediaPlaybackKind.Stopped)]
    public void OnlyPlayingSessionsParticipate(MediaPlaybackKind kind)
    {
        var spotify = Candidate(MediaPlatform.Spotify, 3) with { Playback = kind };
        var radio = Candidate(MediaPlatform.ZigZag, 1);
        Assert.Null(MediaSessionSelector.Prefer(null, spotify));
        Assert.Equal(radio, MediaSessionSelector.Prefer(radio, spotify));
        Assert.Equal(radio, MediaSessionSelector.Prefer(spotify, radio));
    }

    [Fact]
    public void NewestActivationWinsOnSamePlatform()
    {
        var newer = Candidate(MediaPlatform.SoundCloud, 2);
        Assert.Equal(newer, MediaSessionSelector.Prefer(newer, Candidate(MediaPlatform.SoundCloud, 1)));
        Assert.Equal(newer, MediaSessionSelector.Prefer(Candidate(MediaPlatform.SoundCloud, 1), newer));
    }

    [Fact]
    public void OnlyTheDisplayedPausedTargetSurvivesAndAnyPlayingTargetWins()
    {
        var native = new MediaTarget(null, "desktop", MediaPlatform.Spotify);
        var paused = new MediaCandidate(native, MediaPlaybackKind.Paused, 2);
        var playing = Candidate(MediaPlatform.ZigZag, 1);
        var other = paused with { Target = native with { Id = "other" } };
        Assert.Same(paused, MediaSessionSelector.Prefer(null, paused, native));
        Assert.Null(MediaSessionSelector.Prefer(null, other, native));
        Assert.Null(MediaSessionSelector.Prefer(null, paused with { Playback = MediaPlaybackKind.Stopped }, native));
        Assert.Same(playing, MediaSessionSelector.Prefer(paused, playing, native));
        Assert.Same(playing, MediaSessionSelector.Prefer(playing, paused, native));
    }

    private static MediaCandidate Candidate(MediaPlatform platform, int activated) =>
        new(new MediaTarget("browser", activated.ToString(), platform), MediaPlaybackKind.Playing, activated);
}
