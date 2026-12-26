"""STAQ Cluster Telegram Notifier.

Sends real-time alerts and periodic reports to the team Telegram group chat:
0. Live API down or recovered, and backups that stopped
1. Fastest PC changed (information only: live traffic does not move)
2. Node Down Alert (e.g. PC lost power, closed laptop, or internet dropped)
3. Node Recovery Alert (e.g. PC back online and healthy)
4. 6-Hour Periodic Leaderboard (fastest server and cluster summary)

Configuration:
Reads TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID from .env or cluster_config.json.
Uses standard library urllib (zero external dependencies).
Non-blocking background dispatch so network latency never blocks the coordinator.
"""

import json
import os
import threading
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone, timedelta
from typing import Any, Dict, List, Optional


WAT = timezone(timedelta(hours=1))


class TelegramNotifier:
    def __init__(self, bot_token: Optional[str] = None, chat_id: Optional[str] = None):
        self.bot_token = bot_token or os.getenv("TELEGRAM_BOT_TOKEN", "")
        self.chat_id = chat_id or os.getenv("TELEGRAM_CHAT_ID", "")
        self.last_periodic_report = time.time()
        self.report_interval = 6 * 3600  # 6 hours in seconds

    @property
    def is_configured(self) -> bool:
        return bool(self.bot_token and self.chat_id)

    def _format_time(self, timestamp: Optional[float] = None) -> str:
        ts = timestamp or time.time()
        dt = datetime.fromtimestamp(ts, tz=WAT)
        return dt.strftime("%Y-%m-%d %I:%M:%S %p WAT")

    def send_message(self, text: str, parse_mode: str = "HTML") -> None:
        """Dispatches message to Telegram in background thread."""
        if not self.is_configured:
            return

        def _send():
            url = f"https://api.telegram.org/bot{self.bot_token}/sendMessage"
            payload = json.dumps({
                "chat_id": self.chat_id,
                "text": text,
                "parse_mode": parse_mode,
                "disable_web_page_preview": True
            }).encode("utf-8")

            try:
                req = urllib.request.Request(
                    url,
                    data=payload,
                    headers={"Content-Type": "application/json"}
                )
                with urllib.request.urlopen(req, timeout=5.0) as resp:
                    pass
            except Exception as e:
                print(f"[TELEGRAM WARNING] Failed to send alert: {e}", flush=True)

        threading.Thread(target=_send, daemon=True).start()

    def notify_live_api_down(self) -> None:
        self.send_message(
            f"🚨 <b>STAQ LIVE API IS DOWN</b>\n"
            f"⏰ <b>Time:</b> {self._format_time()}\n\n"
            f"New automatic saves are waiting. Savings are safe on chain.\n\n"
            f"1. Check Railway's status and logs first. Most outages end there.\n"
            f"2. If Railway's database still works, run on the backup PC:\n"
            f"<code>python3 infra/selfhost/switch.py</code>\n"
            f"3. Only if Railway cannot be reached at all:\n"
            f"<code>python3 infra/selfhost/switch.py recover</code>\n\n"
            f"Nothing switches by itself. Agree here on who does it."
        )

    def notify_live_api_recovered(self) -> None:
        self.send_message(
            f"✅ <b>STAQ LIVE API IS BACK</b>\n"
            f"⏰ <b>Time:</b> {self._format_time()}"
        )

    def notify_backup_stale(self, node_name: str, age_hours: float) -> None:
        self.send_message(
            f"⚠️ <b>STAQ BACKUPS HAVE STOPPED</b>\n"
            f"⏰ <b>Time:</b> {self._format_time()}\n\n"
            f"The newest backup on <code>{node_name}</code> is {age_hours:.0f} hours old. Run there:\n"
            f"<code>python3 infra/selfhost/switch.py backup</code>"
        )

    def notify_leader_switch(
        self,
        prev_leader: Optional[str],
        new_leader: str,
        reason: str,
        score: Optional[float] = None,
        all_nodes: Optional[List[dict]] = None
    ) -> None:
        """Sends alert when primary leader changes."""
        time_str = self._format_time()
        lines = [
            "🔄 <b>STAQ CLUSTER: FASTEST PC CHANGED</b>",
            f"⏰ <b>Time:</b> {time_str}",
            "",
            f"🔄 <b>Switch:</b> <code>{prev_leader or 'None'}</code> ➡️ <b>{new_leader}</b>",
            f"📋 <b>Reason:</b> {reason}",
            "ℹ️ Information only. Live traffic has not moved.",
        ]
        if score is not None:
            lines.append(f"⚡ <b>Speed Score:</b> {score:.1f} (Lower = Faster)")

        if all_nodes:
            lines.append("")
            lines.append("<b>Current Cluster State:</b>")
            for n in all_nodes:
                status_icon = "🟢" if n.get("is_alive") else "🔴"
                role = n.get("role", "down").lower()
                name = n.get("name", "unknown")
                speed_tag = n.get("speed_tag", "")
                score_val = f"{n['score']:.1f}" if n.get("score") is not None else "--"
                rpc_val = f"{n['rpc_latency_ms']:.1f}ms" if n.get("rpc_latency_ms") is not None else "--"
                if role == "monitor":
                    lines.append(f"⚠️ 👀 <b>{name}</b>: [NOT WORKING - NO DOCKER] (Connected but cannot host server)")
                else:
                    role_icon = "👑 " if role == "primary" else ""
                    lines.append(f"{status_icon} {role_icon}<b>{name}</b>: [{speed_tag}] Score {score_val} | RPC {rpc_val}")

        self.send_message("\n".join(lines))

    def notify_node_down(self, node_name: str, reason: str = "Missed heartbeats / Unreachable") -> None:
        """Sends alert when a node goes offline."""
        time_str = self._format_time()
        msg = (
            f"⚠️ <b>STAQ CLUSTER: NODE DOWN ALERT</b>\n"
            f"⏰ <b>Time:</b> {time_str}\n\n"
            f"🔴 <b>Node:</b> <code>{node_name}</code> is unreachable!\n"
            f"📋 <b>Details:</b> {reason}\n"
            f"🛡️ <i>Live traffic does not depend on this PC unless you switched the API to it.</i>"
        )
        self.send_message(msg)

    def notify_node_recovered(self, node_name: str, score: Optional[float] = None) -> None:
        """Sends alert when a previously offline node comes back online."""
        time_str = self._format_time()
        score_txt = f" (Score: {score:.1f})" if score is not None else ""
        msg = (
            f"✅ <b>STAQ CLUSTER: NODE RECOVERED</b>\n"
            f"⏰ <b>Time:</b> {time_str}\n\n"
            f"🟢 <b>Node:</b> <code>{node_name}</code> is back online{score_txt}."
        )
        self.send_message(msg)

    def check_and_send_periodic_report(self, cluster_status: dict) -> None:
        """Checks if 6 hours have passed, and if so, sends the 6-hour summary report."""
        now = time.time()
        if now - self.last_periodic_report < self.report_interval:
            return

        self.last_periodic_report = now
        time_str = self._format_time(now)
        active_leader = cluster_status.get("active_leader", "None")

        lines = [
            "📊 <b>STAQ 6-HOUR CLUSTER PERFORMANCE REPORT</b>",
            f"⏰ <b>Time:</b> {time_str}",
            "",
            f"👑 <b>Current Fastest Server:</b> <code>{active_leader}</code>",
            "",
            "<b>Node Speed Leaderboard:</b>"
        ]

        nodes = cluster_status.get("nodes", [])
        for n in nodes:
            name = n.get("name", "unknown")
            is_alive = n.get("is_alive", False)
            role = n.get("role", "down").upper()
            speed_tag = n.get("speed_tag", "OFFLINE")
            score = f"{n['score']:.1f}" if n.get("score") is not None else "--"
            rpc = f"{n['rpc_latency_ms']:.1f} ms" if n.get("rpc_latency_ms") is not None else "--"
            api = f"{n['api_latency_ms']:.1f} ms" if n.get("api_latency_ms") is not None else "--"
            load = f"{n['cpu_load']:.2f}" if n.get("cpu_load") is not None else "--"

            if role == "MONITOR":
                lines.append(f"⚠️ 👀 <b>{name}</b> (MONITOR ONLY) -- <b>[NOT WORKING: NO DOCKER]</b>")
                lines.append("   └ <i>Docker is not running. This PC is observing but cannot serve traffic.</i>")
            else:
                icon = "🟢" if is_alive else "🔴"
                crown = "👑 " if role == "PRIMARY" else ""
                lines.append(f"{icon} {crown}<b>{name}</b> ({role}) -- <b>[{speed_tag}]</b>")
                if is_alive:
                    lines.append(f"   └ Score: <b>{score}</b> | RPC: {rpc} | API: {api} | CPU: {load}")
                else:
                    lines.append("   └ Status: Offline")

        lines.append("")
        lines.append("💡 <i>Speed ranking only. The PCs do not copy data between each other.</i>")

        self.send_message("\n".join(lines))
