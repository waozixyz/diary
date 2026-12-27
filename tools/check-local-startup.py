#!/usr/bin/env python3
"""Type, save and reopen the production portable Diary on a private display."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import subprocess
import sys
import tempfile
import time

from Xlib import X, display, protocol
from PIL import Image
from journal_outbox import stored

REFUSE = str(Path(__file__).resolve().parents[3] / 'ziran/ziran/tools/refuse-user-data')


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sdk", type=Path, required=True)
    parser.add_argument("--package", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--snapshot", type=Path, required=True)
    args = parser.parse_args()
    sys.path.insert(0, str(args.sdk / "tests/benchmarks/gui"))
    from session import Xvfb

    package = args.package.resolve()
    config = package / "launch.json"
    image = package / json.loads(config.read_text())["image"]
    report = {"image_sha256": digest(image),
              "runner_sha256": digest(package / "ziran-ui"),
              "host": platform.node(), "platform": platform.platform(),
              "arch": platform.machine(), "launch_config": json.loads(config.read_text()),
              "measured": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
              "workload": "fresh local journal; type, autosave, reopen and append",
              "runs": [], "passed": False}
    if args.output.exists():
        previous = json.loads(args.output.read_text())
        report["prior_attempts"] = previous.pop("prior_attempts", []) + [previous]
    for name in ("DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS"):
        os.environ.pop(name, None)
    private = Xvfb(Xvfb.free_index())
    connection = display.Display(private.display_name)
    try:
        with tempfile.TemporaryDirectory(dir=os.environ.get("TMPDIR")) as temporary:
            env = dict(os.environ, DISPLAY=private.display_name,
                       HARMONY_DESKTOP_RECOVERY="0", LIBGL_ALWAYS_SOFTWARE="1",
                       EGL_PLATFORM="x11", XDG_DATA_HOME=temporary,
                       XDG_CONFIG_HOME=temporary + "/config",
                       XDG_CACHE_HOME=temporary + "/cache",
                       ZX_NAMESPACE_ROOT=temporary)

            def x(*arguments):
                return subprocess.check_output(["xdotool", *arguments], env=env,
                                               text=True, timeout=10).strip()

            expected = "Local diary without account"
            for index in range(2):
                run = {}
                report["runs"].append(run)
                with tempfile.TemporaryFile(dir=temporary) as output:
                    process = subprocess.Popen([REFUSE, package / "ziran-ui", "--config", config],
                                               cwd=package, env=env, stdout=output,
                                               stderr=subprocess.STDOUT)
                    window = None
                    try:
                        deadline = time.monotonic() + 15
                        while time.monotonic() < deadline and process.poll() is None:
                            windows = [w for w in connection.screen().root.query_tree().children
                                       if w.get_attributes().map_state == X.IsViewable
                                       and w.get_wm_name() == "Diary"]
                            if len(windows) == 1:
                                window = windows[0]
                                break
                            time.sleep(.05)
                        if window is None:
                            raise RuntimeError("Diary did not open its native window")
                        x("windowsize", "--sync", str(window.id), "390", "780",
                          "windowfocus", str(window.id))
                        time.sleep(1)
                        x("mousemove", "--window", str(window.id), "48", "193", "click", "1")
                        if index:
                            if stored(temporary) != expected:
                                raise RuntimeError("Reopening changed the saved journal")
                            x("key", "ctrl+End", "Return")
                            addition = "Reopened draft"
                            expected += "\n" + addition
                        else:
                            addition = expected
                        x("type", "--clearmodifiers", "--delay", "40", addition)
                        deadline = time.monotonic() + 15
                        while time.monotonic() < deadline and stored(temporary) != expected:
                            time.sleep(.1)
                        run["saved_text"] = stored(temporary)
                        if run["saved_text"] != expected:
                            raise RuntimeError("Local editor did not save the expected journal")
                        geometry = window.get_geometry()
                        pixels = window.get_image(0, 0, geometry.width, geometry.height,
                                                  X.ZPixmap, 0xffffffff)
                        args.snapshot.parent.mkdir(parents=True, exist_ok=True)
                        Image.frombytes("RGB", (geometry.width, geometry.height),
                                        pixels.data, "raw", "BGRX").save(args.snapshot)
                        window.send_event(protocol.event.ClientMessage(
                            window=window, client_type=connection.intern_atom("WM_PROTOCOLS"),
                            data=(32, [connection.intern_atom("WM_DELETE_WINDOW"), 0, 0, 0, 0])))
                        connection.flush()
                        if process.wait(timeout=10) != 0:
                            raise RuntimeError("Diary did not close cleanly")
                    finally:
                        if process.poll() is None:
                            process.kill()
                            process.wait()
                        output.seek(0)
                        run["returncode"] = process.returncode
                        run["process_output_raw"] = output.read().decode(errors="replace")
            report["passed"] = True
    except Exception as error:
        report["error"] = str(error)
        raise
    finally:
        connection.close()
        private.close()
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(report, indent=2) + "\n")
        print(args.output)


if __name__ == "__main__":
    main()
