//! A form's own JavaScript, run by a small interpreter written here.
//!
//! `script` runs the functions Acrobat builds in, which is all Warraq's own
//! forms use. Forms made elsewhere carry scripts of their own: a few
//! document-level functions and tables, and a calculation on each field that
//! calls them — a rating picked from a list fills in its label, its weighted
//! score and the totals. Without them the form does not fill itself in.
//!
//! This is not a JavaScript engine and nothing is handed to one: there is no
//! `eval`, no `Function`, no file, network, timer or host object. A script
//! sees the form's field values, `event`, and plain values (numbers, strings,
//! arrays, objects, functions it defines), and can do nothing but compute and
//! set field values. Every run is bounded — steps, nesting, string and array
//! sizes — so a hostile file can neither loop nor allocate without limit, and
//! nothing here panics. A script that uses anything outside this subset fails
//! and is skipped: the form keeps the values it had.
use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet};
use std::rc::Rc;

use super::format::parse_number;
use super::script::{SimpleOp, Unsupported, MAX_SCRIPT};

const MAX_TOKENS: usize = 16 * 1024;
/// Nesting of brackets, blocks and functions in the source.
const MAX_PARSE_DEPTH: usize = 40;
/// Operators chained in one expression: as deep as its tree.
const MAX_CHAIN: usize = 512;
/// Nested evaluations (expressions inside calls inside statements).
const MAX_EVAL_DEPTH: usize = 120;
/// Steps one recalculation of a form may take, all its scripts together.
pub const MAX_STEPS: u64 = 400_000;
const MAX_STRING: usize = 64 * 1024;
const MAX_ARRAY: usize = 10_000;

fn no<T>(why: impl Into<String>) -> Result<T, Unsupported> {
    Err(Unsupported(why.into()))
}

// ───────────────────────────── tokens ─────────────────────────────

