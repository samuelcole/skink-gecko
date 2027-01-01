; A stand-in for skink.exe. It notes that it opened, then runs until told to stop.
Unicode true
RequestExecutionLevel user
SilentInstall silent
OutFile "${OUT}"
!include LogicLib.nsh
Section
  ReadEnvStr $0 SKINK_TEST_FOLDER
  FileOpen $1 "$0\opened.txt" a
  FileSeek $1 0 END
  FileWrite $1 "${VERSION}$\r$\n"
  FileClose $1
  ${DoWhile} ${FileExists} "$0\hold"
    Sleep 100
  ${Loop}
SectionEnd
