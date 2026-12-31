//! Pages that are one picture, made to take long: what the search for the
//! blanks of a scanned form (`forms.detect`) has to get through, or give up
//! on, in time. Each is a thousand of what a form has ten of: lines, dots,
//! boxes, slashes, specks.
use std::io::Write as _;

/// The largest page that is read, in pixels: the widest that is taken at its
/// own size, and as long as the limit lets it be.
const LARGEST: (usize, usize) = (1875, 7460);
const A4: (usize, usize) = (1240, 1754);
/// Pixels to a point as it is read.
const DENSITY: f32 = 150.0 / 72.0;

/// A page in shades of grey.
struct Sheet {
    w: usize,
    h: usize,
    px: Vec<u8>,
}

impl Sheet {
    fn new((w, h): (usize, usize)) -> Self {
        Self {
            w,
            h,
            px: vec![255; w * h],
        }
    }

    fn fill(&mut self, x0: usize, y0: usize, x1: usize, y1: usize, grey: u8) {
        for y in y0..y1.min(self.h) {
            let row = y * self.w;
            self.px[row + x0.min(self.w)..row + x1.min(self.w)].fill(grey);
        }
    }

    fn frame(&mut self, x0: usize, y0: usize, side: (usize, usize), thick: usize) {
        let (x1, y1) = (x0 + side.0, y0 + side.1);
        self.fill(x0, y0, x1, y0 + thick, 0);
        self.fill(x0, y1 - thick, x1, y1, 0);
        self.fill(x0, y0, x0 + thick, y1, 0);
        self.fill(x1 - thick, y0, x1, y1, 0);
    }

    /// The places of a grid, from its top-left corners.
    fn places(&self, across: usize, down: usize) -> Vec<(usize, usize)> {
        let (w, h) = (self.w - across, self.h - down);
        (4..h)
            .step_by(down)
            .flat_map(|y| (4..w).step_by(across).map(move |x| (x, y)))
            .collect()
    }

    /// The page as a file: one picture, `points` large.
    fn file(&self, points: (f32, f32)) -> Vec<u8> {
        let mut z = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::fast());
        z.write_all(&self.px).unwrap();
        let picture = super::stream(
            &format!(
                "/Type /XObject /Subtype /Image /Width {} /Height {} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode",
                self.w, self.h
            ),
            &z.finish().unwrap(),
        );
        page_of(
            points,
            &format!("{} 0 0 {} 0 0", points.0, points.1),
            picture,
            1,
        )
    }

    fn page(&self) -> Vec<u8> {
        self.file((self.w as f32 / DENSITY, self.h as f32 / DENSITY))
    }
}

/// A page that draws one picture `times` over, each placed by `matrix`.
fn page_of(points: (f32, f32), matrix: &str, picture: Vec<u8>, times: usize) -> Vec<u8> {
    let content = format!("q {matrix} cm /I Do Q\n").repeat(times);
    super::file_of(&[
        super::s(super::CATALOG),
        super::s(super::PAGES1),
        super::s(&format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {} {}] /Contents 4 0 R /Resources << /XObject << /I 5 0 R >> >> >>",
            points.0, points.1
        )),
        super::stream("", content.as_bytes()),
        picture,
    ])
}

fn grey(side: usize) -> Vec<u8> {
    super::stream(
        &format!("/Type /XObject /Subtype /Image /Width {side} /Height {side} /ColorSpace /DeviceGray /BitsPerComponent 8"),
        &vec![255; side * side],
    )
}

/// Draws one kind of picture over a sheet.
type Drawn = fn(&mut Sheet);

