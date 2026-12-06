//! GraphQL schemas (SDL), compared type by type.
//!
//! The reader is written here: the schema language is small, and what is compared is only its
//! shape — types, fields, arguments, enum values, union members, what implements what. Text that
//! says nothing about that shape (descriptions, comments, directive definitions, the operations a
//! `.graphql` file may also hold) is stepped over.
//!
//! What a client **asks with** (arguments, input fields) breaks when more is demanded; what it
//! **gets back** (fields of objects and interfaces) breaks when less is promised. `String!` where
//! `String` was is safe on the way out and a break on the way in.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

use super::{Change, Level, Notes, Words};

#[derive(Debug, Clone, PartialEq)]
pub(super) enum Token {
    Name(String),
    Punct(char),
    /// A string, a number: something with a value and no structure.
    Scalar,
}

pub(super) fn tokens(text: &str) -> Vec<Token> {
    let chars: Vec<char> = text.chars().collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        if ch.is_whitespace() || ch == ',' || ch == '\u{feff}' {
            i += 1;
        } else if ch == '#' {
            while i < chars.len() && chars[i] != '\n' {
                i += 1;
            }
        } else if ch == '"' {
            if chars[i..].starts_with(&['"', '"', '"']) {
                i += 3;
                while i < chars.len() && !chars[i..].starts_with(&['"', '"', '"']) {
                    // `\"""` is a quote inside a block string.
                    i += if chars[i] == '\\' { 2 } else { 1 };
                }
                i += 3;
            } else {
                i += 1;
                while i < chars.len() && chars[i] != '"' && chars[i] != '\n' {
                    i += if chars[i] == '\\' { 2 } else { 1 };
                }
                i += 1;
            }
            out.push(Token::Scalar);
        } else if ch.is_alphabetic() || ch == '_' {
            let start = i;
            while i < chars.len() && (chars[i].is_alphanumeric() || chars[i] == '_') {
                i += 1;
            }
            out.push(Token::Name(chars[start..i].iter().collect()));
        } else if ch.is_ascii_digit() || (ch == '-' && chars.get(i + 1).is_some_and(char::is_ascii_digit)) {
            i += 1;
            while i < chars.len() && (chars[i].is_ascii_alphanumeric() || matches!(chars[i], '.' | '+' | '-')) {
                i += 1;
            }
            out.push(Token::Scalar);
        } else {
            out.push(Token::Punct(ch));
            i += 1;
        }
    }
    out
}

/// A type as a field or an argument names it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Ty {
    Named(String),
    List(Box<Ty>),
    NonNull(Box<Ty>),
}

impl fmt::Display for Ty {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Ty::Named(name) => f.write_str(name),
            Ty::List(inner) => write!(f, "[{inner}]"),
            Ty::NonNull(inner) => write!(f, "{inner}!"),
        }
    }
}

