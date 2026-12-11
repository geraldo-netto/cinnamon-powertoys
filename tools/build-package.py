#!/usr/bin/env python3
"""Build the distributable archive, byte for byte the same every time.

A release archive that differs between two builds of the same commit cannot be
verified by anyone: the checksum published beside it says only which machine
built it. So every entry here is written with a fixed timestamp, a fixed mode
and in sorted order, and the checksum is emitted alongside.

What goes in is the Cinnamon Spices submission layout and nothing else - the
payload directory plus the wrapper assets, and the licence and illustration
the README links to - which is also what
tools/check-layout.sh already holds the working tree to. The repository's own
tooling, tests, policy and coverage output are development artifacts and are
not shipped; the archive is the evidence of that rather than the intention.
"""

import argparse
import hashlib
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import zipfile

# The earliest timestamp the zip format can record. Any fixed value would do;
# this one is conventionally "no time", so nothing reads a build date out of
# an archive that deliberately does not have one.
EPOCH = (1980, 1, 1, 0, 0, 0)

# The Spices wrapper, plus what its README links to: the licence, whose terms
# require the notice to travel with every copy, and the panel illustration.
WRAPPER_ASSETS = ("info.json", "README.md", "screenshot.png", "LICENSE", "docs/panel.png")

# Regular files are readable by everyone and writable by their owner. The
# helper is the one entry that also has to be executable, because it is a
# program the user's session runs.
FILE_MODE = 0o644
EXECUTABLE_MODE = 0o755
DIRECTORY_MODE = 0o755
EXECUTABLES = ("powertoys-helper",)


def fail(message: str) -> None:
    print(f"package FAIL  {message}", file=sys.stderr)
    raise SystemExit(1)


def run_check(root: Path, argv: list[str]) -> None:
    result = subprocess.run(argv, cwd=root)
    if result.returncode != 0:
        fail(f"{argv[1]} rejected the tree")


def read_metadata(root: Path, uuid: str) -> dict:
    path = root / "files" / uuid / "metadata.json"
    try:
        metadata = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        fail(f"{path}: {error}")
    for field in ("uuid", "name", "description", "version", "url", "cinnamon-version"):
        if not metadata.get(field):
            fail(f"{path}: metadata is missing {field}")
    if metadata["uuid"] != uuid:
        fail(f"{path}: metadata names {metadata['uuid']}, not {uuid}")
    version = str(metadata["version"])
    if any(character in version for character in "/ \t"):
        fail(f"{path}: version {version!r} cannot name a file")
    return metadata


def check_paths(root: Path, uuid: str, policy: Path, helper: str) -> None:
    """The helper path is written in the applet and in the action, and an
    archive that disagrees with the action installs a working applet whose
    every privileged change asks for a password again."""
    applet = (root / "files" / uuid / "applet.js").read_text(encoding="utf-8")
    if f'"{helper}"' not in applet:
        fail(f"applet.js does not run the installed helper {helper}")
    if not policy.is_file():
        fail(f"no polkit action at {policy}")
    if f">{helper}<" not in policy.read_text(encoding="utf-8"):
        fail(f"{policy.name} does not authorise the installed helper {helper}")


def payload(root: Path, uuid: str) -> list[tuple[str, Path]]:
    """Every shipped file and directory, as named in the archive."""
    base = root / "files" / uuid
    entries = [
        (f"{uuid}/", root),
        (f"{uuid}/files/", root / "files"),
        (f"{uuid}/files/{uuid}/", base),
    ]
    for path in sorted(base.rglob("*")):
        # rglob does not descend into a linked directory, so a link would
        # leave its whole subtree out of the archive without a word.
        if path.is_symlink():
            fail(f"{path} is a link, not a file or directory the archive can carry")
        if path.is_dir():
            entries.append((f"{uuid}/files/{uuid}/{path.relative_to(base)}/", path))
            continue
        if not path.is_file():
            fail(f"{path} is not a regular file")
        entries.append((f"{uuid}/files/{uuid}/{path.relative_to(base)}", path))
    for name in WRAPPER_ASSETS:
        asset = root / name
        if asset.is_symlink() or not asset.is_file():
            fail(f"missing wrapper asset {name}")
        # Every directory an asset sits in is an explicit entry, as in the payload.
        for parent in reversed(Path(name).parents[:-1]):
            directory = (f"{uuid}/{parent}/", root / parent)
            if directory not in entries:
                entries.append(directory)
        entries.append((f"{uuid}/{name}", asset))
    return sorted(entries)


def write_archive(entries: list[tuple[str, Path]], destination: Path) -> None:
    with zipfile.ZipFile(destination, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for name, source in entries:
            info = zipfile.ZipInfo(name, date_time=EPOCH)
            info.create_system = 3
            if source.is_dir() and not source.is_symlink():
                info.external_attr = ((stat.S_IFDIR | DIRECTORY_MODE) << 16) | 0x10
                info.compress_type = zipfile.ZIP_STORED
                archive.writestr(info, b"")
                continue
            executable = source.name in EXECUTABLES
            mode = EXECUTABLE_MODE if executable else FILE_MODE
            info.external_attr = (stat.S_IFREG | mode) << 16
            info.compress_type = zipfile.ZIP_DEFLATED
            archive.writestr(info, source.read_bytes())


def staged_file(directory: Path, name: str) -> Path:
    descriptor, path = tempfile.mkstemp(prefix=f".{name}.", dir=directory)
    os.close(descriptor)
    # A published file's mode is stated, like every mode inside the archive,
    # not the owner-only mode a temporary file is created with.
    os.chmod(path, 0o644)
    return Path(path)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, default=Path("."))
    parser.add_argument("--uuid", required=True)
    parser.add_argument("--policy", type=Path, required=True)
    parser.add_argument("--helper", required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()

    root = args.root.resolve()
    metadata = read_metadata(root, args.uuid)
    run_check(root, ["sh", "tools/check-layout.sh", args.uuid, "files"])
    policy = (root / args.policy).resolve()
    run_check(root, ["python3", "tools/check-policy.py", str(policy), args.helper])
    check_paths(root, args.uuid, policy, args.helper)
    entries = payload(root, args.uuid)

    # The output directory is the caller's: earlier releases and anything else
    # kept there stay. This run owns two names in it, and each is written under
    # a temporary name beside it and renamed into place only once both exist.
    args.output.mkdir(parents=True, exist_ok=True)
    archive = args.output / f"{args.uuid}-{metadata['version']}.zip"
    checksum = archive.with_name(archive.name + ".sha256")
    staged = []
    try:
        staged_archive = staged_file(args.output, archive.name)
        staged.append(staged_archive)
        write_archive(entries, staged_archive)
        digest = hashlib.sha256(staged_archive.read_bytes()).hexdigest()
        staged_checksum = staged_file(args.output, checksum.name)
        staged.append(staged_checksum)
        staged_checksum.write_text(f"{digest}  {archive.name}\n", encoding="utf-8")
        os.replace(staged_archive, archive)
        os.replace(staged_checksum, checksum)
    finally:
        for path in staged:
            path.unlink(missing_ok=True)

    print(f"package ok   {archive}")
    print(f"             {digest}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
