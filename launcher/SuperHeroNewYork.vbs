Set shell = CreateObject("WScript.Shell")
cmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ""C:\Users\roese\Documents\Modding\super-hero-new-york\launcher\launch.ps1"""
shell.Run cmd, 0, False
