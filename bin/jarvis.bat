@echo off
setlocal
set "ELECTRON_RUN_AS_NODE="
set "ROOT_DIR=%~dp0.."
pushd "%ROOT_DIR%" >nul

set "CMD=%~1"
if "%CMD%"=="" set "CMD=open"

if /I "%CMD%"=="open" goto :open
if /I "%CMD%"=="start" goto :open
if /I "%CMD%"=="holodesk" goto :holodesk
if /I "%CMD%"=="eco" goto :eco
if /I "%CMD%"=="close" goto :close
if /I "%CMD%"=="stop" goto :close
if /I "%CMD%"=="status" goto :status
goto :custom

:open
start "" "%ROOT_DIR%\node_modules\.bin\electron.cmd" "%ROOT_DIR%"
goto :end

:holodesk
start "" "%ROOT_DIR%\node_modules\.bin\electron.cmd" "%ROOT_DIR%" --holodesk
goto :end

:eco
set "JARVIS_PROFILE=eco"
start "" "%ROOT_DIR%\node_modules\.bin\electron.cmd" "%ROOT_DIR%"
goto :end

:close
taskkill /F /IM electron.exe >nul 2>&1
echo J.A.R.V.I.S. stopped.
goto :end

:status
if exist "%ROOT_DIR%\data\.jarvis_session_token" (
  set /p TOK=<"%ROOT_DIR%\data\.jarvis_session_token"
  curl -fsS -H "X-Jarvis-Token: %TOK%" http://127.0.0.1:8765/api/health
) else (
  curl -fsS http://127.0.0.1:8765/api/health
)
if errorlevel 1 echo {"status":"stopped"}
goto :end

:custom
call "%ROOT_DIR%\node_modules\.bin\electron.cmd" "%ROOT_DIR%" %*

:end
popd >nul
endlocal