#[derive(Debug, Clone, PartialEq)]
enum Tok {
    Num(f64),
    Str(String),
    Ident(String),
    Punct(&'static str),
    Regex(String, String),
    End,
}

struct Token {
    tok: Tok,
    /// A line break came before it: a statement may end there.
    newline: bool,
}

const PUNCTS: &[&str] = &[
    "===", "!==", "**=", "...", "==", "!=", "<=", ">=", "&&", "||", "++", "--", "+=", "-=", "*=",
    "/=", "%=", "=>", "{", "}", "(", ")", "[", "]", ";", ",", "<", ">", "+", "-", "*", "/", "%",
    "!", "?", ":", "=", ".", "&", "|", "^", "~",
];

fn lex(source: &str) -> Result<Vec<Token>, Unsupported> {
    let chars: Vec<char> = source.chars().collect();
    let mut out: Vec<Token> = Vec::new();
    let mut i = 0;
    let mut newline = false;
    while i < chars.len() {
        let c = chars[i];
        if c == '\n' || c == '\r' || c == '\u{2028}' || c == '\u{2029}' {
            newline = true;
            i += 1;
            continue;
        }
        if c.is_whitespace() || c == '\u{FEFF}' {
            i += 1;
            continue;
        }
        if c == '/' && chars.get(i + 1) == Some(&'/') {
            while i < chars.len() && chars[i] != '\n' {
                i += 1;
            }
            continue;
        }
        if c == '/' && chars.get(i + 1) == Some(&'*') {
            i += 2;
            while i < chars.len() && !(chars[i] == '*' && chars.get(i + 1) == Some(&'/')) {
                if chars[i] == '\n' {
                    newline = true;
                }
                i += 1;
            }
            i += 2;
            continue;
        }
        if out.len() >= MAX_TOKENS {
            return no("too many tokens");
        }
        let tok = if c.is_ascii_digit()
            || (c == '.' && chars.get(i + 1).is_some_and(|d| d.is_ascii_digit()))
        {
            let start = i;
            if c == '0' && matches!(chars.get(i + 1), Some('x' | 'X')) {
                i += 2;
                while i < chars.len() && chars[i].is_ascii_hexdigit() {
                    i += 1;
                }
                let text: String = chars[start + 2..i].iter().collect();
                match u64::from_str_radix(&text, 16) {
                    Ok(n) => Tok::Num(n as f64),
                    Err(_) => return no("a number that cannot be read"),
                }
            } else {
                while i < chars.len() && (chars[i].is_ascii_digit() || chars[i] == '.') {
                    i += 1;
                }
                if matches!(chars.get(i), Some('e' | 'E')) {
                    let mut j = i + 1;
                    if matches!(chars.get(j), Some('+' | '-')) {
                        j += 1;
                    }
                    if chars.get(j).is_some_and(|d| d.is_ascii_digit()) {
                        i = j;
                        while i < chars.len() && chars[i].is_ascii_digit() {
                            i += 1;
                        }
                    }
                }
                let text: String = chars[start..i].iter().collect();
                match text.parse::<f64>() {
                    Ok(n) => Tok::Num(n),
                    Err(_) => return no("a number that cannot be read"),
                }
            }
        } else if c == '"' || c == '\'' {
            i += 1;
            let mut text = String::new();
            loop {
                let Some(&ch) = chars.get(i) else {
                    return no("a string that does not end");
                };
                i += 1;
                if ch == c {
                    break;
                }
                if ch == '\n' {
                    return no("a string that does not end");
                }
                if ch != '\\' {
                    text.push(ch);
                    continue;
                }
                let Some(&e) = chars.get(i) else {
                    return no("a string that does not end");
                };
                i += 1;
                match e {
                    'n' => text.push('\n'),
                    'r' => text.push('\r'),
                    't' => text.push('\t'),
                    'b' => text.push('\u{8}'),
                    'f' => text.push('\u{c}'),
                    'v' => text.push('\u{b}'),
                    '0' => text.push('\0'),
                    '\n' => {}
                    'x' | 'u' => {
                        let want = if e == 'x' { 2 } else { 4 };
                        let hex: String = chars.iter().skip(i).take(want).collect();
                        let code = (hex.len() == want)
                            .then(|| u32::from_str_radix(&hex, 16).ok())
                            .flatten();
                        let Some(mut code) = code else {
                            return no("an escape that cannot be read");
                        };
                        i += want;
                        // A surrogate pair written as two escapes.
                        if (0xD800..0xDC00).contains(&code)
                            && chars.get(i) == Some(&'\\')
                            && chars.get(i + 1) == Some(&'u')
                        {
                            let low: String = chars.iter().skip(i + 2).take(4).collect();
                            if let Ok(low) = u32::from_str_radix(&low, 16) {
                                if (0xDC00..0xE000).contains(&low) {
                                    code = 0x10000 + ((code - 0xD800) << 10) + (low - 0xDC00);
                                    i += 6;
                                }
                            }
                        }
                        text.push(char::from_u32(code).unwrap_or('\u{FFFD}'));
                    }
                    other => text.push(other),
                }
                if text.len() > MAX_STRING {
                    return no("a string too long");
                }
            }
            Tok::Str(text)
        } else if c.is_alphabetic() || c == '_' || c == '$' {
            let start = i;
            while i < chars.len()
                && (chars[i].is_alphanumeric() || chars[i] == '_' || chars[i] == '$')
            {
                i += 1;
            }
            Tok::Ident(chars[start..i].iter().collect())
        } else if c == '/' && regex_may_start(out.last().map(|t| &t.tok)) {
            i += 1;
            let mut body = String::new();
            let mut in_class = false;
            loop {
                let Some(&ch) = chars.get(i) else {
                    return no("a pattern that does not end");
                };
                i += 1;
                if ch == '\n' {
                    return no("a pattern that does not end");
                }
                if ch == '\\' {
                    body.push(ch);
                    if let Some(&next) = chars.get(i) {
                        body.push(next);
                        i += 1;
                    }
                    continue;
                }
                if ch == '[' {
                    in_class = true;
                } else if ch == ']' {
                    in_class = false;
                } else if ch == '/' && !in_class {
                    break;
                }
                body.push(ch);
                if body.len() > 1024 {
                    return no("a pattern too long");
                }
            }
            let start = i;
            while i < chars.len() && chars[i].is_ascii_alphabetic() {
                i += 1;
            }
            Tok::Regex(body, chars[start..i].iter().collect())
        } else {
            let rest: String = chars[i..chars.len().min(i + 3)].iter().collect();
            let Some(p) = PUNCTS.iter().find(|p| rest.starts_with(**p)) else {
                return no(format!("the character {c}"));
            };
            i += p.chars().count();
            Tok::Punct(p)
        };
        out.push(Token { tok, newline });
        newline = false;
    }
    out.push(Token {
        tok: Tok::End,
        newline: true,
    });
    Ok(out)
}

/// Whether a `/` here starts a pattern, not a division: after nothing, an
/// operator or an opening bracket.
fn regex_may_start(before: Option<&Tok>) -> bool {
    match before {
        None => true,
        Some(Tok::Num(_) | Tok::Str(_) | Tok::Regex(..)) => false,
        Some(Tok::Ident(name)) => matches!(name.as_str(), "return" | "typeof" | "case"),
        Some(Tok::Punct(p)) => !matches!(*p, ")" | "]" | "}" | "++" | "--"),
        Some(Tok::End) => true,
    }
}

// ───────────────────────────── tree ─────────────────────────────

#[derive(Debug)]
enum Expr {
    Num(f64),
    Str(Rc<str>),
    Bool(bool),
    Null,
    Undefined,
    This,
    Ident(Rc<str>),
    Array(Vec<Expr>),
    Object(Vec<(String, Expr)>),
    Function(Rc<Function>),
    Regex(String, String),
    Member(Box<Expr>, Rc<str>),
    Index(Box<Expr>, Box<Expr>),
    Call(Box<Expr>, Vec<Expr>),
    New(Rc<str>, Vec<Expr>),
    Unary(&'static str, Box<Expr>),
    /// `++x`, `x--`: the operator, whether it comes first, the target.
    Update(bool, bool, Box<Expr>),
    Binary(&'static str, Box<Expr>, Box<Expr>),
    And(Box<Expr>, Box<Expr>),
    Or(Box<Expr>, Box<Expr>),
    Cond(Box<Expr>, Box<Expr>, Box<Expr>),
    /// `target op= value`; a plain `=` has an empty operator.
    Assign(&'static str, Box<Expr>, Box<Expr>),
    Comma(Vec<Expr>),
}

#[derive(Debug)]
struct Function {
    name: Option<Rc<str>>,
    params: Vec<Rc<str>>,
    body: Vec<Stmt>,
}

#[derive(Debug)]
enum Stmt {
    Expr(Expr),
    Var(Vec<(Rc<str>, Option<Expr>)>),
    Function(Rc<Function>),
    If(Expr, Box<Stmt>, Option<Box<Stmt>>),
    For(Option<Box<Stmt>>, Option<Expr>, Option<Expr>, Box<Stmt>),
    ForIn(Rc<str>, Expr, Box<Stmt>),
    While(Expr, Box<Stmt>),
    DoWhile(Box<Stmt>, Expr),
    Return(Option<Expr>),
    Break,
    Continue,
    Throw(Expr),
    Try(
        Vec<Stmt>,
        Option<(Option<Rc<str>>, Vec<Stmt>)>,
        Option<Vec<Stmt>>,
    ),
    Switch(Expr, Vec<(Option<Expr>, Vec<Stmt>)>),
    Block(Vec<Stmt>),
    Empty,
}

/// A script read and ready to run.
#[derive(Debug)]
pub struct Program {
    body: Vec<Stmt>,
    /// Every name the script gives a meaning, wherever in it.
    declared: BTreeSet<Rc<str>>,
    /// Every name it reads or calls.
    used: BTreeSet<Rc<str>>,
}

impl Program {
    /// Whether every name the script uses means something when it runs: one
    /// it defines, one of `library` (the document's own scripts), or one
    /// Warraq provides. A script that calls on anything else — dates,
    /// `util`, the network — would stop part-way, so it is not run at all
    /// and is listed with what is not run.
    pub fn knows_its_names(&self, library: &[Program]) -> bool {
        self.used.iter().all(|name| {
            self.declared.contains(name)
                || builtin(name).is_some()
                || library
                    .iter()
                    .any(|program| program.declared.contains(name))
        })
    }
}

struct Parser {
    tokens: Vec<Token>,
    at: usize,
    depth: usize,
    declared: BTreeSet<Rc<str>>,
    used: BTreeSet<Rc<str>>,
}

const RESERVED: &[&str] = &[
    "var",
    "let",
    "const",
    "function",
    "if",
    "else",
    "for",
    "while",
    "do",
    "return",
    "break",
    "continue",
    "new",
    "typeof",
    "true",
    "false",
    "null",
    "undefined",
    "this",
    "throw",
    "try",
    "catch",
    "finally",
    "switch",
    "case",
    "default",
    "in",
    "delete",
    "void",
    "instanceof",
    "class",
    "with",
    "yield",
    "async",
    "await",
    "import",
    "export",
];

impl Parser {
    fn peek(&self) -> &Tok {
        &self.tokens[self.at.min(self.tokens.len() - 1)].tok
    }

    fn peek_at(&self, ahead: usize) -> &Tok {
        &self.tokens[(self.at + ahead).min(self.tokens.len() - 1)].tok
    }

    fn next(&mut self) -> Tok {
        let tok = self.peek().clone();
        if self.at < self.tokens.len() - 1 {
            self.at += 1;
        }
        tok
    }

    fn is_punct(&self, p: &str) -> bool {
        matches!(self.peek(), Tok::Punct(q) if *q == p)
    }

    fn eat(&mut self, p: &str) -> bool {
        if self.is_punct(p) {
            self.at += 1;
            true
        } else {
            false
        }
    }

    fn expect(&mut self, p: &str) -> Result<(), Unsupported> {
        if self.eat(p) {
            Ok(())
        } else {
            no(format!("expected {p}"))
        }
    }

    fn is_word(&self, word: &str) -> bool {
        matches!(self.peek(), Tok::Ident(w) if w == word)
    }

    fn eat_word(&mut self, word: &str) -> bool {
        if self.is_word(word) {
            self.at += 1;
            true
        } else {
            false
        }
    }

    fn name(&mut self) -> Result<Rc<str>, Unsupported> {
        match self.next() {
            Tok::Ident(name) if !RESERVED.contains(&name.as_str()) => Ok(name.into()),
            _ => no("expected a name"),
        }
    }

    /// A name being given a meaning: a variable, a function, a parameter.
    fn declare(&mut self) -> Result<Rc<str>, Unsupported> {
        let name = self.name()?;
        self.declared.insert(name.clone());
        Ok(name)
    }

    fn deeper(&mut self) -> Result<(), Unsupported> {
        self.depth += 1;
        if self.depth > MAX_PARSE_DEPTH {
            return no("nested too deeply");
        }
        Ok(())
    }

    /// The end of a statement: `;`, or a line break, `}` or the end.
    fn end_statement(&mut self) -> Result<(), Unsupported> {
        if self.eat(";") {
            return Ok(());
        }
        if self.is_punct("}") || *self.peek() == Tok::End || self.tokens[self.at].newline {
            return Ok(());
        }
        no("statements must end with ';'")
    }

    fn block(&mut self) -> Result<Vec<Stmt>, Unsupported> {
        self.expect("{")?;
        self.deeper()?;
        let mut body = Vec::new();
        while !self.eat("}") {
            if *self.peek() == Tok::End {
                return no("a block that does not end");
            }
            body.push(self.statement()?);
        }
        self.depth -= 1;
        Ok(body)
    }

    fn function(&mut self, needs_name: bool) -> Result<Rc<Function>, Unsupported> {
        let name = match self.peek() {
            Tok::Ident(_) => Some(self.declare()?),
            _ if needs_name => return no("a function with no name"),
            _ => None,
        };
        self.expect("(")?;
        let mut params = Vec::new();
        while !self.eat(")") {
            params.push(self.declare()?);
            if !self.is_punct(")") {
                self.expect(",")?;
            }
        }
        let body = self.block()?;
        Ok(Rc::new(Function { name, params, body }))
    }

    fn declarations(&mut self) -> Result<Stmt, Unsupported> {
        let mut list = Vec::new();
        loop {
            let name = self.declare()?;
            let value = if self.eat("=") {
                Some(self.assignment()?)
            } else {
                None
            };
            list.push((name, value));
            if !self.eat(",") {
                break;
            }
        }
        Ok(Stmt::Var(list))
    }

    fn statement(&mut self) -> Result<Stmt, Unsupported> {
        self.deeper()?;
        let stmt = self.statement_inner();
        self.depth -= 1;
        stmt
    }

    fn statement_inner(&mut self) -> Result<Stmt, Unsupported> {
        if self.eat(";") {
            return Ok(Stmt::Empty);
        }
        if self.is_punct("{") {
            return Ok(Stmt::Block(self.block()?));
        }
        let word = match self.peek() {
            Tok::Ident(w) => w.clone(),
            _ => String::new(),
        };
        match word.as_str() {
            "var" | "let" | "const" => {
                self.at += 1;
                let stmt = self.declarations()?;
                self.end_statement()?;
                Ok(stmt)
            }
            "function" => {
                self.at += 1;
                Ok(Stmt::Function(self.function(true)?))
            }
            "if" => {
                self.at += 1;
                self.expect("(")?;
                let test = self.expression()?;
                self.expect(")")?;
                let then = Box::new(self.statement()?);
                let other = if self.eat_word("else") {
                    Some(Box::new(self.statement()?))
                } else {
                    None
                };
                Ok(Stmt::If(test, then, other))
            }
            "for" => {
                self.at += 1;
                self.expect("(")?;
                // `for (var k in object)`
                let declares = matches!(self.peek(), Tok::Ident(w) if matches!(w.as_str(), "var" | "let" | "const"));
                let name_at = usize::from(declares);
                if matches!(self.peek_at(name_at), Tok::Ident(_))
                    && matches!(self.peek_at(name_at + 1), Tok::Ident(w) if w == "in")
                {
                    self.at += name_at;
                    let name = self.declare()?;
                    self.at += 1;
                    let object = self.expression()?;
                    self.expect(")")?;
                    return Ok(Stmt::ForIn(name, object, Box::new(self.statement()?)));
                }
                let init = if self.eat(";") {
                    None
                } else {
                    let init = if declares {
                        self.at += 1;
                        self.declarations()?
                    } else {
                        Stmt::Expr(self.expression()?)
                    };
                    self.expect(";")?;
                    Some(Box::new(init))
                };
                let test = if self.is_punct(";") {
                    None
                } else {
                    Some(self.expression()?)
                };
                self.expect(";")?;
                let update = if self.is_punct(")") {
                    None
                } else {
                    Some(self.expression()?)
                };
                self.expect(")")?;
                Ok(Stmt::For(init, test, update, Box::new(self.statement()?)))
            }
            "while" => {
                self.at += 1;
                self.expect("(")?;
                let test = self.expression()?;
                self.expect(")")?;
                Ok(Stmt::While(test, Box::new(self.statement()?)))
            }
            "do" => {
                self.at += 1;
                let body = Box::new(self.statement()?);
                if !self.eat_word("while") {
                    return no("expected while");
                }
                self.expect("(")?;
                let test = self.expression()?;
                self.expect(")")?;
                self.eat(";");
                Ok(Stmt::DoWhile(body, test))
            }
            "return" => {
                self.at += 1;
                let value = if self.is_punct(";")
                    || self.is_punct("}")
                    || *self.peek() == Tok::End
                    || self.tokens[self.at].newline
                {
                    None
                } else {
                    Some(self.expression()?)
                };
                self.end_statement()?;
                Ok(Stmt::Return(value))
            }
            "break" | "continue" => {
                self.at += 1;
                self.end_statement()?;
                Ok(if word == "break" {
                    Stmt::Break
                } else {
                    Stmt::Continue
                })
            }
            "throw" => {
                self.at += 1;
                let value = self.expression()?;
                self.end_statement()?;
                Ok(Stmt::Throw(value))
            }
            "try" => {
                self.at += 1;
                let body = self.block()?;
                let handler = if self.eat_word("catch") {
                    let name = if self.eat("(") {
                        let name = self.declare()?;
                        self.expect(")")?;
                        Some(name)
                    } else {
                        None
                    };
                    Some((name, self.block()?))
                } else {
                    None
                };
                let last = if self.eat_word("finally") {
                    Some(self.block()?)
                } else {
                    None
                };
                if handler.is_none() && last.is_none() {
                    return no("try with nothing after it");
                }
                Ok(Stmt::Try(body, handler, last))
            }
            "switch" => {
                self.at += 1;
                self.expect("(")?;
                let subject = self.expression()?;
                self.expect(")")?;
                self.expect("{")?;
                let mut cases: Vec<(Option<Expr>, Vec<Stmt>)> = Vec::new();
                while !self.eat("}") {
                    let test = if self.eat_word("case") {
                        Some(self.expression()?)
                    } else if self.eat_word("default") {
                        None
                    } else {
                        return no("expected case");
                    };
                    self.expect(":")?;
                    let mut body = Vec::new();
                    while !self.is_word("case") && !self.is_word("default") && !self.is_punct("}") {
                        if *self.peek() == Tok::End {
                            return no("a switch that does not end");
                        }
                        body.push(self.statement()?);
                    }
                    cases.push((test, body));
                }
                Ok(Stmt::Switch(subject, cases))
            }
            "class" | "with" | "import" | "export" | "async" | "yield" | "await" => {
                no(format!("{word} is not run"))
            }
            _ => {
                let value = self.expression()?;
                self.end_statement()?;
                Ok(Stmt::Expr(value))
            }
        }
    }

    fn expression(&mut self) -> Result<Expr, Unsupported> {
        let first = self.assignment()?;
        if !self.is_punct(",") {
            return Ok(first);
        }
        let mut list = vec![first];
        while self.eat(",") {
            list.push(self.assignment()?);
            if list.len() > MAX_CHAIN {
                return no("an expression too long");
            }
        }
        Ok(Expr::Comma(list))
    }

    fn assignment(&mut self) -> Result<Expr, Unsupported> {
        self.deeper()?;
        let value = self.assignment_inner();
        self.depth -= 1;
        value
    }

    fn assignment_inner(&mut self) -> Result<Expr, Unsupported> {
        let left = self.conditional()?;
        let op: &'static str = match self.peek() {
            Tok::Punct("=") => "",
            Tok::Punct("+=") => "+",
            Tok::Punct("-=") => "-",
            Tok::Punct("*=") => "*",
            Tok::Punct("/=") => "/",
            Tok::Punct("%=") => "%",
            Tok::Punct("=>") => return no("arrow functions are not run"),
            _ => return Ok(left),
        };
        if !matches!(left, Expr::Ident(_) | Expr::Member(..) | Expr::Index(..)) {
            return no("that cannot be assigned to");
        }
        // A name never declared becomes a global the moment it is set.
        match (&left, op) {
            (Expr::Ident(name), "") => {
                self.declared.insert(name.clone());
            }
            // `this.x = …` in a document script: `x` is a global from then on.
            (Expr::Member(object, name), "") if matches!(**object, Expr::This) => {
                self.declared.insert(name.clone());
            }
            _ => {}
        }
        self.at += 1;
        let right = self.assignment()?;
        Ok(Expr::Assign(op, Box::new(left), Box::new(right)))
    }

    fn conditional(&mut self) -> Result<Expr, Unsupported> {
        let test = self.binary(0)?;
        if !self.eat("?") {
            return Ok(test);
        }
        let then = self.assignment()?;
        self.expect(":")?;
        let other = self.assignment()?;
        Ok(Expr::Cond(Box::new(test), Box::new(then), Box::new(other)))
    }

    fn binary_op(&self) -> Option<(&'static str, u8)> {
        let op: &'static str = match self.peek() {
            Tok::Punct(p) => p,
            Tok::Ident(w) if w == "in" || w == "instanceof" => return Some(("?", 255)),
            _ => return None,
        };
        let level = match op {
            "||" => 1,
            "&&" => 2,
            "==" | "!=" | "===" | "!==" => 3,
            "<" | ">" | "<=" | ">=" => 4,
            "+" | "-" => 5,
            "*" | "/" | "%" => 6,
            _ => return None,
        };
        Some((op, level))
    }

    fn binary(&mut self, min: u8) -> Result<Expr, Unsupported> {
        let mut left = self.unary()?;
        let mut chained = 0;
        while let Some((op, level)) = self.binary_op() {
            if level == 255 {
                return no("in and instanceof are not run");
            }
            if level <= min {
                break;
            }
            self.at += 1;
            chained += 1;
            if chained > MAX_CHAIN {
                return no("an expression too long");
            }
            let right = self.binary(level)?;
            left = match op {
                "||" => Expr::Or(Box::new(left), Box::new(right)),
                "&&" => Expr::And(Box::new(left), Box::new(right)),
                _ => Expr::Binary(op, Box::new(left), Box::new(right)),
            };
        }
        Ok(left)
    }

    fn unary(&mut self) -> Result<Expr, Unsupported> {
        self.deeper()?;
        let value = self.unary_inner();
        self.depth -= 1;
        value
    }

    fn unary_inner(&mut self) -> Result<Expr, Unsupported> {
        for op in ["!", "-", "+"] {
            if self.eat(op) {
                return Ok(Expr::Unary(op, Box::new(self.unary()?)));
            }
        }
        if self.eat_word("typeof") {
            return Ok(Expr::Unary("typeof", Box::new(self.unary()?)));
        }
        if self.eat_word("void") {
            return Ok(Expr::Unary("void", Box::new(self.unary()?)));
        }
        if self.is_word("delete") {
            return no("delete is not run");
        }
        for (op, up) in [("++", true), ("--", false)] {
            if self.eat(op) {
                let target = self.unary()?;
                if !matches!(target, Expr::Ident(_) | Expr::Member(..) | Expr::Index(..)) {
                    return no("that cannot be counted");
                }
                return Ok(Expr::Update(up, true, Box::new(target)));
            }
        }
        let value = self.postfix()?;
        for (op, up) in [("++", true), ("--", false)] {
            if self.is_punct(op) && !self.tokens[self.at].newline {
                if !matches!(value, Expr::Ident(_) | Expr::Member(..) | Expr::Index(..)) {
                    return no("that cannot be counted");
                }
                self.at += 1;
                return Ok(Expr::Update(up, false, Box::new(value)));
            }
        }
        Ok(value)
    }

    fn arguments(&mut self) -> Result<Vec<Expr>, Unsupported> {
        let mut args = Vec::new();
        while !self.eat(")") {
            args.push(self.assignment()?);
            if !self.is_punct(")") {
                self.expect(",")?;
            }
            if args.len() > 64 {
                return no("too many arguments");
            }
        }
        Ok(args)
    }

    fn postfix(&mut self) -> Result<Expr, Unsupported> {
        let mut value = self.primary()?;
        let mut chained = 0;
        loop {
            chained += 1;
            if chained > MAX_CHAIN {
                return no("an expression too long");
            }
            if self.eat(".") {
                let name = match self.next() {
                    Tok::Ident(name) => name,
                    _ => return no("expected a name"),
                };
                value = Expr::Member(Box::new(value), name.into());
            } else if self.eat("[") {
                let index = self.expression()?;
                self.expect("]")?;
                value = Expr::Index(Box::new(value), Box::new(index));
            } else if self.eat("(") {
                value = Expr::Call(Box::new(value), self.arguments()?);
            } else {
                return Ok(value);
            }
        }
    }

    fn primary(&mut self) -> Result<Expr, Unsupported> {
        match self.next() {
            Tok::Num(n) => Ok(Expr::Num(n)),
            Tok::Str(s) => Ok(Expr::Str(s.into())),
            Tok::Regex(body, flags) => Ok(Expr::Regex(body, flags)),
            Tok::Punct("(") => {
                let value = self.expression()?;
                self.expect(")")?;
                Ok(value)
            }
            Tok::Punct("[") => {
                let mut items = Vec::new();
                while !self.eat("]") {
                    items.push(self.assignment()?);
                    if !self.is_punct("]") {
                        self.expect(",")?;
                    }
                    if items.len() > MAX_ARRAY {
                        return no("a list too long");
                    }
                }
                Ok(Expr::Array(items))
            }
            Tok::Punct("{") => {
                let mut fields = Vec::new();
                while !self.eat("}") {
                    let key = match self.next() {
                        Tok::Ident(name) => name,
                        Tok::Str(s) => s,
                        Tok::Num(n) => number_string(n),
                        _ => return no("expected a name"),
                    };
                    self.expect(":")?;
                    fields.push((key, self.assignment()?));
                    if !self.is_punct("}") {
                        self.expect(",")?;
                    }
                    if fields.len() > 1024 {
                        return no("an object too large");
                    }
                }
                Ok(Expr::Object(fields))
            }
            Tok::Ident(word) => match word.as_str() {
                "true" => Ok(Expr::Bool(true)),
                "false" => Ok(Expr::Bool(false)),
                "null" => Ok(Expr::Null),
                "undefined" => Ok(Expr::Undefined),
                "this" => Ok(Expr::This),
                "function" => Ok(Expr::Function(self.function(false)?)),
                "new" => {
                    let name = self.name()?;
                    if !matches!(&*name, "Array" | "Object" | "RegExp" | "String" | "Number") {
                        return no(format!("new {name} is not run"));
                    }
                    let args = if self.eat("(") {
                        self.arguments()?
                    } else {
                        Vec::new()
                    };
                    Ok(Expr::New(name, args))
                }
                w if RESERVED.contains(&w) => no(format!("{w} is not expected here")),
                _ => {
                    let name: Rc<str> = word.into();
                    self.used.insert(name.clone());
                    Ok(Expr::Ident(name))
                }
            },
            _ => no("an expression was expected"),
        }
    }
}

/// Reads a script, or says why it is not one Warraq runs.
pub fn compile(source: &str) -> Result<Program, Unsupported> {
    if source.len() > MAX_SCRIPT {
        return no("too long");
    }
    let tokens = lex(source)?;
    let mut parser = Parser {
        tokens,
        at: 0,
        depth: 0,
        declared: BTreeSet::new(),
        used: BTreeSet::new(),
    };
    let mut body = Vec::new();
    while *parser.peek() != Tok::End {
        body.push(parser.statement()?);
    }
    Ok(Program {
        body,
        declared: parser.declared,
        used: parser.used,
    })
}

// ───────────────────────────── values ─────────────────────────────

type Shared<T> = Rc<RefCell<T>>;

#[derive(Clone)]
enum Value {
    Undefined,
    Null,
    Bool(bool),
    Num(f64),
    Str(Rc<str>),
    Array(Shared<Vec<Value>>),
    Object(Shared<BTreeMap<String, Value>>),
    Closure(Rc<Function>, Shared<Scope>),
    /// A function built in, by name.
    Native(&'static str),
    Regex(Rc<Pattern>),
    /// A form field, by name.
    Field(Rc<str>),
    /// The document: what `this` is.
    Doc,
    Event,
    /// `Math`, `app`, `console`, `display`: a built-in object, by name.
    Host(&'static str),
}

struct Pattern {
    regex: regex::Regex,
    global: bool,
}

struct Scope {
    vars: BTreeMap<Rc<str>, Value>,
    parent: Option<Shared<Scope>>,
}

/// What ends a statement early.
enum Flow {
    Next,
    Break,
    Continue,
    Return(Value),
}

/// Why a run stopped: something the script threw, or a limit or a thing
/// outside the subset, which nothing in the script may catch.
enum Stop {
    Thrown(Value),
    Fatal(String),
}

fn fatal<T>(why: impl Into<String>) -> Result<T, Stop> {
    Err(Stop::Fatal(why.into()))
}

/// A number as JavaScript writes it.
pub fn number_string(n: f64) -> String {
    if n.is_nan() {
        return "NaN".into();
    }
    if n.is_infinite() {
        return if n > 0.0 { "Infinity" } else { "-Infinity" }.into();
    }
    if n == 0.0 {
        return "0".into();
    }
    let abs = n.abs();
    if !(1e-6..1e21).contains(&abs) {
        // 1e+21, 1.5e-7
        let text = format!("{n:e}");
        return match text.split_once('e') {
            Some((mantissa, exp)) if !exp.starts_with('-') => format!("{mantissa}e+{exp}"),
            _ => text,
        };
    }
    if n == n.trunc() {
        return format!("{n:.0}");
    }
    format!("{n}")
}

/// A string as the number JavaScript reads from it.
fn string_number(text: &str) -> f64 {
    let t = text.trim();
    if t.is_empty() {
        return 0.0;
    }
    if let Some(hex) = t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")) {
        return u64::from_str_radix(hex, 16).map_or(f64::NAN, |n| n as f64);
    }
    match t {
        "Infinity" | "+Infinity" => return f64::INFINITY,
        "-Infinity" => return f64::NEG_INFINITY,
        _ => {}
    }
    // Only what JavaScript calls a decimal literal: Rust also reads "inf" and "nan".
    let plain = t
        .chars()
        .all(|c| c.is_ascii_digit() || matches!(c, '.' | 'e' | 'E' | '+' | '-'));
    if !plain || !t.chars().any(|c| c.is_ascii_digit()) {
        return f64::NAN;
    }
    t.parse::<f64>().unwrap_or(f64::NAN)
}

/// `Number.prototype.toFixed`: halves round away from zero, as JavaScript's do.
fn to_fixed(n: f64, digits: usize) -> String {
    if !n.is_finite() || n.abs() >= 1e21 {
        return number_string(n);
    }
    let scale = 10f64.powi(digits as i32);
    let scaled = n.abs() * scale;
    // An exact half (2.5, 0.125): Rust rounds it to even, JavaScript up.
    if scaled.fract() == 0.5 && scaled / scale == n.abs() {
        let up = (scaled + 0.5).floor() / scale;
        let text = format!("{up:.digits$}");
        return if n < 0.0 { format!("-{text}") } else { text };
    }
    let text = format!("{n:.digits$}");
    // "-0.00" is written "0.00"… JavaScript keeps the sign only of a value that is not zero.
    if n < 0.0
        && text
            .trim_start_matches('-')
            .chars()
            .all(|c| c == '0' || c == '.')
    {
        return text.trim_start_matches('-').to_string();
    }
    text
}

/// A pattern as the `regex` crate reads it. Its patterns are JavaScript's
/// bar look-around and back-references, which it refuses — and it never
/// backtracks, so no pattern can take more than linear time.
fn pattern(body: &str, flags: &str) -> Result<Pattern, Stop> {
    let translated = ascii_classes(body);
    let mut global = false;
    let mut builder = regex::RegexBuilder::new(&translated);
    for flag in flags.chars() {
        match flag {
            'g' => global = true,
            'i' => {
                builder.case_insensitive(true);
            }
            'm' => {
                builder.multi_line(true);
            }
            's' => {
                builder.dot_matches_new_line(true);
            }
            'u' => {}
            _ => return fatal("a pattern flag that is not run"),
        }
    }
    builder
        .size_limit(1 << 20)
        .dfa_size_limit(1 << 20)
        .nest_limit(32);
    match builder.build() {
        Ok(regex) => Ok(Pattern { regex, global }),
        Err(_) => fatal("a pattern that is not run"),
    }
}

/// JavaScript's `\d` and `\w` are ASCII: a class of their own outside
/// brackets, their ranges inside them.
fn ascii_classes(original: &str) -> String {
    let mut out = String::with_capacity(original.len() + 8);
    let mut in_class = false;
    let mut chars = original.chars();
    while let Some(c) = chars.next() {
        match c {
            '\\' => match chars.next() {
                Some('d') if in_class => out.push_str("0-9"),
                Some('d') => out.push_str("[0-9]"),
                Some('D') if !in_class => out.push_str("[^0-9]"),
                Some('w') if in_class => out.push_str("0-9A-Za-z_"),
                Some('w') => out.push_str("[0-9A-Za-z_]"),
                Some('W') if !in_class => out.push_str("[^0-9A-Za-z_]"),
                Some('/') => out.push('/'),
                Some(other) => {
                    out.push('\\');
                    out.push(other);
                }
                None => out.push('\\'),
            },
            '[' => {
                in_class = true;
                out.push(c);
            }
            ']' => {
                in_class = false;
                out.push(c);
            }
            _ => out.push(c),
        }
    }
    out
}

// ───────────────────────────── running ─────────────────────────────

/// The form a script sees and may change.
pub struct Form<'a> {
    pub values: &'a mut BTreeMap<String, String>,
    /// Fields a script set through `getField(…).value = …`.
    pub written: Vec<String>,
    /// Steps left for this recalculation, all scripts together.
    pub steps: u64,
}

impl<'a> Form<'a> {
    pub fn new(values: &'a mut BTreeMap<String, String>) -> Self {
        Form {
            values,
            written: Vec::new(),
            steps: MAX_STEPS,
        }
    }
}

/// What a field's script left in `event`.
#[derive(Debug, Clone, PartialEq)]
pub struct Ran {
    /// `event.value`, as text.
    pub value: String,
    /// `event.rc`: false refuses the value (a validation) or leaves the
    /// field as it was (a calculation).
    pub rc: bool,
}

/// An option being chosen in a list or drop-down, as its keystroke script
/// hears of it before the choice is committed: `event.change` is what the
/// option shows, `event.changeEx` the value stored for it.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Choosing {
    pub change: String,
    pub change_ex: String,
}

struct Machine<'m, 'a> {
    form: &'m mut Form<'a>,
    /// The choice `event` tells of; none once a value is being committed.
    choosing: Option<Choosing>,
    globals: Shared<Scope>,
    depth: usize,
    event_value: Value,
    event_rc: bool,
    target: Rc<str>,
    /// Every scope, list and object made, to take apart at the end: they may
    /// hold each other, and what holds itself is never freed.
    scopes: Vec<Shared<Scope>>,
    arrays: Vec<Shared<Vec<Value>>>,
    objects: Vec<Shared<BTreeMap<String, Value>>>,
}

impl Drop for Machine<'_, '_> {
    fn drop(&mut self) {
        for scope in self.scopes.drain(..) {
            if let Ok(mut scope) = scope.try_borrow_mut() {
                scope.vars.clear();
                scope.parent = None;
            }
        }
        for array in self.arrays.drain(..) {
            if let Ok(mut array) = array.try_borrow_mut() {
                array.clear();
            }
        }
        for object in self.objects.drain(..) {
            if let Ok(mut object) = object.try_borrow_mut() {
                object.clear();
            }
        }
    }
}

/// Runs a field's script after the document's own (`library`, which define
/// the functions and tables it calls). `value` is what `event.value` starts
/// as. An error means the script was not run to its end: nothing of it counts.
pub fn run(
    library: &[Program],
    script: &Program,
    field: &str,
    value: &str,
    form: &mut Form,
) -> Result<Ran, Unsupported> {
    run_choosing(library, script, field, value, None, form)
}

/// `run`, for a list's keystroke script as an option is chosen (`choosing`):
/// `event.willCommit` is false then, and `event.change` and `changeEx` say
/// which option. With none, the value is being committed, as in `run`.
pub fn run_choosing(
    library: &[Program],
    script: &Program,
    field: &str,
    value: &str,
    choosing: Option<Choosing>,
    form: &mut Form,
) -> Result<Ran, Unsupported> {
    let globals = Rc::new(RefCell::new(Scope {
        vars: BTreeMap::new(),
        parent: None,
    }));
    let mut machine = Machine {
        form,
        choosing,
        globals: globals.clone(),
        depth: 0,
        event_value: Value::Str(value.into()),
        event_rc: true,
        target: field.into(),
        scopes: vec![globals.clone()],
        arrays: Vec::new(),
        objects: Vec::new(),
    };
    // A document script that fails defines what it defined before failing;
    // the others still run, as in a reader.
    for program in library {
        match machine.program(program, &globals) {
            Err(Stop::Fatal(why)) if why == "too many steps" => return no(why),
            _ => {}
        }
    }
    machine.event_value = Value::Str(value.into());
    machine.event_rc = true;
    let scope = machine.scope(&globals);
    match machine.program(script, &scope) {
        Ok(()) => {}
        Err(Stop::Fatal(why)) => return no(why),
        Err(Stop::Thrown(_)) => return no("the script threw an error"),
    }
    let left = machine.event_value.clone();
    let value = match &left {
        Value::Undefined | Value::Null => String::new(),
        other => machine
            .text(other)
            .map_err(|_| Unsupported("a value too large".into()))?,
    };
    Ok(Ran {
        value,
        rc: machine.event_rc,
    })
}

impl Machine<'_, '_> {
    fn scope(&mut self, parent: &Shared<Scope>) -> Shared<Scope> {
        let scope = Rc::new(RefCell::new(Scope {
            vars: BTreeMap::new(),
            parent: Some(parent.clone()),
        }));
        self.scopes.push(scope.clone());
        scope
    }

