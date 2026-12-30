# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

(Rendered in a Tauri v2 desktop window on Windows first; macOS and Linux builds exist. The window is frameless, so the app draws its own title bar.)

## Users
Students and people new to programming come first: they open a folder, ask the AI what the code does, and learn by fixing and running it. Working developers are the second audience: the same tools must stay reachable from the keyboard without getting in the way. (Confirmed by the team, 2026-12-30: "both, student-first".)

## Product Purpose
Aeres IDE is a local-first code editor where an AI agent can read, explain, edit and run the project, always with the user's approval, and where views explain how the code fits together. Success: a student opens a project, understands it and changes it confidently without leaving the IDE.

## Positioning
The agent works inside the user's own project on their own PC, with whichever AI service they choose (Groq, OpenAI, Anthropic, Gemini, OpenRouter, Ollama or another OpenAI-compatible service), and every file change or command waits for an approval. Code-understanding views (Catalyst repository import, Causal Map, Temporal Lens, Dependency Radar, Architecture view) feed the same chat. (The team delegated the choice of centre: the agent is the centre, understanding views support it.)

## Operating Context
- Open a folder, trust it, browse in the Explorer, edit in Monaco, run in the integrated terminal, debug Python with debugpy.
- Chat mode answers questions about the project; Agent mode plans and acts with approvals (accept/reject per change).
- Git panel for commit, push, pull, branches; Health scan; Focus Sessions save and restore a workspace.
- Used on laptops (often at 125-150% Windows scaling) and shown on projectors at an AI conference talk.

## Capabilities and Constraints
- React + Tailwind + Monaco + xterm + zustand front end; FastAPI Python backend; Rust/Tauri shell.
- Nine colour themes exist; the "Cutie" themes (cutie-dark, cutie-light) are the brand look and must be kept, cleaned rather than replaced (confirmed 2026-12-30).
- Must not look like an existing IDE (VS Code, Zed, JetBrains, Cursor).
- Login is required (Clerk); the AI provider is chosen by the user in Settings > AI.

## Brand Commitments
- Name: Aeres IDE. Logo: glass cube with a glowing agent inside (src-tauri/icons/source/aeres-core.svg).
- Animated splash where the agent becomes the dot on the "i" of "ae·reside"; tagline "Intelligence that resides in your code."
- Violet and pink palette; playful "Cutie" identity.

## Evidence on Hand
- Real features only; no customer quotes, usage numbers or benchmarks exist and none may be invented.

## Product Principles
1. The agent never acts without the user seeing and approving it.
2. A beginner can find every feature without knowing its name or shortcut.
3. The code is the largest thing on screen; tools make room for it.
4. Honest status: say what is happening and why something failed.

## Accessibility & Inclusion
Readable on projectors and at 125-150% scaling: text contrast at WCAG AA, no meaning carried by colour alone, every icon button named, keyboard reachable.
