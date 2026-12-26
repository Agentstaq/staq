"""Choose where api.agentstaq.xyz is served from: this machine or Railway.

Usage: python3 infra/selfhost/switch.py                 move the API, both sides reachable
       python3 infra/selfhost/switch.py backup          copy Railway's data to this machine
       python3 infra/selfhost/switch.py check-backup    test the newest backup, touching nothing live
       python3 infra/selfhost/switch.py recover         serve from the newest backup, Railway unreachable

With no command it asks one question. Yes serves the API from this machine (infra/selfhost) and
stops Railway. No brings Railway back and stops the self-hosted stack.

Either way the data moves with the API. The database being replaced is backed
up to infra/selfhost/backups first, the copy is checked table by table, and DNS
only changes once the new side answers /v1/health. If a step fails before DNS
changes, the side that was serving is put back. Secrets are read from files
and never printed.
"""
import base64
import gzip
import json
import re
import secrets
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
ENV_FILE = HERE / ".env.selfhost.local"
SCHEMA = REPO / "apps/api/src/db/schema.sql"
BACKUPS = HERE / "backups"
CLOUDFLARED = Path.home() / ".cloudflared"

HOST = "api.agentstaq.xyz"
TUNNEL = "staq-api"
LOCAL_HEALTH = "http://127.0.0.1:3100/v1/health"
LOCAL_DB = "staq-prod-db"
COMPOSE = ["docker", "compose", "-f", str(HERE / "docker-compose.yml"), "--env-file", str(ENV_FILE)]

RAILWAY_API = "api"
RAILWAY_DB = "Postgres"
RAILWAY_HEALTH = "https://api-production-6ba0.up.railway.app/v1/health"
# What `railway domain status api.agentstaq.xyz --service api` asks for. Read
# live below; this is only the fallback if that output changes shape.
RAILWAY_CNAME = "64qoprw7.up.railway.app"

BACKUPS_KEPT = 168
POSTGRES_IMAGE = "postgres:18-alpine"
HUB_LINE = "-- staq-hub "

# One query that lists every table with its row count, so both sides can be
# compared after a copy.
COUNTS_SQL = (
    "select table_name, (xpath('/row/c/text()', query_to_xml("
    "format('select count(*) as c from public.%I', table_name), false, true, '')))[1]::text "
    "from information_schema.tables where table_schema = 'public' "
    "and table_type = 'BASE TABLE' order by 1;"
)


class Fail(Exception):
    pass


class SshNotSetUp(Fail):
    pass


# Things to put back if a later step fails, newest first.
undo: list[tuple[str, callable]] = []


def step(message: str) -> None:
    print(f"\n==> {message}", flush=True)


def note(message: str) -> None:
    print(f"    {message}", flush=True)


def run(cmd: list[str], *, input: bytes | None = None, timeout: int = 900) -> str:
    proc = subprocess.run(cmd, input=input, capture_output=True, timeout=timeout)
    if proc.returncode != 0:
        detail = proc.stderr.decode(errors="replace").strip().splitlines()[-5:]
        raise Fail(f"`{' '.join(cmd[:4])} …` exited {proc.returncode}: " + " | ".join(detail))
    return proc.stdout.decode(errors="replace")


def read_env(path: Path) -> dict[str, str]:
    values = {}
    for line in path.read_text().splitlines():
        if "=" in line and not line.lstrip().startswith("#"):
            key, value = line.split("=", 1)
            values[key.strip()] = value.strip().strip("'\"")
    return values


def http_json(url: str, *, method: str = "GET", body=None, headers=None, timeout: int = 20):
    data = None if body is None else json.dumps(body).encode()
    request = urllib.request.Request(url, data=data, method=method, headers={
        "content-type": "application/json", "user-agent": "staq-switch", **(headers or {})})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return json.loads(response.read()), dict(response.headers)


def hub_has_code(hub: str, rpc: str) -> bool:
    reply, _ = http_json(rpc, method="POST", body={
        "jsonrpc": "2.0", "id": 1, "method": "eth_getCode", "params": [hub, "latest"]})
    return len(reply.get("result") or "0x") > 2


