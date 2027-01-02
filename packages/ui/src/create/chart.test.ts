import { readFileSync } from 'node:fs';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { blockText } from './blocks';
import type { FrameBlock } from './blocks';
import { readChart } from './chart';
import { drawChart } from './chartDraw';
import { readTheme } from './drawingml';
import { readPptx } from './pptx';

/**
 * Charts read and drawn, one matter at a time: what each says beside its
 * axes, which kinds are refused (and so counted as left out), and files made
 * to hurt. How they look is in `export/roundtrip.quality.test.ts`, on the
 * rendered page.
 */

const theme = readTheme(null);
const NS = 'xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

const cache = (values: readonly (number | string)[], format = 'General') =>
  `<c:formatCode>${format}</c:formatCode><c:ptCount val="${values.length}"/>${values.map((v, k) => `<c:pt idx="${k}"><c:v>${v}</c:v></c:pt>`).join('')}`;
const numbers = (tag: string, values: readonly (number | string)[], format?: string) => `<c:${tag}><c:numRef><c:f>S!A1</c:f><c:numCache>${cache(values, format)}</c:numCache></c:numRef></c:${tag}>`;
const names = (list: readonly string[]) =>
  `<c:cat><c:strRef><c:strCache><c:ptCount val="${list.length}"/>${list.map((t, k) => `<c:pt idx="${k}"><c:v>${t}</c:v></c:pt>`).join('')}</c:strCache></c:strRef></c:cat>`;
const called = (name: string) => `<c:tx><c:strRef><c:strCache><c:pt idx="0"><c:v>${name}</c:v></c:pt></c:strCache></c:strRef></c:tx>`;
const axes = (value = '', category = '') =>
  `<c:catAx><c:axId val="1"/><c:scaling/><c:axPos val="b"/>${category}<c:crossAx val="2"/></c:catAx><c:valAx><c:axId val="2"/>${value.includes('<c:scaling>') ? '' : '<c:scaling/>'}${value}<c:axPos val="l"/><c:crossAx val="1"/></c:valAx>`;
const chartOf = (plot: string, rest = '', after = '') => `<?xml version="1.0"?><c:chartSpace ${NS}><c:chart><c:autoTitleDeleted val="1"/><c:plotArea>${plot}</c:plotArea>${rest}</c:chart>${after}</c:chartSpace>`;
const bars = (series: string) => `<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>${series}<c:gapWidth val="50"/><c:axId val="1"/><c:axId val="2"/></c:barChart>`;

function drawn(xml: string, width = 400, height = 250): FrameBlock[] {
  const chart = readChart(xml, theme);
  expect(chart).not.toBeNull();
  const frames = drawChart(chart!, width, height, theme);
  expect(frames).not.toBeNull();
  return frames!;
}
const words = (frames: readonly FrameBlock[]) => frames.flatMap((f) => f.blocks.flatMap((b) => (b.type === 'text' ? [blockText(b)] : [])));
const shapes = (frames: readonly FrameBlock[]) => frames.flatMap((f) => f.blocks.flatMap((b) => (b.type === 'drawing' ? b.shapes : [])));
const allNear = (frames: readonly FrameBlock[], far = 5000) => shapes(frames).every((s) => s.at.every((v) => Number.isFinite(v) && Math.abs(v) < far));

/** Numbers in `value`, however deep, that the engine would refuse: a presentation went with one of them. */
function badNumbers(value: unknown, path = ''): string[] {
  if (typeof value === 'number') return Math.abs(value) < 1e6 ? [] : [`${path}: ${value}`];
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, inner]) => badNumbers(inner, `${path}.${key}`));
}

