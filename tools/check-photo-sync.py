#!/usr/bin/env python3
"""Diary photos between two devices of a synthetic account and a private Mesh node.

Runs in its own network namespace with temporary data only."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import time

PROJECT = Path(__file__).resolve().parents[1]
MESH = PROJECT.parent / 'mesh-server/mesh'
BINARY = PROJECT / 'build/photo-sync-device'
ORIGIN = 'http://127.0.0.1:18293'
DAY = 20261201


def main():
    if len(sys.argv) == 1:
        namespace = os.readlink('/proc/self/ns/net')
        subprocess.run(['unshare', '-rn', sys.executable, '-B', __file__, namespace], check=True)
        return
    assert os.readlink('/proc/self/ns/net') != sys.argv[1], 'network isolation required'
    subprocess.run(['ip', 'link', 'set', 'lo', 'up'], check=True)
    with tempfile.TemporaryDirectory(prefix='diary-photo-sync-') as folder:
        scenario(Path(folder))


def scenario(root):
    clean = {key: value for key, value in os.environ.items()
             if not key.startswith(('MESH_', 'DAOCHI_')) and key not in
             ('DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'DBUS_SESSION_BUS_ADDRESS')}
    clean.update(HOME=str(root), XDG_CONFIG_HOME=str(root / 'config'),
                 HARMONY_DESKTOP_RECOVERY='0', NO_PROXY='*', no_proxy='*')

    def server(**extra):
        env = dict(clean, XDG_DATA_HOME=str(root / 'node-data'), MESH_ADDR='127.0.0.1:18293',
                   MESH_DB=str(root / 'mesh.db'), MESH_NODE_IDENTITY_KEY_FILE=str(root / 'node.key'),
                   MESH_TOKEN_SECRET_HEX='00' * 32, MESH_LAN_ONLY='1', MESH_LAN_NETWORKS='127.0.0.1/8',
                   MESH_BASE_URL=ORIGIN, MESH_LAN_DISCOVERY='0', MESH_NODE_SYNC_INTERVAL_SECONDS='0', **extra)
        node = subprocess.Popen([str(MESH)], env=env, cwd=root,
                                stdout=subprocess.DEVNULL, stderr=open(root / 'node.log', 'ab'))
        deadline = time.monotonic() + 10
        while True:
            assert node.poll() is None and time.monotonic() < deadline, \
                (root / 'node.log').read_text(errors='replace')[-2000:]
            try:
                socket.create_connection(('127.0.0.1', 18293), timeout=.2).close()
                return node
            except OSError:
                time.sleep(.05)

    def stop(node):
        node.terminate()
        node.wait(timeout=10)

    def document(device, name):
        return root / device / 'ziran/diary-photo-sync-test' / name

    def run(device, mode, **values):
        control = document(device, 'control.json')
        control.parent.mkdir(parents=True, exist_ok=True)
        control.write_text(json.dumps(dict(dict(mode=mode, origin=ORIGIN, day=DAY, wait=12000), **values)))
        done = subprocess.run([str(BINARY)], env=dict(clean, XDG_DATA_HOME=str(root / device)),
                              text=True, capture_output=True, timeout=40)
        assert done.returncode == 0, done.stdout[-1500:] + done.stderr[-1500:]
        return None if mode == 'init' else json.loads(document(device, 'result.json').read_text())

    def blobs():
        return [path for path in (root / 'mesh.db.blobs').rglob('*') if path.is_file()]

    run('a', 'init')
    document('b', 'x').parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(document('a', 'fixture-keys.json'), document('b', 'fixture-keys.json'))

    # Offline: the photo is in the entry and waits.
    first = run('a', 'add', seed=7)
    assert len(first['photos']) == 1 and first['waiting'], first
    offline = run('a', 'sync', wait=2000)
    assert offline['waiting'] and offline['syncs'] == 0 and offline['photos'] == first['photos'], offline
    print('PASS offline, a photo stays in its entry and waits')

    node = server()
    try:
        cut = run('a', 'sync', interrupt=True)
        assert cut['waiting'] and cut['photos'] == first['photos'], cut
        again = run('a', 'sync')
        assert not again['waiting'] and again['photos'] == first['photos'], again
        assert len(blobs()) == 2, blobs()
        assert not list(Path(again['folder']).glob('*.sealed')), 'no sealed copy stays behind'
        print('PASS an interrupted upload is finished after a restart, each part once')

        there = run('b', 'sync', fetch=True)
        assert there['photos'] == first['photos'] and there['text'] == first['text'], there
        fetched = json.loads(document('b', 'fetched.json').read_text())
        assert len(fetched) == 2 and fetched[0] == first['photos'][0], fetched
        print('PASS another device shows the entry and opens photo and preview')

        # The node holds nothing readable.
        secret = [path.read_bytes() for path in Path(again['folder']).glob('*.jpg')]
        for path in root.glob('mesh.db*'):
            for file in ([path] if path.is_file() else [p for p in path.rglob('*') if p.is_file()]):
                data = file.read_bytes()
                assert not any(content[:64] in data for content in secret), file
                assert first['photos'][0].encode() not in data or file.name.startswith('mesh.db'), file
        print('PASS the node keeps only sealed bytes')

        # The same picture on both devices is stored once.
        run('b', 'add', seed=7)
        both = run('b', 'sync')
        assert not both['waiting'] and len(blobs()) == 2, both
        print('PASS the same picture is stored once')
    finally:
        stop(node)

    node = server(**LIMIT)
    try:
        run('a', 'sync')
        run('a', 'add', seed=11)
        full = run('a', 'sync')
        assert full['full'] and full['waiting'] and len(full['photos']) == 2, full
        assert len(blobs()) == 2
        run('b', 'sync')
        text = run('b', 'sync')
        assert text['text'].count('](photos/') == 3, text
        print('PASS with full storage the text is saved and the photo stays on the device')
    finally:
        stop(node)

    node = server()
    try:
        later = run('a', 'sync')
        assert not later['waiting'] and len(blobs()) == 4, later
        print('PASS with room again the photo follows')
    finally:
        stop(node)


LIMIT = {'MESH_ACCOUNT_STORAGE_LIMIT_BYTES': '330000'}

if __name__ == '__main__':
    main()
