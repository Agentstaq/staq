"""Send one prompt to the Bankr agent and wait for the answer.

Usage: python3 bankr.py "<prompt>" [threadId]
The API key is read from the repo's .env and never printed.
"""
import json
import sys
import time
import urllib.request

ENV = "/home/fareed/Documents/staq/.env"
BASE = "https://api.bankr.bot"


def key() -> str:
    for line in open(ENV):
        if line.startswith("BANKR_API_KEY="):
            return line.split("=", 1)[1].strip().strip('"')
    raise SystemExit("BANKR_API_KEY missing")


def call(method: str, path: str, body: dict | None = None) -> dict:
    data = None if body is None else json.dumps(body).encode()
    request = urllib.request.Request(
        BASE + path,
        data=data,
        method=method,
        headers={"X-API-Key": key(), "content-type": "application/json"},
    )
    with urllib.request.urlopen(request, timeout=60) as response:
        return json.loads(response.read())


def main() -> None:
    body = {"prompt": sys.argv[1]}
    if len(sys.argv) > 2:
        body["threadId"] = sys.argv[2]
    job = call("POST", "/agent/prompt", body)
    job_id = job.get("jobId")
    print("job", job_id, "thread", job.get("threadId"), flush=True)
    for _ in range(120):
        time.sleep(5)
        status = call("GET", f"/agent/job/{job_id}")
        if status.get("status") in ("completed", "failed", "cancelled"):
            print(json.dumps(status, indent=1)[:6000])
            return
    print("timed out waiting for job", job_id)


main()
