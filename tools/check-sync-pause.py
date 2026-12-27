#!/usr/bin/env python3
"""Breeze pauses the sync of the Diary it embeds: nothing goes to or comes from the node,
the journal stays usable, and everything follows when sync is on again.

Needs build/photo-sync-device from tools/check-photo-sync.ts and build/sync-pause-device
from tools/check-sync-pause.tsx. Run it on a private display:

    ../../ziran/ziran/tools/private-app python3 -B tools/check-sync-pause.py

A relay between the devices and the node counts what is sent and can slow it down."""
import importlib.util
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import threading
import time

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('day_merge', HERE / 'check-day-merge.py')
merge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(merge)
DEVICE = str(HERE.parent / 'build/sync-pause-device')
assert os.environ.get('HARMONY_DESKTOP_RECOVERY') == '0' and \
    Path(os.environ['XDG_DATA_HOME']).parent == Path(os.environ['XDG_CONFIG_HOME']).parent, __doc__
merge.DAY = int(time.strftime('%Y%m%d'))


class Relay:
    """Passes connections on, counts the bytes of the devices, and sends SLOW per second."""

    def __init__(self, port, node):
        self.node, self.sent, self.open, self.slow = node, 0, 0, None
        self.listener = socket.socket()
        self.listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.listener.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 8192)
        self.listener.bind(('127.0.0.1', port))
        self.listener.listen()
        threading.Thread(target=self.accept, daemon=True).start()

    def accept(self):
        while True:
            device = self.listener.accept()[0]
            try:
                node = socket.create_connection(('127.0.0.1', self.node))
            except OSError:
                device.close()
                continue
            self.open += 1
            for source, target in ((device, node), (node, device)):
                threading.Thread(target=self.copy, args=(source, target, source is device),
                                 daemon=True).start()

    def copy(self, source, target, counted):
        try:
            while data := source.recv(4096):
                if counted:
                    self.sent += len(data)
                    if self.slow:
                        time.sleep(len(data) / self.slow)
                target.sendall(data)
        except OSError:
            pass
        for end in (source, target):
            try:
                end.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
        if counted:
            self.open -= 1
            source.close()
            target.close()


class Account(merge.Account):
    def __init__(self, root, port):
        self.relay = Relay(port, port + 1000)
        self.live = {}
        super().__init__(root, port, node_port=port + 1000)

    def window(self, device, program, **control):
        """Starts a program with a window on the private display, with the device's records."""
        folder = self.folder(device)
        (folder / 'command.json').unlink(missing_ok=True)
        (folder / 'control.json').write_text(json.dumps(
            dict(control, origin=self.origin, root=str(self.root))))
        env = dict(self.clean, XDG_DATA_HOME=str(self.root / device), LIBGL_ALWAYS_SOFTWARE='1',
                   **{key: os.environ[key] for key in ('DISPLAY', 'XAUTHORITY')})
        return subprocess.Popen([merge.REFUSE, *program], env=env, stdout=subprocess.PIPE,
                                stderr=subprocess.STDOUT, text=True)

    def sign_in(self, device):
        done = self.window(device, [DEVICE], mode='sign-in')
        text = done.communicate(timeout=30)[0]
        assert done.returncode == 0 and 'PASS signed in' in text, text[-1500:]

    def start(self, device, enabled=True):
        self.sign_in(device)
        self.live[device] = [self.window(device, [DEVICE], mode='run', enabled=enabled), 0]

    def ask(self, device, do='look', **values):
        """One command to the running device, and what it answers."""
        process, number = self.live[device]
        self.live[device][1] = number = number + 1
        folder = self.folder(device)
        (folder / 'next.json').write_text(json.dumps(dict(values, do=do, id=number)))
        os.replace(folder / 'next.json', folder / 'command.json')
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            assert process.poll() is None, process.stdout.read()[-1500:]
            try:
                answer = json.loads((folder / 'result.json').read_text())
                if answer.get('id') == number:
                    return answer
            except (OSError, ValueError):
                pass
            time.sleep(.02)
        raise AssertionError(f'no answer to {do}')

    def wait(self, device, ready, what):
        deadline = time.monotonic() + 25
        while time.monotonic() < deadline:
            answer = self.ask(device)
            if ready(answer):
                return answer
            time.sleep(.1)
        raise AssertionError(f'{what}: {answer}')

    def end(self, device, kill=False):
        process = self.live.pop(device)
        if kill:
            process[0].kill()
        else:
            (self.folder(device) / 'command.json').write_text(json.dumps(dict(do='stop', id=-1)))
        process[0].wait(timeout=20)
        assert kill or process[0].returncode == 0, process[0].stdout.read()[-1500:]

    def close(self):
        for process, _ in self.live.values():
            process.kill()
            process.wait(timeout=10)
        super().close()

    def quiet(self, device, seconds=3):
        """Bytes that anyone sends to the node meanwhile, with the device running."""
        before = self.relay.sent
        until = time.monotonic() + seconds
        while time.monotonic() < until:
            self.ask(device)
            time.sleep(.2)
        return self.relay.sent - before

    def blobs(self):
        return sum(path.is_file() for path in (self.root / 'mesh.db.blobs').rglob('*'))


