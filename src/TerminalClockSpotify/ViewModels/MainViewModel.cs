using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.CompilerServices;
using TerminalClockSpotify.Art;
using TerminalClockSpotify.Clock;
using TerminalClockSpotify.Media;

namespace TerminalClockSpotify.ViewModels;

public sealed class MainViewModel : INotifyPropertyChanged, IDisposable
{
    private readonly IMediaSessionService _mediaSessionService;
    private IReadOnlyList<string> _spotifyTokens;
    private readonly Func<TimeSpan> _elapsedTimeProvider;
    private readonly IArtworkImageProvider? _artworkImageProvider;
    private TimeSpan _reportedPosition;
    private TimeSpan _duration;
    private TimeSpan _baselineAppliedAt;
    private MediaPlaybackKind _playbackKind;
    private double _rate = 1;
    private bool _showZigZagControls;
    private bool _canPrevious, _canExplore, _canNext;
    private byte[]? _lastThumbnail;
    private double _progressTrackWidth;
    private string _clockText = ClockFormatter.Format(DateTimeOffset.Now);
    private string _header = "NOW PLAYING";
    private string _title = "NO ACTIVE SESSION";
    private string _artist = string.Empty;
    private string _album = string.Empty;
    private string _elapsedText = "0:00";
    private string _durationText = "0:00";
    private double _progressRatio;
    private double _progressPixelWidth;
    private bool _isIdle = true;
    private object? _artworkImage;
    private bool _hasArtwork;

    public MainViewModel(
        IMediaSessionService mediaSessionService,
        IReadOnlyList<string> spotifyTokens,
        Func<TimeSpan>? elapsedTimeProvider = null,
        IArtworkImageProvider? artworkImageProvider = null)
    {
        _mediaSessionService = mediaSessionService;
        _spotifyTokens = spotifyTokens;
        _elapsedTimeProvider = elapsedTimeProvider ?? (() => Stopwatch.GetElapsedTime(0));
        _artworkImageProvider = artworkImageProvider;
    }

    public event PropertyChangedEventHandler? PropertyChanged;

    public event Action? MediaChanged
    {
        add => _mediaSessionService.Changed += value;
        remove => _mediaSessionService.Changed -= value;
    }

    public MediaTarget? DisplayedTarget { get; private set; }
    public bool CanPrevious => _canPrevious;
    public bool CanExplore => _canExplore;
    public bool CanNext => _canNext;
    public bool ShowZigZagControls => _showZigZagControls;
    public void UpdateSpotifyTokens(IReadOnlyList<string> tokens) => _spotifyTokens = tokens;
    public void Dispose() => _mediaSessionService.Dispose();

    public string ClockText => _clockText;
    public string Header => _header;
    public string Title => _title;
    public string Artist => _artist;
    public string Album => _album;
    public string ElapsedText => _elapsedText;
    public string DurationText => _durationText;
    public double ProgressRatio => _progressRatio;
    public double ProgressPixelWidth => _progressPixelWidth;
    public bool IsIdle => _isIdle;
    public object? ArtworkImage => _artworkImage;
    public bool HasArtwork => _hasArtwork;

    public void RefreshClock(DateTimeOffset now)
    {
        Set(ref _clockText, ClockFormatter.Format(now), nameof(ClockText));
    }

