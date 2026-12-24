# Grabación compartida

El grabador se mantiene en [escriba-core](https://github.com/FischMati/escriba-core), un repositorio privado. Esta aplicación fija la revisión con el submódulo `vendor/escriba-core`. Se necesita acceso de lectura al compilar desde código fuente. La app instalada sigue funcionando sin Git.

## Preparar un clon

Desde la raíz del repositorio, con Node 24 y Git, ejecutá lo siguiente.

```sh
git submodule update --init --checkout -- vendor/escriba-core
node scripts/recording-core.mjs
pnpm install --frozen-lockfile
pnpm core:check
pnpm -C app typecheck
```

La instalación, el desarrollo, las pruebas y la compilación también preparan los archivos. Con la revisión correcta descargada, el paso del Core no requiere red. Si Git informa un error de permisos, revisá el acceso de tu cuenta a ambos repositorios.

## Modificar o actualizar el grabador

- Editá el grabador en el Core. Los archivos que figuran en el bloque generado de `.gitignore` son entradas de compilación. Si tienen cambios manuales, la preparación se detiene sin sobrescribirlos.
- Conservá la referencia `@source` al submódulo en `app/src/renderer/src/styles.css`. Tailwind omite los archivos generados que figuran en `.gitignore`. Para comprobar los colores de la barra y los estados del micrófono, ejecutá las pruebas de `e2e/widget.spec.ts` después de compilar.
- Mantené en la aplicación los adaptadores y los recursos del producto. No agregues las copias generadas con `git add -f`.
- Para cambiar la revisión, seguí la [guía del Core](https://github.com/FischMati/escriba-core#actualizar-una-aplicaci%C3%B3n). Probá las dos aplicaciones y registrá el gitlink y la lista de archivos de `.gitignore` juntos.

## Integración continua

Los trabajos que compilan la aplicación o los grabadores nativos usan la acción local `.github/actions/recording-core`. Requieren una clave de despliegue de solo lectura para `FischMati/escriba-core`. La parte pública se registra en ese repositorio y la privada se guarda en el secreto de Actions `ESCRIBA_CORE_READ_KEY` de Medical. El checkout usa el commit del gitlink, sin guardar credenciales. No compartas esta credencial ni el código privado con contribuciones de origen no confiable. Los forks sin acceso al repositorio privado no pueden compilar el grabador.

## Qué queda en Medical

El submódulo de grabación es distinto de `rust/crates/core`. Esa biblioteca de Medical sigue a cargo de la bóveda y del protocolo de sincronización.

- `app/src/escriba/medicalAsr.ts` conecta el grabador al transcriptor del dispositivo. No necesita una cuenta de ElevenLabs. Las pistas de la llamada y los nombres que la app puede leer se asignan en Medical. Esto no activa la separación acústica de dos personas que comparten un micrófono.
- `app/src/renderer/src/recordingStart.ts` y `app/src/renderer/src/escriba/SessionStart.tsx` solicitan los destinatarios al crear una sesión. Cancelar no debe iniciar la grabación. Reanudar conserva el destinatario de la sesión existente. Si la sesión elegida ya no existe, el inicio se cancela.
- `app/src/escriba/captureStorage.ts` implementa la escritura, recuperación y unión de las pistas. El capturador nativo escribe archivos temporales en una carpeta privada, fuera del respaldo. Al cerrar se cifran las pistas. La unión trabaja sobre copias temporales que elimina al terminar. Si el proceso se interrumpe, se descartan esas copias al abrir y se recuperan los tramos al desbloquear la bóveda. Solo las pistas finales cifradas entran al respaldo de una bóveda.
- `app/src/main/recordingContinuity.ts` adapta los eventos de audio y el final de una llamada al ciclo del grabador. El corte cuando la computadora entra en reposo, los avisos y los reintentos comunes están en el Core.
- `app/src/escriba/syncBridge.ts` comparte solo el texto guardado y conserva la elección de privacidad. Cuando la última frase ya está incorporada a la cronología firmada, avisa a la pantalla para actualizar los cortes sugeridos. Si hay transmisión en vivo, espera a que termine el envío local pendiente antes de mostrar el corte.

## Cómo comprobar el adaptador

Desde `app`, con las dependencias nativas del proyecto preparadas, ejecutá estas pruebas.

```sh
pnpm exec vitest run test/escriba/recordingAdapter.test.ts test/escriba/recordingMenu.test.ts test/recordingContinuity.test.ts test/resumeRequest.test.ts test/startRecordingActions.test.ts
pnpm exec vitest run -c test/escriba/vitest.sqlcipher.config.ts test/store.test.ts test/libraryStore.test.ts test/backup.test.ts test/escriba/captureStorage.test.ts
```

Para las pruebas de Electron, usá perfiles descartables, el puente y el relay locales de prueba y la variable `ESCRIBA_TEST_LIVE=1`. `e2e/escribaLive.spec.ts` cubre dos bóvedas, la desconexión, la reanudación y el aviso tras una pausa de 35 minutos. `e2e/escribaVaultGate.spec.ts` comprueba el bloqueo y la base cifrada. `e2e/escribaEncryptedRecording.spec.ts` fuerza un reinicio del grabador y una unión fallida. Comprueba que las dos pistas queden cifradas, que el ZIP no incluya originales ni temporales y que el audio se recupere al abrir. No uses el puente de prueba en una distribución.
