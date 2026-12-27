"""Type without a pause, kill Diary hard, start it again and check what it kept.

Usage: check-typing-save.py [--kill-rounds N] COMMAND...
       (e.g. ../../ziran/ziran/ziran run build/diary.zx)

Runs the portable image on a private X server with a new journal. While typing
goes on, Diary writes a draft of the open day at most two seconds after the
first change the draft does not hold yet. After SIGKILL, the next start turns
the draft into a version, so the journal queued for sync must hold everything
typed up to two seconds before the kill, plus one second for the keys still in
the X queue.

With --kill-rounds, each round kills Diary at a random moment around its first
and second draft write instead, while a draft may be on its way to the disk.
The next start must open the journal with exactly a prefix of what was typed.
"""
import os
from pathlib import Path
import random
import select
import signal
import subprocess
import sys
import tempfile
import time

from journal_outbox import stored

REFUSE = str(Path(__file__).resolve().parents[3] / 'ziran/ziran/tools/refuse-user-data')

TYPING = 30.0
SAVED_WITHIN = 2.0
KEY_QUEUE = 1.0
RECOVERY = 6.0


def private_env(folder):
    env = dict(os.environ, HARMONY_DESKTOP_RECOVERY='0', XMODIFIERS='@im=none',
               LIBGL_ALWAYS_SOFTWARE='1')
    for key in ('DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'DBUS_SESSION_BUS_ADDRESS'):
        env.pop(key, None)
    # The runner finds libcurl and SQLite under the real home's ~/.local.
    local = Path.home() / '.local'
    env.setdefault('PKG_CONFIG_PATH', str(local / 'lib' / 'pkgconfig'))
    env.setdefault('LD_LIBRARY_PATH', str(local / 'lib'))
    env.setdefault('SQLITE_HOME', str(local / 'sqlite3'))
    env.update(HOME=folder, ZX_NAMESPACE_ROOT=folder, XDG_CONFIG_HOME=folder,
               XDG_CACHE_HOME=folder, XDG_DATA_HOME=folder)
    return env


class Diary:
    """Diary on one private X server; start() and kill() may repeat."""

    def __init__(self, command, env):
        self.command, self.env, self.app = command, env, None

    def x(self, *args, timeout=12):
        return subprocess.check_output(['xdotool', *args], env=self.env, text=True,
                                       timeout=timeout).strip()

    def start(self):
        self.app = subprocess.Popen([REFUSE, *self.command], env=self.env, start_new_session=True)
        window = self.x('search', '--sync', '--onlyvisible', '--name', '^Diary$',
                        timeout=180).splitlines()[0]
        self.x('windowsize', '--sync', window, '390', '780', 'windowfocus', window)
        time.sleep(1.5)
        return window

    def kill(self):
        if self.app is not None and self.app.poll() is None:
            os.killpg(self.app.pid, signal.SIGKILL)
            self.app.wait(timeout=10)
        self.app = None

    def type_for(self, window, seconds):
        """Type numbered words; return (text, [(time sent, text so far)])."""
        self.x('mousemove', '--window', window, '48', '193', 'click', '1')
        time.sleep(.5)
        typed, sent = '', []
        start = time.monotonic()
        while time.monotonic() - start < seconds:
            chunk = 'w%03d ' % (len(sent) + 1)
            self.x('type', '--delay', '30', chunk)
            typed += chunk
            sent.append((time.monotonic(), typed))
        assert self.app.poll() is None, 'Diary ended while typing'
        return typed, sent

    def recover(self, root):
        """Start again, let the draft become a version, and read the journal."""
        self.start()
        time.sleep(RECOVERY)
        assert self.app.poll() is None, 'Diary ended after a restart'
        self.kill()
        return stored(root) or ''


def with_display(env, body):
    with subprocess.Popen(['Xvfb', '-displayfd', '1', '-screen', '0', '1024x900x24',
                           '-nolisten', 'tcp'], env=env, stdout=subprocess.PIPE) as display:
        try:
            assert select.select([display.stdout], [], [], 10)[0], 'Xvfb did not start'
            number = display.stdout.readline().decode().strip()
            assert number.isdigit()
            env['DISPLAY'] = ':' + number
            return body()
        finally:
            display.terminate()


def continuous(command):
    with tempfile.TemporaryDirectory(prefix='diary-typing-') as folder:
        root = Path(folder)
        diary = Diary(command, private_env(folder))

        def body():
            try:
                window = diary.start()
                typed, sent = diary.type_for(window, TYPING)
                diary.kill()
                killed = time.monotonic()
                before = stored(root) or ''
                return typed, sent, killed, before, diary.recover(root)
            finally:
                diary.kill()

        typed, sent, killed, before, saved = with_display(diary.env, body)
    due = ''
    for when, text in sent:
        if when <= killed - SAVED_WITHIN - KEY_QUEUE:
            due = text
    assert typed.startswith(saved), 'kept text was never typed: %r' % saved[-80:]
    lost = [when for when, text in sent if len(text) > len(saved)]
    oldest = killed - lost[0] if lost else 0.0
    print('typed %d chars in %.0f s; version before the restart %d chars, after %d; '
          'oldest text not kept was typed %.1f s before the kill'
          % (len(typed), TYPING, len(before), len(saved), oldest), flush=True)
    assert saved.startswith(due) and len(saved) >= len(due), \
        'lost text typed more than %.0f s before the kill: kept %d of %d chars' % (
            SAVED_WITHIN + KEY_QUEUE, len(saved), len(due))
    print('PASS continuous typing kept up to %.0f s before a hard kill'
          % (SAVED_WITHIN + KEY_QUEUE), flush=True)


def kill_rounds(command, rounds):
    rng = random.Random(1222)
    for round_ in range(1, rounds + 1):
        moment = rng.uniform(1.9, 4.6)
        with tempfile.TemporaryDirectory(prefix='diary-kill-') as folder:
            root = Path(folder)
            diary = Diary(command, private_env(folder))

            def body():
                try:
                    window = diary.start()
                    typed, _ = diary.type_for(window, moment)
                    diary.kill()
                    return typed, diary.recover(root)
                finally:
                    diary.kill()

            typed, saved = with_display(diary.env, body)
        assert typed.startswith(saved), 'round %d kept text never typed: %r' % (
            round_, saved[-80:])
        print('round %d: killed %.2f s after the first key; kept %d of %d chars'
              % (round_, moment, len(saved), len(typed)), flush=True)
    print('PASS %d kills around draft writes left a journal that opens with a prefix '
          'of the typed text' % rounds, flush=True)


if __name__ == '__main__':
    args = sys.argv[1:]
    if args[:1] == ['--kill-rounds']:
        assert len(args) > 2, __doc__
        kill_rounds(args[2:], int(args[1]))
    else:
        assert args, __doc__
        continuous(args)
