using System.IO;
using System.Net.Http;

namespace TerminalClockSpotify.Art;

// Only the displayed browser session can initiate a download. One entry also caches failures.
public sealed class BrowserArtwork : IDisposable
{
    private const int MaxBytes = 2 * 1024 * 1024;
    private readonly HttpClient _client;
    private readonly object _gate = new();
    private string _url = "";
    private byte[]? _bytes;
    private CancellationTokenSource? _pending;
    private long _retryAfter;
    private bool _disposed;

    public BrowserArtwork(HttpMessageHandler? handler = null)
    {
        _client = new HttpClient(handler ?? new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false })
            { Timeout = TimeSpan.FromSeconds(6) };
        _client.DefaultRequestHeaders.Accept.ParseAdd("image/jpeg, image/png, image/gif;q=0.8, image/*;q=0.2");
    }

    public event Action? Changed;

    public byte[]? Select(string url)
    {
        lock (_gate)
        {
            if (_disposed) return null;
            if (_url == url && (_pending != null || _retryAfter > Environment.TickCount64 || _bytes != null || url.Length == 0))
                return _bytes;

            _pending?.Cancel();
            _pending = null;
            _url = url;
            _bytes = null;
            _retryAfter = long.MaxValue;
            if (Uri.TryCreate(url, UriKind.Absolute, out var uri) && IsAllowed(uri))
            {
                var pending = new CancellationTokenSource(TimeSpan.FromSeconds(8));
                _pending = pending;
                _ = LoadAsync(uri, pending);
            }
            return _bytes;
        }
    }

    public static bool IsAllowed(Uri uri)
    {
        if (uri.Scheme != Uri.UriSchemeHttps || !uri.IsDefaultPort || uri.UserInfo.Length != 0) return false;
        var host = uri.IdnHost;
        return host is "i.ytimg.com" or "i9.ytimg.com" or "yt3.ggpht.com" or "yt3.googleusercontent.com"
            or "i.scdn.co" or "images.zig-zag.fm" or "i.discogs.com" or "d1r9gh4jo8puhd.cloudfront.net"
            or "d79e46apek3bq.cloudfront.net" || host.EndsWith(".sndcdn.com", StringComparison.Ordinal)
            || host.EndsWith(".googleusercontent.com", StringComparison.Ordinal)
            || host.EndsWith(".spotifycdn.com", StringComparison.Ordinal);
    }

    private async Task LoadAsync(Uri uri, CancellationTokenSource pending)
    {
        byte[]? bytes = null;
        try
        {
            using var response = await _client.GetAsync(uri, HttpCompletionOption.ResponseHeadersRead, pending.Token).ConfigureAwait(false);
            if (response.IsSuccessStatusCode && response.Content.Headers.ContentLength is not > MaxBytes)
            {
                using var input = await response.Content.ReadAsStreamAsync(pending.Token).ConfigureAwait(false);
                using var output = new MemoryStream();
                var buffer = new byte[8192];
                int count;
                while ((count = await input.ReadAsync(buffer, pending.Token).ConfigureAwait(false)) > 0)
                {
                    if (output.Length + count > MaxBytes) return;
                    output.Write(buffer, 0, count);
                }
                if (output.Length > 0) bytes = output.ToArray();
            }
        }
        catch (Exception e) when (e is HttpRequestException or IOException or OperationCanceledException or ObjectDisposedException) { }
        finally
        {
            bool current;
            lock (_gate)
            {
                current = !_disposed && _pending == pending;
                if (current)
                {
                    _pending = null;
                    _bytes = bytes;
                    _retryAfter = Environment.TickCount64 + 300_000;
                }
                pending.Dispose();
            }
            if (current) Changed?.Invoke();
        }
    }

    public void Dispose()
    {
        lock (_gate)
        {
            _disposed = true;
            _pending?.Cancel();
            _pending = null;
            _bytes = null;
        }
        _client.Dispose();
    }
}
