//! WebAssembly interface for the browser (`wasm32-unknown-unknown`, plain C ABI, no bindings
//! generator). The Web Worker host (`web/src/engine/kestrelHost.ts`):
//!
//! 1. provides two imports in module `env`: `kestrel_now_ms() -> f64` (`performance.now()`) and
//!    `kestrel_output(ptr, len)`, which receives one UCI output line as UTF-8 bytes;
//! 2. writes a command line (UTF-8, at most [`INPUT_CAPACITY`] bytes) into the buffer at
//!    [`kestrel_input_ptr`] and calls [`kestrel_command`] with its length;
//! 3. while [`kestrel_command`] or [`kestrel_step`] returns 1, calls [`kestrel_step`] again from a
//!    new task (for example `setTimeout(step, 0)`), so incoming messages such as `stop` are
//!    handled between steps.

use std::cell::RefCell;

use crate::session::Session;

/// Size of the command input buffer in bytes.
pub const INPUT_CAPACITY: usize = 16 * 1024;

#[link(wasm_import_module = "env")]
extern "C" {
    fn kestrel_output(ptr: *const u8, len: usize);
}

thread_local! {
    static SESSION: RefCell<Session> = RefCell::new(Session::new());
    static INPUT: RefCell<Vec<u8>> = RefCell::new(vec![0; INPUT_CAPACITY]);
}

fn emit(line: &str) {
    // SAFETY: the host copies the bytes out before returning; the slice stays valid meanwhile.
    unsafe { kestrel_output(line.as_ptr(), line.len()) }
}

/// Address of the command input buffer ([`INPUT_CAPACITY`] bytes).
#[no_mangle]
pub extern "C" fn kestrel_input_ptr() -> *mut u8 {
    INPUT.with(|b| b.borrow_mut().as_mut_ptr())
}

/// Capacity of the command input buffer.
#[no_mangle]
pub extern "C" fn kestrel_input_capacity() -> usize {
    INPUT_CAPACITY
}

/// Handles the command of `len` bytes in the input buffer. Returns 1 if [`kestrel_step`] must
/// be called, 0 otherwise, and -1 after `quit`.
#[no_mangle]
pub extern "C" fn kestrel_command(len: usize) -> i32 {
    let line = INPUT.with(|b| {
        let b = b.borrow();
        String::from_utf8_lossy(&b[..len.min(INPUT_CAPACITY)]).into_owned()
    });
    SESSION.with(|s| {
        let mut s = s.borrow_mut();
        if !s.command(&line, &mut emit) {
            -1
        } else {
            s.wants_step() as i32
        }
    })
}

/// Runs one time slice of the current search. Returns 1 if more steps are needed.
#[no_mangle]
pub extern "C" fn kestrel_step() -> i32 {
    SESSION.with(|s| s.borrow_mut().step(&mut emit) as i32)
}
