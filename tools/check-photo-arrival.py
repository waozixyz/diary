#!/usr/bin/env python3
"""A photo appears by itself once it can be read, and a message says so only if it stays away.

Usage: check-photo-arrival.py [--snapshots DIR]

Builds the test program and runs it on a private X server, with photos that fail at first
as they do while another device uploads them or right after an Undo.
"""
import argparse
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading

PROJECT = Path(__file__).resolve().parents[1]
ZIRAN = PROJECT.parents[1] / 'ziran/ziran'
DISPLAY = ('DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'DBUS_SESSION_BUS_ADDRESS')
# The message is dark and lies over the light page.
MESSAGE = {'missing': False, 'still missing': False, 'told': True}


def message_shown(path):
    raw = subprocess.check_output(['import', '-window', 'root', '-resize', '100x175!', '-colorspace',
                                   'Gray', '-depth', '8', 'gray:-'])
    if path:
        subprocess.run(['import', '-window', 'root', path], check=True)
    return sum(value < 80 for value in raw) > 500


def inside(image, snapshots):
    app = subprocess.Popen([ZIRAN / 'tools/refuse-user-data', ZIRAN / 'ziran', 'run', image], stdout=subprocess.PIPE, text=True)
    stop = threading.Timer(60, app.kill)
    stop.start()
    seen = []
    try:
        for line in app.stdout:
            step = line.strip()
            if step in MESSAGE:
                shot = Path(snapshots) / f'{step}.png' if snapshots else None
                assert message_shown(shot) == MESSAGE[step], f'message while {step}'
            seen.append(step)
            if step == 'passed':
                break
    finally:
        stop.cancel()
        app.kill()
        app.wait()
    assert seen == [*MESSAGE, 'passed'], seen
    print('photo arrival checks passed')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--snapshots', default='')
    parser.add_argument('--inside', help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.inside:
        return inside(args.inside, args.snapshots)
    if args.snapshots:
        Path(args.snapshots).mkdir(parents=True, exist_ok=True)
    env = {name: value for name, value in os.environ.items() if name not in DISPLAY}
    with tempfile.TemporaryDirectory() as folder:
        image = Path(folder) / 'photo-arrival.zx'
        subprocess.run([ZIRAN / 'ziran', 'build', PROJECT / 'tools/check-photo-arrival.tsx',
                        '-o', image], check=True, env=env, cwd=PROJECT)
        env['XDG_DATA_HOME'] = folder
        subprocess.run([ZIRAN / 'tools/private-display', '-s', '-screen 0 400x700x24', sys.executable,
                        '-B', __file__, '--inside', image, '--snapshots', args.snapshots],
                       check=True, env=env, cwd=PROJECT)


if __name__ == '__main__':
    main()
