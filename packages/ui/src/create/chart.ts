import { ARABIC_LETTER, EMU, colourOf, hex, num, rgb, typefaceOf } from './drawingml';
import type { Theme } from './drawingml';
import { attr, childElements, descendants, firstChild, parseXml, textOf } from './xml';
import type { XmlElement } from './xml';

/**
 * An Office chart (`ppt/charts/chart1.xml`) read into what `chartDraw.ts`
 * draws. The numbers and names are the ones the file keeps in the chart
 * itself, as they were when it was last saved; its workbook is not opened.
 *
 * Read: columns and bars (side by side, stacked, as shares), lines, areas,
 * pies, rings, points (scatter), bubbles, radar and stock charts, two kinds
 * in one, a second axis; titles, the legend, both axes with their limits,
 * steps, number formats, names and grid; the numbers written on the
 * drawing; colours, own or the theme's.
 *
 * Not as PowerPoint: what is drawn solid there is drawn flat; a gradient is
 * one colour; a pie with a second one beside it is one pie. Not read, and so
 * counted as left out: surfaces, maps and the kinds of 2016 (waterfall,
 * treemap, sunburst, funnel, box and whisker).
 */

/** Past these a chart is not drawn: a crafted file may say any number. */
const MAX_SERIES = 256;
const MAX_POINTS = 32_000;
const MAX_ALL_POINTS = 100_000;
/** Past this a number is no measure of anything, and the sums made with it are no numbers. */
const MAX_NUMBER = 1e30;
/** The longest name or label kept. */
const MAX_WORDS = 500;

export interface Line {
  color: string;
  /** Points. */
  width: number;
  dash?: number[];
}

/** How a shape is painted: `null` for not at all, nothing where the file does not say. */
export interface Paint {
  fill?: string | null;
  line?: Line | null;
  /** A line element with a width or a pattern and no colour of its own. */
  lineWidth?: number;
  dash?: number[];
}

export interface TextLook {
  size?: number;
  bold?: boolean;
  italic?: boolean;
  color?: string;
  latin?: string;
  cs?: string;
  /** Degrees, clockwise. */
  turn?: number;
}

/** A place given by hand: shares of the chart's width and height. */
export interface Place {
  inner: boolean;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
}

export interface Words {
  text: string;
  look: TextLook;
  place?: Place;
  overlay: boolean;
}

export type MarkerShape = 'circle' | 'square' | 'diamond' | 'triangle' | 'x' | 'plus' | 'star' | 'dash' | 'dot';

export interface Marker {
  shape: MarkerShape | 'none' | 'auto';
  size: number;
  paint: Paint;
}

export type LabelPlace = 'outEnd' | 'inEnd' | 'ctr' | 'inBase' | 't' | 'b' | 'l' | 'r' | 'bestFit';

/** What is written beside each point. */
export interface Labels {
  value: boolean;
  category: boolean;
  series: boolean;
  percent: boolean;
  bubble: boolean;
  separator?: string;
  place?: LabelPlace;
  format?: string;
  look: TextLook;
  paint: Paint;
  /** The label's own words, in place of all that. */
  own?: string;
}

export interface Series {
  index: number;
  order: number;
  name: string;
  /** By category, or by point: null where there is none. */
  values: (number | null)[];
  /** Of `values`, as the file formats them. */
  format?: string;
  /** Scatter and bubble charts: where across. */
  xs?: (number | null)[];
  xFormat?: string;
  sizes?: (number | null)[];
  paint: Paint;
  points: Map<number, Paint>;
  /** How far a slice is pulled out, as a share of the radius. */
  pulled: Map<number, number>;
  marker?: Marker;
  smooth: boolean;
  labels?: Labels;
  ownLabels: Map<number, Labels | null>;
  trends: Trend[];
  errors: ErrorBars[];
}

export interface Trend {
  kind: 'linear' | 'exp' | 'log' | 'power' | 'poly' | 'movingAvg';
  order: number;
  period: number;
  name?: string;
  line: Paint;
}

export interface ErrorBars {
  across: boolean;
  plus?: (number | null)[];
  minus?: (number | null)[];
  kind: string;
  amount: number;
  up: boolean;
  down: boolean;
  line: Paint;
}

