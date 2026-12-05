"""Prepare and summarize an offline, ten-maintainer onboarding study."""
import argparse
from collections import Counter
import csv
import json
import math
from pathlib import Path
import re
from statistics import median


CORE = ("sign_in", "select_repository", "explain_permissions_cost", "assess", "interpret_evidence")
FOLLOW_UP = ("find_policy", "dismiss_finding", "change_schedule", "set_cap", "bootstrap_private",
             "diagnose_incomplete", "run_cli", "cancel", "export", "access_navigation", "access_error")
HOSTED_AI = ("ai_preview", "ai_run", "ai_evidence", "ai_proposal")
TASKS = CORE + FOLLOW_UP
RESULTS = {"unaided", "assisted", "failed", "unreached"}
TIMES = ("wall_s", "admin_wait_s", "provider_wait_s", "assessment_wait_s")
TABLES = {
    "sessions": ("id", "state", "team_admin", "new_to_byok", "access_mode", "stop_reason", *TIMES),
    "tasks": ("id", "task", "result", "help_given", "active_s", "issue_id"),
    "issues": ("issue_id", "task", "severity", "status", "fix_commit", "retest_id"),
}
PROTOCOL = "first-assessment-v1"
SHA = r"[0-9a-f]{40}"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def init(directory, revision, kind, deployment, hosted_ai=False):
    require(re.fullmatch(SHA, revision), "Supply the full release commit.")
    directory.mkdir(mode=0o700, parents=False, exist_ok=False)
    metadata = {"protocol": PROTOCOL, "evidence": kind, "release_commit": revision, "deployment": deployment}
    if hosted_ai:
        metadata["hosted_ai_follow_up"] = True
    (directory / "study.json").write_text(json.dumps(metadata, indent=2) + "\n", encoding="utf-8")
    for name, columns in TABLES.items():
        with (directory / (name + ".csv")).open("x", newline="", encoding="utf-8") as stream:
            csv.writer(stream).writerow(columns)


def rows(directory, name):
    with (directory / (name + ".csv")).open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.DictReader(stream)
        require(reader.fieldnames == list(TABLES[name]), "Unexpected columns in " + name + ".csv")
        for number, row in enumerate(reader, 2):
            require(None not in row and None not in row.values(), f"Column count in {name}.csv row {number}")
            yield row


def seconds(value):
    require(re.fullmatch(r"[0-9]{1,8}", value), "Times must be whole nonnegative seconds.")
    return int(value)


def measures(values):
    return {"n": len(values), "median_s": median(values) if values else None}


def wilson(successes, n):
    p, z = successes / n, 1.959963984540054
    denom = 1 + z*z/n
    centre = (p + z*z/(2*n)) / denom
    half = z * math.sqrt(p*(1-p)/n + z*z/(4*n*n)) / denom
    return [round(max(0, centre-half), 3), round(min(1, centre+half), 3)]


