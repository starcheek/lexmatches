"""Standalone interlinear HTML export.

The file must read like the reader on the site: same markup, same CSS, same toggles. The rules in
`export_template.html` are the reader's own (src/index.css, "Reader"), and the markup below is what
`ReadingView.tsx` renders — article.reading-text > div.para > p.para-src > span.sentence >
span.chunk > (span.chunk-src, span.chunk-gloss). Change one side and the export drifts from the
screen, which is the bug this replaced.
"""
import re
from html import escape
from pathlib import Path

from app.languages import display_name, to_iso

TEMPLATE = (Path(__file__).parent / "export_template.html").read_text(encoding="utf-8")

# Mirrors ReadingView.tsx: emWidth / GLOSS_SLACK_EM / glossLayout.
_CJK = re.compile(r"[\u3040-\u30ff\u3400-\u9fff]")
_GLOSS_SLACK_EM = 0.6


def _em_width(text: str, latin: float) -> float:
    """Rough width of the text in em at the reading font size (CJK glyphs are full width)."""
    return sum(1.0 if _CJK.match(ch) else latin for ch in text)


def _gloss_layout(original: str, gloss: str) -> tuple[bool, str | None]:
    """(stays on one line, min-width of the column). A gloss only a little wider than its chunk keeps
    one line; a longer one wraps under the chunk instead of pushing the next words away."""
    g = 0.66 * _em_width(gloss, 0.52)
    if g <= _em_width(original, 0.45) + _GLOSS_SLACK_EM:
        return True, None
    return False, f"{g * 0.7:.2f}em"


def _chunks(line) -> list[dict]:
    return [c for c in line if isinstance(c, dict)] if isinstance(line, list) else []


def _paragraph_numbers(data: dict, lines: list) -> list[int]:
    """Which paragraph each sentence belongs to. v2 states it; legacy v1 data has one entry per
    visual line, so a short line that ends a sentence closes the paragraph (as readingModel.ts does)."""
    meta = data.get("sentences")
    if isinstance(meta, list) and meta:
        out: list[int] = []
        for i in range(len(lines)):
            m = meta[i] if i < len(meta) and isinstance(meta[i], dict) else None
            value = m.get("paragraph") if m else None
            out.append(value if isinstance(value, int) else (out[i - 1] if i else 0))
        return out

    lengths = [len(" ".join(str(c.get("original", "")) for c in _chunks(line))) for line in lines]
    ordered = sorted(lengths)
    typical = ordered[int(len(ordered) * 0.8)] if ordered else 0
    out, para = [], 0
    for line, length in zip(lines, lengths):
        out.append(para)
        source = " ".join(str(c.get("original", "")) for c in _chunks(line))
        if source and source[-1] in '.!?…:»"”)' and length < 0.7 * typical:
            para += 1
    return out


def _sentence_html(line) -> str:
    """One sentence: its chunks, each an inline column of source over gloss."""
    parts: list[str] = ['<span class="sentence">']
    for i, chunk in enumerate(_chunks(line)):
        original = str(chunk.get("original", ""))
        gloss = str(chunk.get("translation", "") or "")
        if i:
            parts.append(" ")
        if not gloss:
            parts.append(f'<span class="chunk"><span class="chunk-src">{escape(original)}</span></span>')
            continue
        one_line, min_width = _gloss_layout(original, gloss)
        style = f' style="min-width:{min_width}"' if min_width else ""
        parts.append(
            f'<span class="chunk" data-glossed{style}>'
            f'<span class="chunk-src">{escape(original)}</span>'
            f'<span class="chunk-gloss"{" data-oneline" if one_line else ""}>{escape(gloss)}</span>'
            "</span>"
        )
    parts.append("</span>")
    return "".join(parts)


def _page_html(page: dict) -> str:
    data = page.get("translated_data")
    if not isinstance(data, dict):
        return ""
    lines = data.get("lines") if isinstance(data.get("lines"), list) else []
    if not lines:
        return ""
    meta = data.get("sentences") if isinstance(data.get("sentences"), list) else []
    paragraphs = _paragraph_numbers(data, lines)

    body: list[str] = []
    current: list[str] = []
    current_translations: list[str] = []
    previous: int | None = None

    def flush() -> None:
        if not current:
            return
        translation = " ".join(t for t in current_translations if t)
        body.append(
            '<div class="para"><p class="para-src">'
            + " ".join(current)
            + "</p>"
            + (f'<p class="para-translation">{escape(translation)}</p>' if translation else "")
            + "</div>"
        )
        current.clear()
        current_translations.clear()

    for i, line in enumerate(lines):
        if previous is not None and paragraphs[i] != previous:
            flush()
        previous = paragraphs[i]
        if not _chunks(line):
            continue
        current.append(_sentence_html(line))
        entry = meta[i] if i < len(meta) and isinstance(meta[i], dict) else None
        current_translations.append(str(entry.get("translation") or "") if entry else "")
    flush()

    if not body:
        return ""
    number = page["page_number"]
    return (
        f'<section class="page" id="page-{number}">'
        f'<div class="page-head">Page {number}</div>'
        # Glosses on in the markup itself: the file reads right with scripts off and in a preview.
        f'<article class="reading-text" data-glosses>' + "".join(body) + "</article></section>"
    )


def render_export(book: dict, pages: list[dict], page_numbers: list[int]) -> str:
    rendered = [html for html in (_page_html(p) for p in pages) if html]
    title = escape(book["title"])
    first, last = min(page_numbers), max(page_numbers)
    return (
        TEMPLATE.replace("__LANG__", escape(to_iso(book["original_locale"]) or "und"))
        .replace("__TITLE__", title)
        .replace("__LOCALES__", f'{escape(display_name(book["original_locale"]))} → {escape(display_name(book["target_locale"]))}')
        .replace("__RANGE__", f"Page {first}" if first == last else f"Pages {first}–{last}")
        .replace("__PAGES__", "".join(rendered))
    )