def healthy(url: str, hub: str) -> bool:
    try:
        body, _ = http_json(url, timeout=10)
    except (urllib.error.URLError, OSError, ValueError):
        return False
    return (body.get("status") == "ok"
            and (body.get("hubAddress") or "").lower() == hub.lower()
            and body.get("pinnedAddresses", {}).get("ok") is True)


def wait_healthy(url: str, hub: str, minutes: int = 5) -> None:
    deadline = time.time() + minutes * 60
    while time.time() < deadline:
        if healthy(url, hub):
            note(f"{url} is healthy and on hub {hub}")
            return
        time.sleep(5)
    raise Fail(f"{url} did not report healthy on hub {hub} within {minutes} minutes")


# Cloudflare. cloudflared's login certificate carries a token that can edit
# this zone's DNS, which is all this needs.

def cloudflare():
    lines = (CLOUDFLARED / "cert.pem").read_text().splitlines()
    cert = json.loads(base64.b64decode("".join(l for l in lines if not l.startswith("-----"))))
    base = f"https://api.cloudflare.com/client/v4/zones/{cert['zoneID']}/dns_records"
    return base, {"authorization": f"Bearer {cert['apiToken']}"}


def dns_record() -> dict | None:
    base, auth = cloudflare()
    reply, _ = http_json(f"{base}?name={HOST}", headers=auth)
    records = [r for r in reply["result"] if r["type"] in ("A", "AAAA", "CNAME")]
    return records[0] if records else None


def serving_side() -> str:
    record = dns_record()
    content = (record or {}).get("content", "")
    if content.endswith(".cfargotunnel.com"):
        return "selfhost"
    if content.endswith(".railway.app"):
        return "railway"
    return "unknown"


def point_dns_at_tunnel() -> None:
    run(["cloudflared", "tunnel", "route", "dns", "--overwrite-dns", TUNNEL, HOST])
    note(f"{HOST} now points at the {TUNNEL} tunnel")


def point_dns_at_railway() -> None:
    target = RAILWAY_CNAME
    status = run(["railway", "domain", "status", HOST, "--service", RAILWAY_API])
    match = re.search(r"CNAME\s+\S+\s+(\S+\.railway\.app)", status)
    if match:
        target = match.group(1)
    base, auth = cloudflare()
    record = dns_record()
    # Unproxied, as Railway needs to see the request to serve its certificate.
    body = {"type": "CNAME", "name": HOST, "content": target, "proxied": False, "ttl": 60}
    if record and record["type"] == "CNAME":
        http_json(f"{base}/{record['id']}", method="PUT", body=body, headers=auth)
    else:
        if record:
            http_json(f"{base}/{record['id']}", method="DELETE", headers=auth)
        http_json(base, method="POST", body=body, headers=auth)
    note(f"{HOST} now points at Railway ({target})")


def wait_public(side: str, hub: str, minutes: int = 6) -> None:
    """Wait until the public name answers from `side`. Caches may lag a DNS change."""
    deadline = time.time() + minutes * 60
    while time.time() < deadline:
        try:
            body, headers = http_json(f"https://{HOST}/v1/health", timeout=10)
            names = {k.lower() for k in headers}
            answered = "railway" if any(n.startswith("x-railway") for n in names) else (
                "selfhost" if "cf-ray" in names else "unknown")
            if answered == side and (body.get("hubAddress") or "").lower() == hub.lower():
                note(f"https://{HOST} is answering from {label(side)}")
                return
        except (urllib.error.URLError, OSError, ValueError):
            pass
        time.sleep(10)
    note(f"https://{HOST} is not answering from {label(side)} yet. DNS has changed; "
         "caches can take a few more minutes. Check it again shortly.")


def label(side: str) -> str:
    return {"selfhost": "this machine", "railway": "Railway"}.get(side, "an unknown target")


# This machine's database.

def container_psql(container: str, sql: str) -> str:
    return run(["docker", "exec", "-i", container, "psql", "-h", "127.0.0.1", "-U", "staq", "-d", "staq",
                "-At", "-q", "-v", "ON_ERROR_STOP=1"], input=sql.encode())


