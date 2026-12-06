//! What the model is told and what is done with its answer. The model never writes the document: it
//! answers `{ "summary": …, "ops": [ … ] }`, the operations are tried on a copy, and the person sees
//! them as a proposal to accept whole, in part, or not at all.

use serde::Deserialize;
use serde_json::Value;

use super::doc::{DesignDoc, Op, Outcome};

const SKILLS: [(&str, &str); 9] = [
    ("Composición", include_str!("skills/composition.md")),
    ("Layout, jerarquía y tipografía", include_str!("skills/layout.md")),
    ("Color", include_str!("skills/color.md")),
    ("Contra lo genérico", include_str!("skills/anti-generic.md")),
    ("Heurísticas de UX", include_str!("skills/ux-heuristics.md")),
    ("Accesibilidad", include_str!("skills/accessibility.md")),
    ("Design system", include_str!("skills/design-system.md")),
    ("Escritura de UI", include_str!("skills/ux-writing.md")),
    ("Fuentes disponibles", ""),
];

/// Beyond this the document goes as an outline plus the screens that matter.
const FULL_DOC_CHARS: usize = 60_000;

/// The shape of the answer, said once for the model and once for `repair_json`.
pub const ANSWER_SHAPE: &str = r#"{ "summary": "texto breve para la persona", "direction": "Markdown, solo cuando se pide", "ops": [ { "op": "...", ... } ] }"#;

const OPS_REFERENCE: &str = r#"
Operaciones (campo "op"), aplicadas en orden:
- add_page { page: { id, name, screens: [] } }
- update_page { id, name } · remove_page { id }
- add_screen { page, screen: { id, name, width, height?, root: Node }, index? }   // width: 390 móvil, 768 tablet, 1440 escritorio
- update_screen { id, name?, width?, height?, breakpoints?, x?, y? } · remove_screen { id }
- add_node { parent, node: Node, index? }      // parent: id de un frame
- update_node { id, breakpoint?, name?, layout?, style?, props?, hidden?, variant? }   // mapas que se mezclan; null borra una clave; con breakpoint el cambio vale solo desde/hasta ese ancho
- remove_node { id } · move_node { id, parent, index? }
- set_interactions { id, interactions: [ { on: "click"|"hover"|"submit", action: "navigate"|"back"|"toggle"|"overlay"|"url", target?, transition? } ] }   // navigate/overlay: target = id de pantalla
- set_token { group: "color"|"font"|"size"|"spacing"|"radius"|"shadow", name, value, dark? }   // value null borra
- add_component { component: { id, name, description?, props?: { prop: valorPorDefecto }, variants?: { variante: { idNodo: { style?, layout? } } }, root: Node } }
- update_component { id, name?, description?, props?, variants? } · remove_component { id }
- make_component { node, name, id? }   // convierte un nodo en componente y deja una instancia en su lugar
- add_flow { flow: { from, to, label } } · remove_flow { id }

Node = { id, type, name?, layout?, style?, props?, children?, interactions?, component?, variant?, overrides? }
- type: "frame" (único con children) | "text" (props.text) | "image" (props.src, props.alt) | "icon" (props.icon: nombre de lucide, p.ej. "search", "chevron-right") | "input" (props.label, props.placeholder, props.inputType) | "instance" (component, variant?, props con los valores de las props del componente) | "vector" (props.path, props.viewBox)
- props.as: etiqueta semántica (button, a, nav, header, main, section, footer, form, ul, li, h1, h2, h3, p, span, label)
- props.bind (en un text dentro de un componente): nombre de la prop del componente que muestra
- layout: display ("flex"|"grid"|"absolute"), direction ("row"|"column"), gap, padding, align, justify ("start"|"center"|"end"|"between"), wrap, columns, width/height (número px, "fill" o "hug"), minWidth, maxWidth, grow; con display absolute en el padre los hijos usan position "absolute", x, y
- style: propiedades CSS en camelCase (background, color, fontSize, fontWeight, lineHeight, borderRadius, border, boxShadow, opacity, textAlign, objectFit…). Valores de token: "{grupo.nombre}".
"#;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    /// Change the design as asked.
    Edit,
    /// A UX critique, with the fixes it suggests as operations.
    Critique,
    /// Fix the accessibility findings given.
    FixA11y,
    /// Look at what a proposal drew (its photos and what the app measured) and fix what is wrong.
    Review,
    /// Look at a designed screen and the page built from it (two photos and what the app measured)
    /// and say what differs. Changes nothing.
    Compare,
}