describe('what a chart says', () => {
  it('writes the numbers of an axis with the places its steps need', () => {
    const plot = bars(`<c:ser><c:idx val="0"/>${names(['A', 'B'])}${numbers('val', [1, 3], '0')}</c:ser>`) + axes('<c:numFmt formatCode="0" sourceLinked="1"/><c:majorUnit val="0.5"/>');
    expect(words(drawn(chartOf(plot)))).toEqual(expect.arrayContaining(['0.5', '1', '1.5', '2.5']));
  });

  it('keeps the format an axis has where its steps show in it', () => {
    const plot = bars(`<c:ser><c:idx val="0"/>${names(['A', 'B'])}${numbers('val', [1000, 3000], '#,##0')}</c:ser>`) + axes('<c:numFmt formatCode="#,##0" sourceLinked="1"/>');
    expect(words(drawn(chartOf(plot)))).toEqual(expect.arrayContaining(['1,000', '3,000']));
  });

  it('breaks long names under the axis into lines rather than turning them', () => {
    const plot = bars(`<c:ser><c:idx val="0"/>${names(['Human resources department', 'Finance and accounting', 'Customer care'])}${numbers('val', [1, 2, 3])}</c:ser>`) + axes();
    const frames = drawn(chartOf(plot), 300);
    expect(frames.some((f) => f.turn)).toBe(false);
    expect(words(frames)).toContain('Human resources department');
  });

  it('names a trend line after its series', () => {
    const line = '<c:trendline><c:trendlineType val="linear"/></c:trendline>';
    const plot = bars(`<c:ser><c:idx val="0"/>${called('Sales')}${line}${names(['A', 'B', 'C'])}${numbers('val', [1, 2, 4])}</c:ser>`) + axes();
    expect(words(drawn(chartOf(plot, '<c:legend><c:legendPos val="b"/></c:legend>')))).toContain('Linear (Sales)');
  });

  it('keeps the labels of thin slices side by side apart', () => {
    const labels = '<c:dLbls><c:dLblPos val="outEnd"/><c:showLegendKey val="0"/><c:showVal val="0"/><c:showCatName val="1"/><c:showSerName val="0"/><c:showPercent val="1"/></c:dLbls>';
    const plot = `<c:pieChart><c:varyColors val="1"/><c:ser><c:idx val="0"/>${labels}${names(['Alpha', 'Beta', 'Delta tiny', 'Eps tiny'])}${numbers('val', [60, 35, 3, 2])}</c:ser></c:pieChart>`;
    const frames = drawn(chartOf(plot)).filter((f) => f.blocks[0]?.type === 'text');
    expect(words(frames)).toEqual(['Alpha\n60%', 'Beta\n35%', 'Delta tiny\n3%', 'Eps tiny\n2%']);
    const middle = (f: FrameBlock) => [f.x + f.width / 2, f.y + f.height / 2] as const;
    const [[ax, ay], [bx, by]] = [middle(frames[2]!), middle(frames[3]!)];
    expect(Math.abs(ax - bx) > 42 || Math.abs(ay - by) > 25).toBe(true);
  });

  it('shows the words a label was given in place of its number', () => {
    const own = '<c:dLbls><c:dLbl><c:idx val="1"/><c:tx><c:rich><a:p><a:r><a:t>Best year</a:t></a:r></a:p></c:rich></c:tx><c:showVal val="1"/></c:dLbl><c:showVal val="1"/></c:dLbls>';
    const plot = bars(`<c:ser><c:idx val="0"/>${own}${names(['A', 'B'])}${numbers('val', [17, 23])}</c:ser>`) + axes();
    const said = words(drawn(chartOf(plot)));
    expect(said).toEqual(expect.arrayContaining(['17', 'Best year']));
    expect(said).not.toContain('23');
  });

  it('puts the plot where the file says', () => {
    const place = '<c:layout><c:manualLayout><c:layoutTarget val="inner"/><c:xMode val="edge"/><c:yMode val="edge"/><c:x val="0.5"/><c:y val="0.1"/><c:w val="0.4"/><c:h val="0.5"/></c:manualLayout></c:layout>';
    const plot = place + bars(`<c:ser><c:idx val="0"/>${names(['A'])}${numbers('val', [5])}</c:ser>`) + axes();
    const filled = shapes(drawn(chartOf(plot))).filter((s) => s.fill);
    const xs = filled.flatMap((s) => s.at.filter((_, k) => k % 2 === 0));
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(200);
    expect(Math.max(...xs)).toBeLessThanOrEqual(361);
  });
});