def container_counts(container: str) -> dict[str, int]:
    return parse_counts(container_psql(container, COUNTS_SQL))


def local_psql(sql: str) -> str:
    return container_psql(LOCAL_DB, sql)


def local_counts() -> dict[str, int]:
    return container_counts(LOCAL_DB)


def local_dump() -> bytes:
    return run(["docker", "exec", LOCAL_DB, "pg_dump", "-U", "staq", "-d", "staq",
                "--data-only", "--no-owner", "--no-privileges", "--schema=public"]).encode()


def local_running() -> bool:
    proc = subprocess.run(["docker", "inspect", "-f", "{{.State.Health.Status}}", LOCAL_DB],
                          capture_output=True)
    return proc.stdout.decode().strip() == "healthy"


def wait_local_db() -> None:
    for _ in range(60):
        if local_running():
            return
        time.sleep(2)
    raise Fail(f"{LOCAL_DB} did not become healthy")


# Railway. Commands run inside the Postgres service over `railway ssh`. Every
# script is sent base64 encoded, so nothing in it can be mangled by quoting,
# and its output is fenced by markers, so banners and terminal line endings
# cannot corrupt what comes back.

_ssh_mode: str | None = None


def railway(*args: str) -> str:
    return run(["railway", *args])


def ssh_identity() -> list[str]:
    # A key can belong to only one Railway account, and the usual key is taken
    # by another one, so this account has its own. Passed explicitly because
    # Railway's agent-based path is unreliable.
    key = Path.home() / ".ssh/id_ed25519_railway"
    return ["-i", str(key)] if key.exists() else []


def remote_sh(script: str, *, timeout: int = 600) -> tuple[int, str]:
    global _ssh_mode
    fence = f"__STAQ_{secrets.token_hex(4)}__"
    full = f"echo {fence}BEGIN\n(\n{script}\n)\nrc=$?\necho\necho {fence}END $rc\n"
    inner = f"echo {base64.b64encode(full.encode()).decode()}|base64 -d|sh"
    # Whether `railway ssh` passes a command through as argv or joins it into
    # one shell line is not documented; the first call finds out.
    for mode in [_ssh_mode] if _ssh_mode else ["argv", "joined"]:
        args = ["sh", "-c", inner] if mode == "argv" else [f"sh -c '{inner}'"]
        # No terminal: given one, `railway ssh` stops to ask questions and the
        # script hangs with the terminal left in raw mode.
        proc = subprocess.run(["railway", "ssh", "--service", RAILWAY_DB, *ssh_identity(), *args],
                              stdin=subprocess.DEVNULL, capture_output=True, timeout=timeout)
        out = proc.stdout.decode(errors="replace").replace("\r", "")
        match = re.search(rf"{fence}BEGIN\n(.*)\n{fence}END (\d+)", out, re.S)
        if match:
            _ssh_mode = mode
            return int(match.group(2)), match.group(1)
        if "SSH key" in out + proc.stderr.decode(errors="replace"):
            raise SshNotSetUp("Railway has no SSH key registered for you. Run "
                              "`railway ssh keys add` once, then run this again")
    detail = proc.stderr.decode(errors="replace").strip().splitlines()[-3:]
    raise Fail("could not run a command in Railway's Postgres over `railway ssh`: " + " | ".join(detail))


PSQL = ('export PGPASSWORD="${PGPASSWORD:-$POSTGRES_PASSWORD}"\n'
        'psql -U "${PGUSER:-postgres}" -d "${PGDATABASE:-railway}"')


def remote_psql(sql: str) -> str:
    code, out = remote_sh(f"{PSQL} -At -q -v ON_ERROR_STOP=1 <<'__STAQ_SQL__'\n{sql}\n__STAQ_SQL__")
    if code != 0:
        raise Fail(f"psql on Railway exited {code}: {out.strip()[-300:]}")
    return out


def remote_counts() -> dict[str, int]:
    return parse_counts(remote_psql(COUNTS_SQL))


