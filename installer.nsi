Unicode true
RequestExecutionLevel user
SetCompressor /SOLID lzma

!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "WinVer.nsh"
!include "x64.nsh"
!include "FileFunc.nsh"

!define APP "WuWa Presence"
!ifndef APP_VERSION
!define APP_VERSION "1.1.0"
!endif
!define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\WuWaPresence"
!define STARTUP_KEY "Software\Microsoft\Windows\CurrentVersion\Run"

Name "${APP}"
OutFile "${INSTALLER_OUT}"
InstallDir "$LOCALAPPDATA\Programs\${APP}"
InstallDirRegKey HKCU "${UNINSTALL_KEY}" "InstallLocation"
VIProductVersion "${APP_VERSION}.0"
VIAddVersionKey "ProductName" "${APP}"
VIAddVersionKey "ProductVersion" "${APP_VERSION}"
VIAddVersionKey "FileVersion" "${APP_VERSION}"
VIAddVersionKey "FileDescription" "${APP} Setup"
VIAddVersionKey "CompanyName" "${APP}"
VIAddVersionKey "LegalCopyright" "WuWa Presence"

!define MUI_ICON "${PROJECT}\installed.ico"
!define MUI_UNICON "${PROJECT}\installed.ico"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\WuWaPresence.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Open WuWa Presence"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Var UpdateRelaunch

Function .onInit
    SetShellVarContext current
    ${IfNot} ${AtLeastWin10}
    ${OrIfNot} ${IsNativeAMD64}
        MessageBox MB_ICONSTOP|MB_OK "WuWa Presence requires 64-bit Windows 10 or 11 on an x64 PC." /SD IDOK
        SetErrorLevel 1
        Abort
    ${EndIf}
    StrCpy $UpdateRelaunch "0"
    ${GetParameters} $0
    ClearErrors
    ${GetOptions} $0 "/UPDATE=" $1
    ${IfNot} ${Errors}
    ${AndIf} $1 == "1"
    ${AndIf} ${Silent}
        StrCpy $UpdateRelaunch "1"
    ${EndIf}
    ClearErrors
FunctionEnd

Function .onInstSuccess
    ${If} $UpdateRelaunch == "1"
        Exec '"$INSTDIR\WuWaPresence.exe" --startup'
    ${EndIf}
FunctionEnd

!macro StopTray
    ${If} ${FileExists} "$INSTDIR\WuWaPresence.exe"
        ClearErrors
        ExecWait '"$INSTDIR\WuWaPresence.exe" --shutdown-for-setup' $0
        ${If} ${Errors}
        ${OrIf} $0 != 0
            MessageBox MB_ICONSTOP|MB_OK "Close WuWa Presence from its tray menu and try again." /SD IDOK
            SetErrorLevel 1
            Abort
        ${EndIf}
    ${EndIf}
!macroend

Section "WuWa Presence"
    !insertmacro StopTray
    ClearErrors
    SetOutPath "$INSTDIR"
    File "${APP_BUILD}\WuWaPresence.exe"
    File "${PROJECT}\Start.cmd"
    File "${PROJECT}\presence.mjs"
    File "${PROJECT}\game.mjs"
    File "${PROJECT}\game-logs.mjs"
    File "${PROJECT}\discord.mjs"
    File "${PROJECT}\map-catalog.mjs"
    File "${PROJECT}\app-update.mjs"
    File "${APP_BUILD}\release.json"
    File "${PROJECT}\names.json"
    File "${PROJECT}\map-history.json.gz"
    File "${PROJECT}\README.md"
    SetOutPath "$INSTDIR\runtime"
    File "${NODE_DIST}\node.exe"
    File /oname=LICENSE.txt "${NODE_DIST}\LICENSE"
    SetOutPath "$INSTDIR"
    WriteUninstaller "$INSTDIR\Uninstall.exe"
    CreateShortcut "$SMPROGRAMS\WuWa Presence.lnk" "$INSTDIR\WuWaPresence.exe"
    WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayName" "${APP}"
    WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayVersion" "${APP_VERSION}"
    WriteRegStr HKCU "${UNINSTALL_KEY}" "Publisher" "${APP}"
    WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayIcon" "$INSTDIR\WuWaPresence.exe"
    WriteRegStr HKCU "${UNINSTALL_KEY}" "InstallLocation" "$INSTDIR"
    WriteRegStr HKCU "${UNINSTALL_KEY}" "UninstallString" '$\"$INSTDIR\Uninstall.exe$\"'
    WriteRegStr HKCU "${UNINSTALL_KEY}" "QuietUninstallString" '$\"$INSTDIR\Uninstall.exe$\" /S'
    WriteRegDWORD HKCU "${UNINSTALL_KEY}" "EstimatedSize" 92800
    WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoModify" 1
    WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoRepair" 1
    ${If} ${Errors}
        MessageBox MB_ICONSTOP|MB_OK "Setup could not finish writing the application or its Windows entries." /SD IDOK
        SetErrorLevel 1
        Abort
    ${EndIf}
SectionEnd

Section "Uninstall"
    SetShellVarContext current
    !insertmacro StopTray
    ReadRegStr $0 HKCU "${STARTUP_KEY}" "WuWaPresence"
    ${If} $0 == '$\"$INSTDIR\WuWaPresence.exe$\" --startup'
        DeleteRegValue HKCU "${STARTUP_KEY}" "WuWaPresence"
    ${EndIf}
    Delete "$SMPROGRAMS\WuWa Presence.lnk"
    Delete "$INSTDIR\WuWaPresence.exe"
    Delete "$INSTDIR\Start.cmd"
    Delete "$INSTDIR\presence.mjs"
    Delete "$INSTDIR\game.mjs"
    Delete "$INSTDIR\game-logs.mjs"
    Delete "$INSTDIR\discord.mjs"
    Delete "$INSTDIR\map-catalog.mjs"
    Delete "$INSTDIR\app-update.mjs"
    Delete "$INSTDIR\release.json"
    Delete "$INSTDIR\names.json"
    Delete "$INSTDIR\map-history.json.gz"
    Delete "$INSTDIR\README.md"
    Delete "$INSTDIR\runtime\node.exe"
    Delete "$INSTDIR\runtime\LICENSE.txt"
    Delete "$INSTDIR\Uninstall.exe"
    RMDir "$INSTDIR\runtime"
    RMDir "$INSTDIR"
    DeleteRegKey HKCU "${UNINSTALL_KEY}"
SectionEnd
