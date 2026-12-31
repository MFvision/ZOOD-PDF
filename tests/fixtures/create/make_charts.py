"""Makes charts.pptx: one slide for each kind of chart, with made-up numbers.

    pip install python-pptx==1.0.2 && python3 make_charts.py

python-pptx writes each chart as PowerPoint does: the numbers in the chart's own part, and
again in a workbook beside it. What each slide is for is said above it.
"""
import datetime
import pathlib

from pptx import Presentation
from pptx.chart.data import BubbleChartData, CategoryChartData, XyChartData
from pptx.dml.color import RGBColor
from pptx.enum.chart import XL_CHART_TYPE as T
from pptx.enum.chart import XL_LABEL_POSITION, XL_LEGEND_POSITION, XL_TICK_LABEL_POSITION
from pptx.oxml.ns import qn
from pptx.util import Inches, Pt

deck = Presentation()
deck.slide_width, deck.slide_height = Inches(10), Inches(7.5)
# One date, so that making the file again changes nothing in it.
deck.core_properties.created = deck.core_properties.modified = datetime.datetime(2026, 12, 31)
deck.core_properties.title = "Charts"


def slide(title):
    page = deck.slides.add_slide(deck.slide_layouts[5])
    page.shapes.title.text = title
    return page


def chart(page, kind, data, box=(0.75, 1.6, 8.5, 5.4), size=14):
    made = page.shapes.add_chart(kind, *(Inches(v) for v in box), data).chart
    made.font.size = Pt(size)
    return made


def categories(names, number_format="General", **series):
    data = CategoryChartData(number_format=number_format)
    data.categories = names
    for name, values in series.items():
        data.add_series(name.replace("_", " "), values)
    return data


QUARTERS = ["Q1", "Q2", "Q3", "Q4"]

# 1. Columns side by side, a title, a legend below, both axes named, the numbers on the columns.
one = chart(slide("Columns"), T.COLUMN_CLUSTERED, categories(QUARTERS, "#,##0", Riyadh=(1200, 1850, 900, 2400), Jeddah=(800, 950, 1300, 1100)))
one.has_title = True
one.chart_title.text_frame.text = "Sales by quarter"
one.has_legend = True
one.legend.position, one.legend.include_in_layout = XL_LEGEND_POSITION.BOTTOM, False
one.value_axis.has_title = True
one.value_axis.axis_title.text_frame.text = "Thousand riyals"
one.category_axis.has_title = True
one.category_axis.axis_title.text_frame.text = "Quarter of 2026"
one.plots[0].has_data_labels = True
one.plots[0].data_labels.number_format, one.plots[0].data_labels.number_format_is_linked = "#,##0", False
one.plots[0].data_labels.position = XL_LABEL_POSITION.OUTSIDE_END

# 2. Bars stacked, with a loss: what is below nought goes the other way. Own colours.
two = chart(slide("Stacked bars"), T.BAR_STACKED, categories(["Retail", "Leasing", "Projects"], "0", Income=(40, 65, 30), Costs=(-25, -15, -45)))
two.has_legend = True
two.legend.position, two.legend.include_in_layout = XL_LEGEND_POSITION.RIGHT, False
for series, color in zip(two.plots[0].series, ("0B7A75", "C1440E")):
    series.format.fill.solid()
    series.format.fill.fore_color.rgb = RGBColor.from_string(color)
two.category_axis.tick_label_position = XL_TICK_LABEL_POSITION.LOW

# 3. Lines with a gap where a month has no number.
three = chart(slide("Lines"), T.LINE_MARKERS, categories(["Jan", "Feb", "Mar", "Apr", "May", "Jun"], "0.0", Visitors=(3.2, 4.1, None, 5.6, 4.9, 6.3), Orders=(1.1, 1.4, 2.0, 2.2, 2.9, 3.4)))
three.has_legend = True
three.legend.position, three.legend.include_in_layout = XL_LEGEND_POSITION.TOP, False

# 4. A pie with the share and the name of each slice.
four = chart(slide("Pie"), T.PIE, categories(["Residential", "Offices", "Shops", "Land"], "0", Portfolio=(45, 25, 20, 10)))
four.has_legend = True
four.legend.position, four.legend.include_in_layout = XL_LEGEND_POSITION.RIGHT, False
four.plots[0].has_data_labels = True
labels = four.plots[0].data_labels
labels.show_percentage, labels.show_value, labels.number_format, labels.number_format_is_linked = True, False, "0%", False

