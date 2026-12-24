"""Shared helpers for Gomoku Python Playwright E2E tests.

Provides:
- Ephemeral threaded static HTTP server with subpath mounting (--base-path /Gomoku/)
  and strict 404 responses for missing assets/workers.
- Playwright Chromium touch-context setup & strict console/page/Web Audio/HTTP error collector.
- Exact board geometry math aligned with PROJECT.md & Canvas pixel inspection helpers.
- Synthetic touch PointerEvent helpers supporting configurable hold duration & drag paths.
- Read-only localStorage inspection & adaptive test-driver planners for Renju F6 and win games.
"""

from __future__ import annotations

import functools
import http.server
import json
import math
import mimetypes
import posixpath
import re
import socketserver
import threading
import time
import urllib.parse
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Callable

from playwright.sync_api import Browser, BrowserContext, Page, Playwright

# Frozen canonical viewports (PROJECT.md § D1/D2)
VIEWPORT_MOBILE = {"width": 390, "height": 844}
VIEWPORT_TABLET = {"width": 768, "height": 1024}
VIEWPORT_SMALL = {"width": 360, "height": 640}

# Frozen localStorage keys (PROJECT.md § Interface Contracts)
STORAGE_ACTIVE_GAME = "gomoku:v1:active-game"
STORAGE_STATS = "gomoku:v1:stats"
STORAGE_PREFS = "gomoku:v1:prefs"

# Frozen board size mapping (ORIGINAL_REQUEST.md § C1)
DIFFICULTY_BOARD_SIZE = {
    "beginner": 11,
    "easy": 11,
    "advanced": 15,
    "master": 15,
}

# Explicit MIME types so ES modules / workers load cleanly on all Linux installs
MIME_OVERRIDES = {
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".htm": "text/html; charset=utf-8",
    ".svg": "image/svg+xml",
    ".json": "application/json; charset=utf-8",
    ".wasm": "application/wasm",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".ico": "image/x-icon",
    ".map": "application/json; charset=utf-8",
}

WEBAUDIO_ERROR_RE = re.compile(
    r"(audiocontext|webaudio|web\s+audio|decodeaudiodata|autoplay.*audio|"
    r"audio.*(?:fail|error|not\s+allowed)|notallowederror)",
    re.IGNORECASE,
)

MOVE_COUNT_RE = re.compile(r"第\s*(\d+)\s*手")
DIRECTIONS: tuple[tuple[int, int], ...] = ((0, 1), (1, 0), (1, 1), (1, -1))


@dataclass
class CheckResult:
    id: str
    acceptance_ids: list[str]
    priority: str  # "P0" | "P1"
    tier: str
    title: str
    status: str  # "PASS" | "FAIL" | "SKIP"
    message: str = ""
    details: dict[str, Any] = field(default_factory=dict)
    screenshots: list[str] = field(default_factory=list)
    duration_ms: int = 0

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def run_check(
    check_id: str,
    acceptance_ids: list[str],
    priority: str,
    tier: str,
    title: str,
    fn: Callable[[], tuple[str, dict[str, Any], list[str]] | str | None],
) -> CheckResult:
    """Execute one check function and capture structured pass/fail result."""
    t0 = time.monotonic()
    try:
        ret = fn()
        elapsed = int((time.monotonic() - t0) * 1000)
        if ret is None:
            return CheckResult(check_id, acceptance_ids, priority, tier, title, "PASS", "OK", {}, [], elapsed)
        if isinstance(ret, str):
            return CheckResult(check_id, acceptance_ids, priority, tier, title, "PASS", ret, {}, [], elapsed)
        msg, details, shots = ret
        return CheckResult(check_id, acceptance_ids, priority, tier, title, "PASS", msg, details, shots, elapsed)
    except AssertionError as exc:
        elapsed = int((time.monotonic() - t0) * 1000)
        return CheckResult(
            check_id,
            acceptance_ids,
            priority,
            tier,
            title,
            "FAIL",
            str(exc) or "Assertion failed",
            {"errorType": "AssertionError"},
            [],
            elapsed,
        )
    except Exception as exc:  # noqa: BLE001 — test runner records unexpected errors per check
        elapsed = int((time.monotonic() - t0) * 1000)
        return CheckResult(
            check_id,
            acceptance_ids,
            priority,
            tier,
            title,
            "FAIL",
            f"{type(exc).__name__}: {exc}",
            {"errorType": type(exc).__name__},
            [],
            elapsed,
        )


def normalize_base_path(base_path: str) -> str:
    bp = (base_path or "/").strip()
    if not bp.startswith("/"):
        bp = "/" + bp
    if not bp.endswith("/"):
        bp = bp + "/"
    return bp


