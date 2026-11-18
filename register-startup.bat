@echo off
chcp 65001 >nul
set "BASE_DIR=%~dp0"
set "STARTUP_DIR=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
set "LINK_PATH=%STARTUP_DIR%\AdminPortalAutoStart.lnk"

powershell -NoProfile -Command "$ws = New-Object -ComObject WScript.Shell; $s = $ws.CreateShortcut('%LINK_PATH%'); $s.TargetPath = 'wscript.exe'; $s.Arguments = '\"%BASE_DIR%start-portal-hidden.vbs\"'; $s.WorkingDirectory = '%BASE_DIR%'; $s.Description = 'Admin Portal Auto Start'; $s.Save()"

if exist "%LINK_PATH%" (
  echo [완료] Windows 시작프로그램에 등록되었습니다:
  echo   %LINK_PATH%
) else (
  echo [오류] 시작프로그램 등록에 실패했습니다.
)
pause
