import type { BlockAlign, FrameBlock, Shape, TextBlock } from './blocks';
import { isArabic, lineIn } from './chart';
import type { Axis, ErrorBars, Group, Labels, Line, Marker, MarkerShape, Paint, ReadChart, Series, TextLook, Trend } from './chart';
import { hex, luminance, rgb } from './drawingml';
import type { Theme } from './drawingml';
import { readFormat, writeValue } from './numberFormat';
import type { NumberShape } from './numberFormat';

/**
 * A chart (`chart.ts`) drawn as frames: its columns, lines and slices as
 * shapes, its words as text that is found and copied like any other.
 *
 * Where the file says a place, a size, a colour or a limit, that is used;
 * what it leaves to PowerPoint is worked out here by the same rules as far
 * as they are known (an axis that starts at nought unless its numbers are
 * close together, room for the longest label), so a chart is the same chart
 * and not the same dots.
 */

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
type Point = [number, number];

const GREY = '#868686';
/** Room inside the chart's edge, and between its parts. */
const PAD = 5;
/** A tick's length. */
const TICK = 3.5;
/** The most marks along an axis: a step a file says may ask for millions. */
const MAX_TICKS = 200;

/** Where a text is held: by its left or right end, or its middle. */
type Held = 'left' | 'center' | 'right';

/** How wide `text` is about: the faces are the core's, and it breaks a line that is wider than its room. */
export function widthOf(text: string, size: number, bold = false): number {
  let widest = 0;
  for (const line of text.split('\n')) {
    let em = 0;
    for (const c of line) {
      if (/[\s.,:;'|!ilIjt()[\]]/.test(c)) em += 0.3;
      else if (/[\u064B-\u065F\u0670\u200B-\u200F]/.test(c)) em += 0;
      else if (/[rf]/.test(c)) em += 0.38;
      else if (/[mwMW%@]/.test(c)) em += 0.92;
      else if (/[A-Z\u0633-\u0636]/.test(c)) em += 0.7;
      else if (/[\u2E80-\u9FFF\uAC00-\uD7AF\uFF00-\uFFEF]/.test(c)) em += 1;
      else em += 0.58;
    }
    widest = Math.max(widest, em);
  }
  return widest * size * (bold ? 1.06 : 1);
}

/** How many lines `text` takes in a room `width` wide. */
function linesIn(text: string, size: number, width: number, bold = false): number {
  let lines = 0;
  for (const paragraph of text.split('\n')) {
    let used = 0;
    lines += 1;
    for (const word of paragraph.split(' ')) {
      const w = widthOf(`${word} `, size, bold);
      if (used > 0 && used + w > width) {
        lines += 1;
        used = 0;
      }
      used += w;
    }
  }
  return lines;
}

const longestWord = (text: string, size: number) => Math.max(...text.split(/\s+/).map((word) => widthOf(word, size)));

/** Past this many points no place is on any page, and the engine may not take the number. */
const FAR = 1e6;
const onPage = (v: number) => Math.abs(v) < FAR;

/** What is drawn, from the back to the front, and the words over it. */
class Canvas {
  readonly layers: { shapes: Shape[]; clip?: Rect }[] = [];
  readonly words: FrameBlock[] = [];
  private shapes: Shape[] = [];
  /** Something was to go to a place that is no number: what is drawn is not the chart. */
  lost = false;

  constructor(
    readonly width: number,
    readonly height: number,
    private readonly theme: Theme,
  ) {}

  /** What is drawn from here on is over what was, and inside `clip` if there is one. */
  layer(clip?: Rect): void {
    this.shapes = [];
    if (clip && ![clip.x, clip.y, clip.w, clip.h].every(onPage)) this.lost = true;
    this.layers.push({ shapes: this.shapes, ...(clip ? { clip } : {}) });
  }

  shape(steps: string, at: number[], fill: string | null | undefined, line: Line | null | undefined): void {
    if (!fill && !line) return;
    if (!at.every(onPage)) {
      this.lost = true;
      return;
    }
    this.shapes.push({ steps, at: at.map((v) => Math.round(v * 100) / 100), ...(fill ? { fill } : {}), ...(line && line.width > 0 ? { line } : {}) });
  }

  rect({ x, y, w, h }: Rect, fill: string | null | undefined, line?: Line | null): void {
    this.shape('MLLLZ', [x, y, x + w, y, x + w, y + h, x, y + h], fill, line);
  }

  path(points: readonly Point[], line: Line | null | undefined, closed = false, fill?: string | null): void {
    if (points.length < 2) return;
    this.shape(`M${'L'.repeat(points.length - 1)}${closed ? 'Z' : ''}`, points.flat(), fill, line);
  }

  /**
   * `text` held at (`x`, `y`): that is its left end, middle or right end,
   * half way up its lines. It breaks into lines past `room`, and is turned
   * about the place it is held.
   */
  text(text: string, look: TextLook, x: number, y: number, held: Held, room?: number, turn = 0): void {
    if (text.trim().length === 0) return;
    const size = look.size ?? 10;
    const wide = widthOf(text, size, look.bold) * 1.15 + size;
    const width = room !== undefined ? Math.min(wide, Math.max(room, size * 2)) : wide;
    const lines = linesIn(text, size, width, look.bold);
    const height = size * 2 * lines;
    const arabic = isArabic(text);
    // The side it is held by, as the start or the end of its own direction.
    const align: BlockAlign = held === 'center' ? 'center' : (held === 'left') === !arabic ? 'start' : 'end';
    const across = held === 'left' ? width / 2 : held === 'right' ? -width / 2 : 0;
    const angle = (turn * Math.PI) / 180;
    const [cx, cy] = [x + across * Math.cos(angle), y + across * Math.sin(angle)];
    const font = arabic ? (look.cs ?? this.theme.fonts.minorCs) : (look.latin ?? this.theme.fonts.minorLatin);
    const block: TextBlock = { type: 'text', text, size, align, dir: arabic ? 'rtl' : 'ltr', spaceBefore: 0, spaceAfter: 0 };
    if (look.bold) block.bold = true;
    if (look.italic) block.italic = true;
    if (look.color) block.color = look.color;
    if (font) block.font = font;
    if (![cx, cy, width, height, turn].every(onPage)) {
      this.lost = true;
      return;
    }
    this.words.push({ type: 'frame', x: cx - width / 2, y: cy - height / 2, width, height, anchor: 'middle', ...(turn ? { turn } : {}), blocks: [block] });
  }

  frames(): FrameBlock[] {
    const drawn = this.layers.filter((l) => l.shapes.length > 0);
    return [
      ...drawn.map(
        (l): FrameBlock => ({
          type: 'frame',
          x: 0,
          y: 0,
          width: this.width,
          height: this.height,
          blocks: [{ type: 'drawing', shapes: l.shapes, ...(l.clip ? { clip: [l.clip.x, l.clip.y, l.clip.w, l.clip.h] } : {}) }],
        }),
      ),
      ...this.words,
    ];
  }
}

/** The colour the chart's style gives the series (or slice) `k` of `n`. */
function styleColor(chart: ReadChart, theme: Theme, k: number, n: number): string {
  const accents = [1, 2, 3, 4, 5, 6].map((a) => theme.colors.get(`accent${a}`) ?? '4f81bd');
  const kind = (chart.style - 1) % 8;
  // The styles in one colour, or in greys, go from dark to light.
  if (kind !== 1) {
    const from = rgb(kind === 0 ? '595959' : accents[kind - 2]!);
    if (kind === 0) return hex(luminance(from, 1, n > 1 ? (0.5 * k) / (n - 1) : 0.15));
    return hex(n > 1 ? luminance(from, 1 - 0.45 * (1 - k / (n - 1)), 0.35 * (k / (n - 1))) : from);
  }
  // Past six the same six again, darker, then lighter.
  const again = Math.floor(k / 6) % 3;
  const color = rgb(accents[k % 6]!);
  return hex(again === 0 ? color : again === 1 ? luminance(color, 0.6, 0) : luminance(color, 0.8, 0.2));
}

/** A scale from `min` to `max`, marked every `step`. */
interface Scale {
  min: number;
  max: number;
  ticks: number[];
  /** Where `v` is along it: 0 at `min`, 1 at `max`. */
  at(v: number): number;
}

/** The next of 1, 2, 5, 10, 20… that is no less than `v`. */
function niceStep(v: number): number {
  const power = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 5]) if (m * power >= v * (1 - 1e-9)) return m * power;
  return 10 * power;
}

/**
 * `axis` without limits nothing fits between: a highest that is no more than
 * the lowest, or none above nought where the marks are powers. The numbers
 * set them then, as where the file gives none. Drawn with them, every mark
 * was at no place at all.
 */
function withRoom(axis: Axis | undefined): Axis | undefined {
  if (!axis) return axis;
  const [min, max] = axis.log ? [axis.min !== undefined && axis.min > 0 ? axis.min : undefined, axis.max !== undefined && axis.max > 0 ? axis.max : undefined] : [axis.min, axis.max];
  const none = min !== undefined && max !== undefined && !(max > min);
  return { ...axis, min: none ? undefined : min, max: none ? undefined : max };
}

