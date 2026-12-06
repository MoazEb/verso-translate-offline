# Static file server for gui\index.html - Windows has no other way to serve a folder on
# loopback offline (no IIS, no python assumed). PowerShell 5.1 and pwsh 7 both work.
#   powershell -NoProfile -ExecutionPolicy Bypass -File gui\serve.ps1 [-Port 8765] [-NoBrowser]
# Why a server at all: Ollama refuses Origin `null` (file:// pages) with 403, but allows
# any http://127.0.0.1:<port> page, so this needs no Ollama configuration change.
# It also runs Piper (tts\windows\piper.exe, optional) on POST /tts so that
# read-aloud is intelligible offline; GET /tts/info lists the installed voices.
#requires -version 5.1
param(
    [int] $Port = 8765,
    [switch] $NoBrowser
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path $PSScriptRoot).Path
$ttsRoot = Join-Path $root 'tts'
if (-not (Test-Path $ttsRoot)) { $ttsRoot = Join-Path (Split-Path $root -Parent) 'tts' }
$piperExe = Join-Path $ttsRoot 'windows\piper.exe'
$espeakData = Join-Path $ttsRoot 'windows\espeak-ng-data'
$voicesDir = Join-Path $ttsRoot 'voices'
$voices = @{
    'us' = @{ file = 'en_US-lessac-medium.onnx'; label = 'US - lessac (female)';   lang = 'en' }
    'gb' = @{ file = 'en_GB-alan-low.onnx';      label = 'UK - alan (male)';       lang = 'en' }
}

function Send-Json($ctx, $code, $obj) {
    $json = $obj | ConvertTo-Json -Compress -Depth 4
    $bytes = [Text.Encoding]::UTF8.GetBytes($json)
    $ctx.Response.StatusCode = $code
    $ctx.Response.ContentType = 'application/json; charset=utf-8'
    try { $ctx.Response.AddHeader('Cache-Control', 'no-store') } catch { }
    $ctx.Response.ContentLength64 = $bytes.Length
    $ctx.Response.OutputStream.Write($bytes, 0, $bytes.Length)
    $ctx.Response.Close()
}

function Read-Body($ctx) {
    $len = [int]$ctx.Request.ContentLength64
    if ($len -le 0 -or $len -gt 65536) { throw 'bad body' }
    $buf = New-Object byte[] $len
    $read = 0
    while ($read -lt $len) {
        $n = $ctx.Request.InputStream.Read($buf, $read, $len - $read)
        if ($n -le 0) { break }
        $read += $n
    }
    return ([Text.Encoding]::UTF8.GetString($buf, 0, $read) | ConvertFrom-Json)
}

$listener = New-Object System.Net.HttpListener
$prefix = "http://127.0.0.1:$Port/"
try {
    $listener.Prefixes.Add($prefix)
    $listener.Start()
} catch {
    Write-Host "[!] nothing listening on $prefix - port busy? try: -Port 8778"
    Write-Host "    ($($_.Exception.Message))"
    exit 1
}

$url = "http://127.0.0.1:$Port/index.html"
Write-Host "Translation GUI: $url   (Ctrl+C stops this server)"
if (Test-Path $piperExe) { Write-Host "Read aloud: piper.exe ($((@($voices.Keys | Sort-Object)) -join ', '))" }
else { Write-Host 'Read aloud: tts not found, the page falls back to the browser voice' }
if (-not $NoBrowser) { Start-Process $url }

$types = @{
    '.html' = 'text/html; charset=utf-8'
    '.htm'  = 'text/html; charset=utf-8'
    '.js'   = 'text/javascript; charset=utf-8'
    '.css'  = 'text/css; charset=utf-8'
    '.json' = 'application/json; charset=utf-8'
    '.png'  = 'image/png'
    '.jpg'  = 'image/jpeg'
    '.jpeg' = 'image/jpeg'
    '.gif'  = 'image/gif'
    '.webp' = 'image/webp'
    '.svg'  = 'image/svg+xml'
    '.ico'  = 'image/x-icon'
    '.txt'  = 'text/plain; charset=utf-8'
}
$sep = [IO.Path]::DirectorySeparatorChar