# 5. A ring and stacked areas on one slide.
five = slide("Ring and areas")
ring = chart(five, T.DOUGHNUT, categories(["Done", "Left"], "0", Progress=(72, 28)), (0.4, 1.7, 4.2, 4.6), 12)
ring.has_legend = True
ring.legend.position, ring.legend.include_in_layout = XL_LEGEND_POSITION.BOTTOM, False
areas = chart(five, T.AREA_STACKED, categories(["2023", "2024", "2025", "2026"], "0", Owned=(10, 14, 18, 25), Rented=(20, 18, 15, 12)), (4.9, 1.7, 4.7, 4.6), 12)
areas.has_legend = True
areas.legend.position, areas.legend.include_in_layout = XL_LEGEND_POSITION.BOTTOM, False

# 6. Points placed by two numbers, and bubbles sized by a third.
six = slide("Points and bubbles")
points = XyChartData(number_format="0")
for name, places in (("Villas", ((120, 1.2), (200, 1.9), (310, 2.8))), ("Flats", ((60, 0.5), (90, 0.8), (150, 1.3)))):
    series = points.add_series(name)
    for x, y in places:
        series.add_data_point(x, y)
scatter = chart(six, T.XY_SCATTER, points, (0.4, 1.7, 4.4, 4.6), 12)
scatter.has_legend = True
scatter.legend.position, scatter.legend.include_in_layout = XL_LEGEND_POSITION.BOTTOM, False
sized = BubbleChartData(number_format="0")
series = sized.add_series("Branches")
for x, y, much in ((1, 10, 5), (2, 25, 20), (3, 18, 45)):
    series.add_data_point(x, y, much)
bubbles = chart(six, T.BUBBLE, sized, (5.1, 1.7, 4.5, 4.6), 12)
bubbles.has_legend = False

# 7. Arabic: the first month at the right, the numbers' axis at the right too, Arabic names.
seven = chart(slide("المبيعات الشهرية"), T.COLUMN_CLUSTERED, categories(["يناير", "فبراير", "مارس"], "#,##0", الرياض=(320, 410, 380), جدة=(210, 190, 260)))
seven.has_title = True
seven.chart_title.text_frame.text = "المبيعات بآلاف الريالات"
seven.has_legend = True
seven.legend.position, seven.legend.include_in_layout = XL_LEGEND_POSITION.BOTTOM, False
seven.category_axis.reverse_order = True

# 8. Shares of a whole, and columns with a line over them on an axis of its own (made by hand
#    from two charts: python-pptx has no such kind).
eight = slide("Shares, and two kinds in one")
shares = chart(eight, T.COLUMN_STACKED_100, categories(["North", "South"], "0", Yes=(30, 90), No=(10, 10)), (0.4, 1.7, 4.2, 4.6), 12)
shares.has_legend = True
shares.legend.position, shares.legend.include_in_layout = XL_LEGEND_POSITION.BOTTOM, False
both = chart(eight, T.COLUMN_CLUSTERED, categories(["A", "B", "C"], "0", Units=(100, 150, 120)), (4.9, 1.7, 4.7, 4.6), 12)
line = chart(eight, T.LINE, categories(["A", "B", "C"], "0%", Margin=(0.1, 0.3, 0.2)), (4.9, 1.7, 4.7, 4.6), 12)
plot = both._chartSpace.chart.plotArea
other = line._chartSpace.chart.plotArea
last = plot.findall(qn("c:valAx"))[-1]
series_line = other.find(qn("c:lineChart"))
series_line.find(qn("c:ser")).find(qn("c:idx")).set("val", "1")
series_line.find(qn("c:ser")).find(qn("c:order")).set("val", "1")
for tag, old in (("c:catAx", None), ("c:valAx", None)):
    axis = other.find(qn(tag))
    axis.find(qn("c:axId")).set("val", "9" + axis.find(qn("c:axId")).get("val").lstrip("-"))
    axis.find(qn("c:crossAx")).set("val", "9" + axis.find(qn("c:crossAx")).get("val").lstrip("-"))
    if tag == "c:catAx":
        axis.find(qn("c:delete")).set("val", "1")
    else:
        axis.find(qn("c:axPos")).set("val", "r")
        axis.find(qn("c:crosses")).set("val", "max")
        grid = axis.find(qn("c:majorGridlines"))
        if grid is not None:
            axis.remove(grid)
    last.addnext(axis)
    last = axis
for ref in series_line.findall(qn("c:axId")):
    ref.set("val", "9" + ref.get("val").lstrip("-"))
plot.find(qn("c:barChart")).addnext(series_line)
frame = eight.shapes[-1]._element
eight.part.drop_rel(frame.xpath(".//c:chart/@r:id")[0])
frame.getparent().remove(frame)
both.has_legend = True
both.legend.position, both.legend.include_in_layout = XL_LEGEND_POSITION.BOTTOM, False

deck.save(str(pathlib.Path(__file__).with_name("charts.pptx")))
