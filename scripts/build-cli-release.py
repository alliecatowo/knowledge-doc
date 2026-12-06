"""Build a deterministic, dependency-bundled Node 24 CLI archive from the frozen workspace."""
import argparse
import gzip
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import tarfile
import tempfile


ROOT = Path(__file__).resolve().parents[1]
CLI = ROOT / "packages" / "cli"
WORKFLOW_NAME = "documentation-check.yml"
REPOSITORY = r"[A-Za-z0-9][A-Za-z0-9-]*/[A-Za-z0-9][A-Za-z0-9_.-]*"


def action_source(reviewed):
    """Use an immutable revision with an explicit GitHub repository identity."""
    def git(*args):
        if not shutil.which("git"):
            return ""
        result = subprocess.run(["git", *args], cwd=ROOT, capture_output=True, text=True)
        return result.stdout.strip() if result.returncode == 0 else ""

    checkout = git("rev-parse", "--show-toplevel")
    head = git("rev-parse", "--verify", "HEAD^{commit}") if checkout and Path(checkout).resolve() == ROOT else ""
    if reviewed:
        match = re.fullmatch(rf"({REPOSITORY})@([0-9a-f]{{40}})", reviewed)
        if not match or match[2] == "0" * 40:
            raise ValueError("--action-source must be a GitHub OWNER/REPOSITORY@full-40-character-SHA")
        if head and head != match[2]:
            raise ValueError("--action-source commit must match the Git checkout being packaged")
        return match[1], match[2]

    origin = git("remote", "get-url", "origin").removesuffix(".git")
    match = re.fullmatch(rf"(?:https://github\.com/|ssh://git@github\.com/|git@github\.com:)({REPOSITORY})", origin)
    if not match or not re.fullmatch(r"[0-9a-f]{40}", head):
        raise ValueError("For a source archive or a non-GitHub origin, pass --action-source OWNER/REPOSITORY@full-SHA")
    return match[1], head


def starter_workflow(repository, revision):
    return f"""name: Documentation
on: pull_request
permissions:
  contents: read
jobs:
  documentation:
    name: docbot / deterministic
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803
        with:
          fetch-depth: 0
          persist-credentials: false
      - id: docs
        uses: {repository}/actions/documentation-check@{revision}
"""


def bundled_packages(metadata):
    """Get actual bundled package roots from esbuild, including pnpm scoped packages."""
    packages = set()
    for source in metadata["inputs"]:
        parts = (ROOT / source).resolve().parts
        if "node_modules" in parts:
            last = len(parts) - 1 - parts[::-1].index("node_modules")
            end = last + (3 if parts[last + 1].startswith("@") else 2)
            packages.add(Path(*parts[:end]))
    return sorted(packages, key=lambda path: path.as_posix())


def notices(metadata):
    entries = []
    for root in bundled_packages(metadata):
        manifest = json.loads((root / "package.json").read_text())
        heading = f"{manifest['name']} {manifest['version']}"
        files = sorted(path for path in root.iterdir() if path.is_file()
                       and re.match(r"^(?:licen[cs]e|copying|notice)(?:[.-].*|$)", path.name, re.I))
        if not files:
            raise ValueError(f"Missing third-party license for {heading}")
        entry = [heading, "=" * len(heading)]
        for path in files:
            entry.extend([path.name, path.read_text(encoding="utf-8").strip()])
        entries.append("\n\n".join(entry))
    return "\n\n".join(sorted(entries)) + "\n"