describe('a chart that cannot be drawn', () => {
  const surface = chartOf(`<c:surfaceChart><c:ser><c:idx val="0"/>${numbers('val', [1, 2])}</c:ser></c:surfaceChart>`);
  const empty = chartOf(bars('<c:ser><c:idx val="0"/><c:val><c:numRef><c:f>S!A1:A9</c:f></c:numRef></c:val></c:ser>') + axes());

  it('is refused: a kind not known, no numbers in it, or no chart at all', () => {
    for (const xml of [surface, empty, '', '<x/>', '<c:chartSpace', chartOf('')]) expect(readChart(xml, theme)).toBeNull();
  });

  const P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
  const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const deck = (chart: string, times = 1) => {
    const frame = `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="2" name="c"/></p:nvGraphicFramePr><p:xfrm><a:off x="0" y="0"/><a:ext cx="5000000" cy="3000000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId1"/></a:graphicData></a:graphic></p:graphicFrame>`;
    return zipSync({
      'ppt/presentation.xml': strToU8(`<p:presentation xmlns:p="${P}" xmlns:r="${R}"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst><p:sldSz cx="9144000" cy="6858000"/></p:presentation>`),
      'ppt/_rels/presentation.xml.rels': strToU8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="${R}/slide" Target="slides/slide1.xml"/></Relationships>`),
      'ppt/slides/slide1.xml': strToU8(`<p:sld xmlns:p="${P}" xmlns:a="${A}" xmlns:r="${R}"><p:cSld><p:spTree>${frame.repeat(times)}</p:spTree></p:cSld></p:sld>`),
      'ppt/slides/_rels/slide1.xml.rels': strToU8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="${R}/chart" Target="../charts/chart1.xml"/></Relationships>`),
      'ppt/charts/chart1.xml': strToU8(chart),
    });
  };

  it('is counted as left out of the PDF, and one that can be drawn is not', () => {
    expect(readPptx(deck(surface)).picturesLeftOut).toBe(1);
    expect(readPptx(deck(empty)).picturesLeftOut).toBe(1);
    expect(readPptx(deck(chartOf(bars(`<c:ser><c:idx val="0"/>${names(['A'])}${numbers('val', [5])}</c:ser>`) + axes()))).picturesLeftOut).toBe(0);
  });

  it('ends in a moment when one big chart is shown a thousand times', () => {
    const big = chartOf(bars(`<c:ser><c:idx val="0"/>${numbers('val', Array.from({ length: 30_000 }, (_, k) => k % 97))}</c:ser>`) + axes());
    const took = (times: number) => {
      const from = performance.now();
      const read = readPptx(deck(big, times));
      return { read, ms: performance.now() - from };
    };
    // Told against the same machine at the same moment, not by the clock: six
    // seconds were too few on a busy one. Drawn each time it would be 1,000.
    const one = Math.min(took(1).ms, took(1).ms);
    const { read, ms } = took(1000);
    expect(ms).toBeLessThan(50 * one);
    expect(read.picturesLeftOut).toBeGreaterThan(900);
  }, 60_000);
});

