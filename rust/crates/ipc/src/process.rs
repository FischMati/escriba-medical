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
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
};

use serde::{Serialize, de::DeserializeOwned};

const SANDBOX_PROFILE: &str =
    "(version 1)(allow default)(deny network*)(deny file-write* (subpath \"/Users\") (subpath \"/Volumes\"))";

/// `true` si se pidió a propósito correr los workers sin aislamiento (`ESCRIBA_NO_SANDBOX`).
fn sandbox_disabled() -> bool {
    std::env::var_os("ESCRIBA_NO_SANDBOX").is_some()
}

/// Si los workers tienen que correr aislados en esta plataforma: si no se puede, no se lanzan.
fn sandbox_expected() -> bool {
    !sandbox_disabled() && cfg!(any(windows, target_os = "macos"))
}

const MAC_SANDBOX: &str = "/usr/bin/sandbox-exec";

/// Por qué no se puede aislar un worker en este equipo, si se sabe antes de lanzarlo (en
/// Windows recién se sabe al crear el AppContainer).
fn sandbox_unavailable() -> Option<String> {
    (sandbox_expected() && cfg!(target_os = "macos") && !Path::new(MAC_SANDBOX).exists()).then(|| {
        format!("No se encontró {MAC_SANDBOX} para aislar el proceso de IA; por seguridad no se ejecuta sin aislamiento")
    })
}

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
        let sandboxed = sandbox_expected();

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

        if let Some(why) = sandbox_unavailable() {
            return Err(io::Error::other(why));
        }
        // Con aislamiento solo llega acá macOS: Windows ya volvió con su AppContainer.
        let mut cmd = if sandboxed {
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

    pub fn pid(&self) -> Option<u32> {
        Some(self.child.id())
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

/// Busca el binario del worker: `ESCRIBA_WORKERS_DIR`, junto al ejecutable, o en
/// `target/{release,debug}` durante el desarrollo.
pub fn find_worker(name: &str) -> Option<PathBuf> {
    find_worker_in(name, std::env::var_os("ESCRIBA_WORKERS_DIR").map(PathBuf::from))
}

fn find_worker_in(name: &str, workers_dir: Option<PathBuf>) -> Option<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(d) = workers_dir {
        dirs.push(d);
    }
    if let Ok(exe) = std::env::current_exe()
        && let Some(dir) = exe.parent()
    {
        dirs.push(dir.to_path_buf());
        dirs.push(dir.join("../release"));
        dirs.push(dir.join("../debug"));
    }
    let file = format!("{name}{}", std::env::consts::EXE_SUFFIX);
    dirs.into_iter().map(|d| d.join(&file)).find(|p| p.is_file())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// En Windows los workers son `.exe`; la búsqueda agrega el sufijo de la plataforma.
    #[test]
    fn find_worker_uses_platform_suffix() {
        let dir = std::env::temp_dir().join(format!("escriba-workers-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join(format!("escriba-asr-worker{}", std::env::consts::EXE_SUFFIX));
        std::fs::write(&file, b"").unwrap();
        assert_eq!(find_worker_in("escriba-asr-worker", Some(dir.clone())), Some(file));
        assert_eq!(find_worker_in("escriba-llm-worker", Some(dir.clone())), None);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
