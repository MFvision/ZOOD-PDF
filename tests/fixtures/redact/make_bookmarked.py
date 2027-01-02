"""A page with two headings and the bookmarks Word makes of them, and its title
and author in the document's properties: `python3 make_bookmarked.py`."""
import pathlib

stream = b"BT /F1 20 Tf 60 700 Td (Salary of Omar Saleh) Tj 0 -60 Td (Annual report) Tj /F1 12 Tf 0 -40 Td (Keep this line) Tj ET"
objects = [
    b"<< /Type /Catalog /Pages 2 0 R /Outlines 7 0 R >>",
    b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    b"<< /Length %d >>\nstream\n%s\nendstream" % (len(stream), stream),
    b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    b"<< /Title (Salary of Omar Saleh) /Author (People team) >>",
    b"<< /Type /Outlines /First 8 0 R /Last 9 0 R /Count 2 >>",
    b"<< /Title (Salary of Omar Saleh) /Parent 7 0 R /Next 9 0 R /Dest [3 0 R /Fit] >>",
    b"<< /Title (Annual report) /Parent 7 0 R /Prev 8 0 R /Dest [3 0 R /Fit] >>",
]
out, places = b"%PDF-1.7\n", []
for number, body in enumerate(objects, 1):
    places.append(len(out))
    out += b"%d 0 obj\n%s\nendobj\n" % (number, body)
start = len(out)
out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objects) + 1) + b"".join(b"%010d 00000 n \n" % p for p in places)
out += b"trailer\n<< /Size %d /Root 1 0 R /Info 6 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objects) + 1, start)
pathlib.Path(__file__).with_name("bookmarked.pdf").write_bytes(out)
