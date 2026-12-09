# SPDX-License-Identifier: BSD-3-Clause
# Loaded only by tests of an AIRWOLF_SANITIZE build (native/CMakeLists.txt puts
# this directory on PYTHONPATH). ASan and UBSan make the native programs these
# scripts start 2-4 times slower, so every subprocess timeout is multiplied by
# AIRWOLF_TIMEOUT_SCALE. subprocess.run, call and check_output all wait through
# Popen.communicate or Popen.wait, so those two are the only ones wrapped.
import importlib.machinery
import importlib.util
import os
import subprocess
import sys
import threading

_scale = float(os.environ.get('AIRWOLF_TIMEOUT_SCALE', '1'))
if _scale != 1:
    _inside = threading.local()
    _communicate = subprocess.Popen.communicate
    _wait = subprocess.Popen.wait

    def _scaled(timeout):
        return None if timeout is None else timeout * _scale

    def communicate(self, input=None, timeout=None):
        # communicate() waits through wait() with its remaining time, which is
        # already scaled.
        _inside.active = True
        try:
            return _communicate(self, input, _scaled(timeout))
        finally:
            _inside.active = False

    def wait(self, timeout=None):
        return _wait(self, timeout if getattr(_inside, 'active', False) else _scaled(timeout))

    subprocess.Popen.communicate = communicate
    subprocess.Popen.wait = wait

# Python imports only the first sitecustomize on its path, and this one comes
# first; run the next, as Homebrew's Python finds its packages through its own.
_here = os.path.dirname(os.path.abspath(__file__))
for _entry in sys.path:
    if os.path.abspath(_entry or '.') == _here:
        continue
    _spec = importlib.machinery.PathFinder.find_spec('sitecustomize', [_entry])
    if _spec and _spec.loader:
        _spec.loader.exec_module(importlib.util.module_from_spec(_spec))
        break
