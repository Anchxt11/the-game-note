//! WebKitGTK draws near 60 frames a second by default, even on a faster screen: a 165 Hz
//! screen gets 55 or 82. This lets it follow the screen instead.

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
