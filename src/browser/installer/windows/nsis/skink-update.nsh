# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

# Skink's update mode for Firefox's installer. Skink runs the new installer as
#   setup.exe /SkinkUpdate=<pid> /InstallDirectoryPath=<folder>
#             [/SkinkInstaller=<this installer's path>]
# and keeps running until the file <folder>.ready-<pid> appears, which means
# that permission was given. If the installer exits without it, nothing changed.
#
# The old version is set aside by renaming its folder. Windows allows that only
# when nothing in it is in use, so the rename is also the check that every copy
# has closed. The ordinary installer then runs on a copy, as a child process,
# and the old folder comes back unless every file of the new version arrived.
#
#   <folder>.before-update  the whole old version. While it exists, the update isn't finished
#   <folder>.update-trash   a folder being deleted
#
# After a power cut, Windows starts the same update again at each sign-in until
# it finishes. It finds <folder>.before-update and starts over from that. (RunOnce would
# forget it after one try, even if the person said no.)

!ifndef SkinkProgressText
!define SkinkProgressText "Updating Skink${U+2026}"
!endif
!include skink-cleanup.nsh
!insertmacro SkinkCleanup ""

Var SkinkPid
Var SkinkInstaller
Var SkinkElevated
Var SkinkTries
Var SkinkResult
Var SkinkCore

;   ${SkinkOption} <name> <output>
; The value of "/name=value" or /name=value. Firefox's launcher puts quotes around
; the whole option when it has a space, which NSIS's own GetOptions skips over.
!macro SkinkOption NAME OUTPUT
  Push "/${NAME}="
  Call SkinkOption
  Pop ${OUTPUT}
!macroend
!define SkinkOption "!insertmacro SkinkOption"

Function SkinkOption
  Exch $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  ${GetParameters} $1
  StrCpy $1 " $1"
  StrLen $2 $0
  StrCpy $3 0
  ${Do}
    IntOp $3 $3 + 1
    StrCpy $4 $1 $2 $3
    ${If} $4 == ""
      StrCpy $0 ""
      ${ExitDo}
    ${EndIf}
    ${If} $4 == $0
      IntOp $4 $3 - 1
      StrCpy $5 $1 1 $4 ; What's before the option also ends it: a quote or a space.
      ${If} $5 == '"'
      ${OrIf} $5 == " "
        IntOp $3 $3 + $2
        StrCpy $0 $1 "" $3
        StrCpy $3 0
        ${Do}
          StrCpy $4 $0 1 $3
          ${If} $4 == $5
          ${OrIf} $4 == ""
            ${ExitDo}
          ${EndIf}
          IntOp $3 $3 + 1
        ${Loop}
        StrCpy $0 $0 $3
        ${ExitDo}
      ${EndIf}
    ${EndIf}
  ${Loop}
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Exch $0
FunctionEnd

; These, and SkinkForget, run as the person who started the update, not as the administrator
; who approved it. UAC.dll gives them that process's own variables.
; Windows reads at most 260 characters here, so it's kept short.
Function SkinkRemember
  WriteRegStr HKCU "${SKINK_RUN}" "SkinkUpdate" '"$SkinkInstaller" /SkinkUpdate=0 "/InstallDirectoryPath=$INSTDIR"'
FunctionEnd

Function SkinkOpen
  SetOutPath "$INSTDIR"
  Exec '"$INSTDIR\${FileMainEXE}"'
  SetOutPath "$TEMP"
FunctionEnd

!macro SkinkAsPerson FUNCTION
  ${If} $SkinkElevated == "1"
    GetFunctionAddress $0 ${FUNCTION}
    UAC::ExecCodeSegment $0
  ${Else}
    Call ${FUNCTION}
  ${EndIf}
!macroend

; The update renames the folder, so it needs to write beside it.
Function SkinkCanReplace
  ClearErrors
  CreateDirectory "$INSTDIR.update-trash\test"
  ${If} ${Errors}
    Push "false"
  ${Else}
    RMDir "$INSTDIR.update-trash\test"
    RMDir "$INSTDIR.update-trash"
    Push "true"
  ${EndIf}
FunctionEnd

; The update deletes what's in $0. Stop if it's a link to another folder.
Function SkinkRefuseLink
  System::Call 'kernel32::GetFileAttributesW(w r0) i .r1'
  ${If} $1 <> -1
    IntOp $1 $1 & 0x400 ; FILE_ATTRIBUTE_REPARSE_POINT
    ${If} $1 <> 0
      SetErrorLevel 3
      Quit
    ${EndIf}
  ${EndIf}
