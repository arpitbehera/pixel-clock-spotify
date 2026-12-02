using System.Buffers.Binary;
using System.IO.Pipes;
using System.Text;
using System.Threading.Channels;
using BrowserMediaHost;
using TerminalClockSpotify.Media;

namespace TerminalClockSpotify.Tests;

public sealed class BrowserTransportTests
{
    [Fact]
    public async Task ProfilesCanExchangeFramesIndependentlyAndReconnectAfterAppRestart()
    {
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(12));
        var token = timeout.Token;
        var appPipe = UniqueName();
        var messages = Channel.CreateUnbounded<(string Id, string Json)>();
        var closed = Channel.CreateUnbounded<string>();
        using var server = StartServer(appPipe, messages, closed);
        using var first = await TestBrowser.OpenAsync(appPipe, token);
        using var second = await TestBrowser.OpenAsync(appPipe, token);
        const string firstSnapshot = "{\"title\":\"音楽🎵\"}";
        await first.SendAsync(firstSnapshot, token);
        var firstMessage = await messages.Reader.ReadAsync(token);
        Assert.Equal(firstSnapshot, firstMessage.Json);
        await second.SendAsync("{}", token);
        var secondMessage = await messages.Reader.ReadAsync(token);
        Assert.NotEqual(firstMessage.Id, secondMessage.Id);

        const string command = "{\"type\":\"command\"}";
        Assert.True(await server.SendAsync(secondMessage.Id, command, token));
        Assert.Equal(command, await second.ReceiveAsync(token));
        Assert.False(await server.SendAsync(firstMessage.Id, new string('é', 32769), token));

        first.Dispose(); // Browser closes the native port.
        await first.Host.WaitAsync(token);
        Assert.Equal(firstMessage.Id, await closed.Reader.ReadAsync(token));
        Assert.False(await server.SendAsync(firstMessage.Id, command, token));
        server.Dispose(); // App exits while the other browser is idle on stdin.
        await second.Host.WaitAsync(token);
        Assert.Equal(secondMessage.Id, await closed.Reader.ReadAsync(token));

        using var restarted = StartServer(appPipe, messages, closed);
        using var reconnected = await TestBrowser.OpenAsync(appPipe, token);
        await reconnected.SendAsync(firstSnapshot, token);
        var afterRestart = await messages.Reader.ReadAsync(token);
        Assert.Equal(firstSnapshot, afterRestart.Json);
        Assert.NotEqual(firstMessage.Id, afterRestart.Id);
    }

    [Fact]
    public async Task SimultaneousCommandsStayFramedAndAllowTheExactByteLimit()
    {
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(8));
        var token = timeout.Token;
        var appPipe = UniqueName();
        var messages = Channel.CreateUnbounded<(string Id, string Json)>();
        using var server = StartServer(appPipe, messages, Channel.CreateUnbounded<string>());
        using var browser = await TestBrowser.OpenAsync(appPipe, token);
        await browser.SendAsync("{}", token);
        var (id, _) = await messages.Reader.ReadAsync(token);
        // Two-byte characters and the JSON quotes make exactly 65,536 bytes.
        var largest = "\"" + new string('é', 32767) + "\"";
        string[] commands = [largest, "{}", "{\"command\":2}"];
        var sent = Task.WhenAll(commands.Select(command => server.SendAsync(id, command, token)));
        var received = new List<string>();
        foreach (var _ in commands)
            received.Add(await browser.ReceiveAsync(token));
        Assert.All(await sent, Assert.True);
        Assert.Equal(commands.Order(), received.Order());
    }

    [Theory]
    [InlineData(0)]
    [InlineData(-1)]
    [InlineData(65537)]
    public async Task HostRejectsInvalidLengthBeforeReadingPayload(int length)
    {
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(8));
        var appPipe = UniqueName();
        using var server = new BrowserPipeServer(appPipe);
        var closed = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        server.Disconnected += _ => closed.TrySetResult();
        server.Start();
        using var browser = await TestBrowser.OpenAsync(appPipe, timeout.Token);
        await browser.Port.WriteAsync(BitConverter.GetBytes(length), timeout.Token);
        await Assert.ThrowsAsync<InvalidDataException>(() => browser.Host.WaitAsync(timeout.Token));
        await closed.Task.WaitAsync(timeout.Token);
    }

    [Fact]
    public async Task MissingAppClosesHostWithinConnectionTimeout()
    {
        var host = NativeHost.RunAsync(Stream.Null, Stream.Null, UniqueName());
        await Assert.ThrowsAsync<TimeoutException>(() => host.WaitAsync(TimeSpan.FromSeconds(8)));
        Assert.True(host.IsFaulted);
    }

    private static string UniqueName() => $"pixel-clock-test-{Guid.NewGuid():N}";

    private static BrowserPipeServer StartServer(string name, Channel<(string, string)> messages, Channel<string> closed)
    {
        var server = new BrowserPipeServer(name);
        server.MessageReceived += (id, message) => messages.Writer.TryWrite((id, message));
        server.Disconnected += id => closed.Writer.TryWrite(id);
        server.Start();
        return server;
    }

    // A private duplex pipe stands in for browser stdio without installing an extension or host.
    private sealed class TestBrowser(NamedPipeServerStream port, Task host) : IDisposable
    {
        public NamedPipeServerStream Port { get; } = port;
        public Task Host { get; } = host;

        public static async Task<TestBrowser> OpenAsync(string appPipe, CancellationToken token)
        {
            var name = UniqueName();
            var browserEnd = new NamedPipeServerStream(name, PipeDirection.InOut, 1, PipeTransmissionMode.Byte,
                PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
            var hostEnd = new NamedPipeClientStream(".", name, PipeDirection.InOut,
                PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
            var accept = browserEnd.WaitForConnectionAsync(token);
            await hostEnd.ConnectAsync(token);
            await accept;
            return new TestBrowser(browserEnd, RunHostAsync(hostEnd, appPipe));
        }

        private static async Task RunHostAsync(Stream stdio, string pipeName)
        {
            using (stdio)
                await NativeHost.RunAsync(stdio, stdio, pipeName);
        }

        public async Task SendAsync(string json, CancellationToken token)
        {
            var bytes = Encoding.UTF8.GetBytes(json);
            var header = BitConverter.GetBytes(bytes.Length);
            // Split the header to exercise short reads.
            await Port.WriteAsync(header.AsMemory(0, 2), token);
            await Port.WriteAsync(header.AsMemory(2), token);
            await Port.WriteAsync(bytes, token);
        }

        public async Task<string> ReceiveAsync(CancellationToken token)
        {
            var header = new byte[4];
            await Port.ReadExactlyAsync(header, token);
            var length = BinaryPrimitives.ReadInt32LittleEndian(header);
            Assert.InRange(length, 1, 65536);
            var bytes = new byte[length];
            await Port.ReadExactlyAsync(bytes, token);
            return Encoding.UTF8.GetString(bytes);
        }

        public void Dispose() => Port.Dispose();
    }
}
