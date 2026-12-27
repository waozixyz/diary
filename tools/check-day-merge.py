#!/usr/bin/env python3
"""One day written on two devices of a synthetic account, with a private Mesh node.

Needs build/photo-sync-device, built from tools/check-photo-sync.ts. OLD_DEVICE names
the same program of an earlier Diary, to try both versions with each other. Runs in
its own network namespace with temporary data only, JOBS accounts at once. Set REPEATS to exercise several interruption schedules
and CASE to run a single case such as at_once."""
from concurrent.futures import ThreadPoolExecutor
import json
import os
import random
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import time

PROJECT = Path(__file__).resolve().parents[1]
REFUSE = str(PROJECT.parents[1] / 'ziran/ziran/tools/refuse-user-data')
MESH = PROJECT.parent / 'mesh-server/mesh'
NEW = str(PROJECT / 'build/photo-sync-device')
OLD = os.environ.get('OLD_DEVICE')
DAY = 20261201


def main():
    if len(sys.argv) == 1:
        namespace = os.readlink('/proc/self/ns/net')
        subprocess.run(['unshare', '-rn', sys.executable, '-B', __file__, namespace], check=True)
        return
    assert os.readlink('/proc/self/ns/net') != sys.argv[1], 'network isolation required'
    subprocess.run(['ip', 'link', 'set', 'lo', 'up'], check=True)

    selected = os.environ.get('CASE')
    cases = [case for case in CASES if not selected or case.__name__ == selected]
    repeats = int(os.environ.get('REPEATS', 1))
    if not cases or repeats < 1:
        raise SystemExit('Choose a known CASE and a positive REPEATS count')
    failed = 0
    for attempt in range(repeats):
        with tempfile.TemporaryDirectory(prefix='diary-day-merge-') as folder:
            root = Path(folder)

            def run(item):
                number, case = item
                (root / str(number)).mkdir()
                account = None
                try:
                    account = Account(root / str(number), 18294 + number)
                    account.seed = 7 + attempt
                    return case(account)
                except Exception as error:
                    return f'FAIL {case.__doc__}: {error}'
                finally:
                    if account is not None:
                        account.close()

            with ThreadPoolExecutor(int(os.environ.get('JOBS', 3))) as pool:
                for result in pool.map(run, enumerate(cases)):
                    print(result, f'(seed {7 + attempt})' if repeats > 1 else '', flush=True)
                    failed += not result.startswith('PASS')
    if failed:
        raise SystemExit(f'{failed} of {len(cases) * repeats} checks failed')