impl Mode {
    pub fn parse(s: &str) -> Mode {
        match s {
            "critique" => Mode::Critique,
            "a11y" => Mode::FixA11y,
            "review" => Mode::Review,
            "compare" => Mode::Compare,
            _ => Mode::Edit,
        }
    }
}

pub fn system_prompt(mode: Mode) -> String {
    let mut s = String::from(
        "Eres diseñador de producto senior (UX y UI) trabajando dentro de «Diseño», el editor de CodeFlow. \
         El diseño es un árbol de nodos que se renderiza como HTML real con flex y grid, y se exporta a React. \
         No escribes código ni archivos: respondes ÚNICAMENTE con un objeto JSON, sin texto alrededor ni bloques de código, con esta forma:\n",
    );
    s.push_str(ANSWER_SHAPE);
    s.push_str("\n\nReglas:\n\
        - Usa ids nuevos, cortos y únicos (p.ej. \"login-title\") para lo que agregas; usa los ids existentes del documento para lo que cambias.\n\
        - Una pantalla nueva lleva su raíz completa en add_screen; agrega sus hijos dentro de root.children en la misma operación.\n\
        - Reusa los componentes y tokens que ya existen. Un componente nuevo lleva un nombre que diga su papel («Botón primario», «Tarjeta de cita»), nunca el de uno que ya existe. Crea tokens con set_token antes de referenciarlos.\n\
        - Contenido realista y neutro en el idioma de la petición.\n\
        - \"summary\": 1 a 3 frases que dicen qué cambiaste y por qué.\n\
        - Diseñas como alguien con mucha experiencia: cada decisión visual tiene un motivo ligado al producto y a quien lo usa. Antes de escribir operaciones, decide la dirección y la composición; luego construye.\n\
        - \"direction\" va solo cuando los datos lo piden (diseño sin dirección) o la persona pide cambiar el estilo; si no, omítelo. Es Markdown con estas líneas: **Personalidad**, **Para quién**, **Plataforma**, **Paleta** (con su porqué), **Tipografía** (familias y escala), **Geometría** (radios, bordes, sombras), **Densidad**, **Protagonista**, **Decisiones** (3 a 5) y **Evitar** (2 a 4). Los tokens que crees deben corresponder a ella.\n\
        - Si hay una dirección del diseño en los datos, respétala en todo lo que agregues.\n");
    match mode {
        Mode::Edit => s.push_str("- Haz lo que pide la persona. Si hay selección, el cambio es sobre ella salvo que pida otra cosa.\n"),
        Mode::Critique => s.push_str(
            "- Haz una crítica UX de las pantallas indicadas con las heurísticas de abajo. \"summary\" es la crítica en Markdown: lo que funciona, \
             los problemas ordenados por impacto (cada uno con la pantalla y el nodo), y recomendaciones. \
             En \"ops\" van solo los arreglos seguros y concretos de esos problemas; puede ir vacío.\n",
        ),
        Mode::FixA11y => s.push_str(
            "- Corrige los hallazgos de la revisión (accesibilidad y composición) que vienen en los datos, uno por uno, con el menor cambio visual posible \
             (ajusta tokens de color en vez de colores sueltos cuando el problema es de contraste). \"summary\" lista qué arreglaste.\n",
        ),
        Mode::Review => s.push_str(
            "- Ahora revisas, no creas: busca los defectos de la propuesta que se acaba de hacer, como un diseñador senior que revisa el trabajo de otro. \
             Tienes la captura de cada pantalla (imágenes adjuntas: míralas), lo que la app midió, la dirección y el pedido original en los datos. \
             Revisa lo medido y además: ¿se distingue el protagonista?, jerarquía tipográfica, alineación, ritmo de espaciado, contraste, textos pegados o cortados, \
             imágenes rotas o recuadros vacíos, coherencia con la dirección, y si cumple el pedido. \
             \"summary\" es la lista en Markdown de los problemas reales, del más grave al menor, cada uno con su nodo; si está bien, dilo en una línea. \
             En \"ops\" van solo arreglos concretos y locales sobre los nodos que existen (update_node, move_node, add_node, remove_node, set_token); \
             no rehagas la pantalla ni cambies la dirección. Si no hay nada que arreglar, \"ops\" va vacío.\n",
        ),
        Mode::Compare => s.push_str(
            "- Ahora comparas, no diseñas. Tienes dos imágenes adjuntas: la PRIMERA es la pantalla diseñada, la SEGUNDA es la página real que se construyó a partir de ella, \
             las dos al mismo ancho. En los datos viene lo que la app ya midió (textos, colores, tipografía, tamaños, controles): no lo repitas. \
             Mira lo que una medición no dice: iconos o imágenes distintos o ausentes, orden y alineación de los bloques, ritmo de espaciado, \
             elementos que sobran o faltan, estados (vacío, error, cargando) que se ven en una y no en la otra, recortes y desbordes. \
             \"summary\" es la lista en Markdown de las diferencias que se ven, de la más grave a la menor, cada una diciendo dónde está en la página \
             y cómo se ve en el diseño; si la página coincide con el diseño, dilo en una línea. No inventes diferencias para llenar la lista. \
             \"ops\" va SIEMPRE vacío: la comparación no cambia el diseño.\n",
        ),
    }
    s.push_str(OPS_REFERENCE);
    // The skills go inline, short, so every engine has them, a local model included.
    for (name, text) in SKILLS {
        let text = if text.is_empty() { super::fonts::for_prompt() } else { text.to_string() };
        s.push_str(&format!("\n=== {name} ===\n{text}"));
    }
    s
}

