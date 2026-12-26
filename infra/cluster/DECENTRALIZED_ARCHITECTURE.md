# STAQ Self-Hosting Cluster

## 1. What it does

**Railway serves `api.agentstaq.xyz`.** Three PCs, `fareed-pc`, `kabeer-pc` and
`cmg-pc`, stand by. The coordinator on each one:

1. Measures its own speed and ranks the three PCs.
2. Watches the public API and tells the team on Telegram when it goes down.
3. Warns when the backups on its PC have stopped.

**It never moves live traffic and never changes a database.** The PCs don't copy data
between each other. A person moves the API, as described in section 4. The reasons are
in [ADR 0028](../../docs/adr/0028-a-person-moves-the-live-api.md).

---

## 2. Network Mesh

The PCs talk over a private Tailscale network and sign their heartbeats with the
`auth_secret` in `cluster_config.json`, which is never committed.

### 2.1 Mesh IP Allocation
Each node is assigned a stable internal IP address on the private mesh overlay:
- `fareed-pc`: `100.64.0.1` (Cluster Gossip Port: `3101`, API Port: `3000`, DB Port: `5432`)
- `kabeer-pc`: `100.64.0.2` (Cluster Gossip Port: `3101`, API Port: `3000`, DB Port: `5432`)
- `cmg-pc`: `100.64.0.3` (Cluster Gossip Port: `3101`, API Port: `3000`, DB Port: `5432`)

---

## 3. Dynamic Speed & Hierarchy Engine

The cluster does not use a rigid static leader. Instead, it uses a **performance-aware dynamic hierarchy** based on real-time empirical benchmarking.

### 3.1 Benchmark Metrics
Every node runs a self-diagnostic cycle every **20 seconds**:
1. **Local API Health & Latency ($L_{\text{api}}$)**:
   Measures time to execute `GET http://127.0.0.1:3000/v1/health` and verify hub contract code.
2. **Upstream Base RPC Latency ($L_{\text{rpc}}$)**:
   Measures time to execute `eth_blockNumber` against the configured Base RPC endpoint.
3. **Database Latency ($L_{\text{db}}$)**:
   Measures query execution time for `SELECT 1` on the local PostgreSQL instance.
4. **System Load Factor ($S_{\text{cpu}}$)**:
   Normalised CPU load average relative to available cores ($0.0 \dots 1.0+$).

### 3.2 Composite Performance Score ($Score$)
The Composite Performance Score is calculated as:
$$Score = (0.35 \times L_{\text{api}}) + (0.35 \times L_{\text{rpc}}) + (0.20 \times L_{\text{db}}) + (0.10 \times S_{\text{cpu}} \times 100)$$

- **Lower Score = Faster, Higher Performance.**
- A machine with faster broadband, lower RPC latency, and idle CPU has a lower score.
- If a machine experiences bandwidth throttling, high CPU load, or RPC degradation, its score increases.

### 3.3 Dynamic Hierarchy & Ranking
Every 20 seconds, nodes exchange signed heartbeat payloads containing their latest benchmark results.
The cluster sorts all **healthy, responding nodes** by $Score$ ascending:

$$\text{Hierarchy} = [\text{Rank 1 (Fastest)}, \text{Rank 2 (Second Fastest)}, \text{Rank 3 (Third Fastest)}]$$

**Rank 1** is shown as `PRIMARY`. It means the fastest PC, not the one serving users.

### 3.4 Docker
A PC without the Docker stack running can't host the API, so it is shown as `MONITOR`
and never ranks first.

### 3.5 Flapping Suppression (Hysteresis)
To prevent constant failover when two machines have nearly identical latencies (e.g. 21ms vs 23ms), a Standby node cannot preempt the current Leader unless:
$$\frac{Score_{\text{leader}} - Score_{\text{challenger}}}{Score_{\text{leader}}} \ge 20\% \quad \text{for 3 consecutive cycles (15s)}$$

This guarantees rock-solid stability during normal operational fluctuations.

---

## 4. When the live API goes down

An alert is sent after three failed checks in a row, about a minute. **Agree in the
group on one person to act.**

1. **Look at Railway first:** its status page, then the API's logs. Redeploying the last
   good version fixes most outages.
2. **Railway's database still works:** on the backup PC, run the command below and
   answer `y`. It brings the latest data across.

   ```bash
   python3 infra/selfhost/switch.py
   ```

3. **Railway can't be reached at all:** serve from the newest backup. Anything saved
   after it is missing.

   ```bash
   python3 infra/selfhost/switch.py recover
   ```

**To go back,** run `switch.py` with no command and answer `n`.

---

## 5. Backups

Pick one PC that is usually on. It needs the Railway CLI, logged in, and the SSH key
that `switch.py` uses. To recover there, it also needs Docker, `.env.selfhost.local`
and the Cloudflare tunnel's files in `~/.cloudflared`.

```bash
python3 infra/selfhost/switch.py backup
python3 infra/selfhost/switch.py check-backup
```

`backup` only reads from Railway. `check-backup` restores the newest one into a
temporary database and deletes it afterwards. To back up every hour, add this to
`crontab -e`, with your own path:

```text
0 * * * * cd /path/to/staq && PATH=$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin python3 infra/selfhost/switch.py backup >> $HOME/staq-backup.log 2>&1
```

The backups hold user data. They stay in `infra/selfhost/backups`, which git ignores.

---

## 6. Implementation Components in this Repository

The cluster infrastructure is structured under `infra/cluster/`:

- `DECENTRALIZED_ARCHITECTURE.md`: This document.
- `cluster_config.json`: Node definitions (`fareed-pc`, `kabeer-pc`, `cmg-pc`), mesh IPs, ports, and metric weights.
- `coordinator.py`: The production cluster daemon:
  - Inter-node gossip & mutual authentication (HMAC-SHA256).
  - Continuous benchmark engine (RPC, API, DB, System).
  - Speed ranking.
  - Live API and backup alerts.
  - Administrative CLI (`status`, `benchmark`, `test-telegram`, `run`).
- `docker-compose.cluster.yml`: Docker Compose service configuration for each cluster node.
- `setup-node.sh`: Automated bootstrap script for onboarding new cluster machines.
- `test_coordinator.py`: Tests for the ranking, the alerts, and that the daemon runs no command.
