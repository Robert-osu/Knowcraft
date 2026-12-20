"""Local adapter for the official Nemo Datalog rule engine.

Nemo is invoked as a local executable, never as a remote service. The existing
Python matcher remains the compatibility fallback when the executable cannot
be obtained on the current platform.
"""
from __future__ import annotations

import base64
import csv
import hashlib
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import tarfile
import tempfile
import threading
from typing import Any
from urllib.request import urlopen


NEMO_VERSION = "0.10.1"
_MAX_FACTS = 5000
_MAX_OUTPUT_BYTES = 4 * 1024 * 1024
_PROCESS_TIMEOUT_SECONDS = 12

_RELEASES = {
    "x86_64": (
        "nemo_v0.10.1_x86_64-unknown-linux-gnu.tar.gz",
        "2f659c3803fa7b9a4ce1c9449803038e04562d74d83e5cd325cca43b4fcdd6f9",
    ),
    "aarch64": (
        "nemo_v0.10.1_aarch64-unknown-linux-gnu.tar.gz",
        "8c6b5ff418dba599a6fdca268e8bdb18b8ade88d6ce6b6c54ea64dde24cfc8fa",
    ),
}


class NemoUnavailable(RuntimeError):
    """The local Nemo executable is not available on this platform."""


class NemoExecutionError(RuntimeError):
    """Nemo was available but could not execute a generated reasoning program."""


def _resolve_binary() -> str:
    configured = os.getenv("NEMO_BINARY", "").strip()
    if configured:
        path = Path(configured).expanduser()
        if path.is_file() and os.access(path, os.X_OK):
            return str(path)
        raise NemoUnavailable("NEMO_BINARY does not point to an executable file.")

    discovered = shutil.which("nmo")
    if discovered:
        return discovered

    if os.getenv("NEMO_AUTO_INSTALL", "1").strip().casefold() in {"0", "false", "no"}:
        raise NemoUnavailable("Automatic Nemo installation is disabled.")

    if platform.system() != "Linux":
        raise NemoUnavailable("Automatic Nemo installation currently supports Linux only.")

    architecture = platform.machine().casefold()
    release = _RELEASES.get(architecture)
    if release is None:
        raise NemoUnavailable(f"Unsupported Nemo platform architecture: {architecture}.")

    filename, expected_digest = release
    cache_dir = Path.home() / ".cache" / "knowcraft" / "nemo" / NEMO_VERSION
    binary = cache_dir / "nmo"
    if binary.is_file() and os.access(binary, os.X_OK):
        return str(binary)

    url = f"https://github.com/knowsys/nemo/releases/download/v{NEMO_VERSION}/{filename}"
    cache_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="knowcraft-nemo-") as temporary:
        archive_path = Path(temporary) / filename
        try:
            with urlopen(url, timeout=30) as response, archive_path.open("wb") as target:
                shutil.copyfileobj(response, target)
        except Exception as error:
            raise NemoUnavailable(f"Could not download the official Nemo release: {error}") from error

        digest = hashlib.sha256(archive_path.read_bytes()).hexdigest()
        if digest != expected_digest:
            raise NemoUnavailable("The downloaded Nemo archive failed SHA-256 verification.")

        try:
            with tarfile.open(archive_path, "r:gz") as archive:
                candidates = [
                    member for member in archive.getmembers()
                    if member.isfile() and Path(member.name).name == "nmo"
                ]
                if len(candidates) != 1:
                    raise NemoUnavailable("The Nemo release archive has no unique nmo executable.")
                source = archive.extractfile(candidates[0])
                if source is None:
                    raise NemoUnavailable("Could not read the nmo executable from the archive.")
                temporary_binary = cache_dir / "nmo.tmp"
                with source, temporary_binary.open("wb") as target:
                    shutil.copyfileobj(source, target)
            temporary_binary.chmod(0o755)
            temporary_binary.replace(binary)
        except NemoUnavailable:
            raise
        except Exception as error:
            raise NemoUnavailable(f"Could not install the Nemo executable: {error}") from error

    return str(binary)



_BINARY_LOCK = threading.Lock()
_BINARY_PATH: str | None = None
_BINARY_ERROR: str | None = None


def _find_binary() -> str:
    global _BINARY_PATH, _BINARY_ERROR
    with _BINARY_LOCK:
        if _BINARY_PATH:
            return _BINARY_PATH
        if _BINARY_ERROR:
            raise NemoUnavailable(_BINARY_ERROR)
        try:
            _BINARY_PATH = _resolve_binary()
            return _BINARY_PATH
        except NemoUnavailable as error:
            _BINARY_ERROR = str(error)
            raise


