# Stream coarse window-owner categories while the disposable test windows still exist.
param([Parameter(Mandatory)][int]$FixturePid, [Parameter(Mandatory)][string]$ProductRuntime)
$ErrorActionPreference = 'Stop'
$script:stage = 'initialize'
trap {
    $id = ([string]$_.FullyQualifiedErrorId -replace '[^A-Za-z0-9_.,-]','_')
    if ($id.Length -gt 96) { $id=$id.Substring(0,96) }
    $code = $_.Exception.GetType().Name
    $record = @{ observerError=@{ stage=$script:stage; code=$code; id=$id; line=$_.InvocationInfo.ScriptLineNumber; column=$_.InvocationInfo.OffsetInLine } }
    [Console]::Out.WriteLine(($record | ConvertTo-Json -Depth 3 -Compress)); [Console]::Out.Flush()
    exit 1
}
Add-Type -Path (Join-Path $PSScriptRoot 'DesktopSurface.cs')
[void][DesktopSurface]::SetThreadDpiAwarenessContext([IntPtr](-4))
$session = (Get-Process -Id $PID).SessionId
$fixture = Get-Process -Id $FixturePid
if ($fixture.ProcessName -ne 'CoastalReader' -or $fixture.SessionId -ne $session) { throw 'Invalid synthetic fixture.' }
$area = New-Object DesktopSurface+RECT
$size = 'unavailable'
if ([DesktopSurface]::SystemParametersInfo(48,0,[ref]$area,0)) { $size = "$($area.Right-$area.Left)x$($area.Bottom-$area.Top)" }
$categories = @{}
$details = @{}
$hosted = $env:GITHUB_ACTIONS -eq 'true' -and $env:FOCUSDESK_SMOKE_OS -in @('windows-11-arm','windows-latest')
$useLabels = $false
if ($hosted) {
    try {
        Add-Type -AssemblyName @('UIAutomationClient','UIAutomationTypes','WindowsBase')
        $references = @([System.Windows.Automation.AutomationElement].Assembly.Location,
            [System.Windows.Automation.ControlType].Assembly.Location, [System.Windows.DependencyObject].Assembly.Location) | Select-Object -Unique
        Add-Type -Path (Join-Path $PSScriptRoot 'SystemSetupLabels.cs') -ReferencedAssemblies $references
        $useLabels = $true
    } catch { }
}