impl Ty {
    /// Whether everything `self` allows, `other` allows too: the same type, with `!` only added.
    fn within(&self, other: &Ty) -> bool {
        match (self, other) {
            (Ty::NonNull(a), Ty::NonNull(b)) => a.within(b),
            (Ty::NonNull(a), b) => a.within(b),
            (_, Ty::NonNull(_)) => false,
            (Ty::List(a), Ty::List(b)) => a.within(b),
            (Ty::Named(a), Ty::Named(b)) => a == b,
            _ => false,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub(super) struct Input {
    pub(super) ty: Ty,
    default: bool,
}

impl Input {
    /// A caller has to give it.
    pub(super) fn required(&self) -> bool {
        matches!(self.ty, Ty::NonNull(_)) && !self.default
    }
}

#[derive(Debug, Clone, PartialEq)]
pub(super) struct Field {
    pub(super) ty: Ty,
    pub(super) args: BTreeMap<String, Input>,
    deprecated: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Kind {
    Object,
    Interface,
    Input,
    Enum,
    Union,
    Scalar,
}

impl Kind {
    fn word(self) -> &'static str {
        match self {
            Kind::Object => "type",
            Kind::Interface => "interface",
            Kind::Input => "input",
            Kind::Enum => "enum",
            Kind::Union => "union",
            Kind::Scalar => "scalar",
        }
    }
}

#[derive(Debug, Clone)]
pub(super) struct Type {
    pub(super) kind: Kind,
    pub(super) fields: BTreeMap<String, Field>,
    inputs: BTreeMap<String, Input>,
    /// Enum values, and whether each is deprecated.
    pub(super) values: BTreeMap<String, bool>,
    members: BTreeSet<String>,
    implements: BTreeSet<String>,
}

impl Type {
    fn new(kind: Kind) -> Type {
        Type { kind, fields: BTreeMap::new(), inputs: BTreeMap::new(), values: BTreeMap::new(), members: BTreeSet::new(), implements: BTreeSet::new() }
    }
}

struct Reader {
    tokens: Vec<Token>,
    at: usize,
}

impl Reader {
    fn peek(&self) -> Option<&Token> {
        self.tokens.get(self.at)
    }

    fn is(&self, ch: char) -> bool {
        self.peek() == Some(&Token::Punct(ch))
    }

    fn eat(&mut self, ch: char) -> bool {
        let hit = self.is(ch);
        if hit {
            self.at += 1;
        }
        hit
    }

    fn word(&self) -> Option<&str> {
        match self.peek() {
            Some(Token::Name(name)) => Some(name),
            _ => None,
        }
    }

    fn name(&mut self) -> Result<String, String> {
        match self.tokens.get(self.at) {
            Some(Token::Name(name)) => {
                self.at += 1;
                Ok(name.clone())
            }
            other => Err(format!("expected a name, found {other:?} (token {})", self.at)),
        }
    }

    fn expect(&mut self, ch: char) -> Result<(), String> {
        if self.eat(ch) {
            Ok(())
        } else {
            Err(format!("expected «{ch}», found {:?} (token {})", self.peek(), self.at))
        }
    }

    /// Steps over a description, if one is here.
    fn description(&mut self) {
        if self.peek() == Some(&Token::Scalar) {
            self.at += 1;
        }
    }

    /// Steps over what `open` begins, to its matching end.
    fn balanced(&mut self, open: char, close: char) {
        let mut depth = 0usize;
        while let Some(token) = self.peek() {
            if *token == Token::Punct(open) {
                depth += 1;
            } else if *token == Token::Punct(close) {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    self.at += 1;
                    return;
                }
            }
            self.at += 1;
        }
    }

    fn value(&mut self) {
        if self.is('[') {
            self.balanced('[', ']');
        } else if self.is('{') {
            self.balanced('{', '}');
        } else {
            // `$name` is two tokens.
            self.eat('$');
            self.at += 1;
        }
    }

    /// The directives here; whether one of them is `@deprecated`.
    fn directives(&mut self) -> Result<bool, String> {
        let mut deprecated = false;
        while self.eat('@') {
            deprecated |= self.name()? == "deprecated";
            if self.is('(') {
                self.balanced('(', ')');
            }
        }
        Ok(deprecated)
    }

    fn ty(&mut self) -> Result<Ty, String> {
        let inner = if self.eat('[') {
            let inner = self.ty()?;
            self.expect(']')?;
            Ty::List(Box::new(inner))
        } else {
            Ty::Named(self.name()?)
        };
        Ok(if self.eat('!') { Ty::NonNull(Box::new(inner)) } else { inner })
    }

    /// `name: Type = default @directives`, the shape of an argument and of an input field.
    fn input(&mut self) -> Result<(String, Input, bool), String> {
        self.description();
        let name = self.name()?;
        self.expect(':')?;
        let ty = self.ty()?;
        let default = self.eat('=');
        if default {
            self.value();
        }
        let deprecated = self.directives()?;
        Ok((name, Input { ty, default }, deprecated))
    }

    fn field(&mut self) -> Result<(String, Field), String> {
        self.description();
        let name = self.name()?;
        let mut args = BTreeMap::new();
        if self.eat('(') {
            while !self.is(')') && self.peek().is_some() {
                let (arg, input, _) = self.input()?;
                args.insert(arg, input);
            }
            self.expect(')')?;
        }
        self.expect(':')?;
        let ty = self.ty()?;
        let deprecated = self.directives()?;
        Ok((name, Field { ty, args, deprecated }))
    }

    fn definition(&mut self, types: &mut BTreeMap<String, Type>) -> Result<(), String> {
        self.description();
        let Some(mut keyword) = self.word().map(str::to_string) else {
            // An anonymous operation: `{ orders { id } }`.
            if self.is('{') {
                self.balanced('{', '}');
                return Ok(());
            }
            return Err(format!("unexpected {:?} (token {})", self.peek(), self.at));
        };
        self.at += 1;
        if keyword == "extend" {
            keyword = self.name()?;
        }
        let kind = match keyword.as_str() {
            "type" => Kind::Object,
            "interface" => Kind::Interface,
            "input" => Kind::Input,
            "enum" => Kind::Enum,
            "union" => Kind::Union,
            "scalar" => Kind::Scalar,
            "schema" => {
                self.directives()?;
                if self.is('{') {
                    self.balanced('{', '}');
                }
                return Ok(());
            }
            "directive" => {
                self.expect('@')?;
                self.name()?;
                if self.is('(') {
                    self.balanced('(', ')');
                }
                if self.word() == Some("repeatable") {
                    self.at += 1;
                }
                if self.word() == Some("on") {
                    self.at += 1;
                    self.eat('|');
                    self.name()?;
                    while self.eat('|') {
                        self.name()?;
                    }
                }
                return Ok(());
            }
            // Operations and fragments: not part of the schema.
            "query" | "mutation" | "subscription" | "fragment" => {
                while self.peek().is_some() && !self.is('{') {
                    if self.is('(') {
                        self.balanced('(', ')');
                    } else {
                        self.at += 1;
                    }
                }
                self.balanced('{', '}');
                return Ok(());
            }
            other => return Err(format!("unexpected «{other}» (token {})", self.at - 1)),
        };
        let name = self.name()?;
        // An `extend` adds to the type it extends; the two are read as one.
        let entry = types.entry(name).or_insert_with(|| Type::new(kind));
        if matches!(kind, Kind::Object | Kind::Interface) && self.word() == Some("implements") {
            self.at += 1;
            self.eat('&');
            entry.implements.insert(self.name()?);
            while self.eat('&') || matches!(self.peek(), Some(Token::Name(_))) {
                entry.implements.insert(self.name()?);
            }
        }
        self.directives()?;
        match kind {
            Kind::Scalar => {}
            Kind::Union => {
                if self.eat('=') {
                    self.eat('|');
                    entry.members.insert(self.name()?);
                    while self.eat('|') {
                        entry.members.insert(self.name()?);
                    }
                }
            }
            _ if !self.eat('{') => {}
            Kind::Enum => {
                while !self.is('}') && self.peek().is_some() {
                    self.description();
                    let value = self.name()?;
                    let deprecated = self.directives()?;
                    entry.values.insert(value, deprecated);
                }
                self.expect('}')?;
            }
            Kind::Input => {
                while !self.is('}') && self.peek().is_some() {
                    let (field, input, _) = self.input()?;
                    entry.inputs.insert(field, input);
                }
                self.expect('}')?;
            }
            Kind::Object | Kind::Interface => {
                while !self.is('}') && self.peek().is_some() {
                    let (field, def) = self.field()?;
                    entry.fields.insert(field, def);
                }
                self.expect('}')?;
            }
        }
        Ok(())
    }
}

pub(super) fn parse(text: &str, which: &str) -> Result<BTreeMap<String, Type>, String> {
    let mut reader = Reader { tokens: tokens(text), at: 0 };
    let mut types = BTreeMap::new();
    while reader.peek().is_some() {
        reader.definition(&mut types).map_err(|error| format!("{which}: {error}"))?;
    }
    Ok(types)
}

fn joined(names: impl IntoIterator<Item = String>) -> String {
    names.into_iter().collect::<Vec<_>>().join(", ")
}

/// An argument or an input field, old against new.
fn input(notes: &mut Notes, rule_type: &'static str, rule_required: &'static str, at: &str, old: &Input, new: &Input) {
    if old.ty != new.ty {
        // Asking for less than before (`Int!` → `Int`) leaves every old call valid.
        let relaxed = old.ty.within(&new.ty);
        notes.add(if relaxed { Level::Safe } else { Level::Breaking }, rule_type, at, format!("el tipo cambió: {} → {}", old.ty, new.ty), format!("type changed: {} → {}", old.ty, new.ty));
    } else if !old.required() && new.required() {
        notes.add(Level::Breaking, rule_required, at, "perdió su valor por defecto: ahora es obligatorio", "lost its default value: it is now required");
    }
}

pub fn diff(old: &str, new: &str, words: Words) -> Result<Vec<Change>, String> {
    let was = parse(old, words.say("versión anterior", "earlier version").as_str())?;
    let now = parse(new, words.say("versión nueva", "new version").as_str())?;
    if was.is_empty() && now.is_empty() {
        return Err(words.say("El archivo no define tipos: parece un documento de consultas, no un esquema.", "The file defines no types: it looks like a document of queries, not a schema."));
    }
    let mut notes = Notes::new(words);

    for (name, old_type) in &was {
        let Some(new_type) = now.get(name) else {
            notes.add(Level::Breaking, "type.removed", name, format!("el {} se eliminó", old_type.kind.word()), format!("the {} was removed", old_type.kind.word()));
            continue;
        };
        if old_type.kind != new_type.kind {
            notes.add(Level::Breaking, "type.kind", name, format!("pasó de {} a {}", old_type.kind.word(), new_type.kind.word()), format!("went from {} to {}", old_type.kind.word(), new_type.kind.word()));
            continue;
        }

        // ---- What a client gets back
        for (field, old_field) in &old_type.fields {
            let at = format!("{name}.{field}");
            let Some(new_field) = new_type.fields.get(field) else {
                notes.add(Level::Breaking, "field.removed", &at, "el campo se eliminó", "the field was removed");
                continue;
            };
            if old_field.ty != new_field.ty {
                // Promising more than before (`Int` → `Int!`) surprises nobody.
                let stricter = new_field.ty.within(&old_field.ty);
                notes.add(if stricter { Level::Safe } else { Level::Breaking }, "field.type", &at, format!("el tipo cambió: {} → {}", old_field.ty, new_field.ty), format!("type changed: {} → {}", old_field.ty, new_field.ty));
            }
            if !old_field.deprecated && new_field.deprecated {
                notes.add(Level::Info, "field.deprecated", &at, "marcado como obsoleto", "marked as deprecated");
            }
            for (arg, old_arg) in &old_field.args {
                let at = format!("{name}.{field}({arg}:)");
                match new_field.args.get(arg) {
                    None => notes.add(Level::Breaking, "argument.removed", &at, "el argumento se eliminó", "the argument was removed"),
                    Some(new_arg) => input(&mut notes, "argument.type", "argument.required", &at, old_arg, new_arg),
                }
            }
            for (arg, new_arg) in new_field.args.iter().filter(|(arg, _)| !old_field.args.contains_key(*arg)) {
                let at = format!("{name}.{field}({arg}:)");
                if new_arg.required() {
                    notes.add(Level::Breaking, "argument.added", &at, format!("argumento nuevo y obligatorio ({})", new_arg.ty), format!("new required argument ({})", new_arg.ty));
                } else {
                    notes.add(Level::Safe, "argument.added", &at, "argumento nuevo", "new argument");
                }
            }
        }
        for field in new_type.fields.keys().filter(|field| !old_type.fields.contains_key(*field)) {
            notes.add(Level::Safe, "field.added", format!("{name}.{field}"), "campo nuevo", "new field");
        }
        let gone: Vec<String> = old_type.implements.difference(&new_type.implements).cloned().collect();
        if !gone.is_empty() {
            notes.add(Level::Breaking, "implements.removed", name, format!("ya no implementa {}", joined(gone.clone())), format!("no longer implements {}", joined(gone)));
        }

        // ---- What a client asks with
        for (field, old_input) in &old_type.inputs {
            let at = format!("{name}.{field}");
            match new_type.inputs.get(field) {
                None => notes.add(Level::Breaking, "input.removed", &at, "el campo de entrada se eliminó", "the input field was removed"),
                Some(new_input) => input(&mut notes, "input.type", "input.required", &at, old_input, new_input),
            }
        }
        for (field, new_input) in new_type.inputs.iter().filter(|(field, _)| !old_type.inputs.contains_key(*field)) {
            let at = format!("{name}.{field}");
            if new_input.required() {
                notes.add(Level::Breaking, "input.added", &at, format!("campo de entrada nuevo y obligatorio ({})", new_input.ty), format!("new required input field ({})", new_input.ty));
            } else {
                notes.add(Level::Safe, "input.added", &at, "campo de entrada nuevo", "new input field");
            }
        }

        // ---- Enums and unions
        for (value, was_deprecated) in &old_type.values {
            let at = format!("{name}.{value}");
            match new_type.values.get(value) {
                None => notes.add(Level::Breaking, "enum.removed", &at, "el valor se eliminó", "the value was removed"),
                Some(true) if !was_deprecated => notes.add(Level::Info, "enum.deprecated", &at, "marcado como obsoleto", "marked as deprecated"),
                _ => {}
            }
        }
        for value in new_type.values.keys().filter(|value| !old_type.values.contains_key(*value)) {
            notes.add(Level::Info, "enum.added", format!("{name}.{value}"), "valor nuevo: un cliente que no lo conoce puede recibirlo", "new value: a client that does not know it can receive it");
        }
        for member in old_type.members.difference(&new_type.members) {
            notes.add(Level::Breaking, "union.removed", name, format!("{member} ya no es parte de la unión"), format!("{member} is no longer part of the union"));
        }
        for member in new_type.members.difference(&old_type.members) {
            notes.add(Level::Info, "union.added", name, format!("{member} se sumó a la unión: un cliente que no lo conoce puede recibirlo"), format!("{member} joined the union: a client that does not know it can receive it"));
        }
    }
    for (name, new_type) in now.iter().filter(|(name, _)| !was.contains_key(*name)) {
        notes.add(Level::Safe, "type.added", name, format!("{} nuevo", new_type.kind.word()), format!("new {}", new_type.kind.word()));
    }
    Ok(notes.done())
}

#[cfg(test)]
mod tests {
    use super::*;

    const BASE: &str = r#"
"""
The store's schema. A "quoted" word and a { brace } in a description are not the schema.
"""
schema { query: Query }

directive @auth(role: String = "user") repeatable on FIELD_DEFINITION | OBJECT

scalar DateTime

interface Node { id: ID! }

type Order implements Node & Timestamped @key(fields: "id") {
  id: ID!
  "What it adds up to."
  total: Float
  status: Status!
  lines(first: Int = 10, after: String): [Line!]!
  placed: DateTime
}

interface Timestamped { placed: DateTime }

type Line { sku: String!, qty: Int! }

enum Status { OPEN PAID CANCELLED }

union Result = Order | Line

input OrderFilter {
  status: Status
  min: Float = 0
}

type Query {
  order(id: ID!): Order
  orders(filter: OrderFilter, limit: Int! = 20): [Order!]! @auth(role: "admin")
  search(text: String!): [Result!]!
}

# A comment with a type Ghost { a: Int } in it.
extend type Query { ping: Boolean }
"#;

    fn changed(new: &str) -> Vec<Change> {
        diff(BASE, new, Words::EN).unwrap()
    }

    fn find<'a>(changes: &'a [Change], rule: &str, at: &str) -> &'a Change {
        changes.iter().find(|c| c.rule == rule && c.at == at).unwrap_or_else(|| panic!("no {rule} at «{at}» in {:#?}", changes.iter().map(|c| format!("{:?} {} @ {}", c.level, c.rule, c.at)).collect::<Vec<_>>()))
    }