function scaleOf(given: Axis | undefined, low: number, high: number, marks: number): Scale {
  const axis = withRoom(given);
  let [lo, hi] = low <= high ? [low, high] : [0, 1];
  if (axis?.log && (axis.min ?? hi) > 0 && hi > 0) {
    const base = axis.log;
    const down = Math.floor(Math.log(Math.max(1e-12, axis.min ?? (lo > 0 ? lo : 1))) / Math.log(base) + 1e-9);
    const up = Math.max(down + 1, Math.ceil(Math.log(axis.max ?? hi) / Math.log(base) - 1e-9));
    const ticks: number[] = [];
    for (let p = down; p <= up && ticks.length < MAX_TICKS; p += 1) ticks.push(base ** p);
    return { min: base ** down, max: base ** up, ticks, at: (v) => (Math.log(Math.max(v, 1e-300)) / Math.log(base) - down) / (up - down) };
  }
  // From nought, unless the numbers are close together and far from it.
  if (lo > 0 && (hi - lo) / hi > 1 / 6) lo = 0;
  else if (lo > 0) lo -= (hi - lo) / 2;
  if (hi < 0 && (hi - lo) / -lo > 1 / 6) hi = 0;
  else if (hi < 0) hi += (hi - lo) / 2;
  if (lo === hi) [lo, hi] = lo === 0 ? [0, 1] : lo > 0 ? [0, hi] : [lo, 0];
  if (axis?.min !== undefined) lo = axis.min;
  if (axis?.max !== undefined) hi = axis.max;
  // One limit past all the numbers: the other end is on its far side.
  if (!(hi > lo)) {
    if (axis?.min === undefined && axis?.max !== undefined) lo = hi - (Math.abs(hi) || 1);
    else hi = lo + (Math.abs(lo) || 1);
  }
  const span = hi - lo;
  let step = axis?.step ?? niceStep(span / Math.max(1, marks));
  if (!(span / step <= MAX_TICKS)) step = niceStep(span / Math.max(1, marks));
  // A little room past the last number; a limit the file gives stays as it is.
  const max = axis?.max ?? (hi > 0 ? Math.ceil((hi + (axis?.min === undefined || hi > 0 ? 0.05 * span : 0)) / step - 1e-9) * step : Math.ceil(hi / step - 1e-9) * step);
  const min = axis?.min ?? (lo < 0 ? Math.floor((lo - 0.05 * span) / step + 1e-9) * step : Math.floor(lo / step + 1e-9) * step);
  const ticks: number[] = [];
  // Counted from the start, not added up: a hundred tenths are not ten.
  for (let k = 0; ticks.length < MAX_TICKS; k += 1) {
    const v = Number((min + k * step).toPrecision(12));
    if (v > max + step * 1e-6) break;
    ticks.push(v);
  }
  return { min, max, ticks, at: (v) => (v - min) / (max - min) };
}

/** Where the categories are along their axis. */
interface Slots {
  count: number;
  /** The middle of category `k`. */
  at(k: number): number;
  /** How much of the axis one takes. */
  width: number;
}

