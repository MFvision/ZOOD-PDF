"""Excel sheets without grid lines whose column titles run over several lines.

    python3 make_titles.py
    soffice --headless --convert-to pdf long-titles-en.xlsx long-titles-ar.xlsx

The rows stand as close as the lines of a title do. Two tables each, the
titles at the foot of their row, where Excel puts them.
"""
from openpyxl import Workbook
from openpyxl.styles import Alignment, Font

SHEETS = {
    "en": (
        "Calibri",
        "Sales by branch",
        ["Branch name and city", "Total sales before tax", "Growth against last year",
         "Number of customers served", "Notes of the branch manager"],
        "Staff by branch",
        ["Branch", "Number of employees at year end", "Average monthly salary",
         "Annual leave days not taken", "Remarks"],
        ["Riyadh", "Jeddah", "Dammam", "Tabuk"],
        ["On plan", "New site", "Under review", "Late"],
    ),
    "ar": (
        "Arial",
        "المبيعات حسب الفرع",
        ["اسم الفرع والمدينة", "إجمالي المبيعات قبل الضريبة", "النمو مقارنة بالعام الماضي",
         "عدد العملاء الذين تمت خدمتهم", "ملاحظات مدير الفرع"],
        "الموظفون حسب الفرع",
        ["الفرع", "عدد الموظفين في نهاية العام", "متوسط الراتب الشهري",
         "أيام الإجازة غير المستخدمة", "ملاحظات"],
        ["الرياض", "جدة", "الدمام", "تبوك"],
        ["حسب الخطة", "موقع جديد", "قيد المراجعة", "متأخر"],
    ),
}
FIGURES = [
    [["250,800", "13%", "354"], ["45,405", "21%", "81"], ["621,042", "24%", "101"], ["908,310", "19%", "531"]],
    [["335", "9,250", "164"], ["299", "8,700", "348"], ["520", "9,100", "500"], ["805", "7,900", "534"]],
]

for name, (font, *tables, places, notes) in SHEETS.items():
    book = Workbook()
    sheet = book.active
    sheet.sheet_view.rightToLeft = name == "ar"
    for column, width in zip("ABCDE", (14, 13, 12, 13, 16)):
        sheet.column_dimensions[column].width = width
    y = 1
    for title, heads, figures in zip(tables[::2], tables[1::2], FIGURES):
        sheet.cell(y, 1, title).font = Font(name=font, size=11, bold=True)
        for x, head in enumerate(heads, 1):
            cell = sheet.cell(y + 1, x, head)
            cell.font = Font(name=font, size=11, bold=True)
            cell.alignment = Alignment(wrap_text=True, vertical="bottom")
        sheet.row_dimensions[y + 1].height = 45
        y += 2
        for place, row, note in zip(places, figures, notes):
            for x, text in enumerate([place, *row, note], 1):
                cell = sheet.cell(y, x, text)
                cell.font = Font(name=font, size=11)
                if 1 < x < 5:
                    cell.alignment = Alignment(horizontal="right")
            y += 1
        y += 1
    book.save(f"long-titles-{name}.xlsx")
