using System.IO;
using System.Runtime.InteropServices;
using Windows.Foundation;
using Windows.Media.Control;
using Windows.Storage.Streams;
using Session = Windows.Media.Control.GlobalSystemMediaTransportControlsSession;
using Manager = Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager;

namespace TerminalClockSpotify.Media;

// The dispatcher owns the session inventory. Playback callbacks also record transitions between refreshes.
internal sealed class SpotifySessions(Action changed) : IDisposable
{
    private readonly Dictionary<Session, Player> _players = [];
    private Manager? _manager;
    private bool _disposed;
    private long _nextAttempt;
    private long _version;
    private long _lastVersion = -1;
    private long _checkedAt;
    private IReadOnlyList<string>? _lastTokens;
    private MediaTarget? _lastDisplayed;
    private (Player Player, MediaCandidate Candidate)? _cached;

    public async Task<(Player Player, MediaCandidate Candidate)?> BestForDisplayAsync(IReadOnlyList<string> tokens, MediaTarget? displayed, CancellationToken token)
    {
        if (_disposed || Environment.TickCount64 < _nextAttempt) return null;
        var version = Interlocked.Read(ref _version);
        var now = Environment.TickCount64;
        if (version == _lastVersion && now - _checkedAt < 1000 && ReferenceEquals(tokens, _lastTokens) && displayed == _lastDisplayed) return _cached;
        try
        {
            if (_manager is null)
            {
                var manager = await ReadAsync(Manager.RequestAsync(), token);
                token.ThrowIfCancellationRequested();
                if (_disposed) return null;
                _manager = manager;
                manager.SessionsChanged += SessionsChanged;
            }

            var initialInventory = _lastVersion < 0 || !ReferenceEquals(_lastTokens, tokens);
            var current = _manager.GetSessions().Where(s => tokens.Any(t => !string.IsNullOrWhiteSpace(t) &&
                s.SourceAppUserModelId.Contains(t, StringComparison.OrdinalIgnoreCase))).ToHashSet();
            foreach (var removed in _players.Keys.Where(s => !current.Contains(s)).ToArray())
            {
                _players[removed].Dispose();
                _players.Remove(removed);
            }

            Player? best = null;
            MediaCandidate? winner = null;
            foreach (var session in current)
            {
                try
                {
                    if (!_players.TryGetValue(session, out var player))
                        _players.Add(session, player = new Player(session, Invalidate, initialInventory));
                    var candidate = player.Observe();
                    if (ReferenceEquals(MediaSessionSelector.Prefer(winner, candidate, displayed), candidate))
                    {
                        best = player;
                        winner = candidate;
                    }
                }
                catch (Exception e) when (Unavailable(e)) { /* Session closed during enumeration. */ }
            }
            _lastVersion = version;
            _lastTokens = tokens;
            _lastDisplayed = displayed;
            _checkedAt = now;
            _cached = best is null || winner is null ? null : (best, winner);
            return _cached;
        }
        catch (Exception e) when (Unavailable(e))
        {
            Reset();
            _nextAttempt = Environment.TickCount64 + 5000;
            return null;
        }
    }

    public Player? Find(MediaTarget target) => _players.Values.FirstOrDefault(p => p.Target == target);

    private void SessionsChanged(Manager sender, SessionsChangedEventArgs args) => Invalidate();

    private void Invalidate()
    {
        Interlocked.Increment(ref _version);
        changed();
    }

    internal static bool Unavailable(Exception e) =>
        e is COMException or InvalidOperationException or UnauthorizedAccessException or IOException or TimeoutException or NotSupportedException or NotImplementedException;

