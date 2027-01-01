# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

# Clears away what a Skink update leaves, for both the installer and the uninstaller.
# skink-update.nsh says what the folders are.

!define SKINK_RUN "Software\Microsoft\Windows\CurrentVersion\Run"

!macro SkinkCleanup UN
; Delete the folder $0. NSIS's RMDir /r goes through a link to another folder and
; deletes what's there. This removes only the link.
Function ${UN}SkinkDelete
  Push $1
  Push $2
  Push $3
  System::Call 'kernel32::GetFileAttributesW(w r0) i .r3'
  IntOp $3 $3 & 0x400 ; FILE_ATTRIBUTE_REPARSE_POINT. Set too if there's no such folder.
  ${If} $3 = 0
    FindFirst $1 $2 "$0\*.*"
    ${DoUntil} $2 == ""
      ${If} $2 != "."
      ${AndIf} $2 != ".."
        Push $0
        StrCpy $0 "$0\$2"
        System::Call 'kernel32::GetFileAttributesW(w r0) i .r3'
        IntOp $3 $3 & 0x10 ; FILE_ATTRIBUTE_DIRECTORY
        ${If} $3 = 0
          Delete "$0"
        ${Else}
          Call ${UN}SkinkDelete
        ${EndIf}
        Pop $0
      ${EndIf}
      FindNext $1 $2
    ${Loop}
    FindClose $1
  ${EndIf}
  RMDir "$0"
  Pop $3
  Pop $2
  Pop $1
FunctionEnd

; Delete the version that was set aside. Its program goes first: without it, the
; folder no longer counts as a version to go back to. If that stays, so does the rest.
Function ${UN}SkinkDropOld
  Push $0
  Push $1
  StrCpy $0 "$INSTDIR.before-update"
  System::Call 'kernel32::GetFileAttributesW(w r0) i .r1'
  IntOp $1 $1 & 0x400
  ${If} $1 = 0
    Delete "$0\${FileMainEXE}"
  ${EndIf}
  ${If} $1 <> 0
  ${OrIfNot} ${FileExists} "$0\${FileMainEXE}"
    Call ${UN}SkinkDelete
  ${EndIf}
  Pop $1
  Pop $0
FunctionEnd

Function ${UN}SkinkForget
  DeleteRegValue HKCU "${SKINK_RUN}" "SkinkUpdate"
FunctionEnd

; End an update that was cut short, so the next sign-in doesn't start it again.
Function ${UN}SkinkEndUpdate
  ${IfNot} ${FileExists} "$INSTDIR.before-update\*.*"
    Return
  ${EndIf}
  Push $0
  Push $1
  Call ${UN}SkinkDropOld
  StrCpy $0 "$INSTDIR.update-trash"
  Call ${UN}SkinkDelete
  ; The retry belongs to the person, not to the administrator who approved this.
  ClearErrors
  ${GetParameters} $1
  ${GetOptions} "$1" "/UAC:" $1
  ${If} ${Errors}
    Call ${UN}SkinkForget
  ${Else}
    GetFunctionAddress $0 ${UN}SkinkForget
    UAC::ExecCodeSegment $0
  ${EndIf}
  ClearErrors
  Pop $1
  Pop $0
FunctionEnd
!macroend
