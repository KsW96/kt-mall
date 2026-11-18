@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist "logs" mkdir "logs"

REM 부팅 직후 MySQL 서비스 기동 대기 (boot 인자 전달 시 10초 대기)
if "%~1"=="boot" timeout /t 10 /nobreak >nul

REM 부팅 시 크롬 자동 열기를 끄려면 아래 줄의 REM을 제거하세요.
REM set NO_OPEN_BROWSER=true

:loop
echo [%date% %time%] Starting Admin Portal... >> "logs\portal.log"
node src/app.js >> "logs\portal.log" 2>&1
echo [%date% %time%] Server exited with code %ERRORLEVEL%. Restarting in 5s... >> "logs\portal.log"
timeout /t 5 /nobreak >nul
goto loop