def build(output, version, repository, revision):
    name = f"doc-maintain-{version}-node24"
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as scratch:
        temporary = Path(scratch)
        package = temporary / name
        package.mkdir()
        executable = package / "doc-maintain.mjs"
        metadata = temporary / "esbuild.json"
        subprocess.run([
            CLI / "node_modules/.bin/esbuild", "packages/cli/src/main.ts", "--bundle",
            "--platform=node", "--target=node24", "--format=esm", "--legal-comments=eof",
            "--banner:js=import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
            "--charset=utf8", "--log-level=warning", f"--outfile={executable}", f"--metafile={metadata}",
        ], cwd=ROOT, check=True)
        graph = json.loads(metadata.read_text())
        external = sorted({item["path"] for output_file in graph["outputs"].values()
                           for item in output_file["imports"] if item.get("external")})
        subprocess.run([
            "node", "--input-type=module", "--eval",
            "import {isBuiltin} from 'node:module';"
            "for (const name of process.argv.slice(1)) if (!isBuiltin(name)) throw Error('Unbundled dependency '+name);",
            "--", *external,
        ], cwd=ROOT, check=True)
        (package / "THIRD-PARTY-NOTICES.txt").write_text(notices(graph), encoding="utf-8")
        for required in ["LICENSE", "NOTICE"]:
            shutil.copyfile(ROOT / required, package / required)
        shutil.copyfile(CLI / "src/secure-files.py", package / "secure-files.py")
        workflow = package / WORKFLOW_NAME
        workflow.write_text(starter_workflow(repository, revision), encoding="utf-8")
        references = ("docs/local-tools.md", "docs/repository-configuration.md", "docs/policy-coverage.md",
                      "docs/byok.md", "docs/hosted-workflows.md", "apps/web/handbook/codex.md", "apps/web/handbook/local-provider.md",
                      "docs-maintenance.yaml",
                      "contracts/docs-maintenance.schema.json")
        for reference in references:
            destination = package / "reference" / reference
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / reference, destination)
        (package / "README.txt").write_text(
            f"Knowledge Doc CLI {version}\n\n"
            "Requires Node 24.12 or later and Git. Index and commit comparisons use Git directly.\n"
            "Working-tree reads, patch application and site writes also use Python 3.11+ on macOS or Linux.\n"
            "Keep secure-files.py next to doc-maintain.mjs. No npm installation is required.\n\n"
            "To check pull requests, copy documentation-check.yml to .github/workflows/documentation.yml\n"
            "in the repository you want to check and commit the workflow.\n\n"
            "From this extracted directory, compare two commits in your repository:\n"
            "  node ./doc-maintain.mjs check --root /path/to/repository --base HEAD^ --head HEAD\n\n"
            "To inspect the effective policy or preview a new YAML configuration:\n"
            "  node ./doc-maintain.mjs config show --root /path/to/repository\n"
            "  node ./doc-maintain.mjs init --root /path/to/repository\n\n"
            "For MCP, configure your client to run the absolute path to Node with arguments:\n"
            "  /absolute/path/doc-maintain.mjs mcp serve --root /path/to/repository --project local\n\n"
            "See reference/docs/local-tools.md for supported scope, exit codes, local-only defaults and authorization.\n"
            "Review guides with ChatGPT device sign-in using reference/apps/web/handbook/codex.md.\n"
            "For a compatible model endpoint, follow reference/apps/web/handbook/local-provider.md.\n"
            "Source: https://github.com/alliecatowo/knowledge-doc\n", encoding="utf-8")
        archive = output / (name + ".tar.gz")
        # Stage beside the output for an atomic replacement. Normalize all metadata and gzip headers.
        with tempfile.NamedTemporaryFile(dir=output, prefix=".cli-", delete=False) as staged:
            staged_path = Path(staged.name)
            try:
                with gzip.GzipFile(filename="", mode="wb", fileobj=staged, mtime=0) as compressed:
                    with tarfile.open(fileobj=compressed, mode="w|", format=tarfile.USTAR_FORMAT) as tar:
                        for path in sorted(p for p in package.rglob("*") if p.is_file()):
                            info = tarfile.TarInfo(f"{name}/{path.relative_to(package).as_posix()}")
                            info.size = path.stat().st_size
                            info.mode = 0o755 if path == executable else 0o644
                            with path.open("rb") as stream:
                                tar.addfile(info, stream)
            except BaseException:
                staged_path.unlink(missing_ok=True)
                raise
        staged_path.chmod(0o644)
        staged_path.replace(archive)
        digest = hashlib.sha256(archive.read_bytes()).hexdigest()
        checksum = f"{digest}  {archive.name}\n"
        archive.with_name(archive.name + ".sha256").write_text(checksum, encoding="ascii")
        with tempfile.NamedTemporaryFile(dir=output, prefix=".workflow-", delete=False) as staged:
            workflow_path = Path(staged.name)
            staged.write(workflow.read_bytes())
        workflow_path.chmod(0o644)
        workflow_path.replace(output / WORKFLOW_NAME)
        print(checksum, end="")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=ROOT / ".local/release")
    parser.add_argument("--version", default=json.loads((CLI / "package.json").read_text())["version"])
    parser.add_argument("--action-source", metavar="OWNER/REPOSITORY@SHA",
                        help="reviewed GitHub source for a fork or archive; defaults to GitHub origin and HEAD")
    args = parser.parse_args()
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?", args.version):
        parser.error("version must be a release or prerelease version")
    try:
        repository, revision = action_source(args.action_source)
    except ValueError as error:
        parser.error(str(error))
    build(args.out.resolve(), args.version, repository, revision)
