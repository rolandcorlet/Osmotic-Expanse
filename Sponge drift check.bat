@echo off
title Drift check - are the copies of the shared files still the same?
rem The D&D, Skeleton and Osmotic v3 Directors, the template and every system made from it keep their own copies of
rem the same plumbing (map, saves, voice, the AI connections, PDF reading). This lists any copy a fix did not reach.
rem It changes nothing. The report is drift-report.txt, beside this file.
cd /d "%~dp0"
node tools\drift.mjs > nul 2>&1
>drift.exit.txt echo %DATE% %TIME% exit code %ERRORLEVEL%
start "" notepad "%~dp0drift-report.txt"