def summarize(directory):
    meta = json.loads((directory / "study.json").read_text(encoding="utf-8"))
    require(meta.get("protocol") == PROTOCOL and meta.get("evidence") in {"human", "synthetic"}
            and meta.get("deployment") in {"staging", "production-preview"}
            and re.fullmatch(SHA, meta.get("release_commit", "")), "Invalid study metadata.")
    hosted_ai = meta.get("hosted_ai_follow_up", False)
    require(isinstance(hosted_ai, bool), "Invalid hosted AI follow-up setting.")
    task_ids = TASKS + HOSTED_AI if hosted_ai else TASKS
    kind = meta["evidence"]
    prefix = "P" if kind == "human" else "S"
    issues = {}
    for row in rows(directory, "issues"):
        issue = row["issue_id"]
        require(re.fullmatch(r"I[0-9]{3}", issue) and issue not in issues, "Invalid or duplicate issue ID.")
        require(row["task"] in task_ids and row["severity"] in {"critical", "major", "minor"}, "Invalid issue classification.")
        require(row["status"] in {"open", "awaiting_retest", "retested"}, "Invalid issue status.")
        if row["status"] != "open":
            require(re.fullmatch(SHA, row["fix_commit"]), "A fix requires a full commit.")
        if row["status"] == "retested":
            require(re.fullmatch(r"R[0-9]{3}", row["retest_id"]), "A retest needs a private receipt ID.")
        issues[issue] = row

    sessions = {}
    states = Counter()
    timing = {key: [] for key in (*TIMES, "interaction_s")}
    session_times = {}
    for row in rows(directory, "sessions"):
        seat, state = row["id"], row["state"]
        require(re.fullmatch(prefix + r"(?:0[1-9]|10)", seat) and seat not in sessions, "Invalid, mixed-evidence or duplicate participant ID.")
        require(state in {"in_progress", "waiting", "completed", "blocked", "abandoned", "time_limit"}, "Unknown session state.")
        require(row["team_admin"] in {"yes", "no"} and row["new_to_byok"] in {"yes", "no"}, "Missing cohort descriptors.")
        require(row["access_mode"] in {"pointer", "keyboard", "screen_reader", "other_assistive"}, "Unknown access mode.")
        require(row["stop_reason"] in {"", "administrator", "provider", "product", "permissions", "participant", "time_limit", "other"}, "Unknown stop reason.")
        if state in {"waiting", "blocked", "abandoned", "time_limit"}:
            require(row["stop_reason"], "A pause or stop needs a reason.")
        if any(row[key] for key in TIMES):
            wall, admin, provider, assessment = [seconds(row[key]) for key in TIMES]
            active = wall - admin - provider - assessment
            require(active >= 0, "Non-overlapping waits cannot exceed wall time.")
            if state in {"completed", "blocked", "abandoned", "time_limit"}:
                session_times[seat] = (wall, active)
                for key, value in zip((*TIMES, "interaction_s"), (wall, admin, provider, assessment, active)):
                    timing[key].append(value)
        sessions[seat] = row
        states[state] += 1

    tasks = {}
    helped = set()
    times = {name: [] for name in task_ids}
    outcomes = {name: Counter() for name in task_ids}
    for row in rows(directory, "tasks"):
        seat, task, result = row["id"], row["task"], row["result"]
        require(seat in sessions and task in task_ids and (seat, task) not in tasks, "Unknown participant/task or duplicate task observation.")
        require(result in RESULTS, "Invalid task outcome.")
        require(row["help_given"] in {"yes", "no"}, "Record whether help was given.")
        if result != "failed":
            require((row["help_given"] == "yes") == (result == "assisted"), "Help conflicts with the recorded result.")
        if task in CORE and row["help_given"] == "yes":
            helped.add(seat)
        require(not row["issue_id"] or row["issue_id"] in issues, "Unknown issue reference.")
        require(result != "failed" or row["issue_id"], "A failed task needs an issue reference.")
        if row["active_s"]:
            require(result != "unreached", "An unreached task cannot have a duration.")
            times[task].append(seconds(row["active_s"]))
        tasks[seat, task] = result
        outcomes[task][result] += 1

    closed = len(sessions) - states["in_progress"] - states["waiting"]
    unaided_ids = [seat for seat, row in sessions.items() if row["state"] == "completed"
                   and all(tasks.get((seat, task)) == "unaided" for task in CORE)]
    unaided = len(unaided_ids)
    complete_records = all((seat, task) in tasks for seat, row in sessions.items()
                           if row["state"] not in {"in_progress", "waiting"} for task in CORE)
    full = closed == 10 and complete_records
    cohort = {"team_administrators": sum(r["team_admin"] == "yes" for r in sessions.values()),
              "new_to_byok": sum(r["new_to_byok"] == "yes" for r in sessions.values()),
              "assistive_or_keyboard": sum(r["access_mode"] != "pointer" for r in sessions.values())}
    covered = {mode: sum(r["access_mode"] == mode and all(tasks.get((s, key)) in {"assisted", "unaided", "failed"}
                           for key in ("access_navigation", "access_error")) for s, r in sessions.items())
               for mode in ("keyboard", "screen_reader")}
    def unresolved_critical(row):
        return row["severity"] == "critical" and row["status"] != "retested"

    critical = sum(unresolved_critical(row) and row["task"] in TASKS for row in issues.values())
    blockers = []
    if not full:
        blockers.append("ten_closed_sessions_with_scored_core_tasks")
    if min(cohort.values()) < 2:
        blockers.append("cohort_mix")
    if min(covered.values()) < 1:
        blockers.append("keyboard_and_screen_reader_core_and_error_observations")
    if critical:
        blockers.append("unresolved_critical_defects")
    if len(timing["wall_s"]) < closed:
        blockers.append("missing_closed_session_timing")
    decision = "pending" if blockers else ("met" if unaided >= 8 else "missed")
    report = {"protocol": PROTOCOL, "evidence": kind, "deployment": meta["deployment"], "release_commit": meta["release_commit"],
            "readiness": "synthetic_only" if kind == "synthetic" else decision, "outstanding": blockers,
            "started": len(sessions), "closed": closed, "states": dict(states), "unaided_first_assessments": unaided,
            "assisted_core_attempts": len(helped), "observed_unaided_fraction": unaided/10 if full else None,
            "wilson_95": wilson(unaided, 10) if full else None, "cohort": cohort, "access_core_and_error": covered,
            "unresolved_critical": critical, "closed_session_time": {k: measures(v) for k, v in timing.items()},
            "time_to_unaided_assessment": {key: measures([session_times[s][index] for s in unaided_ids if s in session_times])
                                           for index, key in enumerate(("wall_s", "interaction_s"))},
            "tasks": {k: {"results": dict(outcomes[k]), **measures(times[k])} for k in TASKS}}
    if hosted_ai:
        recorded = [seat for seat in sessions if all((seat, task) in tasks for task in HOSTED_AI)]
        report["hosted_ai_follow_up"] = {
            "participants_with_all_outcomes": len(recorded),
            "participants_with_all_tasks_unaided": sum(
                all(tasks[seat, task] == "unaided" for task in HOSTED_AI) for seat in recorded
            ),
            "unresolved_critical": sum(unresolved_critical(row) and row["task"] in HOSTED_AI for row in issues.values()),
            "tasks": {task: {"results": dict(outcomes[task]), **measures(times[task])} for task in HOSTED_AI},
        }
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    new = commands.add_parser("init", help="Create empty private operator scorecards.")
    new.add_argument("directory", type=Path)
    new.add_argument("--revision", required=True)
    new.add_argument("--deployment", choices=["staging", "production-preview"], required=True)
    new.add_argument("--evidence", choices=["human", "synthetic"], required=True)
    new.add_argument("--hosted-ai", action="store_true", help="Include separate hosted editor follow-up observations.")
    report = commands.add_parser("summarize", help="Print aggregate observations only.")
    report.add_argument("directory", type=Path)
    args = parser.parse_args()
    try:
        if args.command == "init":
            init(args.directory, args.revision, args.evidence, args.deployment, args.hosted_ai)
        else:
            print(json.dumps(summarize(args.directory), indent=2))
    except (ValueError, OSError, KeyError) as error:
        parser.exit(2, f"Study input error: {error}\n")