class _SubpathStaticHandler(http.server.BaseHTTPRequestHandler):
    def __init__(self, *args: Any, dist_dir: Path, base_path: str, **kwargs: Any) -> None:
        self._dist_dir = dist_dir.resolve()
        self._base_path = normalize_base_path(base_path)
        super().__init__(*args, **kwargs)

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        return  # Keep E2E runner stdout clean

    def _send_bytes(self, status: int, content_type: str, body: bytes, head_only: bool = False) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if not head_only:
            self.wfile.write(body)

    def _handle(self, head_only: bool = False) -> None:
        parsed = urllib.parse.urlsplit(self.path)
        req_path = urllib.parse.unquote(parsed.path)

        if self._base_path != "/" and req_path == "/":
            self.send_response(302)
            self.send_header("Location", self._base_path)
            self.end_headers()
            return
        if self._base_path != "/" and req_path == self._base_path.rstrip("/"):
            self.send_response(301)
            self.send_header("Location", self._base_path)
            self.end_headers()
            return

        if not req_path.startswith(self._base_path):
            self._send_bytes(404, "text/plain; charset=utf-8", b"Not Found (outside base path)", head_only)
            return

        rel_raw = req_path[len(self._base_path):]
        rel_norm = posixpath.normpath("/" + rel_raw).lstrip("/")
        if rel_raw.endswith("/") or rel_raw == "":
            rel_norm = posixpath.join(rel_norm, "index.html") if rel_norm else "index.html"

        target = (self._dist_dir / rel_norm).resolve()
        try:
            target.relative_to(self._dist_dir)
        except ValueError:
            self._send_bytes(403, "text/plain; charset=utf-8", b"Forbidden", head_only)
            return

        if target.is_dir():
            target = (target / "index.html").resolve()
        if not target.is_file():
            # Strict 404 — NEVER fall back to index.html, so missing JS/Worker/CSS are caught!
            self._send_bytes(404, "text/plain; charset=utf-8", b"Not Found", head_only)
            return

        suffix = target.suffix.lower()
        ctype = MIME_OVERRIDES.get(suffix) or mimetypes.guess_type(str(target))[0] or "application/octet-stream"
        data = target.read_bytes()
        self._send_bytes(200, ctype, data, head_only)

    def do_GET(self) -> None:  # noqa: N802
        self._handle(head_only=False)

    def do_HEAD(self) -> None:  # noqa: N802
        self._handle(head_only=True)


class _ReusableThreadingHTTPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


class StaticDistServer:
    """Ephemeral localhost static server serving a build dir under a subpath."""

    def __init__(self, dist_dir: str | Path, base_path: str = "/Gomoku/") -> None:
        self.dist_dir = Path(dist_dir).resolve()
        self.base_path = normalize_base_path(base_path)
        self._server: _ReusableThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None

    @property
    def url(self) -> str:
        if not self._server:
            raise RuntimeError("StaticDistServer is not running")
        host, port = self._server.server_address[:2]
        return f"http://{host}:{port}{self.base_path}"

    def start(self) -> str:
        if not self.dist_dir.is_dir():
            raise FileNotFoundError(f"dist directory does not exist: {self.dist_dir}")
        handler = functools.partial(_SubpathStaticHandler, dist_dir=self.dist_dir, base_path=self.base_path)
        self._server = _ReusableThreadingHTTPServer(("127.0.0.1", 0), handler)
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()
        return self.url

    def stop(self) -> None:
        if self._server is not None:
            self._server.shutdown()
            self._server.server_close()
            self._server = None
        if self._thread is not None:
            self._thread.join(timeout=2.0)
            self._thread = None

    def __enter__(self) -> "StaticDistServer":
        self.start()
        return self

    def __exit__(self, *_: Any) -> None:
        self.stop()


class ErrorCollector:
    """Captures console.error, pageerror, Web Audio warnings/errors, and HTTP >= 400."""

    def __init__(self) -> None:
        self.console_errors: list[str] = []
        self.page_errors: list[str] = []
        self.webaudio_errors: list[str] = []
        self.http_errors: list[dict[str, Any]] = []
        self.request_failures: list[dict[str, Any]] = []
        self.all_responses: list[dict[str, Any]] = []

    def attach(self, page: Page) -> None:
        page.on("console", self._on_console)
        page.on("pageerror", self._on_pageerror)
        page.on("response", self._on_response)
        page.on("requestfailed", self._on_request_failed)

    def _on_console(self, msg: Any) -> None:
        mtype = msg.type
        text = msg.text
        if mtype == "error":
            self.console_errors.append(text)
        if mtype in ("error", "warning") and WEBAUDIO_ERROR_RE.search(text):
            self.webaudio_errors.append(f"[{mtype}] {text}")

    def _on_pageerror(self, err: Any) -> None:
        text = str(err)
        self.page_errors.append(text)
        if WEBAUDIO_ERROR_RE.search(text):
            self.webaudio_errors.append(f"[pageerror] {text}")

    def _on_response(self, resp: Any) -> None:
        entry = {"url": resp.url, "status": resp.status, "resourceType": resp.request.resource_type}
        self.all_responses.append(entry)
        if resp.status >= 400:
            self.http_errors.append(entry)

    def _on_request_failed(self, req: Any) -> None:
        failure = req.failure
        # Ignore intentional aborts on navigation reload
        if failure and "ERR_ABORTED" in str(failure):
            return
        self.request_failures.append({"url": req.url, "failure": str(failure), "resourceType": req.resource_type})

    def marks(self) -> dict[str, int]:
        return {
            "console_errors": len(self.console_errors),
            "page_errors": len(self.page_errors),
            "webaudio_errors": len(self.webaudio_errors),
            "http_errors": len(self.http_errors),
            "request_failures": len(self.request_failures),
        }

    def delta(self, mark: dict[str, int]) -> dict[str, list[Any]]:
        return {
            "console_errors": self.console_errors[mark["console_errors"]:],
            "page_errors": self.page_errors[mark["page_errors"]:],
            "webaudio_errors": self.webaudio_errors[mark["webaudio_errors"]:],
            "http_errors": self.http_errors[mark["http_errors"]:],
            "request_failures": self.request_failures[mark["request_failures"]:],
        }

    def total_issues(self) -> int:
        return (
            len(self.console_errors)
            + len(self.page_errors)
            + len(self.webaudio_errors)
            + len(self.http_errors)
            + len(self.request_failures)
        )

    def summary(self) -> dict[str, Any]:
        return {
            "consoleErrors": list(self.console_errors),
            "pageErrors": list(self.page_errors),
            "webaudioErrors": list(self.webaudio_errors),
            "httpErrors": list(self.http_errors),
            "requestFailures": list(self.request_failures),
        }

    def assert_clean(self, mark: dict[str, int] | None = None, context_label: str = "") -> None:
        issues = self.delta(mark) if mark is not None else {
            "console_errors": self.console_errors,
            "page_errors": self.page_errors,
            "webaudio_errors": self.webaudio_errors,
            "http_errors": self.http_errors,
            "request_failures": self.request_failures,
        }
        non_empty = {k: v for k, v in issues.items() if v}
        assert not non_empty, f"Runtime errors detected{' (' + context_label + ')' if context_label else ''}: {non_empty}"


