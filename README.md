<div align="center">
  <img src="apps/desktop-client/src-tauri/icons/icon.png" width="128" height="128" alt="Aeres IDE logo: a glass cube with a glowing agent inside" />
  
  <h1>Aeres IDE</h1>
  <p><b>The Agentic Developer Workspace</b></p>
  <p>A lightning-fast, local-first Tauri IDE powered by autonomous AI agents, Causal Maps, Temporal Lens profiling, and real-time code intelligence.</p>
  
  <p>
    <img src="https://img.shields.io/badge/Tauri-24C6DC?style=for-the-badge&logo=tauri&logoColor=white" alt="Tauri" />
    <img src="https://img.shields.io/badge/React-20232A?style=for-the-badge&logo=react&logoColor=61DAFB" alt="React" />
    <img src="https://img.shields.io/badge/Rust-000000?style=for-the-badge&logo=rust&logoColor=white" alt="Rust" />
    <img src="https://img.shields.io/badge/Python-3776AB?style=for-the-badge&logo=python&logoColor=white" alt="Python" />
    <img src="https://img.shields.io/badge/FastAPI-009688?style=for-the-badge&logo=fastapi&logoColor=white" alt="FastAPI" />
    <img src="https://img.shields.io/badge/Monaco-0078D4?style=for-the-badge&logo=visualstudiocode&logoColor=white" alt="Monaco" />
  </p>

  <h3>
    <a href="https://github.com/LAN-SHLOK/Aeres-IDE/releases/latest" style="text-decoration: none; display: flex; align-items: center; justify-content: center; gap: 8px;">
      <img src="https://raw.githubusercontent.com/lucide-icons/lucide/main/icons/download.svg" width="24" height="24" alt="Download" />
      Download Aeres IDE for Windows
    </a>
  </h3>
</div>

---

## What is Aeres IDE?

Aeres is not just a text editor—it is an **agentic developer workspace**. By deeply integrating autonomous LLM agents (running on the AI service you choose: Groq, Anthropic, OpenAI, Google Gemini, OpenRouter, Ollama on your own PC, or another OpenAI-compatible one) with an ultra-fast local architecture (Rust + Tauri), Aeres allows you to automatically refactor, modernize, trace, debug, and understand massive codebases at the speed of thought.

Unlike traditional IDEs that bolt on AI as an afterthought, Aeres was built from the ground up with agentic AI at its core—where agents can read, plan, and write code autonomously while you stay in full control.

---

## Core Features

### Temporal Lens
Tracks how long each function takes when you run a file. Supports Python (`cProfile`) and JavaScript/TypeScript (`--cpu-prof`). Profiling data persists across runs, building a rolling 20-run history so you can spot performance regressions over time.

### Causal Maps & Architecture Visualizer
Visually trace dependency trees, logic flows, and architecture across your entire project using interactive node-based graphs (D3 + dagre). The **Architecture Visualizer** generates full project blueprints, while **Causal Blame Maps** trace the git blame chain of any function to understand *who changed what and why*.

### Autonomous Modernization (Agentic AI)
The **Modernize** engine rewrites old API usage across several files and shows the changes as diffs. The chat **Agent** can also edit files and run terminal commands, but it shows you each edit or command first and waits for your approval.

### Native LSP Integration
Autocomplete, hover docs and go to definition. JavaScript and TypeScript use Monaco, Python uses Jedi (included), and Go, Rust and C/C++ use `gopls`, `rust-analyzer` or `clangd` when they are installed.

### Health Scanner & Dependency Radar
AI-powered project health analysis that scans for deprecated APIs, security vulnerabilities, outdated dependencies, and code smells. The **Dependency Radar** visualizes your dependency tree, checks for CVEs, and marks packages it could not check.

### Contract Snapshots
Records the inputs and outputs of Python functions during a real run and creates tests from them. For other languages, AI writes the test from the source code, and Aeres tells you so.

### Integrated Debugger (DAP)
Graphical debugger for Python (needs `pip install debugpy`) with breakpoints, step-over/step-into/step-out, variable inspection, call stack navigation, and a debug console—all powered by the Debug Adapter Protocol (DAP) over WebSocket.

### Database Viewer
Open and browse `.db` and `.sqlite` files directly inside the IDE with a rich table viewer—no external tools needed.

### Live Server & Web Preview
One-click Live Server for HTML files (auto-installs via `npx`), with an embedded browser preview panel. Smart project detection: automatically uses `python manage.py runserver` for Django projects or `npm run dev` for Node.js frameworks when you hit Run.

