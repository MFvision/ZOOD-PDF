//! Shapes a new document draws as lines and curves: a chart's columns,
//! lines and slices (`create.rs`, inside a frame).
use lopdf::content::Operation;
use lopdf::Object;

/// The most corners one drawing is made of. A chart of 32,000 points in
/// several series is under it; a list past it is no chart.
const MAX_CORNERS: usize = 1_000_000;
/// No place is farther from the frame's corner than this: twice the longest
/// side a page may have.
const FAR: f32 = 28_800.0;
/// The widest line, in points.
const MAX_LINE: f32 = 144.0;
/// The most lengths in a pattern of dashes.
const MAX_DASHES: usize = 12;

#[derive(Debug, Clone, PartialEq)]
pub struct Stroke {
    pub color: [f32; 3],
    pub width: f32,
    /// Lengths of its dashes and the gaps between them; none for a whole line.
    pub dash: Vec<f32>,
}

/// One shape: `steps` says how it goes (`M` to a place, `L` straight to one,
/// `C` along a curve to one, `Z` back to where it began) and `at` the places,
/// `x, y` after `x, y`, from the frame's top-left corner, y down.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Shape {
    pub steps: String,
    pub at: Vec<f32>,
    pub fill: Option<[f32; 3]>,
    pub line: Option<Stroke>,
}

/// Shapes drawn over each other in their order, at the top-left corner of
/// the frame they are in. They take no room from what is beside them.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct DrawingBlock {
    pub shapes: Vec<Shape>,
    /// Nothing is drawn outside this box: x, y, width, height.
    pub clip: Option<[f32; 4]>,
}

fn op(name: &str, operands: Vec<Object>) -> Operation {
    Operation::new(name, operands)
}

fn numbers(values: &[f32]) -> Vec<Object> {
    values.iter().map(|v| Object::Real(*v)).collect()
}

/// The path of `shape` with its corner at `origin` (PDF space, y up), or
/// none when its places do not add up or one is not a number.
fn path(shape: &Shape, origin: (f32, f32)) -> Option<Vec<Operation>> {
    let mut out = Vec::new();
    let mut places = shape.at.as_chunks::<2>().0.iter();
    let mut next = || -> Option<[f32; 2]> {
        let [x, y] = *places.next()?;
        let near = x.is_finite() && y.is_finite() && x.abs() <= FAR && y.abs() <= FAR;
        near.then_some([origin.0 + x, origin.1 - y])
    };
    for (k, step) in shape.steps.chars().enumerate() {
        match step {
            'M' => out.push(op("m", numbers(&next()?))),
            _ if k == 0 => return None,
            'L' => out.push(op("l", numbers(&next()?))),
            'C' => {
                let curve = [next()?, next()?, next()?].concat();
                out.push(op("c", numbers(&curve)));
            }
            'Z' => out.push(op("h", vec![])),
            _ => return None,
        }
    }
    (!out.is_empty()).then_some(out)
}

/// What draws `block` with its corner at `origin` (PDF space, y up).
pub(crate) fn drawing_ops(block: &DrawingBlock, origin: (f32, f32)) -> Vec<Operation> {
    let mut out = vec![op("q", vec![])];
    if let Some([x, y, w, h]) = block.clip {
        if [x, y, w, h].iter().all(|v| v.is_finite()) {
            let rect = [origin.0 + x, origin.1 - y - h, w, h];
            out.push(op("re", numbers(&rect)));
            out.push(op("W", vec![]));
            out.push(op("n", vec![]));
        }
    }
    // Corners meet round: a sharp peak of a line would reach far past its point.
    out.push(op("j", vec![Object::Integer(1)]));
    let mut left = MAX_CORNERS;
    for shape in &block.shapes {
        let Some(rest) = left.checked_sub(shape.at.len() / 2) else {
            break;
        };
        left = rest;
        let line = shape
            .line
            .as_ref()
            .filter(|l| l.width.is_finite() && l.width > 0.0);
        let paint = match (shape.fill, line) {
            (Some(_), Some(_)) => "B",
            (Some(_), None) => "f",
            (None, Some(_)) => "S",
            (None, None) => continue,
        };
        let Some(path) = path(shape, origin) else {
            continue;
        };
        if let Some(fill) = shape.fill {
            out.push(op("rg", numbers(&fill)));
        }
        if let Some(line) = line {
            out.push(op("RG", numbers(&line.color)));
            out.push(op("w", numbers(&[line.width.min(MAX_LINE)])));
            let whole = line.dash.len() > MAX_DASHES
                || line.dash.iter().any(|d| !d.is_finite() || *d < 0.0)
                || line.dash.iter().sum::<f32>() <= 0.0;
            let dash = if whole {
                Vec::new()
            } else {
                numbers(&line.dash)
            };
            out.push(op("d", vec![Object::Array(dash), Object::Integer(0)]));
        }
        out.extend(path);
        out.push(op(paint, vec![]));
    }
    out.push(op("Q", vec![]));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(block: &DrawingBlock) -> String {
        drawing_ops(block, (10.0, 100.0))
            .iter()
            .map(|o| o.operator.clone())
            .collect::<Vec<_>>()
            .join(" ")
    }

    fn shape(steps: &str, at: &[f32]) -> Shape {
        Shape {
            steps: steps.into(),
            at: at.to_vec(),
            fill: Some([1.0, 0.0, 0.0]),
            line: None,
        }
    }

    #[test]
    fn a_shape_is_drawn_from_the_frames_corner_down() {
        let block = DrawingBlock {
            shapes: vec![shape("MLLZ", &[0.0, 0.0, 5.0, 0.0, 5.0, 20.0])],
            clip: None,
        };
        assert_eq!(names(&block), "q j rg m l l h f Q");
        let ops = drawing_ops(&block, (10.0, 100.0));
        assert_eq!(ops[5].operands, numbers(&[15.0, 80.0]));
    }

    #[test]
    fn shapes_that_do_not_add_up_are_left_out() {
        for bad in [
            shape("LLZ", &[0.0; 6]),
            shape("MLL", &[0.0; 4]),
            shape("MC", &[0.0; 6]),
            shape("MX", &[0.0; 4]),
            shape("ML", &[0.0, 0.0, f32::NAN, 1.0]),
            shape("ML", &[0.0, 0.0, 1e30, 1.0]),
            shape("", &[]),
        ] {
            let block = DrawingBlock {
                shapes: vec![bad],
                clip: Some([f32::INFINITY, 0.0, 1.0, 1.0]),
            };
            assert_eq!(names(&block), "q j Q");
        }
    }

    #[test]
    fn a_pattern_that_is_none_is_a_whole_line() {
        for dash in [
            vec![0.0, 0.0],
            vec![-1.0, 2.0],
            vec![1.0; 50],
            vec![f32::NAN],
        ] {
            let mut one = shape("ML", &[0.0; 4]);
            one.fill = None;
            one.line = Some(Stroke {
                color: [0.0; 3],
                width: 1.0,
                dash,
            });
            let block = DrawingBlock {
                shapes: vec![one],
                clip: None,
            };
            let ops = drawing_ops(&block, (0.0, 0.0));
            let d = ops.iter().find(|o| o.operator == "d").unwrap();
            assert_eq!(d.operands[0], Object::Array(vec![]));
        }
    }
}
