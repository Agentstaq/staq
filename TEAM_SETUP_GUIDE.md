# STAQ Decentralized Server -- Complete 3-Node Setup Guide

This guide gives the exact, step-by-step instructions for all three machines:
- **Fareed** (Lagos -- Pop!_OS / Linux)
- **Kabeer** (Ilorin -- Windows 10/11)
- **CMG** (Ilorin -- Linux / Ubuntu / Debian)

---

## How It Works in Simple Terms
- All 3 computers connect into a private network using Tailscale (free).
- Every 5 seconds, each computer tests its own speed (Base blockchain RPC latency, API response time, and CPU load).
- The **fastest active computer** is automatically chosen as the **PRIMARY Leader** to handle live traffic.
- If the leader goes offline (power outage, laptop closed, internet disconnected), the next fastest computer automatically takes over within 15 seconds.

---

## Step 1: Set Up Tailscale (Connecting Lagos & Ilorin)

Tailscale creates a secure, private bridge between Lagos and Ilorin through home routers and telecom networks.

### For Fareed (Network Admin):
1. Go to https://tailscale.com and create a free account (log in with your Google or GitHub).
2. When asked *"What is your primary reason for using Tailscale?"*, select:
   👉 **Personal or at-home use** (then click Next).
3. Install Tailscale on your Pop!_OS machine:
   ```bash
   curl -fsSL https://tailscale.com/install.sh | sh
   sudo tailscale up
   ```
4. A login link will appear in your terminal. Click it in your browser to authorize your machine.
5. Invite Kabeer and CMG:
   - Go to: https://login.tailscale.com/admin/settings/users
   - Click **"Invite users"** and enter Kabeer's and CMG's email addresses (or click **"Generate invite link"** to send them a direct link).

---

## Step 2: Detailed Individual Setup

---

### Machine 1: Fareed (Lagos -- Pop!_OS Linux)

1. **Verify Tailscale is active**:
   ```bash
   tailscale status
   ```
   (You will see your machine listed with a `100.x.y.z` IP).

2. **Open the project folder**:
   ```bash
   cd ~/Documents/staq
   ```

3. **Start the server node**:
   ```bash
   ./start.sh
   ```
   It will automatically identify you as `fareed-pc`, start the gossip daemon on port `3101`, and begin live speed benchmarking against Base mainnet.

---

### Machine 2: Kabeer (Ilorin -- Windows 10 / 11)

1. **Join Tailscale on Windows**:
   - Accept the invite link Fareed sends you via WhatsApp or email.
   - If asked for your reason during sign up, select **"Personal or at-home use"**.
   - Download the Windows installer from: https://tailscale.com/download/windows
   - Run the downloaded installer.
   - Once installed, look at the bottom-right corner of your screen (near the clock, click the little up-arrow `^` in the taskbar).
   - Right-click the Tailscale icon (three white dots) and click **"Log in..."**.
   - Your browser will open. Sign in with the same email you accepted the invite with.
   - Once logged in, Tailscale will show **"Connected"**.

2. **Install Python**:
   - Download Python for Windows from: https://www.python.org/downloads/
   - Run the installer.
   - **CRITICAL STEP**: On the very first screen of the installer, check the checkbox at the bottom that says **"Add Python to PATH"**! (If you miss this, Windows will not know where python is).
   - Click **"Install Now"** and let it finish.

3. **Get the Code & Run**:
   - Open Command Prompt or PowerShell, navigate to the `staq` folder:
     ```cmd
     cd path\to\staq
     git pull
     ```
   - Simply **double-click** the file:
     ```text
     start.bat
     ```
     (Or type `start.bat` in Command Prompt and press Enter).
   - A green console window will open. It will:
     - Check your Python installation.
     - Detect you as `kabeer-pc`.
     - Benchmark your internet speed to Base blockchain.
     - Connect to Fareed (Lagos) and CMG (Ilorin).
     - Show your live ranking.

---

### Machine 3: CMG (Ilorin -- Linux)

