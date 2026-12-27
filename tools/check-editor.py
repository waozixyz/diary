"""Run the instrumented native Diary on a private X server with a new journal per case."""
import os
from pathlib import Path
import select
import subprocess
import sys
import tempfile
import time

from journal_outbox import check_returns, stored

REFUSE = str(Path(__file__).resolve().parents[3] / 'ziran/ziran/tools/refuse-user-data')


def check(binary, mode):
    env = dict(os.environ, HARMONY_DESKTOP_RECOVERY='0', XMODIFIERS='@im=none',
               LIBGL_ALWAYS_SOFTWARE='1')
    for key in ('DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'DBUS_SESSION_BUS_ADDRESS'):
        env.pop(key, None)
    with tempfile.TemporaryDirectory(prefix='diary-editor-') as folder:
        root = Path(folder)
        env.update(HOME=folder, ZX_NAMESPACE_ROOT=folder, XDG_CONFIG_HOME=folder,
                   XDG_CACHE_HOME=folder, XDG_DATA_HOME=folder)
        returns = root / 'returns'
        if mode == 'returns':
            returns.mkdir()
            env['DIARY_RETURNS_OUT'] = str(returns)
        with subprocess.Popen(['Xvfb', '-displayfd', '1', '-screen', '0', '1024x900x24',
                               '-nolisten', 'tcp'], env=env, stdout=subprocess.PIPE) as display:
            try:
                assert select.select([display.stdout], [], [], 10)[0]
                number = display.stdout.readline().decode().strip()
                assert number.isdigit()
                env['DISPLAY'] = ':' + number

                def x(*args):
                    return subprocess.check_output(['xdotool', *args], env=env, text=True,
                                                   timeout=12).strip()

                for reopen in (False, True):
                    with subprocess.Popen([REFUSE, binary], env=env, stdout=subprocess.PIPE) as app:
                        try:
                            window = x('search', '--sync', '--onlyvisible', '--name', '^Diary$').splitlines()[0]
                            x('windowsize', '--sync', window, '390', '780', 'windowfocus', window)
                            time.sleep(1.5)
                            x('windowsize', window, '390', '400')
                            time.sleep(.3)
                            if mode == 'k':
                                x('mousemove', '--window', window, '46', '85', 'click', '1')
                                time.sleep(.4)
                            x('mousemove', '--window', window, '48', '193', 'click', '1')
                            if mode == 'returns':
                                def step(key, timeout):
                                    x('key', key)
                                    assert select.select([app.stdout], [], [], timeout)[0]
                                    text = app.stdout.readline().decode().strip()
                                    print(text, flush=True)
                                    return text

                                check_returns(step, root, returns)
                                assert app.poll() is None
                                return
                            if mode == 'x':
                                x('key', mode)
                                assert select.select([app.stdout], [], [], 45)[0]
                                sample = app.stdout.readline().decode().strip()
                                print(sample, flush=True)
                                assert sample.startswith('Pasted 120 Backspaces')
                                assert stored(root) is None, 'saved during the deletion burst'
                                expected = ('A journal line with some words and spaces to wrap across the narrow screen.\n' * 120
                                            + 'A longer pasted paragraph with text to delete. ' * 60)[:-120]
                                for _ in range(100):
                                    if stored(root) is not None:
                                        break
                                    time.sleep(.1)
                                assert stored(root) == expected
                                return
                            if mode in ('m', 'k'):
                                x('key', mode)
                                assert select.select([app.stdout], [], [], 5)[0]
                                result = app.stdout.readline().decode().strip()
                                print(result)
                                assert result == ('styled selection stable' if mode == 'm' else
                                                  'Space matched, Enter advanced 26 px, line height 26')
                                time.sleep(.3)
                                assert app.poll() is None
                                return
                            if reopen:
                                # Navigate away with the reduced viewport, then return
                                # with the full viewport. The first line must be restored.
                                x('mousemove', '--window', window, '46', '85', 'click', '1')
                                time.sleep(.4)
                                x('windowsize', window, '390', '780')
                                time.sleep(.25)
                                x('mousemove', '--window', window, '48', '138', 'click', '1')
                                time.sleep(.5)
                                x('mousemove', '--window', window, '48', '193', 'click', '1')
                                x('key', 'v')
                                assert select.select([app.stdout], [], [], 5)[0]
                                assert app.stdout.readline().strip() == b'reopened two lines'
                            else:
                                if mode == 'j':
                                    x('key', 'j')
                                    for i in range(3):
                                        line = app.stdout.readline().decode().strip()
                                        print(line)
                                        assert line.startswith('split ' + str(i) + ' diary-entry-text-block-1 ')
                                    assert app.stdout.readline().strip() == b'second split visible'
                                    return
                                if mode == 'cycles':
                                    # Stay in the same journal across saves. Repeated blank
                                    # paragraphs have the same value and cursor position.
                                    x('type', '--delay', '40', 'Apple')
                                    for cycle in range(10):
                                        count = 2 + cycle % 4
                                        x('key', '--delay', '35', *(['Return'] * count))
                                        x('type', '--delay', '30', 'Hi')
                                        x('key', '--delay', '35', *(['BackSpace'] * (count + 2)))
                                        if cycle in (0, 4, 9):
                                            time.sleep(2.5)
                                            assert stored(root) == 'Apple', (cycle, repr(stored(root)))
                                    x('key', 'Return')
                                    x('type', '--delay', '40', 'Pear')
                                elif mode == 'b':
                                    x('key', mode)
                                    assert select.select([app.stdout], [], [], 10)[0]
                                    assert app.stdout.readline().strip() == b'removed three separators and a trailing CRLF'
                                elif mode == 'physical':
                                    x('type', '--delay', '65', 'Apple')
                                    x('key', 'Return', 'Return', 'Return', 'BackSpace', 'BackSpace')
                                    x('type', '--delay', '65', 'Pear')
                                else:
                                    x('key', mode)
                                    assert select.select([app.stdout], [], [], 5)[0]
                                    sample = app.stdout.readline().decode().strip()
                                    assert sample.startswith('120 Backspaces '), sample
                                    assert int(sample.split()[-3]) < 10, sample
                                    print(sample)
                                x('windowsize', window, '390', '780')
                                for _ in range(70):
                                    if stored(root) == ('Apple\r\nPear' if mode == 'w' else 'Apple\nPear'):
                                        break
                                    time.sleep(.1)
                            assert app.poll() is None
                            # One CRLF is one separator. Keep the exact submitted bytes.
                            expected = 'Apple\r\nPear' if mode == 'w' else 'Apple\nPear'
                            assert stored(root) == expected, repr(stored(root))
                        finally:
                            app.terminate()
                            app.wait(timeout=10)
                print({'b': 'Backspace joins', 'q': 'IME LF', 'w': 'IME CRLF'}.get(mode, mode), 'saved and reopened exactly one newline')
            finally:
                display.terminate()
                display.wait(timeout=10)


# The shared journal must stay usable during background sync. Check the
# built application so embedded strings from linked modules are covered too.
image = Path(sys.argv[1]).read_bytes()
assert 'diary-previous-day'.encode('utf-16le') in image, 'expected the shared journal in the build'
for removed in ('diary_loading', 'diary-start', 'diary-download',
                'diary-settings', 'diary-toolbar-settings'):
    assert removed.encode('utf-16le') not in image, removed

# Optional case names after the binary run a focused subset.
for case in sys.argv[2:] or ('cycles', 'b', 'x', 'm', 'k', 'j', 'physical', 'q', 'w', 'returns'):
    check(str(Path(sys.argv[1]).resolve()), case)
