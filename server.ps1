param([switch]$NoLaunch)

$ErrorActionPreference = "SilentlyContinue"
$AppDir = Split-Path -Parent $MyInvocation.MyCommand.Path

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$MimeTypes = @{
    ".html" = "text/html; charset=utf-8"
    ".css"  = "text/css; charset=utf-8"
    ".js"   = "application/javascript; charset=utf-8"
    ".json" = "application/json; charset=utf-8"
    ".svg"  = "image/svg+xml"
    ".png"  = "image/png"
    ".jpg"  = "image/jpeg"
    ".ico"  = "image/x-icon"
    ".mp4"  = "video/mp4"
    ".m4v"  = "video/mp4"
    ".webm" = "video/webm"
    ".mov"  = "video/quicktime"
    ".ogg"  = "video/ogg"
    ".ogv"  = "video/ogg"
}

$VideoExts = @(".mp4", ".webm", ".mov", ".mkv", ".avi", ".wmv", ".flv", ".m4v", ".gif", ".ts", ".mts", ".m2ts", ".3gp", ".ogv")
$PickedFiles = @{}

function Send-Json($res, [int]$status, $obj) {
    $json = $obj | ConvertTo-Json -Depth 6 -Compress
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
    $res.StatusCode = $status
    $res.ContentType = "application/json; charset=utf-8"
    $res.ContentLength64 = $bytes.Length
    $res.OutputStream.Write($bytes, 0, $bytes.Length)
    $res.OutputStream.Close()
}