1. **Join Tailscale on Linux**:
   - Accept the invite link Fareed sends you.
   - If asked for reason during sign up, select **"Personal or at-home use"**.
   - In your Linux terminal, run:
     ```bash
     curl -fsSL https://tailscale.com/install.sh | sh
     ```
   - Once installed, connect:
     ```bash
     sudo tailscale up
     ```
   - Terminal will print an authentication link: `https://login.tailscale.com/a/xxxxxx`
   - Copy and open that link in your browser to sign in.
   - Run `tailscale status` to confirm you see Fareed and Kabeer listed.

2. **Ensure Python 3 is Available**:
   ```bash
   python3 --version
   ```
   (If not installed: `sudo apt update && sudo apt install -y python3`)

3. **Get the Code & Run**:
   - Navigate to the `staq` directory:
     ```bash
     cd path/to/staq
     git pull
     chmod +x start.sh
     ./start.sh
     ```
   - When prompted:
     ```text
     Who is running this computer?
       1) fareed-pc (Lagos)
       2) cmg-pc (Ilorin)
       3) kabeer-pc (Ilorin)
     ```
   - Type **`2`** and press Enter.
   - Your node will start as `cmg-pc` and immediately join the mesh.

---

## Step 3: Verification (How to Tell Everything is Working)

Once all 3 machines have run their start command, look at the table printed in each person's terminal:

```text
================================================================================
 STAQ DECENTRALIZED CLUSTER STATUS
 Active Primary Leader: fareed-pc
================================================================================
NODE         ROLE       RANK   STATUS   SCORE    API (ms)   RPC (ms)   DB (ms)    LOAD
--------------------------------------------------------------------------------
fareed-pc    PRIMARY    1      ALIVE    48.2     2.1        35.4       1.2        0.15
cmg-pc       STANDBY    2      ALIVE    59.1     3.4        46.0       1.5        0.20
kabeer-pc    STANDBY    3      ALIVE    72.5     4.2        60.1       2.0        0.18
================================================================================
```

- **STATUS = ALIVE**: All 3 nodes are online and exchanging heartbeats every 5 seconds.
- **SCORE**: Dynamic performance score (lower = faster).
- **RANK**:
  - `Rank 1 (PRIMARY)`: The fastest machine currently serving live API requests.
  - `Rank 2 (STANDBY)`: Second fastest, ready to take over in 15 seconds if Rank 1 drops.
  - `Rank 3 (STANDBY)`: Third fastest backup.

---

## Troubleshooting Guide

1. **How do we test if our computers can ping each other?**
   - On Linux (Fareed or CMG): `tailscale ping kabeer-pc` (or `ping 100.x.y.z`)
   - On Windows (Kabeer): in Command Prompt, `tailscale ping fareed-pc` (or `ping 100.x.y.z`)
   - If ping responds, your private tunnel between Lagos and Ilorin is working!

2. **"Address already in use on port 3101"**:
   - You already have an instance running in another terminal window. Close that window or press `Ctrl+C` before running `./start.sh` or `start.bat` again.

3. **"Python was not found" (on Kabeer's Windows)**:
   - Download the Python installer again, click "Modify", and ensure the box **"Add Python to PATH"** is checked. Restart the Command Prompt after installing.

---

## Step 4: Telegram Bot Alerts (Group Chat Notifications)

The cluster includes an automated Telegram bot notifier. It automatically drops messages into your Telegram group chat:
- 🚨 **Server Failover Alert**: Tells the group whenever the server switches to a new machine, with the exact timestamp (WAT) and the reason why.
- ⚠️ **Node Down Alert**: Alerts if a PC loses power or disconnects.
- ✅ **Node Recovered Alert**: Alerts when an offline PC comes back online.
- 📊 **6-Hour Performance Report**: Every 6 hours, posts a leaderboard of all 3 computers showing the fastest server and latency stats.

### How to Enable Telegram Alerts:
1. Message `@BotFather` on Telegram to create a bot (copy the API Token).
2. Add the bot to your team Telegram group chat.
3. Get the group chat ID (using `@RawDataBot` in the group).
4. Put the values into `infra/cluster/cluster_config.json`:
   ```json
   "telegram_bot_token": "YOUR_BOT_TOKEN",
   "telegram_chat_id": "-100XXXXXXXXXX"
   ```
5. Test the bot:
   ```bash
   python3 infra/cluster/coordinator.py test-telegram
   ```
