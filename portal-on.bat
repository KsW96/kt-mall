@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist "logs" mkdir "logs"

powershell -NoProfile -Command "$running = Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue; if ($running) { exit 0 } else { exit 1 }"
if %ERRORLEVEL%==0 (
  if /i "%~1"=="auto" exit /b 0

  powershell -NoProfile -Command "$msg = [regex]::Unescape('\uC774\uBBF8 \uAD00\uB9AC\uC790 \uD3EC\uD138\uC774 \uC2E4\uD589 \uC911\uC785\uB2C8\uB2E4.\n(http://localhost:3000)\n\n\uD3EC\uD138 \uC11C\uBC84\uB97C \uB2E4\uC2DC \uC2DC\uC791(\uB9AC\uC624\uD508) \uD558\uC2DC\uACA0\uC2B5\uB2C8\uAE4C?'); $r = (New-Object -ComObject WScript.Shell).Popup($msg, 0, 'Admin Portal', 36); exit $r"
  if not %ERRORLEVEL%==6 exit /b 0

  echo [RESTART] Stopping existing Admin Portal...
  powershell -NoProfile -Command "$nodes = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and ($_.CommandLine -like '*src/app.js*' -or $_.CommandLine -like '*src\app.js*') }); $portPids = @(Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique); foreach ($n in $nodes) { Stop-Process -Id $n.ProcessId -Force -ErrorAction SilentlyContinue }; foreach ($p in $portPids) { if ($p -gt 0) { Stop-Process -Id $p -Force -ErrorAction SilentlyContinue } }"
  timeout /t 1 /nobreak >nul
  powershell -NoProfile -Command "Start-Process -FilePath 'cmd.exe' -ArgumentList '/c','node --use-system-ca src/app.js >> logs\portal.log 2>&1' -WorkingDirectory '%CD%' -WindowStyle Hidden"
  timeout /t 2 /nobreak >nul
  powershell -NoProfile -Command "$msg = [regex]::Unescape('\uAD00\uB9AC\uC790 \uD3EC\uD138\uC774 \uC7AC\uC2DC\uC791\uB418\uC5C8\uC2B5\uB2C8\uB2E4.\n\n\uC811\uC18D \uC8FC\uC18C: http://localhost:3000'); [void](New-Object -ComObject WScript.Shell).Popup($msg, 0, 'Admin Portal', 64)"
  exit /b 0
)

powershell -NoProfile -Command "Start-Process -FilePath 'cmd.exe' -ArgumentList '/c','node src/app.js >> logs\portal.log 2>&1' -WorkingDirectory '%CD%' -WindowStyle Hidden"
timeout /t 2 /nobreak >nul
echo [ON] Admin Portal started in background. ^(http://localhost:3000^)
echo      Log file: logs\portal.log
if /i not "%~1"=="auto" pause
