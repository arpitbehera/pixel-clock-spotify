using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Animation;

namespace TerminalClockSpotify.Controls;

public sealed class MarqueeText : Decorator
{
    private const double DipsPerSecond = 24;
    private static readonly TimeSpan ReadingPause = TimeSpan.FromSeconds(2);

    public static readonly DependencyProperty TextProperty = DependencyProperty.Register(
        nameof(Text), typeof(string), typeof(MarqueeText),
        new FrameworkPropertyMetadata(string.Empty, FrameworkPropertyMetadataOptions.AffectsMeasure |
            FrameworkPropertyMetadataOptions.AffectsArrange, (sender, args) =>
            ((MarqueeText)sender)._label.Text = ((string?)args.NewValue)?.ReplaceLineEndings(" ") ?? string.Empty));

    public static readonly DependencyProperty IsScrollPausedProperty = DependencyProperty.Register(
        nameof(IsScrollPaused), typeof(bool), typeof(MarqueeText),
        new FrameworkPropertyMetadata(false, FrameworkPropertyMetadataOptions.AffectsArrange));

    private readonly TextBlock _label = new();
    private readonly TranslateTransform _offset = new();
    private string? _scrollingText;
    private double _lastViewportWidth;
    private double _lastTextWidth;

    public MarqueeText()
    {
        ClipToBounds = true;
        _label.RenderTransform = _offset;
        Child = _label;
        Loaded += (_, _) => UpdateScroll(ActualWidth);
        Unloaded += (_, _) => StopScroll();
        IsVisibleChanged += (_, _) => UpdateScroll(ActualWidth);
    }

    public string Text
    {
        get => (string)GetValue(TextProperty);
        set => SetValue(TextProperty, value);
    }

    public bool IsScrollPaused
    {
        get => (bool)GetValue(IsScrollPausedProperty);
        set => SetValue(IsScrollPausedProperty, value);
    }

    protected override Size MeasureOverride(Size availableSize)
    {
        _label.Measure(new Size(double.PositiveInfinity, availableSize.Height));
        return new Size(Math.Min(_label.DesiredSize.Width, availableSize.Width), _label.DesiredSize.Height);
    }

    protected override Size ArrangeOverride(Size finalSize)
    {
        _label.Arrange(new Rect(0, 0, _label.DesiredSize.Width, finalSize.Height));
        UpdateScroll(finalSize.Width);
        return finalSize;
    }

    private void UpdateScroll(double viewportWidth)
    {
        double textWidth = _label.DesiredSize.Width;
        double overflow = textWidth - viewportWidth;
        if (!IsLoaded || !IsVisible || IsScrollPaused || viewportWidth <= 0 || overflow <= 0)
        {
            StopScroll();
            return;
        }

        if (_scrollingText == Text && _lastViewportWidth == viewportWidth && _lastTextWidth == textWidth)
            return;

        _scrollingText = Text;
        _lastViewportWidth = viewportWidth;
        _lastTextWidth = textWidth;
        var scrollEnd = ReadingPause + TimeSpan.FromSeconds(overflow / DipsPerSecond);
        var animation = new DoubleAnimationUsingKeyFrames
        {
            Duration = new Duration(scrollEnd + ReadingPause),
            RepeatBehavior = RepeatBehavior.Forever
        };
        animation.KeyFrames.Add(new DiscreteDoubleKeyFrame(0, KeyTime.FromTimeSpan(TimeSpan.Zero)));
        animation.KeyFrames.Add(new DiscreteDoubleKeyFrame(0, KeyTime.FromTimeSpan(ReadingPause)));
        animation.KeyFrames.Add(new LinearDoubleKeyFrame(-overflow, KeyTime.FromTimeSpan(scrollEnd)));
        Timeline.SetDesiredFrameRate(animation, 30);
        _offset.BeginAnimation(TranslateTransform.XProperty, animation);
    }

    private void StopScroll()
    {
        if (_scrollingText is null)
            return;

        _offset.BeginAnimation(TranslateTransform.XProperty, null);
        _scrollingText = null;
    }
}
