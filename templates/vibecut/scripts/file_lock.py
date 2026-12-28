"""占住一个文件当锁，占着的进程没了自动放开；Mac、Linux 用 fcntl，Windows 用 msvcrt。"""
import contextlib
from pathlib import Path
import time

try:
    import fcntl
except ImportError:
    fcntl = None
    import msvcrt


@contextlib.contextmanager
def file_lock(path):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, 'a', encoding='utf-8') as f:
        if fcntl:
            fcntl.flock(f, fcntl.LOCK_EX)
            yield
            return
        # msvcrt 只锁一段字节：都锁第 1 个字节；被占着就隔一会儿再试，一直等到放开
        while True:
            try:
                f.seek(0)
                msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
                break
            except OSError:
                time.sleep(0.1)
        try:
            yield
        finally:
            f.seek(0)
            msvcrt.locking(f.fileno(), msvcrt.LK_UNLCK, 1)
