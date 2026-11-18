@echo off
chcp 65001 >nul
set "LINK_PATH=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\AdminPortalAutoStart.lnk"

if exist "%LINK_PATH%" (
  del /f /q "%LINK_PATH%"
  echo [완료] 시작프로그램 자동 실행이 해제되었습니다.
) else (
  echo [안내] 등록된 자동 실행 바로가기가 없습니다.
)
pause
