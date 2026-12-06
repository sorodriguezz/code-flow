//! Requests against a GraphQL schema.
//!
//! A GraphQL request is a document of operations; the one it runs is walked down its selection
//! with the schema beside it: each field is looked up on the type it is selected on, its
//! arguments against the field's, and an enum value written in the document against the enum.
//! «Operation» here is a field of `Query`, `Mutation` or `Subscription` — what a GraphQL API
//! offers — so coverage is how many of those some request asks for.
//!
//! What is left alone: the variables' values (their JSON is not read against the input types),
//! and a schema that renames its root types (`schema { query: Root }`): the usual names are
//! assumed.

use std::collections::{BTreeMap, BTreeSet};

use super::super::graphql::{self as spec, Kind, Token, Ty, Type};
use super::super::Words;
use super::{Problem, Sent, State, Usage, Verdict};

/// How deep a selection is followed: fragments that spread each other end here.
const DEPTH: usize = 24;

#[derive(Debug)]
enum Node {
    Field {
        name: String,
        /// Each argument, and the bare name it is given when it is given one (`status: PAID`).
        args: Vec<(String, Option<String>)>,
        body: Vec<Node>,
    },
    /// `... on Order { … }`, or `... { … }` on the type at hand.
    Inline { on: Option<String>, body: Vec<Node> },
    /// `...OrderParts`.
    Spread(String),
}

#[derive(Debug)]
struct Operation {
    /// `query`, `mutation`, `subscription`.
    kind: String,
    name: Option<String>,
    body: Vec<Node>,
}

#[derive(Debug, Default)]
struct Document {
    operations: Vec<Operation>,
    /// By name: the type a fragment is on, and what it selects.
    fragments: BTreeMap<String, (String, Vec<Node>)>,
}

struct Cursor {
    tokens: Vec<Token>,
    at: usize,
}

impl Cursor {
    fn is(&self, ch: char) -> bool {
        self.tokens.get(self.at) == Some(&Token::Punct(ch))
    }

    fn eat(&mut self, ch: char) -> bool {
        let hit = self.is(ch);
        if hit {
            self.at += 1;
        }
        hit
    }

    fn word(&self) -> Option<&str> {
        match self.tokens.get(self.at) {
            Some(Token::Name(name)) => Some(name),
            _ => None,
        }
    }

    fn name(&mut self) -> Result<String, String> {
        let name = self.word().map(str::to_string).ok_or_else(|| format!("expected a name at token {}", self.at))?;
        self.at += 1;
        Ok(name)
    }

    fn expect(&mut self, ch: char) -> Result<(), String> {
        if self.eat(ch) {
            Ok(())
        } else {
            Err(format!("expected «{ch}» at token {}", self.at))
        }
    }

    /// Steps over what `open` begins, to its matching end.
    fn balanced(&mut self, open: char, close: char) {
        let mut depth = 0usize;
        while let Some(token) = self.tokens.get(self.at) {
            self.at += 1;
            if *token == Token::Punct(open) {
                depth += 1;
            } else if *token == Token::Punct(close) {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    return;
                }
            }
        }
    }

    fn directives(&mut self) -> Result<(), String> {
        while self.eat('@') {
            self.name()?;
            if self.is('(') {
                self.balanced('(', ')');
            }
        }
        Ok(())
    }

    /// A value; the name it is, when it is a bare one.
    fn value(&mut self) -> Option<String> {
        if self.eat('$') {
            self.at += 1;
            None
        } else if self.is('[') {
            self.balanced('[', ']');
            None
        } else if self.is('{') {
            self.balanced('{', '}');
            None
        } else {
            let name = self.word().map(str::to_string);
            self.at += 1;
            name
        }
    }

    fn selection(&mut self) -> Result<Vec<Node>, String> {
        self.expect('{')?;
        let mut out = Vec::new();
        while !self.is('}') {
            if self.at >= self.tokens.len() {
                return Err("the selection never closes".to_string());
            }
            if self.is('.') {
                while self.eat('.') {}
                if self.word() == Some("on") {
                    self.at += 1;
                    let on = self.name()?;
                    self.directives()?;
                    out.push(Node::Inline { on: Some(on), body: self.selection()? });
                } else if self.is('{') || self.is('@') {
                    self.directives()?;
                    out.push(Node::Inline { on: None, body: self.selection()? });
                } else {
                    out.push(Node::Spread(self.name()?));
                    self.directives()?;
                }
                continue;
            }
            let mut name = self.name()?;
            // `alias: field`.
            if self.eat(':') {
                name = self.name()?;
            }
            let mut args = Vec::new();
            if self.eat('(') {
                while !self.is(')') {
                    let arg = self.name()?;
                    self.expect(':')?;
                    args.push((arg, self.value()));
                }
                self.expect(')')?;
            }
            self.directives()?;
            let body = if self.is('{') { self.selection()? } else { Vec::new() };
            out.push(Node::Field { name, args, body });
        }
        self.expect('}')?;
        Ok(out)
    }
}

