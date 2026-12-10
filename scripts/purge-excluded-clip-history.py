"""Owner-authorized local purge. Never prints or restores excluded dialogue."""
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import unicodedata

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "generated-artifacts/excluded-clip-purge"
MANIFEST = OUT / "inventory.json"
PATTERN = re.compile(r"(?:^|/)clip-2(?:-|/)|MJ_Wacko|(?:^|/)other-test-translations\.json$")


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT)


def save(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, indent=2))


def signatures(text):
    words = re.findall(r"[^\W_]+", unicodedata.normalize("NFKC", text).casefold())
    return {hashlib.sha256(" ".join(words[i:i+8]).encode()).hexdigest()
            for i in range(max(0, len(words)-7))}


def has_fingerprint(text, hashes):
    words = re.findall(r"[^\W_]+", unicodedata.normalize("NFKC", text).casefold())
    return any(hashlib.sha256(" ".join(words[i:i+8]).encode()).hexdigest() in hashes
               for i in range(max(0, len(words)-7)))

def leaf_strings(value):
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for child in value.values():
            yield from leaf_strings(child)
    elif isinstance(value, list):
        for child in value:
            yield from leaf_strings(child)


def text_from(data):
    if data.startswith(b"%PDF"):
        result = subprocess.run(["pdftotext", "-", "-"], input=data,
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        if result.returncode:
            return ""
        return result.stdout.decode("utf-8", errors="replace")
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        return ""
    if "\x00" in text:
        return ""
    try:
        return "\n".join(leaf_strings(json.loads(text)))
    except (ValueError, TypeError):
        return re.sub(r"<[^>]+>", " ", text)


def tree(ref):
    result = {}
    for item in git("ls-tree", "-rz", "--full-tree", ref).split(b"\0"):
        if item:
            meta, name = item.split(b"\t", 1)
            result[name.decode()] = meta.decode()
    return result


def index_filter():
    inventory = json.loads(MANIFEST.read_text())
    bad = set(inventory["tainted_blob_ids"])
    remove = []
    for item in git("ls-files", "--stage", "-z").split(b"\0"):
        if item:
            meta, name = item.split(b"\t", 1)
            if meta.split()[1].decode() in bad or PATTERN.search(name.decode()):
                remove.append(name)
    if remove:
        subprocess.run(["git", "update-index", "--force-remove", "-z", "--stdin"],
                       cwd=ROOT, input=b"\0".join(remove)+b"\0", check=True)


def prepare():
    assert not git("status", "--porcelain"), "Start with a clean working tree."
    assert not git("for-each-ref", "--format=%(refname)", "refs/original/")
    inventory = git("rev-list", "--objects", "--all").decode().splitlines()
    paths = {}
    for item in inventory:
        sha, _, name = item.partition(" ")
        if name:
            paths[sha] = name
    all_objects = [line.split() for line in git(
        "cat-file", "--batch-all-objects", "--batch-check=%(objectname) %(objecttype) %(objectsize)").decode().splitlines()]
    tainted = {sha for sha, name in paths.items() if PATTERN.search(name)
               and git("cat-file", "-t", sha).strip() == b"blob"}
    hashes = set()
    # Inspect dedicated old reports in memory solely to derive non-reversible
    # content fingerprints for deletion. Never write/report dialogue or media.
    for sha in list(tainted):
        if not paths.get(sha, "").endswith("report.json"):
            continue
        report = json.loads(git("cat-file", "blob", sha))
        for row in report.get("transcript", []):
            for key in ("original", "text"):
                if isinstance(row.get(key), str):
                    hashes.update(signatures(row[key]))
    assert hashes, "Cannot verify derivative text without content-free fingerprints."
    proc = subprocess.Popen(["git", "cat-file", "--batch"], cwd=ROOT,
                            stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    scanned = 0
    try:
        for sha, kind, size in all_objects:
            if kind != "blob" or sha in tainted or int(size) > 16_000_000:
                continue
            proc.stdin.write((sha+"\n").encode()); proc.stdin.flush()
            header = proc.stdout.readline().split()
            data = proc.stdout.read(int(header[2])); proc.stdout.read(1)
            text = text_from(data)
            scanned += bool(text)
            if text and signatures(text).intersection(hashes):
                tainted.add(sha)
    finally:
        proc.stdin.close(); proc.wait()
    before_tag = tree("pre-translation-v2")
    contaminated_paths = [name for sha, name in paths.items() if sha in tainted]
    # A data purge must never silently remove application source code.
    source_hits = [p for p in contaminated_paths if p.endswith((".py", ".ts", ".tsx", ".js", ".jsx"))]
    assert not source_hits, "Mixed source-code contamination needs a surgical edit: "+str(source_hits)
    working = tree("HEAD")
    save(MANIFEST, {
        "scope": "LOCAL repository and accessible files only; no remote/platform deletion",
        "tainted_blob_ids": sorted(tainted), "known_historical_paths": sorted(contaminated_paths),
        "fingerprint_sha256": sorted(hashes), "scanned_text_blobs": scanned,
        "old_recovery_commit": git("rev-parse", "pre-translation-v2").decode().strip(),
        "recovery_tree_before": before_tag,
        "head_before": git("rev-parse", "HEAD").decode().strip(),
        "head_tree_before": working,
        "original_dialogue_retained": False,
    })
    print(json.dumps({"tainted_blobs": len(tainted), "historical_paths": len(contaminated_paths),
                      "scanned_text_blobs": scanned, "source_code_hits": source_hits}))


def rewrite():
    inventory = json.loads(MANIFEST.read_text())
    bad = set(inventory["tainted_blob_ids"])
    assert not git("status", "--porcelain"), "Checkpoint generated script changes before rewrite."
    env = {**os.environ, "FILTER_BRANCH_SQUELCH_WARNING": "1"}
    command = f"{sys.executable} {Path(__file__).resolve()} index-filter"
    with (OUT / "rewrite.log").open("w") as log:
        subprocess.run(["git", "filter-branch", "--force", "--index-filter", command,
                        "--tag-name-filter", "cat", "--", "--all"],
                       cwd=ROOT, env=env, stdout=log, stderr=subprocess.STDOUT, check=True)
    def validate_tree(before, after):
        allowed = {p: meta for p, meta in before.items()
                   if meta.split()[-1] not in bad and not PATTERN.search(p)}
        assert allowed == after, "Non-excluded recovery/application files changed."
    validate_tree(inventory["recovery_tree_before"], tree("pre-translation-v2"))
    validate_tree(inventory["head_tree_before"], tree("HEAD"))
    # Git may already synchronize removed tracked files. Explicitly unlink any
    # survivors, but never check out/recover historical content.
    deleted_files = []
    for name, meta in inventory["head_tree_before"].items():
        if meta.split()[-1] in bad or PATTERN.search(name):
            path = ROOT / name
            if path.exists():
                deleted_files.append({"path": name, "bytes": path.stat().st_size})
                path.unlink()
    for ref in git("for-each-ref", "--format=%(refname)", "refs/original/").decode().splitlines():
        subprocess.run(["git", "update-ref", "-d", ref], cwd=ROOT, check=True)
    subprocess.run(["git", "reflog", "expire", "--expire=now", "--expire-unreachable=now", "--all"],
                   cwd=ROOT, check=True)
    subprocess.run(["git", "gc", "--prune=now"], cwd=ROOT, check=True)
    remaining = {line.split()[0] for line in git(
        "cat-file", "--batch-all-objects", "--batch-check=%(objectname)").decode().splitlines()}
    retained_bad = sorted(bad.intersection(remaining))
    assert not retained_bad, "Tainted local Git objects still exist."
    assert not git("status", "--porcelain"), "Unexpected worktree change after history purge."
    result = {"scope": "local Git including all refs, reflogs and unreachable objects",
              "tainted_blobs_removed": len(bad), "tainted_blobs_remaining": retained_bad,
              "physical_files_deleted": deleted_files,
              "physical_bytes_deleted": sum(r["bytes"] for r in deleted_files),
              "new_recovery_commit": git("rev-parse", "pre-translation-v2").decode().strip(),
              "new_head": git("rev-parse", "HEAD").decode().strip(),
              "v1_recovery_nonexcluded_tree_identical": True,
              "current_nonexcluded_tree_identical": True,
              "remote_platform_backups_purged": False,
              "excluded_dialogue_retained": False}
    save(OUT / "result.json", result)
    print(json.dumps({k: v for k, v in result.items() if k != "physical_files_deleted"}, indent=2))


def verify_accessible():
    inventory = json.loads(MANIFEST.read_text())
    bad = set(inventory["tainted_blob_ids"])
    hashes = set(inventory["fingerprint_sha256"])
    dependency_dirs = {"node_modules", ".pythonlibs", ".git", ".venv"}
    findings, errors, examined = [], [], 0
    for base in (ROOT, Path("/tmp")):
        for directory, subdirs, files in os.walk(base, followlinks=False):
            subdirs[:] = [name for name in subdirs if name not in dependency_dirs]
            for name in files:
                path = Path(directory) / name
                if path.is_symlink():
                    continue
                try:
                    info = path.stat()
                    if not stat.S_ISREG(info.st_mode):
                        continue
                    size = info.st_size
                    if size > 100_000_000:
                        continue
                    data = path.read_bytes()
                    examined += 1
                    blob_id = hashlib.sha1(f"blob {size}\0".encode()+data).hexdigest()
                    by_blob = blob_id in bad
                    by_text = False
                    if size <= 16_000_000 and not by_blob:
                        text = text_from(data)
                        by_text = bool(text and has_fingerprint(text, hashes))
                    if by_blob or by_text:
                        findings.append({"path": str(path), "bytes": size,
                                         "reason": "known_deleted_blob" if by_blob else "dialogue_fingerprint"})
                    if examined % 2000 == 0:
                        print(f"Scan progress: {examined} regular files checked", flush=True)
                except (PermissionError, OSError) as exc:
                    errors.append({"path": str(path), "error_type": type(exc).__name__})
    report = {"scan_roots": [str(ROOT), "/tmp"],
              "scope_exclusions": ["third-party dependencies", "symlink targets", "files over 100 MB",
                                   "platform checkpoint/chat storage and remote repositories"],
              "files_examined": examined, "matching_candidates": findings, "scan_errors": errors,
              "dialogue_retained": False}
    save(OUT / "accessible-files-scan.json", report)
    print(json.dumps({"files_examined": examined, "matching_candidates": len(findings),
                      "scan_errors": len(errors)}))


if __name__ == "__main__":
    {"prepare": prepare, "index-filter": index_filter, "rewrite": rewrite,
     "verify-accessible": verify_accessible}[sys.argv[1]]()
