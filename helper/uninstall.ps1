# Entfernt nur das Hilfsprogramm. yt-dlp, ffmpeg, Deno und Python bleiben installiert.
$HostName = "de.ruservices.focus_downloader"
foreach ($browser in "Google\Chrome", "Microsoft\Edge", "BraveSoftware\Brave-Browser") {
    Remove-Item "HKCU:\Software\$browser\NativeMessagingHosts\$HostName" -ErrorAction SilentlyContinue
}
$Target = Join-Path $env:LOCALAPPDATA "Ru-Focus"
foreach ($file in "focus_downloader.py", "focus_downloader.bat", "$HostName.json") {
    Remove-Item (Join-Path $Target $file) -ErrorAction SilentlyContinue
}
Write-Host "Hilfsprogramm entfernt."
