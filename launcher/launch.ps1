<#
.SYNOPSIS
    Native Windows PC Desktop App Launcher for Super Hero New York.
.DESCRIPTION
    1. Ensures dist\index.html exists (runs `npm run build` automatically if missing).
    2. Reuses an already-running local server on port 4173 or starts launcher\server.mjs hidden.
    3. Launches Microsoft Edge (or Chrome / default browser) in standalone Native App Mode
       with an isolated profile so it gets its own clean desktop window & taskbar lifecycle.
    4. Waits cleanly for the app window to close, then gracefully shuts down the server it started.
#>
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$LauncherDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ProjectRoot = Split-Path -Parent $LauncherDir
$DistIndex   = Join-Path $ProjectRoot 'dist\index.html'
$ServerMjs   = Join-Path $LauncherDir 'server.mjs'

function Show-ErrorDialog {
    param([string]$Message)
    try {
        $wshell = New-Object -ComObject WScript.Shell
        [void]$wshell.Popup($Message, 0, 'Super Hero New York — Launcher Error', 16)
    } catch {
        Write-Error $Message
    }
}

function Test-ServerHealth {
    param([int]$Port)
    try {
        $resp = Invoke-WebRequest -Uri "http://127.0.0.1:$Port/__health" -UseBasicParsing -TimeoutSec 2 -ErrorAction Stop
        if ($resp.StatusCode -eq 200 -and $resp.Content.Trim() -eq 'ok') {
            if (-not $resp.Headers.ContainsKey('X-App') -or $resp.Headers['X-App'] -eq 'super-hero-new-york') {
                return $true
            }
        }
    } catch {
        return $false
    }
    return $false
}

function Find-NodeExe {
    $cmd = Get-Command 'node.exe' -ErrorAction SilentlyContinue
    if ($cmd -and $cmd.Source) { return $cmd.Source }
    $cmd2 = Get-Command 'node' -ErrorAction SilentlyContinue
    if ($cmd2 -and $cmd2.Source) { return $cmd2.Source }
    $fallbacks = @(
        (Join-Path $env:ProgramFiles 'nodejs\node.exe'),
        (Join-Path ${env:ProgramFiles(x86)} 'nodejs\node.exe'),
        (Join-Path $env:LOCALAPPDATA 'Programs\nodejs\node.exe')
    )
    foreach ($p in $fallbacks) {
        if ($p -and (Test-Path $p)) { return $p }
    }
    return $null
}

