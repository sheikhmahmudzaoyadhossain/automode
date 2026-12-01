# Registers/updates and immediately starts the hidden Windows background daemon ("AutoMode-FB-Daemon")
# using WMI Win32_Process.Create so it runs completely detached and survives shell exit.

$TaskName = "AutoMode-FB-Daemon"
$WorkDir = "C:\Users\SM ZAOYAD\.gemini\antigravity\scratch\automode"
$DaemonScript = "$WorkDir\worker\fb_daemon.py"

$PythonExe = (Get-Command python).Source
$PythonwExe = Join-Path (Split-Path $PythonExe) "pythonw.exe"
if (-not (Test-Path $PythonwExe)) {
    $PythonwExe = $PythonExe
}

# Verify required packages exist in this Python interpreter
& $PythonExe -c "import playwright, PIL, cv2, rapidocr_onnxruntime" 2>$null
if ($LASTEXITCODE -ne 0) {
    throw "Required Python packages (playwright, PIL, cv2, rapidocr_onnxruntime) are missing in $PythonExe"
}

# Kill any stale fb_daemon.py processes
Get-CimInstance Win32_Process -Filter "CommandLine LIKE '%fb_daemon.py%'" -ErrorAction SilentlyContinue |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep -Milliseconds 600

# Install Startup VBS launcher (works without admin rights)
$StartupDir = [Environment]::GetFolderPath('Startup')
$VbsPath = Join-Path $StartupDir "$TaskName.vbs"
$VbsContent = @"
Set WshShell = CreateObject("WScript.Shell")
WshShell.CurrentDirectory = "$WorkDir"
WshShell.Run """$PythonwExe"" ""$DaemonScript""", 0, False
"@
Set-Content -Path $VbsPath -Value $VbsContent -Encoding ASCII

# Launch detached via Win32_Process.Create so it is not tied to the current shell job object
$CmdLine = "`"$PythonwExe`" `"$DaemonScript`""
$ProcResult = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
    CommandLine = $CmdLine
    CurrentDirectory = $WorkDir
}
if ($ProcResult.ReturnValue -ne 0) {
    throw "Win32_Process.Create failed with code $($ProcResult.ReturnValue)"
}

Start-Sleep -Seconds 3

# Verify process is actively running
$Running = Get-CimInstance Win32_Process -Filter "CommandLine LIKE '%fb_daemon.py%'" -ErrorAction SilentlyContinue
if (-not $Running) {
    throw "Failed to verify running fb_daemon.py process."
}

$Pids = ($Running | Select-Object -ExpandProperty ProcessId) -join ", "
Write-Host "Verified '$TaskName' is actively running (PID: $Pids) using $PythonwExe." -ForegroundColor Green
