import { openTerminal, quote } from './terminalActions.js'

// Runs a Python file as usual and writes the calls of its own functions to .aeres/observations.json
const RECORDER = `
import ast, copy, json, os, sys

target = os.path.abspath(sys.argv[1])
store = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'observations.json')
sys.argv = sys.argv[1:]
sys.path.insert(0, os.path.dirname(target))
module = {'__name__': '__main__', '__file__': target, '__builtins__': __builtins__}
running, calls = {}, {}
MAX_CALLS = 50

def literal(value):
    """The value as Python source, or None when a test could not write it down."""
    try:
        text = repr(value)
        return text if len(text) < 2000 and ast.literal_eval(text) == value else None
    except Exception:
        return None

def watch(frame, event, arg):
    code = frame.f_code
    if event == 'call':
        function = module.get(code.co_name)
        # Only plain functions of this file: no methods, inner functions, generators or *args
        if code.co_filename != target or getattr(function, '__code__', None) is not code: return
        if code.co_flags & 0x2AC or code.co_kwonlyargcount: return
        args = [literal(frame.f_locals.get(n)) for n in code.co_varnames[:code.co_argcount]]
        if None not in args and len(calls.get(code.co_name, {})) < MAX_CALLS:
            running[frame] = args
            return trace_lines

def trace_lines(frame, event, arg):
    # Lines only matter after an error: one more line means the function caught it
    frame.f_trace_lines = event == 'exception'
    if event == 'exception':
        errors[frame] = arg[0].__name__
    elif event == 'line' and frame in errors:
        caught.add(frame)
    elif event == 'return' and frame in running:
        args, error = running.pop(frame), errors.pop(frame, None)
        if frame in caught:
            caught.discard(frame)
            if arg is None: return trace_lines  # returned None or raised again: not clear which
        result = {'args': args, 'error': error} if error and arg is None else {'args': args, 'output': literal(arg)}
        if 'output' in result and result['output'] is None: return trace_lines
        known = calls.setdefault(frame.f_code.co_name, {})
        key = json.dumps(args)
        # Same input, other result (time, random numbers): a test of it would fail
        known[key] = None if key in known and known[key] != result else result
    return trace_lines

errors, caught = {}, set()
try:
    with open(target, 'rb') as f: code = compile(f.read(), target, 'exec')
    sys.settrace(watch)
    exec(code, module)
finally:
    sys.settrace(None)
    try:
        with open(store, encoding='utf-8') as f: data = json.load(f)
    except Exception: data = {}
    data[target] = {name: [c for c in found.values() if c] for name, found in calls.items()}
    with open(store, 'w', encoding='utf-8') as f: json.dump(data, f)
    print('[Aeres] Recorded', sum(len(c) for c in data[target].values()), 'different calls')
`.trim().replace(/[ \t]+$/gm, '')

export async function recordCalls(filePath, rootPath) {
  const e = window.electron
  await e.fs.createFolder(`${rootPath}/.aeres`)
  const recorder = `${rootPath}/.aeres/record_calls.py`
  await e.fs.writeFile(recorder, RECORDER)
  await openTerminal({ name: 'Record a run', cwd: rootPath, command: `python ${quote(recorder)} ${quote(filePath)}` })
}