def remote_dump() -> bytes:
    code, out = remote_sh(
        'export PGPASSWORD="${PGPASSWORD:-$POSTGRES_PASSWORD}"\n'
        'pg_dump -U "${PGUSER:-postgres}" -d "${PGDATABASE:-railway}" --data-only --no-owner '
        "--no-privileges --schema=public > /tmp/staq-dump.sql || exit 1\n"
        "gzip -c /tmp/staq-dump.sql | base64 -w0\necho\nsha256sum /tmp/staq-dump.sql\n"
        "rm -f /tmp/staq-dump.sql")
    lines = [l.strip() for l in out.splitlines() if l.strip()]
    if code != 0 or len(lines) < 2:
        raise Fail(f"pg_dump on Railway failed: {out.strip()[-300:]}")
    dump = gzip.decompress(base64.b64decode(lines[-2]))
    if sha256(dump) != lines[-1].split()[0]:
        raise Fail("the dump from Railway arrived damaged (checksum mismatch)")
    return dump


def remote_restore(sql: bytes) -> None:
    payload = base64.b64encode(gzip.compress(sql)).decode()
    remote_sh("rm -f /tmp/staq-restore.b64")
    chunk = 24_000
    for start in range(0, len(payload), chunk):
        code, _ = remote_sh(f"printf %s {payload[start:start + chunk]} >> /tmp/staq-restore.b64")
        if code != 0:
            raise Fail("uploading the dump to Railway failed")
    code, out = remote_sh(
        "base64 -d /tmp/staq-restore.b64 | gunzip > /tmp/staq-restore.sql || exit 1\n"
        "sha256sum /tmp/staq-restore.sql")
    if code != 0 or sha256(sql) not in out:
        raise Fail("the dump arrived on Railway damaged (checksum mismatch)")
    code, out = remote_sh(f"{PSQL} -q -v ON_ERROR_STOP=1 -f /tmp/staq-restore.sql\n"
                          "rc=$?\nrm -f /tmp/staq-restore.*\nexit $rc")
    if code != 0:
        raise Fail(f"restoring into Railway failed and was rolled back: {out.strip()[-300:]}")


def deployment(service: str) -> tuple[str | None, str | None]:
    listed = json.loads(railway("deployment", "list", "--service", service, "--json", "--limit", "1"))
    return (listed[0]["id"], listed[0]["status"]) if listed else (None, None)


def railway_running(service: str) -> bool:
    return deployment(service)[1] == "SUCCESS"


def railway_start(service: str) -> None:
    before, _ = deployment(service)
    railway("redeploy", "--service", service, "--from-source", "-y")
    note(f"Railway is deploying {service}; this takes a few minutes")
    deadline = time.time() + 15 * 60
    last = None
    while time.time() < deadline:
        time.sleep(10)
        current, status = deployment(service)
        if current == before:
            continue
        if status != last:
            note(f"{service}: {status}")
            last = status
        if status == "SUCCESS":
            return
        if status == "NEEDS_APPROVAL":
            raise Fail(f"Railway is holding the {service} deploy for approval. "
                       "Approve it in the Railway dashboard, then run this again")
        if status in ("FAILED", "CRASHED", "REMOVED", "SKIPPED"):
            raise Fail(f"Railway's {service} deploy ended {status}; see `railway logs --service {service}`")
    raise Fail(f"Railway's {service} deploy did not finish within 15 minutes")


def railway_stop(service: str) -> None:
    railway("down", "--service", service, "-y")
    note(f"Railway {service} stopped")


def wait_remote_db() -> None:
    last = "no answer"
    for _ in range(24):
        try:
            code, out = remote_sh('pg_isready -U "${PGUSER:-postgres}"', timeout=60)
            if code == 0:
                return
            last = out.strip()
        except SshNotSetUp:
            raise
        except (Fail, subprocess.TimeoutExpired) as error:
            last = str(error)
        time.sleep(5)
    raise Fail(f"Railway's Postgres did not start accepting connections ({last})")


# Moving data. The dump is data only: each side creates its own tables from
# schema.sql. The restore runs as one transaction that empties the target first,
# so it either fully replaces the target or changes nothing.

def parse_counts(out: str) -> dict[str, int]:
    return {t: int(c) for t, c in (l.split("|") for l in out.splitlines() if "|" in l)}


