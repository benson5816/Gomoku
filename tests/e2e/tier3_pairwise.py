"""Tier 3 E2E checks: Pairwise cross-feature interaction tests.

Covers combinations across C4, E2–E4, F2–F5, G1, G3:
- P1: White-second + Renju + move-numbers ON + undo down to locked tengen opening
- P2: Hint + Renju + auto-clear matrix (move, undo, restart, menu/continue)
- P3: Mute + reload + in-game toggle persistence + active gameplay
- P4: Touch drag cancel (occupied + outside) followed immediately by quick tap placement
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from playwright.sync_api import Browser

from helpers import (
    VIEWPORT_MOBILE,
    CheckResult,
    ErrorCollector,
    cell_to_page_point,
    create_touch_context,
    get_active_game,
    get_board_bbox,
    get_board_sets_from_storage,
    get_move_count_ui,
    get_prefs,
    mean_abs_pixel_diff,
    open_clean_app,
    run_check,
    sample_canvas_cell_bytes,
    start_game,
    touch_hold_and_drag,
    touch_tap_cell,
    wait_for_ai_turn_done,
)


def _count_jade_hint_pixels(page: Any) -> int:
    return page.evaluate(
        """() => {
            const c = document.querySelector('[data-testid="board-canvas"]');
            const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
            let cnt = 0;
            for (let i = 0; i < d.length; i += 4) {
                if (d[i+1] > 90 && d[i+1] - d[i] > 28 && d[i+1] - d[i+2] > 8) cnt++;
            }
            return cnt;
        }"""
    )


def _request_hint_and_wait(page: Any) -> int:
    page.get_by_test_id("btn-hint").click()
    for _ in range(40):
        page.wait_for_timeout(100)
        px = _count_jade_hint_pixels(page)
        if px > 10:
            return px
    raise AssertionError("Hint highlight did not appear within 4s")


def run_tier3(browser: Browser, base_url: str, out_dir: Path, errors: ErrorCollector) -> list[CheckResult]:
    results: list[CheckResult] = []
    _ = out_dir

    # --- P1: White-second + Renju + move-numbers + undo ---
    def check_p1_white_renju_numbers_undo() -> tuple[str, dict[str, Any], list[str]]:
        ctx = create_touch_context(browser, VIEWPORT_MOBILE)
        page = ctx.new_page()
        errors.attach(page)
        try:
            open_clean_app(page, base_url)
            start_game(page, difficulty="beginner", side="white", rule="renju")
            wait_for_ai_turn_done(page, expected_min_moves=1, timeout_ms=15000)
            assert page.get_by_test_id("btn-undo").is_disabled(), "Undo must be disabled at tengen opening"

            # Enable move numbers BEFORE playing White turns
            tengen_plain = sample_canvas_cell_bytes(page, 11, 5, 5, radius_frac=0.6)
            page.get_by_test_id("btn-numbers").click()
            page.wait_for_timeout(100)
            tengen_num = sample_canvas_cell_bytes(page, 11, 5, 5, radius_frac=0.6)
            assert mean_abs_pixel_diff(tengen_plain, tengen_num) > 3.0, "Move number 1 missing on tengen stone"

            # Play 2 White turns -> 5 moves total
            for _ in range(2):
                bs, ws = get_board_sets_from_storage(page)
                target = next((r, c) for r in range(3, 8) for c in range(3, 8) if (r, c) not in bs and (r, c) not in ws)
                touch_tap_cell(page, 11, target[0], target[1], hold_ms=40)
                wait_for_ai_turn_done(page, expected_min_moves=len(bs) + len(ws) + 2, timeout_ms=15000)
            assert get_move_count_ui(page) == 5

            # Undo twice: 5 -> 3 -> 1 (stops disabled at tengen)
            page.get_by_test_id("btn-undo").click()
            page.wait_for_timeout(80)
            assert get_move_count_ui(page) == 3
            page.get_by_test_id("btn-undo").click()
            page.wait_for_timeout(80)
            assert get_move_count_ui(page) == 1
            assert page.get_by_test_id("btn-undo").is_disabled(), "Undo must disable again at move 1 (tengen)"

            # Move number 1 remains visible on tengen stone
            tengen_after_undo = sample_canvas_cell_bytes(page, 11, 5, 5, radius_frac=0.6)
            assert mean_abs_pixel_diff(tengen_plain, tengen_after_undo) > 3.0, "Move number 1 lost after undo"
            return "White-second + Renju + move-numbers + undo combo passed cleanly", {}, []
        finally:
            ctx.close()

    results.append(run_check("T3_P1_white_renju_numbers_undo", ["F2", "F3", "F5"], "P0", "tier3", "Pairwise: White-second + Renju + move-numbers + undo", check_p1_white_renju_numbers_undo))

    # --- P2: Hint + Renju + clear matrix (move, undo, restart, menu/continue) ---
    def check_p2_hint_clear_matrix() -> tuple[str, dict[str, Any], list[str]]:
        ctx = create_touch_context(browser, VIEWPORT_MOBILE)
        page = ctx.new_page()
        errors.attach(page)
        try:
            open_clean_app(page, base_url)
            start_game(page, difficulty="beginner", side="black", rule="renju")
            touch_tap_cell(page, 11, 5, 5, hold_ms=40)
            wait_for_ai_turn_done(page, expected_min_moves=2, timeout_ms=15000)

            # Clear via Undo
            px_undo = _request_hint_and_wait(page)
            page.get_by_test_id("btn-undo").click()
            page.wait_for_timeout(120)
            assert _count_jade_hint_pixels(page) == 0, "Hint not cleared on undo"

            # Play 2 moves again -> Clear via menu + continue
            touch_tap_cell(page, 11, 5, 5, hold_ms=40)
            wait_for_ai_turn_done(page, expected_min_moves=2, timeout_ms=15000)
            px_menu = _request_hint_and_wait(page)
            page.get_by_test_id("btn-menu").click()
            page.get_by_test_id("btn-continue").wait_for(state="visible", timeout=5000)
            page.get_by_test_id("btn-continue").click()
            page.get_by_test_id("game-screen").wait_for(state="visible", timeout=5000)
            page.wait_for_timeout(120)
            assert _count_jade_hint_pixels(page) == 0, "Hint not cleared after menu -> continue"

            # Clear via Move
            px_move = _request_hint_and_wait(page)
            bs, ws = get_board_sets_from_storage(page)
            nxt = next((r, c) for r in (4, 5, 6) for c in (4, 5, 6) if (r, c) not in bs and (r, c) not in ws)
            touch_tap_cell(page, 11, nxt[0], nxt[1], hold_ms=40)
            wait_for_ai_turn_done(page, expected_min_moves=4, timeout_ms=15000)
            assert _count_jade_hint_pixels(page) == 0, "Hint not cleared after move"

            # Clear via Restart (confirm modal since moves >= 2)
            px_restart = _request_hint_and_wait(page)
            page.get_by_test_id("btn-restart").click()
            page.get_by_test_id("restart-modal").wait_for(state="visible", timeout=2000)
            page.get_by_test_id("btn-confirm-ok").click()
            page.get_by_test_id("restart-modal").wait_for(state="hidden", timeout=2000)
            page.wait_for_timeout(120)
            assert _count_jade_hint_pixels(page) == 0, "Hint not cleared after restart"
            return (
                "Hint cleared on undo, menu/continue, move, and restart",
                {"pxUndo": px_undo, "pxMenu": px_menu, "pxMove": px_move, "pxRestart": px_restart},
                [],
            )
        finally:
            ctx.close()

    results.append(run_check("T3_P2_hint_renju_clear_matrix", ["F4", "C4"], "P0", "tier3", "Pairwise: Hint + Renju clears on undo/menu/move/restart", check_p2_hint_clear_matrix))

    # --- P3: Mute + reload + in-game play + toggle back ---
    def check_p3_mute_reload_gameplay() -> tuple[str, dict[str, Any], list[str]]:
        mark = errors.marks()
        ctx = create_touch_context(browser, VIEWPORT_MOBILE)
        page = ctx.new_page()
        errors.attach(page)
        try:
            open_clean_app(page, base_url)
            page.get_by_test_id("btn-mute").click()
            page.reload(wait_until="networkidle")
            page.get_by_test_id("btn-start").wait_for(state="visible", timeout=10000)
            start_game(page, difficulty="beginner", side="black", rule="freestyle")
            assert "已靜音" in page.get_by_test_id("btn-mute").inner_text(), "In-game mute button lost persisted state"
            touch_tap_cell(page, 11, 5, 5, hold_ms=40)
            wait_for_ai_turn_done(page, expected_min_moves=2, timeout_ms=15000)
            # Toggle unmute inside game -> verify reflected on menu after reload
            page.get_by_test_id("btn-mute").click()
            page.wait_for_timeout(100)
            assert get_prefs(page).get("muted") is False
            page.reload(wait_until="networkidle")
            assert "已靜音" not in page.get_by_test_id("btn-mute").inner_text()
            errors.assert_clean(mark, "P3 mute reload gameplay")
            return "Mute persisted into game screen, toggled back, 0 audio/console errors", {}, []
        finally:
            ctx.close()

    results.append(run_check("T3_P3_mute_reload_gameplay", ["G3"], "P1", "tier3", "Pairwise: Mute + reload + in-game toggle & gameplay", check_p3_mute_reload_gameplay))

    # --- P4: Touch drag cancel (occupied & outside) then immediate quick tap ---
    def check_p4_drag_cancel_then_tap() -> tuple[str, dict[str, Any], list[str]]:
        ctx = create_touch_context(browser, VIEWPORT_MOBILE)
        page = ctx.new_page()
        errors.attach(page)
        try:
            open_clean_app(page, base_url)
            start_game(page, difficulty="beginner", side="black", rule="freestyle")
            touch_tap_cell(page, 11, 5, 5, hold_ms=40)
            wait_for_ai_turn_done(page, expected_min_moves=2, timeout_ms=15000)
            bs, ws = get_board_sets_from_storage(page)
            occ_x, occ_y = cell_to_page_point(page, 11, 5, 5)
            start_x, start_y = cell_to_page_point(page, 11, 3, 3)
            bbox = get_board_bbox(page)

            touch_hold_and_drag(page, start_x, start_y, [(occ_x, occ_y)], hold_before_drag_ms=180)
            page.wait_for_timeout(40)
            touch_hold_and_drag(page, start_x, start_y, [(bbox["x"] - 30, bbox["y"] + 40)], hold_before_drag_ms=180)
            page.wait_for_timeout(40)
            assert get_move_count_ui(page) == 2

            target = next((r, c) for r in (4, 5, 6) for c in (4, 5, 6) if (r, c) not in bs and (r, c) not in ws)
            touch_tap_cell(page, 11, target[0], target[1], hold_ms=35)
            wait_for_ai_turn_done(page, expected_min_moves=4, timeout_ms=15000)
            active = get_active_game(page)
            assert active and (active["moves"][2]["row"], active["moves"][2]["col"]) == target, f"Expected immediate tap at {target}, got {active['moves'][2]}"
            assert not page.get_by_test_id("touch-loupe").is_visible()
            return f"Two cancels + immediate tap placed accurately at {target}", {"target": list(target)}, []
        finally:
            ctx.close()

    results.append(run_check("T3_P4_drag_cancel_then_tap", ["E2", "E3", "E4"], "P0", "tier3", "Pairwise: Occupied/outside drag cancels then immediate tap", check_p4_drag_cancel_then_tap))

    return results
