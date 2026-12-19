@echo off
chcp 65001 >nul
cd /d "%~dp0"
set BUN=%~dp0bun.exe
if not exist "%BUN%" set BUN=bun
echo.
echo   正在启动 TT-BikeFit ...
echo   浏览器会自动打开 http://127.0.0.1:3210
echo   这个黑窗口要一直开着；关掉窗口 = 关掉软件。
echo.
start "" cmd /c "timeout /t 2 /nobreak >nul & start http://127.0.0.1:3210"
"%BUN%" run server.ts
pause
