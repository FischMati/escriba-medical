// El grabador escribe en disco y en stdout. Si una salida se traba, los hilos
// WASAPI deben poder terminar sin bloquearse al enviar ni agotar la memoria.
use std::sync::{
    atomic::{AtomicBool, Ordering},
    mpsc::{self, SyncSender, TrySendError},
    Arc,
};

pub struct Sender<T> {
    inner: SyncSender<T>,
    full: Arc<AtomicBool>,
}

impl<T> Clone for Sender<T> {
    fn clone(&self) -> Self {
        Self {
            inner: self.inner.clone(),
            full: self.full.clone(),
        }
    }
}

pub fn channel<T>(capacity: usize) -> (Sender<T>, mpsc::Receiver<T>) {
    let (inner, rx) = mpsc::sync_channel(capacity);
    (
        Sender {
            inner,
            full: Arc::new(AtomicBool::new(false)),
        },
        rx,
    )
}

impl<T> Sender<T> {
    pub fn send(&self, event: T) -> Result<(), ()> {
        if self.overflowed() {
            return Err(());
        }
        self.inner.try_send(event).map_err(|error| {
            if matches!(error, TrySendError::Full(_)) {
                self.full.store(true, Ordering::Release);
            }
        })
    }

    pub fn overflowed(&self) -> bool {
        self.full.load(Ordering::Acquire)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn conserva_el_prefijo_y_avisa_a_todos_los_productores() {
        let (tx, rx) = channel(2);
        let other = tx.clone();
        tx.send(1).unwrap();
        other.send(2).unwrap();
        assert!(!tx.overflowed());
        assert!(other.send(3).is_err());
        assert!(tx.overflowed());
        assert_eq!(rx.try_recv(), Ok(1));
        assert!(tx.send(4).is_err());
        assert_eq!(rx.try_recv(), Ok(2));
        assert!(rx.try_recv().is_err());
    }

    #[test]
    fn reutiliza_el_espacio_liberado() {
        let (tx, rx) = channel(1);
        for value in 0..20000 {
            tx.send(value).unwrap();
            assert_eq!(rx.try_recv(), Ok(value));
        }
        drop(rx);
        assert!(tx.send(0).is_err());
        assert!(!tx.overflowed());
    }
}
