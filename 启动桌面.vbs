' Double-click to launch the custom desktop with NO console window.
' (Content kept ASCII-only: wscript reads .vbs as ANSI and chokes on UTF-8 Chinese.)
' Already running? main.js holds a single-instance lock, so a second launch just exits.
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh  = CreateObject("WScript.Shell")

appDir  = fso.GetParentFolderName(WScript.ScriptFullName)
' DeskHome.exe = electron.exe rebranded by scripts/brand-dev-exe.js (Task Manager shows the app icon/name).
' Falls back to plain electron.exe if branding has not run yet.
elecExe = appDir & "\node_modules\electron\dist\DeskHome.exe"
If Not fso.FileExists(elecExe) Then elecExe = appDir & "\node_modules\electron\dist\electron.exe"

If Not fso.FileExists(elecExe) Then
    MsgBox "electron.exe not found. Run 'npm install' in the project folder first." & vbCrLf & elecExe, 48, "Desktop launch failed"
    WScript.Quit 1
End If

sh.CurrentDirectory = appDir
' arg2 = 1 (SW_SHOWNORMAL): 0 would be inherited as the startup show-state and keep the window hidden.
sh.Run """" & elecExe & """ """ & appDir & """", 1, False
