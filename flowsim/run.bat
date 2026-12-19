@echo off
rem Usage: run.bat gaafu-alif            (two days from tomorrow at 100 m)
rem        run.bat gaafu-alif --dx 50 --start 2026-12-18 --days 2
rem        run.bat all                   (every atoll in turn)
rem        run.bat inventory             (which atolls have which depth data)
cd /d "%~dp0"
call .venv\Scripts\activate.bat
if /i "%1"=="all" (python -m flowsim all %2 %3 %4 %5 %6 %7 %8) else if /i "%1"=="inventory" (python -m flowsim inventory) else if /i "%1"=="bathy" (python -m flowsim %*) else (python -m flowsim run %*)