describe('a hostile chart', () => {
  const one = (val: string, value = '', more = '') => chartOf(bars(`<c:ser><c:idx val="0"/>${more}${val}</c:ser>`) + axes(value));

  it('takes no room for the points a file only claims to have', () => {
    const claim = '<c:val><c:numRef><c:numCache><c:ptCount val="4000000000"/><c:pt idx="0"><c:v>5</c:v></c:pt></c:numCache></c:numRef></c:val>';
    expect(readChart(one(claim), theme)!.groups[0]!.series[0]!.values).toHaveLength(1);
    const far = '<c:val><c:numRef><c:numCache><c:pt idx="3999999999"><c:v>5</c:v></c:pt></c:numCache></c:numRef></c:val>';
    expect(readChart(one(far), theme)).toBeNull();
  });

  it('draws few marks however small the steps, and none at places that are no number', () => {
    for (const value of [
      '<c:majorUnit val="1e-300"/>',
      '<c:majorUnit val="0"/>',
      '<c:majorUnit val="-5"/>',
      '<c:majorUnit val="NaN"/>',
      '<c:scaling><c:max val="1e308"/><c:min val="-1e308"/></c:scaling>',
      '<c:scaling><c:max val="3"/><c:min val="9"/></c:scaling>',
      '<c:scaling><c:logBase val="1"/></c:scaling>',
      '<c:scaling><c:logBase val="1.0000001"/></c:scaling>',
      '<c:crossesAt val="1e300"/>',
      '<c:dispUnits><c:custUnit val="0"/></c:dispUnits>',
    ]) {
      const frames = drawn(one(numbers('val', [5, 7, 9]), value));
      expect(shapes(frames).length + frames.length, value).toBeLessThan(5000);
      expect(allNear(frames), value).toBe(true);
    }
  });

  it('stands numbers past all measure, and words where numbers go', () => {
    for (const list of [[1e308, -1e308], [5e-324, 0], ['Infinity', 'x'], [0, 0, 0], [1e308, 1e308, 1e308]]) {
      const xml = one(numbers('val', [1, ...list]), '', '<c:trendline><c:trendlineType val="poly"/><c:order val="6"/></c:trendline><c:errBars><c:errValType val="stdDev"/><c:val val="1e308"/></c:errBars>');
      expect(allNear(drawn(xml)), String(list)).toBe(true);
      const pie = chartOf(`<c:pieChart><c:ser><c:idx val="0"/>${numbers('val', [1, ...list])}</c:ser></c:pieChart>`);
      expect(allNear(drawn(pie)), `pie ${String(list)}`).toBe(true);
      const stacked = xml.replace('val="clustered"', 'val="percentStacked"');
      expect(allNear(drawn(stacked)), `stack ${String(list)}`).toBe(true);
      const bubble = chartOf(`<c:bubbleChart><c:ser><c:idx val="0"/>${numbers('xVal', [1, ...list])}${numbers('yVal', [1, ...list])}${numbers('bubbleSize', [1, ...list])}</c:ser><c:bubbleScale val="999999"/><c:axId val="1"/><c:axId val="2"/></c:bubbleChart><c:valAx><c:axId val="1"/><c:axPos val="b"/><c:crossAx val="2"/></c:valAx><c:valAx><c:axId val="2"/><c:axPos val="l"/><c:crossAx val="1"/></c:valAx>`);
      expect(allNear(drawn(bubble)), `bubble ${String(list)}`).toBe(true);
    }
  });

  it('stands an axis that crosses itself, axes that are missing, and a frame of no size', () => {
    const series = `<c:ser><c:idx val="0"/>${numbers('val', [5, 7])}</c:ser>`;
    expect(allNear(drawn(chartOf(bars(series))))).toBe(true);
    expect(allNear(drawn(chartOf(bars(series) + '<c:valAx><c:axId val="1"/><c:crossAx val="1"/></c:valAx>')))).toBe(true);
    for (const [w, h] of [[1, 1], [3, 400], [400, 3]]) expect(allNear(drawn(one(numbers('val', [5, 7])), w, h))).toBe(true);
  });

  it('draws the chart as if an axis had no limits when the ones it has leave no room between them', () => {
    const limits = (min: number, max: number, more = '') => `<c:scaling>${more}<c:max val="${max}"/><c:min val="${min}"/></c:scaling>`;
    for (const value of [limits(5, 5), limits(9, 3), limits(5, -5, '<c:logBase val="10"/>'), limits(0, 0), '<c:scaling><c:max val="-5"/></c:scaling>', '<c:scaling><c:logBase val="10"/><c:max val="-5"/></c:scaling>', '<c:scaling><c:logBase val="10"/><c:max val="0"/></c:scaling>', '<c:scaling><c:min val="50"/></c:scaling>']) {
      const frames = drawn(one(numbers('val', [5, 7, 9]), value, names(['A', 'B', 'C'])));
      expect(badNumbers(frames), value).toEqual([]);
      expect(words(frames), value).toEqual(expect.arrayContaining(['A', 'B', 'C']));
      // The axis is written, not only the names under the bars.
      expect(words(frames).length, value).toBeGreaterThan(4);
    }
    expect(words(drawn(one(numbers('val', [5, 7, 9]), limits(5, 5))))).toEqual(words(drawn(one(numbers('val', [5, 7, 9])))));
  });

  it('hands on no number the engine would refuse, whichever number of a real chart is damaged', () => {
    const parts = unzipSync(readFileSync(new URL('../../../../tests/fixtures/create/charts.pptx', import.meta.url)));
    const charts = Object.keys(parts).filter((name) => /^ppt\/charts\/chart\d+\.xml$/.test(name));
    expect(charts.length).toBeGreaterThan(6);
    let tried = 0;
    for (const name of charts) {
      const xml = strFromU8(parts[name]!);
      const places = [...xml.matchAll(/ val="(-?[\d.]+)"|<c:v>(-?[\d.]+)<\/c:v>/g)];
      for (const place of places) {
        const from = place.index + place[0].indexOf(place[1] ?? place[2]!);
        const to = from + (place[1] ?? place[2]!).length;
        for (const worse of ['0', '-7', '1e-320', '1e29', '-1e29', '1e300', 'x']) {
          const chart = readChart(xml.slice(0, from) + worse + xml.slice(to), theme);
          if (!chart) continue;
          tried += 1;
          expect(badNumbers(drawChart(chart, 400, 250, theme) ?? []), `${name}: ${xml.slice(Math.max(0, from - 40), from)}[${worse}]`).toEqual([]);
        }
      }
    }
    expect(tried).toBeGreaterThan(1000);
  }, 60_000);
});
