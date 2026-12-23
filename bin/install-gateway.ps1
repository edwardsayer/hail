# 在目前使用者登入後啟動本機 Gateway。憑證只經 SSH 管線傳遞。
$ErrorActionPreference = 'Stop'
$node = node -p "require('node:fs').realpathSync(process.execPath)"
$ssh = (Get-Command ssh.exe).Source
$codex = (Get-Command codex.exe).Source
$gateway = Join-Path $PSScriptRoot 'hail-gateway.mjs'
$owner = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$taskName = 'Hail-Local-Gateway'
$action = New-ScheduledTaskAction -Execute $node -Argument ('"{0}" run yoda@yoda "{1}" "{2}"' -f $gateway,$ssh,$codex)
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $owner
$principal = New-ScheduledTaskPrincipal -UserId $owner -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -RestartCount 20 -RestartInterval (New-TimeSpan -Minutes 1) -StartWhenAvailable
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'Hail 本機 Gateway 與 Yoda SSH 通道' -Force
