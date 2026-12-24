"""Live GitHub Pages smoke test (H2).

Target: https://benson5816.github.io/Gomoku/ (or overridden via --url)
Verifies:
- HTTP 200 on document & zero asset / Worker HTTP >= 400 responses
- Zero console.error, pageerror, Web Audio errors
- At least 2 complete human-vs-AI turns (4 moves) via real canvas touch taps
- Mobile 390x844 & Tablet 768x1024 screenshots & single-screen layout check
"""

from __future__ import annotations

import urllib.request
from pathlib import Path
from typing import Any

from playwright.sync_api import Browser

from helpers import (
    VIEWPORT_MOBILE,
    VIEWPORT_TABLET,
    CheckResult,
    ErrorCollector,
    assert_rects_inside_viewport,
    check_no_horizontal_overflow,
    create_touch_context,
    get_board_sets_from_storage,
    open_clean_app,
    run_check,
    save_screenshot,
    start_game,
    touch_tap_cell,
    wait_for_ai_turn_done,
)


def run_live_smoke(browser: Browser, target_url: str, out_dir: Path, errors: ErrorCollector) -> list[CheckResult]:
    results: list[CheckResult] = []

    def check_http_200() -> tuple[str, dict[str, Any], list[str]]:
        req = urllib.request.Request(target_url, headers={"User-Agent": "Gomoku-E2E/1.0"})
        with urllib.request.urlopen(req, timeout=20) as resp:  # noqa: S310
            status = int(resp.status)
            body = resp.read().decode("utf-8", errors="replace")
        assert status == 200, f"Expected HTTP 200 for {target_url}, got {status}"
        assert len(body) > 100 and "<html" in body.lower(), f"Unexpected HTML payload from {target_url}"
        return f"HTTP 200 ({len(body)} bytes)", {"status": status, "bytes": len(body)}, []

    results.append(run_check("LIVE_H2_http200", ["H2"], "P0", "live", f"HTTP 200 reachability on {target_url}", check_http_200))

    def check_live_mobile_turns() -> tuple[str, dict[str, Any], list[str]]:
        mark = errors.marks()
        ctx = create_touch_context(browser, VIEWPORT_MOBILE)
        page = ctx.new_page()
        errors.attach(page)
        shots: list[str] = []
        try:
            open_clean_app(page, target_url)
            check_no_horizontal_overflow(page)
            shots.append(save_screenshot(page, out_dir, "live_menu_390x844.png"))

            start_game(page, difficulty="beginner", side="black", rule="freestyle")
            check_no_horizontal_overflow(page)
            assert_rects_inside_viewport(page, ["game-topbar", "status-bar", "board-canvas", "action-bar"])

            # Complete >= 2 human-vs-AI turns (4 stones total)
            latencies: list[int] = []
            for turn in range(2):
                bs, ws = get_board_sets_from_storage(page)
                target = (5, 5) if turn == 0 else next(
                    (r, c) for r in (4, 5, 6) for c in (4, 5, 6) if (r, c) not in bs and (r, c) not in ws
                )
                touch_tap_cell(page, 11, target[0], target[1], hold_ms=40)
                mc, elapsed, _ = wait_for_ai_turn_done(page, expected_min_moves=(turn + 1) * 2, timeout_ms=15000)
                assert mc >= (turn + 1) * 2, f"Turn {turn + 1} did not complete: moves={mc}"
                latencies.append(elapsed)

            shots.append(save_screenshot(page, out_dir, "live_game_390x844.png"))
            delta = errors.delta(mark)
            worker_or_js = [
                r for r in errors.all_responses
                if r["url"].endswith((".js", ".mjs", ".css"))
            ]
            errors.assert_clean(mark, "LIVE mobile 2 turns")
            return f"Live mobile completed 2 turns (4 moves, latencies={latencies}ms, {len(worker_or_js)} assets OK)", {"latenciesMs": latencies, "assetCount": len(worker_or_js), "delta": delta}, shots
        finally:
            ctx.close()

    results.append(run_check("LIVE_H2_mobile_turns", ["H2", "G3"], "P0", "live", "Live mobile 390x844: 2 turns, 0 404s, 0 console errors", check_live_mobile_turns))

    def check_live_tablet_layout() -> tuple[str, dict[str, Any], list[str]]:
        mark = errors.marks()
        ctx = create_touch_context(browser, VIEWPORT_TABLET)
        page = ctx.new_page()
        errors.attach(page)
        try:
            open_clean_app(page, target_url)
            start_game(page, difficulty="advanced", side="black", rule="freestyle")
            check_no_horizontal_overflow(page)
            assert_rects_inside_viewport(page, ["game-topbar", "status-bar", "board-canvas", "action-bar"])
            shot = save_screenshot(page, out_dir, "live_game_768x1024.png")
            errors.assert_clean(mark, "LIVE tablet layout")
            return "Live tablet 768x1024 layout clean, 0 errors", {}, [shot]
        finally:
            ctx.close()

    results.append(run_check("LIVE_H2_tablet_layout", ["H2", "D1", "D2"], "P0", "live", "Live tablet 768x1024 layout & 0 errors", check_live_tablet_layout))

    return results