    // A stalled Windows publisher must release the serialized refresh so other players can win.
    private static async Task<T> ReadAsync<T>(IAsyncOperation<T> operation, CancellationToken token)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(token);
        timeout.CancelAfter(TimeSpan.FromSeconds(2));
        try { return await operation.AsTask(timeout.Token).WaitAsync(timeout.Token); }
        catch (OperationCanceledException) when (!token.IsCancellationRequested)
        {
            throw new TimeoutException("Windows media session did not respond.");
        }
    }

    public void Dispose() { _disposed = true; Reset(); }

    private void Reset()
    {
        try { if (_manager != null) _manager.SessionsChanged -= SessionsChanged; }
        catch (Exception e) when (Unavailable(e)) { }
        _manager = null;
        foreach (var player in _players.Values) player.Dispose();
        _players.Clear();
        _cached = null;
        _lastVersion = -1;
    }

    internal sealed class Player : IDisposable
    {
        private readonly Session _session;
        private readonly Action _changed;
        private readonly bool _initialInventory;
        private readonly object _playbackLock = new();
        private MediaPlaybackKind _playback;
        private long _activated;
        private long _revision = 1;
        private long _readRevision;
        private string _title = "UNKNOWN TRACK", _artist = "", _album = "";
        private byte[]? _artwork;
        private GlobalSystemMediaTransportControlsSessionTimelineProperties? _lastPlayingTimeline;
        private double _lastPlayingRate = 1;
        private long _pausedAt;

        public Player(Session session, Action changed, bool initialInventory)
        {
            _session = session;
            _changed = changed;
            _initialInventory = initialInventory;
            Target = new(null, Guid.NewGuid().ToString("N"), MediaPlatform.Spotify);
            session.PlaybackInfoChanged += PlaybackChanged;
            session.MediaPropertiesChanged += MetadataChanged;
            session.TimelinePropertiesChanged += TimelineChanged;
        }

        public MediaTarget Target { get; }
        public MediaCandidate Observe()
        {
            lock (_playbackLock)
            {
                var playback = _session.GetPlaybackInfo()?.PlaybackStatus switch
                {
                    GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing => MediaPlaybackKind.Playing,
                    GlobalSystemMediaTransportControlsSessionPlaybackStatus.Paused => MediaPlaybackKind.Paused,
                    _ => MediaPlaybackKind.Stopped
                };
                if (playback == MediaPlaybackKind.Playing && _playback != playback)
                {
                    // When attaching to an already playing session, its timeline is the best available initial ordering.
                    var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                    var initial = _initialInventory && _playback == MediaPlaybackKind.Unknown ? ReadTimeline()?.LastUpdatedTime : null;
                    _activated = Math.Clamp(initial?.ToUnixTimeMilliseconds() ?? now, 0, now);
                }
                if (playback == MediaPlaybackKind.Paused && _playback != playback)
                    Interlocked.Exchange(ref _pausedAt, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
                _playback = playback;
                return new(Target, playback, _activated);
            }
        }

        public async Task<NowPlayingState?> SnapshotAsync(CancellationToken token)
        {
            try
            {
                var revision = Interlocked.Read(ref _revision);
                // Keep the track displayed at pause even if the publisher drops its media properties.
                if (_readRevision != revision && Observe().Playback == MediaPlaybackKind.Playing)
                {
                    GlobalSystemMediaTransportControlsSessionMediaProperties? properties = null;
                    try { properties = await ReadAsync(_session.TryGetMediaPropertiesAsync(), token); }
                    catch (Exception e) when (Unavailable(e)) { /* Playback can outlive optional metadata. */ }
                    token.ThrowIfCancellationRequested();
                    if (properties != null)
                    {
                        var artwork = await ReadThumbnailAsync(properties.Thumbnail, token);
                        token.ThrowIfCancellationRequested();
                        if (Observe().Playback == MediaPlaybackKind.Playing)
                        {
                            _title = string.IsNullOrWhiteSpace(properties.Title) ? "UNKNOWN TRACK" : properties.Title;
                            _artist = properties.Artist ?? "";
                            _album = properties.AlbumTitle ?? "";
                            _artwork = artwork;
                            _readRevision = revision;
                        }
                    }
                }

                token.ThrowIfCancellationRequested();
                var candidate = Observe();
                if (candidate.Playback is not (MediaPlaybackKind.Playing or MediaPlaybackKind.Paused)) return null;
                var timeline = ReadTimeline();
                var info = _session.GetPlaybackInfo();
                var rate = info?.PlaybackRate is >= 0 and <= 16 ? info.PlaybackRate.Value : 1;
                var sampleKind = candidate.Playback;
                var observedAt = DateTimeOffset.UtcNow;
                if (sampleKind == MediaPlaybackKind.Playing)
                {
                    _lastPlayingTimeline = timeline;
                    _lastPlayingRate = rate;
                }
                else if (_lastPlayingTimeline is { } previous && (timeline == null ||
                    (timeline.Position == TimeSpan.Zero && timeline.EndTime <= TimeSpan.Zero) ||
                    (timeline.LastUpdatedTime == previous.LastUpdatedTime && timeline.Position == previous.Position)))
                {
                    // Some publishers send only a playback status event. Project the old playing
                    // timeline once to the pause, then use that fixed instant for subsequent polls.
                    timeline = previous;
                    rate = _lastPlayingRate;
                    sampleKind = MediaPlaybackKind.Playing;
                    observedAt = DateTimeOffset.FromUnixTimeMilliseconds(Interlocked.Read(ref _pausedAt));
                }
                var duration = timeline?.EndTime ?? TimeSpan.Zero;
                if (duration == TimeSpan.MaxValue) duration = TimeSpan.Zero;
                var position = timeline == null ? TimeSpan.Zero : TimelinePositionNormalizer.Normalize(
                    timeline.Position, duration, sampleKind, timeline.LastUpdatedTime, observedAt, rate);
                return new(NowPlayingState.SourceHeader(MediaPlatform.Spotify, candidate.Playback), _title, _artist, _album, position, duration,
                    candidate.Playback, _artwork, Target, rate);
            }
            catch (Exception e) when (Unavailable(e)) { return null; }
        }

        private GlobalSystemMediaTransportControlsSessionTimelineProperties? ReadTimeline()
        {
            try { return _session.GetTimelineProperties(); }
            catch (Exception e) when (Unavailable(e)) { return null; }
        }

        public async Task<bool> ToggleAsync(bool resume, CancellationToken token)
        {
            try
            {
                var info = _session.GetPlaybackInfo();
                var expected = resume ? GlobalSystemMediaTransportControlsSessionPlaybackStatus.Paused :
                    GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing;
                if (info?.PlaybackStatus != expected) return false;
                if (resume && info.Controls.IsPlayEnabled) return await ReadAsync(_session.TryPlayAsync(), token);
                if (!resume && info.Controls.IsPauseEnabled) return await ReadAsync(_session.TryPauseAsync(), token);
                return info.Controls.IsPlayPauseToggleEnabled && await ReadAsync(_session.TryTogglePlayPauseAsync(), token);
            }
            catch (Exception e) when (Unavailable(e)) { return false; }
        }

        private static async Task<byte[]?> ReadThumbnailAsync(IRandomAccessStreamReference? source, CancellationToken token)
        {
            if (source is null) return null;
            try
            {
                using var stream = await ReadAsync(source.OpenReadAsync(), token);
                if (stream.Size is 0 or > 2097152) return null;
                using var reader = new DataReader(stream.GetInputStreamAt(0));
                var size = (uint)stream.Size;
                if (await ReadAsync(reader.LoadAsync(size), token) != size) return null;
                var bytes = new byte[size];
                reader.ReadBytes(bytes);
                return bytes;
            }
            catch (Exception e) when (Unavailable(e) || e is ArgumentException) { return null; }
        }

        private void PlaybackChanged(Session sender, PlaybackInfoChangedEventArgs args)
        {
            try { Observe(); } catch (Exception e) when (Unavailable(e)) { }
            _changed();
        }
        private void MetadataChanged(Session sender, MediaPropertiesChangedEventArgs args)
        {
            Interlocked.Increment(ref _revision);
            _changed();
        }
        private void TimelineChanged(Session sender, TimelinePropertiesChangedEventArgs args) => _changed();

        public void Dispose()
        {
            try { _session.PlaybackInfoChanged -= PlaybackChanged; } catch (Exception e) when (Unavailable(e)) { }
            try { _session.MediaPropertiesChanged -= MetadataChanged; } catch (Exception e) when (Unavailable(e)) { }
            try { _session.TimelinePropertiesChanged -= TimelineChanged; } catch (Exception e) when (Unavailable(e)) { }
        }
    }
}
