#!/usr/bin/env python3
"""The newest words of a signed-in Diary stay when its window closes or hides at once.

    ../../ziran/ziran/tools/private-app python3 -B tools/check-signed-in.py COMMAND...
    (e.g. build/diary-window from `ziran build app.tsx --target native`)

COMMAND starts the app itself, on a private display, with a synthetic account and a
private Mesh node. What another device of the account receives is what was kept.
Needs the programs of tools/check-sync-pause.py."""
import ctypes
import importlib.util
import os
from pathlib import Path
import subprocess
import sys
import time

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('sync_pause', HERE / 'check-sync-pause.py')
pause = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pause)
merge = pause.merge
SAVED_WITHIN = 2.0


def x(*args):
    return subprocess.check_output(['xdotool', *map(str, args)], text=True, timeout=30).strip()


def close(window):
    """As the close button of a window manager does."""
    lib = ctypes.CDLL('libX11.so.6')
    pointer, number = ctypes.c_void_p, ctypes.c_ulong
    lib.XOpenDisplay.restype, lib.XInternAtom.restype = pointer, number
    lib.XInternAtom.argtypes = [pointer, ctypes.c_char_p, ctypes.c_int]
    lib.XSendEvent.argtypes = [pointer, number, ctypes.c_int, ctypes.c_long, pointer]
    lib.XCloseDisplay.argtypes = [pointer]
    display = lib.XOpenDisplay(None)
    event = (number * 24)(33, 0, 1, display, window, lib.XInternAtom(display, b'WM_PROTOCOLS', 0),
                          32, lib.XInternAtom(display, b'WM_DELETE_WINDOW', 0))
    lib.XSendEvent(display, window, 0, 0, ctypes.byref(event))
    lib.XCloseDisplay(display)


class Account(pause.Account):
    def open(self):
        """Starts the app and puts the cursor behind what the day holds."""
        app = self.window('a', os.environ['DIARY_COMMAND'].split('\n'))
        self.live['a'] = [app, 0]
        window = x('search', '--sync', '--onlyvisible', '--name', '^Diary$').splitlines()[0]
        x('windowsize', '--sync', window, 390, 780, 'windowfocus', window)
        time.sleep(1.5)
        x('mousemove', '--window', window, 48, 193, 'click', 1)
        x('key', 'ctrl+End')
        time.sleep(.3)
        assert app.poll() is None, app.stdout.read()[-1500:]
        return app, window

    def close_window(self, app, window):
        close(int(window))
        assert app.wait(timeout=15) == 0, app.stdout.read()[-1500:]

    def arrives(self, wanted):
        """Starts the app again and waits for its text on the other device."""
        app, window = self.open()
        deadline = time.monotonic() + 20
        found = ''
        while time.monotonic() < deadline and found != wanted:
            found = self.sync('b')[0]
        self.close_window(app, window)
        assert found == wanted, f'{found!r} arrived instead of {wanted!r}'


def closed(account):
    """closed at once"""
    account.sign_in('a')
    text = ''
    for words in ('Walk by the river', ', then tea.'):
        app, window = account.open()
        x('type', '--delay', 25, words)
        account.close_window(app, window)
        text += words
        account.arrives(text)
    return 'PASS closed right after typing, everything is there, on the other device too'


def offline(account):
    """closed without a connection"""
    account.sign_in('a')
    account.write('b', 'Tablet')
    account.sync('b')
    app, window = account.open()
    time.sleep(2)
    account.stop()
    x('type', '--delay', 25, ' and phone')
    account.close_window(app, window)
    account.serve()
    account.arrives('Tablet and phone')
    return 'PASS closed right after typing without a connection, it arrives later'


def hidden(account):
    """killed behind other windows"""
    account.sign_in('a')
    app, window = account.open()
    x('type', '--delay', 25, 'Walk by the river')
    x('windowunmap', window)
    time.sleep(SAVED_WITHIN + .3)
    app.kill()
    app.wait(timeout=10)
    account.arrives('Walk by the river')
    return 'PASS hidden right after typing and killed two seconds later, everything is there'


merge.Account = Account
merge.CASES = [closed, offline, hidden]
merge.__file__ = __file__

if __name__ == '__main__':
    if 'DIARY_COMMAND' not in os.environ:
        if len(sys.argv) == 1:
            sys.exit(__doc__)
        # One case after another: the display has one keyboard.
        os.environ.update(JOBS='1', DIARY_COMMAND='\n'.join(sys.argv[1:]))
        del sys.argv[1:]
    merge.main()
