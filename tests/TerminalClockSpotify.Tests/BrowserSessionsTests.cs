using System.Text.Json;
using TerminalClockSpotify.Media;

namespace TerminalClockSpotify.Tests;

public sealed class BrowserSessionsTests
{
    private readonly BrowserSessions _sessions = new();
    private const long Now = 1710000000000;

    private static string State(string host, long activated, bool playing = true, string id = "tab", string title = "song") =>
        JsonSerializer.Serialize(new { type = "state", host, id, activatedAt = activated, playing, title,
            position = 10, duration = 120, rate = 1.5, observedAt = Now });

    [Theory]
    [InlineData("youtube.com", MediaPlatform.YouTube)]
    [InlineData("www.youtube.com", MediaPlatform.YouTube)]
    [InlineData("music.youtube.com", MediaPlatform.YouTubeMusic)]
    [InlineData("soundcloud.com", MediaPlatform.SoundCloud)]
    [InlineData("www.zig-zag.fm", MediaPlatform.ZigZag)]
    [InlineData("open.spotify.com", MediaPlatform.Spotify)]
    public void SourceIsIdentifiedByExactOrigin(string host, MediaPlatform expected)
    {
        _sessions.Receive("firefox", State(host, Now), Now);
        Assert.Equal(expected, _sessions.BestPlaying()!.Candidate.Target.Platform);
    }

    [Fact]
    public void ConnectionsAndDocumentsAreIsolatedAndMetadataUpdatesDoNotStealPriority()
    {
        _sessions.Receive("chrome", State("youtube.com", Now - 50), Now);
        _sessions.Receive("firefox", State("youtube.com", Now - 5), Now);
        _sessions.Receive("chrome", State("youtube.com", Now - 50, title: "edited"), Now);
        Assert.Equal("firefox", _sessions.BestPlaying()!.Candidate.Target.Connection);
        _sessions.Receive("firefox", State("youtube.com", Now - 5, false), Now);
        Assert.Equal("edited", _sessions.BestPlaying()!.Title);
        _sessions.Disconnect("firefox");
        _sessions.Receive("chrome", """{"type":"remove","id":"tab"}""", Now);
        Assert.Null(_sessions.BestPlaying());
    }

    [Fact]
    public void CommandsValidateTheExactDocumentPlaybackAndAvailableActions()
    {
        _sessions.Receive("c", State("www.zig-zag.fm", Now), Now);
        var target = _sessions.BestPlaying()!.Candidate.Target;
        using var command = JsonDocument.Parse(_sessions.Command(target, MediaAction.Next)!);
        Assert.Equal("next", command.RootElement.GetProperty("action").GetString());
        Assert.Equal(target.Id, command.RootElement.GetProperty("id").GetString());
        Assert.Null(_sessions.Command(target with { Connection = "other" }, MediaAction.Next));

        _sessions.Receive("c", State("www.zig-zag.fm", Now, false), Now + 1000);
        Assert.Null(_sessions.Command(target, MediaAction.Toggle));
        Assert.Null(_sessions.Command(target, MediaAction.Next));
        using var resume = JsonDocument.Parse(_sessions.Command(target, MediaAction.Resume)!);
        Assert.False(resume.RootElement.GetProperty("expectedPlaying").GetBoolean());
        _sessions.Disconnect("c");
        Assert.Null(_sessions.Command(target, MediaAction.Resume));
    }

    [Fact]
    public void ResumeAfterReconnectRequiresTheSameUniquePausedDocument()
    {
        var id = Guid.NewGuid().ToString("D");
        var paused = State("youtube.com", Now, false, id);
        _sessions.Receive("first", State("youtube.com", Now, id: id), Now);
        var oldRoute = _sessions.BestPlaying()!.Candidate.Target;
        _sessions.Disconnect("first");
        _sessions.Receive("second", paused, Now);
        Assert.Equal("second", _sessions.ResumeRoute(oldRoute)?.Connection);
        _sessions.Receive("third", paused, Now);
        Assert.Null(_sessions.ResumeRoute(oldRoute));
        _sessions.Disconnect("second");
        _sessions.Receive("third", State("youtube.com", Now + 1, true, id), Now + 1);
        Assert.Null(_sessions.ResumeRoute(oldRoute));
    }

    [Fact]
    public void MissingMetadataAndArtworkStillProduceAPlayableSnapshot()
    {
        _sessions.Receive("chrome", """{"type":"state","id":"1","host":"youtube.com","playing":true}""", Now);
        var state = _sessions.BestPlaying()!.Snapshot(Now, null);
        Assert.Equal("UNKNOWN TRACK", state.Title);
        Assert.Equal(string.Empty, state.Artist);
        Assert.Equal(TimeSpan.Zero, state.Duration);
        Assert.Null(state.ThumbnailBytes);
    }

    [Theory]
    [InlineData("not-json")]
    [InlineData("[]")]
    [InlineData("""{"type":"state","id":"x","host":"youtube.com.example","playing":true}""")]
    [InlineData("""{"type":"state","id":"x","host":"youtube.com","playing":"true"}""")]
    public void MalformedOrUnknownMessagesCannotSelectASession(string json)
    {
        Assert.False(_sessions.Receive("browser", json, Now));
        Assert.Null(_sessions.BestPlaying());
    }

    [Fact]
    public void TimelineProjectsFromOriginalObservationAcrossReconnect()
    {
        _sessions.Receive("profile", State("music.youtube.com", Now - 7000), Now + 2000);
        var state = _sessions.BestPlaying()!.Snapshot(Now + 4000, null);
        Assert.Equal(TimeSpan.FromSeconds(16), state.Position);
        Assert.Equal("NOW PLAYING ON YOUTUBE MUSIC", state.Header);
    }
}
