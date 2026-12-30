"""Code help over /api/lsp/ws (Python through Jedi, JS/TS through the bundled language server)."""
import json
import shutil

import pytest
from fastapi.testclient import TestClient

from app.api.endpoints import lsp_ws
from app.server import app


def ask(ws, **msg):
    ws.send_text(json.dumps({"id": 1, **msg}))
    return json.loads(ws.receive_text())


# RUN-31: Monaco counts an emoji as two columns, Jedi as one character
@pytest.mark.skipif(not lsp_ws.JEDI_AVAILABLE, reason="jedi is not installed")
def test_python_help_works_after_an_emoji(tmp_path):
    path = tmp_path / "emoji.py"
    code = 'import os\nlabel = "🎉 ünïcode"; os.pa'
    path.write_text(code, encoding="utf-8")
    # The cursor after "os.pa", counted the way the editor counts (UTF-16, 1-based)
    column = len(code.splitlines()[1].encode("utf-16-le")) // 2 + 1
    with TestClient(app).websocket_connect("/api/lsp/ws") as ws:
        answer = ask(ws, type="completion", path=str(path), root=str(tmp_path), content=code, line=2, column=column)
        assert answer["type"] == "completion_result"
        assert "path" in [c["label"] for c in answer["completions"]]
        # The connection is still open for the next question
        assert ask(ws, type="hover", path=str(path), root=str(tmp_path), content=code, line=1, column=8)["type"] == "hover_result"


@pytest.mark.parametrize("line, utf16_column, expected", [
    ("abc", 3, 2),               # plain text
    ("🎉x", 3, 1),               # an emoji is 2 editor columns, 1 character
    ("日本語x", 3, 2),            # other characters are 1 and 1
    ("ab", 50, 2),               # past the end stays at the end
])
def test_editor_columns_become_characters(line, utf16_column, expected):
    assert lsp_ws.utf16_to_char_index(line, utf16_column) == expected


def test_failure_logs_never_break_on_non_english_text(capsys, monkeypatch):
    def broken_print(*args, **kwargs):
        text = " ".join(map(str, args))
        text.encode("cp1252")  # what a Windows console does; raises for 🎉
    monkeypatch.setattr("builtins.print", broken_print)
    lsp_ws.log_failure("completion", ValueError("bad 🎉 日本"))  # must not raise


# RUN-36: after another program changes a file, Go to Definition must use the new text
@pytest.mark.skipif(not shutil.which("node") or lsp_ws.typescript_server()[0] is None, reason="Node.js or the bundled TypeScript server is missing")
def test_definition_follows_changes_made_by_other_programs(tmp_path):
    lib = tmp_path / "lib.ts"
    main = tmp_path / "main.ts"
    lib.write_text("export function helper() { return 1 }\n", encoding="utf-8")
    main_code = 'import { helper } from "./lib"\nhelper()\n'
    main.write_text(main_code, encoding="utf-8")
    (tmp_path / "tsconfig.json").write_text('{"compilerOptions": {"strict": true}}', encoding="utf-8")

    def definition(ws, path, code, line, column):
        return ask(ws, type="definition", path=str(path), root=str(tmp_path), content=code, line=line, column=column)

    with TestClient(app).websocket_connect("/api/lsp/ws") as ws:
        # The user opens lib.ts in the editor, then main.ts
        definition(ws, lib, lib.read_text(), 1, 18)
        first = definition(ws, main, main_code, 2, 2)
        assert [loc["line"] for loc in first["locations"]] == [1]

        # Another program adds lines at the top of lib.ts
        lib.write_text("// added\n// by\n// git\nexport function helper() { return 1 }\n", encoding="utf-8")
        import time
        for _ in range(20):  # the server notices the change on disk
            after = definition(ws, main, main_code, 2, 2)
            if [loc["line"] for loc in after["locations"]] == [4]:
                break
            time.sleep(0.5)
        assert [loc["line"] for loc in after["locations"]] == [4], after
