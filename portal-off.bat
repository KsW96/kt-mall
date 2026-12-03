@echo off
chcp 65001 >nul

powershell -NoProfile -Command "$nodes = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and ($_.CommandLine -like '*src/app.js*' -or $_.CommandLine -like '*src\app.js*') }); $portPids = @(Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique); $killed = 0; foreach ($n in $nodes) { Stop-Process -Id $n.ProcessId -Force -ErrorAction SilentlyContinue; $killed++ }; foreach ($p in $portPids) { if ($p -gt 0) { Stop-Process -Id $p -Force -ErrorAction SilentlyContinue; $killed++ } }; if ($killed -eq 0) { Write-Host '[INFO] Admin Portal is not running.' } else { Write-Host '[OFF] Admin Portal stopped.' }"
pause
