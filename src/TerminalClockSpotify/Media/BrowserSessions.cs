using System.Text.Json;

namespace TerminalClockSpotify.Media;

public sealed record BrowserSession(MediaCandidate Candidate, string Title, string Artist, string Album,
    string Artwork, double Position, double Duration, double Rate, long ObservedAt, bool CanRandom, bool CanNext,
    bool CanPrevious = false)
{
    public NowPlayingState Snapshot(long now, byte[]? artwork)
    {
        var elapsed = Candidate.Playback == MediaPlaybackKind.Playing ? Math.Max(0, now - ObservedAt) / 1000d * Rate : 0;
        var position = Duration > 0 ? Math.Clamp(Position + elapsed, 0, Duration) : Position > 0 ? Position + elapsed : 0;
        return new(NowPlayingState.SourceHeader(Candidate.Target.Platform, Candidate.Playback), Title.Length == 0 ? "UNKNOWN TRACK" : Title, Artist, Album,
            TimeSpan.FromSeconds(position), TimeSpan.FromSeconds(Duration),
            Candidate.Playback, artwork, Candidate.Target, Rate, CanRandom, CanNext, CanPrevious);
    }
}

public sealed class BrowserSessions
{
    // The connection belongs to one browser profile. A document ID alone is not a route.
    private readonly Dictionary<(string Connection, string Id), BrowserSession> _sessions = [];
    private readonly object _gate = new();
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web) { MaxDepth = 4 };

    public bool Receive(string connection, string json, long now)
    {
        Update? update;
        try { update = JsonSerializer.Deserialize<Update>(json, Json); }
        catch (JsonException) { return false; }
        if (update?.Id is not { Length: > 0 and <= 128 } id)
            return false;

        lock (_gate)
        {
            var key = (connection, id);
            if (update.Type == "remove")
                return _sessions.Remove(key);
            if (update.Type != "state" || update.Playing is not bool playing || Platform(update.Host) is not {} platform)
                return false;

            _sessions.TryGetValue(key, out var old);
            if (old is null && _sessions.Count >= 1024)
                return false;
            var activated = Math.Clamp(update.ActivatedAt ?? now, 0, now);
            if (old is not null && old.Candidate.Target.Platform == platform && old.Candidate.Playback == MediaPlaybackKind.Playing && playing)
                activated = old.Candidate.ActivatedAt;
            var target = new MediaTarget(connection, id, platform);
            var candidate = new MediaCandidate(target, playing ? MediaPlaybackKind.Playing : MediaPlaybackKind.Paused, activated);
            // Older extensions omit canPrevious and accept navigation only during playback.
            var canNavigate = playing || update.CanPrevious.HasValue;
            var state = new BrowserSession(candidate, Text(update.Title), Text(update.Artist), Text(update.Album),
                Text(update.Artwork, 4096), Seconds(update.Position), Seconds(update.Duration),
                update.Rate is >= 0 and <= 16 ? update.Rate.Value : 1, Math.Clamp(update.ObservedAt ?? now, 0, now),
                canNavigate && (update.CanRandom ?? playing), canNavigate && (update.CanNext ?? playing),
                update.CanPrevious == true);
            if (!playing && old != null && old.Candidate.Target == target && (state.Title.Length == 0 || state.Title == old.Title))
            {
                // A player can clear optional metadata or its timeline as it pauses.
                state = state with
                {
                    Title = state.Title.Length == 0 ? old.Title : state.Title,
                    Artist = state.Artist.Length == 0 ? old.Artist : state.Artist,
                    Album = state.Album.Length == 0 ? old.Album : state.Album,
                    Artwork = state.Artwork.Length == 0 ? old.Artwork : state.Artwork,
                    Duration = state.Duration > 0 ? state.Duration : old.Duration,
                    Position = update.Position == null || (state.Position == 0 && state.Duration == 0 && old.Duration > 0)
                        ? old.Snapshot(state.ObservedAt, null).Position.TotalSeconds : state.Position
                };
            }
            if (state == old)
                return false;
            _sessions[key] = state;
            return true;
        }
    }

    public bool Disconnect(string connection)
    {
        lock (_gate)
        {
            var keys = _sessions.Keys.Where(k => k.Connection == connection).ToArray();
            foreach (var key in keys)
                _sessions.Remove(key);
            return keys.Length != 0;
        }
    }

    public BrowserSession? BestForDisplay(MediaTarget? displayed = null)
    {
        lock (_gate)
        {
            var resume = displayed?.Connection == null ? null : ResumeRoute(displayed);
            BrowserSession? best = null;
            foreach (var item in _sessions.Values)
                if (ReferenceEquals(MediaSessionSelector.Prefer(best?.Candidate, item.Candidate, resume), item.Candidate))
                    best = item;
            return best;
        }
    }

    public MediaTarget? ResumeRoute(MediaTarget previous)
    {
        lock (_gate)
        {
            if (previous.Connection != null && _sessions.ContainsKey((previous.Connection, previous.Id)))
                return previous;

            // A native-host reconnect changes the pipe ID. The random document UUID survives
            // only for the lifetime of that content script. Never substitute a different tab.
            if (!Guid.TryParseExact(previous.Id, "D", out _)) return null;
            MediaTarget? match = null;
            foreach (var session in _sessions.Values)
            {
                var target = session.Candidate.Target;
                if (target.Id != previous.Id || target.Platform != previous.Platform) continue;
                if (match != null || session.Candidate.Playback != MediaPlaybackKind.Paused) return null;
                match = target;
            }
            return match;
        }
    }

    public string? Command(MediaTarget target, MediaAction action, MediaPlaybackKind? expectedPlayback = null)
    {
        lock (_gate)
        {
            if (target.Connection == null || !_sessions.TryGetValue((target.Connection, target.Id), out var session) ||
                session.Candidate.Target != target ||
                (expectedPlayback.HasValue && session.Candidate.Playback != expectedPlayback.Value)) return null;

            var playing = session.Candidate.Playback == MediaPlaybackKind.Playing;
            var zig = target.Platform == MediaPlatform.ZigZag;
            var name = action switch
            {
                MediaAction.Toggle when playing => "toggle",
                MediaAction.Resume when !playing => "toggle",
                MediaAction.Previous when zig && session.CanPrevious => "previous",
                MediaAction.Random when zig && session.CanRandom => "random",
                MediaAction.Next when zig && session.CanNext => "next",
                _ => null
            };
            return name == null ? null : JsonSerializer.Serialize(new { type = "command", id = target.Id, action = name, expectedPlaying = playing });
        }
    }

    private static MediaPlatform? Platform(string? host) => host?.ToLowerInvariant() switch
    {
        "open.spotify.com" => MediaPlatform.Spotify,
        "youtube.com" or "www.youtube.com" or "m.youtube.com" => MediaPlatform.YouTube,
        "music.youtube.com" => MediaPlatform.YouTubeMusic,
        "soundcloud.com" or "www.soundcloud.com" or "m.soundcloud.com" => MediaPlatform.SoundCloud,
        "zig-zag.fm" or "www.zig-zag.fm" => MediaPlatform.ZigZag,
        _ => null
    };

    private static string Text(string? s, int max = 512) =>
        string.IsNullOrWhiteSpace(s) ? "" : s.Length <= max ? s.Trim() : s[..max].Trim();

    private static double Seconds(double? value) => value is >= 0 and <= 315360000 ? value.Value : 0;

    private sealed record Update(string? Type, string? Id, string? Host, bool? Playing,
        string? Title, string? Artist, string? Album, string? Artwork, double? Position,
        double? Duration, double? Rate, long? ObservedAt, long? ActivatedAt, bool? CanRandom, bool? CanNext, bool? CanPrevious);
}
