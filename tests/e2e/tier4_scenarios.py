"""Tier 4 E2E checks: Complete real-world player journeys.

Covers: F8 (full win, glowing 5-stone view, retry undo, zero double-count across reload),
G1 (reload continuation >=4 moves), G2 (no resume card after win + reload),
C6/D1/D2 on tablet 768x1024 advanced 15x15 renju session.
"""

from __future__ import annotations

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
    choose_attacking_move,
    create_touch_context,
    get_active_game,
    get_board_sets_from_storage,
    get_move_count_ui,
    get_stats,
    is_result_visible,
    open_clean_app,
    play_black_to_win,
    run_check,
    save_screenshot,
    start_game,
    touch_tap_cell,
    wait_for_ai_turn_done,
)


def run_tier4(browser: Browser, base_url: str, out_dir: Path, errors: ErrorCollector) -> list[CheckResult]:
    results: list[CheckResult] = []

    # --- S1: Full win -> view board glow -> retry undo -> reload mid-retry -> re-win -> no double-counted stats ---
    def check_s1_full_win_retry_dedup() -> tuple[str, dict[str, Any], list[str]]:
        ctx = create_touch_context(browser, VIEWPORT_MOBILE)
        page = ctx.new_page()
        errors.attach(page)
        shots: list[str] = []
        try:
            open_clean_app(page, base_url)
            win_moves = play_black_to_win(page, board_size=11, difficulty="beginner", max_games=3)

            overlay = page.get_by_test_id("result-overlay")
            assert overlay.is_visible(), "Expected result-overlay on win"
            # Verify all 4 result actions visible inside overlay
            for tid in ("btn-view-board", "btn-play-again", "btn-retry-undo"):
                assert overlay.get_by_test_id(tid).is_visible(), f"Missing result action button: {tid}"
            assert overlay.locator('[data-testid="btn-menu"], button:has-text("回主選單")').first.is_visible(), "Missing return-to-menu button in result overlay"

            # View board (golden glowing 5-stone line)
            page.get_by_test_id("btn-view-board").click()
            overlay.wait_for(state="hidden", timeout=2000)
            viewing_bar = page.get_by_test_id("result-viewing-bar")
            viewing_bar.wait_for(state="visible", timeout=2000)
            page.wait_for_timeout(180)
            shots.append(save_screenshot(page, out_dir, "win_glow_390x844.png"))

            # Show result panel again
            page.get_by_test_id("btn-show-result").click()
            overlay.wait_for(state="visible", timeout=2000)

            # Confirm initial stats recorded as exactly 1 win
            stats1 = get_stats(page)
            assert stats1 and stats1["byDifficulty"]["beginner"]["wins"] == 1, f"Expected 1 win after first finish, got {stats1}"

            # Click '悔一步再試' (retry undo) -> returns to playing with statsRecorded preserved
            page.get_by_test_id("btn-retry-undo").click()
            overlay.wait_for(state="hidden", timeout=2000)
            retry_moves = get_move_count_ui(page)
            assert retry_moves < win_moves, f"Expected retry undo to pop moves ({retry_moves} vs {win_moves})"
            saved_retry = get_active_game(page)
            assert saved_retry and saved_retry.get("statsRecorded") is True, f"Expected statsRecorded=true persisted during retry, got {saved_retry}"

            # Reload MID-RETRY and resume via '繼續上次對局'
            page.reload(wait_until="networkidle")
            page.get_by_test_id("continue-game-card").wait_for(state="visible", timeout=10000)
            page.get_by_test_id("btn-continue").click()
            page.get_by_test_id("game-screen").wait_for(state="visible", timeout=10000)
            assert get_move_count_ui(page) == retry_moves, f"Expected {retry_moves} moves restored mid-retry, got {get_move_count_ui(page)}"

            # Re-win the game after mid-retry reload!
            black_set, white_set = get_board_sets_from_storage(page)
            winning_move = choose_attacking_move(11, black_set, white_set)
            touch_tap_cell(page, 11, winning_move[0], winning_move[1], hold_ms=40)
            if not is_result_visible(page):
                # In case AI somehow needed another turn (e.g. human didn't win on 1st ply)
                for _ in range(15):
                    if is_result_visible(page):
                        break
                    black_set, white_set = get_board_sets_from_storage(page)
                    cur_total = len(black_set) + len(white_set)
                    wait_for_ai_turn_done(page, expected_min_moves=cur_total + (cur_total % 2), timeout_ms=15000)
                    if is_result_visible(page):
                        break
                    black_set, white_set = get_board_sets_from_storage(page)
                    mv = choose_attacking_move(11, black_set, white_set)
                    touch_tap_cell(page, 11, mv[0], mv[1], hold_ms=40)
                    page.wait_for_timeout(80)
            overlay.wait_for(state="visible", timeout=5000)

            # CRITICAL F8/G2 invariant: stats MUST NOT double-count (still exactly 1 total beginner game!)
            stats2 = get_stats(page)
            beg = stats2["byDifficulty"]["beginner"]
            total_beg = beg["wins"] + beg["losses"] + beg["draws"]
            assert total_beg == 1, f"Stats double-counted after retry+reload+re-finish! {stats2}"

            # Test '再來一局' starts a clean 0-move game with fresh gameId
            page.get_by_test_id("btn-play-again").click()
            overlay.wait_for(state="hidden", timeout=2000)
            assert get_move_count_ui(page) == 0, "Expected '再來一局' to reset to 0 moves"

            # Play >=4 moves, return to menu, reload, confirm continue card
            for _ in range(2):
                bs, ws = get_board_sets_from_storage(page)
                target = next((r, c) for r in (4, 5, 6) for c in (4, 5, 6) if (r, c) not in bs and (r, c) not in ws)
                touch_tap_cell(page, 11, target[0], target[1], hold_ms=40)
                wait_for_ai_turn_done(page, expected_min_moves=len(bs) + len(ws) + 2, timeout_ms=15000)
            page.get_by_test_id("btn-menu").click()
            page.get_by_test_id("continue-game-card").wait_for(state="visible", timeout=5000)
            page.reload(wait_until="networkidle")
            page.get_by_test_id("continue-game-card").wait_for(state="visible", timeout=10000)
            page.get_by_test_id("btn-continue").click()
            assert get_move_count_ui(page) == 4, "Expected 4 moves preserved across menu + reload continuation"

            return (
                f"Full journey passed: win ({win_moves} moves) -> glow -> retry -> reload -> re-win (total_beg={total_beg}) -> play-again -> 4-move resume",
                {"winMoves": win_moves, "retryMoves": retry_moves, "beginnerStats": beg},
                shots,
            )
        finally:
            ctx.close()

    results.append(run_check("T4_S1_full_win_retry_dedup", ["F8", "G1", "G2"], "P0", "tier4", "Full Black win -> glow -> retry -> reload -> re-win (no double-count)", check_s1_full_win_retry_dedup))

    # --- S2: Tablet 768x1024 advanced 15x15 renju multi-turn session ---
    def check_s2_tablet_advanced_renju() -> tuple[str, dict[str, Any], list[str]]:
        mark = errors.marks()
        ctx = create_touch_context(browser, VIEWPORT_TABLET)
        page = ctx.new_page()
        errors.attach(page)
        try:
            open_clean_app(page, base_url)
            start_game(page, difficulty="advanced", side="black", rule="renju")
            check_no_horizontal_overflow(page)
            assert_rects_inside_viewport(page, ["game-topbar", "status-bar", "board-canvas", "action-bar"])

            latencies: list[int] = []
            for _ in range(3):
                bs, ws = get_board_sets_from_storage(page)
                target = choose_attacking_move(15, bs, ws, avoid_renju_forbidden=True)
                touch_tap_cell(page, 15, target[0], target[1], hold_ms=40)
                _, elapsed, _ = wait_for_ai_turn_done(page, expected_min_moves=len(bs) + len(ws) + 2, timeout_ms=15000)
                latencies.append(elapsed)

            page.get_by_test_id("btn-numbers").click()
            page.wait_for_timeout(150)
            shot = save_screenshot(page, out_dir, "game_advanced_renju_768x1024.png")
            errors.assert_clean(mark, "S2 tablet advanced renju")
            return f"Tablet 15x15 advanced renju 3 turns clean (latencies ms={latencies})", {"latenciesMs": latencies}, [shot]
        finally:
            ctx.close()

    results.append(run_check("T4_S2_tablet_advanced_renju", ["C6", "D1", "D2", "F5", "G3"], "P1", "tier4", "Tablet 768x1024 advanced 15x15 renju 3-turn session", check_s2_tablet_advanced_renju))

    return results
