; ============================================================================
; updater-check.nsh — Strict Update-Only Pre-Install Guard for SmartSales POS
; ============================================================================
; Enforces 3 strict checks before allowing installation:
;   1. An existing SmartSales POS (or legacy KIID FROM DREAM POS) installation
;      must be registered in Windows Uninstall registry (HKCU or HKLM).
;   2. An existing store SQLite database (`pos_database.db` or `.sqlite`) must
;      exist in the real user Roaming AppData (`%APPDATA%\smart-sales\data\`,
;      recognized legacy folders, or any local Windows user profile when run
;      elevated under a separate admin account).
;   3. The installed version must be STRICTLY OLDER than ${VERSION}
;      (blocks fresh installs, same-version re-runs, and downgrades).
; ============================================================================

!ifndef BUILD_UNINSTALLER
!include "LogicLib.nsh"
!include "WordFunc.nsh"

Var FoundInstall
Var FoundVersion
Var FoundInstallDir
Var FoundDb
Var RegIdx
Var SubKeyName
Var DispName
Var VerCmpResult
Var EnvAppData
Var SysDrive
Var FindHandle
Var UserFolder

; Helper macro: checks whether a given Roaming AppData root contains a SmartSales / legacy DB
!macro _CheckAppDataRoot BASE_ROAMING_DIR
  ${If} $FoundDb != "1"
    ${If} ${FileExists} "${BASE_ROAMING_DIR}\smart-sales\data\pos_database.db"
      StrCpy $FoundDb "1"
    ${ElseIf} ${FileExists} "${BASE_ROAMING_DIR}\smart-sales\data\pos_database.sqlite"
      StrCpy $FoundDb "1"
    ${ElseIf} ${FileExists} "${BASE_ROAMING_DIR}\SmartSales POS\data\pos_database.db"
      StrCpy $FoundDb "1"
    ${ElseIf} ${FileExists} "${BASE_ROAMING_DIR}\SmartSales POS\data\pos_database.sqlite"
      StrCpy $FoundDb "1"
    ${ElseIf} ${FileExists} "${BASE_ROAMING_DIR}\smartsales-pos\data\pos_database.db"
      StrCpy $FoundDb "1"
    ${ElseIf} ${FileExists} "${BASE_ROAMING_DIR}\KIID FROM DREAM POS\data\pos_database.db"
      StrCpy $FoundDb "1"
    ${ElseIf} ${FileExists} "${BASE_ROAMING_DIR}\KIID FROM DREAM POS\data\pos_database.sqlite"
      StrCpy $FoundDb "1"
    ${ElseIf} ${FileExists} "${BASE_ROAMING_DIR}\kiidfromdream-pos\data\pos_database.db"
      StrCpy $FoundDb "1"
    ${ElseIf} ${FileExists} "${BASE_ROAMING_DIR}\SmartSales POS\pos_database.db"
      StrCpy $FoundDb "1"
    ${ElseIf} ${FileExists} "${BASE_ROAMING_DIR}\KIID FROM DREAM POS\pos_database.db"
      StrCpy $FoundDb "1"
    ${EndIf}
  ${EndIf}
!macroend

; Helper macro to scan an Uninstall registry hive (HKCU or HKLM) for SmartSales / KIID FROM DREAM
!macro _ScanUninstallHive ROOT_KEY
  StrCpy $RegIdx 0
  ${Do}
    EnumRegKey $SubKeyName ${ROOT_KEY} "Software\Microsoft\Windows\CurrentVersion\Uninstall" $RegIdx
    ${If} $SubKeyName == ""
      ${ExitDo}
    ${EndIf}

    ReadRegStr $DispName ${ROOT_KEY} "Software\Microsoft\Windows\CurrentVersion\Uninstall\$SubKeyName" "DisplayName"
    ${If} $DispName != ""
      ; Check if DisplayName starts with SmartSales or KIID FROM DREAM
      StrCpy $0 $DispName 10
      StrCpy $1 $DispName 15
      ${If} $0 == "SmartSales"
      ${OrIf} $0 == "SMARTSALES"
      ${OrIf} $1 == "KIID FROM DREAM"
      ${OrIf} $1 == "Kiid From Dream"
        ReadRegStr $2 ${ROOT_KEY} "Software\Microsoft\Windows\CurrentVersion\Uninstall\$SubKeyName" "DisplayVersion"
        ReadRegStr $3 ${ROOT_KEY} "Software\Microsoft\Windows\CurrentVersion\Uninstall\$SubKeyName" "InstallLocation"
        StrCpy $FoundInstall "1"
        ${If} $2 != ""
          ; Keep the highest found installed version if multiple legacy/current entries exist
          ${If} $FoundVersion == ""
            StrCpy $FoundVersion $2
          ${Else}
            ${VersionCompare} "$2" "$FoundVersion" $VerCmpResult
            ${If} $VerCmpResult == 1
              StrCpy $FoundVersion $2
            ${EndIf}
          ${EndIf}
        ${EndIf}
        ${If} $3 != ""
          StrCpy $FoundInstallDir $3
        ${EndIf}
      ${EndIf}
    ${EndIf}

    IntOp $RegIdx $RegIdx + 1
  ${Loop}
!macroend

!macro customInit
  StrCpy $FoundInstall "0"
  StrCpy $FoundVersion ""
  StrCpy $FoundInstallDir ""
  StrCpy $FoundDb "0"

  ; 1. Scan HKCU and HKLM Uninstall entries for existing SmartSales / legacy installation
  !insertmacro _ScanUninstallHive HKCU
  !insertmacro _ScanUninstallHive HKLM

  ${If} $FoundInstall != "1"
    MessageBox MB_ICONSTOP|MB_OK "No existing SmartSales POS installation was found on this computer.$\r$\n$\r$\nThis Update Package (v${VERSION}) can only upgrade an existing licensed SmartSales POS system. Installation cancelled."
    Abort
  ${EndIf}

  ; 2. Verify an existing store SQLite database exists on this computer (Strictest Mode)
  ;    Read the real user %APPDATA% environment variable (avoids NSIS SetShellVarContext all -> C:\ProgramData)
  ReadEnvStr $EnvAppData "APPDATA"
  ${If} $EnvAppData != ""
    !insertmacro _CheckAppDataRoot "$EnvAppData"
  ${EndIf}

  ; Also check inside the detected install folder (for legacy/portable layouts)
  ${If} $FoundDb != "1"
  ${AndIf} $FoundInstallDir != ""
    ${If} ${FileExists} "$FoundInstallDir\data\pos_database.db"
      StrCpy $FoundDb "1"
    ${ElseIf} ${FileExists} "$FoundInstallDir\pos_database.db"
      StrCpy $FoundDb "1"
    ${EndIf}
  ${EndIf}

  ; Fallback: scan local Windows user profiles under %SystemDrive%\Users\* (handles Run as Administrator)
  ${If} $FoundDb != "1"
    ReadEnvStr $SysDrive "SystemDrive"
    ${If} $SysDrive == ""
      StrCpy $SysDrive "C:"
    ${EndIf}
    FindFirst $FindHandle $UserFolder "$SysDrive\Users\*"
    ${DoWhile} $UserFolder != ""
      ${If} $UserFolder != "."
      ${AndIf} $UserFolder != ".."
      ${AndIf} $UserFolder != "Public"
      ${AndIf} $UserFolder != "Default"
      ${AndIf} $UserFolder != "Default User"
        !insertmacro _CheckAppDataRoot "$SysDrive\Users\$UserFolder\AppData\Roaming"
        ${If} $FoundDb == "1"
          ${ExitDo}
        ${EndIf}
      ${EndIf}
      FindNext $FindHandle $UserFolder
    ${Loop}
    FindClose $FindHandle
  ${EndIf}

  ${If} $FoundDb != "1"
    MessageBox MB_ICONSTOP|MB_OK "No existing SmartSales POS store database was found on this computer.$\r$\n$\r$\nThis Update Package (v${VERSION}) can only be applied to an active, initialized SmartSales POS installation. Installation cancelled."
    Abort
  ${EndIf}

  ; 3. Enforce strict forward-only upgrade (installed version must be strictly OLDER than update version)
  ${If} $FoundVersion != ""
    ${VersionCompare} "$FoundVersion" "${VERSION}" $VerCmpResult
    ${If} $VerCmpResult == 0
      MessageBox MB_ICONINFORMATION|MB_OK "SmartSales POS v$FoundVersion is already installed on this computer.$\r$\n$\r$\nNo update is needed. Setup will now exit."
      Abort
    ${ElseIf} $VerCmpResult == 1
      MessageBox MB_ICONSTOP|MB_OK "A newer version of SmartSales POS (v$FoundVersion) is already installed on this computer.$\r$\n$\r$\nDowngrading to v${VERSION} is not permitted. Installation cancelled."
      Abort
    ${EndIf}
  ${EndIf}

  ; Point default install directory to the existing installation folder when detected
  ${If} $FoundInstallDir != ""
    StrCpy $INSTDIR $FoundInstallDir
  ${EndIf}
!macroend
!endif
