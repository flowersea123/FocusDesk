# Stream coarse window-owner categories while the disposable test windows still exist.
param([Parameter(Mandatory)][int]$FixturePid, [Parameter(Mandatory)][string]$ProductRuntime)
$ErrorActionPreference = 'Stop'
Add-Type -Path (Join-Path $PSScriptRoot 'DesktopSurface.cs')
[void][DesktopSurface]::SetThreadDpiAwarenessContext([IntPtr](-4))
$session = (Get-Process -Id $PID).SessionId
$fixture = Get-Process -Id $FixturePid
if ($fixture.ProcessName -ne 'CoastalReader' -or $fixture.SessionId -ne $session) { throw 'Invalid synthetic fixture.' }
$area = New-Object DesktopSurface+RECT
$size = 'unavailable'
if ([DesktopSurface]::SystemParametersInfo(48,0,[ref]$area,0)) { $size = "$($area.Right-$area.Left)x$($area.Bottom-$area.Top)" }
$categories = @{}
$indicatorId = 0
$systemRoot = [IO.Path]::GetFullPath($env:SystemRoot).TrimEnd('\')
$cloudApps = 'Microsoft.Windows.CloudExperienceHost_cw5n1h2txyewy'
function Owner-Category ([uint32]$owner) {
    if (!$owner) { return 'none' }
    if ($owner -eq $FixturePid) { return 'fixture' }
    if ($owner -eq $indicatorId) { return 'focusdesk' }
    if ($categories.ContainsKey($owner)) { return $categories[$owner] }
    $path, $family, $application = [DesktopSurface]::Identity($owner)
    $name = [IO.Path]::GetFileNameWithoutExtension($path)
    $category = 'unknown'
    $windowsFile = $path.StartsWith("$systemRoot\",[StringComparison]::OrdinalIgnoreCase)
    if ($windowsFile -and (($family -eq $cloudApps) -or ($application -like "$cloudApps!*") -or
        ($path -like "$systemRoot\SystemApps\$cloudApps\*") -or
        (($name -in @('msoobe','oobe','oobeldr','UserOOBEBroker','CloudExperienceHostBroker','OOBENetworkConnectionFlow')) -and
         (([IO.Path]::GetDirectoryName($path)) -in @("$systemRoot\System32\OOBE","$systemRoot\System32","$systemRoot\SysWOW64\OOBE"))))) {
        $signature = Get-AuthenticodeSignature -LiteralPath $path -ErrorAction SilentlyContinue
        if ($signature.Status -eq 'Valid' -and $signature.SignerCertificate.Subject -match '(?:^|,\s*)O=Microsoft Corporation(?:,|$)') { $category = 'system-onboarding' }
    } elseif ($windowsFile -and $name -in @('LockApp','LogonUI','consent','CredentialUIBroker','winlogon')) { $category = 'protected-system' }
    elseif ($windowsFile -and $name -in @('explorer','ShellExperienceHost','StartMenuExperienceHost','ShellHost')) { $category = 'taskbar-shell' }
    elseif ($name -in @('msedge','chrome','firefox','msedgewebview2')) { $category = 'browser' }
    elseif ($name -eq 'FocusDesk' -and ([IO.Path]::GetDirectoryName($path)) -ieq ([IO.Path]::GetDirectoryName([IO.Path]::GetDirectoryName($ProductRuntime)) + '\launcher')) { $category = 'focusdesk' }
    $categories[$owner] = $category
    return $category
}
function Surface-Category ([uint32[]]$owners) {
    if (!$owners.Count) { return 'none' }
    $categoriesAtPoint = @($owners | ForEach-Object { Owner-Category $_ })
    if ($categoriesAtPoint -contains 'system-onboarding') { return 'system-onboarding' }
    return $categoriesAtPoint[0]
}

$limit = [Diagnostics.Stopwatch]::StartNew()
while (!$fixture.HasExited -and $limit.Elapsed.TotalSeconds -lt 180) {
    $fixture.Refresh()
    $window = $fixture.MainWindowHandle
    $indicator = [IntPtr]::Zero
    foreach ($process in @(Get-Process -Name FocusDeskCapture -ErrorAction SilentlyContinue)) {
        if ($process.SessionId -ne $session) { continue }
        if ($indicatorId -ne $process.Id) {
            $helper = Get-CimInstance Win32_Process -Filter "ProcessId=$($process.Id)" -ErrorAction SilentlyContinue
            if (!$helper) { continue }
            $parent = Get-CimInstance Win32_Process -Filter "ProcessId=$($helper.ParentProcessId)" -ErrorAction SilentlyContinue
            if (!$parent -or $parent.ExecutablePath -ine $ProductRuntime) { continue }
            $indicatorId=$process.Id
        }
        $indicator=$process.MainWindowHandle
        break
    }
    $button = [DesktopSurface]::StopButton($indicator)
    # Resolve hit owners before certificate verification, which may briefly block.
    $fgOwners = [DesktopSurface]::Owners([DesktopSurface]::GetForegroundWindow(),$false)
    $fixtureOwners = [DesktopSurface]::Owners($window,$true)
    $buttonOwners = [DesktopSurface]::Owners($button,$true)
    $buttonHit = [DesktopSurface]::OwnButtonHit($button)
    $covers = [DesktopSurface]::ForegroundCovers($window)
    $sample = [ordered]@{
        session=$session; activeConsole=[DesktopSurface]::WTSGetActiveConsoleSessionId()
        windowStation=[DesktopSurface]::WindowStation(); threadDesktop=[DesktopSurface]::ThreadDesktop()
        inputDesktop=[DesktopSurface]::InputDesktop(); monitors=[DesktopSurface]::GetSystemMetrics(80); workArea=$size
        fixturePresent=($window -ne [IntPtr]::Zero); stopPresent=($button -ne [IntPtr]::Zero); ownStopHit=$buttonHit
        foreground=(Surface-Category $fgOwners); foregroundCoversFixture=$covers
        fixtureCenter=(Surface-Category $fixtureOwners); stopButtonCenter=(Surface-Category $buttonOwners)
    }
    [Console]::Out.WriteLine(($sample | ConvertTo-Json -Compress))
    [Console]::Out.Flush()
    Start-Sleep -Milliseconds 200
}
