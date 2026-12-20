@echo off
setlocal EnableExtensions DisableDelayedExpansion
pushd "%~dp0" || goto failed

set "EDITOR_RUNTIME=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies"
where.exe /q node.exe
if errorlevel 1 if exist "%EDITOR_RUNTIME%\node\bin\node.exe" set "PATH=%EDITOR_RUNTIME%\node\bin;%PATH%"

where.exe /q pnpm
if errorlevel 1 if exist "%EDITOR_RUNTIME%\bin\fallback\pnpm.cmd" set "PATH=%EDITOR_RUNTIME%\bin\fallback;%PATH%"

where.exe /q node.exe
if errorlevel 1 (
  echo Node.js 22.12 or later is required. Install Node.js and run this launcher again.
  popd
  goto failed
)

if not defined EDITOR_PORT set "EDITOR_PORT=4310"
node.exe "%~dp0scripts\start-editor.mjs"
set "EDITOR_EXIT=%ERRORLEVEL%"
popd
if not "%EDITOR_EXIT%"=="0" goto failed
if not "%EDITOR_NO_BROWSER%"=="1" start "" "http://127.0.0.1:%EDITOR_PORT%/"
exit /b 0

:failed
echo.
pause
exit /b 1