/** The curve through `points`, as PowerPoint smooths a line. */
function smoothed(points: readonly Point[]): { steps: string; at: number[] } {
  const at: number[] = [...points[0]!];
  for (let k = 0; k + 1 < points.length; k += 1) {
    const [a, b, c, d] = [points[Math.max(0, k - 1)]!, points[k]!, points[k + 1]!, points[Math.min(points.length - 1, k + 2)]!];
    at.push(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
  return { steps: `M${'C'.repeat(points.length - 1)}`, at };
}

/** An arc about (`cx`, `cy`) from one angle to another (clockwise from the top), as curves; it starts where the path is. */
function arc(cx: number, cy: number, r: number, from: number, to: number): { steps: string; at: number[] } {
  const parts = Math.max(1, Math.ceil(Math.abs(to - from) / (Math.PI / 2) - 1e-9));
  const turn = (to - from) / parts;
  const k = (4 / 3) * Math.tan(turn / 4) * r;
  const at: number[] = [];
  for (let p = 0; p < parts; p += 1) {
    const [a, b] = [from + p * turn, from + (p + 1) * turn];
    const [x0, y0, x1, y1] = [cx + r * Math.sin(a), cy - r * Math.cos(a), cx + r * Math.sin(b), cy - r * Math.cos(b)];
    at.push(x0 + k * Math.cos(a), y0 + k * Math.sin(a), x1 - k * Math.cos(b), y1 - k * Math.sin(b), x1, y1);
  }
  return { steps: 'C'.repeat(parts), at };
}

const AUTO_MARKERS: readonly MarkerShape[] = ['diamond', 'square', 'triangle', 'x', 'star', 'circle', 'plus', 'dot', 'dash'];

function drawMarker(canvas: Canvas, shape: MarkerShape, x: number, y: number, size: number, fill: string | null, line: Line | null): void {
  const r = size / 2;
  // Marks made of lines only are drawn in the fill's colour where the line has none.
  const thin = line ?? (fill ? { color: fill, width: 0.75 } : null);
  switch (shape) {
    case 'circle':
    case 'dot': {
      const s = shape === 'dot' ? r * 0.6 : r;
      const { steps, at } = arc(x, y, s, 0, 2 * Math.PI);
      canvas.shape(`M${steps}Z`, [x, y - s, ...at], fill, line);
      break;
    }
    case 'square':
      canvas.rect({ x: x - r, y: y - r, w: size, h: size }, fill, line);
      break;
    case 'dash':
      canvas.rect({ x: x - r, y: y - size / 8, w: size, h: size / 4 }, fill, line);
      break;
    case 'diamond':
      canvas.path([[x, y - r], [x + r, y], [x, y + r], [x - r, y]], line, true, fill);
      break;
    case 'triangle':
      canvas.path([[x, y - r], [x + r, y + r], [x - r, y + r]], line, true, fill);
      break;
    case 'x':
    case 'star':
    case 'plus':
      if (shape !== 'plus') {
        canvas.path([[x - r, y - r], [x + r, y + r]], thin);
        canvas.path([[x - r, y + r], [x + r, y - r]], thin);
      }
      if (shape !== 'x') {
        canvas.path([[x, y - r], [x, y + r]], thin);
        if (shape === 'plus') canvas.path([[x - r, y], [x + r, y]], thin);
      }
      break;
  }
}

/** The numbers of a stack: where each part starts and ends. Losses go down from nought by themselves. */
function stacked(group: Group, count: number): { from: number[]; to: number[] }[] {
  const up = new Array<number>(count).fill(0);
  const down = new Array<number>(count).fill(0);
  const whole = new Array<number>(count).fill(0);
  if (group.stacking === 'percent') for (const s of group.series) for (let k = 0; k < count; k += 1) whole[k]! += Math.abs(s.values[k] ?? 0);
  // An area or a line is stacked on the one before whatever its sign.
  const apart = group.kind === 'bar';
  return group.series.map((s) => {
    const from: number[] = [];
    const to: number[] = [];
    for (let k = 0; k < count; k += 1) {
      const own = s.values[k] ?? 0;
      // Divided, not multiplied by one over it: one over the least number there is, is no number.
      const v = group.stacking !== 'percent' ? own : whole[k]! > 0 ? own / whole[k]! : 0;
      const base = apart && v < 0 ? down : up;
      from.push(base[k]!);
      base[k]! += v;
      to.push(base[k]!);
    }
    return { from, to };
  });
}

/** What Office calls a trend line that has no name of its own. */
const TREND_WORDS: Record<Trend['kind'], string> = {
  linear: 'Linear',
  log: 'Log.',
  exp: 'Expon.',
  power: 'Power',
  poly: 'Poly.',
  movingAvg: 'Moving average',
};

/** The straight or bent line through points by least squares, or null where there is none. */
export function trendOf(trend: Trend, points: readonly Point[]): ((x: number) => number) | null {
  const fit = (list: readonly Point[], order: number): number[] | null => {
    const n = order + 1;
    if (list.length < n) return null;
    // Centred and scaled, so that years to the sixth power still count.
    const rows = Array.from({ length: n }, (_, r) => [
      ...Array.from({ length: n }, (_, c) => list.reduce((sum, [x]) => sum + x ** (r + c), 0)),
      list.reduce((sum, [x, y]) => sum + y * x ** r, 0),
    ]);
    for (let c = 0; c < n; c += 1) {
      let best = c;
      for (let r = c + 1; r < n; r += 1) if (Math.abs(rows[r]![c]!) > Math.abs(rows[best]![c]!)) best = r;
      [rows[c], rows[best]] = [rows[best]!, rows[c]!];
      if (Math.abs(rows[c]![c]!) < 1e-12) return null;
      for (let r = 0; r < n; r += 1) {
        if (r === c) continue;
        const f = rows[r]![c]! / rows[c]![c]!;
        for (let k = c; k <= n; k += 1) rows[r]![k]! -= f * rows[c]![k]!;
      }
    }
    return rows.map((row, r) => row[n]! / row[r]!);
  };
  const xs = points.map((p) => p[0]);
  const mid = (Math.min(...xs) + Math.max(...xs)) / 2;
  const half = (Math.max(...xs) - Math.min(...xs)) / 2 || 1;
  const value = (c: number[], x: number) => c.reduce((sum, v, k) => sum + v * x ** k, 0);
  if (trend.kind === 'linear' || trend.kind === 'poly') {
    const c = fit(points.map(([x, y]): Point => [(x - mid) / half, y]), trend.kind === 'poly' ? trend.order : 1);
    return c && ((x) => value(c, (x - mid) / half));
  }
  if (trend.kind === 'movingAvg') return null;
  const [logX, logY] = [trend.kind !== 'exp', trend.kind !== 'log'];
  if (points.some(([x, y]) => (logX && x <= 0) || (logY && y <= 0))) return null;
  const c = fit(points.map(([x, y]): Point => [logX ? Math.log(x) : x, logY ? Math.log(y) : y]), 1);
  return (
    c &&
    ((x) => {
      const y = value(c, logX ? Math.log(x) : x);
      return logY ? Math.exp(y) : y;
    })
  );
}

/** How far an error bar reaches up and down from point `k`. */
function errorOf(bars: ErrorBars, values: readonly (number | null)[], k: number): [number, number] {
  const v = values[k] ?? 0;
  const known = values.filter((x): x is number => x !== null);
  const mean = known.reduce((a, b) => a + b, 0) / Math.max(1, known.length);
  const spread = Math.sqrt(known.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, known.length - 1));
  const by =
    bars.kind === 'percentage' ? (Math.abs(v) * bars.amount) / 100 : bars.kind === 'stdDev' ? spread * bars.amount : bars.kind === 'stdErr' ? spread / Math.sqrt(Math.max(1, known.length)) : bars.amount;
  if (bars.kind === 'cust') return [bars.plus?.[k] ?? bars.plus?.[0] ?? 0, bars.minus?.[k] ?? bars.minus?.[0] ?? 0];
  return [by, by];
}

class ChartDrawing {
  readonly canvas: Canvas;
  readonly base: TextLook;
  private readonly shapes = new Map<string, NumberShape>();
  /** Series count across the whole chart, for the styles in one colour. */
  private readonly total: number;

  constructor(
    readonly chart: ReadChart,
    readonly width: number,
    readonly height: number,
    readonly theme: Theme,
  ) {
    this.canvas = new Canvas(width, height, theme);
    const { turn: _, ...look } = chart.look;
    this.base = { size: 10, color: `#${theme.colors.get('dk1') ?? '000000'}`, ...look };
    this.total = Math.max(1, ...chart.groups.flatMap((g) => g.series.map((s) => s.index + 1)));
  }

  /** `value` as `code` writes it. */
  number(value: number, code: string | undefined): string {
    const key = code ?? 'General';
    let shape = this.shapes.get(key);
    if (!shape) {
      shape = readFormat(key);
      this.shapes.set(key, shape);
    }
    // A Hijri date is written with its Gregorian day: no chart says which reckoning it wants.
    return writeValue(value, shape, this.chart.from1904, (v) => writeValue(v, readFormat('yyyy-mm-dd'), this.chart.from1904, String).text).text;
  }

  look(look: TextLook, more: TextLook = {}): TextLook {
    return { ...this.base, ...more, ...look };
  }

  seriesColor(series: Series): string {
    return styleColor(this.chart, this.theme, series.index, this.total);
  }

  /** The fill and outline of an area of `series`, at point `k` of it. */
  areaPaint(series: Series, k?: number, vary = false, count = 1): { fill: string | null; line: Line | null } {
    const own = k === undefined ? undefined : series.points.get(k);
    const auto = vary && k !== undefined ? styleColor(this.chart, this.theme, k, count) : this.seriesColor(series);
    const fill = own?.fill !== undefined ? own.fill : vary && series.paint.fill === undefined ? auto : series.paint.fill !== undefined ? series.paint.fill : auto;
    return { fill, line: own?.line !== undefined ? own.line : (series.paint.line ?? null) };
  }

  /** The line a series is drawn as, or null for points only. */
  linePaint(series: Series, width = 2.25): Line | null {
    if (series.paint.line !== undefined) return series.paint.line;
    return lineIn(series.paint, this.seriesColor(series), width);
  }

  markerPaint(series: Series, marker: Marker | undefined, k?: number): { shape: MarkerShape; size: number; fill: string | null; line: Line | null } | null {
    if (marker?.shape === 'none') return null;
    const own = k === undefined ? undefined : series.points.get(k);
    const color = series.paint.line?.color ?? this.seriesColor(series);
    const shape = !marker || marker.shape === 'auto' ? AUTO_MARKERS[series.index % AUTO_MARKERS.length]! : marker.shape;
    const paint = marker?.paint ?? {};
    return {
      shape,
      size: marker?.size ?? 5,
      fill: own?.fill !== undefined ? own.fill : paint.fill !== undefined ? paint.fill : color,
      line: own?.line !== undefined ? own.line : (paint.line ?? null),
    };
  }

  draw(): FrameBlock[] | null {
    const { chart, canvas, width, height } = this;
    canvas.layer();
    canvas.rect({ x: 0, y: 0, w: width, h: height }, chart.paint.fill, chart.paint.line);
    let room: Rect = { x: PAD, y: PAD, w: Math.max(1, width - 2 * PAD), h: Math.max(1, height - 2 * PAD) };
    room = this.title(room);
    room = this.legend(room);
    const round = chart.groups.filter((g) => g.kind === 'pie' || g.kind === 'ring');
    const radar = chart.groups.filter((g) => g.kind === 'radar');
    const flat = chart.groups.filter((g) => !round.includes(g) && !radar.includes(g));
    if (flat.length > 0) this.plot(flat, room);
    for (const group of round) this.pie(group, this.placed(room));
    if (radar.length > 0) this.radar(radar, this.placed(room));
    return canvas.lost ? null : canvas.frames();
  }

  /** The place the file gives the drawing, or the room left for it. */
  placed(room: Rect): Rect {
    const p = this.chart.place;
    if (p?.w === undefined || p.h === undefined || p.x === undefined || p.y === undefined || p.w <= 0 || p.h <= 0) return room;
    return { x: p.x * this.width, y: p.y * this.height, w: p.w * this.width, h: p.h * this.height };
  }

  title(room: Rect): Rect {
    const title = this.chart.title;
    if (!title) return room;
    const look = this.look(title.look, { size: this.base.size! * 1.2, bold: true });
    const size = look.size!;
    const wide = Math.min(widthOf(title.text, size, look.bold) * 1.15 + size, this.width * 0.9);
    const high = linesIn(title.text, size, wide, look.bold) * size * 1.3;
    const { x, y } = title.place ?? {};
    const cx = x === undefined ? this.width / 2 : x * this.width + wide / 2;
    const cy = y === undefined ? room.y + high / 2 : y * this.height + high / 2;
    this.canvas.text(title.text, look, cx, cy, 'center', this.width * 0.9, title.look.turn ?? 0);
    if (title.overlay) return room;
    const used = Math.min(high + PAD, room.h * 0.5);
    return { ...room, y: room.y + used, h: room.h - used };
  }

  trendLine(trend: Trend): Line | null {
    return trend.line.line === undefined ? lineIn(trend.line, '#000000', 1) : trend.line.line;
  }

  /** What the legend says: a series each, or a slice each. */
  entries(): { text: string; draw: (x: number, y: number, size: number) => void; wide: boolean }[] {
    const { chart, canvas } = this;
    const out: { text: string; draw: (x: number, y: number, size: number) => void; wide: boolean; index: number }[] = [];
    const swatch = (fill: string | null, line: Line | null) => (x: number, y: number, size: number) => {
      const s = size * 0.6;
      canvas.rect({ x: x + (size - s) / 2, y: y - s / 2, w: s, h: s }, fill, line ?? (fill ? undefined : { color: GREY, width: 0.5 }));
    };
    let index = 0;
    for (const group of chart.groups) {
      const slices = group.vary && group.series.length > 0 && (group.kind === 'pie' || group.kind === 'ring' || (group.series.length === 1 && group.kind === 'bar'));
      if (slices) {
        const series = group.series[0]!;
        const count = Math.max(series.values.length, chart.categories[0]?.length ?? 0);
        for (let k = 0; k < count && k < 200; k += 1) {
          const { fill, line } = this.areaPaint(series, k, true, count);
          out.push({ text: this.category(k), draw: swatch(fill, line), wide: false, index: k });
        }
        index += count;
        continue;
      }
      for (const series of group.series) {
        const own = index;
        index += 1;
        const text = series.name || `${series.index + 1}`;
        if (['line', 'scatter', 'stock'].includes(group.kind) || (group.kind === 'radar' && !group.filled)) {
          const line = group.kind === 'stock' && series.paint.line === undefined ? null : this.linePaint(series);
          const marker = this.seriesMarker(group, series);
          out.push({
            text,
            wide: true,
            index: own,
            draw: (x, y, size) => {
              if (line) canvas.path([[x, y], [x + size * 2, y]], line);
              if (marker) drawMarker(canvas, marker.shape, x + size, y, Math.min(marker.size, size), marker.fill, marker.line);
            },
          });
        } else {
          const { fill, line } = this.areaPaint(series);
          out.push({ text, draw: swatch(fill, line), wide: false, index: own });
        }
      }
    }
    // Trend lines are named after the series, as Office does.
    for (const series of chart.groups.flatMap((group) => (group.stacking === 'none' ? group.series : []))) {
      for (const trend of series.trends) {
        const line = this.trendLine(trend);
        const text = trend.name ?? `${TREND_WORDS[trend.kind]} (${series.name || series.index + 1})`;
        if (line) out.push({ text, wide: true, index, draw: (x, y, size) => canvas.path([[x, y], [x + size * 2, y]], line) });
        index += 1;
      }
    }
    const shown = out.filter((e) => !chart.legend?.hidden.has(e.index));
    // Columns on top of each other are named from the top down, as they stand.
    const first = chart.groups[0];
    const upright = chart.legend && ['l', 'r'].includes(chart.legend.side) && first && first.stacking !== 'none' && !first.lying && chart.groups.length === 1;
    return upright ? shown.reverse() : shown;
  }

  legend(room: Rect): Rect {
    const legend = this.chart.legend;
    if (!legend) return room;
    const entries = this.entries();
    if (entries.length === 0) return room;
    const { canvas } = this;
    let look = this.look(legend.look);
    const beside = legend.side === 'l' || legend.side === 'r';
    const given = legend.place;
    const [gx, gy] = [given?.x, given?.y];
    canvas.layer();
    if (beside) {
      const most = Math.max(...entries.map((e) => widthOf(e.text, look.size!, look.bold) + look.size! * (e.wide ? 2.5 : 1.5))) + look.size!;
      const wide = Math.min(most, given?.w !== undefined ? Math.max(given.w * this.width, look.size! * 3) : this.width * 0.4);
      const key = (e: (typeof entries)[number]) => look.size! * (e.wide ? 2.4 : 1.2);
      const lines = () => entries.map((e) => linesIn(e.text, look.size!, wide - key(e)) * look.size! * 1.45);
      let heights = lines();
      let sum = heights.reduce((a, b) => a + b, 0);
      if (sum > room.h) {
        look = { ...look, size: Math.max(4, (look.size! * room.h) / sum) };
        heights = lines();
        sum = heights.reduce((a, b) => a + b, 0);
      }
      const x = gx !== undefined ? gx * this.width : legend.side === 'l' ? room.x : room.x + room.w - wide;
      let y = gy !== undefined ? gy * this.height : room.y + Math.max(0, (room.h - sum) / 2);
      entries.forEach((e, k) => {
        const middle = y + heights[k]! / 2;
        e.draw(x, middle, look.size!);
        canvas.text(e.text, look, x + key(e), middle, 'left', wide - key(e));
        y += heights[k]!;
      });
      if (legend.overlay) return room;
      const used = wide + PAD;
      return { ...room, x: legend.side === 'l' ? room.x + used : room.x, w: Math.max(1, room.w - used) };
    }
    const size = look.size!;
    const across = given?.w !== undefined ? given.w * this.width : room.w;
    const rows: { e: (typeof entries)[number]; w: number }[][] = [[]];
    let used = 0;
    for (const e of entries) {
      const w = Math.min(across, widthOf(e.text, size, look.bold) * 1.05 + size * (e.wide ? 3.6 : 2.4));
      if (used > 0 && used + w > across) {
        rows.push([]);
        used = 0;
      }
      rows[rows.length - 1]!.push({ e, w });
      used += w;
    }
    const high = rows.length * size * 1.5;
    const top = gy !== undefined ? gy * this.height : legend.side === 't' ? room.y : room.y + room.h - high;
    rows.forEach((row, r) => {
      const wide = row.reduce((sum, i) => sum + i.w, 0);
      let x = (gx !== undefined ? gx * this.width : room.x) + Math.max(0, (across - wide) / 2);
      const y = top + (r + 0.5) * size * 1.5;
      for (const { e, w } of row) {
        const key = size * (e.wide ? 2.4 : 1.2);
        e.draw(x, y, size);
        canvas.text(e.text, look, x + key, y, 'left', Math.max(size, w - key));
        x += w;
      }
    });
    if (legend.overlay) return room;
    const taken = Math.min(high + PAD, room.h * 0.6);
    return { ...room, y: legend.side === 't' ? room.y + taken : room.y, h: room.h - taken };
  }

  /** The name of category `k`; its number where the file names none. */
  category(k: number, format?: string): string {
    const { categories, categoryValues, categoryFormat } = this.chart;
    const value = categoryValues?.[k];
    if (value !== null && value !== undefined) return this.number(value, format ?? categoryFormat);
    return categories.length > 0 ? (categories[0]![k] ?? '') : String(k + 1);
  }

  seriesMarker(group: Group, series: Series, k?: number) {
    // A line with no word on marks has them only where its kind says so.
    if (!series.marker && !group.markers && group.kind !== 'stock') return null;
    if (group.kind === 'stock' && !series.marker) return null;
    return this.markerPaint(series, series.marker, k);
  }

  /** The words of a point's label. */
  labelText(labels: Labels, series: Series, k: number, said: { value: number; category?: string; percent?: number; size?: number; x?: string }): string {
    const value = () => this.number(said.value, labels.format ?? series.format);
    const percent = () => this.number(said.percent ?? 0, labels.format?.includes('%') ? labels.format : '0%');
    const category = said.category ?? said.x ?? '';
    if (labels.own) {
      // A field Office fills in: its words are kept in the file as its name.
      return labels.own
        .replaceAll('[VALUE]', value())
        .replaceAll('[Y VALUE]', value())
        .replaceAll('[X VALUE]', said.x ?? '')
        .replaceAll('[CATEGORY NAME]', category)
        .replaceAll('[SERIES NAME]', series.name)
        .replaceAll('[PERCENTAGE]', percent());
    }
    const parts: string[] = [];
    if (labels.series && series.name) parts.push(series.name);
    if (labels.category && category) parts.push(category);
    if (labels.value) parts.push(value());
    if (labels.percent && said.percent !== undefined) parts.push(percent());
    if (labels.bubble && said.size !== undefined) parts.push(this.number(said.size, labels.format));
    // Beside a slice Office breaks the line before the share.
    return parts.join(labels.separator ?? (labels.percent && labels.category && said.percent !== undefined ? '\n' : ', '));
  }

  labelsAt(series: Series, k: number): Labels | null {
    const own = series.ownLabels.get(k);
    return own === undefined ? (series.labels ?? null) : own;
  }

  label(labels: Labels, text: string, x: number, y: number, held: Held, room?: number): void {
    if (!text) return;
    const look = this.look(labels.look);
    if (labels.paint.fill || labels.paint.line) {
      const w = widthOf(text, look.size!, look.bold) + look.size! * 0.6;
      const h = look.size! * 1.4 * linesIn(text, look.size!, w * 1.2);
      this.canvas.rect({ x: held === 'left' ? x : held === 'right' ? x - w : x - w / 2, y: y - h / 2, w, h }, labels.paint.fill, labels.paint.line);
    }
    this.canvas.text(text, look, x, y, held, room, labels.look.turn ?? 0);
  }

  /** Everything drawn against a pair of axes. */
  plot(groups: Group[], room: Rect): void {
    const { chart, canvas } = this;
    const nothing = (kind: Axis['kind'], side: Axis['side']): Axis => ({
      id: '', kind, hidden: true, side, reversed: false, crosses: 'zero', between: true, labels: 'none', ticks: 'none', look: {}, line: {}, unit: 1,
    });
    // Each kind with the axis its categories (or its numbers across) are on, and the one of its numbers.
    const drawn = groups.map((group) => {
      const own = group.axes.flatMap((id) => chart.axes.find((a) => a.id === id) ?? []);
      const byNumber = group.kind === 'scatter' || group.kind === 'bubble';
      const across = byNumber ? own.find((a) => a.side === 'b' || a.side === 't') : own.find((a) => a.kind !== 'value');
      const cat = across ?? nothing(byNumber ? 'value' : 'category', group.lying ? 'l' : 'b');
      const val = own.find((a) => a !== cat && a.kind === 'value') ?? nothing('value', group.lying ? 'b' : 'l');
      return { group, byNumber, cat, val, count: Math.max(0, ...group.series.map((s) => s.values.length)) };
    });
    const count = Math.max(chart.categories[0]?.length ?? 0, ...drawn.filter((d) => !d.byNumber).map((d) => d.count), 1);
    const lying = drawn.some((d) => d.group.lying);
    const outer = this.placed(room);
    const size = this.base.size!;

    // The scale of each axis of numbers, from everything drawn against it.
    const scales = new Map<Axis, Scale>();
    const percents = new Set<Axis>();
    const stacks = new Map<Group, { from: number[]; to: number[] }[]>();
    const spans = new Map<Axis, [number, number]>();
    const include = (axis: Axis, v: number | null | undefined) => {
      if (v === null || v === undefined || (axis.log && v <= 0)) return;
      const span = spans.get(axis) ?? [Infinity, -Infinity];
      spans.set(axis, [Math.min(span[0], v), Math.max(span[1], v)]);
    };
    for (const { group, byNumber, cat, val, count: n } of drawn) {
      if (group.stacking !== 'none' && !byNumber) {
        const stack = stacked(group, n);
        stacks.set(group, stack);
        for (const { to } of stack) for (const v of to) include(val, v);
        include(val, 0);
        if (group.stacking === 'percent') percents.add(val);
      } else {
        for (const s of group.series) {
          for (const v of s.values) include(val, v);
          for (const bars of s.errors) {
            if (bars.across) continue;
            s.values.forEach((v, k) => {
              if (v === null) return;
              const [up, down] = errorOf(bars, s.values, k);
              if (bars.up) include(val, v + up);
              if (bars.down) include(val, v - down);
            });
          }
        }
      }
      if (byNumber) for (const s of group.series) for (const v of s.xs ?? s.values.map((_, k) => k + 1)) include(cat, v);
      if (group.kind === 'bubble') {
        // Room for half a bubble around the outermost.
        for (const axis of [cat, val]) {
          const [lo, hi] = spans.get(axis) ?? [0, 1];
          const by = (hi - lo || Math.abs(hi) || 1) * 0.12;
          include(axis, lo - by < 0 && lo >= 0 ? 0 : lo - by);
          include(axis, hi + by);
        }
      }
    }
    const flat = (axis: Axis) => axis.side === 'b' || axis.side === 't';
    const isFlat = (axis: Axis) => (drawn.some((d) => d.cat === axis) ? !lying : drawn.some((d) => d.val === axis) ? lying : flat(axis));
    const formatOf = (axis: Axis): string | undefined => {
      if (percents.has(axis)) return axis.format?.includes('%') ? axis.format : '0%';
      if (axis.format) return axis.format;
      // "Linked to source": as the numbers themselves are written.
      const d = drawn.find((x) => x.val === axis || x.cat === axis);
      const source = d?.group.series.find((s) => (d.cat === axis ? s.xFormat : s.format));
      return d?.cat === axis ? source?.xFormat : source?.format;
    };
    for (const { cat, val, byNumber } of drawn) {
      for (const axis of byNumber ? [cat, val] : [val]) {
        if (scales.has(axis)) continue;
        const [lo, hi] = spans.get(axis) ?? [0, 1];
        const labelSize = this.look(axis.look).size!;
        const long = isFlat(axis) ? outer.w * 0.85 : outer.h * 0.85;
        const each = isFlat(axis) ? Math.max(widthOf(this.number(hi, formatOf(axis)), labelSize), widthOf(this.number(lo, formatOf(axis)), labelSize)) + labelSize : labelSize * 2;
        const marks = Math.min(10, Math.max(2, Math.floor(long / each)));
        // Shares of a whole end at the whole.
        const whole = percents.has(axis);
        const fixed = whole ? { ...axis, min: axis.min ?? (lo < 0 ? -1 : 0), max: axis.max ?? (hi > 0 ? 1 : 0) } : axis;
        scales.set(axis, scaleOf(fixed, lo, hi, marks));
      }
    }

    // The categories along their axis: evenly, or by their dates.
    const slots = new Map<Axis, Slots>();
    for (const { cat, val, byNumber, group } of drawn) {
      if (byNumber || slots.has(cat)) continue;
      const values = chart.categoryValues;
      const inside = val.between || group.kind === 'bar';
      if (cat.kind === 'date' && values && count > 1 && values.length >= count && values.every((v) => v !== null)) {
        const days = values as number[];
        const sorted = [...new Set(days)].sort((a, b) => a - b);
        const [first, last] = [sorted[0]!, sorted[sorted.length - 1]!];
        const gap = Math.min(...sorted.slice(1).map((v, k) => v - sorted[k]!));
        if (last > first) {
          const all = last - first + (inside ? gap : 0);
          slots.set(cat, { count, width: gap / all, at: (k) => ((days[k] ?? first) - first + (inside ? gap / 2 : 0)) / all });
          continue;
        }
      }
      slots.set(cat, inside || count < 2 ? { count, width: 1 / count, at: (k) => (k + 0.5) / count } : { count, width: 1 / (count - 1), at: (k) => k / (count - 1) });
    }

    /** Where along `other` the axis crosses it: 0 to 1 from its start, turned round with it. */
    const crossing = (axis: Axis): number => {
      const pair = drawn.find((d) => d.cat === axis || d.val === axis);
      const other = pair ? (pair.cat === axis ? pair.val : pair.cat) : undefined;
      const scale = other && scales.get(other);
      let t = 0;
      if (axis.crosses === 'max') t = 1;
      else if (axis.crosses === 'min' || !other) t = 0;
      else if (scale) t = scale.at(Math.min(scale.max, Math.max(scale.min, axis.crosses === 'zero' ? (other.log ? scale.min : 0) : axis.crosses)));
      else if (typeof axis.crosses === 'number') t = Math.min(1, Math.max(0, (axis.crosses - 1) / count));
      return other?.reversed ? 1 - t : t;
    };
    /** The side its labels are on: at the start (left, bottom), the end, or beside the axis inside the drawing. */
    const labelSide = (axis: Axis): 'start' | 'end' | 'inside' => {
      const pair = drawn.find((d) => d.cat === axis || d.val === axis);
      const other = pair ? (pair.cat === axis ? pair.val : pair.cat) : undefined;
      if (axis.labels === 'low') return other?.reversed ? 'end' : 'start';
      if (axis.labels === 'high') return other?.reversed ? 'start' : 'end';
      const at = crossing(axis);
      return at < 0.001 ? 'start' : at > 0.999 ? 'end' : 'inside';
    };

    const axes = [...new Set(drawn.flatMap((d) => [d.cat, d.val]))].filter((a) => !a.hidden);
    // Written as the numbers are, "0.5" and "1" would both be "1": steps finer than their format are written out.
    const plain = new Set([...scales].flatMap(([axis, scale]) => (new Set(scale.ticks.map((v) => this.number(v / axis.unit, formatOf(axis)))).size < scale.ticks.length ? [axis] : [])));
    const axisText = (axis: Axis, v: number) => this.number(v / axis.unit, plain.has(axis) ? undefined : formatOf(axis));
    const names = Array.from({ length: count }, (_, k) => k);
    const levels = chart.categories.slice(1);
    const lookOfAxis = (axis: Axis) => {
      const { turn: _, ...look } = this.look(axis.look);
      return look;
    };
    const titleLook = (axis: Axis) => this.look(axis.title?.look ?? {}, { bold: true });
    /** Room beside the drawing on each side. */
    const margin = { l: 0, r: 0, t: 0, b: 0 };
    const put = (axis: Axis, need: number) => {
      const side = labelSide(axis);
      const at = isFlat(axis) ? (side === 'end' ? 't' : 'b') : side === 'end' ? 'r' : 'l';
      margin[at] += need;
      return at;
    };
    const given = chart.place?.inner && outer !== room;
    const labelRoom = new Map<Axis, number>();
    for (const axis of axes.filter((a) => !isFlat(a))) {
      const look = lookOfAxis(axis);
      let wide = 0;
      if (axis.labels !== 'none') {
        const scale = scales.get(axis);
        const texts = scale ? scale.ticks.map((v) => axisText(axis, v)) : names.map((k) => this.category(k, axis.format));
        wide = Math.min(Math.max(...texts.map((t) => widthOf(t, look.size!, look.bold))) * 1.08 + 2, outer.w * 0.4);
        if (!scale) for (const level of levels) wide += Math.min(Math.max(...level.map((t) => widthOf(t ?? '', look.size!))) + size, outer.w * 0.2);
      }
      labelRoom.set(axis, wide);
      put(axis, (labelSide(axis) === 'inside' ? 0 : wide) + TICK + 2 + (axis.title ? titleLook(axis).size! * 1.6 : 0) + (axis.unitWords && !axis.title ? look.size! * 1.6 : 0));
    }
    const wideRoom = given ? outer.w : Math.max(10, outer.w - margin.l - margin.r);
    /** How the names along the foot are set: broken into lines, turned, or some left out. */
    const footing = new Map<Axis, { turn: number; every: number; room: number; high: number }>();
    for (const axis of axes.filter(isFlat)) {
      const look = lookOfAxis(axis);
      let high = 0;
      if (axis.labels !== 'none') {
        const scale = scales.get(axis);
        const line = look.size! * 1.35;
        if (scale) high = line;
        else {
          const slot = wideRoom * (slots.get(axis)?.width ?? 1 / count);
          const texts = names.map((k) => this.category(k, axis.format)).filter((t) => t !== '');
          const widest = Math.max(1, ...texts.map((t) => widthOf(t, look.size!, look.bold)));
          const word = Math.max(1, ...texts.map((t) => longestWord(t, look.size!)));
          const byDate = chart.categoryValues !== undefined;
          let every = axis.every ?? 1;
          let turn = axis.look.turn ?? 0;
          let space = slot * every;
          if (!turn && widest > space * 0.96) {
            const broken = Math.max(1, ...texts.map((t) => linesIn(t, look.size!, space, look.bold)));
            if (word <= space * 0.99 && broken <= 3) high = broken * line;
            else if (byDate) {
              every = Math.max(every, Math.ceil((widest + look.size! * 0.6) / slot));
              space = slot * every;
            } else turn = -45;
          }
          if (turn) {
            every = Math.max(every, Math.ceil((look.size! * 1.25) / slot));
            const sin = Math.abs(Math.sin((turn * Math.PI) / 180));
            space = Math.min(widest * 1.15 + look.size!, (outer.h * 0.4) / Math.max(0.2, sin));
            high = Math.max(line, space * sin + look.size! * 0.6);
          }
          high = Math.max(high, line);
          footing.set(axis, { turn, every, room: space, high });
          high += levels.length * line;
        }
      }
      labelRoom.set(axis, high);
      put(axis, (labelSide(axis) === 'inside' ? 0 : high) + TICK + 2 + (axis.title ? titleLook(axis).size! * 1.6 : 0) + (axis.unitWords && !axis.title ? look.size! * 1.6 : 0));
    }
    // Half a label sticks out past the end of an axis.
    if (!given) {
      margin.t = Math.max(margin.t, size * 0.6);
      margin.r = Math.max(margin.r, lying || drawn.some((d) => d.byNumber) ? size * 1.2 : PAD);
    }
    const rect: Rect = given
      ? outer
      : { x: outer.x + margin.l, y: outer.y + margin.t, w: Math.max(10, outer.w - margin.l - margin.r), h: Math.max(10, outer.h - margin.t - margin.b) };

    /** A place in the drawing: `c` along the categories' axis and `v` along the numbers', from 0 to 1. */
    const spot = (cat: Axis, val: Axis, c: number, v: number): Point => {
      const [across, up] = lying ? [val.reversed ? 1 - v : v, cat.reversed ? 1 - c : c] : [cat.reversed ? 1 - c : c, val.reversed ? 1 - v : v];
      return [rect.x + across * rect.w, rect.y + (1 - up) * rect.h];
    };
    const along = (axis: Axis, t: number) => {
      const at = axis.reversed ? 1 - t : t;
      return isFlat(axis) ? rect.x + at * rect.w : rect.y + (1 - at) * rect.h;
    };

    // The ground and the grid.
    canvas.layer();
    canvas.rect(rect, chart.plotPaint.fill, chart.plotPaint.line);
    for (const axis of new Set(drawn.flatMap((d) => [d.cat, d.val]))) {
      if (!axis.grid) continue;
      const line = axis.grid.line === undefined ? lineIn(axis.grid, GREY, 0.75) : axis.grid.line;
      if (!line) continue;
      const scale = scales.get(axis);
      const slot = slots.get(axis);
      const marks = scale ? scale.ticks.map((v) => scale.at(v)) : Array.from({ length: Math.min(count + 1, MAX_TICKS) }, (_, k) => Math.min(1, k * (slot?.width ?? 1)));
      for (const t of marks) {
        const p = along(axis, t);
        canvas.path(isFlat(axis) ? [[p, rect.y], [p, rect.y + rect.h]] : [[rect.x, p], [rect.x + rect.w, p]], line);
      }
    }

    // The drawing itself. What passes a limit the file sets ends at the edge.
    const outside = drawn.some(({ group, val }) => {
      const scale = scales.get(val)!;
      const beyond = (v: number | null) => v !== null && (v > scale.max * (1 + 1e-9) + 1e-12 || v < scale.min - 1e-12 - Math.abs(scale.min) * 1e-9);
      return stacks.get(group)?.some((s) => s.to.some(beyond)) ?? group.series.some((s) => s.values.some(beyond));
    });
    const edge = outside || drawn.some((d) => d.byNumber && (d.cat.min !== undefined || d.cat.max !== undefined)) ? 0 : 3;
    const clipped: Rect = { x: rect.x - edge, y: rect.y - edge, w: rect.w + 2 * edge, h: rect.h + 2 * edge };
    const later: (() => void)[] = [];
    const order: Group['kind'][] = ['area', 'bar', 'stock', 'line', 'scatter', 'bubble'];
    for (const item of [...drawn].sort((a, b) => order.indexOf(a.group.kind) - order.indexOf(b.group.kind))) {
      canvas.layer(clipped);
      const { group, cat, val, byNumber } = item;
      const scale = scales.get(val)!;
      const within = (v: number) => v >= scale.min - 1e-9 * Math.abs(scale.max - scale.min) && v <= scale.max + 1e-9 * Math.abs(scale.max - scale.min);
      const slot = slots.get(cat);
      const zero = cat.crosses === 'max' ? scale.max : cat.crosses === 'min' ? scale.min : typeof cat.crosses === 'number' ? cat.crosses : val.log ? scale.min : 0;
      const ground = Math.min(scale.max, Math.max(scale.min, zero));
      const stack = stacks.get(group);
      if (byNumber) {
        this.points(group, cat, val, scales, (c, v) => spot(cat, val, c, v), rect, later);
        continue;
      }
      if (!slot) continue;
      const place = (k: number, v: number): Point => spot(cat, val, slot.at(k), scale.at(v));
      if (group.kind === 'bar') {
        const n = group.stacking === 'none' ? group.series.length : 1;
        const overlap = group.stacking === 'none' ? group.overlap : 1;
        const units = n - (n - 1) * overlap + group.gap;
        const wide = slot.width / Math.max(0.01, units);
        group.series.forEach((series, s) => {
          const centre = (k: number) => slot.at(k) - slot.width / 2 + wide * (group.gap / 2 + (group.stacking === 'none' ? s * (1 - overlap) : 0) + 0.5);
          series.values.forEach((value, k) => {
            if (value === null) return;
            const [from, to] = stack ? [stack[s]!.from[k]!, stack[s]!.to[k]!] : [ground, value];
            const c = centre(k);
            const [x0, y0] = spot(cat, val, c - wide / 2, scale.at(Math.min(scale.max, Math.max(scale.min, from))));
            const [x1, y1] = spot(cat, val, c + wide / 2, scale.at(Math.min(scale.max, Math.max(scale.min, to))));
            const bar: Rect = { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) };
            const { fill, line } = this.areaPaint(series, k, group.vary && group.series.length === 1, series.values.length);
            canvas.rect(bar, fill, line);
            const labels = this.labelsAt(series, k);
            if (!labels) return;
            const text = this.labelText(labels, series, k, { value, category: this.category(k) });
            const at = labels.place ?? (stack ? 'ctr' : 'outEnd');
            const height = this.look(labels.look).size!;
            const down = to < from || (to === from && value < 0);
            later.push(() => {
              if (lying) {
                const ahead = down !== val.reversed ? -1 : 1;
                const end = ahead > 0 ? bar.x + bar.w : bar.x;
                const start = ahead > 0 ? bar.x : bar.x + bar.w;
                const y = bar.y + bar.h / 2;
                if (at === 'ctr') this.label(labels, text, bar.x + bar.w / 2, y, 'center');
                else if (at === 'inEnd') this.label(labels, text, end - ahead * 3, y, ahead > 0 ? 'right' : 'left');
                else if (at === 'inBase') this.label(labels, text, start + ahead * 3, y, ahead > 0 ? 'left' : 'right');
                else this.label(labels, text, end + ahead * 3, y, ahead > 0 ? 'left' : 'right');
                return;
              }
              const ahead = down !== val.reversed ? 1 : -1;
              const end = ahead < 0 ? bar.y : bar.y + bar.h;
              const start = ahead < 0 ? bar.y + bar.h : bar.y;
              const x = bar.x + bar.w / 2;
              const y = at === 'ctr' ? bar.y + bar.h / 2 : at === 'inEnd' ? end - ahead * height * 0.75 : at === 'inBase' ? start + ahead * height * 0.75 : end + ahead * height * 0.75;
              this.label(labels, text, x, y, 'center');
            });
          });
          this.extras(series, (k) => (stack ? stack[s]!.to[k]! : (series.values[k] ?? null)), (x, v) => spot(cat, val, centre(0) + (x - 1) * slot.width, scale.at(v)), !!stack, later);
        });
        continue;
      }
      // A line's number at a category: on the stack, nought for a gap where the chart says so.
      const valueAt = (s: number, k: number): number | null => {
        const own = group.series[s]!.values[k];
        if (own === null || own === undefined) return chart.blanks === 'zero' && k < item.count ? (stack ? stack[s]!.from[k]! : 0) : null;
        return stack ? stack[s]!.to[k]! : own;
      };
      if (group.kind === 'area') {
        for (let s = 0; s < group.series.length; s += 1) {
          const series = group.series[s]!;
          const top: Point[] = [];
          const foot: Point[] = [];
          for (let k = 0; k < item.count; k += 1) {
            const v = stack ? stack[s]!.to[k]! : (series.values[k] ?? 0);
            top.push(place(k, v));
            foot.push(place(k, stack ? stack[s]!.from[k]! : ground));
          }
          if (top.length === 1) {
            // One category: a block as wide as its slot.
            const [a, b] = [spot(cat, val, 0, scale.at(stack ? stack[s]!.from[0]! : ground)), spot(cat, val, 1, scale.at(stack ? stack[s]!.to[0]! : (series.values[0] ?? 0)))];
            top.splice(0, 1, [a[0], b[1]], b);
            foot.splice(0, 1, a, [b[0], a[1]]);
          }
          const { fill, line } = this.areaPaint(series);
          canvas.path([...top, ...foot.reverse()], line, true, fill);
          series.values.forEach((value, k) => {
            const labels = this.labelsAt(series, k);
            if (!labels || value === null) return;
            const [from, to] = stack ? [stack[s]!.from[k]!, stack[s]!.to[k]!] : [ground, value];
            const [x, y] = place(k, (from + to) / 2);
            const text = this.labelText(labels, series, k, { value, category: this.category(k) });
            later.push(() => this.label(labels, text, x, y, 'center'));
          });
        }
        continue;
      }
      // Lines, and the lines and bars between them (a share's high and low, its opening and close).
      if (group.highLow || group.kind === 'stock') {
        const line = group.highLow?.line === undefined ? lineIn(group.highLow ?? {}, '#000000', 0.75) : group.highLow.line;
        if (group.highLow && line) {
          for (let k = 0; k < item.count; k += 1) {
            const all = group.series.flatMap((x) => x.values[k] ?? []);
            if (all.length > 1) canvas.path([place(k, Math.min(...all)), place(k, Math.max(...all))], line);
          }
        }
      }
      if (group.upDown && group.series.length > 1) {
        const [open, close] = [group.series[0]!, group.series[group.series.length - 1]!];
        const half = slot.width / (1 + group.upDown.gap) / 2;
        for (let k = 0; k < item.count; k += 1) {
          const [a, b] = [open.values[k], close.values[k]];
          if (a === null || a === undefined || b === null || b === undefined) continue;
          const paint: Paint = b >= a ? group.upDown.up : group.upDown.down;
          const [x0, y0] = spot(cat, val, slot.at(k) - half, scale.at(a));
          const [x1, y1] = spot(cat, val, slot.at(k) + half, scale.at(b));
          const fill = paint.fill !== undefined ? paint.fill : b >= a ? '#ffffff' : '#404040';
          canvas.rect({ x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) }, fill, paint.line === undefined ? { color: '#000000', width: 0.75 } : paint.line);
        }
      }
      group.series.forEach((series, s) => {
        const line = group.kind === 'stock' && series.paint.line === undefined ? null : this.linePaint(series);
        const all = Array.from({ length: item.count }, (_, k) => valueAt(s, k));
        this.lines(series, all.map((v, k) => (v === null ? null : place(k, v))), line, chart.blanks === 'span');
        all.forEach((v, k) => {
          if (v === null || !within(v)) return;
          const [x, y] = place(k, v);
          const marker = this.seriesMarker(group, series, k);
          const labels = this.labelsAt(series, k);
          const value = series.values[k];
          if (marker) later.push(() => drawMarker(canvas, marker.shape, x, y, marker.size, marker.fill, marker.line));
          if (labels && value !== null && value !== undefined) {
            const text = this.labelText(labels, series, k, { value, category: this.category(k) });
            later.push(() => this.beside(labels, text, x, y, labels.place ?? 'r'));
          }
        });
        this.extras(series, (k) => all[k] ?? null, (x, v) => spot(cat, val, slot.at(0) + (x - 1) * slot.width, scale.at(v)), !!stack, later);
      });
    }

    // The axes over the drawing, then marks and words over them.
    canvas.layer();
    const taken = { l: 0, r: 0, t: 0, b: 0 };
    for (const axis of axes) {
      const level = isFlat(axis);
      const at = crossing(axis);
      const across = level ? rect.y + (1 - at) * rect.h : rect.x + at * rect.w;
      const line = axis.line.line === undefined ? lineIn(axis.line, GREY, 0.75) : axis.line.line;
      if (line) canvas.path(level ? [[rect.x, across], [rect.x + rect.w, across]] : [[across, rect.y], [across, rect.y + rect.h]], line);
      const side = labelSide(axis);
      // Away from the drawing: down or left at the start, up or right at the end.
      const away = level ? (side === 'end' ? -1 : 1) : side === 'end' ? 1 : -1;
      const scale = scales.get(axis);
      const slot = slots.get(axis);
      const marks = scale ? scale.ticks.map((v) => scale.at(v)) : Array.from({ length: Math.min(count + 1, MAX_TICKS) }, (_, k) => Math.min(1, k * (slot?.width ?? 1)));
      if (line && axis.ticks !== 'none') {
        const reach = [axis.ticks === 'out' ? 0 : -TICK, axis.ticks === 'in' ? 0 : TICK].map((v) => v * away);
        for (const t of marks) {
          const p = along(axis, t);
          canvas.path(level ? [[p, across + reach[0]!], [p, across + reach[1]!]] : [[across + reach[0]!, p], [across + reach[1]!, p]], line);
        }
      }
      const key = level ? (away > 0 ? 'b' : 't') : away < 0 ? 'l' : 'r';
      const edgeAt = level ? (away > 0 ? rect.y + rect.h : rect.y) : away < 0 ? rect.x : rect.x + rect.w;
      // A second axis on the same side stands outside the first.
      const from = (side === 'inside' ? across : edgeAt + taken[key] * away) + away * (TICK + 2);
      const look = lookOfAxis(axis);
      if (axis.labels !== 'none') {
        if (scale) {
          scale.ticks.forEach((v) => {
            const p = along(axis, scale.at(v));
            const text = axisText(axis, v);
            if (level) canvas.text(text, look, p, from + away * look.size! * 0.6, 'center');
            else canvas.text(text, look, from, p, away < 0 ? 'right' : 'left');
          });
        } else if (slot) {
          const foot = footing.get(axis);
          const line = look.size! * 1.35;
          const every = foot?.every ?? axis.every ?? Math.max(1, Math.ceil((look.size! * 1.15) / Math.max(0.01, rect.h * slot.width)));
          for (let k = 0; k < count; k += every) {
            const text = this.category(k, axis.format);
            const p = along(axis, slot.at(k));
            if (!level) canvas.text(text, look, from, p, away < 0 ? 'right' : 'left', outer.w * 0.4);
            else if (foot?.turn) canvas.text(text, look, p, from + away * look.size! * 0.4, foot.turn < 0 === away > 0 ? 'right' : 'left', foot.room, foot.turn);
            else canvas.text(text, look, p, from + away * (line * linesIn(text, look.size!, foot?.room ?? Infinity, look.bold)) / 2, 'center', foot?.room);
          }
          levels.forEach((names, up) => this.level(names, count, (t) => along(axis, t), slot, look, level, from, away, (foot?.high ?? 0) + (up + 0.5) * line, labelRoom.get(axis) ?? 0));
        }
      }
      const labelled = side === 'inside' ? 0 : (labelRoom.get(axis) ?? 0);
      taken[key] += labelled + TICK + 2;
      const words = axis.title?.text || axis.unitWords;
      if (words) {
        const own = axis.title ? titleLook(axis) : look;
        const middle = edgeAt + away * (taken[key] + own.size! * 0.7);
        const { x, y } = axis.title?.place ?? {};
        const turn = axis.title?.look.turn ?? (level ? 0 : -90);
        const upright = Math.abs(turn) > 45;
        const wide = widthOf(words, own.size!, own.bold) * 1.1;
        const [w, h] = upright ? [own.size! * 1.3, wide] : [wide, own.size! * 1.3];
        const cx = x !== undefined ? x * this.width + w / 2 : level ? rect.x + rect.w / 2 : middle;
        const cy = y !== undefined ? y * this.height + h / 2 : level ? middle : rect.y + rect.h / 2;
        canvas.text(words, own, cx, cy, 'center', upright ? rect.h : rect.w, turn);
        taken[key] += own.size! * 1.6;
      }
    }
    canvas.layer();
    for (const step of later) step();
  }

  /** The names over (under) several categories: once for each stretch of them. */
  level(names: string[], count: number, along: (t: number) => number, slot: Slots, look: TextLook, flat: boolean, from: number, away: number, off: number, wide: number): void {
    for (let k = 0; k < count; ) {
      let end = k + 1;
      while (end < count && !names[end]) end += 1;
      const name = names[k];
      if (name) {
        const middle = along((slot.at(k) + slot.at(end - 1)) / 2);
        if (flat) this.canvas.text(name, look, middle, from + away * off, 'center', Math.abs(along(slot.at(end - 1)) - along(slot.at(k))) + Math.abs(along(slot.width) - along(0)));
        else this.canvas.text(name, look, from + away * wide, middle, away < 0 ? 'left' : 'right');
      }
      k = end;
    }
  }

  /** A label beside a mark. */
  beside(labels: Labels, text: string, x: number, y: number, place: string, by = 5): void {
    const size = this.look(labels.look).size!;
    if (place === 't' || place === 'outEnd') this.label(labels, text, x, y - by - size * 0.6, 'center');
    else if (place === 'b') this.label(labels, text, x, y + by + size * 0.6, 'center');
    else if (place === 'l') this.label(labels, text, x - by, y, 'right');
    else if (place === 'ctr') this.label(labels, text, x, y, 'center');
    else this.label(labels, text, x + by, y, 'left');
  }

  /** A line through `points`, broken where there is none. */
  lines(series: Series, points: (Point | null)[], line: Line | null, across: boolean): void {
    if (!line) return;
    let run: Point[] = [];
    const end = () => {
      if (series.smooth && run.length > 2) {
        const { steps, at } = smoothed(run);
        this.canvas.shape(steps, at, null, line);
      } else this.canvas.path(run, line);
      run = [];
    };
    for (const p of points) {
      if (p) run.push(p);
      else if (!across) end();
    }
    end();
  }

  /** The trend through a series and how sure its numbers are. `x` counts the categories from 1. */
  extras(series: Series, value: (k: number) => number | null, place: (x: number, v: number) => Point, inStack: boolean, later: (() => void)[], xs?: (number | null)[]): void {
    const { canvas } = this;
    const at = (k: number) => (xs ? (xs[k] ?? null) : k + 1);
    for (const bars of series.errors) {
      const line = bars.line.line === undefined ? lineIn(bars.line, '#000000', 0.75) : bars.line.line;
      if (!line) continue;
      series.values.forEach((_, k) => {
        const [x, v] = [at(k), value(k)];
        if (x === null || v === null) return;
        const [plus, minus] = errorOf(bars, bars.across ? (xs ?? []) : series.values, k);
        const ends = bars.across
          ? [place(x - (bars.down ? minus : 0), v), place(x + (bars.up ? plus : 0), v)]
          : [place(x, v - (bars.down ? minus : 0)), place(x, v + (bars.up ? plus : 0))];
        later.push(() => {
          canvas.path(ends, line);
          const upright = Math.abs(ends[0]![0] - ends[1]![0]) < 0.01;
          ends.forEach(([ex, ey], n) => {
            if (n === 0 ? !bars.down : !bars.up) return;
            canvas.path(upright ? [[ex - 2.5, ey], [ex + 2.5, ey]] : [[ex, ey - 2.5], [ex, ey + 2.5]], line);
          });
        });
      });
    }
    // Office gives no trend to a stack.
    if (inStack) return;
    for (const trend of series.trends) {
      const line = this.trendLine(trend);
      if (!line) continue;
      const known = series.values.flatMap((_, k): Point[] => {
        const [x, v] = [at(k), value(k)];
        return x === null || v === null ? [] : [[x, v]];
      });
      if (known.length < 2) continue;
      if (trend.kind === 'movingAvg') {
        const averages = known.flatMap(([x], k): Point[] => {
          if (k + 1 < trend.period) return [];
          const last = known.slice(k + 1 - trend.period, k + 1);
          return [place(x, last.reduce((sum, p) => sum + p[1], 0) / trend.period)];
        });
        canvas.path(averages, line);
        continue;
      }
      const curve = trendOf(trend, known);
      if (!curve) continue;
      const [lo, hi] = [Math.min(...known.map((p) => p[0])), Math.max(...known.map((p) => p[0]))];
      const parts = trend.kind === 'linear' ? 1 : 48;
      const bend = Array.from({ length: parts + 1 }, (_, k): Point => {
        const x = lo + ((hi - lo) * k) / parts;
        return place(x, curve(x));
      });
      // The sixth power of a number past all measure: no such curve, and the chart is right without it.
      if (bend.every(([x, y]) => onPage(x) && onPage(y))) canvas.path(bend, line);
    }
  }

  /** Points placed by two numbers, and bubbles sized by a third. */
  points(group: Group, across: Axis, val: Axis, scales: Map<Axis, Scale>, spot: (c: number, v: number) => Point, rect: Rect, later: (() => void)[]): void {
    const [sx, sy] = [scales.get(across)!, scales.get(val)!];
    const { canvas } = this;
    const largest = Math.max(0, ...group.series.flatMap((s) => (s.sizes ?? []).map((v) => Math.abs(v ?? 0))));
    const place = (x: number, v: number) => spot(sx.at(x), sy.at(v));
    for (const series of group.series) {
      const xs = series.xs ?? series.values.map((_, k) => k + 1);
      const list = series.values.map((v, k): Point | null => {
        const x = xs[k];
        return v === null || x === null || x === undefined ? null : place(x, v);
      });
      if (group.kind === 'scatter') this.lines(series, list, this.linePaint(series), this.chart.blanks === 'span');
      list.forEach((p, k) => {
        if (!p || p[0] < rect.x - 1 || p[0] > rect.x + rect.w + 1 || p[1] < rect.y - 1 || p[1] > rect.y + rect.h + 1) return;
        const [x, y] = p;
        const value = series.values[k]!;
        const labels = this.labelsAt(series, k);
        let by = 5;
        if (group.kind === 'bubble') {
          const r = largest > 0 ? (Math.min(rect.w, rect.h) / 8) * group.bubbleScale * Math.sqrt(Math.abs(series.sizes?.[k] ?? 0) / largest) : 4;
          by = r + 2;
          const { fill, line } = this.areaPaint(series, k, group.vary && group.series.length === 1, series.values.length);
          const { steps, at } = arc(x, y, r, 0, 2 * Math.PI);
          if (r > 0) canvas.shape(`M${steps}Z`, [x, y - r, ...at], fill, line);
        } else {
          const marker = series.marker || group.markers ? this.markerPaint(series, series.marker, k) : null;
          if (marker) later.push(() => drawMarker(canvas, marker.shape, x, y, marker.size, marker.fill, marker.line));
        }
        if (labels) {
          const text = this.labelText(labels, series, k, { value, x: this.number(xs[k]!, series.xFormat), size: series.sizes?.[k] ?? undefined });
          later.push(() => this.beside(labels, text, x, y, labels.place ?? 'r', by));
        }
      });
      this.extras(series, (k) => series.values[k] ?? null, place, false, later, xs);
    }
  }

  /** A pie, or rings one inside the other. */
  pie(group: Group, room: Rect): void {
    const { canvas } = this;
    const rings = group.kind === 'pie' ? group.series.slice(0, 1) : group.series;
    // Words outside the slices need room around them.
    const outside = rings.some((s) =>
      s.values.some((v, k) => {
        const labels = v ? this.labelsAt(s, k) : null;
        return group.kind === 'pie' && labels && labels.place === 'outEnd';
      }),
    );
    const pulled = Math.max(0, ...rings.flatMap((s) => [...s.pulled.values()]));
    const labelSize = this.base.size!;
    const full = (Math.min(room.w - (outside ? labelSize * 5 : 0), room.h - (outside ? labelSize * 5 : 0)) / 2) * 0.96;
    const radius = Math.max(4, full / (1 + pulled));
    const [cx, cy] = [room.x + room.w / 2, room.y + room.h / 2];
    canvas.layer();
    const words: (() => void)[] = [];
    const taken: Rect[] = [];
    rings.forEach((series, ring) => {
      const total = series.values.reduce((sum: number, v) => sum + Math.abs(v ?? 0), 0);
      if (total <= 0) return;
      const inner = group.kind === 'pie' ? 0 : radius * (group.hole + ((1 - group.hole) * ring) / rings.length);
      const outer = group.kind === 'pie' ? radius : radius * (group.hole + ((1 - group.hole) * (ring + 1)) / rings.length);
      let angle = (group.start * Math.PI) / 180;
      series.values.forEach((value, k) => {
        const share = Math.abs(value ?? 0) / total;
        if (value === null || share === 0) return;
        const [from, to] = [angle, angle + share * 2 * Math.PI];
        angle = to;
        const middle = (from + to) / 2;
        const out = (series.pulled.get(k) ?? 0) * outer;
        const [x, y] = [cx + out * Math.sin(middle), cy - out * Math.cos(middle)];
        const { fill, line } = this.areaPaint(series, k, group.vary, series.values.length);
        const round = arc(x, y, outer, from, to);
        const start: Point = [x + outer * Math.sin(from), y - outer * Math.cos(from)];
        const whole = share > 1 - 1e-9;
        if (inner > 0) {
          const back = arc(x, y, inner, to, from);
          const step = whole ? 'M' : 'L';
          canvas.shape(`M${round.steps}${step}${back.steps}Z`, [...start, ...round.at, x + inner * Math.sin(to), y - inner * Math.cos(to), ...back.at], fill, line);
        } else if (whole) canvas.shape(`M${round.steps}Z`, [...start, ...round.at], fill, line);
        else canvas.shape(`ML${round.steps}Z`, [x, y, ...start, ...round.at], fill, line);
        const labels = this.labelsAt(series, k);
        if (!labels) return;
        const text = this.labelText(labels, series, k, { value, category: this.category(k), percent: share });
        const look = this.look(labels.look);
        const wide = widthOf(text, look.size!, look.bold);
        // Where it fits: near the edge of its slice, or outside a thin one.
        const chord = share >= 0.5 ? Infinity : 2 * outer * 0.75 * Math.sin((to - from) / 2);
        const fits = Math.min(wide, look.size! * 1.6) < chord && wide < outer * 0.9;
        const place = labels.place ?? 'bestFit';
        words.push(() => {
          if (inner > 0) this.label(labels, text, x + ((inner + outer) / 2) * Math.sin(middle), y - ((inner + outer) / 2) * Math.cos(middle), 'center', outer);
          else if (place === 'outEnd' || (place === 'bestFit' && !fits)) {
            // Thin slices side by side: a name that would cover another moves round until it is clear.
            const high = look.size! * 1.35 * linesIn(text, look.size!, Infinity);
            const beside = (angle: number) => {
              const [sin, cos] = [Math.sin(angle), Math.cos(angle)];
              const held: Held = Math.abs(sin) < 0.25 ? 'center' : sin > 0 ? 'left' : 'right';
              const [lx, ly] = [x + (outer + look.size! * 0.5) * sin, y - (outer + look.size! * 0.2 + high / 2) * cos];
              const box: Rect = { x: held === 'left' ? lx : held === 'right' ? lx - wide : lx - wide / 2, y: ly - high / 2, w: wide, h: high };
              return { held, lx, ly, box };
            };
            const covers = (a: Rect) => taken.some((b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h);
            let found = beside(middle);
            for (let step = 1; step <= 40 && covers(found.box); step += 1) found = beside(middle + (step % 2 ? 1 : -1) * Math.ceil(step / 2) * 0.05);
            if (covers(found.box)) found = beside(middle);
            taken.push(found.box);
            this.label(labels, text, found.lx, found.ly, found.held);
          } else {
            const at = place === 'ctr' ? 0.5 : place === 'inEnd' ? 0.82 : 0.72;
            this.label(labels, text, x + outer * at * Math.sin(middle), y - outer * at * Math.cos(middle), 'center', outer);
          }
        });
      });
    });
    canvas.layer();
    for (const step of words) step();
  }

  radar(groups: Group[], room: Rect): void {
    const { chart, canvas } = this;
    const count = Math.max(chart.categories[0]?.length ?? 0, ...groups.flatMap((g) => g.series.map((s) => s.values.length)));
    if (count < 2) return;
    const val = chart.axes.find((a) => a.kind === 'value');
    const cat = chart.axes.find((a) => a.kind !== 'value');
    const all = groups.flatMap((g) => g.series.flatMap((s) => s.values.flatMap((v) => v ?? [])));
    const scale = scaleOf(val, Math.min(...all), Math.max(...all), 6);
    const look = this.look(cat?.look ?? {});
    const names = Array.from({ length: count }, (_, k) => this.category(k, cat?.format));
    const wide = Math.min(room.w / 4, Math.max(...names.map((n) => widthOf(n, look.size!))));
    const radius = Math.max(4, Math.min((room.w - 2 * wide) / 2, (room.h - look.size! * 3) / 2));
    const [cx, cy] = [room.x + room.w / 2, room.y + room.h / 2];
    const spot = (k: number, t: number): Point => {
      const angle = (2 * Math.PI * k) / count;
      const r = radius * Math.min(1, Math.max(0, t));
      return [cx + r * Math.sin(angle), cy - r * Math.cos(angle)];
    };
    canvas.layer();
    const grid = val?.grid ? (val.grid.line === undefined ? lineIn(val.grid, GREY, 0.75) : val.grid.line) : null;
    const spokes = val?.line.line === undefined ? { color: GREY, width: 0.75 } : val.line.line;
    for (const v of scale.ticks) canvas.path(names.map((_, k) => spot(k, scale.at(v))), grid, true);
    if (val && !val.hidden) names.forEach((_, k) => canvas.path([[cx, cy], spot(k, 1)], spokes));
    canvas.layer();
    const words: (() => void)[] = [];
    for (const group of groups) {
      for (const series of group.series) {
        const points = Array.from({ length: count }, (_, k): Point | null => {
          const v = series.values[k];
          return v === null || v === undefined ? null : spot(k, scale.at(v));
        });
        const known = points.filter((p): p is Point => p !== null);
        if (group.filled) {
          const { fill, line } = this.areaPaint(series);
          canvas.path(known, line, true, fill);
        } else canvas.path(known, this.linePaint(series), known.length === count);
        points.forEach((p, k) => {
          if (!p) return;
          const marker = group.filled ? null : this.seriesMarker(group, series, k);
          const labels = this.labelsAt(series, k);
          if (marker) words.push(() => drawMarker(canvas, marker.shape, p[0], p[1], marker.size, marker.fill, marker.line));
          if (labels) {
            const text = this.labelText(labels, series, k, { value: series.values[k]!, category: names[k] });
            words.push(() => this.beside(labels, text, p[0], p[1], labels.place ?? 't'));
          }
        });
      }
    }
    canvas.layer();
    for (const step of words) step();
    if (cat?.hidden !== true) {
      names.forEach((name, k) => {
        const [x, y] = spot(k, 1);
        const across = Math.sin((2 * Math.PI * k) / count);
        const up = Math.cos((2 * Math.PI * k) / count);
        canvas.text(name, look, x + across * 4, y - up * look.size!, Math.abs(across) < 0.1 ? 'center' : across > 0 ? 'left' : 'right', wide * 1.3);
      });
    }
    if (val && !val.hidden && val.labels !== 'none') {
      const own = this.look(val.look);
      for (const v of scale.ticks) canvas.text(this.number(v / val.unit, val.format ?? groups[0]?.series[0]?.format), own, cx - 3, spot(0, scale.at(v))[1], 'right');
    }
  }
}

/** `chart` drawn `width` by `height` points, from its top-left corner; null where a part of it has no place. */
export function drawChart(chart: ReadChart, width: number, height: number, theme: Theme): FrameBlock[] | null {
  return new ChartDrawing(chart, width, height, theme).draw();
}