    fn step(&mut self, cost: u64) -> Result<(), Stop> {
        if self.form.steps < cost {
            self.form.steps = 0;
            return fatal("too many steps");
        }
        self.form.steps -= cost;
        Ok(())
    }

    fn array(&mut self, items: Vec<Value>) -> Result<Value, Stop> {
        if items.len() > MAX_ARRAY {
            return fatal("a list too long");
        }
        self.step(items.len() as u64 / 8 + 1)?;
        let array = Rc::new(RefCell::new(items));
        self.arrays.push(array.clone());
        Ok(Value::Array(array))
    }

    fn string(&mut self, text: String) -> Result<Value, Stop> {
        if text.len() > MAX_STRING {
            return fatal("a string too long");
        }
        self.step(text.len() as u64 / 64)?;
        Ok(Value::Str(text.into()))
    }

    fn program(&mut self, program: &Program, scope: &Shared<Scope>) -> Result<(), Stop> {
        self.hoist(&program.body, scope);
        for stmt in &program.body {
            match self.exec(stmt, scope)? {
                Flow::Next => {}
                // A `return` at the top of a field's script ends it.
                _ => break,
            }
        }
        Ok(())
    }

    /// Functions declared in a body exist from its start.
    fn hoist(&mut self, body: &[Stmt], scope: &Shared<Scope>) {
        for stmt in body {
            if let Stmt::Function(function) = stmt {
                if let Some(name) = &function.name {
                    scope.borrow_mut().vars.insert(
                        name.clone(),
                        Value::Closure(function.clone(), scope.clone()),
                    );
                }
            }
        }
    }

