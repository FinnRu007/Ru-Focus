# Richtet das Hilfsprogramm fuer die Download-Knoepfe ein (nur fuer diesen Benutzer).
$ErrorActionPreference = "Stop"
$HostName = "de.ruservices.focus_downloader"
$ExtensionId = "dpejpnljimipokndbnnehbpdfopcbeni"
$Target = Join-Path $env:LOCALAPPDATA "Ru-Focus"

function Update-Path {
    $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" +
                [Environment]::GetEnvironmentVariable("Path", "User") + ";" +
                (Join-Path $env:LOCALAPPDATA "Microsoft\WinGet\Links")
}

# Liefert den echten Python-Pfad. Der Platzhalter aus dem Microsoft Store zaehlt nicht.
function Find-Python {
    foreach ($candidate in @(@("py", "-3"), @("python"))) {
        if (-not (Get-Command $candidate[0] -ErrorAction SilentlyContinue)) { continue }
        $rest = @($candidate | Select-Object -Skip 1)
        $ErrorActionPreference = "Continue"
        $path = & $candidate[0] @rest -c "import sys; print(sys.executable if sys.version_info >= (3, 9) else '')" 2>$null
        $ErrorActionPreference = "Stop"
        if ($LASTEXITCODE -eq 0 -and $path -and (Test-Path $path)) { return "$path" }
    }
    return $null
}

function Install-Package($Id) {
    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
        throw "winget fehlt. Bitte 'App-Installer' aus dem Microsoft Store installieren."
    }
    Write-Host "Installiere $Id ..."
    winget install --id $Id --exact --source winget --accept-source-agreements --accept-package-agreements
    Update-Path
}

Update-Path
$python = Find-Python
if (-not $python) {
    Install-Package "Python.Python.3.13"
    $python = Find-Python
    if (-not $python) { throw "Python wurde nicht gefunden. Bitte Fenster schliessen und erneut starten." }
}
if (-not (Get-Command yt-dlp -ErrorAction SilentlyContinue)) { Install-Package "yt-dlp.yt-dlp" }
if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue) -or
    -not (Get-Command ffprobe -ErrorAction SilentlyContinue)) { Install-Package "yt-dlp.FFmpeg" }
if (-not (Get-Command deno -ErrorAction SilentlyContinue)) { Install-Package "DenoLand.Deno" }

# Eigener Ordner, damit der Download-Ordner spaeter verschoben werden darf.
New-Item -ItemType Directory -Force $Target | Out-Null
Copy-Item (Join-Path $PSScriptRoot "focus_downloader.py") $Target -Force

$oem = [Text.Encoding]::GetEncoding([Globalization.CultureInfo]::CurrentCulture.TextInfo.OEMCodePage)
$bat = Join-Path $Target "focus_downloader.bat"
[IO.File]::WriteAllText($bat, "@echo off`r`n`"$python`" -u `"%~dp0focus_downloader.py`"`r`n", $oem)

$manifest = Join-Path $Target "$HostName.json"
$json = [ordered]@{
    name            = $HostName
    description     = "Download-Hilfsprogramm fuer Ru-Focus"
    path            = $bat
    type            = "stdio"
    allowed_origins = @("chrome-extension://$ExtensionId/")
} | ConvertTo-Json
[IO.File]::WriteAllText($manifest, $json, (New-Object Text.UTF8Encoding $false))

foreach ($browser in "Google\Chrome", "Microsoft\Edge", "BraveSoftware\Brave-Browser") {
    $key = "HKCU:\Software\$browser\NativeMessagingHosts\$HostName"
    New-Item -Path $key -Force | Out-Null
    Set-Item -Path $key -Value $manifest
}

Write-Host ""
Write-Host "Fertig. Jetzt die Erweiterung unter chrome://extensions neu laden." -ForegroundColor Green