def launch_browser(playwright: Playwright) -> Browser:
    return playwright.chromium.launch(headless=True)


def create_touch_context(
    browser: Browser,
    viewport: dict[str, int] | None = None,
    device_scale_factor: int = 2,
) -> BrowserContext:
    vp = viewport or VIEWPORT_MOBILE
    return browser.new_context(
        viewport=vp,
        has_touch=True,
        is_mobile=vp["width"] <= 500,
        device_scale_factor=device_scale_factor,
        locale="zh-TW",
    )


def open_clean_app(page: Page, url: str) -> None:
    """Navigate to url, wipe localStorage/sessionStorage cleanly, and reload."""
    page.goto(url, wait_until="networkidle")
    page.evaluate("() => { try { localStorage.clear(); sessionStorage.clear(); } catch (e) {} }")
    page.reload(wait_until="networkidle")
    page.get_by_test_id("btn-start").wait_for(state="visible", timeout=10000)


def save_screenshot(page: Page, out_dir: Path, filename: str) -> str:
    shots_dir = out_dir / "screenshots"
    shots_dir.mkdir(parents=True, exist_ok=True)
    path = shots_dir / filename
    page.screenshot(path=str(path), full_page=False)
    return str(path)


# ---------------------------------------------------------------------------
# Board geometry (matches PROJECT.md / survey_3/handoff.md §2.2 exactly)
# ---------------------------------------------------------------------------

def compute_board_metrics(board_px: float, board_size: int) -> dict[str, float]:
    pad_min = 22 if board_size == 11 else 20
    pad_ratio = 0.075 if board_size == 11 else 0.062
    padding = max(pad_min, math.floor(board_px * pad_ratio + 0.5))
    cell_size = (board_px - 2 * padding) / (board_size - 1)
    stone_radius = cell_size * 0.455
    return {
        "board_px": float(board_px),
        "board_size": float(board_size),
        "padding": float(padding),
        "cell_size": float(cell_size),
        "stone_radius": float(stone_radius),
    }


def get_board_bbox(page: Page) -> dict[str, float]:
    bbox = page.get_by_test_id("board-canvas").bounding_box()
    assert bbox is not None, "board-canvas bounding_box() returned None"
    return bbox


def cell_to_page_point(page: Page, board_size: int, row: int, col: int) -> tuple[float, float]:
    bbox = get_board_bbox(page)
    metrics = compute_board_metrics(bbox["width"], board_size)
    x = bbox["x"] + metrics["padding"] + col * metrics["cell_size"]
    y = bbox["y"] + metrics["padding"] + row * metrics["cell_size"]
    return x, y


def cell_to_local_point(board_px: float, board_size: int, row: int, col: int) -> tuple[float, float]:
    metrics = compute_board_metrics(board_px, board_size)
    lx = metrics["padding"] + col * metrics["cell_size"]
    ly = metrics["padding"] + row * metrics["cell_size"]
    return lx, ly