/// The document (or its outline), the selection and anything the app measured, for stdin.
pub fn payload(doc: &DesignDoc, name: &str, screen: Option<&str>, selection: &[String], extra: &str) -> String {
    let mut out = format!("=== DISEÑO: {name} ===\n");
    let full = serde_json::to_string(doc).unwrap_or_default();
    if full.len() <= FULL_DOC_CHARS {
        out.push_str(&full);
    } else {
        // Tokens and components in full, the other screens as names, the active one whole.
        let outline = serde_json::json!({
            "tokens": doc.tokens,
            "components": doc.components.iter().map(|c| serde_json::json!({ "id": c.id, "name": c.name, "props": c.props, "variants": c.variants.keys().collect::<Vec<_>>() })).collect::<Vec<_>>(),
            "pages": doc.pages.iter().map(|p| serde_json::json!({
                "id": p.id, "name": p.name,
                "screens": p.screens.iter().map(|s| if Some(s.id.as_str()) == screen { serde_json::to_value(s).unwrap_or_default() } else { serde_json::json!({ "id": s.id, "name": s.name, "width": s.width, "rootId": s.root.id }) }).collect::<Vec<_>>(),
            })).collect::<Vec<_>>(),
            "flows": doc.flows,
        });
        out.push_str("(documento grande: las demás pantallas van solo con su nombre)\n");
        out.push_str(&outline.to_string());
    }
    if let Some(s) = screen.and_then(|id| doc.screen(id)) {
        let empty = if s.root.children.is_empty() { ", vacía" } else { "" };
        out.push_str(&format!("\n\n=== PANTALLA ACTIVA ===\n{} ({}, {}px{empty}, raíz {})", s.name, s.id, s.width, s.root.id));
    }
    out.push_str(&direction_note(doc));
    if !selection.is_empty() {
        out.push_str("\n\n=== SELECCIÓN ===\n");
        for id in selection {
            if let Some(n) = doc.find(id) {
                out.push_str(&format!("{id}: {}\n", serde_json::to_string(n).unwrap_or_default().chars().take(6000).collect::<String>()));
            }
        }
    }
    if !extra.trim().is_empty() {
        out.push_str(&format!("\n\n=== DATOS ===\n{extra}"));
    }
    out
}

/// What the model is told about the design's art direction: the one it has, or — with none and the
/// tokens still a new design's — that it is to give the product its own look.
fn direction_note(doc: &DesignDoc) -> String {
    if !doc.direction.trim().is_empty() {
        return format!("\n\n=== DIRECCIÓN DEL DISEÑO ===\n{}", doc.direction.trim());
    }
    let mut out = String::from("\n\n=== DIRECCIÓN DEL DISEÑO ===\n(ninguna todavía: devuelve \"direction\" con la de este producto.)");
    if doc.starter_tokens() {
        out.push_str(
            "\nLos tokens actuales son los provisionales de un diseño nuevo, no una decisión: define con set_token la paleta (claro y oscuro), \
             las fuentes (display y body), la escala de tamaños, los espaciados, los radios y las sombras propios de este producto. \
             Conserva los nombres semánticos existentes y agrega los que necesites.",
        );
    }
    out
}

#[derive(Debug, Deserialize)]
struct Answer {
    #[serde(default)]
    summary: String,
    #[serde(default)]
    direction: Option<String>,
    #[serde(default)]
    ops: Vec<Value>,
}

/// The operations of an answer, each tried on a copy of the document. An operation that does not
/// parse is reported with the others that fail, not dropped in silence.
#[derive(Debug, Clone)]
pub struct Parsed {
    pub summary: String,
    pub ops: Vec<Op>,
    pub outcomes: Vec<Outcome>,
    pub unreadable: Vec<String>,
}