function Get-QuickPlaces {
    $homeDir = $env:USERPROFILE
    $candidates = @(
        @{ label = "Загрузки"; path = (Join-Path $homeDir "Downloads") },
        @{ label = "Видео"; path = (Join-Path $homeDir "Videos") },
        @{ label = "Рабочий стол"; path = (Join-Path $homeDir "Desktop") },
        @{ label = "Документы"; path = (Join-Path $homeDir "Documents") },
        @{ label = "Пользователь"; path = $homeDir }
    )
    $places = @()
    foreach ($c in $candidates) {
        if (Test-Path -LiteralPath $c.path -PathType Container) {
            $places += $c
        }
    }
    $drives = @()
    foreach ($drv in [System.IO.DriveInfo]::GetDrives()) {
        if ($drv.IsReady) {
            $letter = $drv.Name.TrimEnd("\")
            $drives += @{ label = "Диск ($letter)"; path = $drv.Name }
        }
    }
    return @{ places = $places; drives = $drives }
}

function Stream-FileRange($req, $res, [string]$filePath, [string]$contentType) {
    if (-not $filePath -or -not (Test-Path -LiteralPath $filePath -PathType Leaf)) {
        $res.StatusCode = 404
        $res.OutputStream.Close()
        return
    }
    $fi = New-Object System.IO.FileInfo($filePath)
    $total = $fi.Length
    $rangeHeader = $req.Headers["Range"]
    $res.Headers.Add("Accept-Ranges", "bytes")
    $res.ContentType = $contentType

    $fs = [System.IO.File]::Open($filePath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
    try {
        if ($rangeHeader -and $rangeHeader -match "bytes=(\d+)-(\d*)") {
            [long]$start = [Math]::Min([long]$matches[1], $total - 1)
            [long]$end = if ($matches[2]) { [Math]::Min([long]$matches[2], $total - 1) } else { $total - 1 }
            [long]$len = $end - $start + 1
            $res.StatusCode = 206
            $res.Headers.Add("Content-Range", "bytes $start-$end/$total")
            $res.ContentLength64 = $len
            if ($req.HttpMethod -ne "HEAD") {
                $fs.Seek($start, [System.IO.SeekOrigin]::Begin) | Out-Null
                $buf = New-Object byte[] 65536
                [long]$rem = $len
                while ($rem -gt 0) {
                    $toRead = [int][Math]::Min($buf.Length, $rem)
                    $read = $fs.Read($buf, 0, $toRead)
                    if ($read -le 0) { break }
                    $res.OutputStream.Write($buf, 0, $read)
                    $rem -= $read
                }
            }
        } else {
            $res.StatusCode = 200
            $res.ContentLength64 = $total
            if ($req.HttpMethod -ne "HEAD") {
                $fs.CopyTo($res.OutputStream)
            }
        }
    } catch {
    } finally {
        $fs.Dispose()
        $res.OutputStream.Close()
    }
}

$tcp = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, 0)
$tcp.Start()
$port = $tcp.LocalEndpoint.Port
$tcp.Stop()

$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add("http://127.0.0.1:$port/")
$listener.Start()
$baseUrl = "http://127.0.0.1:$port/"
Write-Output "ASCII Studio listening at $baseUrl"

$browserProc = $null
if (-not $NoLaunch) {
    $browserCandidates = @(
        "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        "C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        "C:\Program Files\Google\Chrome\Application\chrome.exe",
        "C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"
    )
    $browserBin = $browserCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
    if ($browserBin) {
        $profDir = Join-Path $env:TEMP "ascii-studio-window-profile"
        $argStr = "--app=$baseUrl --window-size=1180,760 --user-data-dir=`"$profDir`" --no-first-run --no-default-browser-check"
        $browserProc = Start-Process -FilePath $browserBin -ArgumentList $argStr -PassThru
    } else {
        Start-Process $baseUrl
    }
}

while ($listener.IsListening) {
    if ($browserProc -and $browserProc.HasExited) {
        break
    }

    $ctxTask = $listener.GetContextAsync()
    while (-not $ctxTask.Wait(350)) {
        if ($browserProc -and $browserProc.HasExited) {
            break
        }
    }
    if ($browserProc -and $browserProc.HasExited) {
        break
    }

    $ctx = $ctxTask.Result
    $req = $ctx.Request
    $res = $ctx.Response
    $urlPath = $req.Url.AbsolutePath

    if ($req.HttpMethod -eq "GET" -and $urlPath -eq "/api/cursor") {
        $p = [System.Windows.Forms.Cursor]::Position
        Send-Json $res 200 @{ x = $p.X; y = $p.Y }
        continue
    }

    if ($req.HttpMethod -eq "GET" -and $urlPath -eq "/api/cursor-stream") {
        $res.StatusCode = 501
        $res.OutputStream.Close()
        continue
    }

    if ($req.HttpMethod -eq "GET" -and $urlPath -eq "/api/browse") {
        $query = $req.Url.Query
        $showAll = $query -match "(?:^|\?|&)all=1"
        $dirParam = ""
        if ($query -match "(?:^|\?|&)dir=([^&]+)") {
            $dirParam = [Uri]::UnescapeDataString($matches[1].Replace("+", " "))
        }
        if (-not $dirParam) {
            $dl = Join-Path $env:USERPROFILE "Downloads"
            $dirParam = if (Test-Path -LiteralPath $dl -PathType Container) { $dl } else { $env:USERPROFILE }
        }
        $targetDir = [System.IO.Path]::GetFullPath($dirParam)
        $quick = Get-QuickPlaces
        $parent = Split-Path -Parent $targetDir

        $items = @()
        try {
            $di = New-Object System.IO.DirectoryInfo($targetDir)
            foreach ($sub in $di.GetDirectories()) {
                if ($sub.Name.StartsWith("$") -or $sub.Name -eq "System Volume Information") { continue }
                $items += @{
                    name = $sub.Name
                    path = $sub.FullName
                    isDir = $true
                    ext = ""
                    size = 0
                    mtimeMs = [double]([DateTimeOffset]$sub.LastWriteTimeUtc).ToUnixTimeMilliseconds()
                }
            }
            foreach ($f in $di.GetFiles()) {
                $ext = $f.Extension.ToLowerInvariant()
                if ($showAll -or ($VideoExts -contains $ext)) {
                    $items += @{
                        name = $f.Name
                        path = $f.FullName
                        isDir = $false
                        ext = $ext.TrimStart(".").ToUpperInvariant()
                        size = $f.Length
                        mtimeMs = [double]([DateTimeOffset]$f.LastWriteTimeUtc).ToUnixTimeMilliseconds()
                    }
                }
            }
            Send-Json $res 200 @{
                dir = $targetDir
                parent = if ($parent -and $parent -ne $targetDir) { $parent } else { $null }
                items = $items
                places = $quick.places
                drives = $quick.drives
            }
        } catch {
            Send-Json $res 200 @{
                dir = $targetDir
                parent = if ($parent -and $parent -ne $targetDir) { $parent } else { $null }
                error = "Не удалось открыть папку"
                items = @()
                places = $quick.places
                drives = $quick.drives
            }
        }
        continue
    }

    if ($req.HttpMethod -eq "POST" -and $urlPath -eq "/api/select-local") {
        $sr = New-Object System.IO.StreamReader($req.InputStream, [System.Text.Encoding]::UTF8)
        $body = $sr.ReadToEnd()
        $sr.Dispose()
        $parsed = $body | ConvertFrom-Json
        $chosen = if ($parsed -and $parsed.path) { [System.IO.Path]::GetFullPath($parsed.path) } else { "" }
        if (-not $chosen -or -not (Test-Path -LiteralPath $chosen -PathType Leaf)) {
            Send-Json $res 404 @{ error = "File not found" }
            continue
        }
        $token = [Guid]::NewGuid().ToString("N").Substring(0, 12)
        $PickedFiles[$token] = $chosen
        $ext = [System.IO.Path]::GetExtension($chosen).ToLowerInvariant()
        Send-Json $res 200 @{
            token = $token
            name = [System.IO.Path]::GetFileName($chosen)
            ext = $ext
            url = "/api/picked/$token"
        }
        continue
    }

    if ($req.HttpMethod -eq "GET" -and $urlPath -eq "/api/pick-video") {
        $pickerScript = Join-Path $AppDir "pick_video.ps1"
        $chosen = & powershell.exe -NoProfile -Sta -ExecutionPolicy Bypass -File $pickerScript
        if ($chosen -and (Test-Path -LiteralPath $chosen -PathType Leaf)) {
            $token = [Guid]::NewGuid().ToString("N").Substring(0, 12)
            $PickedFiles[$token] = $chosen
            $ext = [System.IO.Path]::GetExtension($chosen).ToLowerInvariant()
            Send-Json $res 200 @{
                cancelled = $false
                token = $token
                name = [System.IO.Path]::GetFileName($chosen)
                ext = $ext
                url = "/api/picked/$token"
            }
        } else {
            Send-Json $res 200 @{ cancelled = $true }
        }
        continue
    }

    if (($req.HttpMethod -eq "GET" -or $req.HttpMethod -eq "HEAD") -and $urlPath.StartsWith("/api/picked/")) {
        $token = $urlPath.Substring("/api/picked/".Length)
        $fp = $PickedFiles[$token]
        $ext = if ($fp) { [System.IO.Path]::GetExtension($fp).ToLowerInvariant() } else { ".mp4" }
        $ct = if ($MimeTypes.ContainsKey($ext)) { $MimeTypes[$ext] } else { "video/mp4" }
        Stream-FileRange $req $res $fp $ct
        continue
    }

    if ($req.HttpMethod -eq "POST" -and ($urlPath -eq "/api/transcode" -or $urlPath.StartsWith("/api/transcode-picked/"))) {
        Send-Json $res 501 @{ error = "FFmpeg transcode requires Node.js + FFmpeg" }
        continue
    }

    # Static files
    $rel = if ($urlPath -eq "/") { "index.html" } else { $urlPath.TrimStart("/").Replace("/", "\") }
    if ($rel.Contains("..")) {
        $res.StatusCode = 403
        $res.OutputStream.Close()
        continue
    }
    $fullPath = [System.IO.Path]::GetFullPath((Join-Path $AppDir $rel))
    if (-not $fullPath.StartsWith($AppDir) -or -not (Test-Path -LiteralPath $fullPath -PathType Leaf)) {
        $res.StatusCode = 404
        $res.OutputStream.Close()
        continue
    }

    $ext = [System.IO.Path]::GetExtension($fullPath).ToLowerInvariant()
    $res.ContentType = if ($MimeTypes.ContainsKey($ext)) { $MimeTypes[$ext] } else { "application/octet-stream" }
    $res.Headers.Add("Cache-Control", "no-cache")
    $bytes = [System.IO.File]::ReadAllBytes($fullPath)
    $res.StatusCode = 200
    $res.ContentLength64 = $bytes.Length
    if ($req.HttpMethod -ne "HEAD") {
        $res.OutputStream.Write($bytes, 0, $bytes.Length)
    }
    $res.OutputStream.Close()
}

$listener.Stop()
$listener.Close()
