namespace TerminalClockSpotify.Media;

public static class TimelinePositionNormalizer
{
    public static TimeSpan Normalize(TimeSpan reportedPosition, TimeSpan duration, MediaPlaybackKind playbackKind,
        DateTimeOffset timelineLastUpdatedAt, DateTimeOffset observedAt, double rate = 1)
    {
        if (duration <= TimeSpan.Zero && reportedPosition <= TimeSpan.Zero) return TimeSpan.Zero;
        var advance = playbackKind == MediaPlaybackKind.Playing && timelineLastUpdatedAt >= DateTimeOffset.UnixEpoch && observedAt > timelineLastUpdatedAt
            ? (observedAt - timelineLastUpdatedAt).TotalSeconds * rate : 0;
        var limit = duration > TimeSpan.Zero ? duration : TimeSpan.MaxValue;
        var seconds = Math.Max(0, reportedPosition.TotalSeconds + advance);
        return seconds >= limit.TotalSeconds ? limit : TimeSpan.FromSeconds(seconds);
    }
}