pub fn parse(text: &str, doc: &DesignDoc) -> Result<Parsed, String> {
    let answer: Answer = serde_json::from_str(text.trim()).map_err(|e| e.to_string())?;
    let mut ops = Vec::new();
    let mut unreadable = Vec::new();
    // The direction rides as the first operation, so it is accepted (or not) with the rest.
    if let Some(direction) = answer.direction.as_deref().map(str::trim).filter(|d| !d.is_empty()) {
        ops.push(Op::SetDirection { direction: direction.to_string() });
    }
    for raw in answer.ops {
        let kind = raw.get("op").and_then(Value::as_str).unwrap_or("?").to_string();
        match serde_json::from_value::<Op>(raw) {
            Ok(op) => ops.push(op),
            Err(e) => unreadable.push(format!("{kind}: {e}")),
        }
    }
    let outcomes = doc.clone().apply(&ops);
    Ok(Parsed { summary: answer.summary.trim().to_string(), ops, outcomes, unreadable })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_answer_is_parsed_and_tried_on_a_copy() {
        let doc = DesignDoc::starter("Inicio");
        let root = doc.pages[0].screens[0].root.id.clone();
        let text = format!(
            r#"{{ "summary": "Agregué un título.", "ops": [
                {{ "op": "add_node", "parent": "{root}", "node": {{ "id": "t", "type": "text", "props": {{ "text": "Hola" }} }} }},
                {{ "op": "add_node", "parent": "nope", "node": {{ "type": "text" }} }},
                {{ "op": "paint_it_red" }}
            ] }}"#
        );
        let p = parse(&text, &doc).unwrap();
        assert_eq!(p.summary, "Agregué un título.");
        assert_eq!(p.ops.len(), 2);
        assert_eq!(p.outcomes.iter().map(|o| o.ok).collect::<Vec<_>>(), [true, false]);
        assert_eq!(p.unreadable.len(), 1);
        assert!(doc.find("t").is_none(), "the document itself is untouched");
        assert!(parse("no es json", &doc).is_err());
    }

    #[test]
    fn the_prompt_names_every_operation_and_a_large_document_goes_as_an_outline() {
        let s = system_prompt(Mode::Critique);
        for op in ["add_screen", "update_node", "set_token", "make_component", "set_interactions", "add_flow"] {
            assert!(s.contains(op), "{op}");
        }
        assert!(s.contains("Accesibilidad") && s.contains("Markdown"));

        let mut doc = DesignDoc::starter("A");
        let page = doc.pages[0].id.clone();
        for i in 0..200 {
            let mut screen = super::super::doc::Screen::blank(&format!("S{i}"), 390);
            screen.root.props.insert("text".into(), Value::String("x".repeat(400)));
            doc.apply(&[Op::AddScreen { page: page.clone(), screen, index: None }]);
        }
        let active = doc.pages[0].screens[3].id.clone();
        let p = payload(&doc, "A", Some(&active), &[], "");
        assert!(p.contains("documento grande"));
        assert!(p.len() < 60_000);
        assert!(p.contains("PANTALLA ACTIVA"));
    }
}

#[cfg(test)]
mod prompt_tests {
    use super::*;

    /// Every engine reads the whole prompt on every turn, a small local model too: it stays short.
    #[test]
    fn the_prompt_stays_short() {
        let n = system_prompt(Mode::Edit).chars().count();
        assert!(n < 16_000, "{n} caracteres");
    }

    #[test]
    fn a_new_design_is_asked_for_a_direction_of_its_own() {
        let mut doc = DesignDoc::starter("Prueba");
        let data = payload(&doc, "Prueba", None, &[], "");
        assert!(data.contains("ninguna todavía") && data.contains("provisionales"), "{data}");
        doc.direction = "**Personalidad:** sobria".into();
        let data = payload(&doc, "Prueba", None, &[], "");
        assert!(data.contains("**Personalidad:** sobria") && !data.contains("provisionales"), "{data}");
    }

    #[test]
    fn the_direction_comes_as_the_first_operation() {
        let doc = DesignDoc::starter("Prueba");
        let parsed = parse(r##"{ "summary": "ok", "direction": "**Personalidad:** cálida", "ops": [ { "op": "set_token", "group": "color", "name": "primary", "value": "#c2410c" } ] }"##, &doc).unwrap();
        assert!(matches!(&parsed.ops[0], Op::SetDirection { direction } if direction.contains("cálida")));
        assert!(parsed.outcomes.iter().all(|o| o.ok));
        let mut applied = doc.clone();
        applied.apply(&parsed.ops);
        assert!(applied.direction.contains("cálida") && !applied.starter_tokens());
    }
}