    #[test]
    fn the_same_schema_twice_says_nothing_and_an_extension_is_part_of_its_type() {
        assert_eq!(changed(BASE), vec![]);
        // `extend type Query { ping }` written inside `Query` is the same schema.
        let folded = BASE.replace("extend type Query { ping: Boolean }", "").replace("  search(text: String!): [Result!]!", "  search(text: String!): [Result!]!\n  ping: Boolean");
        assert_eq!(changed(&folded), vec![]);
        // Operations in the same file are stepped over.
        let with_query = format!("{BASE}\nquery Orders($n: Int = 3) {{ orders(limit: $n) {{ id }} }}\nfragment F on Order {{ id }}\n{{ ping }}");
        assert_eq!(changed(&with_query), vec![]);
    }

    #[test]
    fn what_comes_back_breaks_when_less_is_promised() {
        let new = BASE
            .replace("  total: Float\n", "  total: Float!\n")
            .replace("  status: Status!\n", "  status: Status\n")
            .replace("  placed: DateTime\n}\n\ninterface Timestamped", "}\n\ninterface Timestamped")
            .replace("type Order implements Node & Timestamped", "type Order implements Node")
            .replace("lines(first: Int = 10, after: String): [Line!]!", "lines(first: Int = 10, after: String): [Line]! @deprecated(reason: \"use items\")")
            .replace("type Line { sku: String!, qty: Int! }", "type Line { sku: String!, qty: Int!, note: String }");
        let changes = changed(&new);
        assert_eq!(find(&changes, "field.type", "Order.total").level, Level::Safe);
        assert_eq!(find(&changes, "field.type", "Order.status").message, "type changed: Status! → Status");
        assert_eq!(find(&changes, "field.type", "Order.status").level, Level::Breaking);
        assert_eq!(find(&changes, "field.type", "Order.lines").level, Level::Breaking);
        assert_eq!(find(&changes, "field.deprecated", "Order.lines").level, Level::Info);
        assert_eq!(find(&changes, "field.removed", "Order.placed").level, Level::Breaking);
        assert_eq!(find(&changes, "implements.removed", "Order").message, "no longer implements Timestamped");
        assert_eq!(find(&changes, "field.added", "Line.note").level, Level::Safe);
        assert!(changes.windows(2).all(|pair| pair[0].level <= pair[1].level));
    }

