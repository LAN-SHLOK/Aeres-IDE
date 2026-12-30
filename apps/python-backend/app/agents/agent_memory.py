"""Keep the agent's conversation small enough for the AI, without losing track of the work."""

import json

from app.rag_engine.ai_client import estimate_tokens

PROGRESS = "[Progress so far. These steps are finished, do not repeat them]\n"
SHORT = 200


def _shorten(value):
    if isinstance(value, str):
        return value if len(value) <= SHORT else value[:SHORT // 2] + " ...[shortened]"
    if isinstance(value, list):
        return [_shorten(v) for v in value]
    if isinstance(value, dict):
        return {k: _shorten(v) for k, v in value.items()}
    return value


def _shorten_message(message: dict) -> None:
    if message["role"] == "tool" and len(message["content"]) > SHORT:
        message["content"] = message["content"][:SHORT] + "\n[Shortened to save space. Run the tool again if you need this.]"
    for call in message.get("tool_calls") or []:
        try:
            arguments = json.loads(call["function"]["arguments"])
        except ValueError:
            arguments = {}
        call["function"]["arguments"] = json.dumps(_shorten(arguments))


def fit_history(messages: list, task: int, log: list, budget: int) -> None:
    """Shrink `messages` in place to about `budget` tokens. `task` is the index of the user's request.

    The oldest results are shortened first. If that is not enough, the oldest steps are replaced
    by a list of what was done. The newest step always stays complete.
    """
    def too_big():
        return estimate_tokens(messages) > budget

    def last_step():
        return max((i for i, m in enumerate(messages) if m["role"] == "assistant"), default=len(messages))

    for i in range(task + 1, last_step()):
        if not too_big():
            return
        _shorten_message(messages[i])

    while too_big():
        first = task + 1
        if first < len(messages) and str(messages[first]["content"]).startswith(PROGRESS):
            first += 1
        if first >= last_step():
            break
        end = first + 1
        while end < last_step() and messages[end]["role"] != "assistant":
            end += 1
        del messages[first:end]
        note = {"role": "user", "content": PROGRESS + "\n".join(f"- {line}" for line in log[-20:])}
        if first > task + 1:
            messages[task + 1] = note
        else:
            messages.insert(task + 1, note)

    # Earlier chat is worth less than the current task
    while too_big() and task > 1:
        del messages[1]
        task -= 1
