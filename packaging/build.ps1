param(
    [string]$Version = "0.1.0"
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$Frontend = Join-Path $Root "frontend"
$Dist = Join-Path $Root "dist"
$Build = Join-Path $Root "build"
$Python = Join-Path $Root ".venv\Scripts\python.exe"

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
    --name "LaserExperimentDatabase" `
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

$AppDbDir = Join-Path $Dist "LaserExperimentDatabase\db"
New-Item -ItemType Directory -Force -Path $AppDbDir | Out-Null
@'
Copy your database files into this folder before starting the application.
Expected files include experiment.db, setting.db, config.json, and projects\.
The application does not copy or overwrite database files automatically.
'@ | Set-Content -Path (Join-Path $AppDbDir "README.txt") -Encoding ASCII

$InnoSetup = Get-Command ISCC.exe -ErrorAction SilentlyContinue
if ($InnoSetup) {
    $InnoCompiler = $InnoSetup.Source
} else {
    $InnoCompiler = @(
        "$env:ProgramFiles(x86)\Inno Setup 6\ISCC.exe",
        "$env:ProgramFiles\Inno Setup 6\ISCC.exe"
    ) | Where-Object { Test-Path $_ } | Select-Object -First 1
}
if (-not $InnoCompiler) {
    throw "Inno Setup Compiler (ISCC.exe) was not found. Install Inno Setup 6, then run this script again."
}

& $InnoCompiler "/DMyAppVersion=$Version" (Join-Path $PSScriptRoot "LaserExperimentDatabase.iss")
if ($LASTEXITCODE -ne 0) { throw "Inno Setup build failed." }