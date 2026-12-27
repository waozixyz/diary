"""Read the journal text Diary queued for sync in a private test profile.

Used by the standalone editor runner and by Breeze's embedded Diary check.
`journal_outbox.py run PROFILE RETURNS_DIR COMMAND...` drives the shared
paragraph-returns steps over the command's standard input and output.
"""
import json
from pathlib import Path
import re
import select
import subprocess
import sys
import time


def stored(root):
    """The latest queued Diary entry text, or None before the first save."""
    for path in Path(root).rglob('*-pending-v1.json'):
        writes = json.loads(path.read_bytes())['writes']
        cells = {row['id']: json.loads(json.loads(row['document'])['document'])['value']
                 for row in writes if row['id'].startswith('cell.diary.')}
        for key in reversed(cells):
            if key.startswith('cell.diary.file.'):
                manifest = json.loads(cells[key])
                prefix = 'cell.diary.chunk.' + manifest['hash'] + '.'
                raw = b''.join(bytes.fromhex(cells[prefix + str(i)]) for i in range(manifest['count']))
                assert len(raw) == manifest['size']
                return json.loads(raw)['text']
    return None


def outbox(root):
    """Exact bytes of every pending sync file, to detect any new write."""
    return {str(path): path.read_bytes() for path in sorted(Path(root).rglob('*-pending-v1.json'))}


def saved_versions(root):
    """Every entry text queued since the last acknowledgement.

    A newer save replaces the day's file row, but chunk rows are keyed by the
    content hash, so each saved version stays recoverable until sync.
    """
    versions = set()
    for path in Path(root).rglob('*-pending-v1.json'):
        chunks = {}
        for row in json.loads(path.read_bytes())['writes']:
            if row['id'].startswith('cell.diary.chunk.'):
                digest, index = row['id'][len('cell.diary.chunk.'):].rsplit('.', 1)
                value = json.loads(json.loads(row['document'])['document'])['value']
                chunks.setdefault(digest, {})[int(index)] = value
        for parts in chunks.values():
            raw = b''.join(bytes.fromhex(parts[i]) for i in range(len(parts)))
            versions.add(json.loads(raw)['text'])
    return versions


def check_returns(step, root, folder):
    """Run paragraph-returns.h through step(key, timeout) and check each save.

    Diary saves two seconds after the last edit. Each target's edits must stay
    within that window. A paragraph break, a partial composition or any other
    transient text is never saved. Returns and Backspaces that restore the
    entry write nothing; the input-method round may save only at the pause
    between targets and saves its final text once.
    """
    folder = Path(folder)

    def burst(line, start):
        assert line.startswith(start), line
        gap = float(re.search(r'max edit gap (\d+) ms', line).group(1))
        assert gap < 1800, 'edits paused %d ms, long enough for an autosave' % gap

    assert step('r', 30).startswith('pasted 48 paragraphs')
    paste = (folder / 'paste.txt').read_bytes().decode()
    for _ in range(100):
        if stored(root) == paste:
            break
        time.sleep(.1)
    assert stored(root) == paste, 'pasted entry was not saved'
    baseline = saved_versions(root)
    before = outbox(root)
    burst(step('s', 120), 'returns keys restored the entry')
    assert outbox(root) == before, 'saved while restoring the entry'
    time.sleep(3)
    assert outbox(root) == before, 'an unchanged entry was saved again'
    burst(step('i', 120), 'returns ime kept 3 words')
    expected = (folder / 'expected.txt').read_bytes().decode()
    quiet = {(folder / ('quiet-%d.txt' % i)).read_bytes().decode() for i in (1, 2)}
    for _ in range(200):
        if stored(root) == expected:
            break
        time.sleep(.05)
    assert stored(root) == expected, 'input-method edits were not saved exactly'
    after = outbox(root)
    time.sleep(2.5)
    assert outbox(root) == after, 'the final entry was saved more than once'
    extra = saved_versions(root) - baseline
    assert expected in extra and extra <= quiet | {expected}, \
        'a transient entry was saved: %r' % [text[-120:] for text in extra - quiet - {expected}]
    print('paragraph returns saved %d pause point(s) and the final entry once'
          % len(extra - {expected}), flush=True)


REFUSE = str(Path(__file__).resolve().parents[3] / 'ziran/ziran/tools/refuse-user-data')


def run(root, folder, command):
    """Drive a test image that reads steps from stdin after printing 'ready'."""
    with subprocess.Popen([REFUSE, *command], stdin=subprocess.PIPE, stdout=subprocess.PIPE) as app:
        def line(timeout):
            deadline = time.monotonic() + timeout
            while True:
                left = deadline - time.monotonic()
                assert left > 0 and select.select([app.stdout], [], [], left)[0], 'no reply'
                text = app.stdout.readline().decode()
                assert text, 'test image exited'
                text = text.strip()
                print(text, flush=True)
                if text:
                    return text

        def step(key, timeout):
            app.stdin.write(key.encode() + b'\n')
            app.stdin.flush()
            return line(timeout)

        try:
            while line(240) != 'ready':
                pass
            check_returns(step, root, folder)
            app.stdin.write(b'q\n')
            app.stdin.flush()
            assert line(30) == 'Embedded Diary returns passed'
            assert app.wait(timeout=60) == 0
        finally:
            if app.poll() is None:
                app.kill()


if __name__ == '__main__':
    assert sys.argv[1] == 'run' and len(sys.argv) > 4, __doc__
    run(sys.argv[2], sys.argv[3], sys.argv[4:])