FunctionEnd

; Move $0 to $1, trying for $SkinkTries half seconds. Leaves the error flag set if it can't.
Function SkinkMove
  ${Do}
    ClearErrors
    Rename "$0" "$1"
    ${IfNot} ${Errors}
      Return
    ${EndIf}
    IntOp $SkinkTries $SkinkTries - 1
    ${If} $SkinkTries <= 0
      SetErrors
      Return
    ${EndIf}
    Sleep 500
  ${Loop}
FunctionEnd

; Every file of the new version must be in place, in full.
Function SkinkCheckFile
  StrLen $0 $SkinkCore
  StrCpy $0 $R9 "" $0
  StrCpy $1 ""
  ClearErrors
  FileOpen $2 "$INSTDIR$0" r
  ${IfNot} ${Errors}
    FileSeek $2 0 END $1
    FileClose $2
  ${EndIf}
  ${If} $1 != $R6
    StrCpy $SkinkResult "incomplete"
    Push "StopLocate"
  ${Else}
    Push ""
  ${EndIf}
FunctionEnd

Function SkinkUpdate
  ${SkinkOption} SkinkUpdate $SkinkPid
  ${If} $SkinkPid == ""
    Return
  ${EndIf}
  SetSilent silent
  IntOp $SkinkPid $SkinkPid + 0 ; Only ever a number: it becomes part of a file name.
  ; A working folder inside the program folder would keep it from being renamed.
  SetOutPath "$TEMP"

  ${SkinkOption} InstallDirectoryPath $INSTDIR
  ${SkinkOption} SkinkInstaller $SkinkInstaller
  StrCpy $0 "$INSTDIR" 1 -1
  ${If} $0 == "\"
    StrCpy $INSTDIR "$INSTDIR" -1
  ${EndIf}
  ; A retry has nothing to do once the old version is gone: the update finished,
  ; or someone installed or removed Skink by hand.
  StrCpy $0 "$INSTDIR.before-update\${FileMainEXE}"
  ${If} $SkinkInstaller != ""
  ${AndIf} ${FileExists} "$INSTDIR\${FileMainEXE}"
    StrCpy $0 "$INSTDIR\${FileMainEXE}"
  ${EndIf}
  ${IfNot} ${FileExists} "$0"
    Call SkinkForget
    SetErrorLevel 2
    Quit
  ${EndIf}

  StrCpy $SkinkElevated "0"
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} "$R0" "/UAC:" $0
  ${IfNot} ${Errors}
    StrCpy $SkinkElevated "1"
  ${EndIf}

  StrCpy $0 "$INSTDIR.update-trash"
  Call SkinkRefuseLink
  StrCpy $0 "$INSTDIR.before-update"
  Call SkinkRefuseLink

  ; With permission given, ElevateUAC runs this program again as an
  ; administrator, waits for it, and never returns here.
  Call SkinkCanReplace
  Pop $0
  ${If} $SkinkElevated == "1"
  ${OrIf} $0 == "false"
    ${ElevateUAC}
    Call SkinkCanReplace
    Pop $0
  ${EndIf}
  ${If} $0 == "false"
    ; Keep the retry if an interrupted update left no working copy.
    ${If} ${FileExists} "$INSTDIR\${FileMainEXE}"
    ${AndIfNot} ${FileExists} "$INSTDIR.before-update\${FileMainEXE}"
      !insertmacro SkinkAsPerson SkinkForget
    ${EndIf}
    SetErrorLevel 3
    Quit
  ${EndIf}

  ${If} $SkinkInstaller != ""
    !insertmacro SkinkAsPerson SkinkRemember
  ${EndIf}
  ${If} $SkinkPid > 0
    FileOpen $0 "$INSTDIR.ready-$SkinkPid" w
    FileClose $0
  ${EndIf}
  Banner::show /NOUNLOAD "${SkinkProgressText}"
  StrCpy $0 "$INSTDIR.update-trash"
  Call SkinkDelete
  ${IfNot} ${FileExists} "$INSTDIR.before-update\${FileMainEXE}"
    Call SkinkDropOld ; What a finished update couldn't delete.
  ${EndIf}

  StrCpy $SkinkResult "ok"
  StrCpy $SkinkTries 240 ; Two minutes for Skink to close.
  StrCpy $0 "$INSTDIR"
  ${If} ${FileExists} "$INSTDIR.before-update\${FileMainEXE}"
    ; An earlier update was cut short. What's in the folder now may be half of one.
    StrCpy $1 "$INSTDIR.update-trash"
  ${Else}
    StrCpy $1 "$INSTDIR.before-update"
  ${EndIf}
  ${If} ${FileExists} "$INSTDIR\*.*"
    Call SkinkMove
    ${If} ${Errors}
      StrCpy $SkinkResult "in use"
    ${EndIf}
  ${EndIf}
  Delete "$INSTDIR.ready-$SkinkPid"

  ${If} $SkinkResult == "ok"
    ; The installer updates this copy, so it treats files it doesn't know as it always has.
    ClearErrors
    CreateDirectory "$INSTDIR"
    CopyFiles /SILENT "$INSTDIR.before-update\*.*" "$INSTDIR"
    ${If} ${Errors}
      StrCpy $SkinkResult "no copy"
    ${Else}
      ; The person's shortcuts stay as they are.
      ExecWait '"$EXEPATH" /S /InstallDirectoryPath="$INSTDIR" /DesktopShortcut=false /StartMenuShortcut=false /TaskbarShortcut=false /PrivateBrowsingShortcut=false /SkinkPart=1' $0
      ${If} ${Errors}
      ${OrIf} $0 <> 0
        StrCpy $SkinkResult "installer failed"
      ${Else}
        ; The installer starts this list again without the shortcuts it was told to skip,
        ; and the uninstaller removes only the ones listed.
        ${If} ${FileExists} "$INSTDIR.before-update\uninstall\shortcuts_log.ini"
          CopyFiles /SILENT "$INSTDIR.before-update\uninstall\shortcuts_log.ini" "$INSTDIR\uninstall"
        ${EndIf}
        ClearErrors
        StrCpy $SkinkCore "$EXEDIR\core"
        ${Locate} "$SkinkCore" "/L=F /M=*.* /S=0B" "SkinkCheckFile"
        ${If} ${Errors}
          StrCpy $SkinkResult "incomplete"
        ${EndIf}
      ${EndIf}
    ${EndIf}

    StrCpy $SkinkTries 60
    StrCpy $1 "$INSTDIR.update-trash"
    StrCpy $0 "$INSTDIR.update-trash"
    Call SkinkDelete
    ${If} $SkinkResult == "ok"
      ; From this rename on, the new version is the one that counts.
      StrCpy $0 "$INSTDIR.before-update"
      Call SkinkMove
      ${If} ${Errors}
        Call SkinkDropOld
      ${EndIf}
    ${Else}
      StrCpy $0 "$INSTDIR"
      Call SkinkMove
      StrCpy $0 "$INSTDIR.before-update"
      StrCpy $1 "$INSTDIR"
      StrCpy $SkinkTries 60
      Call SkinkMove
      ${If} ${Errors}
        StrCpy $SkinkResult "not restored"
      ${EndIf}
    ${EndIf}
  ${EndIf}

  ; Until the old version is back or replaced, keep trying at each sign-in.
  ${IfNot} ${FileExists} "$INSTDIR.before-update\${FileMainEXE}"
    !insertmacro SkinkAsPerson SkinkForget
  ${EndIf}
  StrCpy $0 "$INSTDIR.update-trash"
  Call SkinkDelete
  Banner::destroy
  ${If} $SkinkResult == "in use"
    ; The Skink that started this may still be open, if a window didn't close.
    System::Call 'kernel32::OpenProcess(i 0x100000, i 0, i $SkinkPid) p .r0'
    StrCpy $1 0
    ${If} $0 <> 0
      System::Call 'kernel32::WaitForSingleObject(p r0, i 0) i .r1'
      System::Call 'kernel32::CloseHandle(p r0)'
    ${EndIf}
    ${If} $1 <> 258 ; WAIT_TIMEOUT: it's running.
    ${AndIfNot} ${FileExists} "$INSTDIR.before-update\${FileMainEXE}" ; Then what's in the folder isn't whole.
      !insertmacro SkinkAsPerson SkinkOpen
    ${EndIf}
  ${ElseIf} $SkinkResult != "not restored" ; Nor here.
    !insertmacro SkinkAsPerson SkinkOpen
  ${EndIf}
  ${If} $SkinkResult == "ok"
    SetErrorLevel 0
  ${Else}
    SetErrorLevel 4
  ${EndIf}
  Quit
FunctionEnd

; The ordinary installer calls this when it has finished. An install by hand ends
; an update that was cut short. An update's own install must not: it isn't over.
Function SkinkInstalled
  Push $0
  ${SkinkOption} SkinkPart $0
  ${If} $0 == ""
    Call SkinkEndUpdate
  ${EndIf}
  Pop $0
FunctionEnd
