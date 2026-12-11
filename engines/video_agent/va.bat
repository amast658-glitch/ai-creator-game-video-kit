@echo off
setlocal
rem video_agent CLI wrapper. Works from any working directory.
rem Override the interpreter with VA_PYTHON if needed.
if "%VA_PYTHON%"=="" (
  set "PY=D:\videoout\ComfyUI_windows_portable-G313\python_embeded\python.exe"
) else (
  set "PY=%VA_PYTHON%"
)
if not exist "%PY%" (
  echo [va] embedded python not found: %PY%
  echo [va] set VA_PYTHON to a Python with numpy/Pillow, or edit va.bat
  exit /b 3
)
set "PYTHONIOENCODING=utf-8"
"%PY%" "%~dp0run.py" %*
exit /b %ERRORLEVEL%