    fn block(&mut self, body: &[Stmt], scope: &Shared<Scope>) -> Result<Flow, Stop> {
        self.hoist(body, scope);
        for stmt in body {
            match self.exec(stmt, scope)? {
                Flow::Next => {}
                other => return Ok(other),
            }
        }
        Ok(Flow::Next)
    }

    fn exec(&mut self, stmt: &Stmt, scope: &Shared<Scope>) -> Result<Flow, Stop> {
        self.step(1)?;
        self.depth += 1;
        if self.depth > MAX_EVAL_DEPTH {
            self.depth -= 1;
            return fatal("nested too deeply");
        }
        let flow = self.exec_inner(stmt, scope);
        self.depth -= 1;
        flow
    }

    fn exec_inner(&mut self, stmt: &Stmt, scope: &Shared<Scope>) -> Result<Flow, Stop> {
        match stmt {
            Stmt::Empty | Stmt::Function(_) => Ok(Flow::Next),
            Stmt::Expr(expr) => {
                self.eval(expr, scope)?;
                Ok(Flow::Next)
            }
            Stmt::Var(list) => {
                for (name, value) in list {
                    let value = match value {
                        Some(expr) => self.eval(expr, scope)?,
                        None => Value::Undefined,
                    };
                    scope.borrow_mut().vars.insert(name.clone(), value);
                }
                Ok(Flow::Next)
            }
            Stmt::Block(body) => self.block(body, scope),
            Stmt::If(test, then, other) => {
                let test = self.eval(test, scope)?;
                if truthy(&test) {
                    self.exec(then, scope)
                } else if let Some(other) = other {
                    self.exec(other, scope)
                } else {
                    Ok(Flow::Next)
                }
            }
            Stmt::For(init, test, update, body) => {
                if let Some(init) = init {
                    self.exec(init, scope)?;
                }
                loop {
                    self.step(1)?;
                    if let Some(test) = test {
                        let test = self.eval(test, scope)?;
                        if !truthy(&test) {
                            break;
                        }
                    }
                    match self.exec(body, scope)? {
                        Flow::Break => break,
                        Flow::Return(value) => return Ok(Flow::Return(value)),
                        Flow::Next | Flow::Continue => {}
                    }
                    if let Some(update) = update {
                        self.eval(update, scope)?;
                    }
                }
                Ok(Flow::Next)
            }
            Stmt::ForIn(name, object, body) => {
                let object = self.eval(object, scope)?;
                let keys: Vec<String> = match &object {
                    Value::Object(map) => map.borrow().keys().cloned().collect(),
                    Value::Array(items) => {
                        (0..items.borrow().len()).map(|i| i.to_string()).collect()
                    }
                    _ => Vec::new(),
                };
                for key in keys {
                    self.step(1)?;
                    self.assign_name(name, Value::Str(key.into()), scope);
                    match self.exec(body, scope)? {
                        Flow::Break => break,
                        Flow::Return(value) => return Ok(Flow::Return(value)),
                        Flow::Next | Flow::Continue => {}
                    }
                }
                Ok(Flow::Next)
            }
            Stmt::While(test, body) => {
                loop {
                    self.step(1)?;
                    let test = self.eval(test, scope)?;
                    if !truthy(&test) {
                        break;
                    }
                    match self.exec(body, scope)? {
                        Flow::Break => break,
                        Flow::Return(value) => return Ok(Flow::Return(value)),
                        Flow::Next | Flow::Continue => {}
                    }
                }
                Ok(Flow::Next)
            }
            Stmt::DoWhile(body, test) => {
                loop {
                    self.step(1)?;
                    match self.exec(body, scope)? {
                        Flow::Break => break,
                        Flow::Return(value) => return Ok(Flow::Return(value)),
                        Flow::Next | Flow::Continue => {}
                    }
                    let test = self.eval(test, scope)?;
                    if !truthy(&test) {
                        break;
                    }
                }
                Ok(Flow::Next)
            }
            Stmt::Return(value) => Ok(Flow::Return(match value {
                Some(expr) => self.eval(expr, scope)?,
                None => Value::Undefined,
            })),
            Stmt::Break => Ok(Flow::Break),
            Stmt::Continue => Ok(Flow::Continue),
            Stmt::Throw(value) => {
                let value = self.eval(value, scope)?;
                Err(Stop::Thrown(value))
            }
            Stmt::Try(body, handler, last) => {
                let mut result = self.block(body, scope);
                if let (Err(Stop::Thrown(thrown)), Some((name, handler))) = (&result, handler) {
                    let inner = self.scope(scope);
                    if let Some(name) = name {
                        inner.borrow_mut().vars.insert(name.clone(), thrown.clone());
                    }
                    result = self.block(handler, &inner);
                }
                if let Some(last) = last {
                    match self.block(last, scope)? {
                        Flow::Next => {}
                        other => return Ok(other),
                    }
                }
                result
            }
            Stmt::Switch(subject, cases) => {
                let subject = self.eval(subject, scope)?;
                let mut start = None;
                for (i, (test, _)) in cases.iter().enumerate() {
                    if let Some(test) = test {
                        let test = self.eval(test, scope)?;
                        if strict_equal(&subject, &test) {
                            start = Some(i);
                            break;
                        }
                    }
                }
                let start = start.or_else(|| cases.iter().position(|(test, _)| test.is_none()));
                if let Some(start) = start {
                    for (_, body) in &cases[start..] {
                        match self.block(body, scope)? {
                            Flow::Next => {}
                            Flow::Break => break,
                            other => return Ok(other),
                        }
                    }
                }
                Ok(Flow::Next)
            }
        }
    }

    fn lookup(&self, name: &str, scope: &Shared<Scope>) -> Option<Value> {
        let mut current = scope.clone();
        // Scopes nest no deeper than calls do.
        for _ in 0..=MAX_EVAL_DEPTH + 2 {
            if let Some(value) = current.borrow().vars.get(name) {
                return Some(value.clone());
            }
            let parent = current.borrow().parent.clone();
            match parent {
                Some(parent) => current = parent,
                None => break,
            }
        }
        builtin(name)
    }

    /// Sets a variable where it is declared; one never declared becomes global.
    fn assign_name(&mut self, name: &Rc<str>, value: Value, scope: &Shared<Scope>) {
        let mut current = scope.clone();
        for _ in 0..=MAX_EVAL_DEPTH + 2 {
            if current.borrow().vars.contains_key(name) {
                current.borrow_mut().vars.insert(name.clone(), value);
                return;
            }
            let parent = current.borrow().parent.clone();
            match parent {
                Some(parent) => current = parent,
                None => break,
            }
        }
        self.globals.borrow_mut().vars.insert(name.clone(), value);
    }

    fn eval(&mut self, expr: &Expr, scope: &Shared<Scope>) -> Result<Value, Stop> {
        self.step(1)?;
        self.depth += 1;
        if self.depth > MAX_EVAL_DEPTH {
            self.depth -= 1;
            return fatal("nested too deeply");
        }
        let value = self.eval_inner(expr, scope);
        self.depth -= 1;
        value
    }

