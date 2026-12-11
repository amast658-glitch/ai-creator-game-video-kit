@echo off
setlocal
node "%~dp0split.mjs" %*
exit /b %ERRORLEVEL%
