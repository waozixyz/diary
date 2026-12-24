#!/usr/bin/env python3
"""A backup on several devices of a synthetic account, with a private Mesh node.

Needs build/photo-sync-device from tools/check-photo-sync.ts and build/backup-sync-device
from tools/check-backup-sync.ts. Runs like tools/check-day-merge.py, whose account it uses."""
import hashlib
import importlib.util
import json
from pathlib import Path
import shutil
import sqlite3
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

    def archive(self, name):
        """What a backup holds, with every picture checked against its name."""
        with zipfile.ZipFile(self.root / name) as backup:
            files = {entry: backup.read(entry) for entry in backup.namelist()}
        document = json.loads(files.pop('diary/diary.json'))
        for entry, data in files.items():
            if '/photos/' in entry:
                assert hashlib.sha256(data).hexdigest() == Path(entry).stem, entry
        assert sorted(entry for entry in files if '/photos/' in entry) == sorted(
            'diary/' + picture['file'] for photo in document['photos']
            for picture in (photo, photo.get('small')) if picture), list(files)
        return ({day['date']: (day['text'], day.get('handwriting', [])) for day in document['days']},
                {photo['hash']: photo for photo in document['photos']}, files)

    def blobs(self):
        return [path for path in (self.root / 'mesh.db.blobs').rglob('*') if path.is_file()]

    def records(self):
        """Every record of the node and the version it was last written in, from a copy."""
        copy = self.root / 'copy'
        shutil.rmtree(copy, ignore_errors=True)
        copy.mkdir()
        for path in self.root.glob('mesh.db*'):
            if path.is_file():
                shutil.copyfile(path, copy / path.name)
        with sqlite3.connect(copy / 'mesh.db') as database:
            assert not database.execute(
                'SELECT count(*) FROM server_blobs WHERE trashed_at>0').fetchone()[0]
            return database.execute('SELECT collection,id,server_version FROM '
                                    'server_encrypted_records ORDER BY 1,2').fetchall()

    def lines(self, label, wanted, devices):
        """Every device shows exactly these lines, in the same order everywhere."""
        self.sync(devices + devices)
        found = self.sync(devices)
        self.stop()
        good = len(set(found)) == 1 and sorted(filter(None, found[0].split('\n'))) == sorted(wanted)
        return f'PASS {label}' if good else f'FAIL {label}: {found} instead of {wanted}'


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


ONE = f'{merge.DAY // 10000}-{merge.DAY // 100 % 100:02}-{merge.DAY % 100:02}'
TWO = ONE[:-1] + str(merge.DAY % 10 + 1)
NOTHING = dict(days=0, photos=0, skipped=0)


def three_photos(account, device):
    """Three photos on one day, the first of them also on the next one, and a drawing."""
    for seed in (31, 41, 51):
        account.run(device, 'add', seed=seed, size=200000 + seed)
    account.run(device, 'add', seed=31, size=200031, day=merge.DAY + 1)
    account.run(device, 'draw', path='M1 1L9 9')


def counts(done):
    return done['photos'], done['done'], done['missing']


