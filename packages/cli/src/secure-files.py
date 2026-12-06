"""Filesystem adapter for paths relative to an already authorized repository.
No shell, Git hooks, repository config imports, or symlink traversal.
"""
import base64
import ctypes
import hashlib
import json
import os
import secrets
import stat
import subprocess
import sys

def path_parts(path):
    parts = path.split("/")
    if any(p in ("", ".", "..") or p.lower() == ".git" or "\\" in p for p in parts):
        raise ValueError("unsafe_path")
    return parts

def parent(root_fd, path):
    parts = path_parts(path)
    folder = os.dup(root_fd)
    try:
        for part in parts[:-1]:
            child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=folder)
            os.close(folder)
            folder = child
        return folder, parts[-1]
    except BaseException:
        os.close(folder)
        raise

def file_kind(root, path):
    """Return the first opaque component, or the type of an accessible leaf."""
    parts = path_parts(path)
    folder = os.dup(root)
    try:
        for index, part in enumerate(parts):
            prefix = "/".join(parts[:index + 1])
            try:
                if index == len(parts) - 1:
                    info = os.stat(part, dir_fd=folder, follow_symlinks=False)
                    return True if stat.S_ISREG(info.st_mode) else prefix
                child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=folder)
            except FileNotFoundError:
                return None
            except OSError:
                return prefix
            os.close(folder)
            folder = child
    finally:
        os.close(folder)

def inventory(root, request):
    # The result is position-aligned. An opaque path can itself be named "regular",
    # so use true for a regular file, null for missing, and a path for opaque.
    return [file_kind(root, path) for path in request["paths"]]

def read(folder, name, maximum):
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=folder)
    with os.fdopen(fd, "rb") as stream:
        st = os.fstat(stream.fileno())
        if not stat.S_ISREG(st.st_mode) or st.st_size > maximum:
            raise ValueError("opaque_or_oversized_file")
        data = stream.read(maximum + 1)
        if len(data) > maximum:
            raise ValueError("opaque_or_oversized_file")
        return data, st

def batch(root, request):
    files, skipped, deleted, opaque = [], [], [], []
    remaining = request["maxTotal"]
    for path in request["paths"]:
        folder = None
        try:
            folder, name = parent(root, path)
            data, _ = read(folder, name, min(remaining, request["maxFile"]))
            text = data.decode("utf-8")
            if "\0" in text:
                raise ValueError("binary_file")
            files.append({"path": path, "text": text})
            remaining -= len(data)
        except FileNotFoundError:
            deleted.append(path)
        except OSError:
            skipped.append(path)
            prefix = file_kind(root, path)
            if isinstance(prefix, str):
                opaque.append(prefix)
        except ValueError:
            skipped.append(path)
        finally:
            if folder is not None:
                os.close(folder)
    return {"files": files, "skipped": skipped, "deleted": deleted, "opaque": opaque}

def apply(root, request):
    folder, name = parent(root, request["path"])
    recovery = ".doc-maintain-recovery-" + secrets.token_hex(12)
    temp = ".doc-maintain-new-" + secrets.token_hex(12)
    expected = request["preimage"]
    try:
        before, st = read(folder, name, 1_048_576)
        if hashlib.sha256(before).hexdigest() != expected or st.st_nlink != 1:
            raise ValueError("stale_preimage")
        replacement = base64.b64decode(request["after"], validate=True)
        fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=folder)
        with os.fdopen(fd, "wb") as stream:
            stream.write(replacement)
            os.fchmod(stream.fileno(), stat.S_IMODE(st.st_mode) & 0o777)
            stream.flush()
            os.fsync(stream.fileno())
        # Hold the precise displaced entry. Install via no-clobber link, so a second
        # editor creating a file during the operation always keeps their own path.
        os.rename(name, recovery, src_dir_fd=folder, dst_dir_fd=folder)
        try:
            held, original = read(folder, recovery, 1_048_576)
            if original.st_ino != st.st_ino or hashlib.sha256(held).hexdigest() != expected:
                raise ValueError("concurrent_edit")
            os.link(temp, name, src_dir_fd=folder, dst_dir_fd=folder, follow_symlinks=False)
        except BaseException:
            try:
                os.link(recovery, name, src_dir_fd=folder, dst_dir_fd=folder, follow_symlinks=False)
                os.unlink(recovery, dir_fd=folder)
            except FileExistsError:
                pass
            raise
        os.fsync(folder)
        # Retain the displaced inode. Editors with open descriptors cannot lose
        # late writes, and interrupted swaps are recoverable by the maintainer.
        return {"applied": True, "recovery": "/".join(request["path"].split("/")[:-1] + [recovery])}
    finally:
        try:
            os.unlink(temp, dir_fd=folder)
        except FileNotFoundError:
            pass
        os.close(folder)

