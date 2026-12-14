@echo off
title 图书馆座位预约管理系统
cd /d "%~dp0"

echo ============================================
echo   图书馆座位预约管理系统（局域网共享模式）
echo ============================================
echo.

where python >nul 2>nul
if errorlevel 1 (
    echo 未检测到 Python，请先安装 Python 3.8 或更高版本。
    echo 下载地址：https://www.python.org/downloads/
    echo 安装时请勾选 "Add Python to PATH"。
    echo.
    pause
    exit /b 1
)

echo 正在启动服务，浏览器将自动打开...
echo 服务已对同一网络的电脑开放，关闭本窗口即停止服务。
echo 若其他电脑打不开，请先双击「开启局域网访问.bat」。
echo.

python server.py --host 0.0.0.0 --open

echo.
echo 服务已停止。
pause