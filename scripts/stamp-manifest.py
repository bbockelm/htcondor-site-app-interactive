#!/usr/bin/env python3
"""Record which build this bundle is, in its app.yaml.

`version` and `revision` are the bundle's own labels. Nothing in the
access point reads them: they are recorded when the bundle is
published, so that "which build was running in October?" is answerable
from the audit trail without having kept the artifacts. A digest
identifies a build uniquely and tells a person nothing.

Usage: stamp-manifest.py [--drop-settings] <app.yaml> [version] [revision]

Rewrites the file in place. An empty or absent value leaves that key
alone, so `make bundle` with no VERSION is exactly what it was.

--drop-settings removes the `settings:` block. Access points from
before site-app settings read app.yaml strictly and refuse a bundle
whose app.yaml has a key they do not know, so a bundle meant for them
must not carry it. See MANIFEST_SETTINGS in the Makefile.

Deliberately not a YAML library: this runs in CI and from a Makefile,
and a dependency for two string keys would be the only one in the
repository. The file is the template's own app.yaml, whose shape is
known -- so the rule is narrow and the failure is loud.
"""

import re
import sys


def stamp(text: str, key: str, value: str) -> str:
    if not value:
        return text
    if "\n" in value or '"' in value:
        raise SystemExit(f"{key}: refusing a value with a quote or a newline: {value!r}")
    line = f"{key}: {value}"
    # An existing key is replaced where it stands, so a hand-written
    # comment above it keeps its subject.
    pattern = re.compile(rf"^{key}:.*$", re.MULTILINE)
    if pattern.search(text):
        return pattern.sub(line, text, count=1)
    return text.rstrip("\n") + "\n" + line + "\n"


def drop_settings(text: str) -> str:
    """Remove the top-level `settings:` key and everything indented under it."""
    out, skipping = [], False
    for line in text.splitlines(keepends=True):
        if re.match(r"^settings:\s*$", line):
            skipping = True
            continue
        if skipping and (line.startswith((" ", "\t")) or not line.strip()):
            continue
        skipping = False
        out.append(line)
    result = "".join(out)
    if re.search(r"^settings:", result, re.MULTILINE):
        raise SystemExit("could not remove the settings block from app.yaml")
    return result


def main() -> None:
    args = sys.argv[1:]
    drop = "--drop-settings" in args
    args = [a for a in args if a != "--drop-settings"]
    if not args:
        raise SystemExit(__doc__)
    path = args[0]
    version = args[1] if len(args) > 1 else ""
    revision = args[2] if len(args) > 2 else ""

    with open(path, encoding="utf-8") as f:
        text = f.read()
    if drop:
        text = drop_settings(text)
    text = stamp(text, "version", version)
    text = stamp(text, "revision", revision)
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)


if __name__ == "__main__":
    main()