### Command Palette & Quick Open
VS Code-style `Ctrl+Shift+P` command palette with every menu command, fuzzy file search (`Ctrl+P`), and customizable keybindings.

---

## Full Architecture

Aeres IDE utilizes a **three-layer hybrid architecture** designed for raw speed, local filesystem access, and heavy AI inference capabilities.

```mermaid
graph TD
    Dev([Developer]) -->|Edits Code| UI

    subgraph Desktop["Tauri Desktop Shell (Rust)"]
        direction TB
        UI["React + Monaco Editor<br/>xterm.js Terminals"]
        PTY["Native PTY Manager<br/>(portable-pty)"]
        FSWatcher["File System Watcher<br/>(notify crate)"]
        Diagnostics["Syntax Diagnostics<br/>(py_compile / ruff)"]
        FS["File System Bridge<br/>(read / write / glob)"]
        Sandbox["Web Preview & API Sandbox"]
    end

    subgraph Backend["Python FastAPI Backend"]
        direction TB
        API["REST API Layer<br/>(REST and WebSocket)"]
        
        subgraph Agents["AI Agent System"]
            AgentLoop["Modernize<br/>(Write-Access Agent)"]
            HealthAgent["Health Scanner Agent"]
            CodebaseAgent["RAG Codebase Agent"]
            CatalystMap["Catalyst Diagram Engine"]
            DepScanner["Dependency Scanner"]
            CausalTracer["Causal Blame Tracer"]
        end

        subgraph Intelligence["Code Intelligence"]
            LSP["LSP WebSocket Bridge"]
            RAG["RAG Engine<br/>(ChromaDB + Embeddings)"]
            AI["AI Gateway<br/>(Groq, Anthropic, OpenAI, Google,<br/>OpenRouter, Ollama)"]
            AstParser["Python AST parser"]
        end

        subgraph Services["Services"]
            GitOps["Git Operations & Smart Gitignore"]
            Perf["Temporal Profiler"]
            DBViewer["Database Viewer<br/>(SQLite)"]
            Proxy["Web Scraper / Proxy"]
        end
    end

    subgraph Security["Security Layer"]
        CORS["Per-start secret + origin check"]
        Trust["Folder trust question"]
    end

    UI <-->|Tauri IPC Commands| FS
    UI <-->|Tauri IPC| PTY
    UI <-->|Tauri IPC| FSWatcher
    UI <-->|Tauri IPC| Diagnostics
    UI <-->|HTTP + WebSocket| API
    API --> Agents
    API --> Intelligence
    API --> Services
    API --> Security

    UI -.->|OAuth Flow| Portal["Aeres Web Portal"]
    Portal -.->|Secure Token via aeres://| UI
```

### Layer Breakdown

| Layer | Technology | Role |
|-------|-----------|------|
| **Desktop Shell** | Rust + Tauri v2 | Native OS integration, PTY terminals, file watcher, syntax checking, window management |
| **Frontend UI** | React + Vite + Monaco | Code editor, terminal tabs, panels, overlays, D3 visualizations, command palette |
| **AI Backend** | Python + FastAPI + Uvicorn | All AI agents, LSP bridge, RAG engine, git operations, profiling, database viewer |
| **Authentication** | Clerk | Web portal login. The local backend does not check it; it is protected by the per-start secret below |
| **Security** | Per-start secret and origin check | Only the Aeres window can use the local backend; websites and other programs are refused |

---

## Project Structure

```
Aeres-IDE/
├── apps/
│   ├── desktop-client/          # Tauri + React frontend
│   │   ├── src/
│   │   │   ├── components/
│   │   │   │   ├── Editor/      # Monaco editor, tabs, database viewer
│   │   │   │   ├── Panels/      # Health dashboard, dependency radar, RAG chat, temporal lens
│   │   │   │   ├── Sidebar/     # File tree, search, debug, testing, extensions
│   │   │   │   ├── Overlays/    # Command palette, settings, keybindings, onboarding
│   │   │   │   ├── Terminal/    # Terminal tabs with xterm.js
│   │   │   │   ├── Debugger/    # DAP-based debugger UI
│   │   │   │   └── Git/         # Git integration UI
│   │   │   ├── store.js         # Zustand global state
│   │   │   ├── App.jsx          # Main application shell
│   │   │   └── utils/           # Project runner, language detection
│   │   └── src-tauri/
│   │       └── src/lib.rs       # Rust backend: PTY, file ops, diagnostics
│   │
│   ├── python-backend/          # FastAPI AI engine
│   │   ├── app/
│   │   │   ├── agents/          # Agentic loop, health agent, dep scanner, etc.
│   │   │   ├── api/endpoints/   # REST/WebSocket endpoint modules
│   │   │   ├── core/            # Config, security (JWT), file watcher
│   │   │   ├── rag_engine/      # ChromaDB vector store, AI gateway
│   │   │   └── scrapers/        # Documentation scraper with cron
│   │   └── main.py              # Uvicorn entry point
│   │
│   └── web-frontend/            # Public web portal (auth + landing)
│
├── build_aeres.ps1              # One-click production build script
└── README.md
```

