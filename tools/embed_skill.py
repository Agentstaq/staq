"""Copy skill/staq/SKILL.md into the site's skill page, escaped.

Run from the repo root after every SKILL.md edit:
  python3 tools/embed_skill.py         rewrite the page
  python3 tools/embed_skill.py check   say whether it is in sync
"""
import html
import sys

p = "apps/frontend/site/skill/index.html"
s = open(p).read()
a = s.index('<pre id="skill">') + len('<pre id="skill">')
b = s.index("</pre></div>", a)
new = html.escape(open("skill/staq/SKILL.md").read(), quote=False)
if sys.argv[1:] == ["check"]:
    print("identical" if s[a:b] == new else "differs")
else:
    open(p, "w").write(s[:a] + new + s[b:])
    print("written")
