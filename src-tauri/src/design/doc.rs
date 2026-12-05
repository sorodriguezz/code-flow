//! The design document: pages of screens, each a tree of nodes laid out with real flex and grid,
//! the tokens they refer to, components with variants, and the UX flows between screens. The canvas,
//! the layers panel, the inspector, the prototype and the code export all read this one tree.
//!
//! Every change is an [`Op`]. A person's edit, the AI's answer and an agent's proposal are lists of
//! operations, applied here and nowhere else, so the frontend never keeps a second copy of the rules.

use std::collections::{BTreeMap, HashMap, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

pub const VERSION: u32 = 1;

/// The kinds of node. Anything else is refused with the list, never guessed.
pub const KINDS: [&str; 7] = ["frame", "text", "image", "icon", "input", "instance", "vector"];

/// Token groups. A style value `{color.primary}` refers to `tokens.color.primary`.
pub const TOKEN_GROUPS: [&str; 6] = ["color", "font", "size", "spacing", "radius", "shadow"];

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct DesignDoc {
    pub version: u32,
    pub tokens: BTreeMap<String, BTreeMap<String, Token>>,
    pub components: Vec<Component>,
    pub pages: Vec<Page>,
    pub flows: Vec<Flow>,
    /// The design's art direction, in Markdown: personality, palette and type and why, density, what
    /// leads, the decisions taken. Written by the AI with its first design (`set_direction`), edited
    /// by the person, and sent with every request, so the eleventh screen speaks like the other ten.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub direction: String,
}

/// A token's value in the light mode, and in the dark mode when it differs.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Token {
    pub value: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dark: Option<Value>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Page {
    pub id: String,
    pub name: String,
    pub screens: Vec<Screen>,
}

/// One artboard. `width` is the base breakpoint; the others are listed in `breakpoints`, and a
/// node's `overrides` say what changes at each.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Screen {
    pub id: String,
    pub name: String,
    pub width: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    pub breakpoints: Vec<u32>,
    pub x: f64,
    pub y: f64,
    pub root: Node,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Node {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// `display` (flex, grid, absolute), `direction`, `gap`, `padding`, `align`, `justify`,
    /// `wrap`, `columns`, `width`, `height`, `grow`…
    #[serde(skip_serializing_if = "Map::is_empty")]
    pub layout: Map<String, Value>,
    /// CSS-like properties in camelCase; a value may be a token reference `{group.name}`.
    #[serde(skip_serializing_if = "Map::is_empty")]
    pub style: Map<String, Value>,
    /// `text`, `as` (semantic tag), `src`, `alt`, `icon`, `placeholder`, `label`, `inputType`,
    /// `path`, `bind` (a component prop this text shows)…
    #[serde(skip_serializing_if = "Map::is_empty")]
    pub props: Map<String, Value>,
    /// Per breakpoint (its width as text): what changes there.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub overrides: BTreeMap<String, Override>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub interactions: Vec<Interaction>,
    /// An instance's component and variant.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub component: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub variant: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub children: Vec<Node>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Override {
    #[serde(skip_serializing_if = "Map::is_empty")]
    pub layout: Map<String, Value>,
    #[serde(skip_serializing_if = "Map::is_empty")]
    pub style: Map<String, Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hidden: Option<bool>,
}

/// `on` click, hover or submit; `action` navigate, back, toggle (a state), overlay or url.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Interaction {
    pub on: String,
    pub action: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transition: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Component {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub description: String,
    /// The props an instance can set: name → default value.
    #[serde(skip_serializing_if = "Map::is_empty")]
    pub props: Map<String, Value>,
    /// A variant changes some nodes of the component: variant → node id → its changes.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub variants: BTreeMap<String, BTreeMap<String, Override>>,
    pub root: Node,
}

/// An arrow of the UX flow that no interaction draws: a note between two screens.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Flow {
    pub id: String,
    pub from: String,
    pub to: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub label: String,
}

