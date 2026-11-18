@echo off
chcp 65001 >nul
cd /d "%~dp0"

powershell -NoProfile -Command "$running = Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -like '*src/app.js*' }; if ($running) { exit 0 } else { exit 1 }"
if %ERRORLEVEL%==0 (
  echo [안내] Admin Portal 서버가 이미 실행 중입니다. (http://localhost:3000)
  pause
  exit /b 0
)

wscript.exe "%~dp0start-portal-hidden.vbs"
timeout /t 2 /nobreak >nul
echo [ON] Admin Portal 서버를 백그라운드로 시작했습니다. (http://localhost:3000)
echo      로그 확인: logs\portal.log
pause