fn document(text: &str) -> Result<Document, String> {
    let mut cursor = Cursor { tokens: spec::tokens(text), at: 0 };
    let mut out = Document::default();
    while cursor.at < cursor.tokens.len() {
        if cursor.is('{') {
            out.operations.push(Operation { kind: "query".to_string(), name: None, body: cursor.selection()? });
            continue;
        }
        let keyword = cursor.name()?;
        match keyword.as_str() {
            "query" | "mutation" | "subscription" => {
                let name = cursor.word().map(str::to_string);
                if name.is_some() {
                    cursor.at += 1;
                }
                if cursor.is('(') {
                    cursor.balanced('(', ')');
                }
                cursor.directives()?;
                out.operations.push(Operation { kind: keyword, name, body: cursor.selection()? });
            }
            "fragment" => {
                let name = cursor.name()?;
                if cursor.name()? != "on" {
                    return Err(format!("fragment {name} does not say what it is on"));
                }
                let on = cursor.name()?;
                cursor.directives()?;
                out.fragments.insert(name, (on, cursor.selection()?));
            }
            other => return Err(format!("«{other}» does not start an operation")),
        }
    }
    Ok(out)
}

/// The name under the lists and the `!`.
fn named(ty: &Ty) -> &str {
    match ty {
        Ty::Named(name) => name,
        Ty::List(inner) | Ty::NonNull(inner) => named(inner),
    }
}

struct Walk<'a> {
    types: &'a BTreeMap<String, Type>,
    document: &'a Document,
    words: Words,
    problems: Vec<Problem>,
    touches: Vec<String>,
    /// The root fields asked for, as the contract knows them (`Query.orders`).
    asked: Vec<String>,
    /// The root fields asked for that the contract does not have.
    strange: usize,
}

impl Walk<'_> {
    fn say(&mut self, rule: &'static str, at: String, es: impl Into<String>, en: impl Into<String>) {
        self.problems.push(Problem { rule, at, message: self.words.say(es, en) });
    }

    fn nodes(&mut self, on: &str, nodes: &[Node], depth: usize, root: bool) {
        if depth > DEPTH {
            return;
        }
        for node in nodes {
            match node {
                Node::Inline { on: other, body } => self.narrowed(other.as_deref().unwrap_or(on), body, depth),
                Node::Spread(name) => match self.document.fragments.get(name) {
                    Some((other, body)) => self.narrowed(other, body, depth),
                    None => self.say("fragment.unknown", name.clone(), "el documento no define este fragmento", "the document does not define this fragment"),
                },
                // `__typename`, `__schema`: every schema has them.
                Node::Field { name, .. } if name.starts_with("__") => {}
                Node::Field { name, args, body } => {
                    let at = format!("{on}.{name}");
                    let Some(field) = self.types.get(on).and_then(|ty| ty.fields.get(name)) else {
                        if root {
                            self.strange += 1;
                        }
                        self.say("field.unknown", at, "el contrato no tiene este campo", "the contract does not have this field");
                        continue;
                    };
                    self.touches.extend([on.to_string(), at.clone()]);
                    if root {
                        self.asked.push(at.clone());
                    }
                    for (arg, given) in args {
                        let here = format!("{at}({arg}:)");
                        let Some(input) = field.args.get(arg) else {
                            self.say("argument.unknown", here, "el contrato no tiene este argumento", "the contract does not have this argument");
                            continue;
                        };
                        self.touches.push(here);
                        let of = named(&input.ty);
                        let Some(value) = given.as_deref().filter(|value| !matches!(*value, "true" | "false" | "null")) else { continue };
                        if let Some(choices) = self.types.get(of).filter(|ty| ty.kind == Kind::Enum) {
                            let place = format!("{of}.{value}");
                            if choices.values.contains_key(value) {
                                self.touches.push(place);
                            } else {
                                self.say("enum.value", place, format!("no es un valor de {of}"), format!("is not a value of {of}"));
                            }
                        }
                    }
                    for (arg, input) in &field.args {
                        if input.required() && !args.iter().any(|(given, _)| given == arg) {
                            self.say("argument.missing", format!("{at}({arg}:)"), format!("falta: el contrato lo exige ({})", input.ty), format!("missing: the contract requires it ({})", input.ty));
                        }
                    }
                    if !body.is_empty() {
                        self.nodes(named(&field.ty), body, depth + 1, false);
                    }
                }
            }
        }
    }

    /// A selection on another type than the one at hand.
    fn narrowed(&mut self, on: &str, body: &[Node], depth: usize) {
        if self.types.contains_key(on) {
            self.nodes(on, body, depth + 1, false);
        } else {
            self.say("type.unknown", on.to_string(), "el contrato no tiene este tipo", "the contract does not have this type");
        }
    }
}

