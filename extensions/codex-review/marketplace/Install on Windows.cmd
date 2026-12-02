@echo off
setlocal
where codex >nul 2>&1
if errorlevel 1 (
  echo Install or update a plugin-capable Codex CLI, then reopen this file.
  pause
  exit /b 1
)
pushd "%~dp0"
call codex plugin marketplace add .
if errorlevel 1 goto failed
call codex plugin add focusdesk-review@focusdesk-local
if errorlevel 1 goto failed
echo Installed. Start a new Codex chat and choose FocusDesk Daily Review. Keep this folder.
popd
pause
exit /b 0
:failed
echo Installation did not finish. Read the Codex message above.
popd
pause
exit /b 1