def apply_at_head(root, request):
    # Keep Git's reference transaction prepared while replacing the target.
    # Abort releases the locks without moving HEAD or committing any objects.
    with subprocess.Popen(
        ["git", "--no-replace-objects", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false",
         "-C", request["root"], "update-ref", "--stdin"],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        text=True,
        env={"PATH": os.environ["PATH"], "LC_ALL": "C", "GIT_CONFIG_NOSYSTEM": "1",
             "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_NO_LAZY_FETCH": "1", "GIT_ALLOW_PROTOCOL": ""},
    ) as reference:
        try:
            reference.stdin.write("start\nverify HEAD " + request["expectedHead"] + "\nprepare\n")
            reference.stdin.flush()
            if reference.stdout.readline().strip() != "start: ok" or reference.stdout.readline().strip() != "prepare: ok":
                raise ValueError("stale_head")
            return apply(root, request)
        finally:
            try:
                reference.stdin.write("abort\n")
                reference.stdin.flush()
            except BrokenPipeError:
                pass

def export_site(root, request):
    folder, name = parent(root, request["output"])
    stage = ".doc-maintain-scaffold-" + secrets.token_hex(12)
    os.mkdir(stage, 0o700, dir_fd=folder)
    staged = os.open(stage, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=folder)
    try:
        for file in request["files"]:
            relative = file["path"]
            # Plan is generated from the fixed in-process recipe, with no remote templates.
            for depth in range(1, len(relative.split("/"))):
                directory = "/".join(relative.split("/")[:depth])
                local, part = parent(staged, directory)
                try:
                    try:
                        os.mkdir(part, 0o755, dir_fd=local)
                    except FileExistsError:
                        pass
                finally:
                    os.close(local)
            local, part = parent(staged, relative)
            try:
                fd = os.open(part, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644, dir_fd=local)
                with os.fdopen(fd, "w", encoding="utf-8") as stream:
                    stream.write(file["text"])
                    stream.flush()
                    os.fsync(stream.fileno())
            finally:
                os.close(local)
        libc = ctypes.CDLL(None, use_errno=True)
        if sys.platform == "darwin":
            rename, flags = libc.renameatx_np, 4  # RENAME_EXCL
        elif sys.platform.startswith("linux"):
            rename, flags = libc.renameat2, 1  # RENAME_NOREPLACE
        else:
            raise ValueError("atomic_create_directory_unavailable")
        if rename(folder, stage.encode(), folder, name.encode(), flags) != 0:
            raise OSError(ctypes.get_errno(), "atomic_create_directory_failed")
        os.fsync(folder)
        return {"created": request["output"], "files": len(request["files"]), "publishing": "manual_approval"}
    finally:
        os.close(staged)
        # A failed export can remove only this process's exclusive staging subtree.
        import shutil
        if shutil.rmtree.avoids_symlink_attacks:
            try:
                shutil.rmtree(stage, dir_fd=folder)
            except FileNotFoundError:
                pass
        os.close(folder)

def main():
    req = json.load(sys.stdin)
    root = os.open(req["root"], os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        dispatch = {"inventory": inventory, "read": batch, "apply": apply_at_head, "export_site": export_site}
        print(json.dumps(dispatch[req["op"]](root, req)))
    finally:
        os.close(root)

try:
    main()
except (ValueError, OSError):
    sys.exit("local_file_operation_failed")