export type GroupKind = 'bar' | 'line' | 'area' | 'pie' | 'ring' | 'scatter' | 'bubble' | 'radar' | 'stock';

/** Series drawn the same way against the same axes. */
export interface Group {
  kind: GroupKind;
  /** Bars that lie: categories up the side, numbers across. */
  lying: boolean;
  stacking: 'none' | 'stacked' | 'percent';
  gap: number;
  overlap: number;
  /** Each point its own colour (a pie's slices). */
  vary: boolean;
  /** Of the first slice, clockwise from the top. */
  start: number;
  hole: number;
  bubbleScale: number;
  filled: boolean;
  markers: boolean;
  highLow?: Paint;
  upDown?: { gap: number; up: Paint; down: Paint };
  series: Series[];
  axes: string[];
}

export interface Axis {
  id: string;
  kind: 'category' | 'date' | 'value';
  hidden: boolean;
  side: 'l' | 'r' | 't' | 'b';
  reversed: boolean;
  min?: number;
  max?: number;
  step?: number;
  log?: number;
  crossedBy?: string;
  /** Where on the axis it crosses. */
  crosses: 'zero' | 'min' | 'max' | number;
  between: boolean;
  title?: Words;
  format?: string;
  labels: 'nextTo' | 'low' | 'high' | 'none';
  ticks: 'out' | 'in' | 'cross' | 'none';
  every?: number;
  look: TextLook;
  line: Paint;
  grid?: Paint;
  /** What the numbers are divided by, and how that is said. */
  unit: number;
  unitWords?: string;
}

export interface Legend {
  side: 'l' | 'r' | 't' | 'b';
  place?: Place;
  look: TextLook;
  hidden: Set<number>;
  overlay: boolean;
}

export interface Chart {
  groups: Group[];
  axes: Axis[];
  /** Names of the categories, one list for each level: the first the one nearest the drawing. */
  categories: string[][];
  /** As dates or numbers, for an axis that places them by it. */
  categoryValues?: (number | null)[];
  title?: Words;
  legend?: Legend;
  place?: Place;
  blanks: 'gap' | 'zero' | 'span';
  paint: Paint;
  plotPaint: Paint;
  look: TextLook;
  from1904: boolean;
  style: number;
}

const flag = (parent: XmlElement | null, name: string, otherwise: boolean): boolean => {
  const element = firstChild(parent, name);
  if (!element) return otherwise;
  const value = attr(element, 'val');
  // An element with no value is on: the schema's own default.
  return value === undefined || value === '1' || value === 'true';
};
const said = (parent: XmlElement | null, name: string): string | undefined => attr(firstChild(parent, name), 'val');
const amount = (parent: XmlElement | null, name: string): number | undefined => {
  const v = num(said(parent, name)?.replace(/%$/, ''));
  return v !== undefined && Math.abs(v) <= MAX_NUMBER ? v : undefined;
};
/** Which series or point, counted from nought: a number that counts nothing is none. */
const countOf = (parent: XmlElement | null, name: string): number | undefined => {
  const v = amount(parent, name);
  return v !== undefined && Number.isInteger(v) && v >= 0 && v < MAX_POINTS ? v : undefined;
};
const between = (v: number, low: number, high: number) => Math.min(high, Math.max(low, v));

/** A fill of any kind as one colour: a gradient's middle, a pattern's lines. */
function fillOf(parent: XmlElement | null, theme: Theme): string | null | undefined {
  if (!parent) return undefined;
  if (firstChild(parent, 'noFill')) return null;
  const solid = firstChild(parent, 'solidFill');
  if (solid) return seen(solid, theme);
  const stops = childElements(firstChild(firstChild(parent, 'gradFill'), 'gsLst'), 'gs').flatMap((stop) => {
    const color = seen(stop, theme);
    return color ? [rgb(color.slice(1))] : [];
  });
  if (stops.length > 0) {
    const sum = stops.reduce((a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]);
    return hex([sum[0] / stops.length, sum[1] / stops.length, sum[2] / stops.length]);
  }
  const pattern = firstChild(parent, 'pattFill');
  if (pattern) return seen(firstChild(pattern, 'fgClr'), theme);
  return undefined;
}

