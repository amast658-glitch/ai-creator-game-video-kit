@echo off
setlocal
"C:\Users\Administrator\.workbuddy\binaries\node\versions\22.22.2\node.exe" "%~dp0director.mjs" %*
exit /b %ERRORLEVEL%
