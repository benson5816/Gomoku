"""Static acceptance checks for Gomoku (A3, A4, D3).

Checks:
- A3: dist/index.html asset URLs start with expected base prefix (e.g. /Gomoku/) or data:
- A4: src/engine/ purity (zero react/window/document/localStorage/etc.; self only in aiWorker.ts)
- D3: Simplified-Chinese-only character scan across index.html, src/, docs/ACCEPTANCE_CHECKLIST.md
      (verified with 0 false positives against Traditional Chinese ORIGINAL_REQUEST.md & PROJECT.md)
"""

from __future__ import annotations

import re
from html.parser import HTMLParser
from pathlib import Path
from typing import Any

from helpers import CheckResult, run_check

# Verified unambiguous Simplified-Chinese-only characters (NOT in cp950 Taiwan Big5, IN gb2312)
# plus 7 high-frequency UI SC-only chars (简随业态络则击).
SC_ONLY_CHARS = frozenset(
    "这们来为说时进过还关开点发对现经没问实学电长车东马风飞鸟鱼龙亿专严丝两丧临举义乌乐乔习乡书买乱争亏亚产亲仅从仓仪众会伞伟传伤伦伪侠侦侧侨俩俭债倾偿储兑兰兴养兽冈册写军农决况净凉减凑凭凯击凿刘则刚创删别剂剑剧劝办务动励劲劳势匀区医协单卖卢卧卫却厅历厉压厌厕厢县参双变叙吗启吴呐呜呛咏号叹国图圆团围场块坚坛坝坞坟坠垄声处备够头夹夺奋奖妇妈宠审宽宾导寻尔尘尧尽层届岁岗岛峡币师帐帜带帧帮广庆应庙废弃张弥弯强归当录彻径总恋恳恶恼悬愤戏战户执扩扫扬护报担拟拥择挡挥损换摆摇携摊敌败数断无旧旷显晋晓晕暂术杀杂权条杨枢标栋栏树样档桥桦梦检楼欧残毁汇汉汤沧沟泪泽浅测济浑浓润涨涩渐渔渗温湾湿溃滚满滤滥滨潜灯灵灾灿炉炼烂烦烧热爱爷牵牺状犹独狭狮狱猎猫献环画畅疗盘着睁码礼积称稳穷竞笔签篮筹粮紧红约级纪纯纲纳纵纷纸纹纺纽线练组细织终结绕绘给绝统继绩绪续维综绿缀缓编缘罗罚罢职联脑脱脸腾舰节芦苏苍药获营蓝虚虽虾补装见观规视览觉订认讨让训议讯记讲许论设访证评识诉词译试诗话该详语误请诸读课谁调谅谈谋谎谜谢谣谨贝贞负财责贤货质贩贪贫购贯贱贴贵贷费贺贼贾资赋赌赏赔赖赛赞赠赢赵趋轨转轮软轻载较辅辈辉输辞边达迁迈运远违连迟选逊递遗邓邮邻酿释针钟钢钦钱铁铅销锁锅错锦键镜门闪闭闲间闷闸闹闻阀阅队阳阴阵阶际陆陈险隐难雾静韵页顶项顺须顿顾预领频题额颜飘饭饮饰饱馆驰驱驻驾验骗鲁鲜鸡鸣鸭鹅黄齐齿龄龟"
    "简随业态络则击"
)

# Multi-character Simplified UI phrases whose individual chars exist as rare cp950 codepoints
SC_ONLY_PHRASES_RE = re.compile(r"胜利|确实|触控|离开")

PLACEHOLDER_TEXT_RE = re.compile(r"lorem\s+ipsum|未翻譯|待補文案|占位字", re.IGNORECASE)

ENGINE_FORBIDDEN_RE = re.compile(
    r"\b(react|React|window|document|localStorage|sessionStorage|navigator|AudioContext|HTMLCanvasElement)\b"
)
ENGINE_SELF_RE = re.compile(r"\bself\b")


def scan_text_for_sc(text: str) -> list[dict[str, Any]]:
    """Return Simplified-Chinese hits with 1-based line number, char/phrase, and snippet."""
    hits: list[dict[str, Any]] = []
    for lineno, line in enumerate(text.splitlines(), start=1):
        sc_chars = [ch for ch in line if ch in SC_ONLY_CHARS]
        if sc_chars:
            hits.append({
                "line": lineno,
                "kind": "char",
                "matches": sorted(set(sc_chars)),
                "snippet": line.strip()[:100],
            })
        phrase_matches = SC_ONLY_PHRASES_RE.findall(line)
        if phrase_matches:
            hits.append({
                "line": lineno,
                "kind": "phrase",
                "matches": sorted(set(phrase_matches)),
                "snippet": line.strip()[:100],
            })
    return hits


class _AssetURLParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.urls: list[tuple[str, str, str]] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attr_map = {k.lower(): (v or "") for k, v in attrs}
        if tag in ("script", "img", "source") and attr_map.get("src"):
            self.urls.append((tag, "src", attr_map["src"]))
        if tag == "link" and attr_map.get("href"):
            self.urls.append((tag, "href", attr_map["href"]))


