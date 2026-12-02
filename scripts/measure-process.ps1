[CmdletBinding()]
param(
    [Parameter(Mandatory)][int]$ProcessId,
    [Parameter(Mandatory)][string]$OutputDirectory,
    [ValidateRange(10, 86400)][int]$Seconds = 60,
    [ValidateRange(1, 60)][int]$IntervalSeconds = 5,
    [ValidateRange(0, 300)][int]$WarmupSeconds = 15,
    [switch]$SkipManagedHeap
)
$ErrorActionPreference = 'Stop'
$IntervalSeconds = [Math]::Min($IntervalSeconds, $Seconds)
$process = Get-Process -Id $ProcessId
New-Item -ItemType Directory -Path $OutputDirectory -Force | Out-Null
$counterPath = Join-Path $OutputDirectory 'heap.csv'
$samplePath = Join-Path $OutputDirectory 'process.csv'
if ((Test-Path $samplePath) -or ((-not $SkipManagedHeap) -and (Test-Path $counterPath))) {
    throw 'Choose a fresh output directory for each measurement.'
}
$counter = $null
try {
    if (-not $SkipManagedHeap) {
        $tool = (Get-Command dotnet-counters -CommandType Application | Select-Object -First 1).Source
        $duration = [TimeSpan]::FromSeconds($Seconds + $WarmupSeconds).ToString('dd\:hh\:mm\:ss')
        $counter = Start-Process $tool -ArgumentList @(
            'collect', '-p', $ProcessId, '--counters', 'EventCounters\System.Runtime[gc-heap-size]',
            '--refresh-interval', $IntervalSeconds, '--duration', $duration, '--format', 'csv',
            '-o', ('"{0}"' -f $counterPath)
        ) -PassThru -WindowStyle Hidden -RedirectStandardOutput (Join-Path $OutputDirectory 'counters.out') -RedirectStandardError (Join-Path $OutputDirectory 'counters.err')
        # Windows PowerShell 5.1 needs the handle retained to report ExitCode after exit.
        $null = $counter.Handle
    }

    Start-Sleep -Seconds $WarmupSeconds
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $process.Refresh()
    $previousCpu = $process.TotalProcessorTime.TotalSeconds
    $previousTime = $clock.Elapsed.TotalSeconds
    $cores = [Environment]::ProcessorCount
    $sampleCount = [Math]::Ceiling($Seconds / $IntervalSeconds)
    for ($i = 1; $i -le $sampleCount; $i++) {
        $target = [Math]::Min($Seconds, $i * $IntervalSeconds)
        $wait = $target - $clock.Elapsed.TotalSeconds
        if ($wait -gt 0) { Start-Sleep -Milliseconds ([int]($wait * 1000)) }
        $process.Refresh()
        if ($process.HasExited) { throw "Process $ProcessId exited during the measurement." }
        $time = $clock.Elapsed.TotalSeconds
        $cpu = $process.TotalProcessorTime.TotalSeconds
        $private = Get-CimInstance Win32_PerfFormattedData_PerfProc_Process -Filter "IDProcess = $ProcessId"
        [pscustomobject]@{
            Utc = [DateTimeOffset]::UtcNow.ToString('o')
            ElapsedSeconds = $time
            CpuPercent = 100 * ($cpu - $previousCpu) / (($time - $previousTime) * $cores)
            WorkingSetMiB = $process.WorkingSet64 / 1MB
            PrivateWorkingSetMiB = if ($private) { $private.WorkingSetPrivate / 1MB }
        } | Export-Csv $samplePath -NoTypeInformation -Append
        $previousTime = $time
        $previousCpu = $cpu
    }
    if ($counter) {
        if (-not $counter.WaitForExit(15000) -or $counter.ExitCode -ne 0) {
            throw "dotnet-counters failed. See $OutputDirectory."
        }
        if (-not (Test-Path $counterPath) -or -not (Import-Csv $counterPath | Select-Object -First 1)) {
            throw 'dotnet-counters produced no heap samples.'
        }
    }
} finally {
    if ($counter -and -not $counter.HasExited) { $counter.Kill() }
}