class Account:
    """A node and any number of devices, each with a folder and a program of its own."""

    def __init__(self, root, port, node_port=None):
        node_port = node_port or port
        self.root, self.origin, self.program = root, f'http://127.0.0.1:{port}', {}
        self.clean = clean = {
            key: value for key, value in os.environ.items()
            if not key.startswith(('MESH_', 'DAOCHI_')) and key not in
            ('DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'DBUS_SESSION_BUS_ADDRESS')}
        clean.update(HOME=str(root), XDG_CONFIG_HOME=str(root / 'config'),
                     HARMONY_DESKTOP_RECOVERY='0', NO_PROXY='*', no_proxy='*')
        self.port, self.server = node_port, dict(
            clean, XDG_DATA_HOME=str(root / 'node-data'), MESH_ADDR=f'127.0.0.1:{node_port}',
            MESH_DB=str(root / 'mesh.db'), MESH_NODE_IDENTITY_KEY_FILE=str(root / 'node.key'),
            MESH_TOKEN_SECRET_HEX='00' * 32, MESH_LAN_ONLY='1', MESH_LAN_NETWORKS='127.0.0.1/8',
            MESH_BASE_URL=self.origin, MESH_LAN_DISCOVERY='0', MESH_NODE_SYNC_INTERVAL_SECONDS='0')
        self.serve()
        self.run('a', 'init')
        for device in 'bco':
            shutil.copyfile(self.folder('a') / 'fixture-keys.json',
                            self.folder(device) / 'fixture-keys.json')

    def serve(self):
        """Starts the node, also again with what it holds."""
        log = self.root / 'node.log'
        with log.open('ab') as output:
            self.node = subprocess.Popen([str(MESH)], env=self.server, cwd=self.root,
                                         stdout=subprocess.DEVNULL, stderr=output)
        deadline = time.monotonic() + 10
        while True:
            assert self.node.poll() is None and time.monotonic() < deadline, \
                log.read_text(errors='replace')[-2000:]
            try:
                socket.create_connection(('127.0.0.1', self.port), timeout=.2).close()
                return
            except OSError:
                time.sleep(.05)

    def folder(self, device):
        path = self.root / device / 'ziran/diary-photo-sync-test'
        path.mkdir(parents=True, exist_ok=True)
        return path

    def run(self, device, mode, killed=None, **values):
        control = dict(dict(mode=mode, origin=self.origin, day=DAY, wait=12000), **values)
        (self.folder(device) / 'control.json').write_text(json.dumps(control))
        try:
            done = subprocess.run([REFUSE, self.program.get(device, NEW)],
                                  env=dict(self.clean, XDG_DATA_HOME=str(self.root / device)),
                                  text=True, capture_output=True, timeout=killed or 40)
        except subprocess.TimeoutExpired:
            assert killed is not None, 'takes too long'
            return None
        assert done.returncode == 0, done.stdout[-1500:] + done.stderr[-1500:]
        if mode == 'init':
            return None
        return self.result(device)['text']

    def result(self, device):
        return json.loads((self.folder(device) / 'result.json').read_text())

    def sync(self, devices):
        snapshots = []
        for device in devices:
            text = self.run(device, 'sync')
            result = self.result(device)
            # The fixture returns the local text even when the request expired.
            # Never count that snapshot as a completed round of synchronization.
            if result.get('syncs') == 0:
                raise AssertionError(f'{device}: no successful exchange, '
                                     f'{result.get("failures")} failed attempts')
            snapshots.append(text)
        return snapshots

    def write(self, device, *texts):
        self.run(device, 'write', texts=texts)

    def stop(self):
        self.node.terminate()
        self.node.wait(timeout=10)

    def close(self):
        self.node.kill()
        self.node.wait(timeout=10)

    def ends(self, label, wanted, devices='ab'):
        """Every device shows the text after two rounds, and it stays."""
        self.sync(devices + devices)
        found = self.sync(devices)
        self.stop()
        return f'PASS {label}' if all(text == wanted for text in found) else \
            f'FAIL {label}: {found} instead of {wanted!r}'


def first_sync(account):
    """before the first sync"""
    account.write('a', 'Walk')
    time.sleep(1.1)  # the order goes by the second
    account.write('b', 'Swim')
    return account.ends('both write a new day before their first sync', 'Walk\n\nSwim')


def new_day(account):
    """a new day"""
    account.sync('ab')
    account.write('a', 'Walk')
    time.sleep(1.1)  # the order goes by the second
    account.write('b', 'Swim')
    return account.ends('both write a new day later on', 'Walk\n\nSwim', 'ba')


def together(account):
    """the same day"""
    account.write('a', 'Walk\n\nSwim')
    account.sync('ab')
    account.write('b', 'Walk\n\nSwim\nRun')
    account.write('a', 'Early\nWalk\n\nSwim')
    return account.ends('both write on in the same day', 'Early\nWalk\n\nSwim\nRun')


def removed(account):
    """a removed line"""
    account.write('a', 'Early\nWalk\nSwim')
    account.sync('ab')
    account.write('a', 'Early\nSwim')
    account.write('b', 'Early\nWalk\nSwim\nSleep')
    return account.ends('one removes a line, the other adds one', 'Early\nSwim\nSleep')


def in_turn(account):
    """in turn"""
    account.write('a', 'one', 'one two', 'one two three')
    account.sync('ab')
    account.write('b', 'one two three four')
    account.sync('ba')
    account.write('a', 'one two three four five', 'one two')
    return account.ends('one after the other, nothing is doubled', 'one two')


def emptied(account):
    """an emptied day"""
    account.write('a', 'one')
    account.sync('ab')
    account.write('b', '')
    return account.ends('an emptied day stays empty', '')


def third(account):
    """a third device"""
    account.write('a', 'A')
    account.sync('abc')
    account.write('c', 'A\nfrom C')
    for text in ('A\nB1', 'A\nB1\nB2', 'A\nB1\nB2\nB3'):
        account.write('b', text)
        account.sync('b')
    account.sync('a')
    return account.ends('a third device comes back later', 'A\nfrom C\nB1\nB2\nB3', 'cab')


def at_once(account):
    """at the same moment"""
    wanted = set()
    chance = random.Random(account.seed)
    started = time.monotonic()
    with ThreadPoolExecutor(3) as pool:
        for turn in range(8):
            # Each process starts with a new login. Mesh accepts 20 challenges
            # and logins per account per minute. Split 24 restarts and the nine
            # final checks into two windows (15 and 18), including killed runs.
            if turn == 5:
                time.sleep(max(0, started + 61 - time.monotonic()))
            # Draw before spawning threads so the seed reproduces the schedule.
            cuts = {d: chance.random() * .4 if chance.random() < .3 else None for d in 'abc'}

            def work(device):
                line = f'{device}{turn}'
                account.run(device, 'append', text=line)
                account.run(device, 'sync', killed=cuts[device])
                return line
            wanted.update(pool.map(work, 'abc'))
    account.sync('abcabc')
    found = account.sync('abc')
    account.stop()
    lines = [[line for line in text.split("\n") if line] for text in found]
    good = len(set(found)) == 1 and sorted(lines[0]) == sorted(wanted)
    return ('PASS' if good else 'FAIL') + ' three devices write and sync at once, some are killed' + \
        ('' if good else f': {found}, missing per device {[sorted(wanted - set(part)) for part in lines]}')


def away(account):
    """a device that stays away"""
    account.write('a', 'A')
    account.sync('ab')
    account.write('b', 'A\nfrom B')
    time.sleep(3)
    account.write('a', 'A\nfrom A')
    account.sync('a')
    # A never comes back; its text must reach C all the same.
    return account.ends('a device that stays away after its upload', 'A\nfrom B\nfrom A', 'bc')


def older(account):
    """an older app and this one"""
    account.program['o'] = OLD


def older_first(account):
    """an older app, sent first"""
    older(account)
    account.write('o', 'old')
    account.sync('oa')
    account.write('a', 'old\nnew')
    time.sleep(3)  # the order goes by the second
    account.write('o', 'old\nolder')
    account.sync('o')
    return account.ends('an older app wrote at the same time and sent first',
                        'old\nnew\nolder', 'ao')


def older_last(account):
    """an older app, sent last"""
    older(account)
    account.write('o', 'old')
    account.sync('oa')
    account.write('o', 'old\nolder')
    time.sleep(3)
    account.write('a', 'old\nnew')
    account.sync('a')
    # The older app gives way to the later version, as it always did.
    return account.ends('an older app wrote before and sent last', 'old\nnew', 'ao')


def older_unseen(account):
    """an older app that didn't see the last version"""
    older(account)
    account.write('o', 'old')
    account.sync('oa')
    account.write('a', 'old\nnew')
    account.sync('a')
    time.sleep(3)
    account.write('o', 'old\nolder')
    account.sync('o')
    return account.ends("an older app didn't see the last version",
                        'old\nnew\nolder', 'ao')


def older_takes_out(account):
    """an older app takes the last line out"""
    older(account)
    account.write('o', 'one')
    account.sync('oa')
    account.write('a', 'one\ntwo')
    account.sync('ao')
    account.write('o', 'one')
    return account.ends('an older app takes the last line out again', 'one', 'oa')


def older_in_turn(account):
    """an older app in turn"""
    older(account)
    lines = []
    started = time.monotonic()
    for turn in range(4):
        # Each sync signs in again. Split the 16 exchanges and six convergence
        # checks across two of Mesh's 20-logins-per-minute windows.
        if turn == 3:
            time.sleep(max(0, started + 61 - time.monotonic()))
        for device in 'ao':
            lines.append(f'{device}{turn}')
            if turn == 2:
                lines.pop(0)
            account.write(device, '\n'.join(lines))
            account.sync(device + ('o' if device == 'a' else 'a'))
    return account.ends('an older app and this one write in turn', '\n'.join(lines), 'oa')


def older_with_two(account):
    """an older app and two of this one"""
    older(account)
    started = time.monotonic()
    account.write('a', 'A')
    account.sync('abo')
    account.write('a', 'A\nfrom A')
    time.sleep(3)
    account.write('b', 'A\nfrom B')
    account.sync('abao')
    # Older clients can reauthenticate during an exchange. Give the final
    # nine fresh processes their own login window, as in at_once.
    time.sleep(max(0, started + 61 - time.monotonic()))
    account.write('o', 'A\nfrom A\nfrom B\nold')
    return account.ends('an older app reads and continues a joined day',
                        'A\nfrom A\nfrom B\nold', 'oab')


CASES = [first_sync, new_day, together, removed, in_turn, emptied, third, away, at_once]
if OLD:
    CASES += [older_first, older_last, older_unseen, older_takes_out, older_in_turn, older_with_two]

if __name__ == '__main__':
    main()
