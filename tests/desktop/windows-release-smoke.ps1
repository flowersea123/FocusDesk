# Run in a disposable Windows desktop account. QA modules are installed with
# npm ci --prefix tests/desktop/windows-smoke --ignore-scripts before this check.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Installer,
    [Parameter(Mandatory)][switch]$DisposableWindowsUser,
    [string]$PreviousInstaller,
    [string]$Manifest,
    [switch]$ExerciseRecording,
    [switch]$HostOnly
)
$ErrorActionPreference = 'Stop'
if (-not $DisposableWindowsUser -or $env:OS -ne 'Windows_NT') { throw 'A disposable Windows user is required.' }
$Installer = (Resolve-Path -LiteralPath $Installer).Path
if (-not $Manifest) { $Manifest = "$Installer.manifest.json" }
$release = Get-Content -LiteralPath $Manifest -Raw | ConvertFrom-Json
function Check($ok, [string]$message) { if (-not $ok) { throw $message } }
Check ((-not $release.testBuild) -and $release.payload.Count -gt 0) 'A production release manifest is required.'
Check ((Get-FileHash -LiteralPath $Installer).Hash -eq $release.installerSha256) 'Incorrect production installer hash.'
if ($PreviousInstaller) {
    $PreviousInstaller = (Resolve-Path -LiteralPath $PreviousInstaller).Path
    Check ((Get-FileHash -LiteralPath $PreviousInstaller).Hash -eq '949d06ea8564a62842d24f2ba92a30a6a6220006d2fed576cfadbdf610d950d5') 'Expected the released 0.2.0 installer.'
}
$app = Join-Path $env:LOCALAPPDATA 'Programs\FocusDesk'
$userData = Join-Path $env:LOCALAPPDATA 'FocusDesk'
$launcher = Join-Path $app 'launcher\FocusDesk.exe'
$runtime = Join-Path $app 'runtime\node.exe'
$uninstall = Join-Path $app 'unins000.exe'
$shortcut = Join-Path ([Environment]::GetFolderPath('Programs')) 'FocusDesk.lnk'
$desktopIcon = Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'FocusDesk.lnk'
foreach ($item in @($app, $userData, $shortcut, $desktopIcon,
    'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\FocusDesk.Desktop_is1',
    'HKCU:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\FocusDesk.Desktop_is1')) {
    Check (-not (Test-Path -LiteralPath $item)) "Existing FocusDesk state found at $item. Use a new Windows user."
}
Check (-not (Get-NetTCPConnection -LocalPort 8787 -State Listen -ErrorAction SilentlyContinue)) 'Default port 8787 is occupied.'
Check (-not (Get-NetTCPConnection -LocalPort 5184 -State Listen -ErrorAction SilentlyContinue)) 'A mailbox component is already using default port 5184.'
$sessionId = (Get-Process -Id $PID).SessionId
Check ((-not $HostOnly) -or (-not $ExerciseRecording)) 'Foreground capture requires the interactive desktop.'
if (-not $HostOnly) { Check ($sessionId -ne 0) 'The native tray requires a logged-in Windows desktop.' }
$origin = 'http://127.0.0.1:8787'
$work = Join-Path ([IO.Path]::GetTempPath()) ('FocusDesk-release-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work | Out-Null
Write-Host "Release evidence: $work"
function Run-Setup([string]$exe, [string]$log) {
    $argsList = @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/SP-', ('/LOG="' + (Join-Path $work $log) + '"'))
    $result = Start-Process -FilePath $exe -ArgumentList $argsList -Wait -PassThru
    Check ($result.ExitCode -eq 0) "Installer command failed ($($result.ExitCode)); see $log."
}
function Wait-For([scriptblock]$check, [string]$description) {
    $deadline = (Get-Date).AddSeconds(45)
    do {
        try { if (& $check) { return } } catch {}
        Start-Sleep -Milliseconds 250
    } while ((Get-Date) -lt $deadline)
    throw "Timed out waiting for $description."
}
function Read-Overview { Invoke-RestMethod "$origin/api/v1/daily-overview" -TimeoutSec 3 }
function Get-Launchers {
    foreach ($candidate in @(Get-Process -Name FocusDesk -ErrorAction SilentlyContinue)) {
        if ($candidate.SessionId -ne $sessionId) { continue }
        if ($candidate.Path -ieq $launcher) { $candidate; continue }
        # An emulated process can have an empty MainModule.Path. Check the image path independently.
        $info = Get-CimInstance Win32_Process -Filter "ProcessId=$($candidate.Id)" -ErrorAction SilentlyContinue
        if ($info.ExecutablePath -ieq $launcher) { $candidate }
    }
}
function Show-TestDiagnostics {
    if (-not $script:startedTestProfile) { return }
    $profileInfo = Get-Item -LiteralPath $userData -Force -ErrorAction SilentlyContinue
    if ($profileInfo -and $profileInfo.PSIsContainer -and -not ($profileInfo.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        $logDir = Join-Path $userData 'logs'
        foreach ($line in @(Get-Content -LiteralPath (Join-Path $logDir 'launcher.log') -Tail 24 -ErrorAction SilentlyContinue)) {
            if ($line -match '^\S+ ([A-Z_]{1,64})$') { Write-Host "Launcher event: $($Matches[1])" }
        }
        foreach ($line in @(Get-Content -LiteralPath (Join-Path $logDir 'focusdesk.log') -Tail 24 -ErrorAction SilentlyContinue)) {
            try {
                $record = $line | ConvertFrom-Json
                if ($record.event -match '^[A-Z_]{1,64}$') {
                    $code = if ($record.code -match '^[A-Z_]{1,64}$') { $record.code } else { '' }
                    Write-Host "Host event: $($record.event) $code"
                }
            } catch {}
        }
    }
    foreach ($proc in @(Get-CimInstance Win32_Process -Filter "Name='FocusDesk.exe' OR Name='node.exe'" -ErrorAction SilentlyContinue)) {
        if ($proc.SessionId -eq $sessionId -and $proc.ExecutablePath -in @($launcher,$runtime)) {
            Write-Host "Product process: $($proc.Name) PID=$($proc.ProcessId) parent=$($proc.ParentProcessId) session=$sessionId"
        }
    }
    try {
        $response = Invoke-WebRequest "$origin/api/v1/daily-overview" -UseBasicParsing -TimeoutSec 3
        $revision = ($response.Content | ConvertFrom-Json).revision
        Write-Host "Loopback status: HTTP $($response.StatusCode); revision present=$([bool]$revision)"
    } catch { Write-Host 'Loopback status: no valid overview response' }
}
function Check-Shortcuts {
    $shell = New-Object -ComObject WScript.Shell
    foreach ($link in @($shortcut, $desktopIcon)) {
        Check (Test-Path -LiteralPath $link) "Missing installed shortcut $link"
        $target = $shell.CreateShortcut($link)
        Check ($target.TargetPath -ieq $launcher -and -not $target.Arguments) "Unexpected shortcut target $link"
    }
}
function Check-UserControl($process, $launchEvents) {
    if ($launchEvents -match ' CONTROL_WINDOW_SHOWN$') {
        if (-not ('FocusDeskQaWindow' -as [type])) {
            Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class FocusDeskQaWindow {
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
    [DllImport("user32.dll")] private static extern IntPtr GetMenu(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern int GetMenuItemCount(IntPtr menu);
    [DllImport("user32.dll")] private static extern IntPtr GetSubMenu(IntPtr menu, int position);
    [DllImport("user32.dll")] private static extern uint GetMenuState(IntPtr menu, uint id, uint flags);
    public static bool HasEnabledTools(IntPtr hwnd) {
        var menu = GetMenu(hwnd);
        if (menu == IntPtr.Zero) return false;
        for (int position = 0; position < GetMenuItemCount(menu); position++) {
            var sub = GetSubMenu(menu, position);
            if (sub == IntPtr.Zero) continue;
            bool complete = true;
            for (uint id = 102; id <= 105; id++) {
                uint state = GetMenuState(sub, id, 0); // MF_BYCOMMAND
                if (state == UInt32.MaxValue || (state & 3u) != 0) complete = false;
            }
            if (complete) return true;
        }
        return false;
    }
}
'@
        }
        Wait-For {
            $process.Refresh()
            $hwnd = $process.MainWindowHandle
            [uint32]$ownerPid = 0
            $hwnd -ne [IntPtr]::Zero -and $process.MainWindowTitle -ceq 'FocusDesk' -and
                [FocusDeskQaWindow]::IsWindowVisible($hwnd) -and [FocusDeskQaWindow]::IsWindowEnabled($hwnd) -and
                [FocusDeskQaWindow]::GetWindowThreadProcessId($hwnd, [ref]$ownerPid) -ne 0 -and $ownerPid -eq $process.Id
        } 'visible and enabled FocusDesk control window belonging to the shortcut launcher'
        Check ([FocusDeskQaWindow]::HasEnabledTools($process.MainWindowHandle)) 'The visible control window lacks an enabled connection, import, logs or network menu command.'
        Write-Host 'PASS: the visible FocusDesk control window exposes connection, import, logs and network commands.'
    } else {
        Check (-not ($launchEvents -match ' TRAY_UNAVAILABLE$')) 'The launcher lost the tray without displaying a control window.'
        Check ($launchEvents -match ' BACKEND_READY$') 'The native launcher did not confirm readiness.'
        Write-Host 'PASS: native notification area startup completed.'
    }
}
function New-ShortcutBaseline {
    if (!$script:picker) { return $null }
    $before = & $script:picker before
    Check ($LASTEXITCODE -eq 0 -and $before -match '^(none|[0-9]+(,[0-9]+)*)$') 'Could not inventory pre-existing Windows app choosers.'
    return $before
}
function Resolve-ShortcutChooser($before) {
    if (!$script:picker) { return }
    $output = Join-Path $work 'browser-choice-result.txt'
    $proc = Start-Process -FilePath $script:picker -ArgumentList @('after',$before) -PassThru -NoNewWindow -RedirectStandardOutput $output
    if (!$proc.WaitForExit(24000)) { $proc.Kill(); throw 'The Windows shortcut browser chooser did not respond.' }
    if (Test-Path -LiteralPath $output) { Get-Content -LiteralPath $output | ForEach-Object { Write-Host $_ } }
    Check ($proc.ExitCode -eq 0) 'The Windows browser chooser did not confirm a one-time Edge selection for the local dashboard.'
}
function Start-App {
    Check-Shortcuts
    if (-not $script:startedTestProfile) {
        Check (-not (Test-Path -LiteralPath $userData)) 'A profile appeared before first launch; leaving it in place.'
        $script:startedTestProfile = $true
    }
    if ($HostOnly) {
        $info = New-Object System.Diagnostics.ProcessStartInfo
        $info.FileName = $runtime
        $info.Arguments = '"' + (Join-Path $app 'scripts\desktop-host.mjs') + '"'
        $info.WorkingDirectory = $app
        $info.UseShellExecute = $false
        $info.RedirectStandardInput = $true
        $info.CreateNoWindow = $true
        $script:testHost = [Diagnostics.Process]::Start($info)
        Wait-For { -not $script:testHost.HasExited -and (Read-Overview).revision } 'installed host startup'
        return $script:testHost.Id
    }
    $log = Join-Path $userData 'logs\launcher.log'
    $priorLines = @(Get-Content -LiteralPath $log -ErrorAction SilentlyContinue).Count
    $before = New-ShortcutBaseline
    Start-Process -FilePath $shortcut
    Wait-For { (Read-Overview).revision -and @(Get-Launchers).Count -eq 1 } 'normal startup from the production shortcut'
    Wait-For { @(Get-Content -LiteralPath $log -ErrorAction SilentlyContinue | Select-Object -Skip $priorLines) -match ' BACKEND_READY$' } 'native launcher readiness'
    $process = @(Get-Launchers)[0]
    $events = @(Get-Content -LiteralPath $log | Select-Object -Skip $priorLines)
    Check-UserControl $process $events
    if ($script:picker) {
        Wait-For { @(Get-Content -LiteralPath $log | Select-Object -Skip $priorLines) -match ' OPEN_DASHBOARD$' } 'shortcut opening the local dashboard'
        Resolve-ShortcutChooser $before
    }
    return $process.Id
}
function Stop-App {
    if ($HostOnly) {
        if ($script:testHost -and -not $script:testHost.HasExited) {
            $script:testHost.StandardInput.WriteLine('STOP')
            $script:testHost.StandardInput.Close()
            Check ($script:testHost.WaitForExit(20000) -and $script:testHost.ExitCode -eq 0) 'Installed host shutdown failed.'
        }
    } else {
        $stop = Start-Process -FilePath $launcher -ArgumentList '--shutdown' -Wait -PassThru
        Check ($stop.ExitCode -eq 0) 'Graceful shutdown failed.'
    }
}
$ownedInstall = $false
$script:startedTestProfile = $false
$script:testHost = $null
try {
    if ($PreviousInstaller) {
        Run-Setup $PreviousInstaller 'old-install.log'
        $ownedInstall = $true
        $oldPid = Start-App
        $legacy = @{ id = 'legacy-retain'; title = 'Legacy release sample task'; status = 'todo'; due_at = $null }
        $body = @{ revision = (Read-Overview).revision; tasks = @($legacy) } | ConvertTo-Json -Depth 5
        $saved = Invoke-RestMethod "$origin/api/v1/daily-overview/tasks" -Method Put -Headers @{Origin=$origin} -ContentType 'application/json' -Body $body
        Check ($saved.tasks[0].id -eq 'legacy-retain') 'Could not write the old release task.'
        if ($HostOnly) { Stop-App }
    }
    Run-Setup $Installer 'install.log'
    $ownedInstall = $true
    if ($PreviousInstaller) {
        Check (-not (Get-Process -Id $oldPid -ErrorAction SilentlyContinue)) 'Upgrade left the old launcher running.'
    }
    foreach ($entry in $release.payload) {
        $filename = Join-Path $app $entry.path
        Check ((Get-FileHash -LiteralPath $filename).Hash -eq $entry.sha256) "Installed payload differs: $($entry.path)"
    }
    Check ((Get-Content -LiteralPath (Join-Path $app 'package.json') -Raw | ConvertFrom-Json).version -eq $release.version) 'Installed version mismatch.'
    $script:picker = $null
    if ($ExerciseRecording -and !$HostOnly -and $env:GITHUB_ACTIONS -eq 'true' -and $env:FOCUSDESK_SMOKE_OS -eq 'windows-11-arm') {
        Check ($origin -eq 'http://127.0.0.1:8787') 'A disposable browser choice requires the test dashboard on loopback.'
        Check (Test-Path -LiteralPath $env:FOCUSDESK_SMOKE_BROWSER_EXECUTABLE -PathType Leaf) 'Microsoft Edge is missing.'
        $framework = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319'
        if (!(Test-Path -LiteralPath "$framework\csc.exe")) { $framework=Join-Path $env:SystemRoot 'Microsoft.NET\Framework\v4.0.30319' }
        $script:picker=Join-Path $work 'FocusDeskTestBrowserChoice.exe'
        & "$framework\csc.exe" /nologo /codepage:65001 /target:exe "/reference:$framework\WPF\UIAutomationClient.dll" "/reference:$framework\WPF\UIAutomationTypes.dll" "/reference:$framework\WPF\WindowsBase.dll" "/out:$script:picker" (Join-Path $PSScriptRoot 'windows-smoke\BrowserChoice.cs')
        Check ($LASTEXITCODE -eq 0) 'The disposable Windows browser chooser probe could not compile.'
    }
    $firstPid = Start-App
    if ($PreviousInstaller) {
        Check ((Read-Overview).tasks[0].id -eq 'legacy-retain') 'Upgrading lost the old release task.'
        Write-Host "PASS: production v0.2.0 upgraded to $($release.version) and retained the original task (host-only: $HostOnly)."
    } else {
        Check (@((Read-Overview).tasks).Count -eq 0) 'A fresh installation must start with no tasks.'
    }
    if (-not $HostOnly) {
        $log = Join-Path $userData 'logs\launcher.log'
        $opens = @(Select-String -LiteralPath $log -SimpleMatch 'OPEN_DASHBOARD').Count
        $before = New-ShortcutBaseline
        Start-Process -FilePath $desktopIcon
        Wait-For { @(Select-String -LiteralPath $log -SimpleMatch 'OPEN_DASHBOARD').Count -gt $opens -and @(Get-Launchers).Count -eq 1 } 'duplicate shortcut activation'
        Check (@(Get-Launchers)[0].Id -eq $firstPid) 'Duplicate shortcut did not reuse the existing launcher.'
        Resolve-ShortcutChooser $before
        Write-Host 'PASS: both production shortcuts share one native launcher instance.'
    }

    $browserScript = Join-Path $PSScriptRoot 'windows-smoke\browser.mjs'
    $browserArgs = @($browserScript, $origin, $work)
    if ($ExerciseRecording) {
        $csc = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
        if (-not (Test-Path -LiteralPath $csc)) { $csc = Join-Path $env:SystemRoot 'Microsoft.NET\Framework\v4.0.30319\csc.exe' }
        $fixture = Join-Path $work 'CoastalReader.exe'
        & $csc /nologo /target:winexe /reference:System.Windows.Forms.dll /reference:System.Drawing.dll "/out:$fixture" (Join-Path $PSScriptRoot 'windows-smoke\CoastalReader.cs')
        Check ($LASTEXITCODE -eq 0) 'Synthetic Windows Forms document failed to compile.'
        $browserArgs += $fixture
    }
    & $runtime @browserArgs
    Check ($LASTEXITCODE -eq 0) 'Installed frontend browser acceptance failed.'
    Write-Host 'PASS: installed files match the release manifest and both shortcut targets are correct.'
    $backup = Join-Path $userData 'backups\qa-sample.txt'
    [IO.File]::WriteAllText($backup,'Synthetic backup')
    $files = @($backup, (Join-Path $userData 'config\focusdesk.config.json'), (Join-Path $userData 'data\tasks.json'))
    $hashes = @{}
    foreach ($item in $files) { $hashes[$item] = (Get-FileHash -LiteralPath $item).Hash }
    Stop-App
    $nextPid = Start-App
    Check ($firstPid -ne $nextPid -and ((Read-Overview).tasks.title -contains 'Windows release sample task')) 'Restart lost the saved task.'
    $obstruction = Join-Path $work 'system-onboarding.json'
    if (Test-Path -LiteralPath $obstruction) {
        Check ($env:GITHUB_ACTIONS -eq 'true' -and $env:FOCUSDESK_SMOKE_OS -eq 'windows-11-arm') 'Unexpected OS onboarding receipt.'
        $outcome = (Get-Content -Raw -LiteralPath $obstruction | ConvertFrom-Json).recording
        Check ($outcome -in @('not-started','refused')) 'Unknown OS onboarding receipt.'
        $reset = Invoke-RestMethod "$origin/api/v1/recorder" -TimeoutSec 4
        $rows = Invoke-RestMethod "$origin/api/v1/checkpoints" -TimeoutSec 4
        Check ($reset.state -eq 'idle' -and $reset.savedCount -eq 0 -and @($rows.records).Count -eq 0) 'Restart did not restore an idle recorder and empty evidence.'
        $message = "WINDOWS_CAPTURE_BLOCKED_BY_SYSTEM_ONBOARDING recording=$outcome saved=0. Signed Windows onboarding covered the test surface. Live document recording/OCR was not verified; the user's task survived restart and the recorder is idle."
        Write-Host $message
        if ($env:GITHUB_STEP_SUMMARY) { Add-Content -LiteralPath $env:GITHUB_STEP_SUMMARY -Value $message -Encoding utf8 }
    }
    if ($HostOnly) { Stop-App }
    Run-Setup $uninstall 'uninstall.log'
    $ownedInstall = $false
    Wait-For { @(Get-Launchers).Count -eq 0 -and -not (Test-Path -LiteralPath $launcher) } 'running uninstall'
    Check (-not (Test-Path -LiteralPath $shortcut)) 'Uninstall left a broken Start menu shortcut.'
    Check (-not (Test-Path -LiteralPath $desktopIcon)) 'Uninstall left a broken desktop shortcut.'
    Check (-not (Get-NetTCPConnection -LocalPort 8787 -State Listen -ErrorAction SilentlyContinue)) 'Uninstall left the server listening.'
    Check (-not (Get-NetTCPConnection -LocalPort 5184 -State Listen -ErrorAction SilentlyContinue)) 'The previous mailbox listener is still running.'
    foreach ($item in $files) {
        Check ((Get-FileHash -LiteralPath $item).Hash -eq $hashes[$item]) "External user data changed: $item"
    }
    Write-Host 'PASS: restart retained the task; uninstall removed the program and retained task/config/backup files.'
} catch {
    try { Show-TestDiagnostics } catch { Write-Host 'Product startup diagnostics unavailable.' }
    throw
} finally {
    try {
        if ($HostOnly) { Stop-App }
    } finally {
        if ($ownedInstall -and (Test-Path -LiteralPath $uninstall)) {
            Run-Setup $uninstall 'cleanup.log'
        }
        if ($script:startedTestProfile -and (Test-Path -LiteralPath $userData)) {
            Wait-For { -not (Test-Path -LiteralPath $launcher) -and @(Get-Launchers).Count -eq 0 } 'owned installation cleanup'
            $profileDirectory = Get-Item -LiteralPath $userData -Force
            Check ($profileDirectory.PSIsContainer -and -not ($profileDirectory.Attributes -band [IO.FileAttributes]::ReparsePoint)) 'Unexpected profile path; leaving it in place.'
            Move-Item -LiteralPath $userData -Destination (Join-Path $work 'retained-profile')
        }
    }
}
