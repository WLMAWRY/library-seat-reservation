@echo off
title 开启局域网访问
cd /d "%~dp0"

net session >nul 2>&1
if %errorlevel% neq 0 (
    echo 正在请求管理员权限，请在弹窗中点击「是」...
    powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
    exit /b
)

echo 正在为 8000 端口放行 Windows 防火墙...
netsh advfirewall firewall delete rule name="Library Seat System 8000" >nul 2>&1
netsh advfirewall firewall add rule name="Library Seat System 8000" dir=in action=allow protocol=TCP localport=8000 >nul

if %errorlevel% equ 0 (
    echo.
    echo 放行成功！同一网络的其他电脑现在可以通过本机 IP 访问系统。
    echo 例如：http://192.168.101.15:8000
) else (
    echo.
    echo 放行失败。可在「Windows 安全中心 - 防火墙和网络保护 - 高级设置 - 入站规则」
    echo 中手动新建一条：端口 8000，TCP，允许连接。
)

echo.
pause