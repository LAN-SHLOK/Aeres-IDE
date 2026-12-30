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
    "openai",
    "httpx",
    "bs4",
    "cryptography",
    "dotenv",
    "platformdirs",
    "sqlite3",
    "chromadb",
    "onnxruntime",
    "tokenizers",
    "huggingface_hub"
)

$collectAll = @(
    "chromadb",
    "onnxruntime",
    "tokenizers"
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
    # Not used by the app; some are optional parts of chromadb
    "torch", "transformers", "sentence_transformers", "sklearn", "scipy", "sympy",
    "kubernetes", "tree_sitter", "tree_sitter_python", "pandas", "PIL",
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

# JS/TS language server, so code help works without internet (Node.js runs it)
Write-Host "Adding the TypeScript language server..."
$packages = "..\..\node_modules"
foreach ($file in @("typescript-language-server\lib\cli.mjs", "typescript\lib\tsserver.js")) {
    if (-Not (Test-Path "$packages\$file")) { throw "$file is missing. Run 'npm install' in the project folder first." }
}
foreach ($name in @("typescript-language-server", "typescript")) {
    New-Item -ItemType Directory -Force -Path "$dest\lsp\$name\lib" | Out-Null
    Copy-Item -Path "$packages\$name\package.json", "$packages\$name\LICENSE*" -Destination "$dest\lsp\$name"
    # Files only: the folders inside typescript\lib are translated messages
    Get-ChildItem -File "$packages\$name\lib" | Where-Object { $_.Extension -ne ".map" } | Copy-Item -Destination "$dest\lsp\$name\lib"
}

Write-Host "Done! Fast --onedir backend ready at $dest\backend.exe"
