"""Tier 2 E2E checks: Boundary conditions, touch loupe physics, Renju UX, modals, and 360x640 fit.

Covers: C5, D2 (360x640), E3, E4, E5, F3, F6, F7, G2.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from playwright.sync_api import Browser

from helpers import (
    VIEWPORT_MOBILE,
    VIEWPORT_SMALL,
    CheckResult,
    ErrorCollector,
    assert_buttons_accessible,
    assert_no_pairwise_overlap,
    assert_rects_inside_viewport,
    cell_to_page_point,
    check_no_horizontal_overflow,
    choose_renju_33_setup_move,
    create_touch_context,
    dispatch_touch_pointer,
    find_existing_forbidden_cell,
    get_active_game,
    get_board_bbox,
    get_board_sets_from_storage,
    get_move_count_ui,
    get_stats,
    is_result_visible,
    mean_abs_pixel_diff,
    open_clean_app,
    play_black_to_win,
    run_check,
    sample_canvas_cell_bytes,
    sample_canvas_cell_rgb,
    save_screenshot,
    start_game,
    touch_hold_and_drag,
    touch_tap_cell,
    wait_for_ai_turn_done,
)


def run_tier2(browser: Browser, base_url: str, out_dir: Path, errors: ErrorCollector) -> list[CheckResult]:
    results: list[CheckResult] = []

    # --- E3: Hold >150ms & drag >8px shows magnifying loupe tracking pointer ---
    def check_e3_loupe_hold_drag() -> tuple[str, dict[str, Any], list[str]]:
        ctx = create_touch_context(browser, VIEWPORT_MOBILE)
        page = ctx.new_page()
        errors.attach(page)
        try:
            open_clean_app(page, base_url)
            start_game(page, difficulty="beginner", side="black", rule="freestyle")
            x0, y0 = cell_to_page_point(page, 11, 5, 5)
            loupe = page.get_by_test_id("touch-loupe")

            # Hold >150ms (220ms) without moving
            dispatch_touch_pointer(page, "pointerdown", x0, y0)
            page.wait_for_timeout(220)
            assert loupe.is_visible(), "touch-loupe did not appear after 220ms hold"
            bb_hold = loupe.bounding_box()
            assert bb_hold is not None
            dispatch_touch_pointer(page, "pointercancel", x0, y0)
            page.wait_for_timeout(60)
            assert not loupe.is_visible(), "touch-loupe did not hide after pointercancel"

            # Drag >8px immediately (without waiting hold delay)
            dispatch_touch_pointer(page, "pointerdown", x0, y0)
            page.wait_for_timeout(20)
            dispatch_touch_pointer(page, "pointermove", x0 + 18, y0 + 12)
            page.wait_for_timeout(50)
            assert loupe.is_visible(), "touch-loupe did not appear after dragging >8px"
            bb_drag1 = loupe.bounding_box()
            assert bb_drag1 is not None

            # Drag further (+36, +24) and confirm loupe tracks pointer smoothly
            dispatch_touch_pointer(page, "pointermove", x0 + 54, y0 + 36)
            page.wait_for_timeout(60)
            bb_drag2 = loupe.bounding_box()
            assert bb_drag2 is not None
            dx = (bb_drag2["x"] + bb_drag2["width"] / 2) - (bb_drag1["x"] + bb_drag1["width"] / 2)
            dy = (bb_drag2["y"] + bb_drag2["height"] / 2) - (bb_drag1["y"] + bb_drag1["height"] / 2)
            assert 20 <= dx <= 50, f"Loupe horizontal tracking unexpected: dx={dx:.1f} (pointer dx=36)"
            assert 12 <= dy <= 36, f"Loupe vertical tracking unexpected: dy={dy:.1f} (pointer dy=24)"
            shot = save_screenshot(page, out_dir, "loupe_mid_390x844.png")

            dispatch_touch_pointer(page, "pointercancel", x0 + 54, y0 + 36)
            assert get_move_count_ui(page) == 0, "pointercancel must not place a stone"
            return f"Loupe appeared on hold (220ms) & drag (>8px), tracked (dx={dx:.1f}, dy={dy:.1f})", {"dx": dx, "dy": dy, "bbHold": bb_hold}, [shot]
        finally:
            ctx.close()

    results.append(run_check("T2_E3_loupe_hold_drag", ["E3"], "P0", "tier2", "Hold >150ms & drag >8px shows tracking loupe", check_e3_loupe_hold_drag))

    # --- E4: Release on valid empty places accurately; outside or occupied cancels ---
    def check_e4_loupe_releases() -> tuple[str, dict[str, Any], list[str]]:
        ctx = create_touch_context(browser, VIEWPORT_MOBILE)
        page = ctx.new_page()
        errors.attach(page)
        try:
            open_clean_app(page, base_url)
            start_game(page, difficulty="beginner", side="black", rule="freestyle")
            x_start, y_start = cell_to_page_point(page, 11, 5, 5)
            x_target, y_target = cell_to_page_point(page, 11, 6, 6)

            # Valid empty release via hold+drag
            touch_hold_and_drag(page, x_start, y_start, [(x_target, y_target)], hold_before_drag_ms=180)
            wait_for_ai_turn_done(page, expected_min_moves=2, timeout_ms=15000)
            active = get_active_game(page)
            assert active is not None and len(active["moves"]) >= 2
            placed = active["moves"][0]
            assert (placed["row"], placed["col"]) == (6, 6), f"Expected stone placed at dragged target (6,6), got {placed}"

            count_before = len(active["moves"])
            bbox = get_board_bbox(page)
            # Release outside board
            touch_hold_and_drag(
                page,
                x_start,
                y_start,
                [(bbox["x"] - 35, bbox["y"] - 35)],
                hold_before_drag_ms=180,
            )
            page.wait_for_timeout(150)
            assert not page.get_by_test_id("touch-loupe").is_visible(), "Loupe stuck after outside release"
            assert get_move_count_ui(page) == count_before, "Outside release must cancel without placing"

            # Release on occupied cell (6, 6)
            touch_hold_and_drag(page, x_start, y_start, [(x_target, y_target)], hold_before_drag_ms=180)
            page.wait_for_timeout(150)
            assert not page.get_by_test_id("touch-loupe").is_visible(), "Loupe stuck after occupied release"
            assert get_move_count_ui(page) == count_before, "Occupied release must cancel without placing"
            return "Empty release placed accurately at (6,6); outside & occupied releases cancelled cleanly", {"placed": placed}, []
        finally:
            ctx.close()

    results.append(run_check("T2_E4_loupe_releases", ["E4"], "P0", "tier2", "Loupe release: valid empty places; outside/occupied cancels", check_e4_loupe_releases))

    # --- E5: Top rows 0-1 flip loupe below finger inside viewport ---
    def check_e5_loupe_top_row_flip() -> tuple[str, dict[str, Any], list[str]]:
        ctx = create_touch_context(browser, VIEWPORT_MOBILE)
        page = ctx.new_page()
        errors.attach(page)
        try:
            open_clean_app(page, base_url)
            start_game(page, difficulty="advanced", side="black", rule="freestyle")
            loupe = page.get_by_test_id("touch-loupe")
            shots: list[str] = []
            checks: list[dict[str, Any]] = []
            for row in (0, 1):
                tx, ty = cell_to_page_point(page, 15, row, 7)
                dispatch_touch_pointer(page, "pointerdown", tx, ty)
                page.wait_for_timeout(220)
                assert loupe.is_visible(), f"Loupe not visible on row {row}"
                placement = loupe.get_attribute("data-placement")
                assert placement == "below", f"Expected data-placement='below' on row {row}, got {placement!r}"
                bb = loupe.bounding_box()
                assert bb is not None
                assert bb["x"] >= -1 and bb["y"] >= -1, f"Loupe clipped top/left on row {row}: {bb}"
                assert bb["x"] + bb["width"] <= VIEWPORT_MOBILE["width"] + 1, f"Loupe clipped right on row {row}: {bb}"
                assert bb["y"] + bb["height"] <= VIEWPORT_MOBILE["height"] + 1, f"Loupe clipped bottom on row {row}: {bb}"
                cy = bb["y"] + bb["height"] / 2
                assert cy > ty, f"Expected loupe below touch on row {row}: cy={cy:.1f}, ty={ty:.1f}"
                checks.append({"row": row, "placement": placement, "bbox": bb, "touchY": ty})
                if row == 0:
                    shots.append(save_screenshot(page, out_dir, "loupe_top_row_390x844.png"))
                dispatch_touch_pointer(page, "pointercancel", tx, ty)
                page.wait_for_timeout(80)
            return "Top rows 0 & 1 flipped loupe below finger strictly within viewport", {"rows": checks}, shots
        finally:
            ctx.close()

    results.append(run_check("T2_E5_loupe_top_row_flip", ["E5"], "P1", "tier2", "Top rows 0-1 auto-flip loupe below finger", check_e5_loupe_top_row_flip))

    # --- F3 & C5: Unlimited undo + cancel during AI thinking (no stale stone drops) ---
    def check_f3_c5_undo_and_cancel() -> tuple[str, dict[str, Any], list[str]]:
        ctx = create_touch_context(browser, VIEWPORT_MOBILE)
        page = ctx.new_page()
        errors.attach(page)
        try:
            open_clean_app(page, base_url)
            start_game(page, difficulty="beginner", side="black", rule="freestyle")
            for target in ((5, 5), (5, 6), (6, 5)):
                bs, ws = get_board_sets_from_storage(page)
                if target in bs or target in ws:
                    target = next((r, c) for r in range(3, 8) for c in range(3, 8) if (r, c) not in bs and (r, c) not in ws)
                expected = len(bs) + len(ws) + 2
                touch_tap_cell(page, 11, target[0], target[1], hold_ms=40)
                wait_for_ai_turn_done(page, expected_min_moves=expected, timeout_ms=15000)

            assert get_move_count_ui(page) == 6, f"Expected 6 moves before undo, got {get_move_count_ui(page)}"
            for expected_after in (4, 2, 0):
                page.get_by_test_id("btn-undo").click()
                page.wait_for_timeout(80)
                assert get_move_count_ui(page) == expected_after, f"Expected {expected_after} moves after undo, got {get_move_count_ui(page)}"
            assert page.get_by_test_id("btn-undo").is_disabled(), "Undo should be disabled at 0 moves"

            # Now test cancelling AI during thinking on master/advanced (15x15)
            page.get_by_test_id("btn-menu").click()
            page.get_by_test_id("btn-start").wait_for(state="visible", timeout=5000)
            start_game(page, difficulty="master", side="black", rule="freestyle")
            touch_tap_cell(page, 15, 7, 7, hold_ms=40)

            saw_thinking = False
            for _ in range(40):
                if "思考中" in page.get_by_test_id("status-bar").inner_text():
                    saw_thinking = True
                    break
                page.wait_for_timeout(20)
            assert saw_thinking, "Expected '思考中' status during master AI search so cancel race can be verified"
            page.get_by_test_id("btn-undo").click()
            page.wait_for_timeout(2600)  # Longer than master depth-6 budget (~1400ms)
            final_mc = get_move_count_ui(page)
            assert final_mc == 0, f"Stale AI move dropped after undo during thinking! moves={final_mc}"
            assert "思考中" not in page.get_by_test_id("status-bar").inner_text(), "Stuck in thinking state after undo cancel"
            return "Unlimited undo (6->4->2->0) and mid-thinking cancel (0 stale moves) passed", {"finalMoves": final_mc}, []
        finally:
            ctx.close()

    results.append(run_check("T2_F3_C5_undo_and_cancel", ["F3", "C5"], "P0", "tier2", "Unlimited undo & cancel during AI thinking (no stale drops)", check_f3_c5_undo_and_cancel))

    # --- F6: Renju forbidden UX (NO pre-marking, toast, no loss, play continues) ---
    def check_f6_renju_forbidden_ux() -> tuple[str, dict[str, Any], list[str]]:
        ctx = create_touch_context(browser, VIEWPORT_MOBILE)
        page = ctx.new_page()
        errors.attach(page)
        try:
            open_clean_app(page, base_url)
            hoshi_11 = {(5, 5), (2, 2), (2, 8), (8, 2), (8, 8)}

            for attempt in range(1, 4):
                start_game(page, difficulty="beginner", side="black", rule="renju")
                hit_verified = False
                for _step in range(14):
                    if is_result_visible(page):
                        break
                    black, white = get_board_sets_from_storage(page)
                    found = find_existing_forbidden_cell(11, black, white)
                    if found is not None:
                        fr, fc, planned_reason = found
                        # Compare pixel patch against the closest empty non-hoshi legal neighbor (must NOT be pre-marked!)
                        empty_candidates = [
                            (r, c)
                            for r in range(1, 10)
                            for c in range(1, 10)
                            if (r, c) not in black and (r, c) not in white and (r, c) != (fr, fc) and (r, c) not in hoshi_11
                        ]
                        empty_neighbor = min(
                            empty_candidates,
                            key=lambda rc: (abs(rc[0] - fr) + abs(rc[1] - fc), rc[0], rc[1]),
                        )
                        if (fr, fc) not in hoshi_11:
                            p_f = sample_canvas_cell_bytes(page, 11, fr, fc, radius_frac=0.45)
                            p_n = sample_canvas_cell_bytes(page, 11, empty_neighbor[0], empty_neighbor[1], radius_frac=0.45)
                            pre_diff = mean_abs_pixel_diff(p_f, p_n)
                            rgb_f = sample_canvas_cell_rgb(page, 11, fr, fc, radius_frac=0.45)
                            assert rgb_f["redPixels"] == 0, f"Forbidden point ({fr},{fc}) appears pre-marked red: {rgb_f}"
                            assert pre_diff < 22.0, f"Forbidden point ({fr},{fc}) differs visually from empty neighbor (diff={pre_diff:.1f})"

                        prev_count = len(black) + len(white)
                        p_before_tap = sample_canvas_cell_bytes(page, 11, fr, fc, radius_frac=0.45)
                        touch_tap_cell(page, 11, fr, fc, hold_ms=40)
                        toast = page.get_by_test_id("forbidden-toast")
                        toast.wait_for(state="visible", timeout=2000)
                        toast_text = toast.inner_text()
                        assert "禁手" in toast_text, f"Forbidden toast missing '禁手': {toast_text!r}"
                        assert any(k in toast_text for k in ("三三", "四四", "長連")), f"Forbidden toast missing specific reason: {toast_text!r}"
                        assert not is_result_visible(page), "Tapping forbidden point must NOT end game as a loss"
                        assert get_move_count_ui(page) == prev_count, "Forbidden point must NOT increment move count"
                        p_after_tap = sample_canvas_cell_bytes(page, 11, fr, fc, radius_frac=0.45)
                        assert mean_abs_pixel_diff(p_before_tap, p_after_tap) < 5.0, "Stone appeared on forbidden intersection"
                        shot = save_screenshot(page, out_dir, "renju_forbidden_toast_390x844.png")

                        # Verify player can play elsewhere cleanly
                        from helpers import classify_black_forbidden
                        alt = next(
                            (r, c)
                            for r in range(1, 10)
                            for c in range(1, 10)
                            if (r, c) not in black and (r, c) not in white and (r, c) != (fr, fc)
                            and classify_black_forbidden(11, black, white, r, c) is None
                        )
                        touch_tap_cell(page, 11, alt[0], alt[1], hold_ms=40)
                        page.wait_for_timeout(80)
                        if not is_result_visible(page):
                            mc_after, _, _ = wait_for_ai_turn_done(page, expected_min_moves=prev_count + 2, timeout_ms=15000)
                            assert mc_after >= prev_count + 2
                        hit_verified = True
                        return f"Renju forbidden ({fr},{fc}, planned={planned_reason}) un-marked, blocked with toast {toast_text!r}, play continued", {"attempt": attempt, "cell": [fr, fc], "toast": toast_text}, [shot]

                    setup = choose_renju_33_setup_move(11, black, white)
                    if setup is None:
                        break
                    prev_total = len(black) + len(white)
                    touch_tap_cell(page, 11, setup[0], setup[1], hold_ms=40)
                    page.wait_for_timeout(80)
                    if is_result_visible(page):
                        break
                    wait_for_ai_turn_done(page, expected_min_moves=prev_total + 2, timeout_ms=15000)

                if not hit_verified and attempt < 3:
                    if is_result_visible(page):
                        page.get_by_test_id("result-overlay").get_by_test_id("btn-menu").click()
                    else:
                        page.get_by_test_id("game-topbar").get_by_test_id("btn-menu").click()
                    page.get_by_test_id("btn-start").wait_for(state="visible", timeout=5000)
            raise AssertionError("Failed to construct & hit a real Renju forbidden point within 3 attempts")
        finally:
            ctx.close()

    results.append(run_check("T2_F6_renju_forbidden_ux", ["F6"], "P0", "tier2", "Renju forbidden UX: no pre-mark, toast, no loss, play continues", check_f6_renju_forbidden_ux))

    # --- F7: Restart confirm modal when moves >= 2, immediate when < 2 ---
    def check_f7_restart_confirm() -> tuple[str, dict[str, Any], list[str]]:
        ctx = create_touch_context(browser, VIEWPORT_MOBILE)
        page = ctx.new_page()
        errors.attach(page)
        try:
            open_clean_app(page, base_url)
            # Case 0 moves: immediate
            start_game(page, difficulty="beginner", side="black", rule="freestyle")
            page.get_by_test_id("btn-restart").click()
            page.wait_for_timeout(120)
            assert not page.get_by_test_id("restart-modal").is_visible(), "restart-modal must NOT open at 0 moves"

            # Case 1 move (White-second after AI opening): immediate
            page.get_by_test_id("btn-menu").click()
            page.get_by_test_id("btn-start").wait_for(state="visible", timeout=5000)
            start_game(page, difficulty="beginner", side="white", rule="freestyle")
            wait_for_ai_turn_done(page, expected_min_moves=1, timeout_ms=15000)
            gid1 = (get_active_game(page) or {}).get("gameId")
            page.get_by_test_id("btn-restart").click()
            page.wait_for_timeout(150)
            assert not page.get_by_test_id("restart-modal").is_visible(), "restart-modal must NOT open at 1 move"
            wait_for_ai_turn_done(page, expected_min_moves=1, timeout_ms=15000)
            gid2 = (get_active_game(page) or {}).get("gameId")
            assert gid2 != gid1, f"Expected fresh gameId on immediate restart at 1 move, stayed {gid1}"

            # Case >=2 moves: confirm dialog
            page.get_by_test_id("btn-menu").click()
            page.get_by_test_id("btn-start").wait_for(state="visible", timeout=5000)
            start_game(page, difficulty="beginner", side="black", rule="freestyle")
            touch_tap_cell(page, 11, 5, 5, hold_ms=40)
            wait_for_ai_turn_done(page, expected_min_moves=2, timeout_ms=15000)
            page.get_by_test_id("btn-restart").click()
            page.get_by_test_id("restart-modal").wait_for(state="visible", timeout=2000)
            page.get_by_test_id("btn-confirm-cancel").click()
            page.get_by_test_id("restart-modal").wait_for(state="hidden", timeout=2000)
            assert get_move_count_ui(page) == 2, "Cancelling restart must preserve current moves"

            page.get_by_test_id("btn-restart").click()
            page.get_by_test_id("restart-modal").wait_for(state="visible", timeout=2000)
            page.get_by_test_id("btn-confirm-ok").click()
            page.get_by_test_id("restart-modal").wait_for(state="hidden", timeout=2000)
            assert get_move_count_ui(page) == 0, "Confirming restart must reset moves to 0"
            return "Restart immediate at 0 & 1 moves; confirm modal cancel/ok works at >=2 moves", {}, []
        finally:
            ctx.close()

    results.append(run_check("T2_F7_restart_confirm", ["F7"], "P0", "tier2", "Restart confirm modal boundary (<2 vs >=2 moves)", check_f7_restart_confirm))

    # --- G2: End-game reload hides resume card, stats +1, clear-stats confirm zeroes ---
    def check_g2_stats_and_clear() -> tuple[str, dict[str, Any], list[str]]:
        ctx = create_touch_context(browser, VIEWPORT_MOBILE)
        page = ctx.new_page()
        errors.attach(page)
        try:
            open_clean_app(page, base_url)
            win_moves = play_black_to_win(page, board_size=11, difficulty="beginner", max_games=3)
            shot = save_screenshot(page, out_dir, "win_result_overlay_390x844.png")

            # Reload after game end: no continue card, stats +1
            page.reload(wait_until="networkidle")
            page.get_by_test_id("btn-start").wait_for(state="visible", timeout=10000)
            assert not page.get_by_test_id("continue-game-card").is_visible(), "Finished game must NOT show continue-game-card after reload"
            stats = get_stats(page)
            assert stats and stats["byDifficulty"]["beginner"]["wins"] == 1, f"Expected beginner wins==1, got {stats}"
            assert "1" in page.get_by_test_id("stats-panel").inner_text(), "stats-panel did not display 1 win"

            # Cancel clear stats -> still 1
            page.get_by_test_id("btn-clear-stats").click()
            page.get_by_test_id("clear-stats-modal").wait_for(state="visible", timeout=2000)
            page.get_by_test_id("btn-confirm-cancel").click()
            page.get_by_test_id("clear-stats-modal").wait_for(state="hidden", timeout=2000)
            assert get_stats(page)["byDifficulty"]["beginner"]["wins"] == 1, "Cancelling clear stats must keep counts"

            # Confirm clear stats -> 0 and persists across reload
            page.get_by_test_id("btn-clear-stats").click()
            page.get_by_test_id("clear-stats-modal").wait_for(state="visible", timeout=2000)
            page.get_by_test_id("btn-confirm-ok").click()
            page.get_by_test_id("clear-stats-modal").wait_for(state="hidden", timeout=2000)
            page.reload(wait_until="networkidle")
            page.get_by_test_id("btn-start").wait_for(state="visible", timeout=10000)
            stats_after = get_stats(page)
            if stats_after is not None:
                total = sum(v["wins"] + v["losses"] + v["draws"] for v in stats_after["byDifficulty"].values())
                assert total == 0, f"Expected zeroed stats after clear + reload, got {stats_after}"
            return f"Won in {win_moves} moves; reload hid resume card; stats +1 and clear confirm zeroed counts", {"winMoves": win_moves}, [shot]
        finally:
            ctx.close()

    results.append(run_check("T2_G2_stats_and_clear", ["G2"], "P0", "tier2", "End-game reload hides resume, stats +1, clear-stats confirm zeroes", check_g2_stats_and_clear))

    # --- Small phone 360x640 single-screen fit ---
    def check_small_phone_fit() -> tuple[str, dict[str, Any], list[str]]:
        ctx = create_touch_context(browser, VIEWPORT_SMALL)
        page = ctx.new_page()
        errors.attach(page)
        try:
            open_clean_app(page, base_url)
            start_game(page, difficulty="advanced", side="black", rule="freestyle")
            ov = check_no_horizontal_overflow(page)
            rects = assert_rects_inside_viewport(page, ["game-topbar", "status-bar", "board-canvas", "action-bar"])
            assert_no_pairwise_overlap(rects)
            assert_buttons_accessible(page, min_height=44.0, inner_width=VIEWPORT_SMALL["width"])
            shot = save_screenshot(page, out_dir, "game_15x15_360x640.png")
            return f"360x640 single-screen fit passed (canvas {rects['board-canvas']['width']:.0f}px)", {"overflow": ov}, [shot]
        finally:
            ctx.close()

    results.append(run_check("T2_D2_small_phone_360x640", ["D1", "D2", "D3"], "P0", "tier2", "Small phone 360x640 single-screen fit", check_small_phone_fit))

    return results
