namespace TerminalClockSpotify.Media;

public static class MediaSessionSelector
{
    // A pause can retain the displayed target. A playing target always takes precedence.
    // Ties among playing candidates retain the provider's stable enumeration order.
    public static MediaCandidate? Prefer(MediaCandidate? current, MediaCandidate candidate, MediaTarget? displayed = null)
    {
        if (current?.Playback != MediaPlaybackKind.Playing &&
            !(current?.Playback == MediaPlaybackKind.Paused && current.Target == displayed))
            current = null;

        if (candidate.Playback != MediaPlaybackKind.Playing)
            return current ?? (candidate.Playback == MediaPlaybackKind.Paused && candidate.Target == displayed ? candidate : null);

        if (current?.Playback != MediaPlaybackKind.Playing || candidate.Target.Platform < current.Target.Platform ||
            (candidate.Target.Platform == current.Target.Platform && candidate.ActivatedAt > current.ActivatedAt))
            return candidate;

        return current;
    }
}