    #[test]
    fn what_is_asked_with_breaks_when_more_is_demanded() {
        let new = BASE
            .replace("order(id: ID!): Order", "order(id: ID!, tenant: String!, fresh: Boolean): Order")
            .replace("orders(filter: OrderFilter, limit: Int! = 20)", "orders(filter: OrderFilter!, limit: Int!)")
            .replace("search(text: String!)", "search(text: String)")
            .replace("lines(first: Int = 10, after: String)", "lines(first: Int = 10)")
            .replace("  min: Float = 0\n", "  min: Int = 0\n  channel: String!\n  max: Float\n");
        let changes = changed(&new);
        assert_eq!(find(&changes, "argument.added", "Query.order(tenant:)").level, Level::Breaking);
        assert_eq!(find(&changes, "argument.added", "Query.order(fresh:)").level, Level::Safe);
        assert_eq!(find(&changes, "argument.type", "Query.orders(filter:)").level, Level::Breaking);
        assert_eq!(find(&changes, "argument.required", "Query.orders(limit:)").level, Level::Breaking);
        // Asking for less is safe.
        assert_eq!(find(&changes, "argument.type", "Query.search(text:)").level, Level::Safe);
        assert_eq!(find(&changes, "argument.removed", "Order.lines(after:)").level, Level::Breaking);
        assert_eq!(find(&changes, "input.type", "OrderFilter.min").level, Level::Breaking);
        assert_eq!(find(&changes, "input.added", "OrderFilter.channel").level, Level::Breaking);
        assert_eq!(find(&changes, "input.added", "OrderFilter.max").level, Level::Safe);
    }