    fn eval_inner(&mut self, expr: &Expr, scope: &Shared<Scope>) -> Result<Value, Stop> {
        Ok(match expr {
            Expr::Num(n) => Value::Num(*n),
            Expr::Str(s) => Value::Str(s.clone()),
            Expr::Bool(b) => Value::Bool(*b),
            Expr::Null => Value::Null,
            Expr::Undefined => Value::Undefined,
            Expr::This => Value::Doc,
            Expr::Ident(name) => match self.lookup(name, scope) {
                Some(value) => value,
                None => {
                    return Err(Stop::Thrown(Value::Str(
                        format!("{name} is not defined").into(),
                    )))
                }
            },
            Expr::Array(items) => {
                let mut values = Vec::with_capacity(items.len());
                for item in items {
                    values.push(self.eval(item, scope)?);
                }
                self.array(values)?
            }
            Expr::Object(fields) => {
                let mut map = BTreeMap::new();
                for (key, value) in fields {
                    map.insert(key.clone(), self.eval(value, scope)?);
                }
                let object = Rc::new(RefCell::new(map));
                self.objects.push(object.clone());
                Value::Object(object)
            }
            Expr::Function(function) => Value::Closure(function.clone(), scope.clone()),
            Expr::Regex(body, flags) => Value::Regex(Rc::new(pattern(body, flags)?)),
            Expr::Member(object, name) => {
                let object = self.eval(object, scope)?;
                self.get(&object, name)?
            }
            Expr::Index(object, index) => {
                let object = self.eval(object, scope)?;
                let index = self.eval(index, scope)?;
                let key = self.key(&index)?;
                self.get(&object, &key)?
            }
            Expr::Call(callee, args) => {
                // A method is called on what it was read from.
                let (function, receiver) = match &**callee {
                    Expr::Member(object, name) => {
                        let object = self.eval(object, scope)?;
                        (Callee::Method(name.to_string()), object)
                    }
                    Expr::Index(object, index) => {
                        let object = self.eval(object, scope)?;
                        let index = self.eval(index, scope)?;
                        (Callee::Method(self.key(&index)?), object)
                    }
                    other => (Callee::Value(self.eval(other, scope)?), Value::Doc),
                };
                let mut values = Vec::with_capacity(args.len());
                for arg in args {
                    values.push(self.eval(arg, scope)?);
                }
                match function {
                    Callee::Value(function) => self.call(&function, &values)?,
                    Callee::Method(name) => self.method(&receiver, &name, &values)?,
                }
            }
            Expr::New(name, args) => {
                let mut values = Vec::with_capacity(args.len());
                for arg in args {
                    values.push(self.eval(arg, scope)?);
                }
                match &**name {
                    "Array" => match values.as_slice() {
                        [Value::Num(n)] if *n >= 0.0 && *n <= MAX_ARRAY as f64 => {
                            self.array(vec![Value::Undefined; *n as usize])?
                        }
                        _ => self.array(values)?,
                    },
                    "Object" => {
                        let object = Rc::new(RefCell::new(BTreeMap::new()));
                        self.objects.push(object.clone());
                        Value::Object(object)
                    }
                    "RegExp" => {
                        let body = match values.first() {
                            Some(v) => self.text(v)?,
                            None => String::new(),
                        };
                        let flags = match values.get(1) {
                            Some(v) => self.text(v)?,
                            None => String::new(),
                        };
                        Value::Regex(Rc::new(pattern(&body, &flags)?))
                    }
                    "String" => {
                        let text = match values.first() {
                            Some(v) => self.text(v)?,
                            None => String::new(),
                        };
                        Value::Str(text.into())
                    }
                    "Number" => Value::Num(values.first().map_or(0.0, |v| self.number(v))),
                    other => return fatal(format!("new {other} is not run")),
                }
            }
            Expr::Unary(op, operand) => {
                if *op == "typeof" {
                    // An undeclared name is "undefined", not an error.
                    if let Expr::Ident(name) = &**operand {
                        if self.lookup(name, scope).is_none() {
                            return Ok(Value::Str("undefined".into()));
                        }
                    }
                }
                let value = self.eval(operand, scope)?;
                match *op {
                    "!" => Value::Bool(!truthy(&value)),
                    "-" => Value::Num(-self.number(&value)),
                    "+" => Value::Num(self.number(&value)),
                    "void" => Value::Undefined,
                    _ => Value::Str(
                        match value {
                            Value::Undefined => "undefined",
                            Value::Bool(_) => "boolean",
                            Value::Num(_) => "number",
                            Value::Str(_) => "string",
                            Value::Closure(..) | Value::Native(_) => "function",
                            _ => "object",
                        }
                        .into(),
                    ),
                }
            }
            Expr::Update(up, prefix, target) => {
                let old = self.eval(target, scope)?;
                let old = self.number(&old);
                let new = if *up { old + 1.0 } else { old - 1.0 };
                self.assign(target, Value::Num(new), scope)?;
                Value::Num(if *prefix { new } else { old })
            }
            Expr::And(left, right) => {
                let left = self.eval(left, scope)?;
                if truthy(&left) {
                    self.eval(right, scope)?
                } else {
                    left
                }
            }
            Expr::Or(left, right) => {
                let left = self.eval(left, scope)?;
                if truthy(&left) {
                    left
                } else {
                    self.eval(right, scope)?
                }
            }
            Expr::Cond(test, then, other) => {
                let test = self.eval(test, scope)?;
                if truthy(&test) {
                    self.eval(then, scope)?
                } else {
                    self.eval(other, scope)?
                }
            }
            Expr::Binary(op, left, right) => {
                let left = self.eval(left, scope)?;
                let right = self.eval(right, scope)?;
                self.binary(op, &left, &right)?
            }
            Expr::Assign(op, target, value) => {
                let value = if op.is_empty() {
                    self.eval(value, scope)?
                } else {
                    let old = self.eval(target, scope)?;
                    let value = self.eval(value, scope)?;
                    self.binary(op, &old, &value)?
                };
                self.assign(target, value.clone(), scope)?;
                value
            }
            Expr::Comma(list) => {
                let mut last = Value::Undefined;
                for item in list {
                    last = self.eval(item, scope)?;
                }
                last
            }
        })
    }

    fn assign(&mut self, target: &Expr, value: Value, scope: &Shared<Scope>) -> Result<(), Stop> {
        match target {
            Expr::Ident(name) => {
                self.assign_name(name, value, scope);
                Ok(())
            }
            Expr::Member(object, name) => {
                let object = self.eval(object, scope)?;
                self.set(&object, name, value)
            }
            Expr::Index(object, index) => {
                let object = self.eval(object, scope)?;
                let index = self.eval(index, scope)?;
                let key = self.key(&index)?;
                self.set(&object, &key, value)
            }
            _ => fatal("that cannot be assigned to"),
        }
    }

    fn number(&self, value: &Value) -> f64 {
        match value {
            Value::Undefined => f64::NAN,
            Value::Null => 0.0,
            Value::Bool(b) => f64::from(u8::from(*b)),
            Value::Num(n) => *n,
            Value::Str(s) => string_number(s),
            Value::Array(items) => {
                let items = items.borrow();
                match items.as_slice() {
                    [] => 0.0,
                    [one] => self.number(one),
                    _ => f64::NAN,
                }
            }
            _ => f64::NAN,
        }
    }

    /// A value as text (`String(value)`).
    fn text(&mut self, value: &Value) -> Result<String, Stop> {
        Ok(match value {
            Value::Undefined => "undefined".into(),
            Value::Null => "null".into(),
            Value::Bool(b) => b.to_string(),
            Value::Num(n) => number_string(*n),
            Value::Str(s) => s.to_string(),
            Value::Array(items) => {
                let items: Vec<Value> = items.borrow().clone();
                self.join(&items, ",")?
            }
            Value::Object(_) | Value::Doc | Value::Event | Value::Host(_) => {
                "[object Object]".into()
            }
            Value::Field(name) => self.field_text(name),
            Value::Closure(..) | Value::Native(_) => "function".into(),
            Value::Regex(_) => "/pattern/".into(),
        })
    }

    fn join(&mut self, items: &[Value], separator: &str) -> Result<String, Stop> {
        self.depth += 1;
        if self.depth > MAX_EVAL_DEPTH {
            self.depth -= 1;
            return fatal("nested too deeply");
        }
        let mut out = String::new();
        for (i, item) in items.iter().enumerate() {
            if i > 0 {
                out.push_str(separator);
            }
            if !matches!(item, Value::Undefined | Value::Null) {
                let text = self.text(item);
                match text {
                    Ok(text) => out.push_str(&text),
                    Err(stop) => {
                        self.depth -= 1;
                        return Err(stop);
                    }
                }
            }
            if out.len() > MAX_STRING {
                self.depth -= 1;
                return fatal("a string too long");
            }
        }
        self.depth -= 1;
        self.step(out.len() as u64 / 64 + items.len() as u64 / 8)?;
        Ok(out)
    }

    /// A property name from what was put between brackets.
    fn key(&mut self, index: &Value) -> Result<String, Stop> {
        self.text(index)
    }

    fn field_text(&self, name: &str) -> String {
        self.form.values.get(name).cloned().unwrap_or_default()
    }

    /// A field's value as a reader gives it: a number when it reads as one.
    fn field_value(&self, name: &str) -> Value {
        let text = self.field_text(name);
        let n = string_number(&text);
        if !text.trim().is_empty() && n.is_finite() && number_string(n) == text.trim() {
            Value::Num(n)
        } else {
            Value::Str(text.into())
        }
    }

    fn binary(&mut self, op: &str, left: &Value, right: &Value) -> Result<Value, Stop> {
        Ok(match op {
            "+" => {
                let stringy = |v: &Value| {
                    !matches!(
                        v,
                        Value::Undefined | Value::Null | Value::Bool(_) | Value::Num(_)
                    )
                };
                if stringy(left) || stringy(right) {
                    let mut text = self.text(left)?;
                    text.push_str(&self.text(right)?);
                    self.string(text)?
                } else {
                    Value::Num(self.number(left) + self.number(right))
                }
            }
            "-" => Value::Num(self.number(left) - self.number(right)),
            "*" => Value::Num(self.number(left) * self.number(right)),
            "/" => Value::Num(self.number(left) / self.number(right)),
            "%" => Value::Num(self.number(left) % self.number(right)),
            "===" => Value::Bool(strict_equal(left, right)),
            "!==" => Value::Bool(!strict_equal(left, right)),
            "==" => Value::Bool(self.loose_equal(left, right)?),
            "!=" => Value::Bool(!self.loose_equal(left, right)?),
            "<" | ">" | "<=" | ">=" => {
                if let (Value::Str(a), Value::Str(b)) = (left, right) {
                    Value::Bool(match op {
                        "<" => a < b,
                        ">" => a > b,
                        "<=" => a <= b,
                        _ => a >= b,
                    })
                } else {
                    let (a, b) = (self.number(left), self.number(right));
                    Value::Bool(match op {
                        "<" => a < b,
                        ">" => a > b,
                        "<=" => a <= b,
                        _ => a >= b,
                    })
                }
            }
            _ => return fatal("an operator that is not run"),
        })
    }

    fn loose_equal(&mut self, left: &Value, right: &Value) -> Result<bool, Stop> {
        Ok(match (left, right) {
            (Value::Undefined | Value::Null, Value::Undefined | Value::Null) => true,
            (Value::Undefined | Value::Null, _) | (_, Value::Undefined | Value::Null) => false,
            (Value::Num(_) | Value::Bool(_), Value::Num(_) | Value::Bool(_) | Value::Str(_))
            | (Value::Str(_), Value::Num(_) | Value::Bool(_)) => {
                self.number(left) == self.number(right)
            }
            (Value::Str(a), Value::Str(b)) => a == b,
            (Value::Array(_) | Value::Field(_), Value::Str(_) | Value::Num(_)) => {
                let text = self.text(left)?;
                self.loose_equal(&Value::Str(text.into()), right)?
            }
            (Value::Str(_) | Value::Num(_), Value::Array(_) | Value::Field(_)) => {
                let text = self.text(right)?;
                self.loose_equal(left, &Value::Str(text.into()))?
            }
            _ => strict_equal(left, right),
        })
    }

