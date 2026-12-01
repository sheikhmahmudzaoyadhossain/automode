# Registers a Windows Task Scheduler job ("AutoMode-FB-Reels")
# to automatically run fb_reels_worker.py 4 times daily at peak BST hours:
# 11:00 AM, 4:00 PM (16:00), 8:30 PM (20:30), 11:30 PM (23:30)

$TaskName = "AutoMode-FB-Reels"
$PythonExe = (Get-Command python).Source
$WorkerScript = "C:\Users\SM ZAOYAD\.gemini\antigravity\scratch\automode\worker\fb_reels_worker.py"
$WorkDir = "C:\Users\SM ZAOYAD\.gemini\antigravity\scratch\automode"

$Action = New-ScheduledTaskAction `
    -Execute $PythonExe `
    -Argument "`"$WorkerScript`"" `
    -WorkingDirectory $WorkDir

$Triggers = @(
    (New-ScheduledTaskTrigger -Daily -At 11:00AM),
    (New-ScheduledTaskTrigger -Daily -At 4:00PM),
    (New-ScheduledTaskTrigger -Daily -At 8:30PM),
    (New-ScheduledTaskTrigger -Daily -At 11:30PM)
)

$Settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable

Register-ScheduledTask `
    -TaskName $TaskName `
    -Action $Action `
    -Trigger $Triggers `
    -Settings $Settings `
    -Description "Automated SFW Image-to-Reels Publisher for Dekhbi Naki Facebook Page" `
    -Force

Write-Host "Scheduled task '$TaskName' registered for 11:00, 16:00, 20:30, 23:30 daily." -ForegroundColor Green
