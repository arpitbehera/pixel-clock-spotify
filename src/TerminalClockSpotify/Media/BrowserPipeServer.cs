using System.Collections.Concurrent;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Text;

namespace TerminalClockSpotify.Media;

public sealed class BrowserPipeServer : IDisposable
{
    private const int MaxConnections = 16;
    private static readonly UTF8Encoding Utf8 = new(false, true);
    private readonly ConcurrentDictionary<string, Connection> _connections = new();
    private readonly object _gate = new();
    private readonly string _pipeName;
    private CancellationTokenSource? _stop;
    private bool _disposed;

    public BrowserPipeServer() : this(BrowserPipeProtocol.GetPipeName()) { }

    public BrowserPipeServer(string pipeName) => _pipeName = pipeName;

    public event Action<string, string>? MessageReceived;
    public event Action<string>? Disconnected;

    public void Start()
    {
        lock (_gate)
        {
            ObjectDisposedException.ThrowIf(_disposed, this);
            if (_stop != null)
                return;

            var stop = new CancellationTokenSource();
            _stop = stop;
            _ = Task.Run(() => ListenAsync(stop));
        }
    }

    public async Task<bool> SendAsync(string connectionId, string json, CancellationToken token)
    {
        if (!_connections.TryGetValue(connectionId, out var connection) ||
            json.Length is 0 or > BrowserPipeProtocol.MaxMessageBytes ||
            Utf8.GetByteCount(json) > BrowserPipeProtocol.MaxMessageBytes)
            return false;

        await connection.Writer.WaitAsync(token).ConfigureAwait(false);
        try
        {
            await BrowserPipeProtocol.WriteAsync(connection.Pipe, Utf8.GetBytes(json), token).ConfigureAwait(false);
            return true;
        }
        catch (OperationCanceledException)
        {
            // A cancelled write may have emitted part of a frame. Never reuse this pipe.
            connection.Pipe.Dispose();
            throw;
        }
        catch (Exception error) when (error is IOException or InvalidOperationException)
        {
            connection.Pipe.Dispose();
            return false;
        }
        finally
        {
            connection.Writer.Release();
        }
    }

    private async Task ListenAsync(CancellationTokenSource stop)
    {
        var sessions = new List<Task>();
        var token = stop.Token;
        try
        {
            while (!token.IsCancellationRequested)
            {
                if (sessions.Count == MaxConnections)
                    await Task.WhenAny(sessions).ConfigureAwait(false);
                sessions.RemoveAll(task => task.IsCompleted);
                token.ThrowIfCancellationRequested();

                NamedPipeServerStream? pipe = null;
                try
                {
                    pipe = new NamedPipeServerStream(_pipeName, PipeDirection.InOut, MaxConnections,
                        PipeTransmissionMode.Byte, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
                    await pipe.WaitForConnectionAsync(token).ConfigureAwait(false);
                    sessions.Add(ReadConnectionAsync(pipe, token));
                    pipe = null; // The connection reader owns the connected instance.
                }
                catch (Exception error) when (error is IOException or UnauthorizedAccessException)
                {
                    // A previous app instance can still be releasing this name during restart.
                    Debug.WriteLine(error.Message);
                    await Task.Delay(TimeSpan.FromSeconds(1), token).ConfigureAwait(false);
                }
                finally
                {
                    pipe?.Dispose();
                }
            }
        }
        catch (OperationCanceledException) when (token.IsCancellationRequested) { }
        finally
        {
            await Task.WhenAll(sessions).ConfigureAwait(false);
            lock (_gate)
            {
                stop.Dispose();
                _stop = null;
            }
        }
    }

    private async Task ReadConnectionAsync(NamedPipeServerStream pipe, CancellationToken token)
    {
        var id = Guid.NewGuid().ToString("N");
        _connections[id] = new Connection(pipe);
        try
        {
            while (await BrowserPipeProtocol.ReadAsync(pipe, token).ConfigureAwait(false) is { } frame)
                MessageReceived?.Invoke(id, Utf8.GetString(frame));
        }
        catch (Exception error) when (error is IOException or InvalidDataException or DecoderFallbackException or
                                            OperationCanceledException or ObjectDisposedException)
        {
            Debug.WriteLine(error.Message);
        }
        finally
        {
            _connections.TryRemove(id, out _);
            pipe.Dispose();
            Disconnected?.Invoke(id);
        }
    }

    public void Dispose()
    {
        lock (_gate)
        {
            _disposed = true;
            _stop?.Cancel();
        }
    }

    private sealed class Connection(NamedPipeServerStream pipe)
    {
        public NamedPipeServerStream Pipe { get; } = pipe;
        public SemaphoreSlim Writer { get; } = new(1, 1);
    }
}
