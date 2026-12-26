# STAQ Decentralized Server -- Complete 3-Node Setup Guide

This guide gives the exact, step-by-step instructions for all three machines:
- **Fareed** (Lagos -- Pop!_OS / Linux)
- **Kabeer** (Ilorin -- Windows 10/11)
- **CMG** (Ilorin -- Linux / Ubuntu / Debian)

---

## How It Works in Simple Terms
- All 3 computers connect into a private network using Tailscale (free).
- Every 20 seconds, each computer tests its own speed (Base blockchain RPC latency, API response time, and CPU load).
- **Railway serves live traffic, not these computers.** They rank their speed, watch the live API and send alerts.
- **Nothing switches by itself.** If the live API goes down, the group gets an alert and one person moves it. The steps are in [the cluster guide](infra/cluster/DECENTRALIZED_ARCHITECTURE.md#4-when-the-live-api-goes-down).
- **CRITICAL: Docker is Mandatory to Host**: To be able to host the API, a PC **must** have Docker running (running PostgreSQL + STAQ API). If Docker is not running, that PC is marked `MONITOR` and **cannot** handle user savings.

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

## Step 2: Machine Setup Guides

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
   It will automatically identify you as `fareed-pc`, start the local Docker containers (Postgres + API), start the gossip daemon on port `3101`, and begin live speed benchmarking against Base mainnet.

---

### Machine 2: Kabeer (Ilorin -- Windows 10 / 11)

#### 1. Join Tailscale on Windows
- Accept the invite link Fareed sends you via WhatsApp or email.
- If asked for your reason during sign up, select **"Personal or at-home use"**.
- Download the Windows installer from: https://tailscale.com/download/windows
- Run the installer.
- Once installed, look at the bottom-right corner of your screen (near the clock, click the little up-arrow `^` in the taskbar).
- Right-click the Tailscale icon (three white dots) and click **"Log in..."**.
- Sign in with your account. Tailscale will now show **"Connected"**.

#### 2. Install Python
- Download Python for Windows from: https://www.python.org/downloads/
- Run the installer.
- **CRITICAL STEP**: On the very first screen of the installer, check the checkbox at the bottom that says **"Add Python to PATH"**!
- Click **"Install Now"** and let it finish.

#### 3. Install Docker Desktop (Required to Host Live Traffic)
Docker allows your Windows PC to run the STAQ API and Database locally so this PC can take over if the team moves the API to it.

1. **Enable WSL2 (Windows Subsystem for Linux)**:
   - Right-click the Start Menu icon, select **"Terminal (Admin)"** or **"PowerShell (Admin)"**.
   - Run this command:
     ```powershell
     wsl --install
     ```
   - If Windows asks you to restart your computer, restart it.
2. **Download & Install Docker Desktop**:
   - Go to: https://www.docker.com/products/docker-desktop/
   - Click **"Download for Windows"**.
   - Run the installer. On the configuration screen, make sure **"Use WSL 2 instead of Hyper-V"** is checked.
   - Click OK and let it finish. Restart your PC if prompted.
3. **Launch Docker Desktop**:
   - Open Docker Desktop from the Start menu.
   - Accept the terms of service.
   - Wait 1-2 minutes until the bottom-left corner of the Docker window shows a green icon with **"Engine running"**.
   - Keep Docker Desktop open in the background.

#### 4. Get the Code & Run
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
  - Detect Python and Docker Desktop.
  - Automatically spin up the local database and API containers.
  - Detect you as `kabeer-pc`.
  - Benchmark your internet speed to Base blockchain.
  - Connect to Fareed (Lagos) and CMG (Ilorin).
  - Show your live ranking as ALIVE and FAST ⚡.

---

### Machine 3: CMG (Ilorin -- Linux / Ubuntu / Debian)

#### 1. Join Tailscale on Linux
- Accept the invite link Fareed sends you.
- If asked for reason during sign up, select **"Personal or at-home use"**.
- In your Linux terminal, run:
  ```bash
  curl -fsSL https://tailscale.com/install.sh | sh
  sudo tailscale up
  ```
- Click the authentication link it prints to sign in.
- Run `tailscale status` to confirm you see Fareed and Kabeer listed.

#### 2. Install Docker & Python 3
1. **Install Python 3**:
   ```bash
   sudo apt update && sudo apt install -y python3 curl git
   ```
2. **Install Docker Engine**:
   ```bash
   curl -fsSL https://get.docker.com | sh
   sudo usermod -aG docker $USER
   ```
3. Apply docker group without rebooting:
   ```bash
   newgrp docker
   ```
4. Test docker:
   ```bash
   docker ps
   ```

#### 3. Get the Code & Run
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
- Your node will automatically boot the local stack, connect to Fareed and Kabeer, and show the live cluster table.

---

## Step 3: Verification (How to Tell Everything is Working)

Once all 3 machines have run their start command, look at the table printed in each person's terminal:

```text
==========================================================================================
 STAQ DECENTRALIZED CLUSTER STATUS (Local Node: fareed-pc)
 Fastest PC (not serving live traffic): kabeer-pc
==========================================================================================
NODE         ROLE       RANK   SPEED        STATUS   SCORE    API (ms)   RPC (ms)   DB (ms)    LOAD
------------------------------------------------------------------------------------------
kabeer-pc    PRIMARY    1      FAST ⚡       ALIVE    578.2    45.0       352.9      12.0       0.20
fareed-pc    STANDBY    2      FAST ⚡       ALIVE    720.7    52.0       384.2      14.0       0.12
cmg-pc       STANDBY    3      FAST ⚡       ALIVE    760.1    60.0       410.5      15.0       0.18
==========================================================================================
```

- **SPEED**: Human-readable tag (`FAST ⚡`, `AVERAGE 🟡`, `SLOW 🐢`, `OFFLINE`).
- **STATUS = ALIVE**: Nodes are communicating over the Tailscale mesh every 20 seconds.
- **SCORE**: Composite latency score (lower = faster).
- **RANK**:
  - `Rank 1 (PRIMARY)`: The fastest healthy machine. It is not serving live traffic.
  - `Rank 2 & 3 (STANDBY)`: The other machines, by speed.

---

## Step 4: Telegram Bot Alerts (Group Chat Notifications)

The cluster includes an automated Telegram bot notifier (@NodeNotifyStaqBot) connected to the Decepta dev group chat:
- 🚨 **Live API Down / Back**: Tells the group when `api.agentstaq.xyz` stops answering, what to do, and when it is back.
- ⚠️ **Backups Stopped**: The newest backup on a PC is over 6 hours old.
- 🔄 **Fastest PC Changed**: Information only. Live traffic has not moved.
- ⚠️ **Node Down Alert**: Alerts if a PC loses power or disconnects.
- ✅ **Node Recovered Alert**: Alerts when an offline PC comes back online.
- 📊 **6-Hour Performance Report**: Every 6 hours, posts a leaderboard of all 3 computers showing the fastest server and latency stats.

---

## Troubleshooting Guide

1. **How do we test if our computers can ping each other?**
   - On Linux (Fareed or CMG): `tailscale ping 100.65.184.86` (Kabeer's IP)
   - On Windows (Kabeer): in Command Prompt, `tailscale ping 100.77.168.90` (Fareed's IP)
   - If ping responds, your private tunnel between Lagos and Ilorin is working!

2. **"Docker is not running or not installed"**:
   - If you see this warning, make sure Docker Desktop is open on Windows (look for the green whale icon). Once running, close `start.bat` and run it again.

3. **"Address already in use on port 3101"**:
   - You already have an instance running in another terminal window. Close that window or press `Ctrl+C` before running `./start.sh` or `start.bat` again.

4. **"Python was not found" (on Kabeer's Windows)**:
   - Download the Python installer again, click "Modify", and ensure the box **"Add Python to PATH"** is checked. Restart the Command Prompt after installing.
