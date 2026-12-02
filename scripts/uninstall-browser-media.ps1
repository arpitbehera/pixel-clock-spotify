param([switch]$RemoveAppFiles)

$ErrorActionPreference = 'Stop'
$browserDir = Join-Path $env:LOCALAPPDATA 'TerminalClockSpotify\browser'
$hostDir = Join-Path $browserDir 'host'
$hostName = 'org.pixelclock.media'
$keys = @{
  chrome = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$hostName"
  firefox = "HKCU:\Software\Mozilla\NativeMessagingHosts\$hostName"
}
foreach ($browser in $keys.Keys) {
  $key = $keys[$browser]
  if (Test-Path -LiteralPath $key) {
    $registeredManifest = (Get-Item -LiteralPath $key).GetValue('')
    if ($registeredManifest -eq (Join-Path $hostDir "$browser.json")) {
      Remove-Item -LiteralPath $key -Force
      Write-Host "Removed $browser native host registration."
    }
  }
}
if ($RemoveAppFiles -and (Test-Path -LiteralPath $browserDir)) {
  Remove-Item -LiteralPath $browserDir -Recurse -Force
  Write-Host "Removed browser helper files at $browserDir"
}