def in_account_only(account):
    """several photos and a drawing"""
    three_photos(account, 'a')
    account.sync('ab')
    pictures = Path(account.result('b')['folder'])
    assert not list(pictures.glob('*.jpg')), 'B has pictures of its own'
    assert counts(account.backup('a', 'export', 'here.zip')) == (3, 3, 0)
    assert counts(account.backup('b', 'export', 'fetched.zip')) == (3, 3, 0)
    here, there = account.archive('here.zip'), account.archive('fetched.zip')
    assert here == there and len(there[1]) == 3 and list(there[0]) == [ONE, TWO], there[:2]
    assert sum('/photos/small/' in name for name in there[2]) == 3, list(there[2])
    assert there[0][ONE][1][0]['paths'] == ['M1 1L9 9'], there[0]
    assert b'M1 1L9 9' in there[2][f'diary/drawings/{ONE}-1.svg'], list(there[2])
    assert not list(pictures.glob('*.jpg')), 'an export leaves nothing behind'

    # B has looked at one of them, and adds one of its own. Then the connection goes.
    account.run('b', 'sync', fetch=True, keep=2)
    account.run('b', 'add', seed=61)
    account.stop()
    started = time.monotonic()
    done = account.backup('b', 'export', 'offline.zip')
    assert counts(done) == (4, 4, 2) and time.monotonic() - started < 20, done
    days, photos, files = account.archive('offline.zip')
    assert len(photos) == 2 and days[ONE][1] == there[0][ONE][1], (days, photos)
    assert days[ONE][0].count('](photos/') == 4 and days[TWO] == there[0][TWO], days
    kept = there[1].keys() & photos.keys()
    assert len(kept) == 1 and all(there[2]['diary/' + photos[hash]['file']] ==
                                  files['diary/' + photos[hash]['file']] for hash in kept)

    # What was missing comes with a later backup, once.
    assert account.backup('x', 'import', 'offline.zip') | {'time': 0} == \
        dict(days=2, photos=2, skipped=0, time=0)
    done = account.backup('x', 'import', 'fetched.zip')
    assert (done['days'], done['photos']) == (0, 2), done
    assert counts(account.backup('x', 'export', 'again.zip')) == (4, 4, 0)

    account.serve()
    account.sync('xbaxb')
    found = [account.run(device, 'sync') for device in 'abx']
    assert found == [days[ONE][0]] * 3, found
    results = [account.result(device) for device in 'abx']
    assert all(len(result['photos']) == 4 and result['drawings'] == ['M1 1L9 9'] and
               not result['waiting'] for result in results), results
    assert len(account.blobs()) == 8, len(account.blobs())
    account.run('a', 'sync', fetch=False)
    records = account.records()
    for device in 'abx':
        for name in ('offline.zip', 'fetched.zip', 'again.zip'):
            done = account.backup(device, 'import', name)
            assert {key: done[key] for key in NOTHING} == NOTHING, (device, name, done)
    assert account.sync('abxabx') == found * 2
    assert account.records() == records and len(account.blobs()) == 8, 'something was sent again'
    account.stop()
    return 'PASS photos, small copies and drawings of an account are fetched, counted and joined once'


