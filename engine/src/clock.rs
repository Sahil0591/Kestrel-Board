//! Wall-clock time for the search, in milliseconds.
//!
//! `std::time::Instant` panics on `wasm32-unknown-unknown`, so all timing goes through
//! [`now_ms`]. Natively it measures from the first call; in the browser it calls the host
//! function `kestrel_now_ms` (module `env`), which the Web Worker provides as `performance.now()`.

/// Milliseconds since an arbitrary fixed start point. Only differences are meaningful.
#[cfg(not(target_arch = "wasm32"))]
pub fn now_ms() -> f64 {
    use std::sync::OnceLock;
    use std::time::Instant;
    static START: OnceLock<Instant> = OnceLock::new();
    START.get_or_init(Instant::now).elapsed().as_secs_f64() * 1000.0
}

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "env")]
extern "C" {
    fn kestrel_now_ms() -> f64;
}

/// Milliseconds since an arbitrary fixed start point. Only differences are meaningful.
#[cfg(target_arch = "wasm32")]
pub fn now_ms() -> f64 {
    // SAFETY: the host provides `kestrel_now_ms`, a pure function without arguments.
    unsafe { kestrel_now_ms() }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clock_is_monotonic() {
        let a = now_ms();
        let b = now_ms();
        assert!(b >= a);
    }
}
