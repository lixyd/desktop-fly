@echo off
rem 启动果蝇.bat — double-click launcher for DesktopFly on Windows.
rem First run: SmartScreen may warn ("Windows protected your PC") -
rem   click 更多信息 -> 仍要运行, approve once, and this launcher
rem   unblocks the whole bundle automatically.
setlocal
cd /d "%~dp0"

if not exist ".first_run_done" (
  powershell -NoProfile -Command "Get-ChildItem -Recurse | Unblock-File" >nul 2>&1
  type nul > ".first_run_done"
  start "" powershell -NoProfile -Command "Add-Type -AssemblyName PresentationFramework; [System.Windows.MessageBox]::Show('欢迎来到 DesktopFly -- 一只由 166,700 个真实神经元驱动的果蝇。' + [char]10 + '它已在你的桌面出现。菜单栏（任务栏右下角托盘）里有暂停 / 大脑窗口 / 刺激神经元。' + [char]10 + '想开机自启？把本文件夹里的 启动果蝇.bat 的快捷方式放到 shell:startup。', 'DesktopFly')"
)

set "FLY_DATA=%~dp0data"
set "DESKTOPFLY_PYTHON=%~dp0runtime\python.exe"
set "DESKTOPFLY_BRAIND=%~dp0brain\braind.py"
set "PYTHONPATH=%~dp0brain\brain-pylib"
set "NUMBA_NUM_THREADS=4"
set "FLY_DEVICE=cpu"
set "PYTHONUNBUFFERED=1"

start "" "%~dp0app\node_modules\electron\dist\electron.exe" "%~dp0app" --no-sandbox
endlocal