pub(super) fn usage(contract: &str, requests: &[Sent], words: Words) -> Result<Usage, String> {
    let types = spec::parse(contract, words.say("contrato", "contract").as_str())?;
    let roots = [("query", "Query"), ("mutation", "Mutation"), ("subscription", "Subscription")];
    let mut offered: Vec<String> = Vec::new();
    for (_, name) in roots {
        if let Some(root) = types.get(name) {
            offered.extend(root.fields.keys().map(|field| format!("{name}.{field}")));
        }
    }
    if offered.is_empty() {
        return Err(words.say("El contrato no define Query, Mutation ni Subscription.", "The contract defines no Query, Mutation or Subscription."));
    }

    let mut exercised = BTreeSet::new();
    let mut verdicts = Vec::new();
    for sent in requests {
        let skipped = |rule: &'static str, message: String| Verdict::skipped(sent, sent.method.to_uppercase(), rule, message);
        if let Some(error) = &sent.error {
            verdicts.push(skipped("request.unresolved", error.clone()));
            continue;
        }
        let Some(asked) = sent.graphql.as_ref().filter(|asked| !asked.query.trim().is_empty()) else {
            verdicts.push(skipped("request.protocol", words.say("no es una solicitud GraphQL", "not a GraphQL request")));
            continue;
        };
        let document = match document(&asked.query) {
            Ok(document) => document,
            Err(error) => {
                verdicts.push(skipped("request.unresolved", words.say(format!("la consulta no se pudo leer: {error}"), format!("the query could not be read: {error}"))));
                continue;
            }
        };
        let wanted = asked.operation_name.trim();
        let operation = if wanted.is_empty() { document.operations.first() } else { document.operations.iter().find(|operation| operation.name.as_deref() == Some(wanted)) };
        let Some(operation) = operation else {
            verdicts.push(skipped("request.unresolved", words.say("el documento no tiene la operación que se pide", "the document does not have the operation asked for")));
            continue;
        };
        let root = roots.iter().find(|(kind, _)| *kind == operation.kind).map_or("Query", |(_, name)| name);
        let first = operation.body.iter().find_map(|node| match node {
            Node::Field { name, .. } => Some(name.as_str()),
            _ => None,
        });
        let verdict = Verdict::new(sent, format!("{} {}", operation.kind, operation.name.as_deref().or(first).unwrap_or("")).trim().to_string());
        if !types.contains_key(root) {
            verdicts.push(verdict.undescribed(false, "operation.unknown", words.say(format!("el contrato no define {root}"), format!("the contract defines no {root}"))));
            continue;
        }
        let mut walk = Walk { types: &types, document: &document, words, problems: Vec::new(), touches: Vec::new(), asked: Vec::new(), strange: 0 };
        walk.nodes(root, &operation.body, 0, true);
        let mut verdict = verdict;
        verdict.problems = walk.problems;
        verdict.touches = walk.touches;
        if walk.asked.is_empty() && walk.strange > 0 {
            // Nothing it asks for is in the contract: not an operation of this API at all.
            verdict.state = State::Undescribed;
            verdict.near = true;
        } else {
            exercised.extend(walk.asked.iter().cloned());
            verdict.operation = Some(walk.asked.join(", "));
        }
        verdicts.push(verdict.settled());
    }

    let unused = offered.iter().filter(|label| !exercised.contains(*label)).cloned().collect();
    Ok(Usage { operations: offered.len(), exercised: exercised.len(), unused, requests: verdicts })
}

#[cfg(test)]
mod tests {
    use super::super::tests::{http, of, rules};
    use super::super::{affected, SentGraphql};
    use super::*;
    use crate::api::contract::Format;

    const SCHEMA: &str = r#"
schema { query: Query mutation: Mutation }
interface Node { id: ID! }
type Order implements Node { id: ID! total: Float status: Status! lines(first: Int = 10): [Line!]! customer: Customer }
type Line { sku: String! qty: Int! }
type Customer implements Node { id: ID! name: String orders(status: Status): [Order!]! }
enum Status { OPEN PAID CANCELLED }
union SearchResult = Order | Customer
input NewOrder { customer: ID! }
type Query {
  orders(status: Status, first: Int): [Order!]!
  order(id: ID!): Order
  customer(id: ID!): Customer
  search(text: String!): [SearchResult!]!
}
type Mutation { createOrder(input: NewOrder!): Order! cancelOrder(id: ID!, reason: String): Order }
"#;

    fn gql(name: &str, query: &str) -> Sent {
        let mut sent = http(name, "POST", "https://shop.example.com/graphql");
        sent.protocol = "graphql".into();
        sent.graphql = Some(SentGraphql { query: query.into(), operation_name: String::new() });
        sent
    }