def sha256(data: bytes) -> str:
    import hashlib
    return hashlib.sha256(data).hexdigest()


def restore_script(dump: bytes, tables: list[str]) -> bytes:
    # Postgres 18 pg_dump fences its output with \restrict lines that only a
    # matching psql understands; they guard interactive use and are safe to drop.
    kept = [l for l in dump.decode().splitlines(keepends=True)
            if not l.startswith(("\\restrict", "\\unrestrict", "SET transaction_timeout"))]
    head = "BEGIN;\nTRUNCATE " + ", ".join(f"public.{t}" for t in tables) + ";\n"
    return (head + "".join(kept) + "COMMIT;\n").encode()


def backup(name: str, dump: bytes) -> Path:
    BACKUPS.mkdir(exist_ok=True)
    (BACKUPS / ".gitignore").write_text("*\n")
    path = BACKUPS / f"{datetime.now():%Y%m%d-%H%M%S}-{name}.sql.gz"
    partial = path.with_suffix(".partial")
    partial.touch(mode=0o600)
    partial.write_bytes(gzip.compress(dump))
    partial.replace(path)
    note(f"backed up to {path.relative_to(REPO)}")
    return path


def check_copy(source: dict[str, int], target: dict[str, int]) -> None:
    wrong = [f"{t}: {n} vs {target.get(t)}" for t, n in source.items() if target.get(t) != n]
    if wrong:
        raise Fail("the copy does not match the source: " + ", ".join(wrong))
    note(f"copied {sum(source.values())} rows across {len(source)} tables, every count matches")


# The two directions.

def to_selfhost(side: str) -> None:
    env = read_env(ENV_FILE)
    hub = env["STAQ_HUB_ADDRESS"]
    step("Checking the hub this machine will use")
    if not hub_has_code(hub, env["BASE_RPC_PRIMARY"]):
        raise Fail(f"STAQ_HUB_ADDRESS {hub} in {ENV_FILE.name} has no contract on Base")
    note(f"{hub} is a deployed contract")

    step("Starting the database on this machine")
    run(COMPOSE + ["up", "-d", "db"])
    wait_local_db()
    local_psql(SCHEMA.read_text())
    local = local_counts()

    # Bring Railway's data over when Railway was serving, or when this machine
    # has none yet.
    if side == "railway" or sum(local.values()) == 0:
        step("Bringing the data over from Railway")
        started_db = None
        if not railway_running(RAILWAY_DB):
            railway_start(RAILWAY_DB)
            started_db = ("stop Railway's Postgres again", lambda: railway_stop(RAILWAY_DB))
            undo.append(started_db)
        wait_remote_db()
        if side == "railway" and railway_running(RAILWAY_API):
            # Freeze writes on Railway so nothing lands there after the dump.
            railway_stop(RAILWAY_API)
            undo.append(("restart Railway's API", lambda: railway_start(RAILWAY_API)))
        source = remote_counts()
        if sum(source.values()) == 0:
            note("Railway's database is empty; nothing to bring over")
        else:
            if sum(local.values()):
                backup("selfhost-before-import", local_dump())
            dump = remote_dump()
            backup("railway", dump)
            local_psql(restore_script(dump, sorted(local)).decode())
            check_copy(source, local_counts())
        if started_db:
            undo.remove(started_db)
            railway_stop(RAILWAY_DB)

    step("Starting the API and the tunnel on this machine")
    run(COMPOSE + ["up", "-d", "--build", "api", "tunnel"], timeout=1800)
    wait_healthy(LOCAL_HEALTH, hub)

    if side != "selfhost":
        step(f"Pointing {HOST} at this machine")
        point_dns_at_tunnel()
    undo.clear()
    wait_public("selfhost", hub)

    step("Stopping Railway so only one API is live")
    for service in (RAILWAY_API, RAILWAY_DB):
        if railway_running(service):
            railway_stop(service)
        else:
            note(f"Railway {service} was already stopped")
    note("Railway's database volume is kept, so switching back loses nothing")