/** A colour as it is seen on white: one that shows through is paler. */
function seen(element: XmlElement | null, theme: Theme): string | undefined {
  const color = colourOf(element, theme);
  if (!color) return undefined;
  const alpha = num(attr(firstChild(childElements(element)[0] ?? null, 'alpha'), 'val'));
  if (alpha === undefined || alpha >= 100_000) return color;
  const share = between(alpha / 100_000, 0, 1);
  return hex(rgb(color.slice(1)).map((v) => v * share + 255 * (1 - share)) as [number, number, number]);
}

/** Dashes by their names, in widths of the line. */
const DASHES: Record<string, number[]> = {
  dot: [1, 3],
  sysDot: [1, 1],
  dash: [4, 3],
  sysDash: [3, 1],
  lgDash: [8, 3],
  dashDot: [4, 3, 1, 3],
  sysDashDot: [3, 1, 1, 1],
  lgDashDot: [8, 3, 1, 3],
  lgDashDotDot: [8, 3, 1, 3, 1, 3],
  sysDashDotDot: [3, 1, 1, 1, 1, 1],
};

function paintOf(spPr: XmlElement | null, theme: Theme): Paint {
  const out: Paint = {};
  if (!spPr) return out;
  const fill = fillOf(spPr, theme);
  if (fill !== undefined) out.fill = fill;
  const ln = firstChild(spPr, 'ln');
  if (ln) {
    const width = num(attr(ln, 'w'));
    if (width !== undefined) out.lineWidth = between(width * EMU, 0, 72);
    const dash = DASHES[said(ln, 'prstDash') ?? ''];
    if (dash) out.dash = dash;
    const color = fillOf(ln, theme);
    if (color === null) out.line = null;
    else if (color) out.line = lineIn(out, color, 0.75);
  }
  return out;
}

/** A line in `color`, as wide and as broken as `paint` says. */
export function lineIn(paint: Paint, color: string, width: number): Line {
  const wide = paint.lineWidth ?? width;
  return { color, width: wide, ...(paint.dash ? { dash: paint.dash.map((d) => d * Math.max(0.5, wide)) } : {}) };
}

function lookOf(rPr: XmlElement | null, theme: Theme): TextLook {
  const out: TextLook = {};
  const size = num(attr(rPr, 'sz'));
  if (size !== undefined) out.size = between(size / 100, 1, 400);
  const b = attr(rPr, 'b');
  if (b !== undefined) out.bold = b === '1' || b === 'true';
  const i = attr(rPr, 'i');
  if (i !== undefined) out.italic = i === '1' || i === 'true';
  const color = fillOf(rPr, theme);
  if (color) out.color = color;
  const latin = typefaceOf(attr(firstChild(rPr, 'latin'), 'typeface'), theme.fonts);
  if (latin) out.latin = latin;
  const cs = typefaceOf(attr(firstChild(rPr, 'cs'), 'typeface'), theme.fonts);
  if (cs) out.cs = cs;
  return out;
}

/** The look a `txPr` (or the body of written words) gives its text. */
function bodyLook(body: XmlElement | null, theme: Theme): TextLook {
  const out = lookOf(firstChild(firstChild(firstChild(body, 'p'), 'pPr'), 'defRPr'), theme);
  const bodyPr = firstChild(body, 'bodyPr');
  const rot = num(attr(bodyPr, 'rot'));
  const upright = attr(bodyPr, 'vert');
  // -60,000,000 is Office's own word for "as it fits".
  if (upright === 'vert270') out.turn = -90;
  else if (upright === 'vert') out.turn = 90;
  else if (rot !== undefined && Math.abs(rot) <= 5_400_000) out.turn = rot / 60_000;
  return out;
}

const clip = (text: string) => text.slice(0, MAX_WORDS);

