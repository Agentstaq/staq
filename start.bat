@echo off
title STAQ Decentralized Server - Kabeer Node (Ilorin)
color 0A

echo ==========================================================
echo           STAQ DECENTRALIZED SERVER NETWORK               
echo                Kabeer PC (Ilorin, Windows)                
echo ==========================================================
echo.

where python >nul 2>nul
if %ERRORLEVEL% NEQ 0 (
    echo [ERROR] Python is not installed or not in your PATH!
    echo Please install Python from https://www.python.org/downloads/
    echo Make sure to check "Add Python to PATH" during installation.
    echo.
    pause
    exit /b 1
)

echo [OK] Python found.

where docker >nul 2>nul
if %ERRORLEVEL% EQU 0 (
    echo [OK] Docker found. Starting local containers...
    docker compose -f infra\selfhost\docker-compose.yml --env-file infra\selfhost\.env.selfhost.local up -d db api >nul 2>nul
)

echo >> Starting STAQ node as: kabeer-pc
echo >> Connecting with Fareed (Lagos) and CMG (Ilorin)...
echo.

python infra\cluster\coordinator.py run --node kabeer-pc

if %ERRORLEVEL% NEQ 0 (
    echo.
    echo [!] Server stopped or encountered an error.
    pause
)
