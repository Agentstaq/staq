import shutil
import zipfile
from pathlib import Path

AGENTS = Path("apps/frontend/site/agents")
SKILL = Path("skill/staq")
COPY = AGENTS / "skills/staq"
NOT_BUNDLED = {"index.html", "onchain-agent.zip"}
EPOCH = (1980, 1, 1, 0, 0, 0)

shutil.rmtree(COPY / "references")
shutil.copytree(SKILL / "references", COPY / "references")
shutil.copyfile(SKILL / "SKILL.md", COPY / "SKILL.md")
shutil.copyfile(AGENTS / "SKILL.md", AGENTS.parent / "agents.md")

files = sorted(f for f in AGENTS.rglob("*") if f.is_file() and f.name not in NOT_BUNDLED)
with zipfile.ZipFile(AGENTS / "onchain-agent.zip", "w", zipfile.ZIP_DEFLATED) as bundle:
    for f in files:
        entry = zipfile.ZipInfo(f"onchain-agent/{f.relative_to(AGENTS).as_posix()}", EPOCH)
        entry.compress_type = zipfile.ZIP_DEFLATED
        entry.external_attr = 0o644 << 16
        bundle.writestr(entry, f.read_bytes())
print(f"{len(files)} files bundled")
