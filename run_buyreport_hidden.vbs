' MLJQ - lance weekly_buyreport.bat SANS fenetre.
'
' (ASCII sans accents: wscript.exe lit les .vbs en ANSI, pas en UTF-8.)
Dim sh, ici
Set sh = CreateObject("WScript.Shell")
ici = Left(WScript.ScriptFullName, InStrRev(WScript.ScriptFullName, "\"))
sh.Run """" & ici & "weekly_buyreport.bat""", 0, False
