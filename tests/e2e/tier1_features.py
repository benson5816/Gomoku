"""Tier 1 E2E checks: Core happy-path features, layout, and screenshots.

Covers: C1, C6, D1, D2, D3, D4, E1, E2, F1, F2, F4, F5, G1, G3.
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
    assert_buttons_accessible,
    assert_no_pairwise_overlap,
    assert_rects_inside_viewport,
    cell_to_page_point,
    check_no_horizontal_overflow,
    create_touch_context,
    get_active_game,
    get_board_bbox,
    get_board_sets_from_storage,
    get_move_count_ui,
    get_prefs,
    get_status_text,
    mean_abs_pixel_diff,
    open_clean_app,
    run_check,
    sample_canvas_cell_bytes,
    sample_canvas_cell_rgb,
    save_screenshot,
    start_game,
    touch_tap_cell,
    wait_for_ai_turn_done,
)
from static_checks import scan_text_for_sc


def _canvas_data_url(page: Any) -> str:
    return page.evaluate("() => document.querySelector('[data-testid=\"board-canvas\"]').toDataURL('image/png')")


def run_tier1(browser: Browser, base_url: str, out_dir: Path, errors: ErrorCollector) -> list[CheckResult]:
    results: list[CheckResult] = []
    session_mark = errors.marks()

    # --- Menu mobile (390x844) & tablet (768x1024): D1, D3 ---
    def check_menu_mobile() -> tuple[str, dict[str, Any], list[str]]:
        ctx = create_touch_context(browser, VIEWPORT_MOBILE)
        page = ctx.new_page()
        errors.attach(page)
        try:
            open_clean_app(page, base_url)
            ov = check_no_horizontal_overflow(page)
            required = [
                "btn-start", "btn-mute", "stats-panel",
                "difficulty-beginner", "difficulty-easy", "difficulty-advanced", "difficulty-master",
                "side-black", "side-white", "side-random",
                "rule-freestyle", "rule-renju",
            ]
            for tid in required:
                assert page.get_by_test_id(tid).is_visible(), f"Menu element missing: {tid}"
            buttons = assert_buttons_accessible(page, min_height=44.0, inner_width=VIEWPORT_MOBILE["width"])
            body_text = page.evaluate("() => document.body.innerText")
            sc_hits = scan_text_for_sc(body_text)
            assert not sc_hits, f"Simplified Chinese in rendered mobile menu: {sc_hits}"
            shot = save_screenshot(page, out_dir, "menu_390x844.png")
            return f"Mobile menu clean ({len(buttons)} buttons >=44px, 0 overflow, 0 SC)", {"overflow": ov}, [shot]
        finally:
            ctx.close()

    results.append(run_check("T1_D1_D3_menu_mobile", ["D1", "D3"], "P0", "tier1", "Mobile 390x844 menu layout, buttons >=44px, Traditional Chinese", check_menu_mobile))

    def check_menu_tablet() -> tuple[str, dict[str, Any], list[str]]:
        ctx = create_touch_context(browser, VIEWPORT_TABLET)
        page = ctx.new_page()
        errors.attach(page)
        try:
            open_clean_app(page, base_url)
            ov = check_no_horizontal_overflow(page)
            buttons = assert_buttons_accessible(page, min_height=44.0, inner_width=VIEWPORT_TABLET["width"])
            shot = save_screenshot(page, out_dir, "menu_768x1024.png")
            return f"Tablet menu clean ({len(buttons)} buttons >=44px, 0 overflow)", {"overflow": ov}, [shot]
        finally:
            ctx.close()

    results.append(run_check("T1_D1_D3_menu_tablet", ["D1", "D3"], "P0", "tier1", "Tablet 768x1024 menu layout & buttons", check_menu_tablet))

    # --- Difficulty -> board size mapping: C1 ---
    def check_c1_mapping() -> tuple[str, dict[str, Any], list[str]]:
        ctx = create_touch_context(browser, VIEWPORT_MOBILE)
        page = ctx.new_page()
        errors.attach(page)
        try:
            open_clean_app(page, base_url)
            expected = {
                "beginner": "11×11",
                "easy": "11×11",
                "advanced": "15×15",
                "master": "15×15",
            }
            for diff, label in expected.items():
                txt = page.get_by_test_id(f"difficulty-{diff}").inner_text()
                assert label in txt or label.replace("×", "x") in txt.lower(), f"{diff} label missing {label}: {txt!r}"

            verified: dict[str, int] = {}
            for diff, size in (("beginner", 11), ("easy", 11), ("advanced", 15), ("master", 15)):
                start_game(page, difficulty=diff, side="white", rule="freestyle")
                wait_for_ai_turn_done(page, expected_min_moves=1, timeout_ms=15000)
                active = get_active_game(page)
                assert active is not None, f"Active game missing after AI opening for {diff}"
                assert active["boardSize"] == size, f"Expected boardSize {size} for {diff}, got {active['boardSize']}"
                verified[diff] = int(active["boardSize"])
                page.get_by_test_id("btn-menu").click()
                page.get_by_test_id("btn-start").wait_for(state="visible", timeout=5000)
            return f"All 4 difficulty mappings verified: {verified}", verified, []
        finally:
            ctx.close()

    results.append(run_check("T1_C1_difficulty_board_mapping", ["C1"], "P0", "tier1", "Difficulty to board size mapping (11x11 / 15x15)", check_c1_mapping))

    # --- Game screen mobile & tablet single-screen fit: D1, D2, D3, E1 ---
    def check_game_mobile_15x15() -> tuple[str, dict[str, Any], list[str]]:
        ctx = create_touch_context(browser, VIEWPORT_MOBILE)
        page = ctx.new_page()
        errors.attach(page)
        try:
            open_clean_app(page, base_url)
            start_game(page, difficulty="advanced", side="black", rule="freestyle")
            ov = check_no_horizontal_overflow(page)
            rects = assert_rects_inside_viewport(page, ["game-topbar", "status-bar", "board-canvas", "action-bar"])
            assert_no_pairwise_overlap(rects)
            bb = rects["board-canvas"]
            assert abs(bb["width"] - bb["height"]) <= 2.0, f"Canvas not square: {bb}"
            buttons = assert_buttons_accessible(page, min_height=44.0, inner_width=VIEWPORT_MOBILE["width"])
            body_text = page.evaluate("() => document.body.innerText")
            sc_hits = scan_text_for_sc(body_text)
            assert not sc_hits, f"Simplified Chinese in rendered mobile game screen: {sc_hits}"

            # E1 CSS check
            styles = page.evaluate(
                """() => {
                    const cs = getComputedStyle(document.querySelector('[data-testid="board-canvas"]'));
                    return { touchAction: cs.touchAction, userSelect: cs.userSelect, webkitUserSelect: cs.webkitUserSelect };
                }"""
            )
            assert styles["touchAction"] == "none", f"Expected touch-action: none, got {styles}"
            assert styles["userSelect"] == "none" or styles["webkitUserSelect"] == "none", f"Expected user-select: none, got {styles}"

            shot = save_screenshot(page, out_dir, "game_15x15_390x844.png")
            return f"Mobile 15x15 game fits 100dvh (canvas {bb['width']:.0f}px, {len(buttons)} buttons >=44px)", {"overflow": ov, "rects": rects, "styles": styles}, [shot]
        finally:
            ctx.close()

    results.append(run_check("T1_D1_D2_D3_E1_game_mobile", ["D1", "D2", "D3", "E1"], "P0", "tier1", "Mobile 390x844 15x15 100dvh fit & canvas CSS", check_game_mobile_15x15))

    def check_game_tablet_15x15() -> tuple[str, dict[str, Any], list[str]]:
        ctx = create_touch_context(browser, VIEWPORT_TABLET)
        page = ctx.new_page()
        errors.attach(page)
        try:
            open_clean_app(page, base_url)
            start_game(page, difficulty="advanced", side="black", rule="freestyle")
            ov = check_no_horizontal_overflow(page)
            rects = assert_rects_inside_viewport(page, ["game-topbar", "status-bar", "board-canvas", "action-bar"])
            assert_no_pairwise_overlap(rects)
            bb = rects["board-canvas"]
            assert abs(bb["width"] - bb["height"]) <= 2.0, f"Canvas not square: {bb}"
            buttons = assert_buttons_accessible(page, min_height=44.0, inner_width=VIEWPORT_TABLET["width"])
            shot = save_screenshot(page, out_dir, "game_15x15_768x1024.png")
            return f"Tablet 15x15 game fits 100dvh (canvas {bb['width']:.0f}px, {len(buttons)} buttons >=44px)", {"overflow": ov, "rects": rects}, [shot]
        finally:
            ctx.close()

    results.append(run_check("T1_D1_D2_D3_game_tablet", ["D1", "D2", "D3"], "P0", "tier1", "Tablet 768x1024 15x15 100dvh fit", check_game_tablet_15x15))

    # --- E2 quick tap, C6 response envelope, F1 last-move marker, D4 visual canvas ---
    def check_e2_c6_f1_d4() -> list[CheckResult]:
        sub: list[CheckResult] = []
        ctx = create_touch_context(browser, VIEWPORT_MOBILE)
        page = ctx.new_page()
        errors.attach(page)
        try:
            open_clean_app(page, base_url)
            start_game(page, difficulty="beginner", side="black", rule="freestyle")
            before_patch = sample_canvas_cell_bytes(page, 11, 5, 5)
            empty_corner = sample_canvas_cell_rgb(page, 11, 0, 0, radius_frac=0.35)

            # E2: quick tap (40ms, 0px drag) at center (5, 5)
            touch_tap_cell(page, 11, 5, 5, hold_ms=40)
            assert not page.get_by_test_id("touch-loupe").is_visible(), "Loupe should NOT appear on quick tap"
            mc, elapsed_ms, saw_thinking = wait_for_ai_turn_done(page, expected_min_moves=2, timeout_ms=15000)
            assert mc >= 2, f"Expected >=2 moves after tap + AI reply, got {mc}"
            after_patch = sample_canvas_cell_bytes(page, 11, 5, 5)
            diff = mean_abs_pixel_diff(before_patch, after_patch)
            assert diff > 15.0, f"Canvas did not visually update after tapping (5,5) (diff={diff:.1f})"
            shot_11 = save_screenshot(page, out_dir, "game_11x11_390x844.png")

            sub.append(CheckResult("T1_E2_quick_tap", ["E2"], "P0", "tier1", "Quick tap places stone directly without loupe", "PASS", f"Placed at (5,5), canvas diff={diff:.1f}", {"diff": diff, "moves": mc}, [shot_11]))

            # C6 (P1): response envelope ~300ms–3000ms (allow 250ms lower floor for clock granularity)
            if 250 <= elapsed_ms <= 3000:
                sub.append(CheckResult("T1_C6_ai_latency", ["C6"], "P1", "tier1", "AI response envelope 300ms–3s", "PASS", f"beginner replied in {elapsed_ms}ms (sawThinking={saw_thinking})", {"elapsedMs": elapsed_ms, "sawThinking": saw_thinking}))
            else:
                sub.append(CheckResult("T1_C6_ai_latency", ["C6"], "P1", "tier1", "AI response envelope 300ms–3s", "FAIL", f"beginner reply {elapsed_ms}ms outside [250, 3000]ms (sawThinking={saw_thinking})", {"elapsedMs": elapsed_ms, "sawThinking": saw_thinking}))

            # D4 (P1): kaya wood warmth, dark black stone, bright white stone, red last-move marker
            active = get_active_game(page)
            assert active and len(active["moves"]) >= 2, "Expected >=2 moves in storage"
            m2 = active["moves"][1]
            black_rgb = sample_canvas_cell_rgb(page, 11, 5, 5, radius_frac=0.45)
            white_rgb = sample_canvas_cell_rgb(page, 11, m2["row"], m2["col"], radius_frac=0.7)
            wood_ok = empty_corner["r"] > empty_corner["g"] > empty_corner["b"] and empty_corner["lum"] > 90
            contrast_ok = black_rgb["minLum"] < 80 and white_rgb["maxLum"] > 200 and white_rgb["redPixels"] > 0
            sub.append(CheckResult(
                "T1_D4_visual_canvas",
                ["D4"],
                "P1",
                "tier1",
                "Kaya wood tone, 3D stone contrast & red last-move marker",
                "PASS" if (wood_ok and contrast_ok) else "FAIL",
                f"wood_ok={wood_ok}, contrast_ok={contrast_ok}",
                {"woodCorner": empty_corner, "black": black_rgb, "white": white_rgb},
                [shot_11],
            ))

            # F1: play turn 2 and verify last-move marker shifts to latest AI stone
            m2_before = sample_canvas_cell_bytes(page, 11, m2["row"], m2["col"], radius_frac=0.65)
            black_set, white_set = get_board_sets_from_storage(page)
            target = next((r, c) for r in (4, 5, 6) for c in (4, 5, 6) if (r, c) not in black_set and (r, c) not in white_set)
            touch_tap_cell(page, 11, target[0], target[1], hold_ms=40)
            mc2, _, _ = wait_for_ai_turn_done(page, expected_min_moves=4, timeout_ms=15000)
            assert mc2 >= 4, f"Expected >=4 moves on turn 2, got {mc2}"
            active2 = get_active_game(page)
            assert active2 and len(active2["moves"]) >= 4
            m4 = active2["moves"][3]
            m2_after = sample_canvas_cell_bytes(page, 11, m2["row"], m2["col"], radius_frac=0.65)
            m4_rgb = sample_canvas_cell_rgb(page, 11, m4["row"], m4["col"], radius_frac=0.75)
            shift_diff = mean_abs_pixel_diff(m2_before, m2_after)
            assert m4_rgb["redPixels"] > 0, f"Expected red last-move marker on move 4 {m4}, got {m4_rgb}"
            assert shift_diff > 1.5, f"Previous last-move marker did not change when move 4 played (diff={shift_diff:.2f})"
            sub.append(CheckResult("T1_F1_black_first_last_move", ["F1"], "P0", "tier1", "Black-first flow & last-move marker tracking", "PASS", f"Move 4 at ({m4['row']},{m4['col']}) has red marker; old marker diff={shift_diff:.1f}", {"m2": m2, "m4": m4, "shiftDiff": shift_diff}))
            return sub
        except Exception as exc:  # noqa: BLE001
            sub.append(CheckResult("T1_E2_C6_F1_D4", ["E2", "C6", "F1", "D4"], "P0", "tier1", "Core Black-first gameplay checks", "FAIL", f"{type(exc).__name__}: {exc}"))
            return sub
        finally:
            ctx.close()

    results.extend(check_e2_c6_f1_d4())

    # --- F2: White-second tengen opening + undo disabled before first White move ---
    def check_f2_white_second() -> tuple[str, dict[str, Any], list[str]]:
        ctx = create_touch_context(browser, VIEWPORT_MOBILE)
        page = ctx.new_page()
        errors.attach(page)
        try:
            open_clean_app(page, base_url)
            start_game(page, difficulty="beginner", side="white", rule="freestyle")
            mc, _, _ = wait_for_ai_turn_done(page, expected_min_moves=1, timeout_ms=15000)
            assert mc == 1, f"Expected AI opening move count 1, got {mc}"
            active = get_active_game(page)
            assert active is not None and len(active["moves"]) == 1
            first = active["moves"][0]
            assert (first["row"], first["col"]) == (5, 5) and first["color"] == "black", f"Expected tengen Black (5,5), got {first}"
            assert page.get_by_test_id("btn-undo").is_disabled(), "Undo MUST be disabled before White places first move"

            # White plays neighbor (5, 6); AI replies; undo should become enabled
            touch_tap_cell(page, 11, 5, 6, hold_ms=40)
            wait_for_ai_turn_done(page, expected_min_moves=3, timeout_ms=15000)
            assert not page.get_by_test_id("btn-undo").is_disabled(), "Undo should be enabled after White placed a move"
            return "White-second tengen (5,5) & undo disabled/enabled transition verified", {"first": first}, []
        finally:
            ctx.close()

    results.append(run_check("T1_F2_white_second_tengen", ["F2"], "P0", "tier1", "White-second AI opens at tengen; Undo disabled before White move", check_f2_white_second))

    # --- F4: Hint basic highlight & clear on move ---
    def check_f4_hint() -> tuple[str, dict[str, Any], list[str]]:
        ctx = create_touch_context(browser, VIEWPORT_MOBILE)
        page = ctx.new_page()
        errors.attach(page)
        try:
            open_clean_app(page, base_url)
            start_game(page, difficulty="beginner", side="black", rule="freestyle")
            touch_tap_cell(page, 11, 5, 5, hold_ms=40)
            wait_for_ai_turn_done(page, expected_min_moves=2, timeout_ms=15000)

            before_url = _canvas_data_url(page)
            page.get_by_test_id("btn-hint").click()
            changed = False
            for _ in range(40):
                page.wait_for_timeout(100)
                if _canvas_data_url(page) != before_url:
                    changed = True
                    break
            assert changed, "Hint highlight did not update board canvas within 4s"

            # Undo back? Here verify move clears hint (check jade pixel presence drops)
            jade_with_hint = page.evaluate(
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
            assert jade_with_hint > 10, f"Expected visible jade hint ring pixels, got {jade_with_hint}"

            black_set, white_set = get_board_sets_from_storage(page)
            target = next((r, c) for r in (4, 5, 6) for c in (4, 5, 6) if (r, c) not in black_set and (r, c) not in white_set)
            touch_tap_cell(page, 11, target[0], target[1], hold_ms=40)
            wait_for_ai_turn_done(page, expected_min_moves=4, timeout_ms=15000)
            jade_after_move = page.evaluate(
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
            assert jade_after_move == 0, f"Hint pixels remained after placing a move: {jade_after_move}"
            return f"Hint rendered ({jade_with_hint} jade px) and cleared on move ({jade_after_move})", {"jadeWithHint": jade_with_hint, "jadeAfterMove": jade_after_move}, []
        finally:
            ctx.close()

    results.append(run_check("T1_F4_hint_basic", ["F4"], "P0", "tier1", "AI Hint highlight renders & auto-clears after move", check_f4_hint))

    # --- F5: Move numbers toggle ---
    def check_f5_move_numbers() -> tuple[str, dict[str, Any], list[str]]:
        ctx = create_touch_context(browser, VIEWPORT_MOBILE)
        page = ctx.new_page()
        errors.attach(page)
        try:
            open_clean_app(page, base_url)
            start_game(page, difficulty="beginner", side="black", rule="freestyle")
            touch_tap_cell(page, 11, 5, 5, hold_ms=40)
            wait_for_ai_turn_done(page, expected_min_moves=2, timeout_ms=15000)

            btn = page.get_by_test_id("btn-numbers")
            label_off = btn.inner_text().strip()
            patch_off = sample_canvas_cell_bytes(page, 11, 5, 5, radius_frac=0.65)
            btn.click()
            page.wait_for_timeout(120)
            label_on = btn.inner_text().strip()
            patch_on = sample_canvas_cell_bytes(page, 11, 5, 5, radius_frac=0.65)
            diff_on = mean_abs_pixel_diff(patch_off, patch_on)
            assert diff_on > 3.0, f"Expected move number drawn inside stone (diff={diff_on:.2f})"
            assert label_on != label_off, f"Expected btn-numbers text toggle, stayed {label_on!r}"
            prefs_on = get_prefs(page)
            assert prefs_on and prefs_on.get("showMoveNumbers") is True, f"Expected showMoveNumbers=true persisted, got {prefs_on}"

            btn.click()
            page.wait_for_timeout(120)
            patch_off2 = sample_canvas_cell_bytes(page, 11, 5, 5, radius_frac=0.65)
            diff_revert = mean_abs_pixel_diff(patch_off, patch_off2)
            assert diff_revert < 3.0, f"Canvas did not revert after hiding move numbers (diff={diff_revert:.2f})"
            prefs_off = get_prefs(page)
            assert prefs_off and prefs_off.get("showMoveNumbers") is False, f"Expected showMoveNumbers=false persisted, got {prefs_off}"
            return f"Move numbers toggle verified ({label_off!r} -> {label_on!r}, diff={diff_on:.1f})", {"diffOn": diff_on, "diffRevert": diff_revert}, []
        finally:
            ctx.close()

    results.append(run_check("T1_F5_move_numbers_toggle", ["F5"], "P0", "tier1", "Move-number toggle renders digits & persists", check_f5_move_numbers))

    # --- G1: Autosave >=4 moves & resume across reload ---
    def check_g1_autosave_resume() -> tuple[str, dict[str, Any], list[str]]:
        ctx = create_touch_context(browser, VIEWPORT_MOBILE)
        page = ctx.new_page()
        errors.attach(page)
        try:
            open_clean_app(page, base_url)
            start_game(page, difficulty="beginner", side="black", rule="freestyle")
            touch_tap_cell(page, 11, 5, 5, hold_ms=40)
            wait_for_ai_turn_done(page, expected_min_moves=2, timeout_ms=15000)
            black_set, white_set = get_board_sets_from_storage(page)
            target = next((r, c) for r in (4, 5, 6) for c in (4, 5, 6) if (r, c) not in black_set and (r, c) not in white_set)
            touch_tap_cell(page, 11, target[0], target[1], hold_ms=40)
            wait_for_ai_turn_done(page, expected_min_moves=4, timeout_ms=15000)
            saved_before = get_active_game(page)
            assert saved_before and len(saved_before["moves"]) >= 4, f"Expected >=4 saved moves, got {saved_before}"

            page.reload(wait_until="networkidle")
            card = page.get_by_test_id("continue-game-card")
            card.wait_for(state="visible", timeout=10000)
            card_text = card.inner_text()
            assert "11×11" in card_text or "11x11" in card_text.lower(), f"Continue card missing board size: {card_text!r}"
            assert str(len(saved_before["moves"])) in card_text, f"Continue card missing move count: {card_text!r}"

            page.get_by_test_id("btn-continue").click()
            page.get_by_test_id("game-screen").wait_for(state="visible", timeout=10000)
            assert get_move_count_ui(page) == len(saved_before["moves"]), f"Move count mismatch after resume: {get_status_text(page)}"
            saved_after = get_active_game(page)
            assert saved_after and saved_after["moves"] == saved_before["moves"], "Restored moves differ from pre-reload moves"
            return f"Resumed exact {len(saved_before['moves'])}-move game after reload", {"movesCount": len(saved_before["moves"])}, []
        finally:
            ctx.close()

    results.append(run_check("T1_G1_autosave_resume", ["G1"], "P0", "tier1", "Auto-save >=4 moves & resume card restores exact game", check_g1_autosave_resume))

    # --- G3: Mute persistence & full Tier 1 error audit ---
    def check_g3_mute_and_logs() -> tuple[str, dict[str, Any], list[str]]:
        ctx = create_touch_context(browser, VIEWPORT_MOBILE)
        page = ctx.new_page()
        errors.attach(page)
        try:
            open_clean_app(page, base_url)
            mute_btn = page.get_by_test_id("btn-mute")
            mute_btn.click()
            page.wait_for_timeout(100)
            assert "已靜音" in mute_btn.inner_text(), f"Expected muted label '已靜音', got {mute_btn.inner_text()!r}"
            prefs1 = get_prefs(page)
            assert prefs1 and prefs1.get("muted") is True, f"Expected muted=true in prefs, got {prefs1}"

            page.reload(wait_until="networkidle")
            mute_btn = page.get_by_test_id("btn-mute")
            mute_btn.wait_for(state="visible", timeout=10000)
            assert "已靜音" in mute_btn.inner_text(), f"Muted label did not persist across reload: {mute_btn.inner_text()!r}"

            mute_btn.click()
            page.wait_for_timeout(100)
            prefs2 = get_prefs(page)
            assert prefs2 and prefs2.get("muted") is False, f"Expected muted=false after unmuting, got {prefs2}"

            errors.assert_clean(session_mark, "Tier 1 full session")
            return "Mute persisted across reload; 0 console/page/Web Audio/HTTP errors in Tier 1", {}, []
        finally:
            ctx.close()

    results.append(run_check("T1_G3_mute_and_logs", ["G3"], "P1", "tier1", "Mute persistence & zero runtime errors (Tier 1)", check_g3_mute_and_logs))

    return results
