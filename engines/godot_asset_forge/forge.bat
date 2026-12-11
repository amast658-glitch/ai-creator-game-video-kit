@echo off
setlocal
if "%VA_PYTHON%"=="" (
  set "PY=D:\videoout\ComfyUI_windows_portable-G313\python_embeded\python.exe"
) else (
  set "PY=%VA_PYTHON%"
)
if not exist "%PY%" (
  echo [forge] embedded python not found: %PY%
  echo [forge] set VA_PYTHON or edit forge.bat
  exit /b 3
)
set "PYTHONIOENCODING=utf-8"
"%PY%" "%~dp0run.py" %*
exit /b %ERRORLEVEL%
