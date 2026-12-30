; Extra steps for the Windows installer made by Tauri.

!macro NSIS_HOOK_POSTINSTALL
  ; Version 0.1.2 and older installed the program as app.exe. Only the copy in this folder is removed.
  Delete /REBOOTOK "$INSTDIR\app.exe"
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; "Delete the application data" also removes the code index, settings and saved keys (REL-34).
  ; Not during an update, which uninstalls the old version first.
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --clear-user-data'
  ${EndIf}
!macroend