def _json_value(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def _literal(value: Any) -> str:
    # Nemo's RLS string lexer does not accept JSON's escaped quote sequences.
    # Encode the canonical JSON term as URL-safe base64 so every term remains
    # a single, unambiguous RLS string literal without losing its JSON type.
    encoded = base64.urlsafe_b64encode(_json_value(value).encode("utf-8")).decode("ascii")
    return f'"{encoded}"'


def _decode_literal(value: str) -> Any:
    # Nemo's default DSV serializer emits plain strings in canonical RDF
    # notation (including the surrounding quotes). csv.reader removes only
    # the CSV layer, so unwrap the RDF string before decoding our payload.
    if len(value) < 2 or value[0] != '"' or value[-1] != '"':
        raise NemoExecutionError("Nemo returned a graph term that is not a string literal.")
    try:
        raw = base64.b64decode(
            value[1:-1].encode("ascii"), altchars=b"-_", validate=True
        )
        return json.loads(raw.decode("utf-8"))
    except (ValueError, UnicodeError) as error:
        raise NemoExecutionError("Nemo returned an invalid encoded graph term.") from error


def _is_variable(term: Any) -> bool:
    return isinstance(term, dict) and set(term) == {"var"} and isinstance(term.get("var"), str)


def _render_program(rule: dict[str, Any], facts: list[dict[str, Any]]) -> tuple[str, list[str], list[str]]:
    patterns = rule["premises"]
    variable_names: list[str] = []
    for pattern in patterns:
        for term in pattern.values():
            if _is_variable(term) and term["var"] not in variable_names:
                variable_names.append(term["var"])

    variables = {name: f"?v{index}" for index, name in enumerate(variable_names)}
    body: list[str] = []
    fact_id_variables: list[str] = []
    lines: list[str] = []

    for fact in facts:
        value = fact["value"]
        object_id = value.get("object_node_id") if isinstance(value, dict) else None
        lines.append(
            "fact("
            + ",".join(_literal(item) for item in (
                fact["subject_id"], fact["predicate"], value, object_id
            ))
            + f",{_literal(fact['id'])}) ."
        )

    for index, pattern in enumerate(patterns):
        terms = [
            "_" if field not in pattern else (
                variables[pattern[field]["var"]]
                if _is_variable(pattern[field]) else _literal(pattern[field])
            )
            for field in ("subject_id", "predicate", "value", "object_id")
        ]
        fact_id_variable = f"?f{index}"
        fact_id_variables.append(fact_id_variable)
        body.append("fact(" + ",".join([*terms, fact_id_variable]) + ")")

    # A single graph fact cannot satisfy two distinct premises in one proof.
    body.extend(
        f"{fact_id_variables[left]} != {fact_id_variables[right]}"
        for left in range(len(fact_id_variables))
        for right in range(left + 1, len(fact_id_variables))
    )

    output_terms = [variables[name] for name in variable_names] + fact_id_variables
    head = "match(" + ",".join(output_terms) + ")"
    lines.append(head + " :- " + ", ".join(body) + " .")
    lines.append('@export match :- csv{resource="matches.csv"} .')
    return "\n".join(lines) + "\n", variable_names, fact_id_variables


def match_relation_rule_with_nemo(
    rule: dict[str, Any],
    facts: list[dict[str, Any]],
    *,
    max_matches: int = 100,
) -> list[dict[str, Any]]:
    """Run a bounded relational join through Nemo and return the legacy match shape."""
    if len(facts) > _MAX_FACTS:
        raise NemoExecutionError(f"Nemo matching is limited to {_MAX_FACTS} candidate facts.")

    eligible = [
        fact for fact in facts
        if isinstance(fact, dict)
        and fact.get("status") == "verified"
        and isinstance(fact.get("id"), str)
        and fact.get("id", "").strip()
        and fact.get("valid_to") is None
        and all(key in fact for key in ("subject_id", "predicate", "value"))
    ]
    if not eligible:
        return []

    source, variable_names, fact_id_variables = _render_program(rule, eligible)
    try:
        binary = _find_binary()
    except NemoUnavailable:
        raise

    with tempfile.TemporaryDirectory(prefix="knowcraft-nemo-run-") as temporary:
        workdir = Path(temporary)
        program = workdir / "reasoning.rls"
        program.write_text(source, encoding="utf-8")
        try:
            completed = subprocess.run(
                [binary, str(program), "--export-dir", str(workdir)],
                cwd=workdir,
                capture_output=True,
                text=True,
                timeout=_PROCESS_TIMEOUT_SECONDS,
                check=False,
            )
        except subprocess.TimeoutExpired as error:
            raise NemoExecutionError("Nemo reasoning exceeded its execution time limit.") from error
        except OSError as error:
            raise NemoExecutionError(f"Could not start Nemo: {error}") from error

        if completed.returncode != 0:
            detail = (completed.stderr or completed.stdout or "unknown Nemo error")[-3000:]
            raise NemoExecutionError(f"Nemo rejected the reasoning program: {detail}")

        output = workdir / "matches.csv"
        if not output.exists():
            return []
        if output.stat().st_size > _MAX_OUTPUT_BYTES:
            raise NemoExecutionError("Nemo produced more results than the configured output limit.")

        matches: list[dict[str, Any]] = []
        seen: set[str] = set()
        with output.open("r", encoding="utf-8", newline="") as stream:
            for row in csv.reader(stream):
                expected_columns = len(variable_names) + len(fact_id_variables)
                if len(row) != expected_columns:
                    raise NemoExecutionError("Nemo returned a row with an unexpected column count.")
                try:
                    bindings = {
                        name: _decode_literal(row[index])
                        for index, name in enumerate(variable_names)
                    }
                    premise_ids = [_decode_literal(value) for value in row[len(variable_names):]]
                    conclusion = {
                        field: (
                            bindings[term["var"]] if _is_variable(term) else term
                        )
                        for field, term in rule["conclusion"].items()
                    }
                except (ValueError, KeyError, TypeError) as error:
                    raise NemoExecutionError("Could not decode a Nemo result row.") from error

                identity = _json_value([bindings, premise_ids, conclusion])
                if identity in seen:
                    continue
                seen.add(identity)
                matches.append({
                    "bindings": bindings,
                    "premise_fact_ids": premise_ids,
                    "conclusion": conclusion,
                })
                if len(matches) >= max_matches:
                    break

        return matches