    fn get(&mut self, object: &Value, name: &str) -> Result<Value, Stop> {
        Ok(match object {
            Value::Undefined | Value::Null => {
                return Err(Stop::Thrown(Value::Str(
                    format!("cannot read {name} of nothing").into(),
                )))
            }
            Value::Object(map) => map.borrow().get(name).cloned().unwrap_or(Value::Undefined),
            Value::Array(items) => {
                if name == "length" {
                    Value::Num(items.borrow().len() as f64)
                } else {
                    match name.parse::<usize>() {
                        Ok(i) => items.borrow().get(i).cloned().unwrap_or(Value::Undefined),
                        Err(_) => Value::Undefined,
                    }
                }
            }
            Value::Str(s) => {
                if name == "length" {
                    Value::Num(s.encode_utf16().count() as f64)
                } else {
                    match name.parse::<usize>() {
                        Ok(i) => s
                            .chars()
                            .nth(i)
                            .map_or(Value::Undefined, |c| Value::Str(c.to_string().into())),
                        Err(_) => Value::Undefined,
                    }
                }
            }
            Value::Field(field) => match name {
                "value" => self.field_value(field),
                "valueAsString" => Value::Str(self.field_text(field).into()),
                "name" => Value::Str(field.clone()),
                _ => Value::Undefined,
            },
            Value::Event => match name {
                "value" => self.event_value.clone(),
                "rc" => Value::Bool(self.event_rc),
                "target" | "source" => Value::Field(self.target.clone()),
                "targetName" => Value::Str(self.target.clone()),
                "willCommit" => Value::Bool(self.choosing.is_none()),
                "change" => Value::Str(self.choosing.as_ref().map_or("", |c| &c.change).into()),
                "changeEx" => {
                    Value::Str(self.choosing.as_ref().map_or("", |c| &c.change_ex).into())
                }
                _ => Value::Undefined,
            },
            // A document's globals are its properties.
            Value::Doc => match self.globals.borrow().vars.get(name) {
                Some(value) => value.clone(),
                None => Value::Undefined,
            },
            Value::Host("Math") => Value::Num(match name {
                "PI" => std::f64::consts::PI,
                "E" => std::f64::consts::E,
                _ => return Ok(Value::Undefined),
            }),
            Value::Host("display") => Value::Num(match name {
                "visible" => 0.0,
                "hidden" => 1.0,
                "noPrint" => 2.0,
                "noView" => 3.0,
                _ => return Ok(Value::Undefined),
            }),
            _ => Value::Undefined,
        })
    }

    fn set(&mut self, object: &Value, name: &str, value: Value) -> Result<(), Stop> {
        match object {
            Value::Object(map) => {
                let mut map = map.borrow_mut();
                if map.len() >= 4096 && !map.contains_key(name) {
                    return fatal("an object too large");
                }
                map.insert(name.to_string(), value);
            }
            Value::Array(items) => {
                let Ok(i) = name.parse::<usize>() else {
                    return Ok(());
                };
                if i >= MAX_ARRAY {
                    return fatal("a list too long");
                }
                self.step(1)?;
                let mut items = items.borrow_mut();
                if i >= items.len() {
                    items.resize(i + 1, Value::Undefined);
                }
                items[i] = value;
            }
            Value::Event => match name {
                "value" => self.event_value = value,
                "rc" => self.event_rc = truthy(&value),
                _ => {}
            },
            Value::Field(field) => {
                // Only a value is kept; how a field looks is the reader's.
                if name == "value" && self.form.values.contains_key(&**field) {
                    let text = match &value {
                        Value::Undefined | Value::Null => String::new(),
                        other => self.text(other)?,
                    };
                    if text.len() > MAX_STRING {
                        return fatal("a string too long");
                    }
                    self.form.values.insert(field.to_string(), text);
                    if !self.form.written.iter().any(|w| **w == **field) {
                        self.form.written.push(field.to_string());
                    }
                }
            }
            Value::Doc => {
                self.globals.borrow_mut().vars.insert(name.into(), value);
            }
            Value::Undefined | Value::Null => {
                return Err(Stop::Thrown(Value::Str(
                    format!("cannot set {name} of nothing").into(),
                )))
            }
            _ => {}
        }
        Ok(())
    }

    fn call(&mut self, function: &Value, args: &[Value]) -> Result<Value, Stop> {
        match function {
            Value::Closure(function, captured) => {
                let scope = self.scope(captured);
                {
                    let mut inner = scope.borrow_mut();
                    for (i, param) in function.params.iter().enumerate() {
                        inner.vars.insert(
                            param.clone(),
                            args.get(i).cloned().unwrap_or(Value::Undefined),
                        );
                    }
                }
                self.depth += 4;
                if self.depth > MAX_EVAL_DEPTH {
                    self.depth -= 4;
                    return fatal("nested too deeply");
                }
                let flow = self.block(&function.body, &scope);
                self.depth -= 4;
                Ok(match flow? {
                    Flow::Return(value) => value,
                    _ => Value::Undefined,
                })
            }
            Value::Native(name) => self.native(name, args),
            _ => Err(Stop::Thrown(Value::Str("that is not a function".into()))),
        }
    }

    fn native(&mut self, name: &str, args: &[Value]) -> Result<Value, Stop> {
        let first = args.first().cloned().unwrap_or(Value::Undefined);
        Ok(match name {
            "Number" => Value::Num(if args.is_empty() {
                0.0
            } else {
                self.number(&first)
            }),
            "String" => {
                if args.is_empty() {
                    Value::Str("".into())
                } else {
                    let text = self.text(&first)?;
                    Value::Str(text.into())
                }
            }
            "Boolean" => Value::Bool(truthy(&first)),
            "isNaN" => Value::Bool(self.number(&first).is_nan()),
            "isFinite" => Value::Bool(self.number(&first).is_finite()),
            "parseFloat" => {
                let text = self.text(&first)?;
                Value::Num(leading_number(text.trim_start(), true))
            }
            "parseInt" => {
                let text = self.text(&first)?;
                let radix = args.get(1).map_or(10.0, |r| self.number(r));
                let t = text.trim_start();
                if radix == 16.0 || t.starts_with("0x") || t.starts_with("0X") {
                    let t = t.trim_start_matches("0x").trim_start_matches("0X");
                    let digits: String = t.chars().take_while(char::is_ascii_hexdigit).collect();
                    Value::Num(u64::from_str_radix(&digits, 16).map_or(f64::NAN, |n| n as f64))
                } else {
                    Value::Num(leading_number(t, false))
                }
            }
            "getField" => {
                let name = self.text(&first)?;
                if self.form.values.contains_key(&name) {
                    Value::Field(name.into())
                } else {
                    Value::Null
                }
            }
            // A field's text as a number: null when it is not one.
            "AFMakeNumber" => match &first {
                Value::Num(n) => Value::Num(*n),
                other => {
                    let text = self.text(other)?;
                    if text.trim().is_empty() {
                        Value::Num(0.0)
                    } else {
                        parse_number(&text).map_or(Value::Null, Value::Num)
                    }
                }
            },
            "AFSimple_Calculate" => {
                let code = self.text(&first)?;
                let Some(op) = SimpleOp::from_code(&code) else {
                    return fatal("a calculation that is not run");
                };
                let names: Vec<Value> = match args.get(1) {
                    Some(Value::Array(items)) => items.borrow().clone(),
                    _ => Vec::new(),
                };
                let mut wanted = Vec::with_capacity(names.len());
                for name in &names {
                    wanted.push(self.text(name)?);
                }
                self.step(self.form.values.len() as u64 / 8 + 1)?;
                let result = super::run::simple(op, &wanted, self.form.values);
                self.event_value = Value::Num(result);
                Value::Undefined
            }
            _ => return fatal(format!("{name} is not run")),
        })
    }

    fn method(&mut self, receiver: &Value, name: &str, args: &[Value]) -> Result<Value, Stop> {
        let first = args.first().cloned().unwrap_or(Value::Undefined);
        // An object's own function, or a document's global one.
        match receiver {
            Value::Object(_) => {
                let function = self.get(receiver, name)?;
                if !matches!(function, Value::Undefined) {
                    return self.call(&function, args);
                }
            }
            Value::Doc => {
                if let Some(function) = self.lookup(name, &self.globals.clone()) {
                    return self.call(&function, args);
                }
                return match name {
                    // Recalculating is what is happening; the rest only concern a reader's window.
                    "calculateNow" | "resetForm" => Ok(Value::Undefined),
                    _ => fatal(format!("{name} is not run")),
                };
            }
            Value::Host("Math") => {
                let a = self.number(&first);
                return Ok(Value::Num(match name {
                    // Halves go up, as JavaScript's do.
                    "round" => (a + 0.5).floor(),
                    "floor" => a.floor(),
                    "ceil" => a.ceil(),
                    "abs" => a.abs(),
                    "sqrt" => a.sqrt(),
                    "trunc" => a.trunc(),
                    "sign" => {
                        if a.is_nan() || a == 0.0 {
                            a
                        } else {
                            a.signum()
                        }
                    }
                    "pow" => a.powf(args.get(1).map_or(f64::NAN, |b| self.number(b))),
                    "min" => args
                        .iter()
                        .map(|v| self.number(v))
                        .fold(f64::INFINITY, |x, y| {
                            if y.is_nan() || x.is_nan() {
                                f64::NAN
                            } else {
                                x.min(y)
                            }
                        }),
                    "max" => args
                        .iter()
                        .map(|v| self.number(v))
                        .fold(f64::NEG_INFINITY, |x, y| {
                            if y.is_nan() || x.is_nan() {
                                f64::NAN
                            } else {
                                x.max(y)
                            }
                        }),
                    _ => return fatal(format!("Math.{name} is not run")),
                }));
            }
            // Messages and logs have nowhere to go; the script carries on.
            Value::Host("app") if matches!(name, "alert" | "beep") => return Ok(Value::Num(1.0)),
            Value::Host("console") => return Ok(Value::Undefined),
            Value::Host(host) => return fatal(format!("{host}.{name} is not run")),
            Value::Null | Value::Undefined => {
                return Err(Stop::Thrown(Value::Str(
                    format!("cannot call {name} of nothing").into(),
                )))
            }
            _ => {}
        }
        if name == "toString" {
            let text = self.text(receiver)?;
            return Ok(Value::Str(text.into()));
        }
        match receiver {
            Value::Num(n) => match name {
                "toFixed" => {
                    let digits = self.number(&first);
                    let digits = if digits.is_nan() { 0.0 } else { digits };
                    if !(0.0..=20.0).contains(&digits) {
                        return fatal("toFixed with too many digits");
                    }
                    Ok(Value::Str(to_fixed(*n, digits as usize).into()))
                }
                "valueOf" => Ok(Value::Num(*n)),
                _ => fatal(format!("{name} is not run")),
            },
            Value::Str(s) => self.string_method(s, name, args),
            Value::Array(items) => self.array_method(items, name, args),
            Value::Regex(pattern) => match name {
                "test" => {
                    let text = self.text(&first)?;
                    self.step(text.len() as u64 / 16 + 1)?;
                    Ok(Value::Bool(pattern.regex.is_match(&text)))
                }
                _ => fatal(format!("{name} is not run")),
            },
            // A field's own methods change how it looks, which is the reader's.
            Value::Field(_) => match name {
                "setFocus" | "setAction" | "setItems" | "clearItems" => Ok(Value::Undefined),
                _ => fatal(format!("{name} is not run")),
            },
            _ => fatal(format!("{name} is not run")),
        }
    }

