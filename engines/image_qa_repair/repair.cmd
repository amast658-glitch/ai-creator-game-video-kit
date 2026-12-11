@echo off
setlocal
set "NODE_BIN=C:\Users\Administrator\.workbuddy\binaries\node\versions\22.22.2\node.exe"
if not exist "%NODE_BIN%" set "NODE_BIN=node"
"%NODE_BIN%" "D:\videoout\image_qa_repair\repair.mjs" %*
exit /b %ERRORLEVEL%
