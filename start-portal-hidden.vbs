Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
baseDir = fso.GetParentFolderName(WScript.ScriptFullName)
batPath = """" & baseDir & "\start-portal.bat"" boot"
shell.Run batPath, 0, False
