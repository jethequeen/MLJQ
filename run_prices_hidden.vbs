' MLJQ - lance refresh_prices.bat SANS fenetre.
'
' (ASCII sans accents: wscript.exe lit les .vbs en ANSI, pas en UTF-8.)
Dim sh, ici
Set sh = CreateObject("WScript.Shell")
ici = Left(WScript.ScriptFullName, InStrRev(WScript.ScriptFullName, "\"))
sh.Run """" & ici & "refresh_prices.bat""", 0, False