/** Points kept in a cache (`c:strCache`, `c:numCache`, `c:strLit`…), by their number. */
function cached(cache: XmlElement | null): (string | undefined)[] | null {
  if (!cache) return null;
  const out: (string | undefined)[] = [];
  const count = num(said(cache, 'ptCount'));
  for (const pt of childElements(cache, 'pt')) {
    const k = num(attr(pt, 'idx'));
    if (k === undefined || !Number.isInteger(k) || k < 0) continue;
    if (k >= MAX_POINTS) throw new TooManyPoints();
    out[k] = textOf(firstChild(pt, 'v'));
  }
  if (count !== undefined && Number.isInteger(count) && count > out.length && count <= MAX_POINTS) out.length = count;
  return Array.from(out);
}

class TooManyPoints extends Error {}

/** The cache inside a reference to cells, or the values written in the chart itself. */
function cacheIn(parent: XmlElement | null): XmlElement | null {
  for (const child of childElements(parent)) {
    if (['strCache', 'numCache', 'multiLvlStrCache', 'strLit', 'numLit'].includes(child.local)) return child;
    const inner = childElements(child).find((c) => ['strCache', 'numCache', 'multiLvlStrCache'].includes(c.local));
    if (inner) return inner;
  }
  return null;
}

function numbersIn(parent: XmlElement | null): { values: (number | null)[]; format?: string } | null {
  const cache = cacheIn(parent);
  const points = cached(cache);
  if (!points) return null;
  const values = points.map((v) => {
    const n = v === undefined || v.trim() === '' ? NaN : Number(v);
    return Math.abs(n) <= MAX_NUMBER ? n : null;
  });
  const format = textOf(firstChild(cache, 'formatCode')).trim();
  return { values, ...(format ? { format } : {}) };
}

/** Words written by hand: the runs of each paragraph, a line for each. */
function writtenWords(rich: XmlElement | null): string {
  return clip(
    childElements(rich, 'p')
      .map((p) =>
        childElements(p)
          .map((c) => (c.local === 'br' ? '\n' : c.local === 'r' || c.local === 'fld' ? textOf(firstChild(c, 't')) : ''))
          .join(''),
      )
      .join('\n')
      .trim(),
  );
}

/** The words of a `c:tx`: written by hand, or a cell's. */
function wordsIn(tx: XmlElement | null): string {
  const rich = firstChild(tx, 'rich');
  if (rich) return writtenWords(rich);
  const cells = cached(cacheIn(tx));
  if (cells) return clip(cells.filter((c) => c !== undefined && c !== '').join(' ').trim());
  return clip(textOf(firstChild(tx, 'v')).trim());
}

function placeOf(parent: XmlElement | null): Place | undefined {
  const manual = firstChild(firstChild(parent, 'layout'), 'manualLayout');
  if (!manual) return undefined;
  const out: Place = { inner: said(manual, 'layoutTarget') === 'inner' };
  for (const name of ['x', 'y', 'w', 'h'] as const) {
    const v = amount(manual, name);
    if (v === undefined || Math.abs(v) > 2) continue;
    // `factor`, the default: moved from where it would have been. Only a place on the chart says where it is.
    if ((name === 'x' || name === 'y') && said(manual, `${name}Mode`) !== 'edge') continue;
    out[name] = v;
  }
  return out;
}

function wordsOf(element: XmlElement | null, theme: Theme): Words | undefined {
  if (!element) return undefined;
  const tx = firstChild(element, 'tx');
  const rich = firstChild(tx, 'rich');
  const run = rich ? childElements(firstChild(rich, 'p'), 'r')[0] : undefined;
  const look = { ...bodyLook(firstChild(element, 'txPr') ?? rich, theme), ...lookOf(firstChild(run ?? null, 'rPr'), theme) };
  return { text: wordsIn(tx), look, place: placeOf(element), overlay: flag(element, 'overlay', false) };
}

const PLACES: readonly string[] = ['outEnd', 'inEnd', 'ctr', 'inBase', 't', 'b', 'l', 'r', 'bestFit'];

