#!/usr/bin/env python3
"""Add two photos to today's entry through the system dialog and reopen it.

Usage: check-photos.py --snapshots DIR COMMAND...
       (e.g. ../../ziran/ziran/ziran run build/diary.zx)

Runs the portable image on a private X server with a new journal and no
account. The photos have to be in the entry and on this device at once, upright
and without metadata, also after Diary was started again, and the chosen files
have to stay as they are.
"""
import argparse
import hashlib
from importlib import import_module
import io
import json
from pathlib import Path
import subprocess
import tempfile
import time

from PIL import Image

from journal_outbox import stored

typing = import_module('check-typing-save')
RED, BLUE = (200, 30, 30), (30, 30, 200)


def pictures(folder):
    """A large picture lying on its side with a location, and a small one."""
    lying = Image.new('RGB', (3000, 2000), BLUE)
    lying.paste(RED, (0, 0, 1000, 2000))
    exif = Image.Exif()
    exif[0x0112] = 6
    exif.get_ifd(0x8825)[1] = 'N'
    lying.save(folder / 'a.jpg', exif=exif)
    Image.new('RGB', (300, 200), BLUE).save(folder / 'b.png')
    return {path: path.read_bytes() for path in folder.iterdir()}


def kept(root):
    """The photo records waiting on this device."""
    for path in Path(root).rglob('*-pending-v1.json'):
        rows = json.loads(path.read_bytes()).get('retained', {}).values()
        return [json.loads(row['document']) for row in rows
                if row['collection'] == 'private.entity.v1.photos']
    return []


def wait(what, condition, seconds=15):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if condition():
            return
        time.sleep(.1)
    raise AssertionError(what)


def screen(app, path=None):
    raw = subprocess.check_output(['import', '-window', 'root', 'png:-'], env=app.env)
    if path:
        path.write_bytes(raw)
    return Image.open(io.BytesIO(raw)).convert('RGB')


def shows(app, color):
    picture = screen(app)
    return sum(all(abs(a - b) < 24 for a, b in zip(picture.getpixel((x, y)), color))
               for x in range(0, picture.width, 4)
               for y in range(0, picture.height, 4)) > 200


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--snapshots', type=Path, required=True)
    parser.add_argument('--button', type=int, nargs=2, required=True,
                        help='where the photo button is in the window')
    parser.add_argument('--photo', type=int, nargs=2, required=True,
                        help='where a photo of the entry is')
    parser.add_argument('--remove', type=int, nargs=2,
                        help='where the large view removes it')
    parser.add_argument('--undo', type=int, nargs=2, help='where its toast takes that back')
    parser.add_argument('command', nargs=argparse.REMAINDER)
    args = parser.parse_args()
    args.snapshots.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as profile, tempfile.TemporaryDirectory() as chosen:
        originals = pictures(Path(chosen))
        app = typing.Diary(args.command, typing.private_env(profile))

        def body():
            try:
                window = app.start()
                app.x('mousemove', '--window', window, '48', '193', 'click', '1')
                app.x('type', '--delay', '40', 'Before')
                wait('the text', lambda: stored(profile) == 'Before')
                app.kill()
                app.start()
                time.sleep(2)
                screen(app, args.snapshots / 'empty.png')
                app.x('mousemove', *map(str, args.button), 'click', '1')
                time.sleep(2)
                screen(app, args.snapshots / 'dialog.png')
                dialog = app.x('search', '--sync', '--onlyvisible', '--name',
                               '^Attach photo$').splitlines()[-1]
                app.x('windowfocus', '--sync', dialog)
                app.x('key', 'ctrl+l')
                time.sleep(1)
                app.x('key', 'ctrl+a')
                app.x('type', '--delay', '40', chosen + '/')
                time.sleep(1)
                app.x('key', 'Return')
                time.sleep(2)
                screen(app, args.snapshots / 'folder.png')
                app.x('mousemove', '400', '82', 'click', '1')
                app.x('key', 'ctrl+a')
                time.sleep(.5)
                app.x('key', 'Return')
                wait('two photo records', lambda: len(kept(profile)) == 2)
                wait('two embeds', lambda: (stored(profile) or '').count('](photos/') == 2)
                assert stored(profile).startswith('Before\n!['), 'photos follow the text'
                for photo in kept(profile):
                    assert photo['hash'] in stored(profile), 'an embed for each photo'
                    for part in (photo, photo['preview']):
                        file, = Path(profile).rglob(part['hash'] + '.jpg')
                        data = file.read_bytes()
                        assert hashlib.sha256(data).hexdigest() == part['hash']
                        assert len(data) == part['size']
                        assert not dict(Image.open(file).getexif())
                tall = max(kept(profile), key=lambda photo: photo['height'])
                assert (tall['width'], tall['height']) == (1707, 2560), tall
                wait('the photos on the screen', lambda: shows(app, RED) and shows(app, BLUE))
                screen(app, args.snapshots / 'added.png')
                app.kill()
                app.start()
                wait('the photos after a restart',
                     lambda: shows(app, RED) and shows(app, BLUE), 20)
                screen(app, args.snapshots / 'again.png')
                app.x('mousemove', *map(str, args.button), 'click', '1')
                time.sleep(2)
                screen(app, args.snapshots / 'gallery.png')
                app.x('mousemove', *map(str, args.button), 'click', '1')
                wait('the entry again', lambda: shows(app, RED) and shows(app, BLUE))
                app.x('mousemove', *map(str, args.photo), 'click', '1')
                time.sleep(2)
                screen(app, args.snapshots / 'large.png')
                if args.remove:
                    first = stored(profile)
                    app.x('mousemove', *map(str, args.remove), 'click', '1')
                    wait('one photo less', lambda: (stored(profile) or '').count('](photos/') == 1)
                    time.sleep(1)
                    screen(app, args.snapshots / 'removed.png')
                    app.x('mousemove', *map(str, args.undo), 'click', '1')
                    wait('the photo back', lambda: stored(profile) == first)
                    assert len(kept(profile)) == 2
                assert {path: path.read_bytes() for path in Path(chosen).iterdir()} == originals
            except Exception:
                screen(app, args.snapshots / 'failed.png')
                raise
            finally:
                app.kill()

        typing.with_display(app.env, body)
    print('photos are in the entry at once and after a restart')


if __name__ == '__main__':
    main()
