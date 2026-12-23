#!/usr/bin/env python3
"""A backup on several devices of a synthetic account, with a private Mesh node.

Needs build/photo-sync-device from tools/check-photo-sync.ts and build/backup-sync-device
from tools/check-backup-sync.ts. Runs like tools/check-day-merge.py, whose account it uses."""
import hashlib
import importlib.util
import json
from pathlib import Path
import sys
import time
import zipfile

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('day_merge', HERE / 'check-day-merge.py')
merge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(merge)
DEVICE = str(HERE.parent / 'build/backup-sync-device')


class Account(merge.Account):
    def __init__(self, root, port):
        super().__init__(root, port + 100)
        self.program['x'] = merge.NEW
        (self.folder('x') / 'fixture-keys.json').write_bytes(
            (self.folder('a') / 'fixture-keys.json').read_bytes())

    def backup(self, device, mode, name='backup.zip'):
        before = self.program.get(device, merge.NEW)
        self.program[device] = DEVICE
        try:
            return json.loads(self.run(device, mode, root=str(self.root), file=name))
        finally:
            self.program[device] = before

    def lines(self, label, wanted, devices):
        """Every device shows exactly these lines, in the same order everywhere."""
        self.sync(devices + devices)
        found = self.sync(devices)
        self.stop()
        good = len(set(found)) == 1 and sorted(filter(None, found[0].split('\n'))) == sorted(wanted)
        return f'PASS {label}' if good else f'FAIL {label}: {found} instead of {wanted}'

    def stop(self):
        self.node.terminate()
        self.node.wait(timeout=10)


def other_day(order):
    def case(account):
        account.write('x', 'Walk')
        account.backup('x', 'export')
        account.sync('ab')
        account.write('b', 'Swim')
        assert account.backup('a', 'import')['days'] == 1
        return account.lines(f'imported on one, written on the other, {order} first',
                             ['Walk', 'Swim'], order)
    case.__doc__ = 'a day unknown to the other'
    return case


def held_there(order):
    def case(account):
        # The file holds a version that B still keeps to itself, and A joins it.
        account.sync('ab')
        account.write('b', 'Walk')
        account.backup('b', 'export')
        account.write('b', 'Walk\nRun')
        account.write('a', 'Cook')
        assert account.backup('a', 'import')['days'] == 1
        return account.lines(f'the other still holds that version, {order} first',
                             ['Walk', 'Run', 'Cook'], order)
    case.__doc__ = 'a version the other still holds'
    return case


def on_both(account):
    """imported on both"""
    account.sync('ab')
    account.write('a', 'Cook')
    account.sync('ab')
    account.write('x', 'Walk\nSwim')
    account.backup('x', 'export')
    account.backup('a', 'import')
    account.backup('b', 'import')
    again = account.backup('a', 'import')
    assert again['days'] == 0, again
    return account.lines('imported on both devices, nothing is doubled', ['Cook', 'Walk', 'Swim'], 'ab')


def removed_since(account):
    """removed since"""
    account.write('a', 'one\ntwo\nthree')
    account.sync('ab')
    account.backup('a', 'export')
    account.write('b', 'one\nthree')
    account.sync('ba')
    added = account.backup('a', 'import')
    assert added['days'] == 0, added
    return account.lines('a line removed on the other device stays away', ['one', 'three'], 'ab')


def photos(account):
    """photos"""
    account.run('x', 'add', seed=11)
    text = account.run('x', 'text')
    done = account.backup('x', 'export')
    assert (done['photos'], done['missing']) == (1, 0), done
    assert account.backup('a', 'import')['photos'] == 1
    account.sync('ab')
    done = account.backup('b', 'export', 'fetched.zip')
    assert (done['photos'], done['missing']) == (1, 0), done
    with zipfile.ZipFile(account.root / 'backup.zip') as one, \
            zipfile.ZipFile(account.root / 'fetched.zip') as two:
        kept = {name: one.read(name) for name in one.namelist() if 'photos/' in name}
        assert len(kept) == 2, list(kept)
        for name, data in kept.items():
            assert hashlib.sha256(data).hexdigest() == Path(name).stem, name
            assert two.read(name) == data, name
        days = [json.loads(archive.read('diary/diary.json')) for archive in (one, two)]
        assert days[0]['photos'] == days[1]['photos'], days
        assert days[0]['days'][0]['text'] == days[1]['days'][0]['text'] == text
        assert not any(word in one.read('diary/diary.json').decode() + two.read('diary/diary.json').decode()
                       for word in ('address', 'blob', 'privateKey', account.origin))
    account.stop()
    started = time.monotonic()
    done = account.backup('b', 'export', 'offline.zip')
    assert (done['photos'], done['missing']) == (1, 1) and time.monotonic() - started < 40, done
    return 'PASS a photo that is only in the account is fetched, and counted without a connection'


def without_small(account):
    """a photo without a small copy"""
    account.run('x', 'add', seed=13)
    account.backup('x', 'export')
    with zipfile.ZipFile(account.root / 'backup.zip') as whole, \
            zipfile.ZipFile(account.root / 'older.zip', 'w') as older:
        document = json.loads(whole.read('diary/diary.json'))
        del document['photos'][0]['small']
        older.writestr('diary/diary.json', json.dumps(document))
        photo = document['photos'][0]['file']
        older.writestr('diary/' + photo, whole.read('diary/' + photo))
        data = whole.read('diary/' + photo)
    assert account.backup('a', 'import', 'older.zip')['photos'] == 1
    account.sync('ab')
    done = account.backup('b', 'export', 'fetched.zip')
    account.stop()
    with zipfile.ZipFile(account.root / 'fetched.zip') as fetched:
        assert done['missing'] == 0 and fetched.read('diary/' + photo) == data, done
        assert not any('small' in name for name in fetched.namelist())
    return 'PASS a photo of an older version reaches the account without a small copy'


merge.Account = Account
merge.CASES = [other_day('ab'), other_day('ba'), held_there('ab'), held_there('ba'),
               on_both, removed_since, photos, without_small]
merge.__file__ = __file__

if __name__ == '__main__':
    merge.main()
