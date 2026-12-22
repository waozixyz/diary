"""Type without a pause for 30 s, kill Diary hard, and check what was saved.

Usage: check-typing-save.py COMMAND...   (e.g. ../../ziran/ziran run build/diary.zx)

Runs the portable image on a private X server with a new journal. Diary saves
at most two seconds after the first unsaved edit, also while typing goes on,
so after SIGKILL the journal queued for sync must hold everything typed up to
two seconds before, plus one second for the keys still in the X queue.
"""
import os
from pathlib import Path
import select
import signal
import subprocess
import sys
import tempfile
import time

from journal_outbox import stored

TYPING = 30.0
SAVED_WITHIN = 2.0
KEY_QUEUE = 1.0


def main(command):
    env = dict(os.environ, HARMONY_DESKTOP_RECOVERY='0', XMODIFIERS='@im=none',
               LIBGL_ALWAYS_SOFTWARE='1')
    for key in ('DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'DBUS_SESSION_BUS_ADDRESS'):
        env.pop(key, None)
    # The runner finds libcurl and SQLite under the real home's ~/.local.
    local = Path.home() / '.local'
    env.setdefault('PKG_CONFIG_PATH', str(local / 'lib' / 'pkgconfig'))
    env.setdefault('LD_LIBRARY_PATH', str(local / 'lib'))
    env.setdefault('SQLITE_HOME', str(local / 'sqlite3'))
    with tempfile.TemporaryDirectory(prefix='diary-typing-') as folder:
        root = Path(folder)
        env.update(HOME=folder, ZX_NAMESPACE_ROOT=folder, XDG_CONFIG_HOME=folder,
                   XDG_CACHE_HOME=folder, XDG_DATA_HOME=folder)
        with subprocess.Popen(['Xvfb', '-displayfd', '1', '-screen', '0', '1024x900x24',
                               '-nolisten', 'tcp'], env=env, stdout=subprocess.PIPE) as display:
            try:
                assert select.select([display.stdout], [], [], 10)[0], 'Xvfb did not start'
                number = display.stdout.readline().decode().strip()
                assert number.isdigit()
                env['DISPLAY'] = ':' + number

                def x(*args, timeout=12):
                    return subprocess.check_output(['xdotool', *args], env=env, text=True,
                                                   timeout=timeout).strip()

                app = subprocess.Popen(command, env=env, start_new_session=True)
                try:
                    window = x('search', '--sync', '--onlyvisible', '--name', '^Diary$',
                               timeout=180).splitlines()[0]
                    x('windowsize', '--sync', window, '390', '780', 'windowfocus', window)
                    time.sleep(1.5)
                    x('mousemove', '--window', window, '48', '193', 'click', '1')
                    time.sleep(.5)
                    sent = []  # (time the chunk's keys were sent, text typed so far)
                    typed = ''
                    start = time.monotonic()
                    n = 0
                    while time.monotonic() - start < TYPING:
                        n += 1
                        chunk = 'w%03d ' % n
                        x('type', '--delay', '30', chunk)
                        typed += chunk
                        sent.append((time.monotonic(), typed))
                    assert app.poll() is None, 'Diary ended while typing'
                    os.killpg(app.pid, signal.SIGKILL)
                    killed = time.monotonic()
                    app.wait(timeout=10)
                finally:
                    if app.poll() is None:
                        os.killpg(app.pid, signal.SIGKILL)
                        app.wait()
            finally:
                display.terminate()
        saved = stored(root) or ''
        due = ''
        for when, text in sent:
            if when <= killed - SAVED_WITHIN - KEY_QUEUE:
                due = text
        assert typed.startswith(saved), 'saved text was never typed: %r' % saved[-80:]
        lost = [when for when, text in sent if len(text) > len(saved)]
        oldest = killed - lost[0] if lost else 0.0
        print('typed %d chars in %.0f s; saved %d, oldest unsaved typed %.1f s before the kill'
              % (len(typed), TYPING, len(saved), oldest), flush=True)
        assert saved.startswith(due) and len(saved) >= len(due), \
            'lost text typed more than %.0f s before the kill: saved %d of %d chars' % (
                SAVED_WITHIN + KEY_QUEUE, len(saved), len(due))
        print('PASS continuous typing saved up to %.0f s before a hard kill'
              % (SAVED_WITHIN + KEY_QUEUE), flush=True)


if __name__ == '__main__':
    assert len(sys.argv) > 1, __doc__
    main(sys.argv[1:])
