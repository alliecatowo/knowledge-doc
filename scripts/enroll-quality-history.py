"""Select immutable Git change pairs for blind review, without reading file contents."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import subprocess
import sys

OBJECT_ID = re.compile(r"(?:[0-9a-f]{40}|[0-9a-f]{64})")
FAMILY = re.compile(r"[a-z][a-z0-9_-]{0,63}")
SOURCE_EXTENSIONS = (b".js", b".jsx", b".mjs", b".cjs", b".ts", b".tsx", b".py", b".graphql", b".gql")
DOC_EXTENSIONS = (b".md", b".mdx", b".rst", b".adoc")
STRATA = ("source_and_docs", "source_only", "other")


def git(checkout, *arguments):
    environment = {
        "PATH": os.environ["PATH"], "LC_ALL": "C", "GIT_CONFIG_GLOBAL": os.devnull,
        "GIT_CONFIG_NOSYSTEM": "1", "GIT_TERMINAL_PROMPT": "0", "GIT_NO_LAZY_FETCH": "1",
        "GIT_NO_REPLACE_OBJECTS": "1", "GIT_ALLOW_PROTOCOL": "",
    }
    return subprocess.check_output(
        ["git", "-c", "core.hooksPath=" + os.devnull, "--no-pager", "-C", str(checkout), *arguments],
        env=environment, stderr=subprocess.DEVNULL, timeout=30,
    )


def bucket(paths):
    has_source = any(p.endswith(SOURCE_EXTENSIONS) or p.rsplit(b"/", 1)[-1] == b"package.json" for p in paths)
    has_doc = any(p.endswith(DOC_EXTENSIONS) for p in paths)
    if has_source:
        return "source_and_docs" if has_doc else "source_only"
    return "other"


def select_family(source, source_dir, seed, count, window):
    family = source["family_id"]
    tip = source["tip"]
    if not FAMILY.fullmatch(family) or not OBJECT_ID.fullmatch(tip):
        raise ValueError("Expected an opaque family ID and a full commit ID")
    checkout = (source_dir / source["checkout"]).resolve(strict=True)
    if git(checkout, "rev-parse", "--verify", tip + "^{commit}").decode().strip() != tip:
        raise ValueError("Tip must resolve to the specified commit")
    lines = git(checkout, "rev-list", "--parents", "--no-merges", "--max-count=" + str(window), tip)
    candidates = []
    for line in lines.decode("ascii").splitlines():
        commits = line.split()
        if len(commits) != 2:
            continue
        head, base = commits
        if not all(OBJECT_ID.fullmatch(oid) for oid in commits):
            raise ValueError("Unexpected Git object ID")
        paths = git(checkout, "diff-tree", "-r", "-z", "--no-commit-id", "--name-only",
                    "--no-renames", "--no-ext-diff", "--no-textconv", base, head, "--").split(b"\0")
        paths = [p.lower() for p in paths if p]
        if not paths:
            continue
        rank = sha256(f"{seed}\0{family}\0{base}\0{head}".encode()).hexdigest()
        candidates.append((rank, bucket(paths), base, head))
    if len(candidates) < count:
        raise ValueError(f"{family} has {len(candidates)} eligible pairs for {count} requested")
    candidates.sort()
    # Path categories balance enrollment. Human reviewers assign the expected outcomes separately.
    source_quota = 2 * count // 5
    quotas = (source_quota, source_quota, count - 2 * source_quota)
    chosen = []
    for name, quota in zip(STRATA, quotas):
        chosen.extend([case for case in candidates if case[1] == name][:quota])
    selected = set(chosen)
    chosen.extend([case for case in candidates if case not in selected][:count - len(chosen)])
    return family, checkout, sorted(chosen)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sources", type=Path, required=True,
                        help="private JSON list of family_id, checkout, tip and role")
    parser.add_argument("--role", choices=["pilot", "holdout", "rehearsal"], required=True)
    parser.add_argument("--seed", required=True)
    parser.add_argument("--per-family", type=int, default=25)
    parser.add_argument("--window", type=int, default=240)
    parser.add_argument("--out", type=Path, required=True, help="new private manifest")
    args = parser.parse_args()
    if not 1 <= args.per_family <= args.window <= 1000 or not (0 < len(args.seed) <= 128):
        parser.error("Expected 1 <= per-family <= window <= 1000 and a seed of 1 to 128 characters")
    rows = json.loads(args.sources.read_text())
    if not isinstance(rows, list):
        parser.error("Sources must be a list")
    identities = [set() for _ in range(4)]
    for entry in rows:
        checkout = (args.sources.resolve().parent / entry["checkout"]).resolve(strict=True)
        root = git(checkout, "rev-parse", "--absolute-git-dir").decode().strip()
        values = [entry["family_id"], root, str(entry.get("repository", "")).strip().casefold(), entry.get("github_id")]
        for seen, value in zip(identities, values):
            if value and value in seen:
                parser.error("Each repository family must appear only once across all roles")
            if value:
                seen.add(value)
    sources = sorted((s for s in rows if s["role"] == args.role), key=lambda s: s["family_id"])
    if not sources or len(sources) > 100 or len({s["family_id"] for s in sources}) != len(sources):
        parser.error("Expected 1 to 100 distinct families for this role")
    if args.out.exists():
        parser.error("Output already exists")
    # The source ledger is operator input. Never fetch missing revisions or execute project programs.
    with ThreadPoolExecutor(max_workers=4) as pool:
        batches = list(pool.map(lambda s: select_family(s, args.sources.resolve().parent,
                                                         args.seed, args.per_family, args.window), sources))
    cases, pairs, roots = [], set(), set()
    counts = {name: 0 for name in STRATA}
    for family, checkout, chosen in batches:
        if checkout in roots:
            raise ValueError("A checkout cannot represent two families")
        roots.add(checkout)
        for rank, name, base, head in chosen:
            if (base, head) in pairs:
                raise ValueError("The selected families share a commit pair")
            pairs.add((base, head))
            counts[name] += 1
            cases.append({"case_id": "case-" + rank[:24], "family_id": family,
                          "adapter": "unclassified", "drift_class": "unclassified",
                          "document_kind": "unclassified",
                          "checkout": os.path.relpath(checkout, args.out.resolve().parent),
                          "base_sha": base, "head_sha": head})
    manifest = {"schema_version": "1", "corpus_role": args.role, "cases": cases}
    payload = json.dumps(manifest, indent=2).encode() + b"\n"
    with os.fdopen(os.open(args.out, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "wb") as file:
        file.write(payload)
    print(json.dumps({"families": len(roots), "cases": len(cases), "enrollment_buckets": counts,
                      "file_sha256": sha256(payload).hexdigest()}))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, TypeError, KeyError, subprocess.SubprocessError):
        sys.exit("Enrollment failed. Check the source ledger, Git revisions and output destination.")
