//! A check box or radio button has one picture for each state; the page is
//! drawn with the one it is in. Ticks were missing from every page our own
//! engine draws: exported pictures, Present, Compare (2026-12-31).

use warraq_core::Document;

/// One page with one box, `widget` saying which of its two pictures it shows:
/// `Yes` paints it black, `Off` leaves it empty.
fn page_with(widget: &str) -> Vec<u8> {
    let stream = |content: &str| {
        format!(
            "<< /Type /XObject /Subtype /Form /BBox [0 0 20 20] /Length {} >>\nstream\n{content}\nendstream",
            content.len()
        )
    };
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_string(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Annots [4 0 R] >>".to_string(),
        format!(
            "<< /Type /Annot /Subtype /Widget /FT /Btn /F 4 /Rect [40 40 60 60] \
             /AP << /N << /Yes 5 0 R /Off 6 0 R >> >> {widget} >>"
        ),
        stream("0 g 0 0 20 20 re f"),
        stream("q Q"),
        "<< /V /Yes >>".to_string(),
    ];
    let mut pdf = b"%PDF-1.7\n".to_vec();
    let mut offsets = Vec::new();
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.extend(format!("{} 0 obj\n{object}\nendobj\n", i + 1).bytes());
    }
    let xref = pdf.len();
    pdf.extend(format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1).bytes());
    for offset in offsets {
        pdf.extend(format!("{offset:010} 00000 n \n").bytes());
    }
    pdf.extend(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
            objects.len() + 1
        )
        .bytes(),
    );
    pdf
}

fn ink(widget: &str) -> usize {
    let doc = Document::open(page_with(widget), None).unwrap();
    let page = doc.render_page(0, 1.0).unwrap();
    page.rgba.chunks(4).filter(|dot| dot[0] < 100).count()
}

#[test]
fn a_box_is_drawn_in_the_state_it_is_in() {
    assert!(ink("/AS /Yes") > 300, "ticked");
    assert_eq!(ink("/AS /Off"), 0, "not ticked");
    assert_eq!(ink("/AS /Off /V /Yes"), 0, "/AS decides");
}

#[test]
fn a_box_that_names_no_state_shows_its_value_or_is_off() {
    assert!(ink("/V /Yes") > 300, "its own value");
    assert!(ink("/Parent 7 0 R") > 300, "its question's value");
    assert_eq!(ink(""), 0, "no value");
    assert_eq!(ink("/V /Unknown"), 0, "a value with no picture");
    assert_eq!(ink("/AS 5"), 0, "nonsense");
}
