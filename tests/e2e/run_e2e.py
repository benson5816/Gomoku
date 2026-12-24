#!/usr/bin/env python3
"""Unified CLI runner for Gomoku Python Playwright E2E tests.

Examples:
  # Local full suite serving dist/ mounted at /Gomoku/
  /opt/pyenv/shims/python3 tests/e2e/run_e2e.py --mode local --serve-dist dist --base-path /Gomoku/ --out test-results/e2e

  # Live GitHub Pages smoke test (H2)
  /opt/pyenv/shims/python3 tests/e2e/run_e2e.py --mode live --url https://benson5816.github.io/Gomoku/ --out test-results/e2e-live
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import sys
from pathlib import Path
from typing import Any

# Allow invoking as `python3 tests/e2e/run_e2e.py` from any cwd
_THIS_DIR = Path(__file__).resolve().parent
if str(_THIS_DIR) not in sys.path:
    sys.path.insert(0, str(_THIS_DIR))

from playwright.sync_api import sync_playwright

from helpers import CheckResult, ErrorCollector, StaticDistServer, launch_browser
from live_smoke import run_live_smoke
from static_checks import run_static_checks
from tier1_features import run_tier1
from tier2_boundaries import run_tier2
from tier3_pairwise import run_tier3
from tier4_scenarios import run_tier4

DEFAULT_LIVE_URL = "https://benson5816.github.io/Gomoku/"


def _aggregate_by_acceptance_id(results: list[CheckResult]) -> dict[str, str]:
    by_id: dict[str, list[str]] = {}
    for r in results:
        for aid in r.acceptance_ids:
            by_id.setdefault(aid, []).append(r.status)
    out: dict[str, str] = {}
    for aid, statuses in sorted(by_id.items()):
        if "FAIL" in statuses:
            out[aid] = "FAIL"
        elif "PASS" in statuses:
            out[aid] = "PASS"
        else:
            out[aid] = "SKIP"
    return out


def _build_report(
    mode: str,
    target_url: str,
    base_path: str,
    started_at: str,
    finished_at: str,
    results: list[CheckResult],
    errors: ErrorCollector,
) -> dict[str, Any]:
    passed = sum(1 for r in results if r.status == "PASS")
    failed = sum(1 for r in results if r.status == "FAIL")
    skipped = sum(1 for r in results if r.status == "SKIP")
    p0_failed = sum(1 for r in results if r.status == "FAIL" and r.priority == "P0")
    p1_failed = sum(1 for r in results if r.status == "FAIL" and r.priority == "P1")
    return {
        "mode": mode,
        "targetUrl": target_url,
        "basePath": base_path,
        "startedAt": started_at,
        "finishedAt": finished_at,
        "summary": {
            "total": len(results),
            "passed": passed,
            "failed": failed,
            "skipped": skipped,
            "p0Failed": p0_failed,
            "p1Failed": p1_failed,
        },
        "byAcceptanceId": _aggregate_by_acceptance_id(results),
        "runtimeErrors": errors.summary(),
        "checks": [r.to_dict() for r in results],
    }


def _print_summary(report: dict[str, Any], report_path: Path) -> None:
    print(f"\n=== Gomoku E2E Report ({report['mode']}) ===")
    print(f"Target: {report['targetUrl']}")
    for c in report["checks"]:
        ids = ",".join(c["acceptance_ids"])
        print(f"  [{c['status']:4s}] {c['priority']} {c['id']:32s} ({ids}) — {c['message']}")
    s = report["summary"]
    print(
        f"\nTotals: {s['passed']} passed, {s['failed']} failed "
        f"(P0 failed={s['p0Failed']}, P1 failed={s['p1Failed']}), {s['skipped']} skipped"
    )
    print(f"Acceptance IDs: {report['byAcceptanceId']}")
    print(f"Report written: {report_path}\n")


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    default_repo = _THIS_DIR.parent.parent
    p = argparse.ArgumentParser(description="Gomoku Python Playwright E2E runner")
    p.add_argument("--mode", choices=("local", "live"), default="local")
    p.add_argument("--serve-dist", type=Path, default=None, help="Directory to serve via ephemeral HTTP server")
    p.add_argument("--base-path", default="/Gomoku/", help="Subpath mount prefix (default: /Gomoku/)")
    p.add_argument("--url", default=None, help="Explicit URL (required for live unless default GitHub Pages URL)")
    p.add_argument("--repo-root", type=Path, default=default_repo, help="Project repository root for static checks")
    p.add_argument("--out", type=Path, default=Path("test-results/e2e"), help="Output directory for report.json & screenshots")
    p.add_argument("--tiers", default=None, help="Comma-separated tiers (local default: static,1,2,3,4; live default: live)")
    p.add_argument("--skip-static", action="store_true", help="Skip static source checks")
    p.add_argument("--strict-p1", action="store_true", help="Exit non-zero if any P1 check fails")
    return p.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    out_dir = args.out.resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    started_at = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    if args.tiers:
        selected = {t.strip().lower() for t in args.tiers.split(",") if t.strip()}
    else:
        selected = {"static", "1", "2", "3", "4"} if args.mode == "local" else {"live"}

    if args.skip_static:
        selected.discard("static")

    results: list[CheckResult] = []
    errors = ErrorCollector()
    server: StaticDistServer | None = None
    target_url = args.url

    try:
        if "static" in selected:
            results.extend(run_static_checks(args.repo_root.resolve(), args.serve_dist.resolve() if args.serve_dist else None, args.base_path))

        needs_browser = bool(selected & {"1", "2", "3", "4", "live"})
        if needs_browser:
            if args.serve_dist is not None:
                server = StaticDistServer(args.serve_dist, base_path=args.base_path)
                target_url = server.start()
            elif target_url is None:
                if args.mode == "live":
                    target_url = DEFAULT_LIVE_URL
                else:
                    raise SystemExit("Either --serve-dist or --url is required for local browser tiers.")

            with sync_playwright() as pw:
                browser = launch_browser(pw)
                try:
                    if "1" in selected:
                        results.extend(run_tier1(browser, target_url, out_dir, errors))
                    if "2" in selected:
                        results.extend(run_tier2(browser, target_url, out_dir, errors))
                    if "3" in selected:
                        results.extend(run_tier3(browser, target_url, out_dir, errors))
                    if "4" in selected:
                        results.extend(run_tier4(browser, target_url, out_dir, errors))
                    if "live" in selected:
                        results.extend(run_live_smoke(browser, target_url, out_dir, errors))
                finally:
                    browser.close()
    finally:
        if server is not None:
            server.stop()

    finished_at = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    report = _build_report(args.mode, target_url or "", args.base_path, started_at, finished_at, results, errors)
    report_path = out_dir / "report.json"
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    _print_summary(report, report_path)

    if report["summary"]["p0Failed"] > 0:
        return 1
    if args.strict_p1 and report["summary"]["p1Failed"] > 0:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