    #[test]
    fn a_selection_is_walked_with_the_schema_beside_it() {
        let usage = usage(
            SCHEMA,
            &[
                gql("orders", "query Orders($first: Int) { paid: orders(status: PAID, first: $first) { id total ...Parts __typename } }\nfragment Parts on Order { lines(first: 5) { sku qty } customer { name } }"),
                gql("search", "{ search(text: \"acme\") { ... on Order { total } ... on Customer { name orders { id } } } }"),
                gql("create", "mutation ($input: NewOrder!) { createOrder(input: $input) { id } }"),
                gql("wrong", "query { orders(status: SHIPPED, page: 2) { id weight } order { id } }"),
                gql("gone", "query { invoices { id } }"),
                http("rest", "GET", "https://shop.example.com/orders"),
                gql("broken", "query { orders { id "),
            ],
            Words::EN,
        )
        .unwrap();
        let orders = of(&usage, "orders");
        assert_eq!((orders.state, orders.sent.as_str(), orders.operation.as_deref()), (State::Satisfied, "query Orders", Some("Query.orders")));
        for touch in ["Query.orders", "Query.orders(status:)", "Status.PAID", "Order.total", "Order.lines", "Line.sku", "Customer.name", "Order"] {
            assert!(orders.touches.iter().any(|t| t == touch), "{touch} in {:?}", orders.touches);
        }
        assert_eq!((of(&usage, "search").state, of(&usage, "search").sent.as_str()), (State::Satisfied, "query search"));
        assert_eq!(of(&usage, "create").operation.as_deref(), Some("Mutation.createOrder"));
        assert_eq!(
            rules(of(&usage, "wrong")),
            vec![("field.unknown", "Order.weight"), ("argument.missing", "Query.order(id:)"), ("argument.unknown", "Query.orders(page:)"), ("enum.value", "Status.SHIPPED")]
        );
        assert_eq!(of(&usage, "wrong").state, State::Unsatisfied);
        let gone = of(&usage, "gone");
        assert_eq!((gone.state, gone.near, gone.problems[0].rule), (State::Undescribed, true, "field.unknown"));
        assert_eq!(usage.requests.iter().filter(|verdict| verdict.state == State::Skipped).map(|verdict| verdict.name.as_str()).collect::<Vec<_>>(), vec!["rest", "broken"]);
        assert_eq!((usage.operations, usage.exercised), (6, 4));
        assert_eq!(usage.unused, vec!["Query.customer".to_string(), "Mutation.cancelOrder".to_string()]);
    }

    #[test]
    fn the_operation_that_runs_is_the_one_named() {
        let mut sent = gql("two", "query A { orders { id } } query B { customer(id: 1) { name } }");
        sent.graphql.as_mut().unwrap().operation_name = "B".into();
        let usage = usage(SCHEMA, &[sent.clone()], Words::EN).unwrap();
        assert_eq!(usage.requests[0].operation.as_deref(), Some("Query.customer"));
        sent.graphql.as_mut().unwrap().operation_name = "C".into();
        assert_eq!(super::usage(SCHEMA, &[sent], Words::EN).unwrap().requests[0].state, State::Skipped);
        assert!(super::usage("type Order { id: ID }", &[], Words::ES).unwrap_err().starts_with("El contrato no define"));
    }

    #[test]
    fn a_change_reaches_the_requests_that_select_what_changed() {
        let new = SCHEMA.replace("total: Float ", "").replace("orders(status: Status, first: Int)", "orders(status: Status, first: Int, tenant: ID!)").replace("enum Status { OPEN PAID CANCELLED }", "enum Status { OPEN PAID }");
        let changes = crate::api::contract::diff(Format::GraphQl, SCHEMA, &new, Words::EN).unwrap();
        let requests = [gql("totals", "{ orders { id total } }"), gql("ids", "{ orders(status: CANCELLED) { id } }"), gql("customer", "{ customer(id: 1) { name } }")];
        let reached = affected(Format::GraphQl, SCHEMA, &new, &changes, &requests, Words::EN);
        let names = |rule: &str| -> Vec<(&str, bool)> { reached.iter().find(|a| a.rule == rule).map(|a| a.requests.iter().map(|r| (r.name.as_str(), r.fails)).collect()).unwrap_or_default() };
        assert_eq!(names("field.removed"), vec![("totals", true)]);
        // A new required argument reaches every request that does not give it.
        assert_eq!(names("argument.added"), vec![("totals", true), ("ids", true)]);
        assert_eq!(names("enum.removed"), vec![("ids", true)]);
        assert!(reached.iter().all(|a| a.requests.iter().all(|r| r.name != "customer")));
    }
}