function Find-AppBrowser {
    $candidates = @(
        (Join-Path ${env:ProgramFiles(x86)} 'Microsoft\Edge\Application\msedge.exe'),
        (Join-Path $env:ProgramFiles 'Microsoft\Edge\Application\msedge.exe'),
        (Join-Path $env:LOCALAPPDATA 'Microsoft\Edge\Application\msedge.exe'),
        (Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'),
        (Join-Path ${env:ProgramFiles(x86)} 'Google\Chrome\Application\chrome.exe'),
        (Join-Path $env:LOCALAPPDATA 'Google\Chrome\Application\chrome.exe')
    )
    foreach ($exe in $candidates) {
        if ($exe -and (Test-Path $exe)) { return $exe }
    }
    return $null
}

# 1. Ensure production bundle dist\index.html exists
if (-not (Test-Path $DistIndex)) {
    $npmCmd = Get-Command 'npm.cmd' -ErrorAction SilentlyContinue
    if (-not $npmCmd) { $npmCmd = Get-Command 'npm' -ErrorAction SilentlyContinue }
    if (-not $npmCmd) {
        Show-ErrorDialog "dist\index.html is missing and npm was not found on PATH. Please install Node.js and run 'npm run build' in $ProjectRoot."
        exit 1
    }
    $buildProc = Start-Process -FilePath $npmCmd.Source -ArgumentList @('run', 'build') -WorkingDirectory $ProjectRoot -WindowStyle Hidden -Wait -PassThru
    if ($buildProc.ExitCode -ne 0 -or -not (Test-Path $DistIndex)) {
        Show-ErrorDialog "Automatic 'npm run build' failed (exit code $($buildProc.ExitCode)). Run 'npm run build' manually in $ProjectRoot for details."
        exit 1
    }
}

$Port = 4173
$SpawnedServer = $null
$PortFile = Join-Path $env:TEMP ("shny_server_port_{0}.txt" -f $PID)

try {
    # 2. Reuse running server on 4173 or start launcher\server.mjs hidden
    if (-not (Test-ServerHealth -Port $Port)) {
        $nodeExe = Find-NodeExe
        if (-not $nodeExe) {
            Show-ErrorDialog "Node.js was not found. Please install Node.js 18+ to run Super Hero New York."
            exit 1
        }
        if (Test-Path $PortFile) { Remove-Item $PortFile -Force -ErrorAction SilentlyContinue }

        $SpawnedServer = Start-Process -FilePath $nodeExe `
            -ArgumentList @("`"$ServerMjs`"", "`"--port-file=$PortFile`"") `
            -WorkingDirectory $ProjectRoot `
            -WindowStyle Hidden `
            -PassThru

        # Poll /__health up to 8 seconds
        $deadline = (Get-Date).AddSeconds(8)
        $ready = $false
        while ((Get-Date) -lt $deadline) {
            if ($SpawnedServer.HasExited) { break }
            if (Test-Path $PortFile) {
                $rawPort = (Get-Content $PortFile -Raw -ErrorAction SilentlyContinue)
                if ($rawPort) {
                    $parsedPort = 0
                    if ([int]::TryParse($rawPort.Trim(), [ref]$parsedPort) -and $parsedPort -gt 0) {
                        $Port = $parsedPort
                    }
                }
            }
            if (Test-ServerHealth -Port $Port) {
                $ready = $true
                break
            }
            Start-Sleep -Milliseconds 150
        }

        if (-not $ready) {
            Show-ErrorDialog "Local game server failed to respond on port $Port within 8 seconds."
            exit 1
        }
    }

    $AppUrl = "http://127.0.0.1:$Port"
    $BrowserExe = Find-AppBrowser

    # 3. Launch standalone Native App Mode window
    if ($BrowserExe) {
        $UserDataDir = Join-Path $env:LOCALAPPDATA 'SuperHeroNewYorkApp'
        if (-not (Test-Path $UserDataDir)) {
            [void](New-Item -ItemType Directory -Path $UserDataDir -Force)
        }

        $browserArgs = @(
            "--app=$AppUrl",
            '--start-maximized',
            "--user-data-dir=`"$UserDataDir`"",
            '--no-first-run',
            '--no-default-browser-check',
            '--disable-background-mode'
        )

        $browserProc = Start-Process -FilePath $BrowserExe -ArgumentList $browserArgs -PassThru

        # Wait cleanly for the standalone app window process to exit
        if ($browserProc) {
            $browserProc.WaitForExit()
        }

        # Guard against Chromium/Edge hand-off stub exiting early if another window in this isolated profile stayed open
        $escapedProfile = [regex]::Escape($UserDataDir)
        while ($true) {
            $stillOpen = @(Get-CimInstance Win32_Process -Filter "Name = 'msedge.exe' OR Name = 'chrome.exe'" -ErrorAction SilentlyContinue |
                Where-Object {
                    $_.CommandLine -and
                    ($_.CommandLine -match $escapedProfile) -and
                    ($_.CommandLine -notmatch '--type=')
                })
            if ($stillOpen.Count -eq 0) { break }
            Start-Sleep -Milliseconds 500
        }
    } else {
        # Fallback: default system browser (cannot reliably track tab closure, so leave server running)
        Start-Process $AppUrl
        $SpawnedServer = $null
    }
} finally {
    # 4. Gracefully shut down the server we spawned (zero background clutter)
    if ($SpawnedServer) {
        try {
            if (-not $SpawnedServer.HasExited) {
                try {
                    Invoke-WebRequest -Uri "http://127.0.0.1:$Port/__shutdown" -Method Post -UseBasicParsing -TimeoutSec 2 -ErrorAction SilentlyContinue | Out-Null
                } catch {
                    # Ignore connection reset during immediate shutdown
                }
                [void]$SpawnedServer.WaitForExit(2000)
            }
            if (-not $SpawnedServer.HasExited) {
                Stop-Process -Id $SpawnedServer.Id -Force -ErrorAction SilentlyContinue
            }
        } catch {
            # Best-effort cleanup
        }
    }
    if (Test-Path $PortFile) {
        Remove-Item $PortFile -Force -ErrorAction SilentlyContinue
    }
}
