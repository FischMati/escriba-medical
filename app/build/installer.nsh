; Instalador Windows de Escriba (electron-builder nsis.include).
;
; En actualizaciones corre el desinstalador anterior; si falla (#126), continúa sobreescribiendo
; los binarios sin tocar jamás la bóveda ni los datos del usuario (`deleteAppDataOnUninstall: false`).
!include LogicLib.nsh

!macro customUnInstallCheck
  ${If} ${Errors}
    DetailPrint `El desinstalador anterior no inició; instalando encima.`
  ${ElseIf} $R0 != 0
    DetailPrint `El desinstalador anterior falló (código $R0); instalando encima.`
  ${EndIf}
  ClearErrors
!macroend

!macro customUnInstallCheckCurrentUser
  ${If} ${Errors}
    DetailPrint `El desinstalador anterior no inició; instalando encima.`
  ${ElseIf} $R0 != 0
    DetailPrint `El desinstalador anterior falló (código $R0); instalando encima.`
  ${EndIf}
  ClearErrors
!macroend

; Luego de elegir carpeta de instalación, pregunta dónde guardar los modelos locales (5 a 12 GB).
; La ruta se guarda en %APPDATA%\Escriba\models-dir.txt (leído por src/main/paths.ts).
!include nsDialogs.nsh

!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

!ifndef BUILD_UNINSTALLER
Var ModelsDir
Var ModelsField

; $0: una carpeta. $1: "1" si se puede escribir en ella. Una carpeta que existe puede estar cerrada para esta persona
; (por ejemplo, dentro de Archivos de programa), y los modelos nunca se descargarían.
Function canWrite
  CreateDirectory "$0"
  ClearErrors
  FileOpen $1 "$0\.escriba-write-check" w
  ${If} ${Errors}
    StrCpy $1 "0"
    Return
  ${EndIf}
  FileClose $1
  Delete "$0\.escriba-write-check"
  StrCpy $1 "1"
FunctionEnd

Function modelsPageCreate
  ${If} ${Silent}
    Abort
  ${EndIf}
  ; una carpeta elegida antes (reinstalar la conserva) se vuelve a preguntar solo si no se puede escribir
  ${If} ${FileExists} "$APPDATA\Escriba\models-dir.txt"
    FileOpen $2 "$APPDATA\Escriba\models-dir.txt" r
    FileReadWord $2 $0
    FileReadUTF16LE $2 $0
    FileClose $2
    Call canWrite
    ${If} $1 == "1"
      Abort
    ${EndIf}
  ${EndIf}
  ${If} ${FileExists} "$APPDATA\Escriba\models\*.*"
    Abort
  ${EndIf}
  StrCpy $ModelsDir "$APPDATA\Escriba\models"
  GetDlgItem $0 $HWNDPARENT 1037
  SendMessage $0 ${WM_SETTEXT} 0 "STR:Elegí dónde guardar los modelos locales"
  GetDlgItem $0 $HWNDPARENT 1038
  SendMessage $0 ${WM_SETTEXT} 0 "STR:Ocupan varios GB; conviene un disco con espacio libre."
  nsDialogs::Create 1018
  Pop $0
  ${NSD_CreateLabel} 0 0 100% 36u "Escriba Medical descarga sus modelos de transcripción y resumen una sola vez (entre 5 y 12 GB). Elegí la carpeta donde guardarlos."
  Pop $0
  ${NSD_CreateDirRequest} 0 44u 76% 13u "$ModelsDir"
  Pop $ModelsField
  ${NSD_CreateBrowseButton} 78% 43u 22% 15u "Examinar..."
  Pop $0
  ${NSD_OnClick} $0 modelsBrowse
  nsDialogs::Show
FunctionEnd

Function modelsBrowse
  ${NSD_GetText} $ModelsField $0
  nsDialogs::SelectFolderDialog "Carpeta para los modelos locales de Escriba Medical" "$0"
  Pop $0
  ${If} $0 != error
    ${NSD_SetText} $ModelsField "$0"
  ${EndIf}
FunctionEnd

Function modelsPageLeave
  ${NSD_GetText} $ModelsField $ModelsDir
  ${If} $ModelsDir == ""
  ${OrIf} $ModelsDir == "$APPDATA\Escriba\models"
    Delete "$APPDATA\Escriba\models-dir.txt"
    Return
  ${EndIf}
  StrCpy $0 "$ModelsDir"
  Call canWrite
  ${If} $1 != "1"
    MessageBox MB_ICONEXCLAMATION "Escriba Medical no puede usar esa carpeta. Elegí otra."
    Abort
  ${EndIf}
  CreateDirectory "$APPDATA\Escriba"
  FileOpen $0 "$APPDATA\Escriba\models-dir.txt" w
  FileWriteWord $0 0xFEFF
  FileWriteUTF16LE $0 "$ModelsDir"
  FileClose $0
FunctionEnd
!endif

!macro customPageAfterChangeDir
  Page custom modelsPageCreate modelsPageLeave
!macroend