/// A change. Maps merge: a key set to `null` is removed.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Op {
    AddPage { page: Page, #[serde(default)] index: Option<usize> },
    UpdatePage { id: String, name: String },
    RemovePage { id: String },
    AddScreen { page: String, screen: Screen, #[serde(default)] index: Option<usize> },
    #[serde(rename_all = "camelCase")]
    UpdateScreen {
        id: String,
        #[serde(default)] name: Option<String>,
        #[serde(default)] width: Option<u32>,
        #[serde(default)] height: Option<Option<u32>>,
        #[serde(default)] breakpoints: Option<Vec<u32>>,
        #[serde(default)] x: Option<f64>,
        #[serde(default)] y: Option<f64>,
    },
    RemoveScreen { id: String },
    AddNode { parent: String, node: Node, #[serde(default)] index: Option<usize> },
    UpdateNode {
        id: String,
        /// Set: the change goes to that breakpoint's override, not the base.
        #[serde(default)] breakpoint: Option<u32>,
        #[serde(default)] name: Option<String>,
        #[serde(default)] layout: Option<Map<String, Value>>,
        #[serde(default)] style: Option<Map<String, Value>>,
        #[serde(default)] props: Option<Map<String, Value>>,
        #[serde(default)] hidden: Option<bool>,
        #[serde(default)] variant: Option<String>,
    },
    RemoveNode { id: String },
    MoveNode { id: String, parent: String, #[serde(default)] index: Option<usize> },
    SetInteractions { id: String, interactions: Vec<Interaction> },
    /// `value` null removes the token.
    SetToken { group: String, name: String, value: Value, #[serde(default)] dark: Option<Value> },
    AddComponent { component: Component },
    #[serde(rename_all = "camelCase")]
    UpdateComponent {
        id: String,
        #[serde(default)] name: Option<String>,
        #[serde(default)] description: Option<String>,
        #[serde(default)] props: Option<Map<String, Value>>,
        #[serde(default)] variants: Option<BTreeMap<String, BTreeMap<String, Override>>>,
    },
    RemoveComponent { id: String },
    /// Turns a node into a component and puts an instance in its place.
    MakeComponent { node: String, name: String, #[serde(default)] id: Option<String> },
    AddFlow { flow: Flow },
    RemoveFlow { id: String },
    /// Replaces the design's art direction (empty clears it).
    SetDirection { direction: String },
}

/// What happened to one operation of a batch.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Outcome {
    pub index: usize,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

pub fn new_id(prefix: &str) -> String {
    format!("{prefix}_{}", &uuid::Uuid::new_v4().simple().to_string()[..8])
}

impl DesignDoc {
    /// Whether the tokens are still the ones a new design starts with, untouched: a placeholder
    /// look, not a decision. The AI is asked to give the product its own while they are.
    pub fn starter_tokens(&self) -> bool {
        self.tokens == DesignDoc::starter("").tokens
    }

    /// A new document: one page with one empty screen and a small set of starting tokens.
    pub fn starter(name: &str) -> DesignDoc {
        let mut tokens: BTreeMap<String, BTreeMap<String, Token>> = BTreeMap::new();
        let mut put = |group: &str, name: &str, value: Value, dark: Option<Value>| {
            tokens.entry(group.to_string()).or_default().insert(name.to_string(), Token { value, dark });
        };
        put("color", "background", "#ffffff".into(), Some("#0f1115".into()));
        put("color", "surface", "#f4f5f7".into(), Some("#181b21".into()));
        put("color", "text", "#14161a".into(), Some("#eef0f3".into()));
        put("color", "muted", "#5c6370".into(), Some("#9aa1ad".into()));
        put("color", "primary", "#3b5bfd".into(), Some("#6f8bff".into()));
        put("color", "onPrimary", "#ffffff".into(), None);
        put("color", "border", "#dfe2e7".into(), Some("#2a2f38".into()));
        put("font", "body", "Inter, system-ui, sans-serif".into(), None);
        put("size", "sm", "14px".into(), None);
        put("size", "md", "16px".into(), None);
        put("size", "lg", "20px".into(), None);
        put("size", "xl", "28px".into(), None);
        for (n, v) in [("xs", "4px"), ("sm", "8px"), ("md", "16px"), ("lg", "24px"), ("xl", "40px")] {
            put("spacing", n, v.into(), None);
        }
        put("radius", "sm", "6px".into(), None);
        put("radius", "md", "12px".into(), None);
        put("shadow", "card", "0 1px 3px rgba(0,0,0,.12)".into(), None);
        let screen = Screen::blank(name, 390);
        DesignDoc {
            version: VERSION,
            tokens,
            components: Vec::new(),
            pages: vec![Page { id: new_id("page"), name: "Página 1".into(), screens: vec![screen] }],
            flows: Vec::new(),
            direction: String::new(),
        }
    }

    pub fn screens(&self) -> impl Iterator<Item = &Screen> {
        self.pages.iter().flat_map(|p| p.screens.iter())
    }

    pub fn screen(&self, id: &str) -> Option<&Screen> {
        self.screens().find(|s| s.id == id)
    }

    fn screen_mut(&mut self, id: &str) -> Option<&mut Screen> {
        self.pages.iter_mut().flat_map(|p| p.screens.iter_mut()).find(|s| s.id == id)
    }

    /// Every node id in the document, components included.
    pub fn node_ids(&self) -> HashSet<String> {
        let mut out = HashSet::new();
        for s in self.screens() {
            s.root.walk(&mut |n| {
                out.insert(n.id.clone());
            });
        }
        for c in &self.components {
            c.root.walk(&mut |n| {
                out.insert(n.id.clone());
            });
        }
        out
    }

    fn roots_mut(&mut self) -> impl Iterator<Item = &mut Node> {
        self.pages
            .iter_mut()
            .flat_map(|p| p.screens.iter_mut().map(|s| &mut s.root))
            .chain(self.components.iter_mut().map(|c| &mut c.root))
    }

    pub fn find(&self, id: &str) -> Option<&Node> {
        self.screens().find_map(|s| s.root.find(id)).or_else(|| self.components.iter().find_map(|c| c.root.find(id)))
    }

    fn find_mut(&mut self, id: &str) -> Option<&mut Node> {
        self.roots_mut().find_map(|r| r.find_mut(id))
    }

    /// Takes a node out of the tree. A screen's or component's root cannot be taken.
    fn take(&mut self, id: &str) -> Option<Node> {
        self.roots_mut().find_map(|r| r.take_child(id))
    }

    /// The ids a node's subtree uses.
    fn is_root(&self, id: &str) -> bool {
        self.screens().any(|s| s.root.id == id) || self.components.iter().any(|c| c.root.id == id)
    }

    /// Checks what the canvas and the export rely on. The first problem found, in words.
    pub fn validate(&self) -> Result<(), String> {
        let mut seen = HashSet::new();
        let mut check = |n: &Node| -> Result<(), String> {
            if n.id.trim().is_empty() {
                return Err("Hay un nodo sin id".into());
            }
            if !seen.insert(n.id.clone()) {
                return Err(format!("El id {} está repetido", n.id));
            }
            if !KINDS.contains(&n.kind.as_str()) {
                return Err(format!("El nodo {} es de tipo «{}»; los tipos son {}", n.id, n.kind, KINDS.join(", ")));
            }
            if n.kind == "instance" && n.component.as_deref().map_or(true, str::is_empty) {
                return Err(format!("La instancia {} no dice de qué componente es", n.id));
            }
            Ok(())
        };
        let mut screen_ids = HashSet::new();
        for s in self.screens() {
            if !screen_ids.insert(s.id.clone()) {
                return Err(format!("La pantalla {} está repetida", s.id));
            }
            s.root.try_walk(&mut check)?;
        }
        for c in &self.components {
            c.root.try_walk(&mut check)?;
        }
        let components: HashSet<&str> = self.components.iter().map(|c| c.id.as_str()).collect();
        for s in self.screens() {
            s.root.try_walk(&mut |n| match &n.component {
                Some(c) if !components.contains(c.as_str()) => Err(format!("La instancia {} usa el componente {c}, que no existe", n.id)),
                _ => Ok(()),
            })?;
        }
        Ok(())
    }

    /// Applies a batch in order. An operation that cannot apply is reported and skipped; the rest
    /// still apply. Ids an added node brings that already exist are renamed, and later operations
    /// of the same batch follow the new name.
    pub fn apply(&mut self, ops: &[Op]) -> Vec<Outcome> {
        let mut renamed: HashMap<String, String> = HashMap::new();
        ops.iter()
            .enumerate()
            .map(|(index, op)| {
                let op = remap(op.clone(), &renamed);
                match self.apply_one(op, &mut renamed) {
                    Ok(()) => Outcome { index, ok: true, error: None },
                    Err(e) => Outcome { index, ok: false, error: Some(e) },
                }
            })
            .collect()
    }

    fn apply_one(&mut self, op: Op, renamed: &mut HashMap<String, String>) -> Result<(), String> {
        match op {
            Op::AddPage { mut page, index } => {
                if page.id.is_empty() || self.pages.iter().any(|p| p.id == page.id) {
                    let id = new_id("page");
                    if !page.id.is_empty() {
                        renamed.insert(page.id.clone(), id.clone());
                    }
                    page.id = id;
                }
                let screens = std::mem::take(&mut page.screens);
                let at = index.unwrap_or(self.pages.len()).min(self.pages.len());
                let page_id = page.id.clone();
                self.pages.insert(at, page);
                for screen in screens {
                    self.apply_one(Op::AddScreen { page: page_id.clone(), screen, index: None }, renamed)?;
                }
                Ok(())
            }
            Op::UpdatePage { id, name } => {
                let page = self.pages.iter_mut().find(|p| p.id == id).ok_or_else(|| format!("No existe la página {id}"))?;
                page.name = name;
                Ok(())
            }
            Op::RemovePage { id } => {
                if self.pages.len() == 1 {
                    return Err("Un diseño necesita al menos una página".into());
                }
                let before = self.pages.len();
                self.pages.retain(|p| p.id != id);
                if self.pages.len() == before {
                    return Err(format!("No existe la página {id}"));
                }
                self.drop_dangling_flows();
                Ok(())
            }
            Op::AddScreen { page, mut screen, index } => {
                let mut taken = self.node_ids();
                let screen_ids: HashSet<String> = self.screens().map(|s| s.id.clone()).collect();
                if screen.id.is_empty() || screen_ids.contains(&screen.id) {
                    let id = new_id("screen");
                    if !screen.id.is_empty() {
                        renamed.insert(screen.id.clone(), id.clone());
                    }
                    screen.id = id;
                }
                if screen.width == 0 {
                    screen.width = 390;
                }
                if screen.root.kind.is_empty() {
                    screen.root.kind = "frame".into();
                }
                fresh_ids(&mut screen.root, &mut taken, renamed);
                check_tree(&screen.root)?;
                let target = self.pages.iter_mut().find(|p| p.id == page).ok_or_else(|| format!("No existe la página {page}"))?;
                let at = index.unwrap_or(target.screens.len()).min(target.screens.len());
                if screen.x == 0.0 && screen.y == 0.0 && !target.screens.is_empty() {
                    let last = target.screens.iter().map(|s| s.x + s.width as f64).fold(0.0, f64::max);
                    screen.x = last + 80.0;
                }
                target.screens.insert(at, screen);
                Ok(())
            }
            Op::UpdateScreen { id, name, width, height, breakpoints, x, y } => {
                let s = self.screen_mut(&id).ok_or_else(|| format!("No existe la pantalla {id}"))?;
                if let Some(v) = name {
                    s.name = v;
                }
                if let Some(v) = width {
                    s.width = v.max(1);
                }
                if let Some(v) = height {
                    s.height = v;
                }
                if let Some(v) = breakpoints {
                    s.breakpoints = v;
                }
                if let Some(v) = x {
                    s.x = v;
                }
                if let Some(v) = y {
                    s.y = v;
                }
                Ok(())
            }
            Op::RemoveScreen { id } => {
                let mut found = false;
                for p in &mut self.pages {
                    let before = p.screens.len();
                    p.screens.retain(|s| s.id != id);
                    found |= p.screens.len() != before;
                }
                if !found {
                    return Err(format!("No existe la pantalla {id}"));
                }
                self.drop_dangling_flows();
                Ok(())
            }
            Op::AddNode { parent, mut node, index } => {
                let mut taken = self.node_ids();
                if node.kind.is_empty() {
                    node.kind = "frame".into();
                }
                fresh_ids(&mut node, &mut taken, renamed);
                check_tree(&node)?;
                self.check_instances(&node)?;
                let target = self.find_mut(&parent).ok_or_else(|| format!("No existe el nodo {parent}"))?;
                if target.kind != "frame" {
                    return Err(format!("{parent} es de tipo «{}»; solo un frame tiene hijos", target.kind));
                }
                let at = index.unwrap_or(target.children.len()).min(target.children.len());
                target.children.insert(at, node);
                Ok(())
            }
            Op::UpdateNode { id, breakpoint, name, layout, style, props, hidden, variant } => {
                let node = self.find_mut(&id).ok_or_else(|| format!("No existe el nodo {id}"))?;
                if let Some(v) = name {
                    node.name = if v.trim().is_empty() { None } else { Some(v) };
                }
                if let Some(v) = variant {
                    node.variant = if v.is_empty() { None } else { Some(v) };
                }
                if let Some(p) = props {
                    merge(&mut node.props, p);
                }
                match breakpoint {
                    Some(bp) => {
                        let o = node.overrides.entry(bp.to_string()).or_default();
                        if let Some(l) = layout {
                            merge(&mut o.layout, l);
                        }
                        if let Some(s) = style {
                            merge(&mut o.style, s);
                        }
                        if hidden.is_some() {
                            o.hidden = hidden.filter(|h| *h);
                        }
                        if o.layout.is_empty() && o.style.is_empty() && o.hidden.is_none() {
                            node.overrides.remove(&bp.to_string());
                        }
                    }
                    None => {
                        if let Some(l) = layout {
                            merge(&mut node.layout, l);
                        }
                        if let Some(s) = style {
                            merge(&mut node.style, s);
                        }
                    }
                }
                Ok(())
            }
            Op::RemoveNode { id } => {
                if self.is_root(&id) {
                    return Err(format!("{id} es la raíz de una pantalla o componente; borra la pantalla o el componente"));
                }
                self.take(&id).map(|_| ()).ok_or_else(|| format!("No existe el nodo {id}"))
            }
            Op::MoveNode { id, parent, index } => {
                if self.is_root(&id) {
                    return Err(format!("{id} es una raíz y no se puede mover"));
                }
                let inside = self.find(&id).ok_or_else(|| format!("No existe el nodo {id}"))?.find(&parent).is_some();
                if inside {
                    return Err("No se puede mover un nodo dentro de sí mismo".into());
                }
                match self.find(&parent) {
                    Some(p) if p.kind == "frame" => {}
                    Some(p) => return Err(format!("{parent} es de tipo «{}»; solo un frame tiene hijos", p.kind)),
                    None => return Err(format!("No existe el nodo {parent}")),
                }
                let node = self.take(&id).ok_or_else(|| format!("No existe el nodo {id}"))?;
                let target = self.find_mut(&parent).expect("checked above");
                let at = index.unwrap_or(target.children.len()).min(target.children.len());
                target.children.insert(at, node);
                Ok(())
            }
            Op::SetInteractions { id, interactions } => {
                for i in &interactions {
                    if !["click", "hover", "submit"].contains(&i.on.as_str()) {
                        return Err(format!("Interacción «{}»: el evento es click, hover o submit", i.on));
                    }
                    if !["navigate", "back", "toggle", "overlay", "url"].contains(&i.action.as_str()) {
                        return Err(format!("Acción «{}»: es navigate, back, toggle, overlay o url", i.action));
                    }
                    if matches!(i.action.as_str(), "navigate" | "overlay") {
                        let t = i.target.as_deref().unwrap_or_default();
                        if self.screen(t).is_none() {
                            return Err(format!("La interacción lleva a «{t}», que no es una pantalla"));
                        }
                    }
                }
                let node = self.find_mut(&id).ok_or_else(|| format!("No existe el nodo {id}"))?;
                node.interactions = interactions;
                Ok(())
            }
            Op::SetDirection { direction } => {
                self.direction = direction.trim().to_string();
                Ok(())
            }
            Op::SetToken { group, name, value, dark } => {
                if !TOKEN_GROUPS.contains(&group.as_str()) {
                    return Err(format!("Grupo de tokens «{group}»: son {}", TOKEN_GROUPS.join(", ")));
                }
                if name.trim().is_empty() || name.contains(['.', '{', '}', ' ']) {
                    return Err(format!("Nombre de token «{name}»: sin puntos, llaves ni espacios"));
                }
                if value.is_null() {
                    self.tokens.get_mut(&group).and_then(|g| g.remove(&name)).ok_or_else(|| format!("No existe el token {group}.{name}"))?;
                    return Ok(());
                }
                self.tokens.entry(group).or_default().insert(name, Token { value, dark: dark.filter(|d| !d.is_null()) });
                Ok(())
            }
            Op::AddComponent { mut component } => {
                if component.id.is_empty() || self.components.iter().any(|c| c.id == component.id) {
                    let id = new_id("comp");
                    if !component.id.is_empty() {
                        renamed.insert(component.id.clone(), id.clone());
                    }
                    component.id = id;
                }
                let mut taken = self.node_ids();
                if component.root.kind.is_empty() {
                    component.root.kind = "frame".into();
                }
                fresh_ids(&mut component.root, &mut taken, renamed);
                check_tree(&component.root)?;
                if contains_instance_of(&component.root, &component.id) {
                    return Err("Un componente no puede contenerse a sí mismo".into());
                }
                self.components.push(component);
                Ok(())
            }
            Op::UpdateComponent { id, name, description, props, variants } => {
                let c = self.components.iter_mut().find(|c| c.id == id).ok_or_else(|| format!("No existe el componente {id}"))?;
                if let Some(v) = name {
                    c.name = v;
                }
                if let Some(v) = description {
                    c.description = v;
                }
                if let Some(p) = props {
                    merge(&mut c.props, p);
                }
                if let Some(v) = variants {
                    c.variants = v;
                }
                Ok(())
            }
            Op::RemoveComponent { id } => {
                // Its uses stay as plain nodes that look the same (user, 2026-12-04: a component in
                // use could never be deleted, and every one is in use).
                let component = self.components.iter().find(|c| c.id == id).cloned().ok_or_else(|| format!("No existe el componente {id}"))?;
                let mut taken = self.node_ids();
                for page in &mut self.pages {
                    for screen in &mut page.screens {
                        detach_in(&mut screen.root, &component, &mut taken);
                    }
                }
                for c in self.components.iter_mut().filter(|c| c.id != id) {
                    detach_in(&mut c.root, &component, &mut taken);
                }
                self.components.retain(|c| c.id != id);
                Ok(())
            }
            Op::MakeComponent { node, name, id } => {
                if self.is_root(&node) {
                    return Err("La raíz de una pantalla no puede ser un componente; elige un nodo dentro".into());
                }
                let source = self.find(&node).cloned().ok_or_else(|| format!("No existe el nodo {node}"))?;
                if source.kind == "instance" {
                    return Err("Ese nodo ya es una instancia".into());
                }
                let component_id = match id {
                    Some(i) if !i.is_empty() && !self.components.iter().any(|c| c.id == i) => i,
                    // Taken (two answers written apart both chose «button»): the rest of this
                    // batch follows the new id, not the other component's.
                    Some(i) if !i.is_empty() => {
                        let fresh = new_id("comp");
                        renamed.insert(i, fresh.clone());
                        fresh
                    }
                    _ => new_id("comp"),
                };
                // Two components with one name cannot be told apart in the list (user, 2026-12-04).
                let name = unique_component_name(&self.components, name.trim());
                let mut root = source.clone();
                // The component gets fresh ids; the instance keeps the node's id and place.
                let mut taken = self.node_ids();
                let mut local = HashMap::new();
                regenerate_ids(&mut root, &mut taken, &mut local);
                root.overrides.clear();
                // The instance holds the place; a root that kept it would be placed twice, inside the instance.
                for k in ["position", "x", "y"] {
                    root.layout.remove(k);
                }
                let instance = Node {
                    id: source.id.clone(),
                    kind: "instance".into(),
                    name: Some(name.clone()),
                    layout: source.layout.clone(),
                    overrides: source.overrides.clone(),
                    interactions: source.interactions.clone(),
                    component: Some(component_id.clone()),
                    ..Node::default()
                };
                root.interactions.clear();
                self.components.push(Component { id: component_id, name, root, ..Component::default() });
                *self.find_mut(&node).expect("found above") = instance;
                Ok(())
            }
            Op::AddFlow { mut flow } => {
                if self.screen(&flow.from).is_none() || self.screen(&flow.to).is_none() {
                    return Err("Un flujo une dos pantallas que existan".into());
                }
                if flow.id.is_empty() || self.flows.iter().any(|f| f.id == flow.id) {
                    flow.id = new_id("flow");
                }
                self.flows.push(flow);
                Ok(())
            }
            Op::RemoveFlow { id } => {
                let before = self.flows.len();
                self.flows.retain(|f| f.id != id);
                if before == self.flows.len() {
                    return Err(format!("No existe el flujo {id}"));
                }
                Ok(())
            }
        }
    }

    fn check_instances(&self, node: &Node) -> Result<(), String> {
        node.try_walk(&mut |n| match &n.component {
            Some(c) if n.kind == "instance" && !self.components.iter().any(|x| &x.id == c) => {
                Err(format!("La instancia {} usa el componente {c}, que no existe", n.id))
            }
            _ => Ok(()),
        })
    }

    fn drop_dangling_flows(&mut self) {
        let ids: HashSet<String> = self.screens().map(|s| s.id.clone()).collect();
        self.flows.retain(|f| ids.contains(&f.from) && ids.contains(&f.to));
    }

    /// Every arrow of the UX flow: the interactions that navigate, and the notes.
    pub fn flow_edges(&self) -> Vec<FlowEdge> {
        let mut out = Vec::new();
        for s in self.screens() {
            s.root.walk(&mut |n| {
                for i in &n.interactions {
                    if let ("navigate" | "overlay", Some(t)) = (i.action.as_str(), &i.target) {
                        out.push(FlowEdge {
                            from: s.id.clone(),
                            to: t.clone(),
                            node: Some(n.id.clone()),
                            label: n.name.clone().or_else(|| n.props.get("text").and_then(Value::as_str).map(String::from)).unwrap_or_default(),
                        });
                    }
                }
            });
        }
        for f in &self.flows {
            out.push(FlowEdge { from: f.from.clone(), to: f.to.clone(), node: None, label: f.label.clone() });
        }
        out
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FlowEdge {
    pub from: String,
    pub to: String,
    pub node: Option<String>,
    pub label: String,
}

impl Screen {
    pub fn blank(name: &str, width: u32) -> Screen {
        let mut layout = Map::new();
        layout.insert("display".into(), "flex".into());
        layout.insert("direction".into(), "column".into());
        layout.insert("gap".into(), "{spacing.md}".into());
        layout.insert("padding".into(), "{spacing.lg}".into());
        let mut style = Map::new();
        style.insert("background".into(), "{color.background}".into());
        style.insert("color".into(), "{color.text}".into());
        style.insert("fontFamily".into(), "{font.body}".into());
        Screen {
            id: new_id("screen"),
            name: if name.trim().is_empty() { "Pantalla".into() } else { name.into() },
            width,
            height: Some(if width >= 1024 { 900 } else { 844 }),
            breakpoints: Vec::new(),
            x: 0.0,
            y: 0.0,
            root: Node { id: new_id("n"), kind: "frame".into(), layout, style, ..Node::default() },
        }
    }
}

impl Node {
    pub fn walk(&self, f: &mut dyn FnMut(&Node)) {
        f(self);
        for c in &self.children {
            c.walk(f);
        }
    }

    pub fn try_walk(&self, f: &mut dyn FnMut(&Node) -> Result<(), String>) -> Result<(), String> {
        f(self)?;
        for c in &self.children {
            c.try_walk(f)?;
        }
        Ok(())
    }

    pub fn find(&self, id: &str) -> Option<&Node> {
        if self.id == id {
            return Some(self);
        }
        self.children.iter().find_map(|c| c.find(id))
    }

    fn find_mut(&mut self, id: &str) -> Option<&mut Node> {
        if self.id == id {
            return Some(self);
        }
        self.children.iter_mut().find_map(|c| c.find_mut(id))
    }

    fn take_child(&mut self, id: &str) -> Option<Node> {
        if let Some(i) = self.children.iter().position(|c| c.id == id) {
            return Some(self.children.remove(i));
        }
        self.children.iter_mut().find_map(|c| c.take_child(id))
    }

    pub fn text(&self) -> Option<&str> {
        self.props.get("text").and_then(Value::as_str)
    }
}

fn check_tree(node: &Node) -> Result<(), String> {
    node.try_walk(&mut |n| {
        if !KINDS.contains(&n.kind.as_str()) {
            return Err(format!("El nodo {} es de tipo «{}»; los tipos son {}", n.id, n.kind, KINDS.join(", ")));
        }
        if n.kind != "frame" && !n.children.is_empty() {
            return Err(format!("El nodo {} es de tipo «{}» y tiene hijos; solo un frame los tiene", n.id, n.kind));
        }
        if n.kind == "instance" && n.component.as_deref().map_or(true, str::is_empty) {
            return Err(format!("La instancia {} no dice de qué componente es", n.id));
        }
        Ok(())
    })
}

/// Every instance of `component` under `node` replaced by what it draws: the component's tree, its
/// root taking the instance's id, name, place and interactions, the props it shows written into its
/// texts, its variant's changes applied, the rest of the ids made new.
fn detach_in(node: &mut Node, component: &Component, taken: &mut HashSet<String>) {
    if node.kind == "instance" && node.component.as_deref() == Some(component.id.as_str()) {
        *node = detached(node, component, taken);
        return;
    }
    for c in &mut node.children {
        detach_in(c, component, taken);
    }
}

fn detached(instance: &Node, component: &Component, taken: &mut HashSet<String>) -> Node {
    let mut props = component.props.clone();
    props.extend(instance.props.iter().map(|(k, v)| (k.clone(), v.clone())));
    let variant = instance.variant.as_ref().and_then(|v| component.variants.get(v));
    fn fill(n: &mut Node, props: &Map<String, Value>, variant: Option<&BTreeMap<String, Override>>, taken: &mut HashSet<String>, prefix: &str) {
        if let Some(bind) = n.props.remove("bind").and_then(|b| b.as_str().map(str::to_string)) {
            if let Some(v) = props.get(&bind) {
                n.props.insert("text".into(), Value::String(match v {
                    Value::String(s) => s.clone(),
                    other => other.to_string(),
                }));
            }
        }
        if let Some(o) = variant.and_then(|v| v.get(&n.id)) {
            n.layout.extend(o.layout.clone());
            n.style.extend(o.style.clone());
        }
        let mut id = format!("{prefix}-{}", n.id);
        while taken.contains(&id) {
            id = new_id("n");
        }
        taken.insert(id.clone());
        n.id = id;
        for c in &mut n.children {
            fill(c, props, variant, taken, prefix);
        }
    }
    let mut root = component.root.clone();
    // The instance held the place: the component's own position on the gallery does not travel.
    for key in ["position", "x", "y"] {
        root.layout.remove(key);
    }
    fill(&mut root, &props, variant, taken, &instance.id);
    taken.remove(&root.id);
    root.id = instance.id.clone();
    root.name = instance.name.clone().or_else(|| Some(component.name.clone()));
    root.layout.extend(instance.layout.clone());
    root.style.extend(instance.style.clone());
    for (bp, o) in &instance.overrides {
        let entry = root.overrides.entry(bp.clone()).or_default();
        entry.layout.extend(o.layout.clone());
        entry.style.extend(o.style.clone());
        if o.hidden.is_some() {
            entry.hidden = o.hidden;
        }
    }
    root.interactions.extend(instance.interactions.iter().cloned());
    root
}

/// `name`, or `name 2`, `name 3`… when a component already has it.
fn unique_component_name(components: &[Component], name: &str) -> String {
    let base = if name.is_empty() { "Componente" } else { name };
    let taken = |n: &str| components.iter().any(|c| c.name.eq_ignore_ascii_case(n));
    if !taken(base) {
        return base.to_string();
    }
    (2..).map(|i| format!("{base} {i}")).find(|n| !taken(n)).expect("a free name")
}

fn contains_instance_of(node: &Node, component: &str) -> bool {
    let mut found = false;
    node.walk(&mut |n| found |= n.component.as_deref() == Some(component));
    found
}

/// Gives every node of an added subtree an id that is not taken. A node that brings no id gets one;
/// one whose id is taken gets a new one, and `renamed` remembers it for the rest of the batch.
fn fresh_ids(node: &mut Node, taken: &mut HashSet<String>, renamed: &mut HashMap<String, String>) {
    if node.id.trim().is_empty() {
        node.id = new_id("n");
    } else if taken.contains(&node.id) {
        let id = new_id("n");
        renamed.insert(node.id.clone(), id.clone());
        node.id = id;
    }
    taken.insert(node.id.clone());
    for c in &mut node.children {
        fresh_ids(c, taken, renamed);
    }
}

fn regenerate_ids(node: &mut Node, taken: &mut HashSet<String>, renamed: &mut HashMap<String, String>) {
    let id = new_id("n");
    renamed.insert(node.id.clone(), id.clone());
    node.id = id.clone();
    taken.insert(id);
    for c in &mut node.children {
        regenerate_ids(c, taken, renamed);
    }
}

/// Follows ids renamed earlier in the same batch.
fn remap(op: Op, renamed: &HashMap<String, String>) -> Op {
    if renamed.is_empty() {
        return op;
    }
    let r = |s: String| renamed.get(&s).cloned().unwrap_or(s);
    match op {
        Op::AddScreen { page, screen, index } => Op::AddScreen { page: r(page), screen, index },
        Op::UpdatePage { id, name } => Op::UpdatePage { id: r(id), name },
        Op::RemovePage { id } => Op::RemovePage { id: r(id) },
        Op::UpdateScreen { id, name, width, height, breakpoints, x, y } => Op::UpdateScreen { id: r(id), name, width, height, breakpoints, x, y },
        Op::RemoveScreen { id } => Op::RemoveScreen { id: r(id) },
        Op::AddNode { parent, mut node, index } => {
            remap_node(&mut node, renamed);
            Op::AddNode { parent: r(parent), node, index }
        }
        Op::UpdateNode { id, breakpoint, name, layout, style, props, hidden, variant } => {
            Op::UpdateNode { id: r(id), breakpoint, name, layout, style, props, hidden, variant }
        }
        Op::RemoveNode { id } => Op::RemoveNode { id: r(id) },
        Op::MoveNode { id, parent, index } => Op::MoveNode { id: r(id), parent: r(parent), index },
        Op::SetInteractions { id, interactions } => Op::SetInteractions {
            id: r(id),
            interactions: interactions.into_iter().map(|mut i| {
                i.target = i.target.map(&r);
                i
            }).collect(),
        },
        Op::UpdateComponent { id, name, description, props, variants } => Op::UpdateComponent { id: r(id), name, description, props, variants },
        Op::RemoveComponent { id } => Op::RemoveComponent { id: r(id) },
        Op::MakeComponent { node, name, id } => Op::MakeComponent { node: r(node), name, id },
        Op::AddFlow { mut flow } => {
            flow.from = r(flow.from);
            flow.to = r(flow.to);
            Op::AddFlow { flow }
        }
        Op::RemoveFlow { id } => Op::RemoveFlow { id: r(id) },
        Op::AddPage { mut page, index } => {
            for s in &mut page.screens {
                remap_node(&mut s.root, renamed);
            }
            Op::AddPage { page, index }
        }
        Op::AddComponent { mut component } => {
            remap_node(&mut component.root, renamed);
            Op::AddComponent { component }
        }
        other @ (Op::SetToken { .. } | Op::SetDirection { .. }) => other,
    }
}

/// Inside a node brought by a later operation: instances and interaction targets follow renames.
fn remap_node(node: &mut Node, renamed: &HashMap<String, String>) {
    if let Some(c) = &node.component {
        if let Some(n) = renamed.get(c) {
            node.component = Some(n.clone());
        }
    }
    for i in &mut node.interactions {
        if let Some(t) = &i.target {
            if let Some(n) = renamed.get(t) {
                i.target = Some(n.clone());
            }
        }
    }
    for c in &mut node.children {
        remap_node(c, renamed);
    }
}

/// Merges `from` into `into`: null removes a key.
fn merge(into: &mut Map<String, Value>, from: Map<String, Value>) {
    for (k, v) in from {
        if v.is_null() {
            into.remove(&k);
        } else {
            into.insert(k, v);
        }
    }
}

/// `{group.name}` → (group, name).
pub fn token_ref(value: &str) -> Option<(&str, &str)> {
    let inner = value.trim().strip_prefix('{')?.strip_suffix('}')?;
    let (g, n) = inner.split_once('.')?;
    (!g.is_empty() && !n.is_empty()).then_some((g, n))
}

/// A value with its token references replaced by the light (or dark) value, for checks that need
/// a real color or size.
pub fn resolve<'a>(doc: &'a DesignDoc, value: &'a Value, dark: bool) -> Option<&'a Value> {
    let mut v = value;
    for _ in 0..8 {
        let Some((g, n)) = v.as_str().and_then(token_ref) else {
            return Some(v);
        };
        let t = doc.tokens.get(g)?.get(n)?;
        v = if dark { t.dark.as_ref().unwrap_or(&t.value) } else { &t.value };
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn ops(v: Value) -> Vec<Op> {
        serde_json::from_value(v).unwrap()
    }

    fn doc() -> (DesignDoc, String, String) {
        let d = DesignDoc::starter("Inicio");
        let screen = d.pages[0].screens[0].id.clone();
        let root = d.pages[0].screens[0].root.id.clone();
        (d, screen, root)
    }

    #[test]
    fn a_starter_document_is_valid_and_round_trips() {
        let (d, _, _) = doc();
        d.validate().unwrap();
        let text = serde_json::to_string(&d).unwrap();
        let back: DesignDoc = serde_json::from_str(&text).unwrap();
        assert_eq!(back, d);
    }

    #[test]
    fn nodes_are_added_updated_moved_and_removed() {
        let (mut d, _, root) = doc();
        let out = d.apply(&ops(json!([
            { "op": "add_node", "parent": root, "node": { "id": "card", "type": "frame", "children": [
                { "id": "title", "type": "text", "props": { "text": "Hola" } }
            ]}},
            { "op": "add_node", "parent": root, "node": { "id": "btn", "type": "frame", "props": { "as": "button" } } },
            { "op": "update_node", "id": "title", "style": { "fontSize": "{size.xl}", "color": "{color.text}" } },
            { "op": "update_node", "id": "title", "breakpoint": 1440, "style": { "fontSize": "40px" } },
            { "op": "update_node", "id": "title", "style": { "color": null } },
            { "op": "move_node", "id": "title", "parent": "btn", "index": 0 },
        ])));
        assert!(out.iter().all(|o| o.ok), "{out:?}");
        let title = d.find("title").unwrap();
        assert_eq!(title.style.get("fontSize"), Some(&json!("{size.xl}")));
        assert!(title.style.get("color").is_none());
        assert_eq!(title.overrides["1440"].style["fontSize"], json!("40px"));
        assert_eq!(d.find("btn").unwrap().children[0].id, "title");
        assert!(d.find("card").unwrap().children.is_empty());

        let out = d.apply(&ops(json!([{ "op": "remove_node", "id": "btn" }, { "op": "remove_node", "id": root }])));
        assert!(out[0].ok);
        assert!(!out[1].ok, "a screen's root stays");
        assert!(d.find("title").is_none());
        d.validate().unwrap();
    }

    #[test]
    fn a_bad_operation_is_reported_and_the_rest_still_apply() {
        let (mut d, _, root) = doc();
        let out = d.apply(&ops(json!([
            { "op": "add_node", "parent": "nope", "node": { "type": "text" } },
            { "op": "add_node", "parent": root, "node": { "id": "t", "type": "text", "children": [{ "type": "text" }] } },
            { "op": "add_node", "parent": root, "node": { "id": "x", "type": "blob" } },
            { "op": "add_node", "parent": root, "node": { "id": "ok", "type": "text" } },
            { "op": "add_node", "parent": "ok", "node": { "type": "text" } },
            { "op": "move_node", "id": root, "parent": "ok" },
        ])));
        let oks: Vec<bool> = out.iter().map(|o| o.ok).collect();
        assert_eq!(oks, [false, false, false, true, false, false]);
        assert!(out[2].error.as_deref().unwrap().contains("blob"));
        d.validate().unwrap();
    }

    #[test]
    fn ids_that_collide_are_renamed_and_the_batch_follows_them() {
        let (mut d, screen, root) = doc();
        d.apply(&ops(json!([{ "op": "add_node", "parent": root, "node": { "id": "hero", "type": "text" } }])));
        let out = d.apply(&ops(json!([
            { "op": "add_node", "parent": root, "node": { "id": "hero", "type": "frame" } },
            { "op": "add_node", "parent": "hero", "node": { "id": "inner", "type": "text" } },
            { "op": "add_screen", "page": d.pages[0].id, "screen": { "id": screen, "name": "Dos", "width": 390, "root": { "id": "r2", "type": "frame" } } },
            { "op": "set_interactions", "id": "inner", "interactions": [{ "on": "click", "action": "navigate", "target": screen }] },
        ])));
        assert!(out.iter().all(|o| o.ok), "{out:?}");
        d.validate().unwrap();
        // The second «hero» became a frame with a new id holding «inner»; the original text stays.
        assert_eq!(d.find("hero").unwrap().kind, "text");
        let inner_parent = d.screens().find_map(|s| {
            let mut found = None;
            s.root.walk(&mut |n| {
                if n.children.iter().any(|c| c.id == "inner") {
                    found = Some(n.id.clone());
                }
            });
            found
        });
        assert_ne!(inner_parent.as_deref(), Some("hero"));
        // The interaction points at the new screen, not the first one.
        let target = d.find("inner").unwrap().interactions[0].target.clone().unwrap();
        assert_ne!(target, screen);
        assert_eq!(d.screen(&target).unwrap().name, "Dos");
        assert_eq!(d.flow_edges().len(), 1);
    }

    #[test]
    fn a_node_becomes_a_component_and_its_place_an_instance() {
        let (mut d, _, root) = doc();
        let out = d.apply(&ops(json!([
            { "op": "add_node", "parent": root, "node": { "id": "b", "type": "frame", "props": { "as": "button" }, "layout": { "position": "absolute", "x": 190, "y": 80, "width": 189, "height": 68 }, "children": [
                { "id": "bt", "type": "text", "props": { "text": "Entrar", "bind": "label" } }
            ]}},
            { "op": "make_component", "node": "b", "name": "Botón", "id": "button" },
            { "op": "update_component", "id": "button", "props": { "label": "Botón" }, "variants": { "secondary": { "x": { "style": { "background": "{color.surface}" } } } } },
            { "op": "update_node", "id": "b", "props": { "label": "Entrar" }, "variant": "secondary" },
        ])));
        assert!(out.iter().all(|o| o.ok), "{out:?}");
        let inst = d.find("b").unwrap();
        assert_eq!(inst.kind, "instance");
        assert_eq!(inst.component.as_deref(), Some("button"));
        assert_eq!(inst.variant.as_deref(), Some("secondary"));
        assert!(inst.children.is_empty());
        assert_eq!(d.components[0].root.children[0].text(), Some("Entrar"));
        assert_ne!(d.components[0].root.id, "b");
        // The instance keeps the place; the component's root keeps the size but not the place.
        assert_eq!(inst.layout.get("x"), Some(&json!(190)));
        let rl = &d.components[0].root.layout;
        assert!(rl.get("position").is_none() && rl.get("x").is_none() && rl.get("y").is_none(), "{rl:?}");
        assert_eq!(rl.get("width"), Some(&json!(189)));
        d.validate().unwrap();

        // Deleting it leaves its use as a plain node that looks the same, in the same place.
        let out = d.apply(&ops(json!([{ "op": "remove_component", "id": "button" }])));
        assert!(out[0].ok, "{out:?}");
        assert!(d.components.is_empty());
        let b = d.find("b").unwrap();
        assert_eq!((b.kind.as_str(), b.component.as_deref()), ("frame", None));
        assert_eq!(b.props.get("as"), Some(&json!("button")));
        assert_eq!(b.layout.get("x"), Some(&json!(190)));
        assert_eq!(b.children[0].text(), Some("Entrar"));
        assert!(b.children[0].props.get("bind").is_none());
        assert_ne!(b.children[0].id, "bt");
        d.validate().unwrap();
    }

    /// Two answers written apart that both make a «Botón» with id «button»: the second gets a name
    /// and an id of its own, and its instances point at it, not at the first.
    #[test]
    fn a_second_component_with_a_taken_name_and_id_stands_apart() {
        let (mut d, _, root) = doc();
        let make = |n: &str| ops(json!([
            { "op": "add_node", "parent": root, "node": { "id": n, "type": "frame", "props": { "as": "button" } } },
            { "op": "make_component", "node": n, "name": "Botón", "id": "button" },
            { "op": "add_node", "parent": root, "node": { "id": format!("{n}-again"), "type": "instance", "component": "button" } },
        ]));
        assert!(d.apply(&make("a")).iter().all(|o| o.ok));
        assert!(d.apply(&make("b")).iter().all(|o| o.ok));
        let names: Vec<&str> = d.components.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(names, ["Botón", "Botón 2"]);
        let second = d.components[1].id.clone();
        assert_ne!(second, "button");
        assert_eq!(d.find("b-again").unwrap().component.as_deref(), Some(second.as_str()));
        assert_eq!(d.find("a-again").unwrap().component.as_deref(), Some("button"));
    }

    #[test]
    fn tokens_are_set_removed_and_resolved() {
        let (mut d, _, _) = doc();
        let out = d.apply(&ops(json!([
            { "op": "set_token", "group": "color", "name": "accent", "value": "{color.primary}" },
            { "op": "set_token", "group": "color", "name": "bad.name", "value": "#000" },
            { "op": "set_token", "group": "motion", "name": "fast", "value": "100ms" },
            { "op": "set_token", "group": "radius", "name": "sm", "value": null },
        ])));
        assert_eq!(out.iter().map(|o| o.ok).collect::<Vec<_>>(), [true, false, false, true]);
        let v = json!("{color.accent}");
        assert_eq!(resolve(&d, &v, false), Some(&json!("#3b5bfd")));
        assert_eq!(resolve(&d, &v, true), Some(&json!("#6f8bff")), "accent has no dark value: its reference resolves in the dark mode");
        assert_eq!(resolve(&d, &json!("{color.text}"), true), Some(&json!("#eef0f3")));
        assert!(resolve(&d, &json!("{color.nope}"), false).is_none());
        assert!(d.tokens["radius"].get("sm").is_none());
    }

    #[test]
    fn removing_a_screen_drops_its_flows() {
        let (mut d, screen, _) = doc();
        let out = d.apply(&ops(json!([
            { "op": "add_screen", "page": d.pages[0].id, "screen": { "id": "two", "name": "Dos", "width": 390, "root": { "id": "r2", "type": "frame" } } },
            { "op": "add_flow", "flow": { "from": screen, "to": "two", "label": "Siguiente" } },
            { "op": "add_flow", "flow": { "from": screen, "to": "nowhere" } },
            { "op": "remove_screen", "id": "two" },
        ])));
        assert_eq!(out.iter().map(|o| o.ok).collect::<Vec<_>>(), [true, true, false, true]);
        assert!(d.flows.is_empty());
    }
}
