$ErrorActionPreference = "Stop"

Write-Host "========================================="
Write-Host " Building Aeres IDE Standalone Executable"
Write-Host "========================================="

$rootDir = $PSScriptRoot
Set-Location $rootDir

function Assert-LastExit($step) {
    if ($LASTEXITCODE -ne 0) { throw "$step failed with exit code $LASTEXITCODE" }
}

Write-Host "`n[1/4] Activating Python Virtual Environment..."
cd apps\python-backend
if (-Not (Test-Path "venv")) {
    Write-Host "Creating new virtual environment..."
    python -m venv venv
    Assert-LastExit "Creating the virtual environment"
}
.\venv\Scripts\Activate.ps1

Write-Host "`n[2/4] Installing dependencies & Building Python Backend (--onedir)..."
python -m pip install -r requirements.txt
Assert-LastExit "Installing Python dependencies"
.\build_backend.ps1

Write-Host "`n[3/4] Verifying Tauri backend bundle (no personal .env keys bundled)..."
cd $rootDir
$backendExe = "apps\desktop-client\src-tauri\resources\backend\backend.exe"
if (-Not (Test-Path $backendExe) -or (Get-Item $backendExe).Length -lt 102400) {
    throw "Backend executable missing or invalid at $backendExe"
}

Write-Host "`n[4/4] Building final Tauri MSI & EXE Installers..."
cd apps\desktop-client
npm run build
Assert-LastExit "Tauri build"
Set-Location $rootDir

Write-Host "`n========================================="
Write-Host " BUILD COMPLETE!"
Write-Host " Your setup files are located in:"
Write-Host " $rootDir\apps\desktop-client\src-tauri\target\release\bundle\nsis\"
Write-Host "========================================="
