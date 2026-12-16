@echo off
rem Starts Kokoro, the natural voice the Director speaks with. It runs on this computer and costs nothing.
title Kokoro voice
where docker >nul 2>nul
if errorlevel 1 (
  echo Kokoro needs Docker Desktop. Get it from https://www.docker.com/products/docker-desktop
  echo install it, start it, and run this file again.
  pause
  exit /b 1
)
docker info >nul 2>nul
if errorlevel 1 (
  echo Docker Desktop is installed but not running. Start it, wait until it says it is running,
  echo then run this file again.
  pause
  exit /b 1
)
curl -s -m 3 -o nul http://127.0.0.1:8880/v1/models
if not errorlevel 1 goto ready
rem A Kokoro set up on this computer before (whatever it is called) is started again.
set "KOKORO="
for /f "tokens=1" %%i in ('docker ps -a --format "{{.Names}} {{.Image}}" ^| findstr /i kokoro') do if not defined KOKORO set "KOKORO=%%i"
if defined KOKORO (
  echo Starting Kokoro...
  docker start %KOKORO%
) else (
  echo Kokoro is not on this computer yet. It is a download of several GB, once.
  choice /m "Download it now"
  if errorlevel 2 exit /b 0
  docker run -d --name kokoro-voice -p 127.0.0.1:8880:8880 ghcr.io/remsky/kokoro-fastapi-cpu:latest
)
if errorlevel 1 (
  echo Kokoro did not start. The message above says why.
  pause
  exit /b 1
)
echo Waiting for the voice to load...
for /l %%n in (1,1,60) do (
  curl -s -m 3 -o nul http://127.0.0.1:8880/v1/models && goto ready
  timeout /t 2 /nobreak >nul
)
echo It is taking a long time. Look at Kokoro in Docker Desktop.
pause
exit /b 1
:ready
echo Kokoro is running. The Director will use it within half a minute.
timeout /t 5 >nul
