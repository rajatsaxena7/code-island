# Streams Windows "now playing" info (GSMTC) as JSON lines on stdout.
# Reads commands on stdin: toggle | next | prev. Exits when stdin closes.
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false

Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
} | Select-Object -First 1

$asStream = [System.IO.WindowsRuntimeStreamExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsStreamForRead' -and $_.GetParameters().Count -eq 1
} | Select-Object -First 1

function Await($op, [Type]$type) {
  if ($null -eq $op) { return $null }
  $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op))
  if (-not $t.Wait(3000)) { return $null }
  $t.Result
}

$null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.IRandomAccessStreamWithContentType, Windows.Storage.Streams, ContentType = WindowsRuntime]
$mgrType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]
$propsType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties]
$streamType = [Windows.Storage.Streams.IRandomAccessStreamWithContentType]
$mgr = Await ($mgrType::RequestAsync()) $mgrType
if (-not $mgr) { exit 1 }

$reader = New-Object System.IO.StreamReader([Console]::OpenStandardInput())
$cmdTask = $reader.ReadLineAsync()

function Send($obj) { [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress)); [Console]::Out.Flush() }

function Get-Art($props) {
  try {
    if (-not $props.Thumbnail) { return '' }
    $s = Await ($props.Thumbnail.OpenReadAsync()) $streamType
    if (-not $s) { return '' }
    # Invoke via reflection: PowerShell can't bind the WinRT COM object to IInputStream directly.
    $ns = $asStream.Invoke($null, @($s))
    $ms = New-Object System.IO.MemoryStream
    $ns.CopyTo($ms); $ns.Dispose()
    $bytes = $ms.ToArray()
    if ($bytes.Length -lt 8 -or $bytes.Length -gt 3MB) { return '' }
    $type = if ($bytes[0] -eq 0x89) { 'image/png' } elseif ($bytes[0] -eq 0xFF) { 'image/jpeg' } else { 'image/png' }
    "data:$type;base64," + [Convert]::ToBase64String($bytes)
  } catch { '' }
}

$lastKey = $null; $lastArt = $null; $lastSend = [DateTime]::MinValue
while ($true) {
  if ($cmdTask.IsCompleted) {
    $cmd = $cmdTask.Result
    if ($null -eq $cmd) { break } # parent went away
    $s = $mgr.GetCurrentSession()
    if ($s) {
      switch ($cmd.Trim()) {
        'toggle' { $null = Await ($s.TryTogglePlayPauseAsync()) ([bool]) }
        'next'   { $null = Await ($s.TrySkipNextAsync()) ([bool]) }
        'prev'   { $null = Await ($s.TrySkipPreviousAsync()) ([bool]) }
      }
    }
    $cmdTask = $reader.ReadLineAsync()
    $lastKey = $null
    Start-Sleep -Milliseconds 150
  }

  $s = $mgr.GetCurrentSession()
  if (-not $s) {
    if ($lastKey -ne 'none') { Send @{ type = 'state'; has = $false }; $lastKey = 'none'; $lastArt = $null }
  } else {
    $p = Await ($s.TryGetMediaPropertiesAsync()) $propsType
    $info = $s.GetPlaybackInfo()
    $tl = $s.GetTimelineProperties()
    $o = [ordered]@{
      type   = 'state'
      has    = $true
      title  = [string]$p.Title
      artist = [string]$p.Artist
      app    = [string]$s.SourceAppUserModelId
      status = [string]$info.PlaybackStatus
      pos    = [math]::Round($tl.Position.TotalSeconds, 1)
      dur    = [math]::Round($tl.EndTime.TotalSeconds, 1)
      ts     = $tl.LastUpdatedTime.ToUnixTimeMilliseconds()
    }
    $key = "$($o.title)|$($o.artist)|$($o.app)|$($o.status)|$($o.dur)|$($o.ts)"
    $artKey = "$($o.title)|$($o.artist)"
    if ($artKey -ne $lastArt) { $lastArt = $artKey; Send @{ type = 'art'; key = $artKey; src = (Get-Art $p) } }
    if ($key -ne $lastKey -or ((Get-Date) - $lastSend).TotalSeconds -gt 5) {
      Send $o; $lastKey = $key; $lastSend = Get-Date
    }
  }
  Start-Sleep -Milliseconds 400
}