function labelsOf(element: XmlElement | null, theme: Theme, from?: Labels): Labels | null | undefined {
  if (!element) return undefined;
  if (flag(element, 'delete', false)) return null;
  const rich = firstChild(firstChild(element, 'tx'), 'rich');
  const numFmt = firstChild(element, 'numFmt');
  const format = attr(numFmt, 'sourceLinked') === '1' ? undefined : attr(numFmt, 'formatCode');
  const place = said(element, 'dLblPos');
  const separator = firstChild(element, 'separator');
  const own = rich ? writtenWords(rich) : '';
  const run = rich ? childElements(firstChild(rich, 'p'), 'r')[0] : undefined;
  return {
    value: flag(element, 'showVal', from?.value ?? false),
    category: flag(element, 'showCatName', from?.category ?? false),
    series: flag(element, 'showSerName', from?.series ?? false),
    percent: flag(element, 'showPercent', from?.percent ?? false),
    bubble: flag(element, 'showBubbleSize', from?.bubble ?? false),
    separator: separator ? textOf(separator) : from?.separator,
    place: place && PLACES.includes(place) ? (place as LabelPlace) : from?.place,
    format: format ?? from?.format,
    look: { ...from?.look, ...bodyLook(firstChild(element, 'txPr') ?? rich, theme), ...lookOf(firstChild(run ?? null, 'rPr'), theme) },
    paint: { ...from?.paint, ...paintOf(firstChild(element, 'spPr'), theme) },
    ...(own ? { own } : {}),
  };
}

const MARKERS: readonly string[] = ['circle', 'square', 'diamond', 'triangle', 'x', 'plus', 'star', 'dash', 'dot', 'none', 'auto'];

function markerOf(element: XmlElement | null, theme: Theme): Marker | undefined {
  if (!element) return undefined;
  const symbol = said(element, 'symbol');
  return {
    shape: symbol && MARKERS.includes(symbol) ? (symbol as Marker['shape']) : symbol === 'picture' ? 'square' : 'auto',
    size: between(amount(element, 'size') ?? 5, 2, 72),
    paint: paintOf(firstChild(element, 'spPr'), theme),
  };
}

const TRENDS: readonly string[] = ['linear', 'exp', 'log', 'power', 'poly', 'movingAvg'];

function seriesOf(ser: XmlElement, k: number, theme: Theme): Series {
  const values = numbersIn(firstChild(ser, 'val') ?? firstChild(ser, 'yVal'));
  const xs = firstChild(ser, 'xVal');
  const across = numbersIn(xs);
  const sizes = numbersIn(firstChild(ser, 'bubbleSize'));
  const points = new Map<number, Paint>();
  const pulled = new Map<number, number>();
  const all = amount(ser, 'explosion');
  if (all) for (let p = 0; p < (values?.values.length ?? 0); p += 1) pulled.set(p, between(all / 100, 0, 1));
  for (const dPt of childElements(ser, 'dPt')) {
    const at = countOf(dPt, 'idx');
    if (at === undefined) continue;
    points.set(at, paintOf(firstChild(dPt, 'spPr'), theme));
    const out = amount(dPt, 'explosion');
    if (out !== undefined) pulled.set(at, between(out / 100, 0, 1));
  }
  const dLbls = firstChild(ser, 'dLbls');
  const labels = labelsOf(dLbls, theme);
  const ownLabels = new Map<number, Labels | null>();
  // Words of other cells put on the points ("Value from cells"): kept beside the labels, which say only where.
  const cells = cached(descendants(ser, 'dlblRangeCache')[0] ?? null);
  for (const dLbl of childElements(dLbls, 'dLbl')) {
    const at = countOf(dLbl, 'idx');
    if (at === undefined) continue;
    const own = labelsOf(dLbl, theme, labels ?? undefined);
    if (own?.own) own.own = own.own.replaceAll('[CELLRANGE]', cells?.[at] ?? '').trim();
    ownLabels.set(at, own ?? null);
  }
  const marker = markerOf(firstChild(ser, 'marker'), theme);
  return {
    index: countOf(ser, 'idx') ?? k,
    order: countOf(ser, 'order') ?? k,
    name: wordsIn(firstChild(ser, 'tx')),
    values: values?.values ?? [],
    ...(values?.format ? { format: values.format } : {}),
    // Names in place of numbers across: one after another, as Office counts them.
    ...(xs ? { xs: across && across.values.some((v) => v !== null) ? across.values : (values?.values ?? []).map((_, n) => n + 1) } : {}),
    ...(across?.format ? { xFormat: across.format } : {}),
    ...(sizes ? { sizes: sizes.values } : {}),
    paint: paintOf(firstChild(ser, 'spPr'), theme),
    points,
    pulled,
    ...(marker ? { marker } : {}),
    smooth: flag(ser, 'smooth', false),
    ...(labels ? { labels } : {}),
    ownLabels,
    trends: childElements(ser, 'trendline').flatMap((t): Trend[] => {
      const kind = said(t, 'trendlineType');
      if (!kind || !TRENDS.includes(kind)) return [];
      const name = textOf(firstChild(t, 'name')).trim();
      return [
        {
          kind: kind as Trend['kind'],
          order: between(Math.round(amount(t, 'order') ?? 2), 2, 6),
          period: between(Math.round(amount(t, 'period') ?? 2), 2, 255),
          ...(name ? { name: clip(name) } : {}),
          line: paintOf(firstChild(t, 'spPr'), theme),
        },
      ];
    }),
    errors: childElements(ser, 'errBars').map((e): ErrorBars => {
      const type = said(e, 'errBarType') ?? 'both';
      return {
        across: said(e, 'errDir') === 'x',
        kind: said(e, 'errValType') ?? 'fixedVal',
        amount: Math.abs(amount(e, 'val') ?? 1),
        plus: numbersIn(firstChild(e, 'plus'))?.values,
        minus: numbersIn(firstChild(e, 'minus'))?.values,
        up: type !== 'minus',
        down: type !== 'plus',
        line: paintOf(firstChild(e, 'spPr'), theme),
      };
    }),
  };
}

