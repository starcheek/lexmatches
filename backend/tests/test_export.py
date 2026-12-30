"""The HTML export renders the reader's markup (ReadingView.tsx), so the file reads like the screen."""
import re

from app.services.export import _gloss_layout, render_export

BOOK = {"title": "Le <Petit> Prince", "original_locale": "french", "target_locale": "english"}


def chunks(*pairs):
    return [{"original": o, "translation": t} for o, t in pairs]


def v2(lines, paragraphs, translations=None):
    translations = translations or [" ".join(c["translation"] for c in line or []) for line in lines]
    return {
        "version": 2,
        "lines": lines,
        "sentences": [
            {"source": " ".join(c["original"] for c in line or []), "translation": t, "paragraph": p}
            for line, p, t in zip(lines, paragraphs, translations)
        ],
    }


def render(pages, numbers=None):
    return render_export(BOOK, pages, numbers or [p["page_number"] for p in pages])


def test_markup_is_the_readers():
    html = render([{"page_number": 3, "translated_data": v2([chunks(("Le chat", "the cat"), ("dort.", "sleeps."))], [0])}])
    assert '<article class="reading-text" data-glosses>' in html  # glosses on without scripts
    assert '<div class="para"><p class="para-src"><span class="sentence">' in html
    assert ('<span class="chunk" data-glossed><span class="chunk-src">Le chat</span>'
            '<span class="chunk-gloss" data-oneline>the cat</span></span>') in html
    assert 'id="page-3"' in html and "Page 3" in html
    assert 'lang="fr"' in html and "French → English" in html


def test_sentences_are_grouped_into_the_stated_paragraphs():
    lines = [chunks(("A.", "a.")), chunks(("B.", "b.")), chunks(("C.", "c."))]
    html = render([{"page_number": 1, "translated_data": v2(lines, [0, 0, 1])}])
    paras = re.findall(r'<div class="para">(.*?)</div>', html)
    assert len(paras) == 2
    assert paras[0].count('class="sentence"') == 2 and paras[1].count('class="sentence"') == 1


def test_paragraph_translation_follows_its_paragraph():
    lines = [chunks(("Le chat", "the cat"), ("dort.", "sleeps.")), chunks(("Il rêve.", "He dreams."))]
    html = render([{"page_number": 1, "translated_data": v2(lines, [0, 0], ["The cat is asleep.", "It dreams."])}])
    assert '<p class="para-translation">The cat is asleep. It dreams.</p>' in html


def test_long_gloss_wraps_under_its_chunk():
    assert _gloss_layout("sourd", "low") == (True, None)
    one_line, min_width = _gloss_layout("On aurait dit", "One would have said")
    assert not one_line and min_width.endswith("em")
    html = render([{"page_number": 1, "translated_data": v2([chunks(("On aurait dit", "One would have said"))], [0])}])
    assert f'style="min-width:{min_width}"' in html
    assert 'class="chunk-gloss">One would have said' in html  # no data-oneline


def test_text_is_escaped():
    html = render([{"page_number": 1, "translated_data": v2([chunks(("<b>x</b>", "<i>y</i>"))], [0])}])
    assert "<b>x</b>" not in html and "&lt;b&gt;x&lt;/b&gt;" in html and "&lt;i&gt;y&lt;/i&gt;" in html
    assert "Le &lt;Petit&gt; Prince" in html


def test_untranslated_sentences_and_empty_pages_are_skipped():
    lines = [chunks(("Le chat", "the cat")), None, chunks(("dort.", "sleeps."))]
    html = render([
        {"page_number": 1, "translated_data": v2(lines, [0, 0, 0], ["the cat", "", "sleeps"])},
        {"page_number": 2, "translated_data": None},
    ])
    assert html.count('class="sentence"') == 2
    assert 'id="page-2"' not in html


def test_legacy_line_data_still_exports():
    lines = [chunks(("Le chat", "the cat")), chunks(("dort.", "sleeps."))]
    html = render([{"page_number": 1, "translated_data": {"lines": lines, "fullTranslation": "x"}}])
    assert html.count('class="chunk-src"') == 2
    assert "para-translation" not in html.split("</style>", 1)[1].split("<script>", 1)[0]


def test_page_range_in_the_title_block():
    page = {"page_number": 4, "translated_data": v2([chunks(("A.", "a."))], [0])}
    assert "Page 4" in render([page], [4])
    assert "Pages 2–9" in render([page], [9, 2, 4])
