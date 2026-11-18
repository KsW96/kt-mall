@echo off
chcp 65001 >nul

powershell -NoProfile -Command "$procs = Get-CimInstance Win32_Process | Where-Object { ($_.Name -eq 'cmd.exe' -and $_.CommandLine -like '*start-portal.bat*') -or ($_.Name -eq 'node.exe' -and $_.CommandLine -like '*src/app.js*') }; if (-not $procs) { Write-Host '[안내] 현재 실행 중인 Admin Portal 서버가 없습니다.'; exit 0 }; $procs | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; Write-Host '[OFF] Admin Portal 서버를 종료했습니다.'"

pause