def to_railway(side: str) -> None:
    hub = read_env_kv(railway("variables", "--service", RAILWAY_API, "--kv")).get("STAQ_HUB_ADDRESS", "")
    step("Checking the hub Railway will use")
    if not hub or not hub_has_code(hub, read_env(ENV_FILE)["BASE_RPC_PRIMARY"]):
        raise Fail(f"Railway's STAQ_HUB_ADDRESS ({hub or 'unset'}) has no contract on Base")
    note(f"{hub} is a deployed contract")
    if (ahead := subprocess.run(["git", "-C", str(REPO), "rev-list", "--count", "origin/master..HEAD"],
                                capture_output=True).stdout.decode().strip()) not in ("", "0"):
        note(f"note: Railway builds from GitHub, and {ahead} local commit(s) are not pushed")

    step("Starting Railway's database")
    if not railway_running(RAILWAY_DB):
        railway_start(RAILWAY_DB)
    wait_remote_db()

    if side == "selfhost" and local_running():
        local = local_counts()
        if sum(local.values()) == 0:
            note("this machine's database is empty; Railway keeps the data it has")
        else:
            step("Carrying the data to Railway")
            # Freeze writes here so nothing lands after the dump.
            run(COMPOSE + ["stop", "api"])
            undo.append(("restart the API on this machine", lambda: run(COMPOSE + ["start", "api"])))
            local = local_counts()
            code, out = remote_sh(f"{PSQL} -q -v ON_ERROR_STOP=1 <<'__STAQ_SQL__'\n"
                                  f"{SCHEMA.read_text()}\n__STAQ_SQL__")
            if code != 0:
                raise Fail(f"applying the schema on Railway failed: {out.strip()[-300:]}")
            target = remote_counts()
            if sum(target.values()):
                backup("railway-before-export", remote_dump())
            dump = local_dump()
            backup("selfhost", dump)
            remote_restore(restore_script(dump, sorted(target)))
            check_copy(local, remote_counts())

    step("Starting Railway's API")
    if not railway_running(RAILWAY_API):
        railway_start(RAILWAY_API)
    wait_healthy(RAILWAY_HEALTH, hub, minutes=8)

    if side != "railway":
        step(f"Pointing {HOST} at Railway")
        point_dns_at_railway()
    undo.clear()
    wait_public("railway", hub)

    step("Stopping the stack on this machine")
    run(COMPOSE + ["stop"])
    note("stopped; containers and the database volume are kept for switching back")


def dump_counts(dump: bytes) -> dict[str, int]:
    counts: dict[str, int] = {}
    table = None
    for line in dump.decode().split("\n"):
        if table is not None:
            if line == "\\.":
                table = None
            else:
                counts[table] += 1
        elif match := re.match(r"COPY public\.(\w+) .*FROM stdin;$", line):
            table = match.group(1)
            counts[table] = 0
    if table is not None:
        raise Fail(f"the backup ends in the middle of table {table}")
    return counts


def dump_hub(dump: bytes) -> str:
    first = dump.decode().split("\n", 1)[0]
    return first.removeprefix(HUB_LINE).strip() if first.startswith(HUB_LINE) else ""


def railway_backups() -> list[Path]:
    return sorted(BACKUPS.glob("*-railway.sql.gz"))


def read_backup(path: Path) -> bytes:
    try:
        return gzip.decompress(path.read_bytes())
    except (OSError, EOFError) as error:
        raise Fail(f"{path.name} cannot be read: {error}")


def newest_backup() -> tuple[Path, bytes, dict[str, int]]:
    paths = railway_backups()
    if not paths:
        raise Fail(f"there is no Railway backup in {BACKUPS}")
    dump = read_backup(paths[-1])
    counts = dump_counts(dump)
    if sum(counts.values()) == 0:
        raise Fail(f"{paths[-1].name} holds no rows")
    return paths[-1], dump, counts


def describe_backup(path: Path, counts: dict[str, int]) -> None:
    taken = datetime.strptime(path.name[:15], "%Y%m%d-%H%M%S")
    hours = (datetime.now() - taken).total_seconds() / 3600
    note(f"{path.name}, taken {hours:.1f} hours ago")
    note(", ".join(f"{table} {count}" for table, count in sorted(counts.items())))


