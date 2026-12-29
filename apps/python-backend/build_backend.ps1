$ErrorActionPreference = "Stop"

Write-Host "Compiling Python Backend with PyInstaller (--onedir for fast startup)..."

# Hidden imports required by FastAPI / Uvicorn / Pydantic / lazy AI & analysis modules
$hiddenImports = @(
    "uvicorn.logging",
    "uvicorn.loops",
    "uvicorn.loops.auto",
    "uvicorn.protocols",
    "uvicorn.protocols.http",
    "uvicorn.protocols.http.auto",
    "uvicorn.protocols.websockets",
    "uvicorn.protocols.websockets.auto",
    "uvicorn.lifespan",
    "uvicorn.lifespan.on",
    "uvicorn.lifespan.off",
    "pydantic.deprecated.decorator",
    "pydantic_settings",
    "apscheduler.triggers.cron",
    "apscheduler.triggers.interval",
    "apscheduler.schedulers.asyncio",
    "astor",
    "radon",
    "groq",
    "httpx",
    "bs4",
    "jose",
    "cryptography",
    "dotenv",
    "platformdirs",
    "psutil",
    "watchdog",
    "watchdog.observers",
    "watchdog.events",
    "aiofiles",
    "multipart",
    "sqlite3",
    "tree_sitter",
    "tree_sitter_python",
    "chromadb",
    "onnxruntime",
    "sentence_transformers",
    "tokenizers",
    "huggingface_hub",
    "safetensors"
)

$collectAll = @(
    "chromadb",
    "onnxruntime",
    "sentence_transformers",
    "tokenizers",
    "tree_sitter",
    "tree_sitter_python"
)

$excludes = @(
    "pytest",
    "IPython",
    "ipykernel",
    "matplotlib",
    "PyQt5",
    "PyQt6",
    "PySide6",
    "tkinter",
    # Browsers are not bundled, so the doc scraper uses its httpx fallback in the EXE
    "playwright"
)

$importArgs = $hiddenImports | ForEach-Object { "--hidden-import=$_" }
$collectArgs = $collectAll | ForEach-Object { "--collect-all=$_" }
$excludeArgs = $excludes | ForEach-Object { "--exclude-module=$_" }

$pyinstallerArgs = @(
    "main.py",
    "--name", "backend",
    "--onedir",
    "--console",
    "--noconfirm",
    "--add-data", "app;app",
    "--clean"
) + $importArgs + $collectArgs + $excludeArgs

if (Test-Path "data") {
    $pyinstallerArgs += @("--add-data", "data;data")
}

if (-Not (Test-Path "app\data\marketplace.json")) {
    throw "app\data\marketplace.json is missing; the Extensions panel would be empty."
}

Write-Host "Running PyInstaller..."
& .\venv\Scripts\python.exe -m PyInstaller $pyinstallerArgs
if ($LASTEXITCODE -ne 0) {
    throw "PyInstaller build failed with exit code $LASTEXITCODE"
}

Write-Host "Copying onedir backend bundle to Tauri resources directory..."
$dest = "..\desktop-client\src-tauri\resources\backend"
if (Test-Path $dest) {
    Remove-Item -Recurse -Force -Path $dest
}
New-Item -ItemType Directory -Force -Path $dest | Out-Null
Copy-Item -Recurse -Force -Path "dist\backend\*" -Destination $dest

if (-Not (Test-Path "$dest\backend.exe")) {
    throw "Expected $dest\backend.exe after build, but it was not found."
}

Write-Host "Done! Fast --onedir backend ready at $dest\backend.exe"