    public async Task RefreshMediaAsync(CancellationToken cancellationToken)
    {
        var state = await _mediaSessionService.GetNowPlayingAsync(_spotifyTokens, cancellationToken);
        cancellationToken.ThrowIfCancellationRequested();
        var active = state.PlaybackKind is MediaPlaybackKind.Playing or MediaPlaybackKind.Paused;
        DisplayedTarget = active ? state.Target : null;
        Set(ref _showZigZagControls, DisplayedTarget?.Platform == MediaPlatform.ZigZag, nameof(ShowZigZagControls));
        Set(ref _canPrevious, ShowZigZagControls && state.CanPrevious, nameof(CanPrevious));
        Set(ref _canExplore, ShowZigZagControls && state.CanRandom, nameof(CanExplore));
        Set(ref _canNext, ShowZigZagControls && state.CanNext, nameof(CanNext));
        Set(ref _header, state.Header, nameof(Header));
        Set(ref _title, state.Title, nameof(Title));
        Set(ref _artist, state.Artist, nameof(Artist));
        Set(ref _album, state.Album, nameof(Album));
        Set(ref _durationText, active && state.Duration <= TimeSpan.Zero
            ? "--:--" : ProgressFormatter.Format(state.Duration), nameof(DurationText));
        Set(ref _isIdle, state.PlaybackKind is MediaPlaybackKind.Stopped or MediaPlaybackKind.Unknown, nameof(IsIdle));
        if (!ReferenceEquals(_lastThumbnail, state.ThumbnailBytes))
        {
            _lastThumbnail = state.ThumbnailBytes;
            var artworkImage = _artworkImageProvider?.GetArtworkImage(state.ThumbnailBytes);
            Set(ref _artworkImage, artworkImage, nameof(ArtworkImage));
            Set(ref _hasArtwork, artworkImage is not null, nameof(HasArtwork));
        }

        _reportedPosition = state.Position;
        _duration = state.Duration;
        _playbackKind = state.PlaybackKind;
        _rate = state.Rate;
        _baselineAppliedAt = _elapsedTimeProvider();
        RefreshProgress();
    }

    public Task<bool> TogglePlayPauseAsync(CancellationToken cancellationToken) =>
        ControlAsync(MediaAction.Toggle, cancellationToken);

    public Task<bool> ControlAsync(MediaAction action, CancellationToken cancellationToken)
    {
        var target = DisplayedTarget;
        if (target == null || (action == MediaAction.Previous && !CanPrevious) ||
            (action == MediaAction.Random && !CanExplore) || (action == MediaAction.Next && !CanNext))
            return Task.FromResult(false);

        if (action == MediaAction.Toggle && _playbackKind == MediaPlaybackKind.Paused)
            action = MediaAction.Resume;
        return _mediaSessionService.ControlAsync(target, action, cancellationToken);
    }

    public void RefreshProgress()
    {
        var position = _reportedPosition;
        if (_playbackKind == MediaPlaybackKind.Playing)
            position += (_elapsedTimeProvider() - _baselineAppliedAt) * _rate;

        if (_duration > TimeSpan.Zero)
            position = TimeSpan.FromTicks(Math.Clamp(position.Ticks, 0, _duration.Ticks));

        var unknownPosition = _playbackKind is (MediaPlaybackKind.Playing or MediaPlaybackKind.Paused) && _duration <= TimeSpan.Zero && _reportedPosition <= TimeSpan.Zero;
        Set(ref _elapsedText, unknownPosition ? "--:--" : ProgressFormatter.Format(position), nameof(ElapsedText));
        Set(ref _progressRatio, ProgressFormatter.Ratio(position, _duration), nameof(ProgressRatio));
        SetProgressPixelWidth(_progressTrackWidth * ProgressRatio);
    }

    public void SetProgressTrackWidth(double width)
    {
        _progressTrackWidth = Math.Max(0, width);
        SetProgressPixelWidth(_progressTrackWidth * ProgressRatio);
    }

    private void SetProgressPixelWidth(double value)
    {
        if (Math.Abs(_progressPixelWidth - value) < 0.5 && !(value == 0 && _progressPixelWidth != 0))
            return;

        _progressPixelWidth = value;
        OnPropertyChanged(nameof(ProgressPixelWidth));
    }

    private void Set<T>(ref T property, T value, string propertyName)
    {
        if (EqualityComparer<T>.Default.Equals(property, value))
            return;

        property = value;
        OnPropertyChanged(propertyName);
    }

    private void OnPropertyChanged([CallerMemberName] string? propertyName = null) =>
        PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(propertyName));
}
