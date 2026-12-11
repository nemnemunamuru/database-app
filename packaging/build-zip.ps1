param(
    [string]$Version = "0.1.0"
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$Frontend = Join-Path $Root "frontend"
$PackageOut = Join-Path $Root "package-out"
$PackageBuild = Join-Path $Root "package-build"
$Release = Join-Path $Root "release"
$Python = Join-Path $Root ".venv\Scripts\python.exe"
$AppName = "LaserExperimentDatabase"
$ZipPath = Join-Path $Release "${AppName}_${Version}_windows-x64.zip"
$Dist = Join-Path $PackageOut $Version
$Build = Join-Path $PackageBuild $Version

& $Python -m pip install -e "$Root[packaging]"
if ($LASTEXITCODE -ne 0) { throw "Failed to install Python packaging dependencies." }

Push-Location $Frontend
try {
    if (-not (Test-Path "node_modules")) {
        npm ci
        if ($LASTEXITCODE -ne 0) { throw "npm ci failed." }
    }
    npm run build
    if ($LASTEXITCODE -ne 0) { throw "Frontend production build failed." }
} finally {
    Pop-Location
}

& $Python -m PyInstaller --noconfirm --clean --onedir --windowed `
    --name $AppName `
    --add-data "$Root\frontend\dist;frontend\dist" `
    --collect-all uvicorn `
    --collect-all fastapi `
    --collect-all pydantic `
    --collect-all pydantic_core `
    --hidden-import pydantic_core._pydantic_core `
    --collect-all sqlalchemy `
    --exclude-module pytest `
    --exclude-module _pytest `
    --exclude-module pygments `
    --paths $Root `
    --distpath $Dist `
    --workpath $Build `
    --specpath $Build `
    "$Root\backend\desktop_launcher.py"
if ($LASTEXITCODE -ne 0) { throw "PyInstaller build failed." }

$AppDir = Join-Path $Dist $AppName
if (-not (Test-Path (Join-Path $AppDir "${AppName}.exe"))) {
    throw "PyInstaller did not produce ${AppName}.exe."
}

$AppDbDir = Join-Path $AppDir "db"
New-Item -ItemType Directory -Force -Path $AppDbDir | Out-Null
@'
Copy your database files into this folder before starting the application.
Expected files include experiment.db, setting.db, config.json, and projects\.
The application does not copy or overwrite database files automatically.
'@ | Set-Content -Path (Join-Path $AppDbDir "README.txt") -Encoding ASCII

$ServerLauncher = Join-Path $AppDir "Start-LAN-Server.bat"
@'
@echo off
setlocal
cd /d "%~dp0"
"%~dp0LaserExperimentDatabase.exe"
'@ | Set-Content -Path $ServerLauncher -Encoding ASCII

$SenderDir = Join-Path $Dist "tools"
New-Item -ItemType Directory -Force -Path $SenderDir | Out-Null
Copy-Item -Path (Join-Path $Root "tools\oct_send.py") -Destination $SenderDir

New-Item -ItemType Directory -Force -Path $Release | Out-Null
Remove-Item -Force $ZipPath -ErrorAction SilentlyContinue

Add-Type -AssemblyName System.IO.Compression.FileSystem
try {
    [System.IO.Compression.ZipFile]::CreateFromDirectory(
        $Dist,
        $ZipPath,
        [System.IO.Compression.CompressionLevel]::Optimal,
        $false
    )
} catch {
    Remove-Item -Force $ZipPath -ErrorAction SilentlyContinue
    throw "Failed to create ZIP archive. Close any running LaserExperimentDatabase.exe instances and try again. $($_.Exception.Message)"
}

if (-not (Test-Path $ZipPath) -or (Get-Item $ZipPath).Length -eq 0) {
    throw "ZIP archive was not created."
}

Write-Host "Created: $ZipPath"