    fn string_method(&mut self, s: &Rc<str>, name: &str, args: &[Value]) -> Result<Value, Stop> {
        let first = args.first().cloned().unwrap_or(Value::Undefined);
        self.step(s.len() as u64 / 16 + 1)?;
        let chars = || s.chars().collect::<Vec<char>>();
        // An index as substring and slice take it.
        let index = |m: &Self, v: Option<&Value>, default: f64| -> f64 {
            match v {
                None | Some(Value::Undefined) => default,
                Some(v) => {
                    let n = m.number(v);
                    if n.is_nan() {
                        0.0
                    } else {
                        n.trunc()
                    }
                }
            }
        };
        Ok(match name {
            "replace" => {
                let with = match args.get(1) {
                    Some(Value::Closure(..) | Value::Native(_)) => {
                        return fatal("replace with a function is not run")
                    }
                    Some(v) => self.text(v)?,
                    None => "undefined".into(),
                };
                let out = match &first {
                    Value::Regex(pattern) => {
                        let with = replacement(&with);
                        if pattern.global {
                            pattern.regex.replace_all(s, with.as_str()).into_owned()
                        } else {
                            pattern.regex.replace(s, with.as_str()).into_owned()
                        }
                    }
                    other => {
                        let what = self.text(other)?;
                        s.replacen(&what, &with.replace("$$", "$"), 1)
                    }
                };
                self.string(out)?
            }
            "split" => {
                let parts: Vec<Value> = match &first {
                    Value::Undefined => vec![Value::Str(s.clone())],
                    Value::Regex(pattern) => pattern
                        .regex
                        .split(s)
                        .take(MAX_ARRAY)
                        .map(|p| Value::Str(p.into()))
                        .collect(),
                    other => {
                        let separator = self.text(other)?;
                        if separator.is_empty() {
                            s.chars()
                                .take(MAX_ARRAY)
                                .map(|c| Value::Str(c.to_string().into()))
                                .collect()
                        } else {
                            s.split(separator.as_str())
                                .take(MAX_ARRAY)
                                .map(|p| Value::Str(p.into()))
                                .collect()
                        }
                    }
                };
                self.array(parts)?
            }
            "indexOf" | "lastIndexOf" => {
                let what = self.text(&first)?;
                let at = if name == "indexOf" {
                    s.find(&what)
                } else {
                    s.rfind(&what)
                };
                Value::Num(at.map_or(-1.0, |byte| s[..byte].chars().count() as f64))
            }
            "match" => match &first {
                Value::Regex(pattern) => {
                    let found: Vec<Value> = if pattern.global {
                        pattern
                            .regex
                            .find_iter(s)
                            .take(MAX_ARRAY)
                            .map(|m| Value::Str(m.as_str().into()))
                            .collect()
                    } else {
                        match pattern.regex.captures(s) {
                            Some(c) => c
                                .iter()
                                .map(|g| {
                                    g.map_or(Value::Undefined, |g| Value::Str(g.as_str().into()))
                                })
                                .collect(),
                            None => Vec::new(),
                        }
                    };
                    if found.is_empty() {
                        Value::Null
                    } else {
                        self.array(found)?
                    }
                }
                _ => return fatal("match without a pattern is not run"),
            },
            "substring" => {
                let chars = chars();
                let len = chars.len() as f64;
                let a = index(self, args.first(), 0.0).clamp(0.0, len) as usize;
                let b = index(self, args.get(1), len).clamp(0.0, len) as usize;
                let (a, b) = (a.min(b), a.max(b));
                Value::Str(chars[a..b].iter().collect::<String>().into())
            }
            "slice" | "substr" => {
                let chars = chars();
                let len = chars.len() as f64;
                let mut a = index(self, args.first(), 0.0);
                if a < 0.0 {
                    a = (len + a).max(0.0);
                }
                let a = a.min(len);
                let b = if name == "substr" {
                    (a + index(self, args.get(1), len).max(0.0)).min(len)
                } else {
                    let mut b = index(self, args.get(1), len);
                    if b < 0.0 {
                        b = (len + b).max(0.0);
                    }
                    b.min(len)
                };
                if b <= a {
                    Value::Str("".into())
                } else {
                    Value::Str(
                        chars[a as usize..b as usize]
                            .iter()
                            .collect::<String>()
                            .into(),
                    )
                }
            }
            "charAt" => {
                let i = index(self, args.first(), 0.0);
                let c = if i < 0.0 {
                    None
                } else {
                    s.chars().nth(i as usize)
                };
                Value::Str(c.map(String::from).unwrap_or_default().into())
            }
            "charCodeAt" => {
                let i = index(self, args.first(), 0.0);
                let c = if i < 0.0 {
                    None
                } else {
                    s.chars().nth(i as usize)
                };
                Value::Num(c.map_or(f64::NAN, |c| f64::from(c as u32)))
            }
            "toUpperCase" => Value::Str(s.to_uppercase().into()),
            "toLowerCase" => Value::Str(s.to_lowercase().into()),
            "trim" => Value::Str(s.trim().into()),
            "concat" => {
                let mut out = s.to_string();
                for arg in args {
                    out.push_str(&self.text(arg)?);
                }
                self.string(out)?
            }
            "valueOf" => Value::Str(s.clone()),
            _ => return fatal(format!("{name} is not run")),
        })
    }

