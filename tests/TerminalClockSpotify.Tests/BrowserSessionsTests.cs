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
        Assert.Equal(expected, _sessions.BestForDisplay()!.Candidate.Target.Platform);
    }

    [Fact]
    public void ConnectionsAndDocumentsAreIsolatedAndMetadataUpdatesDoNotStealPriority()
    {
        _sessions.Receive("chrome", State("youtube.com", Now - 50), Now);
        _sessions.Receive("firefox", State("youtube.com", Now - 5), Now);
        _sessions.Receive("chrome", State("youtube.com", Now - 50, title: "edited"), Now);
        Assert.Equal("firefox", _sessions.BestForDisplay()!.Candidate.Target.Connection);
        _sessions.Receive("firefox", State("youtube.com", Now - 5, false), Now);
        Assert.Equal("edited", _sessions.BestForDisplay()!.Title);
        _sessions.Disconnect("firefox");
        _sessions.Receive("chrome", """{"type":"remove","id":"tab"}""", Now);
        Assert.Null(_sessions.BestForDisplay());
    }

    [Fact]
    public void PauseRetainsOnlyTheDisplayedDocumentAndItsLastKnownTrackDetails()
    {
        _sessions.Receive("c", State("soundcloud.com", Now - 1, false, id: "background"), Now);
        Assert.Null(_sessions.BestForDisplay(null));
        _sessions.Receive("c", """{"type":"state","id":"tab","host":"youtube.com","playing":true,"title":"Song","artist":"Band","album":"Record","artwork":"https://i.ytimg.com/cover.jpg","position":10,"duration":90}""", Now);
        var target = _sessions.BestForDisplay(null)!.Candidate.Target;
        _sessions.Receive("c", """{"type":"state","id":"tab","host":"youtube.com","playing":false,"position":12}""", Now + 2000);
        var paused = _sessions.BestForDisplay(target)!;
        var snapshot = paused.Snapshot(Now + 60000, null);
        Assert.Equal("PAUSED ON YOUTUBE", snapshot.Header);
        Assert.Equal("Song", snapshot.Title);
        Assert.Equal("Band", snapshot.Artist);
        Assert.Equal("Record", snapshot.Album);
        Assert.Equal("https://i.ytimg.com/cover.jpg", paused.Artwork);
        Assert.Equal(TimeSpan.FromSeconds(12), snapshot.Position);
        Assert.Equal(TimeSpan.FromSeconds(90), snapshot.Duration);
        Assert.Equal(MediaPlaybackKind.Paused, snapshot.PlaybackKind);
        _sessions.Receive("c", State("zig-zag.fm", Now, id: "other"), Now);
        Assert.Equal("other", _sessions.BestForDisplay(target)!.Candidate.Target.Id);
        _sessions.Receive("c", """{"type":"remove","id":"other"}""", Now);
        _sessions.Receive("c", """{"type":"remove","id":"tab"}""", Now);
        Assert.Null(_sessions.BestForDisplay(target));
    }

    [Fact]
    public void CommandsValidateTheExactDocumentPlaybackAndAvailableActions()
    {
        _sessions.Receive("c", State("www.zig-zag.fm", Now), Now);
        var target = _sessions.BestForDisplay()!.Candidate.Target;
        using var command = JsonDocument.Parse(_sessions.Command(target, MediaAction.Next)!);
        Assert.Null(_sessions.Command(target, MediaAction.Previous));
        Assert.Equal("next", command.RootElement.GetProperty("action").GetString());
        Assert.Equal(target.Id, command.RootElement.GetProperty("id").GetString());
        Assert.Null(_sessions.Command(target with { Connection = "other" }, MediaAction.Next));

        // A 1.1 extension advertised these buttons while paused, but could only invoke them while playing.
        _sessions.Receive("c", """{"type":"state","id":"tab","host":"www.zig-zag.fm","playing":false,"canRandom":true,"canNext":true}""", Now + 1000);
        Assert.Null(_sessions.Command(target, MediaAction.Toggle));
        Assert.Null(_sessions.Command(target, MediaAction.Next));
        using var resume = JsonDocument.Parse(_sessions.Command(target, MediaAction.Resume)!);
        Assert.False(resume.RootElement.GetProperty("expectedPlaying").GetBoolean());
        _sessions.Disconnect("c");
        Assert.Null(_sessions.Command(target, MediaAction.Resume));
    }

    [Fact]
    public void NavigationOnAPausedMapFollowsItsAdvertisedButtons()
    {
        _sessions.Receive("chrome", State("www.zig-zag.fm", Now), Now);
        var target = _sessions.BestForDisplay()!.Candidate.Target;
        _sessions.Receive("chrome", """{"type":"state","id":"tab","host":"www.zig-zag.fm","playing":false,"canPrevious":true,"canRandom":false,"canNext":true}""", Now);

        var display = _sessions.BestForDisplay(target)!.Snapshot(Now, null);
        Assert.True(display.CanPrevious);
        Assert.Null(_sessions.Command(target, MediaAction.Previous, MediaPlaybackKind.Playing));
        using var previous = JsonDocument.Parse(_sessions.Command(target, MediaAction.Previous, display.PlaybackKind)!);
        Assert.Equal("previous", previous.RootElement.GetProperty("action").GetString());
        Assert.False(previous.RootElement.GetProperty("expectedPlaying").GetBoolean());
        using var next = JsonDocument.Parse(_sessions.Command(target, MediaAction.Next)!);
        Assert.False(next.RootElement.GetProperty("expectedPlaying").GetBoolean());
        Assert.Equal(target.Id, next.RootElement.GetProperty("id").GetString());
        Assert.Null(_sessions.Command(target, MediaAction.Random));
    }

    [Fact]
    public void ResumeAfterReconnectRequiresTheSameUniquePausedDocument()
    {
        var id = Guid.NewGuid().ToString("D");
        var paused = State("youtube.com", Now, false, id);
        _sessions.Receive("first", State("youtube.com", Now, id: id), Now);
        var oldRoute = _sessions.BestForDisplay()!.Candidate.Target;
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
        var state = _sessions.BestForDisplay()!.Snapshot(Now, null);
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
        Assert.Null(_sessions.BestForDisplay());
    }

    [Fact]
    public void TimelineProjectsFromOriginalObservationAcrossReconnect()
    {
        _sessions.Receive("profile", State("music.youtube.com", Now - 7000), Now + 2000);
        var state = _sessions.BestForDisplay()!.Snapshot(Now + 4000, null);
        Assert.Equal(TimeSpan.FromSeconds(16), state.Position);
        Assert.Equal("NOW PLAYING ON YOUTUBE MUSIC", state.Header);
    }
}