/// The pictures, by name.
pub fn cases() -> Vec<(String, Vec<u8>)> {
    let mut out: Vec<(String, Vec<u8>)> = Vec::new();
    let drawn: Vec<(&str, Drawn)> = vec![
        ("black", |s| s.px.fill(0)),
        ("a million specks", |s| {
            let mut rng = super::Rng(7);
            for v in s.px.iter_mut() {
                *v = if rng.below(12) == 0 { 0 } else { 255 };
            }
        }),
        ("grain in every shade", |s| {
            let mut rng = super::Rng(9);
            for v in s.px.iter_mut() {
                *v = rng.next() as u8;
            }
        }),
        ("a line on every fourth row", |s| {
            for y in (0..s.h).step_by(4) {
                s.fill(0, y, s.w, y + 1, 0);
            }
        }),
        (
            "a line a pixel wide on every sixteenth row and column",
            |s| {
                for y in (0..s.h).step_by(16) {
                    s.fill(0, y, s.w, y + 1, 0);
                }
                for x in (0..s.w).step_by(16) {
                    s.fill(x, 0, x + 1, s.h, 0);
                }
            },
        ),
        ("squared paper with a word in its first cells", |s| {
            for y in (4..s.h).step_by(132) {
                s.fill(4, y, s.w - 4, y + 1, 0);
            }
            for x in (4..s.w).step_by(74) {
                s.fill(x, 4, x + 1, s.h - 4, 0);
            }
            for (x, y) in s.places(74, 132) {
                if x == 4 || y == 4 {
                    for k in 0..4 {
                        s.frame(x + 10 + 10 * k, y + 30, (7, 14), 2);
                    }
                }
            }
        }),
        ("a hatching", |s| {
            for y in 0..s.h {
                for x in (3 * y % 24..s.w).step_by(24) {
                    s.fill(x, y, x + 2, y + 1, 0);
                }
            }
        }),
        ("slashes all over", |s| {
            for (x, y) in s.places(12, 22) {
                for i in 0..20 {
                    s.fill(x + (20 - i) / 3, y + i, x + 2 + (20 - i) / 3, y + i + 1, 0);
                }
            }
        }),
        ("boxes to tick all over", |s| {
            for (x, y) in s.places(28, 28) {
                s.frame(x, y, (20, 20), 1);
            }
        }),
        ("boxes to tick with a side lost", |s| {
            for (x, y) in s.places(28, 28) {
                s.frame(x, y, (20, 20), 1);
                s.fill(x + 6, y, x + 12, y + 1, 255);
                s.fill(x + 19, y + 8, x + 20, y + 20, 255);
            }
        }),
        ("dots in step both ways", |s| {
            for (x, y) in s.places(6, 6) {
                s.fill(x, y, x + 2, y + 2, 0);
            }
        }),
        ("dotted lines all over", |s| {
            for (x, y) in s.places(7, 26) {
                s.fill(x, y, x + 2, y + 2, 0);
            }
        }),
        ("lines to write on all over, each with a label", |s| {
            for (x, y) in s.places(130, 30) {
                s.fill(x + 42, y + 20, x + 122, y + 22, 0);
                for k in 0..4 {
                    s.frame(x + 9 * k, y + 8, (6, 12), 2);
                }
            }
        }),
        ("rows of letter boxes all over", |s| {
            for (x, y) in s.places(150, 40) {
                s.fill(x, y + 20, x + 122, y + 22, 0);
                for k in 0..6 {
                    s.fill(x + 24 * k, y + 8, x + 24 * k + 2, y + 20, 0);
                }
            }
        }),
        ("faint specks and every line that is taken", |s| {
            for (x, y) in s.places(11, 11) {
                s.fill(x, y, x + 5, y + 5, 195);
            }
            for (x, y) in s.places(64, 56) {
                s.fill(x, y, x + 52, y + 1, 0);
                s.fill(x + 26, y, x + 27, y + 52, 0);
            }
        }),
        ("frames within frames", |s| {
            for (x, y) in s.places(380, 380) {
                for k in 0..14 {
                    s.frame(x + 12 * k, y + 12 * k, (370 - 24 * k, 370 - 24 * k), 1);
                }
            }
        }),
        ("shaded squares all over", |s| {
            for (x, y) in s.places(26, 26) {
                s.fill(x, y, x + 13, y + 13, 190);
            }
        }),
        ("letters all over", |s| {
            let mut rng = super::Rng(5);
            for (x, y) in s.places(12, 24) {
                let side = (4 + rng.below(6), 7 + rng.below(9));
                s.frame(x, y, side, 2);
            }
        }),
    ];
    for (name, draw) in drawn {
        for (size, which) in [(LARGEST, "the largest page"), (A4, "A4")] {
            let mut sheet = Sheet::new(size);
            draw(&mut sheet);
            out.push((format!("{name}, on {which}"), sheet.page()));
        }
    }

    // Sizes no paper has.
    let mut form = Sheet::new((620, 877));
    for (x, y) in form.places(300, 40) {
        form.fill(x + 60, y + 20, x + 280, y + 21, 0);
        form.frame(x + 10, y + 8, (30, 12), 2);
    }
    for points in [
        (0.5, 0.5),
        (1.0, 14_400.0),
        (14_400.0, 1.0),
        (14_400.0, 14_400.0),
        (900.0, 14_400.0),
        (300.0, 1e9),
    ] {
        out.push((
            format!("a form on a page of {} by {} points", points.0, points.1),
            form.file(points),
        ));
    }
    // A point of a picture for a whole page, a page of ten thousand pictures,
    // and pictures that lie where no page is, or on no plane at all.
    let whole = "595 0 0 842 0 0";
    let a4 = (595.0, 842.0);
    out.push((
        "one pixel for a page".into(),
        page_of(a4, whole, grey(1), 1),
    ));
    out.push((
        "ten thousand pictures".into(),
        page_of(a4, whole, grey(4), 10_000),
    ));
    for matrix in [
        "0 0 0 0 0 0",
        "1e30 0 0 1e30 -1e30 -1e30",
        "595 595 595 595 0 0",
        "-595 0 0 -842 595 842",
        "420 420 -420 420 300 0",
    ] {
        out.push((
            format!("a picture placed by {matrix}"),
            page_of(a4, matrix, grey(8), 1),
        ));
    }
    out
}

/// What a host could say it read on the page: more words than are taken, some
/// of them nowhere, some as large as the page, some without end.
pub fn words() -> String {
    let mut words = Vec::new();
    for i in 0..24_000 {
        let (x, y) = ((i % 120) as f32 * 7.0, (i / 120) as f32 * 17.0);
        let text = ["الاسم", "Name:", "التاريخ", "3", "/"][i % 5];
        words.push(serde_json::json!({ "text": text, "bbox": [x, y, x + 6.0, y + 8.0] }));
    }
    for bbox in [
        [1e30, 1e30, 1e31, 1e31],
        [-1e30, -1e30, 1e30, 1e30],
        [50.0, 50.0, 40.0, 40.0],
        [0.0, 0.0, 0.0, 0.0],
    ] {
        words.insert(0, serde_json::json!({ "text": "Date", "bbox": bbox }));
    }
    let long = "طويل ".repeat(20_000);
    words.insert(
        0,
        serde_json::json!({ "text": long, "bbox": [10.0, 10.0, 90.0, 22.0] }),
    );
    serde_json::json!({ "words": [{ "index": 0, "angle": 720.5, "words": words }] }).to_string()
}
