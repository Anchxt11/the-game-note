//! WebKitGTK draws near 60 frames a second by default, even on a faster screen: a 165 Hz
//! screen gets 55 or 82. This lets it follow the screen instead.
//!
//! GTK 3 has a limit of its own. When a window is drawn by the GPU it never asks the compositor
//! when to draw next, so its frame clock doesn't learn the screen's rate and stays at 60.
//! `pace_window` tells it the rate.

use std::cell::Cell;
use std::ffi::{c_char, c_int, c_void, CStr};

const FEATURE: &CStr = c"PreferPageRenderingUpdatesNear60FPSEnabled";

extern "C" {
    fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
}

/// Looked up at run time, because WebKitGTK before 2.42 doesn't have these functions and the
/// app must still start there. `None` leaves the default frame rate.
unsafe fn symbol(name: &CStr) -> Option<*mut c_void> {
    let found = dlsym(std::ptr::null_mut(), name.as_ptr());
    (!found.is_null()).then_some(found)
}

/// Returns whether the limit was found and lifted.
pub fn follow_screen(webview: &webkit2gtk::WebView) -> bool {
    use webkit2gtk::glib::translate::ToGlibPtr;
    use webkit2gtk::WebViewExt;

    let Some(settings) = WebViewExt::settings(webview) else {
        return false;
    };
    let settings: *mut webkit2gtk::ffi::WebKitSettings = settings.to_glib_none().0;

    type AllFeatures = unsafe extern "C" fn() -> *mut c_void;
    type ListLength = unsafe extern "C" fn(*mut c_void) -> usize;
    type ListGet = unsafe extern "C" fn(*mut c_void, usize) -> *mut c_void;
    type ListUnref = unsafe extern "C" fn(*mut c_void);
    type Identifier = unsafe extern "C" fn(*mut c_void) -> *const c_char;
    type SetEnabled = unsafe extern "C" fn(*mut c_void, *mut c_void, c_int);

    // SAFETY: the signatures match WebKitSettings.h and WebKitFeature.h (since 2.42), and this
    // runs on the main thread, inside `with_webview`.
    unsafe {
        let (Some(all), Some(length), Some(get), Some(unref), Some(identifier), Some(set_enabled)) = (
            symbol(c"webkit_settings_get_all_features"),
            symbol(c"webkit_feature_list_get_length"),
            symbol(c"webkit_feature_list_get"),
            symbol(c"webkit_feature_list_unref"),
            symbol(c"webkit_feature_get_identifier"),
            symbol(c"webkit_settings_set_feature_enabled"),
        ) else {
            return false;
        };
        let all: AllFeatures = std::mem::transmute(all);
        let length: ListLength = std::mem::transmute(length);
        let get: ListGet = std::mem::transmute(get);
        let unref: ListUnref = std::mem::transmute(unref);
        let identifier: Identifier = std::mem::transmute(identifier);
        let set_enabled: SetEnabled = std::mem::transmute(set_enabled);

        let features = all();
        if features.is_null() {
            return false;
        }
        let mut lifted = false;
        for i in 0..length(features) {
            let feature = get(features, i);
            let id = identifier(feature);
            // The name has been listed both with and without its "Enabled" ending.
            if !id.is_null() && FEATURE.to_bytes().starts_with(CStr::from_ptr(id).to_bytes()) && CStr::from_ptr(id).to_bytes().len() > 20 {
                set_enabled(settings.cast(), feature, 0);
                lifted = true;
            }
        }
        unref(features);
        lifted
    }
}

/// Where GTK keeps the refresh interval in its private `GdkFrameTimings`: 3.24, then older ones.
/// Both lie inside the record in either version.
const INTERVAL_OFFSETS: [usize; 2] = [0x38, 0x30];

/// Sets the refresh interval of a frame, in microseconds. GTK has no function for this, so it is
/// written in place, and read back through GTK to make sure it went to the right field.
/// Returns whether it did.
unsafe fn set_refresh_interval(timings: *mut gtk::gdk::ffi::GdkFrameTimings, interval: i64) -> bool {
    use gtk::gdk::ffi::gdk_frame_timings_get_refresh_interval as get;

    INTERVAL_OFFSETS.iter().any(|offset| {
        let field = timings.cast::<u8>().add(*offset).cast::<i64>();
        let before = field.read();
        field.write(interval);
        if get(timings) == interval {
            return true;
        }
        field.write(before);
        false
    })
}

/// Makes GTK draw the window of `webview` at the rate of the screen it is on.
pub fn pace_window(webview: &webkit2gtk::WebView) {
    use gtk::prelude::*;

    // The layout of the record is only known for 64-bit systems.
    if cfg!(not(target_pointer_width = "64")) {
        return;
    }
    match webview.frame_clock() {
        Some(clock) => pace_clock(webview, &clock),
        None => {
            webview.connect_realize(|webview| {
                if let Some(clock) = webview.frame_clock() {
                    pace_clock(webview, &clock);
                }
            });
        }
    }
}

fn pace_clock(webview: &webkit2gtk::WebView, clock: &gtk::gdk::FrameClock) {
    use gtk::glib::translate::ToGlibPtr;
    use gtk::prelude::*;

    let webview = webview.downgrade();
    let works = Cell::new(true);
    clock.connect_after_paint(move |clock| {
        if !works.get() {
            return;
        }
        let Some(window) = webview.upgrade().and_then(|webview| webview.window()) else {
            return;
        };
        // Looked up on every frame, because the window can move to another screen.
        let Some(monitor) = window.display().monitor_at_window(&window) else {
            return;
        };
        let rate = i64::from(monitor.refresh_rate()); // in mHz
        if rate <= 0 {
            return;
        }
        // SAFETY: the timings belong to the clock and stay alive during this signal, which runs
        // on the main thread. For the writes, see INTERVAL_OFFSETS.
        unsafe {
            let clock: *mut gtk::gdk::ffi::GdkFrameClock = clock.to_glib_none().0;
            let timings = gtk::gdk::ffi::gdk_frame_clock_get_current_timings(clock);
            // Set already when GTK does hear from the compositor.
            if timings.is_null() || gtk::gdk::ffi::gdk_frame_timings_get_refresh_interval(timings) != 0 {
                return;
            }
            if !set_refresh_interval(timings, 1_000_000_000 / rate) {
                works.set(false);
                log::info!("This GTK version keeps its default frame rate");
            }
        }
    });
}