def back_up_railway() -> None:
    step("Backing up Railway's database")
    body, _ = http_json(RAILWAY_HEALTH)
    hub = body.get("hubAddress") or ""
    dump = remote_dump()
    counts = dump_counts(dump)
    if sum(counts.values()) == 0:
        raise Fail("Railway's database came back empty, so no backup was kept")
    describe_backup(backup("railway", f"{HUB_LINE}{hub}\n".encode() + dump), counts)
    for old in railway_backups()[:-BACKUPS_KEPT]:
        old.unlink()


def restore_backup_into(container: str, dump: bytes, counts: dict[str, int]) -> None:
    container_psql(container, SCHEMA.read_text())
    container_psql(container, restore_script(dump, sorted(container_counts(container))).decode())
    check_copy(counts, container_counts(container))


def check_newest_backup() -> None:
    step("Restoring the newest backup into a temporary database")
    path, dump, counts = newest_backup()
    describe_backup(path, counts)
    container = f"staq-backup-check-{secrets.token_hex(4)}"
    run(["docker", "run", "-d", "--rm", "--name", container, "-e", "POSTGRES_USER=staq",
         "-e", "POSTGRES_DB=staq", "-e", f"POSTGRES_PASSWORD={secrets.token_hex(16)}", POSTGRES_IMAGE])
    try:
        for attempt in range(60):
            try:
                container_psql(container, "select 1")
                break
            except Fail:
                time.sleep(1)
        else:
            raise Fail("the temporary database did not start")
        restore_backup_into(container, dump, counts)
    finally:
        subprocess.run(["docker", "rm", "-f", container], capture_output=True)
    note("this backup can be restored")


def answering(url: str) -> bool:
    """True when STAQ's API replies at all, even to say it is unwell: it may still be saving."""
    try:
        body, _ = http_json(url, timeout=10)
    except urllib.error.HTTPError as error:
        try:
            body = json.loads(error.read())
        except (OSError, ValueError):
            return False
    except (OSError, ValueError):
        return False
    return isinstance(body, dict) and "hubAddress" in body


def refuse_if_live(tries: int = 3, wait: int = 10) -> None:
    for attempt in range(tries):
        if attempt:
            time.sleep(wait)
        for url in (RAILWAY_HEALTH, f"https://{HOST}/v1/health"):
            if answering(url):
                raise Fail(f"{url} is answering. Two live databases would lose saves. "
                           "Run this without `recover` to move the API with its latest data")


def confirm_recovery() -> None:
    print("\nAnything written on Railway after this backup will be missing here.")
    print("If Railway's database still works, stop and run this without `recover` instead.")
    if input('Type "recover" to serve from this backup: ').strip() != "recover":
        raise KeyboardInterrupt


def recover() -> None:
    env = read_env(ENV_FILE)
    hub = env["STAQ_HUB_ADDRESS"]
    if serving_side() == "selfhost":
        raise Fail(f"{HOST} already points at a self-hosted machine")
    step("Checking that the live API is really down")
    refuse_if_live()
    note("neither Railway nor the public address answers")

    step("Reading the newest backup")
    path, dump, counts = newest_backup()
    describe_backup(path, counts)
    if dump_hub(dump).lower() != hub.lower():
        raise Fail(f"the backup is for hub {dump_hub(dump) or 'unknown'}, but {ENV_FILE.name} has {hub}")
    if not hub_has_code(hub, env["BASE_RPC_PRIMARY"]):
        raise Fail(f"STAQ_HUB_ADDRESS {hub} in {ENV_FILE.name} has no contract on Base")
    confirm_recovery()

    step("Restoring it into this machine's database")
    run(COMPOSE + ["up", "-d", "db"])
    wait_local_db()
    local_psql(SCHEMA.read_text())
    if sum(local_counts().values()):
        backup("selfhost-before-recovery", local_dump())
    restore_backup_into(LOCAL_DB, dump, counts)

    step("Starting the API and the tunnel on this machine")
    run(COMPOSE + ["up", "-d", "--build", "api", "tunnel"], timeout=1800)
    wait_healthy(LOCAL_HEALTH, hub)

    step("Checking once more that Railway has not come back")
    refuse_if_live(tries=1)
    step(f"Pointing {HOST} at this machine")
    point_dns_at_tunnel()
    wait_public("selfhost", hub)
    note("When Railway is back, run this script with no command and answer n to return. "
         "It backs up Railway's copy, then replaces it with this one")


