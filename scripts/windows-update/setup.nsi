; A small stand-in for Skink's setup.exe: the real update mode and Mozilla's
; real permission code, around an installer that can be told to fail.
Unicode true
RequestExecutionLevel user
OutFile "${OUT}"
Name "Skink"
!addplugindir "${PLUGINS}"
!define FileMainEXE "skink.exe"
!define NONADMIN_ELEVATE
!define _MOZFUNC_UN
!define _MOZFUNC_VERBOSE 3
!include LogicLib.nsh
!include FileFunc.nsh
!insertmacro GetParameters
!insertmacro GetOptions
!insertmacro Locate
!include "${WORK}\elevate.nsh"
!insertmacro ElevateUAC
!addincludedir "${UPDATE}"
!include skink-update.nsh
!insertmacro SkinkCleanup "un."

Function .onInit
  Call SkinkUpdate
  ${GetParameters} $R0
  ${GetOptions} "$R0" "/InstallDirectoryPath=" $INSTDIR
FunctionEnd

Section
  ReadEnvStr $9 SKINK_TEST_FOLDER
  FileOpen $0 "$9\installed.txt" a
  FileSeek $0 0 END
  FileWrite $0 "$INSTDIR$\r$\n"
  FileClose $0
  ReadEnvStr $8 SKINK_TEST_INSTALL
  Delete "$INSTDIR\skink.exe"
  CopyFiles /SILENT "$EXEDIR\core\skink.exe" "$INSTDIR"
  ${If} $8 == "partial"
    Quit
  ${ElseIf} $8 == "error"
    SetErrorLevel 2
    Quit
  ${ElseIf} $8 == "hang"
    FileOpen $0 "$9\hanging" w
    FileClose $0
    Sleep 600000
  ${EndIf}
  CopyFiles /SILENT "$EXEDIR\core\*.*" "$INSTDIR"
  ; Mozilla's installer starts this list again too.
  RMDir /r "$INSTDIR\uninstall"
  CreateDirectory "$INSTDIR\uninstall"
  FileOpen $0 "$INSTDIR\uninstall\shortcuts_log.ini" w
  FileWrite $0 "new list"
  FileClose $0
  Call SkinkInstalled
  WriteUninstaller "$INSTDIR\uninstall\helper.exe"
SectionEnd

Section "Uninstall"
  GetFullPathName $INSTDIR "$INSTDIR\.." ; It's in the uninstall folder.
  Delete "$INSTDIR\${FileMainEXE}"
  Call un.SkinkEndUpdate
SectionEnd