const KINDS: Record<string, GroupKind> = {
  barChart: 'bar',
  bar3DChart: 'bar',
  lineChart: 'line',
  line3DChart: 'line',
  areaChart: 'area',
  area3DChart: 'area',
  pieChart: 'pie',
  pie3DChart: 'pie',
  ofPieChart: 'pie',
  doughnutChart: 'ring',
  scatterChart: 'scatter',
  bubbleChart: 'bubble',
  radarChart: 'radar',
  stockChart: 'stock',
};

function groupOf(element: XmlElement, kind: GroupKind, theme: Theme): Group {
  const grouping = said(element, 'grouping');
  const stacking = grouping === 'stacked' ? 'stacked' : grouping === 'percentStacked' ? 'percent' : 'none';
  const labels = labelsOf(firstChild(element, 'dLbls'), theme);
  const series = childElements(element, 'ser').map((ser, k) => {
    const one = seriesOf(ser, k, theme);
    // The labels of the whole kind, where a series has none of its own.
    if (labels && !firstChild(ser, 'dLbls')) one.labels = labels;
    return one;
  });
  series.sort((a, b) => a.order - b.order);
  const upDown = firstChild(element, 'upDownBars');
  const highLow = firstChild(element, 'hiLowLines');
  const barsOf = (name: string) => paintOf(firstChild(firstChild(upDown, name), 'spPr'), theme);
  return {
    kind,
    lying: said(element, 'barDir') === 'bar',
    stacking,
    gap: between(amount(element, 'gapWidth') ?? 150, 0, 500) / 100,
    overlap: between(amount(element, 'overlap') ?? 0, -100, 100) / 100,
    vary: flag(element, 'varyColors', kind === 'pie' || kind === 'ring'),
    start: between(amount(element, 'firstSliceAng') ?? 0, 0, 360),
    hole: between(amount(element, 'holeSize') ?? 50, 1, 90) / 100,
    bubbleScale: between(amount(element, 'bubbleScale') ?? 100, 0, 300) / 100,
    filled: said(element, 'radarStyle') === 'filled',
    markers:
      kind === 'line' ? flag(element, 'marker', false) : kind === 'radar' ? said(element, 'radarStyle') === 'marker' : kind === 'scatter' ? said(element, 'scatterStyle') !== 'line' : false,
    ...(highLow ? { highLow: paintOf(firstChild(highLow, 'spPr'), theme) } : {}),
    ...(upDown ? { upDown: { gap: between(amount(upDown, 'gapWidth') ?? 150, 0, 500) / 100, up: barsOf('upBars'), down: barsOf('downBars') } } : {}),
    series,
    axes: childElements(element, 'axId').flatMap((a) => attr(a, 'val') ?? []),
  };
}