def sample_canvas_cell_rgb(
    page: Page,
    board_size: int,
    row: int,
    col: int,
    radius_frac: float = 0.25,
) -> dict[str, float]:
    """Read mean/min/max RGB and red-ness in a small patch centered at (row, col)."""
    return page.evaluate(
        """({ boardSize, row, col, radiusFrac }) => {
            const canvas = document.querySelector('[data-testid="board-canvas"]');
            if (!canvas) throw new Error('board-canvas not found');
            const rect = canvas.getBoundingClientRect();
            const padMin = boardSize === 11 ? 22 : 20;
            const padRatio = boardSize === 11 ? 0.075 : 0.062;
            const padding = Math.max(padMin, Math.round(rect.width * padRatio));
            const cellSize = (rect.width - 2 * padding) / (boardSize - 1);
            const scaleX = canvas.width / rect.width;
            const scaleY = canvas.height / rect.height;
            const cx = Math.round((padding + col * cellSize) * scaleX);
            const cy = Math.round((padding + row * cellSize) * scaleY);
            const r = Math.max(2, Math.round(cellSize * 0.455 * radiusFrac * scaleX));
            const x0 = Math.max(0, cx - r);
            const y0 = Math.max(0, cy - r);
            const x1 = Math.min(canvas.width - 1, cx + r);
            const y1 = Math.min(canvas.height - 1, cy + r);
            const ctx = canvas.getContext('2d');
            const data = ctx.getImageData(x0, y0, x1 - x0 + 1, y1 - y0 + 1).data;
            let sr = 0, sg = 0, sb = 0, n = 0, redPixels = 0;
            let minLum = 255, maxLum = 0;
            for (let i = 0; i < data.length; i += 4) {
                const rr = data[i], gg = data[i + 1], bb = data[i + 2];
                const lum = 0.2126 * rr + 0.7152 * gg + 0.0722 * bb;
                sr += rr; sg += gg; sb += bb;
                if (lum < minLum) minLum = lum;
                if (lum > maxLum) maxLum = lum;
                if (rr > 170 && gg < 105 && bb < 105 && (rr - gg) > 70) redPixels++;
                n++;
            }
            return {
                r: sr / n, g: sg / n, b: sb / n,
                lum: (0.2126 * sr + 0.7152 * sg + 0.0722 * sb) / n,
                minLum, maxLum, redPixels, count: n,
            };
        }""",
        {"boardSize": board_size, "row": row, "col": col, "radiusFrac": radius_frac},
    )


def sample_canvas_cell_bytes(page: Page, board_size: int, row: int, col: int, radius_frac: float = 0.85) -> list[int]:
    """Read raw RGBA patch around (row, col) to detect fine pixel deltas (markers, numbers, hints)."""
    return page.evaluate(
        """({ boardSize, row, col, radiusFrac }) => {
            const canvas = document.querySelector('[data-testid="board-canvas"]');
            const rect = canvas.getBoundingClientRect();
            const padMin = boardSize === 11 ? 22 : 20;
            const padRatio = boardSize === 11 ? 0.075 : 0.062;
            const padding = Math.max(padMin, Math.round(rect.width * padRatio));
            const cellSize = (rect.width - 2 * padding) / (boardSize - 1);
            const scaleX = canvas.width / rect.width;
            const scaleY = canvas.height / rect.height;
            const cx = Math.round((padding + col * cellSize) * scaleX);
            const cy = Math.round((padding + row * cellSize) * scaleY);
            const r = Math.max(4, Math.round(cellSize * 0.455 * radiusFrac * scaleX));
            const x0 = Math.max(0, cx - r);
            const y0 = Math.max(0, cy - r);
            const x1 = Math.min(canvas.width - 1, cx + r);
            const y1 = Math.min(canvas.height - 1, cy + r);
            const ctx = canvas.getContext('2d');
            return Array.from(ctx.getImageData(x0, y0, x1 - x0 + 1, y1 - y0 + 1).data);
        }""",
        {"boardSize": board_size, "row": row, "col": col, "radiusFrac": radius_frac},
    )


