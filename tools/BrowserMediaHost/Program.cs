using BrowserMediaHost;
using TerminalClockSpotify.Media;

try
{
    await NativeHost.RunAsync(Console.OpenStandardInput(), Console.OpenStandardOutput(), BrowserPipeProtocol.GetPipeName());
    return 0;
}
catch (Exception error) when (error is IOException or InvalidDataException or TimeoutException or UnauthorizedAccessException)
{
    Console.Error.WriteLine($"Pixel Clock browser media connection closed: {error.Message}");
    return 1;
}
