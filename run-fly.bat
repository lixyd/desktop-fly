@echo off
REM ============================================================
REM  Desktop Fly - one-click launcher (double-click this file)
REM ============================================================
REM  Pitfall 1: ELECTRON_RUN_AS_NODE=1 degrades electron.exe into a plain
REM             Node process and no window ever appears. Clear it first.
REM  Pitfall 2: every switch must come BEFORE the "." argument. Anything
REM             after "." is handed to the app instead of Electron itself.
REM  Pitfall 3: do NOT add --disable-gpu / --enable-unsafe-swiftshader here.
REM             Software rasterisation freezes the render process on this
REM             machine; the fly initialises and then never draws a frame.
REM             Hardware GL is what actually works.
set ELECTRON_RUN_AS_NODE=

cd /d "%~dp0windows"

if not exist ".\node_modules\electron\dist\electron.exe" (
  echo   electron missing, installing...
  set ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
  call npm install electron@34.5.8 --no-audit --no-fund
  if not exist ".\node_modules\electron\dist\electron.exe" (
    pushd node_modules\electron
    node install.js
    popd
  )
)

echo.
echo   Putting the fly on your desktop...
echo.
echo   What you will see:
echo     * a fruit fly crawling / flying across the desktop, translucent,
echo       floating above every window, with a soft drop shadow
echo     * a "Fly Brain" panel: 668 FlyWire neurons + 1045 MaleCNS motor
echo       neurons firing live; drag to rotate, click a cluster to stimulate
echo     * a system tray icon (right-click = stimulate / add fly / pause / quit)
echo.
echo   Move the cursor at it quickly to trigger the giant-fibre escape jump.
echo   Quit: right-click the tray icon -^> Quit
echo.

start "" ".\node_modules\electron\dist\electron.exe" ^
  --no-sandbox ^
  --disable-features=CalculateNativeWinOcclusion ^
  .

exit /b 0
