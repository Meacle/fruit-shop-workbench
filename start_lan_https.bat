@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title TATA果物商店 - 局域网 HTTPS 模式

if not exist "certs" mkdir certs
if not exist "certs\lan.crt" (
  where openssl >nul 2>nul
  if errorlevel 1 (
    echo [错误] 未检测到 openssl，无法生成自签证书。
    echo 请先安装 Git for Windows 或使用手机「拍照识码 (免 HTTPS)」功能。
    pause
    exit /b 1
  )
  echo [提示] 正在生成局域网 HTTPS 自签证书...
  openssl req -x509 -newkey rsa:2048 -nodes -days 825 -keyout certs\lan.key -out certs\lan.crt -subj "/CN=tata-fruit-workbench.local"
)

echo ==============================================================
echo   局域网 HTTPS 模式 (端口 8443，供手机 / Pad 实时摄像头扫码)
echo   请在手机浏览器打开 https://你的电脑局域网IP:8443
echo ==============================================================
echo.
if exist "venv\Scripts\python.exe" (
  venv\Scripts\python.exe -m uvicorn app.main:app --host 0.0.0.0 --port 8443 --ssl-certfile certs\lan.crt --ssl-keyfile certs\lan.key
) else (
  python -m uvicorn app.main:app --host 0.0.0.0 --port 8443 --ssl-certfile certs\lan.crt --ssl-keyfile certs\lan.key
)
pause