---

## Getting Started

### Prerequisites

Install these **before** running the setup steps (open a new terminal afterward so `PATH` updates):

- **Git** — [git-scm.com/downloads](https://git-scm.com/downloads)
- **Node.js 20.19+ or 22.12+** (with npm; the build tools need it) — [nodejs.org](https://nodejs.org/)
- **Python 3.11–3.13** — [python.org/downloads](https://www.python.org/downloads/) (*Windows: check "Add Python to PATH"*. On 3.14+, use [uv](https://docs.astral.sh/uv/) or `py -3.12`.)
- **Rust & Cargo** — [rustup.rs](https://rustup.rs/) (or on Windows: `winget install --id Rustlang.Rustup -e`)
- **Tauri OS requirements** — see [Tauri v2 Prerequisites](https://v2.tauri.app/start/prerequisites/):
  - *Windows:* **C++ Build Tools** ([download](https://visualstudio.microsoft.com/visual-cpp-build-tools/), check **"Desktop development with C++"**) and [WebView2 Runtime](https://developer.microsoft.com/en-us/microsoft-edge/webview2/) (pre-installed on Windows 10/11).
  - *macOS:* `xcode-select --install`
  - *Linux:* WebKit/GTK dev packages for your distro
- **API Keys:** a key of any supported AI service, for example a free one from [Groq](https://console.groq.com/keys) (not needed with Ollama), and [Clerk](https://dashboard.clerk.com/) (only for Web Portal login).

Quick check (run in a new terminal; works in Windows PowerShell too):
```bash
git --version; node -v; npm -v; python --version; cargo --version; rustc --version
```

### Setup Instructions

1. **Clone the repo**
   ```bash
   git clone https://github.com/LAN-SHLOK/Aeres-IDE.git
   cd Aeres-IDE
   ```

2. **Set up the Python backend** (the short way, on any system: `npm run setup`, which runs `npm install` too)
   ```powershell
   cd apps/python-backend
   python -m venv venv
   .\venv\Scripts\Activate.ps1   # PowerShell (CMD: venv\Scripts\activate.bat | Git Bash: source venv/Scripts/activate | macOS/Linux: source venv/bin/activate)
   pip install -r requirements.txt
   cd ../..                      # Go back to the root Aeres-IDE folder
   ```
   *(If your Python is 3.14+, use `uv venv --python 3.12 --seed venv` and `uv pip install --python venv\Scripts\python.exe -r requirements.txt`. Optional: `playwright install chromium` for the background doc scraper.)*

3. **Add your `.env` files** *(save as UTF-8 on Windows — avoid PowerShell `echo ... > .env`)*

   - **`apps/python-backend/.env`**
     ```env
     GROQ_API_KEY=your_groq_key         # optional: you can also choose a service and key in Settings > AI
     # Optional overrides (have defaults): BACKEND_PORT, CHROMA_DB_PATH,
     # EMBEDDING_CACHE, EMBEDDING_MODEL, GROQ_MODEL, GROQ_CHAT_MODEL,
     # GROQ_FAST_MODEL, GROQ_VISION_MODEL
     ```
   - **`apps/web-frontend/.env.local`**
     ```env
     VITE_CLERK_PUBLISHABLE_KEY=pk_test_your_clerk_key
     VITE_API_URL=http://127.0.0.1:8008
     VITE_GITHUB_REPO=LAN-SHLOK/Aeres-IDE
     ```
   - **`apps/desktop-client/.env`** *(optional)*
     ```env
     VITE_WEB_URL=http://localhost:5173   # use your local login page
     ```

4. **Create the backend resource placeholder (first-time clone only)**

   Tauri checks this gitignored path even in dev mode:
   ```powershell
   # Windows (PowerShell, from repo root)
   New-Item -ItemType Directory -Force "apps/desktop-client/src-tauri/resources/backend" | Out-Null
   New-Item -ItemType File -Force "apps/desktop-client/src-tauri/resources/backend/.gitkeep" | Out-Null
   ```
   ```bash
   # macOS / Linux (from repo root)
   mkdir -p apps/desktop-client/src-tauri/resources/backend
   touch apps/desktop-client/src-tauri/resources/backend/.gitkeep
   ```

5. **Install packages and start everything (from the root `Aeres-IDE/` folder)**
   ```bash
   npm install
   npm run dev:all
   ```
   This starts the **backend** (`http://127.0.0.1:8008`), **web portal**, and **desktop app** together. You can also run them separately with `npm run dev:backend`, `npm run dev:web`, or `npm run dev:desktop`.

   *(To check only the frontend without Rust, run `npm run build:web` and `npm run build:ui --workspace=aeres-desktop-client`.)*

### Quick Troubleshooting

- **`cargo metadata ... program not found`** → Install Rust from [rustup.rs](https://rustup.rs/) and **open a new terminal**.
- **`linker link.exe not found` (Windows)** → Install [C++ Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) with **"Desktop development with C++"**.
- **`npm run dev:all` fails with script not found** → Make sure you are in the root `Aeres-IDE/` folder (`cd ../..`).
- **Missing `resources/backend/**/*`** → Run step 4 above (or `.\build_aeres.ps1` for a real build).
- **Port `8008` already in use** → Stop any manually started backend before running `npm run dev:all`.
- **Login "Open Aeres IDE" button does nothing** → Both the **downloaded installer** (new builds) and **running locally** (`npm run dev:all`) now register the `aeres://` link automatically when the app starts — no manual setup needed. Only the older `v0.1.0` installer had a config bug that broke it.

---

## Building for Production (Standalone Executable)

You can package the entire IDE (including the Python AI engine) into a Windows installer using the automated build script.

```powershell
# In the root of the repository
.\build_aeres.ps1
```
This script uses PyInstaller to compile the backend, bundles it as a Tauri resource, and automatically runs the Tauri release pipeline to generate your `.msi` and `.exe` installers.

---

## Key Workflows & New Features

Aeres IDE is designed around several core developer workflows that leverage our new feature set:

### 1. Catalyst (Repository Intelligence)
Aeres includes a powerful **Catalyst** feature designed for rapid project onboarding and understanding:
* **Ingestion:** Simply provide a GitHub Repository URL along with your natural language query.
* **Architecture Generation:** Catalyst instantly analyzes the repo and generates a visual architecture diagram of the codebase.
* **Targeted Code Discovery:** Along with the diagram, Catalyst intelligently surfaces only the specific code files you need to review based on your query, cutting out all the noise.

### 2. Autonomous Agent Workflow
Aeres separates intelligent analysis from autonomous execution to keep you safely in control:
* **Health Scanner (Read-Only):** The scanner analyzes your entire workspace for deprecated APIs, security flaws, and code smells, giving you a comprehensive report of issues. It does *not* modify your code.
* **Modernize (Write-Access):** Rewrites files after you approve the plan, and shows the changes as diffs.
* **Agent (Write-Access, asks first):** Can edit files and run commands. You approve each one.

### 3. Smart Gitignore & Extensions
Aeres features a rich extension ecosystem right out of the box:
* **Smart Gitignore:** Automatically scans your project's technology stack and instantly generates or updates the perfect `.gitignore` file, stripping out binary blobs, test caches, and OS junk to keep your repo pristine.
* **Built-in Support:** Docker and Tailwind CSS config generators, Vim keybindings, and inline Git blame are available from the Extensions panel.

### 4. Context-Aware Codebase Q&A (RAG)
When working in a massive, unfamiliar codebase:
* The Python backend automatically chunks and embeds your project files (by function for Python, in blocks of 50 lines for other languages).
* It stores these embeddings locally in **ChromaDB**.
* You can ask questions like *"Where is the auth middleware defined?"* and the AI will answer using the code it found. Check important answers, because AI can be wrong.

### 5. Visual Architecture Mapping
Understanding project structure is no longer just reading folders:
* We integrated **D3.js** to generate interactive Workspace Sunburst charts.
* You can visually explore the dependency tree of your project, zooming into specific modules to see how they interlock, making onboarding onto new codebases instantly intuitive.

### 6. Seamless Web Development
* **Live Server:** Right-click any HTML file to instantly spin up a local server.
* **Web Preview Panel:** Aeres features a built-in browser preview panel, allowing you to see your React or HTML changes update in real-time alongside your code, without ever switching windows.

### 7. Standalone Desktop Experience
* Despite heavy AI and Python backend requirements, Aeres ships as one Windows installer built with Tauri and PyInstaller. No Docker containers or setup scripts: the editor, terminal and AI backend are included.
* **What needs internet:** AI features call the service you choose with your own API key (Ollama runs on your PC), login uses the web portal, and the first codebase Q&A downloads a small embedding model.
* **What needs extra tools:** language features use the toolchains on your machine: Node.js for JavaScript/TypeScript (the language server itself is included), Python with `debugpy` for Python debugging, and `gopls`, `rust-analyzer` or `clangd` for Go, Rust and C/C++.

---

## Engineering Challenges & Solutions

Building a full IDE from scratch surfaces brutal, real-world bugs that no tutorial prepares you for. This section documents the critical issues we encountered during development and the engineering decisions made to solve them—written from a human debugging perspective.

### 1. D3.js vs React DOM Collisions

**Problem:** We heavily utilize `d3` for complex architecture visualizations (like the Workspace Sunburst). However, both React and D3 are designed to have absolute control over the DOM, leading to severe rendering conflicts and duplicated SVG elements when state changed.

**Root Cause:** React's Virtual DOM diffing algorithm overwrites D3's direct DOM manipulations whenever the parent component re-renders.

**Fix:** We implemented a strict "handoff" architecture. React renders a single, empty `<svg>` container and attaches a `useRef`. Inside a `useEffect` hook, we hand that reference over to D3, allowing D3 to take full control of rendering the visualization *inside* that specific container, while React is instructed to ignore it.

---

### 2. Web Preview Component Lifecycle Leaks

**Problem:** Users reported memory spikes and sluggish performance after toggling the Web Preview sandbox panel open and closed multiple times. 

**Root Cause:** The Web Preview component attaches `window.addEventListener('message')` to communicate with the injected iframe. When the panel was unmounted, the event listeners were never removed, creating thousands of zombie listeners piling up in memory.

**Fix:** We strictly enforced cleanup functions in all `useEffect` hooks across the UI. Now, whenever the Web Preview unmounts, the cleanup function fires `window.removeEventListener()`, instantly garbage collecting the old listeners.

---

### 3. Massive File Tree Performance Bottlenecks

**Problem:** Opening a large project like a `node_modules` folder would freeze the React frontend completely. The entire DOM tree was trying to render thousands of file nodes simultaneously.

**Root Cause:** The file scanner returned every file, and the tree tried to show them all.

**Fix:** The Rust file scanner skips heavy folders such as `node_modules` and stops at 10,000 entries.

---

### 4. CORS Wildcard: The Silent Security Hole

**Problem:** During local testing, the backend was configured with `allow_origins=["*"]`, meaning *any website on the internet* could make requests to the local IDE backend.

**Risk:** If a developer had the IDE running locally and visited a malicious website in their browser, that site's JavaScript could silently read the developer's source code or exfiltrate API keys via local endpoints.

**Fix:** The backend accepts only the Tauri window's own origin. CORS alone does not stop WebSockets or other programs, so the app also creates a new secret at every start and the backend refuses requests without it.

---

## Security Model

| Concern | Mitigation |
|---------|-----------|
| **Backend access** | Listens on `127.0.0.1` only. HTTP and WebSocket requests need the Tauri origin and a secret created at every start |
| **Keys and login** | AI key, Git token and login are kept in the system password store (Windows Credential Manager). A `.env` or `config.env` file you create yourself is plain text |
| **AI agent** | File access stays inside the open project. Edits and commands need your approval |
| **Web content** | AI replies are cleaned before display, and a content security policy blocks injected scripts |
| **Extensions** | Ask for permission before their code runs for the first time |

Aeres is not a sandbox: the terminal, Run, the debugger and extensions use your own permissions. Open only projects you trust.

---

## Contributing
Contributions, issues, and feature requests are welcome!

## License

MIT, see [LICENSE](LICENSE).

---
<div align="center">
  Built by LAN-SHLOK
</div>
