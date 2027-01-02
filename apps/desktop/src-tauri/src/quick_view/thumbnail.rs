//! The picture Windows itself has of a file, made by whichever program or
//! codec on this computer knows the kind: what File Explorer shows as a
//! large icon. Quick View asks for it only for a file ZOOD cannot draw, and
//! only for a real picture: a plain program icon says nothing new.
use std::path::Path;

use windows::core::HSTRING;
use windows::Win32::Foundation::SIZE;
use windows::Win32::Graphics::Gdi::{
    DeleteObject, GetDC, GetDIBits, GetObjectW, ReleaseDC, BITMAP, BITMAPINFO, BITMAPINFOHEADER,
    BI_RGB, DIB_RGB_COLORS, HBITMAP,
};
use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED};
use windows::Win32::UI::Shell::{
    IShellItemImageFactory, SHCreateItemFromParsingName, SIIGBF_BIGGERSIZEOK, SIIGBF_THUMBNAILONLY,
};

/// The side asked for, in pixels: as large as Windows keeps them.
const SIDE: i32 = 1024;
/// The largest side taken, whatever a program answers.
const MAX_SIDE: i32 = 8192;

pub fn of(file: &Path) -> Option<Vec<u8>> {
    // SAFETY: plain COM and GDI calls on this thread, every result checked;
    // the bitmap Windows makes for us is ours to delete.
    unsafe {
        let joined = CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok();
        let picture = picture(file);
        if joined {
            CoUninitialize();
        }
        picture
    }
}

unsafe fn picture(file: &Path) -> Option<Vec<u8>> {
    let factory: IShellItemImageFactory =
        SHCreateItemFromParsingName(&HSTRING::from(file.as_os_str()), None).ok()?;
    let bitmap = factory
        .GetImage(
            SIZE { cx: SIDE, cy: SIDE },
            SIIGBF_THUMBNAILONLY | SIIGBF_BIGGERSIZEOK,
        )
        .ok()?;
    let made = pixels(bitmap);
    let _ = DeleteObject(bitmap.into());
    let (width, height, pixels) = made?;
    // All zeroes in the fourth byte: a bitmap that does not use it.
    let see_through = pixels.as_chunks::<4>().0.iter().any(|p| p[3] != 0);
    super::bmp(width, height, &pixels, see_through)
}

unsafe fn pixels(bitmap: HBITMAP) -> Option<(u32, u32, Vec<u8>)> {
    let mut about = BITMAP::default();
    let size = std::mem::size_of::<BITMAP>() as i32;
    if GetObjectW(
        bitmap.into(),
        size,
        Some((&mut about as *mut BITMAP).cast()),
    ) == 0
    {
        return None;
    }
    let (width, height) = (about.bmWidth, about.bmHeight.abs());
    if !(1..=MAX_SIDE).contains(&width) || !(1..=MAX_SIDE).contains(&height) {
        return None;
    }
    let mut info = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: width,
            // Below zero: the top row first.
            biHeight: -height,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };
    let mut pixels = vec![0u8; width as usize * height as usize * 4];
    let screen = GetDC(None);
    let rows = GetDIBits(
        screen,
        bitmap,
        0,
        height as u32,
        Some(pixels.as_mut_ptr().cast()),
        &mut info,
        DIB_RGB_COLORS,
    );
    ReleaseDC(None, screen);
    (rows == height).then_some((width as u32, height as u32, pixels))
}
