using System.ComponentModel;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Windows;
using Microsoft.Win32.SafeHandles;

namespace TerminalClockSpotify;

internal static class DesktopStartup
{
    private const string DesktopLaunchArgument = "--from-desktop-shell";

    [STAThread]
    private static int Main(string[] args)
    {
        using var user = WindowsIdentity.GetCurrent();
        if (new WindowsPrincipal(user).IsInRole(WindowsBuiltInRole.Administrator))
        {
            try
            {
                if (args.Contains(DesktopLaunchArgument, StringComparer.Ordinal))
                    throw new InvalidOperationException("Explorer also started the applet with administrator privileges.");

                RelaunchFromDesktop(user.User!);
                return 0;
            }
            catch (Exception error)
            {
                MessageBox.Show(
                    "Start the applet from your ordinary Windows desktop so it can connect to your browser. " +
                    $"If “Run this program as an administrator” is enabled for the applet, turn it off.\n\n{error.Message}",
                    "Terminal Clock Spotify", MessageBoxButton.OK, MessageBoxImage.Error);
                return 1;
            }
        }

        string name = $@"Local\{typeof(DesktopStartup).Assembly.GetName().Name}.{user.User!.Value}";
        using var instance = new Mutex(false, name, out bool firstInstance);
        if (!firstInstance)
            return 0;

        App.Main();
        return Environment.ExitCode;
    }

    private static void RelaunchFromDesktop(SecurityIdentifier user)
    {
        // IShellWindows.FindWindowSW with SWC_DESKTOP and SWFO_NEEDDISPATCH returns the
        // existing interactive desktop even when the user has no File Explorer windows open.
        var shellWindowsClass = new Guid("9BA05972-F6A8-11CF-A442-00A0C90A8F39");
        dynamic windows = Activator.CreateInstance(Type.GetTypeFromCLSID(shellWindowsClass, throwOnError: true)!)!;
        object location = 0;
        object? root = null;
        const int swcDesktop = 8;
        const int swfoNeedDispatch = 1;
        dynamic? desktop = windows.FindWindowSW(ref location, ref root, swcDesktop, out int hwnd, swfoNeedDispatch);
        if (desktop is null || hwnd == 0)
            throw new InvalidOperationException("Windows Explorer has no interactive desktop in this session.");

        // An over-the-shoulder UAC prompt may have used a different administrator account.
        // Only ask the current user's shell to open this copy of the applet.
        if (!DesktopBelongsTo(hwnd, user))
            throw new InvalidOperationException("Windows Explorer belongs to a different user.");

        string executable = Environment.ProcessPath ?? throw new InvalidOperationException("Cannot locate the running executable.");
        string arguments = DesktopLaunchArgument;
        if (string.Equals(Path.GetFileName(executable), "dotnet.exe", StringComparison.OrdinalIgnoreCase))
            arguments = $"\"{Assembly.GetEntryAssembly()!.Location}\" {DesktopLaunchArgument}";

        desktop.Document.Application.ShellExecute(executable, arguments, AppContext.BaseDirectory, "open", 1);
    }

    private static bool DesktopBelongsTo(int hwnd, SecurityIdentifier user)
    {
        GetWindowThreadProcessId(hwnd, out uint processId);
        const uint processQueryLimitedInformation = 0x1000;
        using var process = OpenProcess(processQueryLimitedInformation, false, processId);
        if (process.IsInvalid || !OpenProcessToken(process, TokenAccessLevels.Query, out var token))
            throw new Win32Exception(Marshal.GetLastWin32Error());

        using (token)
        using (var owner = new WindowsIdentity(token.DangerousGetHandle()))
            return owner.User == user;
    }

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(nint window, out uint processId);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern SafeProcessHandle OpenProcess(uint access, bool inheritHandle, uint processId);

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool OpenProcessToken(SafeProcessHandle process, TokenAccessLevels access, out SafeAccessTokenHandle token);
}
