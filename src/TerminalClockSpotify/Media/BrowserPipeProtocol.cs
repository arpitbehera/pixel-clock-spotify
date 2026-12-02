using System.Buffers.Binary;
using System.IO;
using System.Security.Principal;

namespace TerminalClockSpotify.Media;

internal static class BrowserPipeProtocol
{
    public const int MaxMessageBytes = 64 * 1024;

    public static string GetPipeName()
    {
        if (OperatingSystem.IsWindows())
        {
            using var identity = WindowsIdentity.GetCurrent();
            return $"TerminalClockSpotify.Media.{identity.User!.Value}";
        }

        return $"TerminalClockSpotify.Media.{Environment.UserName}";
    }

    // Windows native messaging uses a four-byte little-endian length (in bytes).
    // The private pipe uses the same framing so the host never needs to deserialize JSON.
    public static async Task<byte[]?> ReadAsync(Stream stream, CancellationToken token)
    {
        var header = new byte[sizeof(int)];
        var read = await stream.ReadAsync(header, token).ConfigureAwait(false);
        if (read == 0)
            return null;

        await stream.ReadExactlyAsync(header.AsMemory(read), token).ConfigureAwait(false);
        var length = BinaryPrimitives.ReadInt32LittleEndian(header);
        if (length is <= 0 or > MaxMessageBytes)
            throw new InvalidDataException("Invalid native message length.");

        var payload = new byte[length];
        await stream.ReadExactlyAsync(payload, token).ConfigureAwait(false);
        return payload;
    }

    public static async Task WriteAsync(Stream stream, byte[] payload, CancellationToken token)
    {
        if (payload.Length is <= 0 or > MaxMessageBytes)
            throw new InvalidDataException("Invalid native message length.");

        var header = new byte[sizeof(int)];
        BinaryPrimitives.WriteInt32LittleEndian(header, payload.Length);
        await stream.WriteAsync(header, token).ConfigureAwait(false);
        await stream.WriteAsync(payload, token).ConfigureAwait(false);
        await stream.FlushAsync(token).ConfigureAwait(false);
    }
}
