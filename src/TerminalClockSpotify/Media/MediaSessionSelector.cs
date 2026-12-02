namespace TerminalClockSpotify.Media;

public static class MediaSessionSelector
{
    // In a tie retain the first candidate. Providers enumerate persistent sessions in insertion order.
    public static MediaCandidate? Prefer(MediaCandidate? playing, MediaCandidate candidate)
    {
        if (playing?.Playback != MediaPlaybackKind.Playing)
            playing = null;
        if (candidate.Playback != MediaPlaybackKind.Playing)
            return playing;

        if (playing is null || candidate.Target.Platform < playing.Target.Platform ||
            (candidate.Target.Platform == playing.Target.Platform && candidate.ActivatedAt > playing.ActivatedAt))
            return candidate;

        return playing;
    }
}
