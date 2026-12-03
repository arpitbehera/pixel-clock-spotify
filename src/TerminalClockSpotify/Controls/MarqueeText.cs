using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Animation;

namespace TerminalClockSpotify.Controls;

public sealed class MarqueeText : Decorator
{
    private const double DipsPerSecond = 24;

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
        if (!IsLoaded || !IsVisible || IsScrollPaused || viewportWidth <= 0 || textWidth <= viewportWidth)
        {
            StopScroll();
            return;
        }

        if (_scrollingText == Text && _lastViewportWidth == viewportWidth && _lastTextWidth == textWidth)
            return;

        _scrollingText = Text;
        _lastViewportWidth = viewportWidth;
        _lastTextWidth = textWidth;
        var animation = new DoubleAnimation
        {
            From = viewportWidth,
            To = -textWidth,
            Duration = TimeSpan.FromSeconds((viewportWidth + textWidth) / DipsPerSecond),
            // Start the first pass with the text already at the left edge.
            BeginTime = TimeSpan.FromSeconds(-viewportWidth / DipsPerSecond),
            RepeatBehavior = RepeatBehavior.Forever
        };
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
