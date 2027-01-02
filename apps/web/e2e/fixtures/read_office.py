"""Reads an exported Office file the way Word, Excel or PowerPoint's file
format is read by the usual Python libraries, for e2e/lifecycle.spec.ts.

    python3 -I read_office.py docx|xlsx|pptx <file>

Prints JSON: the file's text, and how many parts it has (paragraphs, sheets
or slides). Exit code 3 when the library is not installed; any other failure
means the file does not open.
"""
import json
import sys


def main() -> int:
    kind, path = sys.argv[1], sys.argv[2]
    try:
        if kind == "docx":
            import docx
        elif kind == "xlsx":
            import openpyxl
        elif kind == "pptx":
            import pptx
        else:
            return 2
    except ImportError:
        return 3

    if kind == "docx":
        document = docx.Document(path)
        lines = [p.text for p in document.paragraphs]
        for table in document.tables:
            for row in table.rows:
                lines.extend(cell.text for cell in row.cells)
        # Text boxes (the "keep the layout" export) are not paragraphs of the body.
        ns = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
        boxed = []
        for paragraph in document.element.body.iter(ns + "p"):
            boxed.append("".join(t.text or "" for t in paragraph.iter(ns + "t")))
        text = "\n".join(lines + boxed)
        parts = len(boxed)
    elif kind == "xlsx":
        book = openpyxl.load_workbook(path)
        cells = []
        for sheet in book.worksheets:
            for row in sheet.iter_rows(values_only=True):
                cells.extend(str(value) for value in row if value is not None)
        text = "\n".join(cells)
        parts = len(book.worksheets)
    else:
        deck = pptx.Presentation(path)
        lines = []
        for slide in deck.slides:
            for shape in slide.shapes:
                if shape.has_text_frame:
                    lines.append(shape.text_frame.text)
        text = "\n".join(lines)
        parts = len(deck.slides)
    json.dump({"text": text, "parts": parts}, sys.stdout, ensure_ascii=False)
    return 0


if __name__ == "__main__":
    sys.exit(main())
