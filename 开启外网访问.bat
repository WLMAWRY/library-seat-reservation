@echo off
title 开启外网访问（临时公网地址）
cd /d "%~dp0"

if not exist "tools\cloudflared.exe" (
    echo 未找到 tools\cloudflared.exe，无法建立外网通道。
    echo 请确认 tools 文件夹完整。
    pause
    exit /b 1
)

echo ============================================
echo   正在建立外网访问通道，请稍候约 10 秒
echo ============================================
echo.
echo 成功后会输出一行 https://xxxx.trycloudflare.com 的地址，
echo 把它发给不在同一网络的人，即可打开本系统。
echo 关闭本窗口即断开外网访问。
echo.

"tools\cloudflared.exe" tunnel --url http://127.0.0.1:8000 --no-autoupdate

echo.
echo 外网通道已关闭。
echo 若上方提示 status 429，属临时限流，重新双击本文件再试即可。
pause