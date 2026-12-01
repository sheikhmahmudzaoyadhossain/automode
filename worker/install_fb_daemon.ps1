# Registers and immediately starts a hidden Windows background daemon ("AutoMode-FB-Daemon")
# that listens for 1-click "Collect & Clean Photos" triggers from the AutoMode dashboard.
# Uses Task Scheduler when elevated, or falls back to the user's Startup folder (no admin required).

$TaskName = "AutoMode-FB-Daemon"
$PythonwCmd = Get-Command pythonw -ErrorAction SilentlyContinue
if ($PythonwCmd) {
    $ExePath = $PythonwCmd.Source
} else {
    $ExePath = (Get-Command python).Source
}

$DaemonScript = "C:\Users\SM ZAOYAD\.gemini\antigravity\scratch\automode\worker\fb_daemon.py"
$WorkDir = "C:\Users\SM ZAOYAD\.gemini\antigravity\scratch\automode"

$RegisteredTask = $false
try {
    $Action = New-ScheduledTaskAction `
        -Execute $ExePath `
        -Argument "`"$DaemonScript`"" `
        -WorkingDirectory $WorkDir

    $Trigger = New-ScheduledTaskTrigger -AtLogOn

    $Settings = New-ScheduledTaskSettingsSet `
        -AllowStartIfOnBatteries `
        -DontStopIfGoingOnBatteries `
        -StartWhenAvailable `
        -Hidden `
        -ExecutionTimeLimit (New-TimeSpan -Days 0) `
        -RestartCount 3 `
        -RestartInterval (New-TimeSpan -Minutes 1)

    Register-ScheduledTask `
        -TaskName $TaskName `
        -Action $Action `
        -Trigger $Trigger `
        -Settings $Settings `
        -Description "Silent background listener for AutoMode Facebook Photo Collector" `
        -Force -ErrorAction Stop | Out-Null

    Start-ScheduledTask -TaskName $TaskName -ErrorAction Stop
    $RegisteredTask = $true
    Write-Host "Scheduled Task '$TaskName' registered and started ($ExePath)." -ForegroundColor Green
} catch {
    # Non-admin fallback: Startup VBS launcher + immediate hidden background process
    $StartupDir = [Environment]::GetFolderPath('Startup')
    $VbsPath = Join-Path $StartupDir "$TaskName.vbs"
    $VbsContent = @"
Set WshShell = CreateObject("WScript.Shell")
WshShell.CurrentDirectory = "$WorkDir"
WshShell.Run """$ExePath"" ""$DaemonScript""", 0, False
"@
    Set-Content -Path $VbsPath -Value $VbsContent -Encoding ASCII

    # Stop any existing fb_daemon.py process before starting a fresh one
    Get-CimInstance Win32_Process -Filter "CommandLine LIKE '%fb_daemon.py%'" -ErrorAction SilentlyContinue |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

    Start-Process -FilePath $ExePath -ArgumentList "`"$DaemonScript`"" -WorkingDirectory $WorkDir -WindowStyle Hidden
    Write-Host "Installed Startup launcher ($VbsPath) and started '$TaskName' in background ($ExePath)." -ForegroundColor Green
}