def mean_abs_pixel_diff(a: list[int], b: list[int]) -> float:
    n = min(len(a), len(b))
    if n == 0:
        return 0.0
    total = 0
    for i in range(0, n, 4):
        total += abs(a[i] - b[i]) + abs(a[i + 1] - b[i + 1]) + abs(a[i + 2] - b[i + 2])
    return total / (3 * (n // 4))


# ---------------------------------------------------------------------------
# Synthetic touch PointerEvent helpers (supports hold & drag for E2–E5)
# ---------------------------------------------------------------------------

def dispatch_touch_pointer(
    page: Page,
    event_type: str,
    x: float,
    y: float,
    pointer_id: int = 1,
) -> None:
    """Dispatch a synthetic touch PointerEvent directly onto board-canvas."""
    page.evaluate(
        """({ eventType, x, y, pointerId }) => {
            const target = document.querySelector('[data-testid="board-canvas"]');
            if (!target) throw new Error('board-canvas not found');
            const buttons = (eventType === 'pointerup' || eventType === 'pointercancel') ? 0 : 1;
            const pressure = buttons ? 0.5 : 0;
            const ev = new PointerEvent(eventType, {
                bubbles: true,
                cancelable: true,
                composed: true,
                pointerId,
                pointerType: 'touch',
                isPrimary: true,
                clientX: x,
                clientY: y,
                screenX: x,
                screenY: y,
                button: eventType === 'pointermove' ? -1 : 0,
                buttons,
                pressure,
                width: 24,
                height: 24,
            });
            target.dispatchEvent(ev);
        }""",
        {"eventType": event_type, "x": float(x), "y": float(y), "pointerId": pointer_id},
    )


def touch_tap_xy(page: Page, x: float, y: float, hold_ms: int = 40) -> None:
    dispatch_touch_pointer(page, "pointerdown", x, y)
    if hold_ms > 0:
        page.wait_for_timeout(hold_ms)
    dispatch_touch_pointer(page, "pointerup", x, y)


def touch_tap_cell(page: Page, board_size: int, row: int, col: int, hold_ms: int = 40) -> tuple[float, float]:
    x, y = cell_to_page_point(page, board_size, row, col)
    touch_tap_xy(page, x, y, hold_ms=hold_ms)
    return x, y


def touch_hold_and_drag(
    page: Page,
    start_x: float,
    start_y: float,
    waypoints: list[tuple[float, float]] | None = None,
    hold_before_drag_ms: int = 0,
    step_delay_ms: int = 25,
    hold_before_release_ms: int = 40,
    release: bool = True,
) -> None:
    dispatch_touch_pointer(page, "pointerdown", start_x, start_y)
    if hold_before_drag_ms > 0:
        page.wait_for_timeout(hold_before_drag_ms)
    for wx, wy in waypoints or []:
        dispatch_touch_pointer(page, "pointermove", wx, wy)
        if step_delay_ms > 0:
            page.wait_for_timeout(step_delay_ms)
    if release:
        if hold_before_release_ms > 0:
            page.wait_for_timeout(hold_before_release_ms)
        last_x, last_y = (waypoints[-1] if waypoints else (start_x, start_y))
        dispatch_touch_pointer(page, "pointerup", last_x, last_y)


# ---------------------------------------------------------------------------
# UI navigation & state helpers
# ---------------------------------------------------------------------------

def start_game(
    page: Page,
    difficulty: str = "beginner",
    side: str = "black",
    rule: str = "freestyle",
) -> None:
    """From menu, select options and launch game screen."""
    page.get_by_test_id(f"difficulty-{difficulty}").click()
    page.get_by_test_id(f"side-{side}").click()
    page.get_by_test_id(f"rule-{rule}").click()
    page.get_by_test_id("btn-start").click()
    page.get_by_test_id("game-screen").wait_for(state="visible", timeout=10000)


def read_local_storage_json(page: Page, key: str) -> Any:
    raw = page.evaluate("(k) => { try { return localStorage.getItem(k); } catch (e) { return null; } }", key)
    if raw is None:
        return None
    return json.loads(raw)


def get_active_game(page: Page) -> dict[str, Any] | None:
    return read_local_storage_json(page, STORAGE_ACTIVE_GAME)


def get_stats(page: Page) -> dict[str, Any] | None:
    return read_local_storage_json(page, STORAGE_STATS)


def get_prefs(page: Page) -> dict[str, Any] | None:
    return read_local_storage_json(page, STORAGE_PREFS)


def get_status_text(page: Page) -> str:
    return page.get_by_test_id("status-bar").inner_text().strip()


def parse_move_count(status_text: str) -> int | None:
    m = MOVE_COUNT_RE.search(status_text)
    return int(m.group(1)) if m else None


def get_move_count_ui(page: Page) -> int:
    text = get_status_text(page)
    parsed = parse_move_count(text)
    assert parsed is not None, f"Could not parse move count from status-bar: {text!r}"
    return parsed


def is_result_visible(page: Page) -> bool:
    return page.get_by_test_id("result-overlay").is_visible()


def is_ai_thinking(page: Page) -> bool:
    return "思考中" in get_status_text(page)


def wait_for_ai_turn_done(
    page: Page,
    expected_min_moves: int | None = None,
    timeout_ms: int = 15000,
    poll_ms: int = 40,
) -> tuple[int, int, bool]:
    """Wait until AI finishes thinking and either expected move count or game-end overlay appears.

    Returns (final_move_count, elapsed_ms, saw_thinking).
    """
    t0 = time.monotonic()
    deadline = t0 + timeout_ms / 1000.0
    saw_thinking = False
    while time.monotonic() < deadline:
        if is_result_visible(page):
            return get_move_count_ui(page), int((time.monotonic() - t0) * 1000), saw_thinking
        status = get_status_text(page)
        thinking = "思考中" in status
        if thinking:
            saw_thinking = True
        mc = parse_move_count(status)
        if not thinking and mc is not None:
            if expected_min_moves is None or mc >= expected_min_moves:
                return mc, int((time.monotonic() - t0) * 1000), saw_thinking
        page.wait_for_timeout(poll_ms)
    raise AssertionError(
        f"Timed out after {timeout_ms}ms waiting for AI turn "
        f"(expected_min_moves={expected_min_moves}, status={get_status_text(page)!r})"
    )


def get_board_sets_from_storage(page: Page) -> tuple[set[tuple[int, int]], set[tuple[int, int]]]:
    active = get_active_game(page)
    black: set[tuple[int, int]] = set()
    white: set[tuple[int, int]] = set()
    if not active:
        return black, white
    for m in active.get("moves", []):
        coord = (int(m["row"]), int(m["col"]))
        if m["color"] == "black":
            black.add(coord)
        else:
            white.add(coord)
    return black, white


# ---------------------------------------------------------------------------
# Layout & button inspection helpers (D1–D3)
# ---------------------------------------------------------------------------

def check_no_horizontal_overflow(page: Page) -> dict[str, int]:
    metrics = page.evaluate(
        """() => ({
            innerWidth: window.innerWidth,
            innerHeight: window.innerHeight,
            docScrollWidth: document.documentElement.scrollWidth,
            bodyScrollWidth: document.body.scrollWidth,
        })"""
    )
    assert metrics["docScrollWidth"] <= metrics["innerWidth"], f"Horizontal overflow on documentElement: {metrics}"
    assert metrics["bodyScrollWidth"] <= metrics["innerWidth"], f"Horizontal overflow on body: {metrics}"
    return metrics


def get_visible_buttons_report(page: Page) -> list[dict[str, Any]]:
    return page.evaluate(
        """() => {
            const buttons = Array.from(document.querySelectorAll('button'));
            return buttons.map(el => {
                const r = el.getBoundingClientRect();
                const cs = getComputedStyle(el);
                const visible = cs.display !== 'none' && cs.visibility !== 'hidden' && parseFloat(cs.opacity) > 0 && r.width > 0 && r.height > 0;
                return {
                    testid: el.getAttribute('data-testid') || '',
                    text: (el.innerText || '').trim().replace(/\\s+/g, ' '),
                    ariaLabel: el.getAttribute('aria-label') || '',
                    disabled: el.disabled,
                    visible,
                    left: r.left,
                    top: r.top,
                    right: r.right,
                    bottom: r.bottom,
                    width: r.width,
                    height: r.height,
                };
            }).filter(b => b.visible);
        }"""
    )


def assert_buttons_accessible(
    page: Page,
    min_height: float = 44.0,
    inner_width: int | None = None,
) -> list[dict[str, Any]]:
    buttons = get_visible_buttons_report(page)
    assert len(buttons) > 0, "Expected at least one visible button"
    vp_w = inner_width or page.evaluate("() => window.innerWidth")
    for b in buttons:
        assert b["height"] >= min_height - 0.5, f"Button too short ({b['height']}px < {min_height}px): {b}"
        assert b["text"] != "", f"Icon-only button without visible text detected: {b}"
        assert b["left"] >= -1.0 and b["right"] <= vp_w + 1.0, f"Button clipped horizontally (vp={vp_w}): {b}"
    return buttons


def assert_rects_inside_viewport(page: Page, testids: list[str], tol: float = 1.5) -> dict[str, dict[str, float]]:
    dims = page.evaluate("() => ({ w: window.innerWidth, h: window.innerHeight })")
    rects: dict[str, dict[str, float]] = {}
    for tid in testids:
        loc = page.get_by_test_id(tid)
        assert loc.is_visible(), f"Element [data-testid={tid}] is not visible"
        bb = loc.bounding_box()
        assert bb is not None, f"Element [data-testid={tid}] has no bounding box"
        assert bb["x"] >= -tol, f"{tid} clipped left: {bb} vs viewport {dims}"
        assert bb["y"] >= -tol, f"{tid} clipped top: {bb} vs viewport {dims}"
        assert bb["x"] + bb["width"] <= dims["w"] + tol, f"{tid} clipped right: {bb} vs viewport {dims}"
        assert bb["y"] + bb["height"] <= dims["h"] + tol, f"{tid} clipped bottom: {bb} vs viewport {dims}"
        rects[tid] = bb
    return rects


def assert_no_pairwise_overlap(rects: dict[str, dict[str, float]], tol: float = 2.0) -> None:
    items = list(rects.items())
    for i in range(len(items)):
        k1, a = items[i]
        for j in range(i + 1, len(items)):
            k2, b = items[j]
            ox = min(a["x"] + a["width"], b["x"] + b["width"]) - max(a["x"], b["x"])
            oy = min(a["y"] + a["height"], b["y"] + b["height"]) - max(a["y"], b["y"])
            assert not (ox > tol and oy > tol), f"Elements overlap ({ox:.1f}x{oy:.1f}px): {k1}={a}, {k2}={b}"


# ---------------------------------------------------------------------------
# Pure Python test-driver planners (Renju F6 builder & greedy attacker for F8)
# ---------------------------------------------------------------------------

def _line_count(size: int, stones: set[tuple[int, int]], r: int, c: int, dr: int, dc: int) -> int:
    cnt = 1
    for sign in (1, -1):
        nr, nc = r + sign * dr, c + sign * dc
        while 0 <= nr < size and 0 <= nc < size and (nr, nc) in stones:
            cnt += 1
            nr += sign * dr
            nc += sign * dc
    return cnt


def _makes_exact_five(size: int, stones: set[tuple[int, int]], r: int, c: int) -> bool:
    return any(_line_count(size, stones, r, c, dr, dc) == 5 for dr, dc in DIRECTIONS)


def _makes_overline(size: int, stones: set[tuple[int, int]], r: int, c: int) -> bool:
    return any(_line_count(size, stones, r, c, dr, dc) >= 6 for dr, dc in DIRECTIONS)


def _is_four_in_dir(
    size: int,
    black: set[tuple[int, int]],
    white: set[tuple[int, int]],
    r: int,
    c: int,
    dr: int,
    dc: int,
) -> list[tuple[int, int]]:
    """Return all empty squares along (dr, dc) that would make exact 5 if Black plays (r, c)."""
    wins: list[tuple[int, int]] = []
    temp_black = black | {(r, c)}
    for k in range(-4, 5):
        if k == 0:
            continue
        er, ec = r + k * dr, c + k * dc
        if not (0 <= er < size and 0 <= ec < size):
            continue
        if (er, ec) in temp_black or (er, ec) in white:
            continue
        if _line_count(size, temp_black, er, ec, dr, dc) == 5:
            wins.append((er, ec))
    return wins


def _is_open_four_in_dir(
    size: int,
    black: set[tuple[int, int]],
    white: set[tuple[int, int]],
    r: int,
    c: int,
    dr: int,
    dc: int,
) -> bool:
    return len(_is_four_in_dir(size, black, white, r, c, dr, dc)) >= 2


def classify_black_forbidden(
    size: int,
    black: set[tuple[int, int]],
    white: set[tuple[int, int]],
    r: int,
    c: int,
    depth: int = 0,
) -> str | None:
    """Minimal Renju forbidden detector used strictly by the E2E test driver planner."""
    if (r, c) in black or (r, c) in white or not (0 <= r < size and 0 <= c < size):
        return None
    if _makes_exact_five(size, black, r, c):
        return None
    if _makes_overline(size, black, r, c):
        return "overline"

    # Count fours (cross-line & same-line double-four)
    fours = 0
    for dr, dc in DIRECTIONS:
        win_pts = _is_four_in_dir(size, black, white, r, c, dr, dc)
        if len(win_pts) == 1:
            fours += 1
        elif len(win_pts) >= 2:
            # Check contiguous 4 vs two distinct 4-patterns on same line
            temp = black | {(r, c)}
            # Two non-adjacent win points separated by >= 2 stones usually means same-line double-four
            # unless it's a single straight _BBBB_ (span == 5 between the two empty ends)
            coords = sorted(win_pts)
            span = max(abs(coords[-1][0] - coords[0][0]), abs(coords[-1][1] - coords[0][1]))
            if span == 5:
                # Check if all 4 cells between them are Black
                step_r = (coords[-1][0] - coords[0][0]) // 5
                step_c = (coords[-1][1] - coords[0][1]) // 5
                all_black = all((coords[0][0] + i * step_r, coords[0][1] + i * step_c) in temp for i in range(1, 5))
                fours += 1 if all_black else 2
            else:
                fours += 2
    if fours >= 2:
        return "double-four"

    if depth >= 6:
        return None

    # Count true live threes (recursive forbidden check on the 4-making spot)
    live_threes = 0
    temp = black | {(r, c)}
    for dr, dc in DIRECTIONS:
        if _is_four_in_dir(size, black, white, r, c, dr, dc):
            continue
        found = False
        for k in range(-4, 5):
            if k == 0:
                continue
            pr, pc = r + k * dr, c + k * dc
            if not (0 <= pr < size and 0 <= pc < size):
                continue
            if (pr, pc) in temp or (pr, pc) in white:
                continue
            if _is_open_four_in_dir(size, temp, white, pr, pc, dr, dc):
                if classify_black_forbidden(size, temp, white, pr, pc, depth + 1) is None:
                    found = True
                    break
        if found:
            live_threes += 1
    if live_threes >= 2:
        return "double-three"
    return None


def find_existing_forbidden_cell(
    size: int,
    black: set[tuple[int, int]],
    white: set[tuple[int, int]],
) -> tuple[int, int, str] | None:
    """Return an empty cell currently forbidden for Black, if one exists."""
    for r in range(size):
        for c in range(size):
            if (r, c) in black or (r, c) in white:
                continue
            reason = classify_black_forbidden(size, black, white, r, c)
            if reason is not None:
                return r, c, reason
    return None


def choose_renju_33_setup_move(
    size: int,
    black: set[tuple[int, int]],
    white: set[tuple[int, int]],
) -> tuple[int, int] | None:
    """Choose a legal empty cell progressing toward a clean orthogonal 3-3 fork."""
    occupied = black | white
    # Candidate anchor (r, c) must have clear 3-cell cross rays on row & col:
    # horizontal: (r, c-3..c+3), vertical: (r-3..r+3, c)
    # Setup stones: (r, c-1), (r, c+1), (r-1, c), (r+1, c) — creates ZERO fours before anchor tap!
    best_setup: list[tuple[int, int]] | None = None
    best_needed = 999
    for r in range(3, size - 3):
        for c in range(3, size - 3):
            if (r, c) in occupied:
                continue
            setup = [(r, c - 1), (r, c + 1), (r - 1, c), (r + 1, c)]
            must_empty = [
                (r, c - 3), (r, c - 2), (r, c + 2), (r, c + 3),
                (r - 3, c), (r - 2, c), (r + 2, c), (r + 3, c),
            ]
            # Anchor & flanking empties must stay empty (no white OR extra black stones causing overline/4)
            if any(p in occupied for p in must_empty):
                continue
            if any(p in white for p in setup):
                continue
            needed = [p for p in setup if p not in black]
            if not needed:
                continue
            # Ensure placing a setup stone is itself legal & doesn't win immediately
            legal_needed = [
                p for p in needed
                if not _makes_exact_five(size, black, p[0], p[1])
                and classify_black_forbidden(size, black, white, p[0], p[1]) is None
            ]
            if len(legal_needed) == len(needed) and len(needed) < best_needed:
                best_needed = len(needed)
                best_setup = legal_needed
    if best_setup:
        return best_setup[0]

    # Fallback: try diagonal 3-3 cross (setup at NE/SW and NW/SE distance 1)
    for r in range(3, size - 3):
        for c in range(3, size - 3):
            if (r, c) in occupied:
                continue
            setup = [(r - 1, c - 1), (r + 1, c + 1), (r - 1, c + 1), (r + 1, c - 1)]
            must_empty = [
                (r - 2, c - 2), (r - 3, c - 3), (r + 2, c + 2), (r + 3, c + 3),
                (r - 2, c + 2), (r - 3, c + 3), (r + 2, c - 2), (r + 3, c - 3),
            ]
            if any(p in occupied for p in must_empty):
                continue
            if any(p in white for p in setup):
                continue
            needed = [p for p in setup if p not in black]
            if needed and all(
                not _makes_exact_five(size, black, p[0], p[1])
                and classify_black_forbidden(size, black, white, p[0], p[1]) is None
                for p in needed
            ):
                return needed[0]
    return None


def _pattern_score(size: int, mine: set[tuple[int, int]], opp: set[tuple[int, int]], r: int, c: int) -> int:
    total = 0
    for dr, dc in DIRECTIONS:
        fwd = 0
        nr, nc = r + dr, c + dc
        while 0 <= nr < size and 0 <= nc < size and (nr, nc) in mine:
            fwd += 1
            nr += dr
            nc += dc
        fwd_open = 0 <= nr < size and 0 <= nc < size and (nr, nc) not in opp

        bwd = 0
        nr, nc = r - dr, c - dc
        while 0 <= nr < size and 0 <= nc < size and (nr, nc) in mine:
            bwd += 1
            nr -= dr
            nc -= dc
        bwd_open = 0 <= nr < size and 0 <= nc < size and (nr, nc) not in opp

        run = 1 + fwd + bwd
        opens = int(fwd_open) + int(bwd_open)
        if run >= 5:
            total += 1_000_000
        elif run == 4 and opens == 2:
            total += 120_000
        elif run == 4 and opens == 1:
            total += 14_000
        elif run == 3 and opens == 2:
            total += 9_000
        elif run == 3 and opens == 1:
            total += 900
        elif run == 2 and opens == 2:
            total += 450
        elif run == 2 and opens == 1:
            total += 80
        elif opens == 2:
            total += 20
    return total


def choose_attacking_move(
    size: int,
    my_stones: set[tuple[int, int]],
    opp_stones: set[tuple[int, int]],
    avoid_renju_forbidden: bool = False,
) -> tuple[int, int]:
    """Greedy tactical player used to achieve genuine wins vs beginner AI."""
    occupied = my_stones | opp_stones
    center = size // 2
    if not occupied:
        return center, center

    best_score = -1
    best_coord = (center, center)
    for r in range(size):
        for c in range(size):
            if (r, c) in occupied:
                continue
            if avoid_renju_forbidden and classify_black_forbidden(size, my_stones, opp_stones, r, c) is not None:
                continue
            atk = _pattern_score(size, my_stones, opp_stones, r, c)
            dfn = _pattern_score(size, opp_stones, my_stones, r, c)
            if atk >= 1_000_000:
                return r, c
            # Block immediate opponent win / open four strongly, otherwise attack aggressively
            score = atk * 1.15 + (dfn * 1.05 if dfn >= 120_000 else dfn * 0.85)
            dist = abs(r - center) + abs(c - center)
            score -= dist * 1.5
            if score > best_score:
                best_score = score
                best_coord = (r, c)
    return best_coord


def play_black_to_win(
    page: Page,
    board_size: int = 11,
    difficulty: str = "beginner",
    max_games: int = 3,
    max_turns: int = 35,
) -> int:
    """Play genuine freestyle Black-first games via UI touch taps until human wins.

    Returns total moves at win.
    """
    for attempt in range(1, max_games + 1):
        if page.get_by_test_id("btn-start").is_visible():
            start_game(page, difficulty=difficulty, side="black", rule="freestyle")
        elif is_result_visible(page):
            page.get_by_test_id("btn-play-again").click()
            page.get_by_test_id("result-overlay").wait_for(state="hidden", timeout=5000)

        for turn in range(max_turns):
            if is_result_visible(page):
                break
            black, white = get_board_sets_from_storage(page)
            prev_total = len(black) + len(white)
            r, c = choose_attacking_move(board_size, black, white)
            touch_tap_cell(page, board_size, r, c)
            page.wait_for_timeout(80)
            if is_result_visible(page):
                break
            wait_for_ai_turn_done(page, expected_min_moves=prev_total + 2, timeout_ms=15000)

        if is_result_visible(page):
            overlay_text = page.get_by_test_id("result-overlay").inner_text()
            if "恭喜" in overlay_text or "黑棋" in overlay_text and "勝" in overlay_text and "電腦獲勝" not in overlay_text:
                return get_move_count_ui(page)
            # Lost or drew — retry next game
        if attempt < max_games:
            page.get_by_test_id("btn-menu").click() if not is_result_visible(page) else page.get_by_test_id("btn-play-again").click()
            page.wait_for_timeout(200)
    raise AssertionError(f"Could not achieve a Black win vs {difficulty} within {max_games} games")
