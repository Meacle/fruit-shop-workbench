@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title TATA果物商店 - 本地经营工作台

echo ==============================================================
echo      TATA果物商店 本地经营工作台 (桌面端优先版) 一键启动
echo ==============================================================
echo.

rem ---------- 1. 检测 Python 3.10+ ----------
set "PY="
py -3 -c "import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)" >nul 2>nul
if not errorlevel 1 set "PY=py -3"
if defined PY goto found_python
python -c "import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)" >nul 2>nul
if not errorlevel 1 set "PY=python"
if defined PY goto found_python
goto no_python

:found_python
echo [1/3] 已检测到 Python 3.10+ 运行环境
if exist "venv\Scripts\python.exe" goto have_venv

rem 若本机 Python 已具备全部运行依赖则直接秒启，否则自动创建 venv 并安装
%PY% -c "import fastapi, uvicorn, httpx, bs4, multipart, openpyxl, xlrd" >nul 2>nul
if errorlevel 1 goto create_venv
set "RUN_PY=%PY%"
echo [2/3] 本机运行依赖已就绪，跳过重复安装
goto check_port

:create_venv
echo       首次运行：正在创建独立虚拟环境 venv ...
%PY% -m venv venv
if errorlevel 1 goto venv_fail

:have_venv
set "RUN_PY=venv\Scripts\python.exe"
fc /b requirements.txt "venv\.installed_requirements" >nul 2>nul
if not errorlevel 1 goto deps_ready
echo [2/3] 正在安装依赖库 (FastAPI / Uvicorn / httpx / BeautifulSoup4 / openpyxl / xlrd) ...
"%RUN_PY%" -m pip install --disable-pip-version-check -q -r requirements.txt -i https://pypi.tuna.tsinghua.edu.cn/simple
if not errorlevel 1 goto deps_marked
echo       清华镜像超时，正在改用官方源重试 ...
"%RUN_PY%" -m pip install --disable-pip-version-check -q -r requirements.txt
if errorlevel 1 goto pip_error
:deps_marked
copy /y requirements.txt "venv\.installed_requirements" >nul
:deps_ready
echo [2/3] 运行依赖已就绪

:check_port
netstat -ano | findstr /r /c:"127.0.0.1:8088 .*LISTENING" >nul
if errorlevel 1 goto launch_server
echo.
echo [提示] 端口 8088 已在运行中，正在直接打开工作台页面 ...
start "" http://127.0.0.1:8088
timeout /t 2 >nul
exit /b 0

:launch_server
set "RELOAD_OPT="
if defined DEV_RELOAD set "RELOAD_OPT=--reload --reload-dir app --reload-dir static"
echo [3/3] 正在启动本地服务并自动打开浏览器: http://127.0.0.1:8088
echo       单一事实源数据库: %~dp0fruit_shop.db
echo.
echo       *** 使用期间请勿关闭本黑色窗口，关闭窗口即退出工作台 ***
echo.
:server_loop
if not defined NO_OPEN_BROWSER set "OPEN_BROWSER=http://127.0.0.1:8088"
if defined NO_OPEN_BROWSER set "OPEN_BROWSER="
%RUN_PY% -m uvicorn app.main:app --host 127.0.0.1 --port 8088 --log-level info %RELOAD_OPT%
if exist ".restart_requested" (
  del /q ".restart_requested" >nul 2>nul
  echo.
  echo [热更新] 检测到重启请求，正在同步依赖并重启工作台服务 ...
  set "NO_OPEN_BROWSER=1"
  if exist "venv\Scripts\python.exe" (
    fc /b requirements.txt "venv\.installed_requirements" >nul 2>nul
    if errorlevel 1 (
      "venv\Scripts\python.exe" -m pip install --disable-pip-version-check -q -r requirements.txt -i https://pypi.tuna.tsinghua.edu.cn/simple || "venv\Scripts\python.exe" -m pip install --disable-pip-version-check -q -r requirements.txt
      copy /y requirements.txt "venv\.installed_requirements" >nul
    )
  )
  goto server_loop
)
echo.
echo [提示] 本地工作台服务已停止运行。
pause
exit /b 0

:no_python
echo [错误] 未检测到 Python 3.10 或更高版本。
echo   请前往 https://www.python.org/downloads/ 下载安装 Python 3.11/3.12，并勾选 Add python.exe to PATH。
pause
exit /b 1

:venv_fail
echo [错误] 创建虚拟环境失败，请检查目录写入权限。
pause
exit /b 1

:pip_error
echo [错误] 依赖库安装失败，请检查网络连接后重新双击 start.bat。
pause
exit /b 1
