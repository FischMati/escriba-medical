# Firma local de Escriba Medical en Mac

La identidad de firma pertenece solo a `com.fischmati.escriba`. El requisito designado combina ese identificador y el certificado fijado en `app/scripts/medical-sign-mac.mjs`. Cada compilación puede cambiar de contenido y de CDHash mientras conserva el requisito que macOS usa para reconocer la app.

La transición desde una firma ad hoc puede pedir permiso una vez más, incluso si antes se eligió **Permitir siempre**. El desbloqueo de la bóveda conserva su autenticación. Esta identidad es local y autofirmada. Gatekeeper puede advertir sobre la aplicación y la distribución con Developer ID y notarización requiere una identidad de Apple. Ver [Apple TN2206, identidad y políticas de confianza](https://developer.apple.com/library/archive/technotes/tn2206/_index.html) y [Electron safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage#synchronous-api).

## Firmar una copia de preparación

Usá Node 24 o posterior en la Mac que conserva la identidad. La firma modifica la copia recibida. Trabajá sobre la salida de empaquetado, antes de generar el ZIP, el DMG y los metadatos de actualización. Si falla algún paso, descartá esa copia de preparación. No vuelvas a firmarla con otra identidad ni con `--sign -`.

Desde la raíz del repositorio, con la ruta de la app ya empaquetada en `APP`, ejecutá

```sh
set -e
node app/scripts/medical-sign-mac.mjs sign "$APP"
node app/scripts/medical-sign-mac.mjs verify "$APP"
```

Después de extraer el ZIP, repetí `verify` sobre la copia extraída. La verificación funciona sin acceso al llavero privado. Comprueba la identidad de los componentes, la firma estricta y profunda, el requisito designado de la app y las opciones de ejecución de Electron. Usar solo `codesign --verify --deep --strict` también aceptaría una firma ad hoc válida.

## Custodia de la identidad

La carpeta privada `~/.escriba-medical-signing` debe conservarse entre versiones fuera de los repositorios y artefactos. El directorio tiene modo `0700` y los archivos `medical.keychain-db` y `unlock` tienen modo `0600`. La clave se importó como no exportable. El llavero queda fuera de la lista de búsqueda del usuario. El script selecciona el llavero por ruta, abre por entrada estándar, comprueba la huella SHA-256 y la presencia de la clave, y lo cierra al terminar la firma. Los valores de identificación que figuran en el script son públicos.

Si falta la identidad, no se puede abrir o cambia el certificado, la firma falla. El script no tiene un modo de creación o rotación. Para continuar hace falta recuperar la misma identidad. Perderla requiere decidir una transición a otro certificado. Nunca publiques el llavero o su credencial.

## Carga de bibliotecas y pruebas

Al preparar la carpeta con `--mac dir`, electron-builder omite `app-update.yml`. La firma de publicación lo agrega antes de firmar y comprueba que el destino sea `FischMati/escriba-descargas`. La preparación de actualizaciones vuelve a comprobar el archivo dentro del paquete firmado y se detiene si falta o cambió. Un paquete armado con `--prepackaged` conserva el contenido de esa carpeta.

La firma usa hardened runtime. Sin Team ID, macOS bloqueó la carga de Electron Framework en la prueba de arranque. Para esta firma local se agrega `com.apple.security.cs.disable-library-validation` solo al proceso principal, sus auxiliares de Electron y ShipIt, que cargan bibliotecas incluidas. Estos procesos dejan de exigir la coincidencia de equipo al cargar bibliotecas. Los permisos de los auxiliares nativos de Medical se toman de `sign.cjs`. Los archivos originales de permisos y la confianza del sistema no se modifican.

Para comprobar dos compilaciones distintas, asigná sus rutas absolutas a las variables `A` y `B`. La prueba comprueba que los CDHash sean distintos y que cada paquete satisfaga el requisito del otro en ambos sentidos. Los casos negativos usan un directorio de usuario temporal.

```sh
cd app
MEDICAL_TEST_SIGNED_A="$A" MEDICAL_TEST_SIGNED_B="$B" \
  ../node_modules/.bin/vitest run test/medicalMacSigning.test.ts test/sign.test.ts
```
