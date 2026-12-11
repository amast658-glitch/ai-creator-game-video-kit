@echo off
setlocal
set "ROOT=%~dp0"
set "PYTHONPATH=%ROOT%;%ROOT%site-packages"
set "PY_BIN=C:\Users\Administrator\AppData\Local\Python\pythoncore-3.14-64\python.exe"
if not exist "%PY_BIN%" set "PY_BIN=python"
"%PY_BIN%" "%ROOT%cli.py" %*
exit /b %ERRORLEVEL%