/** What "in thousands" and the like divide by, and how Office writes it beside the axis. */
const UNITS: Record<string, [number, string]> = {
  hundreds: [1e2, 'Hundreds'],
  thousands: [1e3, 'Thousands'],
  tenThousands: [1e4, '10000'],
  hundredThousands: [1e5, '100000'],
  millions: [1e6, 'Millions'],
  tenMillions: [1e7, '10000000'],
  hundredMillions: [1e8, '100000000'],
  billions: [1e9, 'Billions'],
  trillions: [1e12, 'Trillions'],
};

function axisOf(element: XmlElement, theme: Theme): Axis {
  const scaling = firstChild(element, 'scaling');
  const numFmt = firstChild(element, 'numFmt');
  const side = said(element, 'axPos');
  const crosses = said(element, 'crosses');
  const crossesAt = amount(element, 'crossesAt');
  const labels = said(element, 'tickLblPos');
  const ticks = said(element, 'majorTickMark');
  const grid = firstChild(element, 'majorGridlines');
  const dispUnits = firstChild(element, 'dispUnits');
  const builtIn = UNITS[said(dispUnits, 'builtInUnit') ?? ''];
  const custom = amount(dispUnits, 'custUnit');
  const unitLabel = firstChild(dispUnits, 'dispUnitsLbl');
  const unitWords = unitLabel ? wordsIn(firstChild(unitLabel, 'tx')) || builtIn?.[1] : undefined;
  const title = wordsOf(firstChild(element, 'title'), theme);
  const [min, max, step, log] = [amount(scaling, 'min'), amount(scaling, 'max'), amount(element, 'majorUnit'), amount(scaling, 'logBase')];
  const every = amount(element, 'tickLblSkip');
  const format = attr(numFmt, 'sourceLinked') === '1' ? undefined : attr(numFmt, 'formatCode');
  return {
    id: said(element, 'axId') ?? '',
    kind: element.local === 'valAx' ? 'value' : element.local === 'dateAx' ? 'date' : 'category',
    hidden: flag(element, 'delete', false),
    side: side === 'l' || side === 'r' || side === 't' ? side : 'b',
    reversed: said(scaling, 'orientation') === 'maxMin',
    ...(min !== undefined ? { min } : {}),
    ...(max !== undefined ? { max } : {}),
    ...(step !== undefined && step > 0 ? { step } : {}),
    ...(log !== undefined && log >= 2 && log <= 1000 ? { log } : {}),
    crossedBy: said(element, 'crossAx'),
    crosses: crossesAt ?? (crosses === 'min' ? 'min' : crosses === 'max' ? 'max' : 'zero'),
    between: said(element, 'crossBetween') !== 'midCat',
    ...(title ? { title } : {}),
    ...(format ? { format } : {}),
    labels: labels === 'low' || labels === 'high' || labels === 'none' ? labels : 'nextTo',
    ticks: ticks === 'in' || ticks === 'cross' || ticks === 'none' ? ticks : 'out',
    ...(every !== undefined && every >= 1 ? { every: Math.round(every) } : {}),
    look: bodyLook(firstChild(element, 'txPr'), theme),
    line: paintOf(firstChild(element, 'spPr'), theme),
    ...(grid ? { grid: paintOf(firstChild(grid, 'spPr'), theme) } : {}),
    unit: custom && custom > 0 ? custom : (builtIn?.[0] ?? 1),
    ...(unitWords ? { unitWords } : {}),
  };
}