def refused_upload(account):
    """the node refuses the first upload after a restore"""
    from http.client import HTTPConnection
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
    from threading import Thread

    batches = []

    class Gate(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def forward(self):
            body = self.rfile.read(int(self.headers.get('Content-Length', '0')))
            if self.path == '/api/v1/sync':
                rows = json.loads(body).get('encrypted_records', [])
                if rows:
                    batches.append(len(rows))
                    if len(batches) == 1:
                        self.send_response(413)
                        self.send_header('Content-Length', '0')
                        self.end_headers()
                        return
            node = HTTPConnection('127.0.0.1', account.port, timeout=10)
            try:
                node.request(self.command, self.path, body, dict(self.headers))
                reply = node.getresponse()
                data = reply.read()
                self.send_response(reply.status)
                for name, value in reply.getheaders():
                    if name.lower() not in ('connection', 'transfer-encoding', 'content-length'):
                        self.send_header(name, value)
                self.send_header('Content-Length', str(len(data)))
                self.end_headers()
                self.wfile.write(data)
            except (BrokenPipeError, ConnectionResetError):
                # The short-lived test device cancels any outstanding poll on exit.
                self.close_connection = True
            finally:
                node.close()

        do_GET = do_POST = forward

    with ThreadingHTTPServer(('127.0.0.1', 0), Gate) as gate:
        thread = Thread(target=gate.serve_forever)
        thread.start()
        old = account.origin
        account.origin = f'http://127.0.0.1:{gate.server_port}'
        try:
            for i in range(8):
                account.run('x', 'write', day=merge.DAY + i, texts=[f'Entry {i}'])
            account.backup('x', 'export', 'before.zip')
            assert account.backup('a', 'import', 'before.zip')['days'] == 8
            account.run('a', 'sync', wait=28000)
            assert len(batches) >= 3 and batches[1] == batches[0] // 2, batches
            assert sum(batches[1:]) == batches[0], batches
            account.sync('b')
            account.backup('b', 'export', 'after.zip')
            assert account.archive('before.zip')[0] == account.archive('after.zip')[0], batches
        finally:
            account.origin = old
            gate.shutdown()
            thread.join()
    return f'PASS HTTP 413 reduced the batch, all eight days reached another device {batches}'


def damaged_cache(account):
    """corrupt cached originals and thumbnails"""
    account.run('a', 'add', seed=41)
    account.sync('ab')
    account.run('b', 'sync', fetch=True, keep=2)
    pictures = Path(account.result('b')['folder']).resolve()
    assert pictures.is_relative_to((account.root / 'b').resolve()), pictures
    expected = account.backup('a', 'export', 'source.zip')
    assert counts(expected) == (1, 1, 0)
    account.stop()
    assert counts(account.backup('b', 'export', 'cached.zip')) == (1, 1, 0)
    assert account.archive('cached.zip') == account.archive('source.zip')
    for suffix in ('.part', '.small'):
        part, = pictures.glob('*' + suffix)
        assert not part.is_symlink()
        data = part.read_bytes()
        part.write_bytes(data[:-1] + bytes([data[-1] ^ 1]))
    account.serve()
    assert counts(account.backup('b', 'export', 'repaired.zip')) == (1, 1, 0)
    assert account.archive('repaired.zip') == account.archive('source.zip')
    account.stop()
    return 'PASS offline original and thumbnail, fresh download after same-size cache damage'


def twice_missing(account):
    """one photo on two days"""
    account.run('a', 'add', seed=31)
    account.run('a', 'add', seed=31, day=merge.DAY + 1)
    account.sync('ab')
    assert counts(account.backup('b', 'export', 'fetched.zip')) == (1, 1, 0)
    account.stop()
    done = account.backup('b', 'export', 'offline.zip')
    assert counts(done) == (1, 1, 1), done
    return 'PASS a photo that two days show counts once'


def lost(account):
    """pictures the node has lost"""
    three_photos(account, 'a')
    account.sync('ab')
    sizes = {path.stat().st_size - 16: path for path in account.blobs()}
    sizes[200031].unlink()
    for path in account.blobs():
        if path.stat().st_size == 9016:
            path.unlink()
    done = account.backup('b', 'export')
    days, photos, files = account.archive('backup.zip')
    account.stop()
    assert counts(done) == (3, 3, 1) and len(photos) == 2, done
    assert sorted(photo['size'] for photo in photos.values()) == [200041, 200051], photos
    assert not any('small' in photo for photo in photos.values()) and list(days) == [ONE, TWO]
    return 'PASS a photo that the node has lost is counted, and the others still come'


def cut_off(account):
    """an import cut off while it is sent"""
    three_photos(account, 'x')
    account.backup('x', 'export')
    assert account.backup('a', 'import')['photos'] == 3
    text = account.run('a', 'sync', interrupt=True)
    assert account.result('a')['waiting'] and len(account.blobs()) < 6, account.result('a')
    # Again before the rest is sent, then on the other device before it has seen any.
    assert account.backup('a', 'import')['photos'] == 0
    assert account.backup('b', 'import')['photos'] == 3
    account.sync('abab')
    assert account.sync('ab') == [text, text]
    account.run('b', 'sync', fetch=False)
    records = account.records()
    assert len(account.blobs()) == 6, len(account.blobs())
    assert account.sync('ab') == [text, text] and account.records() == records
    account.stop()
    results = [account.result(device) for device in 'ab']
    assert all(len(result['photos']) == 3 and result['drawings'] == ['M1 1L9 9'] and
               not result['waiting'] for result in results), results
    return 'PASS an import that is cut off while it is sent arrives once'


def drawings(account):
    """drawings of both devices"""
    account.run('a', 'draw', path='M1 1L9 9')
    account.sync('ab')
    account.run('a', 'draw', path='M2 2L8 8')
    account.run('b', 'draw', path='M3 3L7 7')
    account.write('b', 'Walk')
    account.sync('abab')
    three = ['M1 1L9 9', 'M2 2L8 8', 'M3 3L7 7']

    def shown(devices):
        result = [account.result(device) for device in devices]
        assert all(found['text'] == 'Walk' and found['drawings'] == result[0]['drawings']
                   for found in result), result
        return sorted(result[0]['drawings'])

    account.sync('ab')
    assert shown('ab') == three, shown('ab')
    account.backup('b', 'export')
    assert account.backup('x', 'import')['days'] == 1
    account.run('x', 'draw', path='M4 4L6 6')
    account.backup('x', 'export')
    drawn = [name for name in account.archive('backup.zip')[2] if name.endswith('.svg')]
    assert len(drawn) == 4, drawn
    assert account.backup('a', 'import')['days'] == 1
    account.sync('ab')
    for device in 'ba':
        assert account.backup(device, 'import')['days'] == 0
    account.sync('abab')
    assert shown('ab') == three + ['M4 4L6 6'], shown('ab')
    account.stop()
    return 'PASS drawings of two devices and of a backup are all there, once'


merge.Account = Account
merge.CASES = [other_day('ab'), other_day('ba'), held_there('ab'), held_there('ba'),
               on_both, removed_since, photos, without_small, in_account_only, twice_missing,
               lost, cut_off, drawings, damaged_cache, refused_upload]
merge.__file__ = __file__

if __name__ == '__main__':
    merge.main()