$indicatorId = 0
$systemRoot = [IO.Path]::GetFullPath($env:SystemRoot).TrimEnd('\')
$cloudApps = 'Microsoft.Windows.CloudExperienceHost_cw5n1h2txyewy'
function Safe-ProcessName ([uint32]$owner) {
    if (!$owner) { return 'none' }
    try {
        $process = Get-Process -Id $owner -ErrorAction Stop
        if ($process.ProcessName -match '^[a-zA-Z0-9_. -]{1,72}$') { return $process.ProcessName }
    } catch { }
    return 'unavailable'
}
function Basic-Window ([IntPtr]$handle) {
    if ($handle -eq [IntPtr]::Zero) { return @{executable='none';class='none'} }
    $owner = [DesktopSurface]::Owner($handle)
    $class = [DesktopSurface]::ClassName($handle)
    return @{executable=(Safe-ProcessName $owner); class=if ($class -match '^[a-zA-Z0-9_!#. :()-]{1,128}$') { $class } else { 'other' }}
}
function Owner-Category ([uint32]$owner) {
    if (!$owner) { return 'none' }
    if ($owner -eq $FixturePid) { return 'fixture' }
    if ($owner -eq $indicatorId) { return 'focusdesk' }
    if ($categories.ContainsKey($owner)) { return $categories[$owner] }
    $script:stage = 'owner-identity'
    $localProcess = $null
    $path, $family, $application = [DesktopSurface]::Identity($owner)
    if (!$path) {
        $localProcess = Get-CimInstance Win32_Process -Filter "ProcessId=$owner" -ErrorAction SilentlyContinue
        if ($localProcess -and $localProcess.ExecutablePath) { $path = $localProcess.ExecutablePath }
    }
    $path = [string]$path
    $name = if ($path) { [IO.Path]::GetFileNameWithoutExtension($path) } else { '' }
    if (!$name) { $name = (Get-Process -Id $owner -ErrorAction SilentlyContinue).ProcessName }
    if (!$name -and $localProcess) { $name = [IO.Path]::GetFileNameWithoutExtension($localProcess.Name) }
    $category = 'unknown'
    $windowsFile = $path -and $path.StartsWith("$systemRoot\",[StringComparison]::OrdinalIgnoreCase)
    $cloud = ($family -eq $cloudApps) -or ($application -like "$cloudApps!*") -or ($path -like "$systemRoot\SystemApps\$cloudApps\*")
    $setupBinary = $windowsFile -and ($name -in @('msoobe','oobe','oobeldr','UserOOBEBroker','CloudExperienceHostBroker','OOBENetworkConnectionFlow')) -and
        (([IO.Path]::GetDirectoryName($path)) -in @("$systemRoot\System32\OOBE","$systemRoot\System32","$systemRoot\SysWOW64\OOBE"))
    $sharedHost = $name -in @('WWAHost','ApplicationFrameHost','RuntimeBroker','SystemSettings','ShellExperienceHost','UserOOBEBroker')
    $signer = 'unavailable'
    if ($path -and ($hosted -or ($windowsFile -and ($cloud -or $setupBinary))) -and (Test-Path -LiteralPath $path -PathType Leaf)) {
        $script:stage = 'verify-signature'
        $signature = try { Get-AuthenticodeSignature -LiteralPath $path -ErrorAction Stop } catch { $null }
        $signer = if ($signature.Status -eq 'Valid') {
            if ($signature.SignerCertificate.Subject -match '(?:^|,\s*)O=Microsoft Corporation(?:,|$)') { 'microsoft-valid' } else { 'other-valid' }
        } elseif ($signature) { $signature.Status.ToString() } else { 'unavailable' }
    }
    if ($windowsFile -and $signer -eq 'microsoft-valid' -and ($cloud -or $setupBinary)) { $category = 'system-onboarding' }
    elseif ($windowsFile -and $name -in @('LockApp','LogonUI','consent','CredentialUIBroker','winlogon')) { $category = 'protected-system' }
    elseif ($windowsFile -and $name -in @('explorer','ShellExperienceHost','StartMenuExperienceHost','ShellHost')) { $category = 'taskbar-shell' }
    elseif ($name -in @('msedge','chrome','firefox','msedgewebview2')) { $category = 'browser' }
    elseif ($name -eq 'FocusDesk' -and ([IO.Path]::GetDirectoryName($path)) -ieq ([IO.Path]::GetDirectoryName([IO.Path]::GetDirectoryName($ProductRuntime)) + '\launcher')) { $category = 'focusdesk' }
    $script:stage = 'classify-owner'
    $details[$owner] = [ordered]@{
        executable=if ($name -match '^[a-zA-Z0-9_. -]{1,72}$') { $name } else { 'unavailable' }
        location=if ($windowsFile) { 'windows' } elseif ($path) { 'other' } else { 'unavailable' }
        package=if ($cloud) { 'cloud-experience' } elseif ($family -or $application) { 'other' } else { 'none-or-inaccessible' }
        signer=$signer
        setup=if ($category -eq 'system-onboarding') { if ($cloud) { 'signed-cloud-experience' } else { 'signed-setup-binary' } } else { 'none' }
        verifiedSetupHost=($windowsFile -and $sharedHost -and $signer -eq 'microsoft-valid')
    }
    $categories[$owner] = $category
    return $category
}
function Surface-Category ([uint32[]]$owners, [IntPtr]$hit) {
    if (!$owners.Count) { return 'none' }
    $categoriesAtPoint = @($owners | ForEach-Object { Owner-Category $_ })
    if ($categoriesAtPoint -contains 'system-onboarding') { return 'system-onboarding' }
    $script:stage = 'known-setup-label'
    if ($useLabels -and $hit -ne [IntPtr]::Zero) {
        foreach ($owner in $owners) {
            if (!$details[$owner].verifiedSetupHost) { continue }
            $evidence = [SystemSetupLabels]::Match([DesktopSurface]::Root($hit))
            if ($evidence -ne 'none') { $details[$owner].setup = $evidence; return 'system-onboarding' }
        }
    }
    return $categoriesAtPoint[0]
}
function Describe-Window ([IntPtr]$hit) {
    if ($hit -eq [IntPtr]::Zero) { return @{ kind='none' } }
    $script:stage = 'describe-surface'
    $owner = [DesktopSurface]::Owner($hit)
    $role = Owner-Category $owner
    $class = [DesktopSurface]::ClassName($hit)
    $summary = [ordered]@{kind=$role; class=if ($class -match '^[a-zA-Z0-9_!#. :()-]{1,128}$') { $class } else { 'other' }}
    if ($details.ContainsKey($owner)) {
        foreach ($key in @('executable','location','package','signer','setup')) { $summary[$key] = $details[$owner][$key] }
    } elseif ($role -in @('fixture','focusdesk')) { $summary.executable=$role }
    return $summary
}

$limit = [Diagnostics.Stopwatch]::StartNew()
$lastBasic = ''
while (!$fixture.HasExited -and $limit.Elapsed.TotalSeconds -lt 180) {
    $script:stage = 'fixture-and-control'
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
    $fg = [DesktopSurface]::GetForegroundWindow()
    $fixtureHit = [DesktopSurface]::CenterWindow($window)
    $stopHit = [DesktopSurface]::CenterWindow($button)
    if ($hosted) {
        # Publish physical ownership before optional package, signature or accessibility APIs run.
        $script:stage = 'physical-source'
        $physical = [ordered]@{
            foreground=(Basic-Window $fg); fixturePoint=(Basic-Window $fixtureHit)
            fixturePointRoot=(Basic-Window ([DesktopSurface]::Root($fixtureHit))); stopPoint=(Basic-Window $stopHit)
            sameRootAsForeground=($fg -ne [IntPtr]::Zero -and [DesktopSurface]::Root($fg) -eq [DesktopSurface]::Root($fixtureHit))
        }
        $basic = @{ nativePreflight=$physical } | ConvertTo-Json -Depth 4 -Compress
        if ($basic -ne $lastBasic) { [Console]::Out.WriteLine($basic); [Console]::Out.Flush(); $lastBasic=$basic }
    }
    $script:stage = 'live-hit'
    $fgOwners = [DesktopSurface]::Owners($fg,$false)
    $fixtureOwners = [DesktopSurface]::Owners($window,$true)
    $buttonOwners = [DesktopSurface]::Owners($button,$true)
    $buttonHit = [DesktopSurface]::OwnButtonHit($button)
    $covers = [DesktopSurface]::ForegroundCovers($window)
    $sample = [ordered]@{
        session=$session; activeConsole=[DesktopSurface]::WTSGetActiveConsoleSessionId()
        windowStation=[DesktopSurface]::WindowStation(); threadDesktop=[DesktopSurface]::ThreadDesktop()
        inputDesktop=[DesktopSurface]::InputDesktop(); monitors=[DesktopSurface]::GetSystemMetrics(80); workArea=$size
        fixturePresent=($window -ne [IntPtr]::Zero); stopPresent=($button -ne [IntPtr]::Zero); ownStopHit=$buttonHit
        foreground=(Surface-Category $fgOwners $fg); foregroundCoversFixture=$covers
        fixtureCenter=(Surface-Category $fixtureOwners $fixtureHit); stopButtonCenter=(Surface-Category $buttonOwners $stopHit)
    }
    if ($hosted) {
        $root = [DesktopSurface]::Root($fixtureHit)
        $sample.hostedSources = [ordered]@{
            foreground=(Describe-Window $fg); fixturePoint=(Describe-Window $fixtureHit)
            fixturePointRoot=(Describe-Window $root); stopPoint=(Describe-Window $stopHit)
            sameRootAsForeground=($fg -ne [IntPtr]::Zero -and $root -eq [DesktopSurface]::Root($fg))
            fixturePointIsRoot=($fixtureHit -ne [IntPtr]::Zero -and $root -eq $fixtureHit)
            fixedSetupLabelProbe=$useLabels
        }
    }
    [Console]::Out.WriteLine(($sample | ConvertTo-Json -Compress -Depth 5))
    [Console]::Out.Flush()
    Start-Sleep -Milliseconds 200
}