    fn array_method(
        &mut self,
        items: &Shared<Vec<Value>>,
        name: &str,
        args: &[Value],
    ) -> Result<Value, Stop> {
        let first = args.first().cloned().unwrap_or(Value::Undefined);
        let len = items.borrow().len();
        self.step(len as u64 / 8 + 1)?;
        Ok(match name {
            "push" => {
                if len + args.len() > MAX_ARRAY {
                    return fatal("a list too long");
                }
                items.borrow_mut().extend(args.iter().cloned());
                Value::Num((len + args.len()) as f64)
            }
            "pop" => items.borrow_mut().pop().unwrap_or(Value::Undefined),
            "shift" => {
                if len == 0 {
                    Value::Undefined
                } else {
                    items.borrow_mut().remove(0)
                }
            }
            "join" => {
                let separator = match &first {
                    Value::Undefined => ",".to_string(),
                    other => self.text(other)?,
                };
                let copy: Vec<Value> = items.borrow().clone();
                let text = self.join(&copy, &separator)?;
                Value::Str(text.into())
            }
            "indexOf" => {
                let at = items.borrow().iter().position(|v| strict_equal(v, &first));
                Value::Num(at.map_or(-1.0, |i| i as f64))
            }
            "slice" => {
                let bound = |m: &Self, v: Option<&Value>, default: usize| -> usize {
                    match v {
                        None | Some(Value::Undefined) => default,
                        Some(v) => {
                            let n = m.number(v);
                            let n = if n.is_nan() { 0.0 } else { n.trunc() };
                            if n < 0.0 {
                                (len as f64 + n).max(0.0) as usize
                            } else {
                                (n as usize).min(len)
                            }
                        }
                    }
                };
                let a = bound(self, args.first(), 0);
                let b = bound(self, args.get(1), len);
                let part: Vec<Value> = if a < b {
                    items.borrow()[a..b].to_vec()
                } else {
                    Vec::new()
                };
                self.array(part)?
            }
            "concat" => {
                let mut out: Vec<Value> = items.borrow().clone();
                for arg in args {
                    match arg {
                        Value::Array(more) => out.extend(more.borrow().iter().cloned()),
                        other => out.push(other.clone()),
                    }
                    if out.len() > MAX_ARRAY {
                        return fatal("a list too long");
                    }
                }
                self.array(out)?
            }
            "reverse" => {
                items.borrow_mut().reverse();
                Value::Array(items.clone())
            }
            _ => return fatal(format!("{name} is not run")),
        })
    }
}

enum Callee {
    Value(Value),
    Method(String),
}

/// What a name means when the script never defined it.
fn builtin(name: &str) -> Option<Value> {
    Some(match name {
        "event" => Value::Event,
        "Math" => Value::Host("Math"),
        "app" => Value::Host("app"),
        "console" => Value::Host("console"),
        "display" => Value::Host("display"),
        "NaN" => Value::Num(f64::NAN),
        "Infinity" => Value::Num(f64::INFINITY),
        "Number" => Value::Native("Number"),
        "String" => Value::Native("String"),
        "Boolean" => Value::Native("Boolean"),
        "isNaN" => Value::Native("isNaN"),
        "isFinite" => Value::Native("isFinite"),
        "parseFloat" => Value::Native("parseFloat"),
        "parseInt" => Value::Native("parseInt"),
        "getField" => Value::Native("getField"),
        "AFMakeNumber" => Value::Native("AFMakeNumber"),
        "AFSimple_Calculate" => Value::Native("AFSimple_Calculate"),
        _ => return None,
    })
}

fn truthy(value: &Value) -> bool {
    match value {
        Value::Undefined | Value::Null => false,
        Value::Bool(b) => *b,
        Value::Num(n) => *n != 0.0 && !n.is_nan(),
        Value::Str(s) => !s.is_empty(),
        _ => true,
    }
}

fn strict_equal(left: &Value, right: &Value) -> bool {
    match (left, right) {
        (Value::Undefined, Value::Undefined) | (Value::Null, Value::Null) => true,
        (Value::Bool(a), Value::Bool(b)) => a == b,
        (Value::Num(a), Value::Num(b)) => a == b,
        (Value::Str(a), Value::Str(b)) => a == b,
        (Value::Array(a), Value::Array(b)) => Rc::ptr_eq(a, b),
        (Value::Object(a), Value::Object(b)) => Rc::ptr_eq(a, b),
        (Value::Closure(a, _), Value::Closure(b, _)) => Rc::ptr_eq(a, b),
        (Value::Native(a), Value::Native(b)) => a == b,
        (Value::Field(a), Value::Field(b)) => a == b,
        (Value::Doc, Value::Doc) | (Value::Event, Value::Event) => true,
        (Value::Host(a), Value::Host(b)) => a == b,
        _ => false,
    }
}

/// The number a text starts with, as `parseFloat` (or `parseInt`) reads it.
fn leading_number(text: &str, float: bool) -> f64 {
    let mut end = 0;
    let mut seen_digit = false;
    let mut seen_dot = false;
    let mut seen_exp = false;
    let bytes = text.as_bytes();
    while end < bytes.len() {
        let c = bytes[end];
        match c {
            b'0'..=b'9' => seen_digit = true,
            b'+' | b'-' if end == 0 => {}
            b'.' if float && !seen_dot && !seen_exp => seen_dot = true,
            b'e' | b'E'
                if float
                    && seen_digit
                    && !seen_exp
                    && bytes
                        .get(end + 1)
                        .is_some_and(|d| d.is_ascii_digit() || *d == b'-' || *d == b'+') =>
            {
                seen_exp = true;
                end += 1;
            }
            _ => break,
        }
        end += 1;
    }
    if !seen_digit {
        return f64::NAN;
    }
    text[..end]
        .parse::<f64>()
        .map_or(f64::NAN, |n| if float { n } else { n.trunc() })
}

/// JavaScript's replacement text as the `regex` crate writes it: `$1` and
/// `$&` name groups, `$$` is a dollar sign.
fn replacement(with: &str) -> String {
    let mut out = String::with_capacity(with.len() + 4);
    let mut chars = with.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '$' {
            out.push(c);
            continue;
        }
        match chars.peek().copied() {
            Some('$') => {
                chars.next();
                out.push_str("$$");
            }
            Some('&') => {
                chars.next();
                out.push_str("${0}");
            }
            Some(d) if d.is_ascii_digit() => {
                chars.next();
                out.push_str(&format!("${{{d}}}"));
            }
            _ => out.push_str("$$"),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn form_of(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

    fn value_of(library: &[&str], script: &str, values: &mut BTreeMap<String, String>) -> String {
        let library: Vec<Program> = library.iter().map(|s| compile(s).unwrap()).collect();
        let script = compile(script).unwrap();
        let mut form = Form::new(values);
        run(&library, &script, "t", "", &mut form).unwrap().value
    }

    fn one(script: &str) -> String {
        value_of(&[], script, &mut BTreeMap::new())
    }

    /// The scripts of a real appraisal form: tables and two functions at the
    /// document's level, and a calculation on each field that calls them.
    const LIBRARY: &str = r#"var ZI=[1, 2, 3, 4, 5, 6];var ZW=[30, 20, 20, 10, 10, 10];var ZL=["", "\u0623\u0642\u0644 \u0628\u0643\u062b\u064a\u0631", "\u0623\u0642\u0644", "\u062d\u0642\u0642", "\u062a\u062c\u0627\u0648\u0632", "\u0627\u0633\u062a\u062b\u0646\u0627\u0626\u064a"];function zv(d,i){var f=d.getField('rate_'+i);if(!f)return '';var v=String(f.value);return v.replace(/\s/g,'');}function zc(d){var s=0,t=0,rated=0,na=0,ev=0,n=ZI.length;for(var k=0;k<n;k++){var v=zv(d,ZI[k]);if(v=='NA')na++;else if(v=='EV')ev++;else if(v!=''&&!isNaN(v)){s+=Number(v)*ZW[k]/100;t+=ZW[k]/100;rated++;}}var m=t>0?Math.round(s/t*10000)/10000:null;var b=m===null?null:(m<1.5?1:(m<2.5?2:(m<3.5?3:(m<4.5?4:5))));return {m:m,b:b,na:na,ev:ev,blank:n-rated-na-ev,n:n};}"#;

    #[test]
    fn a_real_forms_ratings_fill_their_labels_scores_and_totals() {
        let mut values = form_of(&[
            ("rate_1", "5"),
            ("rate_2", "4"),
            ("rate_3", "4"),
            ("rate_4", "5"),
            ("rate_5", " 3 "),
            ("rate_6", "4"),
        ]);
        let v = &mut values;
        assert_eq!(
            value_of(
                &[LIBRARY],
                "var v=zv(this,1);event.value=(v==''||isNaN(v))?'':ZL[Number(v)];",
                v
            ),
            "استثنائي"
        );
        assert_eq!(
            value_of(
                &[LIBRARY],
                "var v=zv(this,1);event.value=(v==''||isNaN(v))?'':(Number(v)*30/100).toFixed(2);",
                v
            ),
            "1.50"
        );
        assert_eq!(
            value_of(
                &[LIBRARY],
                "var r=zc(this);event.value=(r.blank>0)?\"\\u2014\":String(r.b);",
                v
            ),
            "4"
        );
        assert_eq!(
            value_of(
                &[LIBRARY],
                "var r=zc(this);event.value=(r.m===null)?'':(Math.floor(r.m*100)/100).toFixed(2);",
                v
            ),
            "4.30"
        );
        assert_eq!(
            value_of(
                &[LIBRARY],
                "var r=zc(this);event.value=(r.m===null)?'':(Math.floor(r.m*200)/10)+'%';",
                v
            ),
            "86%"
        );
        assert_eq!(
            value_of(
                &[LIBRARY],
                "var r=zc(this);event.value=(r.n-r.blank)+\" \\u0645\\u0646 \"+r.n;",
                v
            ),
            "6 من 6"
        );
        // One rating not given yet: the totals say so.
        v.insert("rate_3".into(), String::new());
        assert_eq!(
            value_of(
                &[LIBRARY],
                "var r=zc(this);event.value=(r.blank>0)?\"\\u2014\":String(r.b);",
                v
            ),
            "—"
        );
        assert_eq!(
            value_of(
                &[LIBRARY],
                "var v=zv(this,3);event.value=(v==''||isNaN(v))?'':ZL[Number(v)];",
                v
            ),
            ""
        );
    }

    #[test]
    fn numbers_and_text_behave_as_in_javascript() {
        assert_eq!(one("event.value = 0.1 + 0.2"), "0.30000000000000004");
        assert_eq!(one("event.value = 1/3"), "0.3333333333333333");
        assert_eq!(one("event.value = '5' * '4'"), "20");
        assert_eq!(one("event.value = '5' + 4"), "54");
        assert_eq!(one("event.value = 5 + 4 + 'x'"), "9x");
        assert_eq!(
            one("event.value = (2.5).toFixed(0) + (1.005).toFixed(2) + (0.125).toFixed(2)"),
            "31.000.13"
        );
        assert_eq!(
            one("event.value = (-1.5).toFixed(0) + ' ' + (1e21) + ' ' + 1e-7"),
            "-2 1e+21 1e-7"
        );
        assert_eq!(
            one("event.value = Math.round(2.5) + ',' + Math.round(-2.5) + ',' + Math.max(1, 7, 3)"),
            "3,-2,7"
        );
        assert_eq!(one("event.value = Number('') + ',' + Number(' 12 ') + ',' + Number('1,2') + ',' + Number('inf')"), "0,12,NaN,NaN");
        assert_eq!(
            one("event.value = parseFloat('12.5kg') + parseInt('42px') + parseInt('ff', 16)"),
            "309.5"
        );
        assert_eq!(one("event.value = [1, [2, 3], null] + ''"), "1,2,3,");
        assert_eq!(
            one("event.value = typeof nothing + typeof 1 + typeof 'a' + typeof null"),
            "undefinednumberstringobject"
        );
        assert_eq!(one("event.value = (null == undefined) + ',' + (null === undefined) + ',' + ('1' == 1) + ',' + (0 == '')"), "true,false,true,true");
        assert_eq!(
            one("event.value = 'abc' < 'abd' && 10 > 9 && '10' > 9"),
            "true"
        );
        assert_eq!(one("event.value = 7 % 3 + '' + (-7 % 3)"), "1-1");
    }

    #[test]
    fn strings_lists_and_patterns() {
        assert_eq!(one("event.value = ' a b '.replace(/\\s/g, '')"), "ab");
        assert_eq!(
            one("event.value = '1,234.5'.replace(/[^\\d.]/g, '')"),
            "1234.5"
        );
        assert_eq!(one("event.value = 'a-b-c'.replace('-', '+')"), "a+b-c");
        assert_eq!(
            one("event.value = 'John Smith'.replace(/(\\w+) (\\w+)/, '$2, $1')"),
            "Smith, John"
        );
        assert_eq!(
            one("event.value = 'a,b,c'.split(',').reverse().join('/')"),
            "c/b/a"
        );
        assert_eq!(one("event.value = 'hello'.substring(1, 3) + 'hello'.slice(-2) + 'hello'.substr(1, 2) + 'hello'.charAt(0)"), "elloelh");
        assert_eq!(one("event.value = 'Abc'.toUpperCase() + 'Abc'.toLowerCase() + 'abc'.indexOf('c') + 'abc'.length"), "ABCabc23");
        assert_eq!(
            one("event.value = /^\\d{4}$/.test('2026') + ',' + /^\\d{4}$/.test('٢٠٢٦')"),
            "true,false"
        );
        assert_eq!(one("var a = []; a.push(3); a.push(4, 5); a[5] = 1; event.value = a.length + ':' + a.indexOf(4) + ':' + a.slice(1, 3)"), "6:1:4,5");
        assert_eq!(one("var o = {a: 1, 'b c': 2}; o.d = o.a + o['b c']; var s = ''; for (var k in o) s += k; event.value = s + o.d"), "ab cd3");
    }

    #[test]
    fn statements() {
        assert_eq!(one("var n = 0; for (var i = 0; i < 10; i++) { if (i % 2) continue; if (i > 6) break; n += i } event.value = n"), "12");
        assert_eq!(
            one("var n = 0\nwhile (n < 5) n++\ndo { n += 10 } while (n < 30)\nevent.value = n"),
            "35"
        );
        assert_eq!(one("function f(x) { switch (x) { case 1: return 'one'; case 2: case 3: return 'few'; default: return 'many' } } event.value = f(1) + f(3) + f(9)"), "onefewmany");
        assert_eq!(one("var r; try { r = nothing.at.all } catch (e) { r = 'caught' } finally { r += '!' } event.value = r"), "caught!");
        assert_eq!(
            one("function fact(n) { return n <= 1 ? 1 : n * fact(n - 1) } event.value = fact(10)"),
            "3628800"
        );
        assert_eq!(one("var add = function (a) { return function (b) { return a + b } }; event.value = add(2)(3)"), "5");
        assert_eq!(
            one("var o = { twice: function (x) { return x * 2 } }; event.value = o.twice(21)"),
            "42"
        );
        assert_eq!(
            one("var i = 5, j = i++ + ++i; event.value = i + ',' + j"),
            "7,12"
        );
        assert_eq!(one("event.value = 1; return; event.value = 2"), "1");
    }

    #[test]
    fn fields_are_read_and_written() {
        let mut values = form_of(&[
            ("qty", "3"),
            ("price", "12.50"),
            ("name", "عقد"),
            ("out", ""),
        ]);
        assert_eq!(
            value_of(
                &[],
                "event.value = this.getField('qty').value * getField('price').value",
                &mut values
            ),
            "37.5"
        );
        // A value that reads as a number is one; one written "12.50" stays text.
        assert_eq!(
            value_of(&[], "event.value = typeof getField('qty').value + typeof getField('price').value + getField('name').valueAsString", &mut values),
            "numberstringعقد"
        );
        assert_eq!(
            value_of(
                &[],
                "event.value = getField('missing') === null",
                &mut values
            ),
            "true"
        );
        let library: Vec<Program> = Vec::new();
        let script = compile("this.getField('out').value = 7; getField('missing2') ; event.value = event.target.name").unwrap();
        let mut form = Form::new(&mut values);
        let ran = run(&library, &script, "t", "", &mut form).unwrap();
        assert_eq!(ran.value, "t");
        assert_eq!(form.written, ["out"]);
        assert_eq!(values["out"], "7");
    }

    #[test]
    fn a_validation_can_refuse() {
        let script = compile("if (event.value != '' && Number(event.value) > 5) { app.alert('1 to 5'); event.rc = false }").unwrap();
        let mut values = BTreeMap::new();
        let mut form = Form::new(&mut values);
        assert!(!run(&[], &script, "t", "9", &mut form).unwrap().rc);
        assert!(run(&[], &script, "t", "4", &mut form).unwrap().rc);
    }

    #[test]
    fn builtin_calculations_are_there() {
        let mut values = form_of(&[("a", "1,500"), ("b", "٢٥٠"), ("c", "x")]);
        assert_eq!(
            value_of(
                &[],
                "AFSimple_Calculate('SUM', new Array('a', 'b'))",
                &mut values
            ),
            "1750"
        );
        assert_eq!(
            value_of(&[], "event.value = AFMakeNumber(getField('a').value) + ':' + AFMakeNumber(getField('c').value)", &mut values),
            "1500:null"
        );
    }

    #[test]
    fn what_is_outside_the_subset_is_not_run() {
        for source in [
            "eval('1')",
            "new Function('return 1')()",
            "app.launchURL('http://x')",
            "this.submitForm('http://x')",
            "util.printf('%d', 1)",
            "new Date()",
            "event.value = window.location",
            "require('fs')",
            "this.getField('a').value.constructor.constructor('return 1')()",
            "app.execMenuItem('Quit')",
            "var x = () => 1",
            "import('x')",
            "'a'.replace(/(?=a)/, 'b')",
        ] {
            let mut values = form_of(&[("a", "1")]);
            let ran = compile(source).and_then(|script| {
                let mut form = Form::new(&mut values);
                run(&[], &script, "t", "", &mut form)
            });
            assert!(ran.is_err(), "{source}");
        }
    }

    #[test]
    fn a_script_that_calls_on_what_is_not_there_is_known_before_it_runs() {
        let library =
            [
                compile(
                    "var LABELS = ['a']; function pick(i) { return LABELS[i]; } this.rate = 3;",
                )
                .unwrap(),
            ];
        for (source, known) in [
            ("event.value = pick(0)", true),
            ("event.value = rate * 2", true),
            (
                "var n = Number(event.value); total = n; event.value = Math.round(total)",
                true,
            ),
            ("function f(a) { return a + 1 } event.value = f(1)", true),
            ("try { x() } catch (e) { event.value = e }", false),
            ("event.value = util.printd('yyyy', now)", false),
            ("event.value = AFDate_FormatEx('dd/mm')", false),
            ("event.value = missing(1)", false),
        ] {
            let script = compile(source).unwrap();
            assert_eq!(script.knows_its_names(&library), known, "{source}");
        }
        assert!(!compile("event.value = pick(0)")
            .unwrap()
            .knows_its_names(&[]));
    }

    #[test]
    fn nothing_runs_without_end() {
        for source in [
            "while (true) {}",
            "for (;;) ;",
            "function f() { return f() } f()",
            "var s = 'x'; while (true) s += s",
            "var a = []; while (true) a.push(a)",
            "var a = [1]; while (true) a = a.concat(a)",
            "var o = {}; o.o = o; var f = function () { return f }; while (true) f()",
            "var s = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'; while (true) { /(a+)+b/.test(s + s + s) }",
            "var a = []; a[1] = a; event.value = a + ''",
        ] {
            let script = compile(source).unwrap();
            let mut values = BTreeMap::new();
            let mut form = Form::new(&mut values);
            assert!(run(&[], &script, "t", "", &mut form).is_err(), "{source}");
        }
        // Nesting past the limit is refused when read, not when run.
        let deep = format!("event.value = {}1{}", "(".repeat(5000), ")".repeat(5000));
        assert!(compile(&deep).is_err());
        let long = format!("event.value = 1{}", " + 1".repeat(5000));
        assert!(compile(&long).is_err());
        let wide = "[".repeat(100_000);
        assert!(compile(&wide).is_err());
    }

    #[test]
    fn the_steps_of_one_recalculation_are_shared() {
        let script =
            compile("var n = 0; for (var i = 0; i < 20000; i++) n++; event.value = n").unwrap();
        let mut values = BTreeMap::new();
        let mut form = Form::new(&mut values);
        let mut ran = 0;
        while run(&[], &script, "t", "", &mut form).is_ok() {
            ran += 1;
            assert!(ran < 100);
        }
        assert!(ran >= 1, "one such script fits");
        assert_eq!(form.steps, 0);
    }

    #[test]
    fn line_breaks_end_statements_and_comments_are_skipped() {
        assert_eq!(
            one("// a total\nvar a = 1 /* one */\nvar b = 2\nevent.value = a +\n b"),
            "3"
        );
    }
}