def settled(answer):
    return answer['session'] and not answer['writes'] and not answer['waiting']


def switched(account):
    """sync switched off and on"""
    account.start('a')
    account.ask('a', 'write', text='before')
    account.wait('a', settled, 'the first sync')
    account.sync('b')

    off = account.ask('a', 'enable', value=False)
    assert not off['session'], off
    time.sleep(.3)  # what the kernel had taken over already
    account.ask('a', 'write', text='before\npaused')
    assert account.quiet('a') == 0, 'something was sent while sync is off'
    here = account.ask('a')
    assert here['text'] == 'before\npaused' and here['writes'] > 0 and here['sleep'] > 5000, here
    account.write('b', 'elsewhere\nbefore')
    assert account.sync('b') == ['elsewhere\nbefore']
    assert account.ask('a')['text'] == 'before\npaused', 'something came in while sync is off'

    account.ask('a', 'enable', value=True)
    both = 'elsewhere\nbefore\npaused'
    account.wait('a', lambda answer: settled(answer) and answer['text'] == both, 'on again')
    account.end('a')
    return account.ends('edits of both sides wait while sync is off and join afterwards', both)


def uploading(account):
    """a photo on its way"""
    account.start('a', enabled=False)
    account.ask('a', 'photo', size=3000000)
    account.relay.slow = 500000
    account.ask('a', 'enable', value=True)
    account.wait('a', lambda answer: account.relay.sent > 900000, 'the upload runs')
    account.ask('a', 'enable', value=False)
    # The connection closes. What the kernel had taken over before still drains.
    deadline = time.monotonic() + 3
    while account.relay.open and time.monotonic() < deadline:
        time.sleep(.02)
    before = account.relay.sent
    assert not account.relay.open and before < 2500000, (account.relay.open, before)
    assert account.quiet('a', 2) == 0 and account.blobs() == 0, (account.relay.sent, account.blobs())
    here = account.ask('a')
    assert here['waiting'] and len(here['photos']) == 1, here
    # The answer to an export is as quick as without a connection, and nothing is missing.
    done = account.ask('a', 'export', file='paused.zip')
    assert (done['state'], done['photos'], done['missing']) == ('done', 1, 0), done
    # Off, on and off again right away, then for good.
    for value in (True, False, True):
        account.ask('a', 'enable', value=value)
    account.relay.slow = None
    account.wait('a', settled, 'the photo follows')
    account.end('a')
    there = account.sync('b')
    account.stop()
    assert there == [here['text']] and account.blobs() == 2, (there, account.blobs())
    return 'PASS an upload ends at once when sync is switched off, and is sent once later'


def started_off(account):
    """off from the start"""
    account.run('b', 'add', seed=9)
    account.sync('b')
    before = account.relay.sent
    account.start('a', enabled=False)
    account.ask('a', 'write', text='here')
    assert account.quiet('a') == 0 and account.relay.sent == before, 'something was sent'
    account.end('a', kill=True)
    account.start('a', enabled=False)
    assert account.ask('a')['text'] == 'here', account.ask('a')
    account.ask('a', 'enable', value=True)
    account.wait('a', lambda answer: settled(answer) and len(answer['photos']) == 1, 'the photo of B')
    # The photo is only in the account. With sync off, an export says so at once.
    account.ask('a', 'enable', value=False)
    before = account.relay.sent
    done = account.ask('a', 'export', file='paused.zip')
    assert (done['photos'], done['missing']) == (1, 1) and done['time'] < 3000, done
    assert account.relay.sent == before, 'an export asked the node'
    account.ask('a', 'enable', value=True)
    account.wait('a', settled, 'on again')
    done = account.ask('a', 'export', file='whole.zip')
    assert (done['photos'], done['missing']) == (1, 0), done
    account.end('a')
    account.stop()
    return 'PASS a Diary that starts with sync off sends nothing and keeps its edits'


merge.Account = Account
merge.CASES = [switched, uploading, started_off]
merge.__file__ = __file__

if __name__ == '__main__':
    merge.main()