    #[test]
    fn types_values_and_members_that_come_and_go() {
        let new = BASE
            .replace("enum Status { OPEN PAID CANCELLED }", "enum Status { OPEN PAID @deprecated REFUNDED }")
            .replace("union Result = Order | Line", "union Result = | Order | Query")
            .replace("scalar DateTime", "scalar DateTime\nscalar Money")
            .replace("type Line { sku: String!, qty: Int! }", "input Line { sku: String!, qty: Int! }")
            .replace("interface Node { id: ID! }", "");
        let changes = diff(BASE, &new, Words::ES).unwrap();
        assert_eq!(find(&changes, "enum.removed", "Status.CANCELLED").message, "el valor se eliminó");
        assert_eq!(find(&changes, "enum.added", "Status.REFUNDED").level, Level::Info);
        assert_eq!(find(&changes, "enum.deprecated", "Status.PAID").level, Level::Info);
        assert_eq!(find(&changes, "union.removed", "Result").message, "Line ya no es parte de la unión");
        assert_eq!(find(&changes, "union.added", "Result").level, Level::Info);
        assert_eq!(find(&changes, "type.added", "Money").message, "scalar nuevo");
        assert_eq!(find(&changes, "type.kind", "Line").message, "pasó de type a input");
        assert_eq!(find(&changes, "type.removed", "Node").level, Level::Breaking);
    }

    #[test]
    fn a_file_of_queries_is_not_a_schema_and_a_broken_one_says_which_side() {
        let queries = "query A { orders { id } }";
        assert!(diff(queries, queries, Words::EN).unwrap_err().contains("no types"));
        let error = diff(BASE, "type Order { id: }", Words::EN).unwrap_err();
        assert!(error.starts_with("new version"), "{error}");
    }
}
