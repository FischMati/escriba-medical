//! Lanzar workers como procesos hijos aislados de la red.
//!
//! - macOS: `sandbox-exec` con un perfil que niega toda la red y la escritura en carpetas
//!   de usuario.
//! - Windows: AppContainer sin "capabilities" (sin red, ni siquiera loopback), que solo puede
//!   leer la carpeta del binario y las carpetas que se le pasan (los modelos).
//!
//! En Windows y macOS, si el aislamiento no se puede establecer el worker **no se lanza**: el
//! audio y el texto nunca terminan en un proceso con red. `ESCRIBA_NO_SANDBOX` lo desactiva a
//! propósito (bajo responsabilidad de quien lo define); entonces `sandboxed` queda en `false`.
//! En otras plataformas (solo desarrollo) no hay aislamiento.

use std::{
    io::{self, BufReader, Read, Write},
    path::Path,
    process::{Child, Command, Stdio},
};

use serde::{Serialize, de::DeserializeOwned};

const SANDBOX_PROFILE: &str =
    "(version 1)(allow default)(deny network*)(deny file-write* (subpath \"/Users\") (subpath \"/Volumes\"))";

const MAC_SANDBOX: &str = "/usr/bin/sandbox-exec";

/// Proceso hijo: lanzado con `std::process` o dentro de un AppContainer.
enum ChildProc {
    Std(Child),
    #[cfg(windows)]
    Win(crate::win_sandbox::WinChild),
}

impl ChildProc {
    fn id(&self) -> u32 {
        match self {
            ChildProc::Std(c) => c.id(),
            #[cfg(windows)]
            ChildProc::Win(c) => c.id(),
        }
    }

    fn kill(&mut self) -> io::Result<()> {
        match self {
            ChildProc::Std(c) => c.kill(),
            #[cfg(windows)]
            ChildProc::Win(c) => c.kill(),
        }
    }

    fn wait(&mut self) -> io::Result<()> {
        match self {
            ChildProc::Std(c) => c.wait().map(|_| ()),
            #[cfg(windows)]
            ChildProc::Win(c) => c.wait(),
        }
    }
}

pub struct Worker {
    child: ChildProc,
    stdin: Box<dyn Write + Send>,
    stdout: BufReader<Box<dyn Read + Send>>,
    pub sandboxed: bool,
}

impl Worker {
    /// `readable`: carpetas que el worker necesita leer (p. ej. la de modelos).
    pub fn spawn(binary: &Path, args: &[&str], readable: &[&Path]) -> io::Result<Self> {
        let sandboxed = cfg!(any(windows, target_os = "macos")) && std::env::var_os("ESCRIBA_NO_SANDBOX").is_none();

        #[cfg(windows)]
        if sandboxed {
            // Sin AppContainer no hay worker: correrlo sin aislamiento le daría red y acceso a los
            // archivos del usuario sin que nadie se entere.
            let (child, stdin, stdout) = crate::win_sandbox::spawn(binary, args, readable).map_err(|e| {
                io::Error::other(format!(
                    "No se pudo aislar el proceso de IA en un AppContainer ({e}); por seguridad no se ejecuta sin aislamiento"
                ))
            })?;
            return Ok(Worker {
                child: ChildProc::Win(child),
                stdin: Box::new(stdin),
                stdout: BufReader::new(Box::new(stdout)),
                sandboxed: true,
            });
        }
        #[cfg(not(windows))]
        let _ = readable;

        // Con aislamiento solo llega acá macOS: Windows ya volvió con su AppContainer.
        let mut cmd = if sandboxed {
            if !Path::new(MAC_SANDBOX).exists() {
                return Err(io::Error::other(format!(
                    "No se encontró {MAC_SANDBOX} para aislar el proceso de IA; por seguridad no se ejecuta sin aislamiento"
                )));
            }
            let mut c = Command::new(MAC_SANDBOX);
            c.arg("-p").arg(SANDBOX_PROFILE).arg(binary);
            c
        } else {
            Command::new(binary)
        };
        cmd.args(args).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        #[cfg(windows)]
        {
            // Sin ventana de consola al lanzarlo desde la app gráfica.
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        let mut child = cmd.spawn()?;
        let stdin = child.stdin.take().ok_or_else(|| io::Error::other("sin stdin"))?;
        let stdout = child.stdout.take().ok_or_else(|| io::Error::other("sin stdout"))?;
        Ok(Worker {
            child: ChildProc::Std(child),
            stdin: Box::new(stdin),
            stdout: BufReader::new(Box::new(stdout)),
            sandboxed,
        })
    }

    pub fn pid(&self) -> u32 {
        self.child.id()
    }

    pub fn send<T: Serialize>(&mut self, msg: &T) -> io::Result<()> {
        super::write_frame(&mut self.stdin, msg)
    }

    pub fn recv<T: DeserializeOwned>(&mut self) -> io::Result<T> {
        super::read_frame(&mut self.stdout)?
            .ok_or_else(|| io::Error::new(io::ErrorKind::UnexpectedEof, "el worker terminó inesperadamente"))
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