def check_a3_dist_base_prefix(dist_dir: Path, expected_prefix: str = "/Gomoku/") -> tuple[str, dict[str, Any], list[str]]:
    if not expected_prefix.startswith("/"):
        expected_prefix = "/" + expected_prefix
    if not expected_prefix.endswith("/"):
        expected_prefix = expected_prefix + "/"

    index_file = dist_dir / "index.html"
    assert index_file.is_file(), f"Missing built index.html: {index_file}"
    html = index_file.read_text(encoding="utf-8")

    parser = _AssetURLParser()
    parser.feed(html)
    assert len(parser.urls) > 0, "dist/index.html contains no <script>/<link>/<img> asset URLs"

    bad_urls: list[dict[str, str]] = []
    missing_files: list[str] = []
    checked: list[str] = []

    for tag, attr, url in parser.urls:
        checked.append(f"<{tag} {attr}={url!r}>")
        if url.startswith("data:") or url.startswith("#"):
            continue
        if not url.startswith(expected_prefix):
            bad_urls.append({"tag": tag, "attr": attr, "url": url})
            continue
        rel = url[len(expected_prefix):].split("?", 1)[0].split("#", 1)[0]
        target = (dist_dir / rel).resolve()
        if not target.is_file():
            missing_files.append(f"{url} -> {target}")

    assert not bad_urls, f"Asset URLs do not start with {expected_prefix!r} or data:: {bad_urls}"
    assert not missing_files, f"Referenced built assets missing on disk: {missing_files}"
    return f"All {len(checked)} asset URLs match {expected_prefix} (or data:)", {"checked": checked}, []


def check_a4_engine_purity(repo_root: Path) -> tuple[str, dict[str, Any], list[str]]:
    engine_dir = repo_root / "src" / "engine"
    assert engine_dir.is_dir(), f"Missing src/engine directory: {engine_dir}"
    files = sorted(p for p in engine_dir.rglob("*") if p.suffix in (".ts", ".tsx", ".js", ".mjs"))
    assert files, "No source files found in src/engine/"

    violations: list[dict[str, Any]] = []
    for path in files:
        text = path.read_text(encoding="utf-8")
        for lineno, line in enumerate(text.splitlines(), start=1):
            for m in ENGINE_FORBIDDEN_RE.finditer(line):
                violations.append({
                    "file": str(path.relative_to(repo_root)),
                    "line": lineno,
                    "token": m.group(1),
                    "snippet": line.strip()[:100],
                })
            if path.name != "aiWorker.ts":
                for m in ENGINE_SELF_RE.finditer(line):
                    violations.append({
                        "file": str(path.relative_to(repo_root)),
                        "line": lineno,
                        "token": "self",
                        "snippet": line.strip()[:100],
                    })

    assert not violations, f"src/engine/ purity violations found: {violations}"
    return f"Scanned {len(files)} files in src/engine/: 0 purity violations", {"files": [p.name for p in files]}, []


def check_d3_source_language(repo_root: Path) -> tuple[str, dict[str, Any], list[str]]:
    targets: list[Path] = []
    index_html = repo_root / "index.html"
    if index_html.is_file():
        targets.append(index_html)
    src_dir = repo_root / "src"
    if src_dir.is_dir():
        targets.extend(sorted(p for p in src_dir.rglob("*") if p.suffix in (".ts", ".tsx", ".css", ".html")))
    checklist = repo_root / "docs" / "ACCEPTANCE_CHECKLIST.md"
    if checklist.is_file():
        targets.append(checklist)

    assert targets, "No source files found to scan for Simplified Chinese"

    sc_hits: list[dict[str, Any]] = []
    placeholder_hits: list[dict[str, Any]] = []
    for path in targets:
        rel = str(path.relative_to(repo_root))
        text = path.read_text(encoding="utf-8")
        for hit in scan_text_for_sc(text):
            sc_hits.append({"file": rel, **hit})
        for lineno, line in enumerate(text.splitlines(), start=1):
            if PLACEHOLDER_TEXT_RE.search(line):
                placeholder_hits.append({"file": rel, "line": lineno, "snippet": line.strip()[:100]})

    assert not sc_hits, f"Simplified-Chinese-only characters/phrases found: {sc_hits[:20]}"
    assert not placeholder_hits, f"Placeholder text found: {placeholder_hits[:10]}"
    return f"Scanned {len(targets)} files: 0 Simplified Chinese chars, 0 placeholders", {"fileCount": len(targets)}, []


def run_static_checks(repo_root: Path, dist_dir: Path | None, base_path: str = "/Gomoku/") -> list[CheckResult]:
    results: list[CheckResult] = []
    if dist_dir is not None:
        results.append(
            run_check(
                "STATIC_A3",
                ["A3"],
                "P0",
                "static",
                "dist/index.html asset URLs use configured base prefix",
                lambda: check_a3_dist_base_prefix(dist_dir, expected_prefix=base_path),
            )
        )
    results.append(
        run_check(
            "STATIC_A4",
            ["A4"],
            "P0",
            "static",
            "src/engine/ has zero React/DOM/storage references",
            lambda: check_a4_engine_purity(repo_root),
        )
    )
    results.append(
        run_check(
            "STATIC_D3",
            ["D3"],
            "P0",
            "static",
            "Source & checklist contain zero Simplified Chinese or placeholder text",
            lambda: check_d3_source_language(repo_root),
        )
    )
    return results