def read_env_kv(text: str) -> dict[str, str]:
    return {k: v for k, _, v in (l.partition("=") for l in text.splitlines()) if k}


def require_tools(*tools: str) -> None:
    missing = [t for t in tools if not shutil.which(t)]
    if missing:
        raise Fail("missing tools: " + ", ".join(missing))


def require_selfhost_files() -> None:
    for path in (ENV_FILE, CLOUDFLARED / "cert.pem", CLOUDFLARED / "config.yml"):
        if not path.exists():
            raise Fail(f"{path} is missing")


def require_railway_login() -> None:
    # Retried once: the CLI occasionally fails a check while refreshing its token.
    for attempt in range(2):
        if subprocess.run(["railway", "whoami"], capture_output=True).returncode == 0:
            break
        time.sleep(3)
    else:
        raise Fail("not logged in to Railway; run `railway login` first")


def preflight() -> None:
    require_tools("docker", "cloudflared", "railway", "git")
    require_selfhost_files()
    require_railway_login()


def show_status() -> str:
    side = serving_side()
    step("Where things stand")
    note(f"{HOST} points at: {label(side)}")
    note(f"this machine's stack: {'running' if local_running() else 'stopped'}")
    for service in (RAILWAY_API, RAILWAY_DB):
        note(f"Railway {service}: {deployment(service)[1] or 'never deployed'}")
    return side


def ask() -> bool:
    print(f"\nServe {HOST} from this machine?")
    print("  y  self-host: run the API here, bring the data over, point DNS at the tunnel, stop Railway")
    print("  n  Railway:   start Railway, carry the data back, point DNS at Railway, stop this machine")
    while True:
        answer = input("[y/n] ").strip().lower()
        if answer in ("y", "yes"):
            return True
        if answer in ("n", "no"):
            return False


def backup_command() -> None:
    require_tools("railway")
    require_railway_login()
    back_up_railway()


def check_backup_command() -> None:
    require_tools("docker")
    check_newest_backup()


def recover_command() -> None:
    require_tools("docker", "cloudflared")
    require_selfhost_files()
    recover()


COMMANDS = {"backup": backup_command, "check-backup": check_backup_command, "recover": recover_command}


def run_command(name: str) -> None:
    if name not in COMMANDS:
        sys.exit(f"Unknown command {name}. Use one of: {', '.join(COMMANDS)}")
    try:
        COMMANDS[name]()
    except (KeyboardInterrupt, EOFError):
        sys.exit("\nCancelled.")
    except (Fail, OSError, ValueError, KeyError, subprocess.TimeoutExpired) as error:
        sys.exit(f"\nStopped: {error}")
    print("\nDone.")


def main() -> None:
    if len(sys.argv) > 1:
        run_command(sys.argv[1])
        return
    try:
        preflight()
        side = show_status()
        choice = ask()
    except (KeyboardInterrupt, EOFError):
        print("\nCancelled. Nothing was changed.")
        return
    except Fail as error:
        sys.exit(f"\nStopped before changing anything: {error}")

    try:
        to_selfhost(side) if choice else to_railway(side)
    except (Fail, KeyboardInterrupt, subprocess.TimeoutExpired) as error:
        print(f"\nStopped: {error or 'interrupted'}")
        for what, action in reversed(undo):
            print(f"==> Putting things back: {what}")
            try:
                action()
            except Exception as again:
                print(f"    could not {what}: {again}. Do it by hand.")
        print(f"DNS still points at {label(serving_side())}. Backups, if any, are in {BACKUPS.relative_to(REPO)}.")
        sys.exit(1)

    print(f"\nDone. {HOST} is served from {label('selfhost' if choice else 'railway')}.")


if __name__ == "__main__":
    main()
