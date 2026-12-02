$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
$browserDir = Join-Path $env:LOCALAPPDATA 'TerminalClockSpotify\browser'
$hostDir = Join-Path $browserDir 'host'
$hostProject = Join-Path $repoRoot 'tools\BrowserMediaHost\BrowserMediaHost.csproj'
# Native AOT reduces startup time and working set for each connected profile.
# The applet and ordinary solution builds can use the standard .NET SDK alone.
$nativePublished = $false
$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
if ([Runtime.InteropServices.RuntimeInformation]::OSArchitecture -eq 'X64' -and (Test-Path -LiteralPath $vswhere -PathType Leaf)) {
  $toolchain = & $vswhere -latest -products '*' -version '[17.0,)' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
  if ($toolchain) {
    $scratch = Join-Path ([IO.Path]::GetTempPath()) ("pixel-clock-host-" + [Guid]::NewGuid().ToString('N'))
    try {
      $nativeDir = Join-Path $scratch 'publish'
      dotnet publish $hostProject -c Release -r win-x64 -p:PublishAot=true --artifacts-path $scratch -o $nativeDir
      if ($LASTEXITCODE -ne 0) { throw 'Native AOT publish failed.' }
      New-Item -ItemType Directory -Path $hostDir -Force | Out-Null
      Copy-Item -LiteralPath (Join-Path $nativeDir 'BrowserMediaHost.exe') -Destination $hostDir -Force
      $nativePublished = $true
      Write-Host 'Installed the Native AOT browser media host.'
    }
    catch { Write-Warning "Using the framework-dependent browser media host. $($_.Exception.Message)" }
    finally {
      if (Test-Path -LiteralPath $scratch) { Remove-Item -LiteralPath $scratch -Recurse -Force }
    }
  }
}
if (-not $nativePublished) {
  dotnet publish $hostProject -c Release -o $hostDir --self-contained false
  if ($LASTEXITCODE -ne 0) { throw 'Browser media host publish failed. Close any connected browser extensions and retry.' }
}

$hostExe = Join-Path $hostDir 'BrowserMediaHost.exe'
if (-not (Test-Path -LiteralPath $hostExe -PathType Leaf)) { throw "Missing published host: $hostExe" }
$hostName = 'org.pixelclock.media'
foreach ($browser in 'chrome', 'firefox') {
  $destination = Join-Path $browserDir $browser
  New-Item -ItemType Directory -Path $destination -Force | Out-Null
  Copy-Item -LiteralPath (Join-Path $repoRoot "browser\$browser\manifest.json") -Destination $destination -Force
  Copy-Item -Path (Join-Path $repoRoot 'browser\shared\*.js') -Destination $destination -Force

  $extension = Get-Content -LiteralPath (Join-Path $destination 'manifest.json') -Raw | ConvertFrom-Json
  $manifest = [ordered]@{
    name = $hostName
    description = 'Pixel Clock browser media host'
    path = $hostExe
    type = 'stdio'
  }
  if ($browser -eq 'chrome') {
    # Chrome derives the unpacked extension ID from the first 128 bits of the public key hash (a..p).
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $hash = $sha.ComputeHash([Convert]::FromBase64String($extension.key)) }
    finally { $sha.Dispose() }
    $hex = [BitConverter]::ToString($hash, 0, 16).Replace('-', '')
    $id = -join ($hex.ToCharArray() | ForEach-Object { [char](97 + [Convert]::ToInt32($_.ToString(), 16)) })
    $manifest.allowed_origins = @("chrome-extension://$id/")
  }
  else {
    $id = $extension.browser_specific_settings.gecko.id
    if (-not $id) { throw 'Firefox extension manifest requires a stable Gecko ID.' }
    $manifest.allowed_extensions = @($id)
  }
  $manifestPath = Join-Path $hostDir "$browser.json"
  [IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
}

# Each browser launches a host for its own connected extension/profile.
$keys = @{
  chrome = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$hostName"
  firefox = "HKCU:\Software\Mozilla\NativeMessagingHosts\$hostName"
}
foreach ($browser in $keys.Keys) {
  New-Item -Path $keys[$browser] -Force | Out-Null
  Set-Item -LiteralPath $keys[$browser] -Value (Join-Path $hostDir "$browser.json")
}
Write-Host "Chrome: open chrome://extensions, enable Developer mode and Load unpacked from $browserDir\chrome"
Write-Host "Firefox: open about:debugging#/runtime/this-firefox and Load Temporary Add-on from $browserDir\firefox\manifest.json (repeat after browser restart)"