/** The names of the categories: the longest list any series has. */
function categoriesOf(groups: XmlElement[]): { names: string[][]; values?: (number | null)[]; format?: string } {
  let best: XmlElement | null = null;
  let most = -1;
  for (const group of groups) {
    for (const ser of childElements(group, 'ser')) {
      const cache = cacheIn(firstChild(ser, 'cat'));
      if (!cache) continue;
      const count = num(said(cache, 'ptCount')) ?? childElements(cache, 'pt').length;
      if (count > most) [best, most] = [cache, count];
    }
  }
  if (!best) return { names: [] };
  if (best.local === 'multiLvlStrCache') {
    const names = childElements(best, 'lvl')
      .slice(0, 4)
      .map((level) => (cached(level) ?? []).map((name) => clip(name ?? '')));
    return { names };
  }
  const points = cached(best) ?? [];
  const names = [points.map((name) => clip(name ?? ''))];
  if (!best.local.startsWith('num')) return { names };
  const values = points.map((v) => (v === undefined || v.trim() === '' || !Number.isFinite(Number(v)) ? null : Number(v)));
  const format = textOf(firstChild(best, 'formatCode')).trim();
  return { names, values, ...(format ? { format } : {}) };
}

export interface ReadChart extends Chart {
  /** Of `categoryValues`. */
  categoryFormat?: string;
}

/** The chart in `xml`, or null for one that cannot be drawn here. */
export function readChart(xml: string, theme: Theme): ReadChart | null {
  const root = parseXml(xml);
  if (!root || root.local !== 'chartSpace') return null;
  const chart = firstChild(root, 'chart');
  const plotArea = firstChild(chart, 'plotArea');
  const drawn = childElements(plotArea).filter((c) => c.local.endsWith('Chart'));
  // A kind nothing here draws beside one it does: half a chart would mislead.
  if (drawn.length === 0 || drawn.some((c) => !KINDS[c.local])) return null;
  try {
    const groups = drawn.map((c) => groupOf(c, KINDS[c.local]!, theme)).filter((g) => g.series.length > 0);
    const series = groups.flatMap((g) => g.series);
    const points = series.reduce((sum, s) => sum + s.values.length, 0);
    if (series.length > MAX_SERIES || points > MAX_ALL_POINTS) return null;
    // Nothing kept in the chart: the numbers are only in its workbook.
    if (!series.some((s) => s.values.some((v) => v !== null))) return null;
    const { names, values, format } = categoriesOf(drawn);
    let title = wordsOf(firstChild(chart, 'title'), theme);
    if (flag(chart, 'autoTitleDeleted', false) && !title?.text) title = undefined;
    // One series and no word against it: its name is the title.
    else if (!title?.text && series.length === 1 && series[0]!.name) title = { look: title?.look ?? {}, place: title?.place, overlay: title?.overlay ?? false, text: series[0]!.name };
    if (!title?.text) title = undefined;
    const legend = firstChild(chart, 'legend');
    const side = said(legend, 'legendPos');
    const blanks = said(chart, 'dispBlanksAs');
    const alternate = firstChild(firstChild(root, 'AlternateContent'), 'Choice');
    const style = amount(root, 'style') ?? (amount(alternate, 'style') ?? 102) - 100;
    return {
      groups,
      axes: childElements(plotArea)
        .filter((c) => c.local.endsWith('Ax'))
        .slice(0, 8)
        .map((c) => axisOf(c, theme)),
      categories: names,
      ...(values ? { categoryValues: values } : {}),
      ...(format ? { categoryFormat: format } : {}),
      ...(title ? { title } : {}),
      ...(legend
        ? {
            legend: {
              side: side === 'l' || side === 't' || side === 'b' ? side : 'r',
              place: placeOf(legend),
              look: bodyLook(firstChild(legend, 'txPr'), theme),
              hidden: new Set(childElements(legend, 'legendEntry').flatMap((e) => (flag(e, 'delete', false) ? (countOf(e, 'idx') ?? []) : []))),
              overlay: flag(legend, 'overlay', false),
            } satisfies Legend,
          }
        : {}),
      place: placeOf(plotArea),
      blanks: blanks === 'zero' || blanks === 'span' ? blanks : 'gap',
      paint: paintOf(firstChild(root, 'spPr'), theme),
      plotPaint: paintOf(firstChild(plotArea, 'spPr'), theme),
      look: bodyLook(firstChild(root, 'txPr'), theme),
      from1904: flag(root, 'date1904', false),
      style: between(Math.round(style), 1, 48),
    };
  } catch (error) {
    if (error instanceof TooManyPoints) return null;
    throw error;
  }
}

export const isArabic = (text: string) => ARABIC_LETTER.test(text);
