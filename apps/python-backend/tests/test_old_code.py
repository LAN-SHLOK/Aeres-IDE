import pytest

from app.agents.anomaly_detector import traverse_and_flag, without_comments


@pytest.mark.parametrize("language, code, lines", [
    ("python", '"""os.system( in a docstring"""\n# os.system("x")\nos.system("# not a comment")  # os.popen(\n', [3]),
    ("javascript", '/* util.isArray(a)\n util.isArray(b) */\nconst u = "http://x"; util.isArray(c) // util.isArray(d)\n', [3]),
    ("rust", "// try!(a)\nfn f<'a>() { try!(b); }\n", [2]),
])
def test_old_functions_in_comments_are_not_reported(language, code, lines):
    assert sorted({f.line_number for f in traverse_and_flag(code, language)}) == lines


def test_lines_keep_their_length():
    code = "a = 'it''s' # x\n\n'''doc\nmore''' b"
    assert [len(line) for line in without_comments(code, "python")] == [len(line) for line in code.split("\n")]