try {
    while ($listener.IsListening) {
        $ctx = $listener.GetContext()
        $path = $ctx.Request.Url.AbsolutePath

        if ($ctx.Request.HttpMethod -eq 'GET' -and $path -eq '/tts/info') {
            $list = @()
            foreach ($k in @($voices.Keys | Sort-Object)) {
                $m = Join-Path $voicesDir $voices[$k].file
                if ((Test-Path $m) -and (Test-Path ($m + '.json'))) {
                    $list += [pscustomobject]@{ id = $k; label = $voices[$k].label; lang = $voices[$k].lang }
                }
            }
            $ok = (Test-Path $piperExe) -and ($list.Count -gt 0)
            Send-Json $ctx 200 ([pscustomobject]@{ ok = $ok; engine = 'piper'; voices = $list })
            continue
        }

        if ($ctx.Request.HttpMethod -eq 'POST' -and $path -eq '/tts') {
            $tmp = $null
            try {
                $body = Read-Body $ctx
                $text = ([string]$body.text) -replace '\s+', ' '
                $text = $text.Trim()
                if ($text.Length -gt 800) { $text = $text.Substring(0, 800) }
                if (-not $text) { throw 'empty text' }
                $voice = [string]$body.voice
                if (-not $voices.ContainsKey($voice)) { $voice = 'us' }
                $rate = 1.0
                try { $rate = [double]$body.rate } catch { }
                if ($rate -lt 0.6 -or $rate -gt 1.4) { $rate = 1.0 }
                if (-not (Test-Path $piperExe)) { throw 'piper.exe missing' }
                $model = Join-Path $voicesDir $voices[$voice].file
                if (-not (Test-Path $model)) { throw 'voice model missing' }
                $tmp = [IO.Path]::GetTempFileName() + '.wav'
                $ls = (1.0 / $rate).ToString([Globalization.CultureInfo]::InvariantCulture)
                $psi = New-Object System.Diagnostics.ProcessStartInfo
                $psi.FileName = $piperExe
                $psi.Arguments = '--model "' + $model + '" --output_file "' + $tmp + '" --length_scale ' + $ls + ' --sentence_silence 0.12 --espeak_data "' + $espeakData + '" --quiet'
                $psi.UseShellExecute = $false
                $psi.RedirectStandardInput = $true
                $psi.RedirectStandardError = $true
                $psi.StandardInputEncoding = [Text.Encoding]::UTF8
                $proc = [Diagnostics.Process]::Start($psi)
                $proc.StandardInput.Write($text)
                $proc.StandardInput.Close()
                if (-not $proc.WaitForExit(60000)) { $proc.Kill(); throw 'piper timed out' }
                if ($proc.ExitCode -ne 0) {
                    $err = $proc.StandardError.ReadToEnd()
                    throw ('piper: ' + $err)
                }
                $wav = [IO.File]::ReadAllBytes($tmp)
                if ($wav.Length -lt 100) { throw 'no audio' }
                $ctx.Response.StatusCode = 200
                $ctx.Response.ContentType = 'audio/wav'
                try { $ctx.Response.AddHeader('Cache-Control', 'no-store') } catch { }
                $ctx.Response.ContentLength64 = $wav.Length
                $ctx.Response.OutputStream.Write($wav, 0, $wav.Length)
                $ctx.Response.Close()
            } catch {
                Send-Json $ctx 503 ([pscustomobject]@{ ok = $false; error = ([string]$_.Exception.Message) })
            } finally {
                if ($tmp -and (Test-Path $tmp)) { Remove-Item $tmp -Force -ErrorAction SilentlyContinue }
            }
            continue
        }

        $raw = [Uri]::UnescapeDataString($path).TrimStart('/')
        if (-not $raw) { $raw = 'index.html' }
        $raw = [System.Uri]::UnescapeDataString($raw)
        if ($raw.EndsWith('/')) { $raw = $raw + 'index.html' }
        $guess = Join-Path $root ($raw.Replace('/', $sep))
        $item = Get-Item -LiteralPath $guess -ErrorAction SilentlyContinue
        $ok = $false
        if ($item -and (-not $item.PSIsContainer)) {
            $full = $item.FullName
            if ($full.StartsWith($root + $sep, 'OrdinalIgnoreCase')) { $ok = $true }
        }
        $body = $null
        if ($ok) {
            $ctx.Response.StatusCode = 200
            $ext = [IO.Path]::GetExtension($item.FullName).ToLowerInvariant()
            if ($types.ContainsKey($ext)) { $ctx.Response.ContentType = $types[$ext] }
            else { $ctx.Response.ContentType = 'application/octet-stream' }
            $body = [IO.File]::ReadAllBytes($item.FullName)
        } else {
            $ctx.Response.StatusCode = 404
            $ctx.Response.ContentType = 'text/plain; charset=utf-8'
            $body = [Text.Encoding]::UTF8.GetBytes("not found: $raw`n")
        }
        # never let the browser keep app.js / app.css: after the package is copied over
        # from a USB stick a plain reload must show the new files, not the old cache.
        try { $ctx.Response.AddHeader('Cache-Control', 'no-store, must-revalidate') } catch { }
        $ctx.Response.ContentLength64 = $body.Length
        $ctx.Response.OutputStream.Write($body, 0, $body.Length)
        $ctx.Response.Close()
    }
} finally {
    $listener.Stop()
    $listener.Close()
}
