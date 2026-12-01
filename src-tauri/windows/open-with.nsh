!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr SHCTX "Software\Classes\RefPinDesktop.pdf" "" "RefPin Desktop PDF"
  WriteRegStr SHCTX "Software\Classes\RefPinDesktop.pdf\DefaultIcon" "" '"$INSTDIR\${MAINBINARYNAME}.exe",0'
  WriteRegStr SHCTX "Software\Classes\RefPinDesktop.pdf\shell\open\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'
  WriteRegStr SHCTX "Software\Classes\.pdf\OpenWithProgids" "RefPinDesktop.pdf" ""
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  DeleteRegValue SHCTX "Software\Classes\.pdf\OpenWithProgids" "RefPinDesktop.pdf"
  DeleteRegKey SHCTX "Software\Classes\RefPinDesktop.pdf"
!macroend
