#!/usr/bin/env python3
# SPDX-License-Identifier: LicenseRef-Proprietary
"""Fetch a page and keep its text, so a price has a date and a source.

Stdlib only. HTML is reduced to readable text: script/style dropped, block
elements become newlines, entities decoded. Not a browser: JS-rendered pages
come out thin, and that is a signal to record the URL and cite it instead.

    ./fetch.py https://example.com/pricing
    ./fetch.py --name hetzner-ax https://www.hetzner.com/dedicated-rootserver/matrix-ax/

Writes references/<name>-<YYYY-MM-DD>.txt and prints the path. Never
overwrites an existing snapshot from an earlier day.
"""
import argparse
import datetime as dt
import html
import pathlib
import re
import sys
import urllib.parse
import urllib.request
from html.parser import HTMLParser

UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) applewebkit/537.36 " \
     "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
BLOCK = {"p", "div", "br", "li", "tr", "h1", "h2", "h3", "h4", "h5", "h6",
         "section", "article", "table", "thead", "tbody", "header", "footer",
         "ul", "ol", "pre", "blockquote", "nav", "main", "dt", "dd"}
SKIP = {"script", "style", "noscript", "svg", "iframe", "template", "head"}


class Text(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.out = []
        self.skip = 0
        self.cell = False

    def handle_starttag(self, tag, attrs):
        if tag in SKIP:
            self.skip += 1
        elif tag in BLOCK:
            self.out.append("\n")
        elif tag in ("td", "th"):
            self.out.append(" | ")

    def handle_endtag(self, tag):
        if tag in SKIP and self.skip:
            self.skip -= 1
        elif tag in BLOCK:
            self.out.append("\n")

    def handle_data(self, data):
        if not self.skip:
            self.out.append(data)


def text_of(raw: bytes, charset) -> str:
    page = raw.decode(charset or "utf-8", errors="replace")
    p = Text()
    p.feed(page)
    lines = []
    for line in "".join(p.out).splitlines():
        line = re.sub(r"[ \t\u00a0]+", " ", line).strip(" |").strip()
        if line:
            lines.append(line)
    # collapse runs of the same line (cookie banners, repeated nav)
    dedup, prev = [], None
    for line in lines:
        if line != prev:
            dedup.append(line)
        prev = line
    return "\n".join(dedup) + "\n"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("url")
    ap.add_argument("--name")
    ap.add_argument("--dir",
                    default=str(pathlib.Path(__file__).parent.parent / "references"))
    a = ap.parse_args()

    req = urllib.request.Request(a.url, headers={"User-Agent": UA,
                                                 "Accept-Language": "en-US,en;q=0.8"})
    with urllib.request.urlopen(req, timeout=30) as r:
        raw = r.read()
        charset = r.headers.get_content_charset()

    body = text_of(raw, charset)
    name = a.name or re.sub(r"[^a-z0-9]+", "-", urllib.parse.urlparse(a.url).netloc +
                            urllib.parse.urlparse(a.url).path.lower()).strip("-")[:60]
    day = dt.date.today().isoformat()
    out = pathlib.Path(a.dir) / f"{name}-{day}.txt"
    if out.exists():
        print(out, "(exists, not overwritten)")
        return 0
    out.write_text(f"# source: {a.url}\n# fetched: {day}\n# bytes: {len(raw)}\n\n{body}")
    print(out, f"({len(body)} chars)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
