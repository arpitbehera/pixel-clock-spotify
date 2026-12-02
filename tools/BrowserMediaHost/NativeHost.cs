using System.IO.Pipes;
using TerminalClockSpotify.Media;

namespace BrowserMediaHost;

public static class NativeHost
{
    public static async Task RunAsync(Stream browserInput, Stream browserOutput, string pipeName)
    {
        using var pipe = new NamedPipeClientStream(".", pipeName, PipeDirection.InOut,
            PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
        await pipe.ConnectAsync(1000).ConfigureAwait(false);
        using var stop = new CancellationTokenSource();
        // OS standard input can block a worker even after cancellation. Exit as soon as either
        // side closes: the browser owns this process and starts a new one on reconnect.
        var token = stop.Token;
        var fromBrowser = Task.Run(() => RelayAsync(browserInput, pipe, token));
        var toBrowser = Task.Run(() => RelayAsync(pipe, browserOutput, token));
        try
        {
            var completed = await Task.WhenAny(fromBrowser, toBrowser).ConfigureAwait(false);
            await completed.ConfigureAwait(false);
        }
        finally
        {
            stop.Cancel();
        }
    }

    private static async Task RelayAsync(Stream source, Stream destination, CancellationToken token)
    {
        while (await BrowserPipeProtocol.ReadAsync(source, token).ConfigureAwait(false) is { } frame)
            await BrowserPipeProtocol.WriteAsync(destination, frame, token).ConfigureAwait(false);
    }
}
