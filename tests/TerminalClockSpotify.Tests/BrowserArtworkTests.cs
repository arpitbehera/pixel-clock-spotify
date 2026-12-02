using System.Net;
using TerminalClockSpotify.Art;

namespace TerminalClockSpotify.Tests;

public sealed class BrowserArtworkTests
{
    [Theory]
    [InlineData("https://i.ytimg.com/vi/x/mqdefault.jpg", true)]
    [InlineData("https://i1.sndcdn.com/art", true)]
    [InlineData("https://i.ytimg.com.example.com/x", false)]
    [InlineData("https://example.invalid@i.ytimg.com/x", false)]
    [InlineData("http://localhost/x", false)]
    [InlineData("https://i.scdn.co:9443/x", false)]
    public void RequestsOnlyKnownHttpsArtworkOrigins(string uri, bool allowed) =>
        Assert.Equal(allowed, BrowserArtwork.IsAllowed(new Uri(uri)));

    [Fact]
    public async Task DownloadsSelectedArtworkOnceAndCachesMissingArt()
    {
        var handler = new Handler();
        using var art = new BrowserArtwork(handler);
        var changed = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        art.Changed += () => changed.TrySetResult();
        const string url = "https://i.scdn.co/image/x";
        art.Select(url);
        await changed.Task.WaitAsync(TimeSpan.FromSeconds(3));
        Assert.Equal(new byte[] { 1, 2, 3 }, art.Select(url));
        Assert.Equal(1, handler.Calls);
        changed = new(TaskCreationOptions.RunContinuationsAsynchronously);
        art.Select("https://i.scdn.co/missing");
        await changed.Task.WaitAsync(TimeSpan.FromSeconds(3));
        Assert.Null(art.Select("https://i.scdn.co/missing"));
        Assert.Equal(2, handler.Calls);
    }

    [Fact]
    public async Task AnOldCoverCannotReplaceTheNewSelection()
    {
        var pending = new DelayedCover();
        using var art = new BrowserArtwork(pending);
        var changed = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        art.Changed += () => changed.TrySetResult();
        art.Select("https://i.scdn.co/old");
        art.Select("https://i.scdn.co/new");
        await changed.Task.WaitAsync(TimeSpan.FromSeconds(3));
        Assert.True(pending.OldRequest.IsCancellationRequested);
        Assert.Equal(new byte[] { 42 }, art.Select("https://i.scdn.co/new"));
    }

    private sealed class DelayedCover : HttpMessageHandler
    {
        public CancellationToken OldRequest;
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
        {
            if (request.RequestUri!.AbsolutePath == "/old")
            {
                OldRequest = token;
                await Task.Delay(Timeout.Infinite, token);
            }
            return new(HttpStatusCode.OK) { Content = new ByteArrayContent([42]) };
        }
    }

    private sealed class Handler : HttpMessageHandler
    {
        public int Calls;
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
        {
            Interlocked.Increment(ref Calls);
            return Task.FromResult(new HttpResponseMessage(request.RequestUri!.AbsolutePath == "/missing" ?
                HttpStatusCode.NotFound : HttpStatusCode.OK) { Content = new ByteArrayContent([1, 2, 3]) });
        }
    }
}
