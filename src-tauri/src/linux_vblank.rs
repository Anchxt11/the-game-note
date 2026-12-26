//! Keeps WebKitGTK at the screen's real frame rate on NVIDIA.
//!
//! WebKitGTK paces its frames with `drmWaitVBlank`. NVIDIA's driver answers "not supported", and
//! WebKitGTK then falls back to a timer fixed at 60 frames a second, whatever the screen can do.
//! The app exports its own `drmWaitVBlank`, which the dynamic linker picks before libdrm's. It
//! calls the real one, and only where the driver has no support waits out one refresh itself.

use std::cell::Cell;
use std::ffi::{c_char, c_int, c_uint, c_ulong, c_ushort, c_void, CStr};
use std::io::Error;
use std::time::{Duration, Instant};

extern "C" {
    fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
}
const RTLD_DEFAULT: *mut c_void = std::ptr::null_mut();
const RTLD_NEXT: *mut c_void = -1isize as *mut c_void;

const EOPNOTSUPP: i32 = 95;
const DRM_VBLANK_RELATIVE: c_uint = 0x1;
const DRM_VBLANK_HIGH_CRTC_SHIFT: c_uint = 1;
const DRM_VBLANK_HIGH_CRTC_MASK: c_uint = 0x3e;
const DRM_VBLANK_SECONDARY: c_uint = 0x2000_0000;

// These match xf86drm.h and xf86drmMode.h, whose layout is a stable ABI.

/// `drmVBlank`, as a request. The reply overlays it and has the same size.
#[repr(C)]
pub struct VBlank {
    kind: c_uint,
    sequence: c_uint,
    signal: c_ulong,
    reply_rest: c_ulong,
}

#[repr(C)]
struct ModeRes {
    count_fbs: c_int,
    fbs: *mut u32,
    count_crtcs: c_int,
    crtcs: *mut u32,
    // More fields follow; only ever read through libdrm's pointer.
}

#[repr(C)]
struct ModeCrtc {
    crtc_id: u32,
    buffer_id: u32,
    x: u32,
    y: u32,
    width: u32,
    height: u32,
    mode_valid: c_int,
    clock: u32,
    hdisplay: c_ushort,
    hsync_start: c_ushort,
    hsync_end: c_ushort,
    htotal: c_ushort,
    hskew: c_ushort,
    vdisplay: c_ushort,
    vsync_start: c_ushort,
    vsync_end: c_ushort,
    vtotal: c_ushort,
    // More fields follow.
}

#[derive(Clone, Copy)]
struct Pace {
    fd: c_int,
    kind: c_uint,
    period: Duration,
    next: Instant,
}

thread_local! {
    // WebKitGTK waits on one thread per screen, and starts a new one after the page was idle for
    // 30 seconds, so a changed refresh rate is picked up then.
    static PACE: Cell<Option<Pace>> = const { Cell::new(None) };
}

/// How long the screen driven by the `index`th display pipe shows one frame.
unsafe fn refresh_period(fd: c_int, index: usize) -> Option<Duration> {
    let find = |name: &CStr| {
        let found = dlsym(RTLD_DEFAULT, name.as_ptr());
        (!found.is_null()).then_some(found)
    };
    let get_resources: unsafe extern "C" fn(c_int) -> *mut ModeRes = std::mem::transmute(find(c"drmModeGetResources")?);
    let free_resources: unsafe extern "C" fn(*mut ModeRes) = std::mem::transmute(find(c"drmModeFreeResources")?);
    let get_crtc: unsafe extern "C" fn(c_int, u32) -> *mut ModeCrtc = std::mem::transmute(find(c"drmModeGetCrtc")?);
    let free_crtc: unsafe extern "C" fn(*mut ModeCrtc) = std::mem::transmute(find(c"drmModeFreeCrtc")?);

    let resources = get_resources(fd);
    if resources.is_null() {
        return None;
    }
    let count = usize::try_from((*resources).count_crtcs).unwrap_or(0);
    let id = (index < count).then(|| *(*resources).crtcs.add(index));
    free_resources(resources);

    let crtc = get_crtc(fd, id?);
    if crtc.is_null() {
        return None;
    }
    let on = (*crtc).mode_valid != 0;
    let pixels = u64::from((*crtc).htotal) * u64::from((*crtc).vtotal);
    let clock_khz = u64::from((*crtc).clock);
    free_crtc(crtc);
    if !on || clock_khz == 0 {
        return None;
    }
    let period = Duration::from_nanos(pixels * 1_000_000 / clock_khz);
    // 20 to 1000 Hz. Anything else is a mode this doesn't understand.
    (Duration::from_millis(1)..=Duration::from_millis(50)).contains(&period).then_some(period)
}

fn wait(mut pace: Pace) {
    let now = Instant::now();
    if pace.next <= now {
        // Late: skip to the next refresh rather than showing several frames at once.
        let missed = (now - pace.next).as_nanos() / pace.period.as_nanos() + 1;
        pace.next = match u32::try_from(missed) {
            Ok(missed) => pace.next + pace.period * missed,
            Err(_) => now + pace.period,
        };
    }
    std::thread::sleep(pace.next - now);
    pace.next += pace.period;
    PACE.set(Some(pace));
}

/// Stands in for libdrm's function of the same name; build.rs exports it.
///
/// # Safety
/// `vblank` must point to a `drmVBlank`, as for libdrm.
#[no_mangle]
pub unsafe extern "C" fn drmWaitVBlank(fd: c_int, vblank: *mut VBlank) -> c_int {
    let (kind, sequence) = ((*vblank).kind, (*vblank).sequence);
    if sequence == 1 {
        if let Some(pace) = PACE.get().filter(|pace| pace.fd == fd && pace.kind == kind) {
            wait(pace);
            return 0;
        }
    }

    let real = dlsym(RTLD_NEXT, c"drmWaitVBlank".as_ptr());
    if real.is_null() {
        return -1;
    }
    let real: unsafe extern "C" fn(c_int, *mut VBlank) -> c_int = std::mem::transmute(real);
    let result = real(fd, vblank);
    let unsupported = result == -EOPNOTSUPP || (result != 0 && Error::last_os_error().raw_os_error() == Some(EOPNOTSUPP));
    // Only the two calls WebKitGTK makes: "is this supported?" (0) and "wait for the next" (1).
    let pipe_bits = DRM_VBLANK_HIGH_CRTC_MASK | DRM_VBLANK_SECONDARY;
    if !unsupported || sequence > 1 || kind & !pipe_bits != DRM_VBLANK_RELATIVE {
        return result;
    }

    let index = if kind & DRM_VBLANK_SECONDARY != 0 {
        1
    } else {
        (kind & DRM_VBLANK_HIGH_CRTC_MASK) >> DRM_VBLANK_HIGH_CRTC_SHIFT
    };
    let Some(period) = refresh_period(fd, index as usize) else {
        return result;
    };
    if sequence == 1 {
        wait(Pace { fd, kind, period, next: Instant::now() + period });
    }
    0
}

/// Keeps the function in the program: nothing in the app calls it by name.
#[used]
static KEEP: unsafe extern "C" fn(c_int, *mut VBlank) -> c_int = drmWaitVBlank;
