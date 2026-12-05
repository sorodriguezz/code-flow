//! The design bench: the same short requests, on the **real** engines of this computer, each answer
//! applied to a fresh design and saved, so what the prompts and rules produce can be looked at, and
//! compared before and after a change. Nothing here runs by itself: the test is `#[ignore]` and
//! spends the plan of whoever runs it.
//!
//! ```text
//! CODEFLOW_DESIGN_BENCH=claude:,codex: CODEFLOW_DESIGN_BENCH_OUT=/tmp/bench/antes \
//!   cargo test --lib design::bench -- --ignored --nocapture
//! ```
//!
//! The visual review the panel runs on every proposal (`visualReview.ts`) has its own step, on a
//! bench already drawn and photographed: each answer, its light photos and their measures go to the
//! same engine in review mode, and the fixed design is written to a new folder to draw and compare.
//!
//! ```text
//! CODEFLOW_DESIGN_BENCH_REVIEW=/tmp/bench/despues CODEFLOW_DESIGN_BENCH_OUT=/tmp/bench/revisado \
//!   cargo test --lib design::bench::design_bench_review -- --ignored --nocapture
//! ```
//!
//! `CODEFLOW_DESIGN_BENCH` is a comma-separated list of `provider:model` (an empty model: the CLI's
//! default). `CODEFLOW_DESIGN_BENCH_ONLY` keeps the requests whose key contains it. Each run writes
//! `<out>/<key>/<provider>.json`; `src/__bench__/designShots.test.tsx` and
//! `scripts/design-bench/shots.mjs` draw and photograph them.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Instant;

use serde_json::json;

use super::ai as design_ai;
use super::doc::DesignDoc;

/// Short, as people write them: what the rules and the model make of little.
pub const REQUESTS: [(&str, &str); 12] = [
    ("turnario", "haz un diseño de turnario con calendario incluido con un diseño moderno"),
    ("onboarding", "onboarding de una app móvil para ahorrar dinero"),
    ("dashboard", "dashboard de ventas para una tienda online"),
    ("landing", "landing page para una app de meditación"),
    ("formulario", "formulario para solicitar un crédito hipotecario"),
    ("checkout", "checkout de un ecommerce de zapatillas, en móvil"),
    ("ajustes", "pantalla de ajustes de cuenta"),
    ("pacientes", "lista de pacientes con filtros para una clínica"),
    ("perfil", "perfil de un freelancer con su portafolio"),
    ("vacio", "estado vacío de una bandeja de mensajes"),
    ("editorial", "portada de una revista digital de cultura"),
    ("sueno", "app para registrar el sueño y el ánimo, móvil"),
];

async fn one(provider: String, model: String, key: &str, ask: &str, out: &Path) -> String {
    let doc = DesignDoc::starter(key);
    let screen = doc.screens().next().map(|s| s.id.clone());
    let config = {
        let db = crate::db::init_scratch().expect("scratch db");
        let conn = db.0.lock().unwrap();
        crate::commands::claude_cmd::load_ai_config_as(&conn, &provider, &model, crate::ai_accounts::Choice::Auto, Some(crate::commands::claude_cmd::AiTask::Design), None)
            .expect("engine")
    };
    let system = design_ai::system_prompt(design_ai::Mode::Edit);
    let data = design_ai::payload(&doc, key, screen.as_deref(), &[], "");
    let started = Instant::now();
    let answer = crate::ai::design_turn(&*config.engine, &config.binary, &config.model, &system, ask, &data, &[], None).await;
    let seconds = started.elapsed().as_secs();
    let record = match answer.and_then(|text| design_ai::parse(&text, &doc).map(|p| (p, text))) {
        Ok((parsed, text)) => {
            let mut applied = doc.clone();
            let outcomes = applied.apply(&parsed.ops);
            let failed: Vec<_> = outcomes.iter().filter(|o| !o.ok).map(|o| json!({ "index": o.index, "error": o.error })).collect();
            json!({
                "key": key, "ask": ask, "provider": provider, "model": model, "seconds": seconds,
                "summary": parsed.summary, "ops": parsed.ops.len(), "failed": failed, "unreadable": parsed.unreadable,
                "doc": applied, "answerChars": text.len(),
            })
        }
        Err(error) => json!({ "key": key, "ask": ask, "provider": provider, "model": model, "seconds": seconds, "error": error }),
    };
    let dir = out.join(key);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join(format!("{provider}.json")), serde_json::to_string_pretty(&record).unwrap()).unwrap();
    let line = match record.get("error") {
        Some(e) => format!("✘ {key} · {provider}: {e}"),
        None => format!("✔ {key} · {provider}: {}s, {} ops, {} fallidas", seconds, record["ops"], record["failed"].as_array().map(Vec::len).unwrap_or(0)),
    };
    eprintln!("{line}");
    line
}

/// What the photos measured, short, as `visualReview.ts` sends it: per light photo of this engine.
fn measured(folder: &Path, provider: &str, report: &serde_json::Value) -> (Vec<serde_json::Value>, Vec<String>) {
    let mut out = Vec::new();
    let mut images = Vec::new();
    for shot in report.as_array().into_iter().flatten().filter(|s| s["mode"] == "light").take(3) {
        let screen = shot["screen"].as_str().unwrap_or_default();
        let html = std::fs::read_to_string(folder.join(format!("{provider}.{screen}.light.html"))).unwrap_or_default();
        let id = html.split("data-screen-id=\"").nth(1).and_then(|r| r.split('"').next()).unwrap_or_default().to_string();
        let width = html.split("body{width:").nth(1).and_then(|r| r.split("px").next()).unwrap_or_default().to_string();
        let r = &shot["report"];
        let findings: Vec<_> = r["findings"].as_array().into_iter().flatten().take(30).cloned().collect();
        out.push(json!({
            "pantalla": format!("{id} ({width}px)"),
            "hallazgos": findings,
            "tamañosDeTexto": r["sizes"],
            "jerarquíaPlana": format!("{}% del texto en el tamaño más usado", (r["flatness"].as_f64().unwrap_or(0.0) * 100.0).round()),
        }));
        let png = folder.join(format!("{provider}.{screen}.light.png"));
        if png.is_file() {
            images.push(png.to_string_lossy().to_string());
        }
    }
    (out, images)
}

async fn review_one(from: PathBuf, out: PathBuf, key: String, provider: String, report: serde_json::Value) -> String {
    let folder = from.join(&key);
    let record: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(folder.join(format!("{provider}.json"))).unwrap()).unwrap();
    let Some(doc) = record.get("doc").and_then(|d| serde_json::from_value::<DesignDoc>(d.clone()).ok()) else {
        return format!("– {key} · {provider}: sin diseño que revisar");
    };
    let model = record["model"].as_str().unwrap_or_default().to_string();
    let config = {
        let db = crate::db::init_scratch().expect("scratch db");
        let conn = db.0.lock().unwrap();
        crate::commands::claude_cmd::load_ai_config_as(&conn, &provider, &model, crate::ai_accounts::Choice::Auto, Some(crate::commands::claude_cmd::AiTask::Design), None)
            .expect("engine")
    };
    let (medido, images) = measured(&folder, &provider, &report);
    let extra = serde_json::to_string_pretty(&json!({ "pedido": record["ask"], "resumenDeLaPropuesta": record["summary"], "medido": medido })).unwrap();
    let attachments: Vec<crate::ai::AiAttachment> = images
        .iter()
        .map(|p| crate::ai::AiAttachment { name: Path::new(p).file_name().unwrap().to_string_lossy().to_string(), path: p.clone(), is_image: true })
        .collect();
    let screen = doc.screens().find(|s| !s.root.children.is_empty()).or_else(|| doc.screens().next()).map(|s| s.id.clone());
    let system = design_ai::system_prompt(design_ai::Mode::Review);
    let data = design_ai::payload(&doc, &key, screen.as_deref(), &[], &extra);
    let started = Instant::now();
    let answer = crate::ai::design_turn(&*config.engine, &config.binary, &config.model, &system, "Revisa la propuesta y arregla lo que esté mal.", &data, &attachments, None).await;
    let seconds = started.elapsed().as_secs();
    let mut next = record.clone();
    let line = match answer.and_then(|text| design_ai::parse(&text, &doc)) {
        Ok(parsed) => {
            let mut fixed = doc.clone();
            let outcomes = fixed.apply(&parsed.ops);
            let failed = outcomes.iter().filter(|o| !o.ok).count();
            next["doc"] = serde_json::to_value(&fixed).unwrap();
            next["review"] = json!({ "summary": parsed.summary, "ops": parsed.ops.len(), "failed": failed, "seconds": seconds, "images": images.len() });
            format!("✔ {key} · {provider}: {seconds}s, {} arreglos, {failed} fallidos, {} fotos", parsed.ops.len(), images.len())
        }
        Err(error) => {
            next["review"] = json!({ "error": error, "seconds": seconds });
            format!("✘ {key} · {provider}: {error}")
        }
    };
    let dir = out.join(&key);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join(format!("{provider}.json")), serde_json::to_string_pretty(&next).unwrap()).unwrap();
    eprintln!("{line}");
    line
}

#[tokio::test(flavor = "multi_thread")]
#[ignore]
async fn design_bench_review() {
    let from = PathBuf::from(std::env::var("CODEFLOW_DESIGN_BENCH_REVIEW").expect("CODEFLOW_DESIGN_BENCH_REVIEW=<banco ya fotografiado>"));
    let out = PathBuf::from(std::env::var("CODEFLOW_DESIGN_BENCH_OUT").expect("CODEFLOW_DESIGN_BENCH_OUT=<carpeta>"));
    let report: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(from.join("report.json")).expect("report.json: corre antes shots.mjs")).unwrap();
    let slots = Arc::new(tokio::sync::Semaphore::new(4));
    let mut runs = Vec::new();
    for (key, engines) in report.as_object().into_iter().flatten() {
        for (provider, shots) in engines.as_object().into_iter().flatten() {
            let (slots, from, out, key, provider, shots) = (slots.clone(), from.clone(), out.clone(), key.clone(), provider.clone(), shots.clone());
            runs.push(tokio::spawn(async move {
                let _slot = slots.acquire().await.unwrap();
                review_one(from, out, key, provider, shots).await
            }));
        }
    }
    let mut lines = Vec::new();
    for r in runs {
        lines.push(r.await.unwrap());
    }
    eprintln!("\n{}", lines.join("\n"));
}

#[tokio::test(flavor = "multi_thread")]
#[ignore]
async fn design_bench() {
    let engines: Vec<(String, String)> = std::env::var("CODEFLOW_DESIGN_BENCH")
        .expect("CODEFLOW_DESIGN_BENCH=claude:,codex:")
        .split(',')
        .filter(|s| !s.trim().is_empty())
        .map(|s| {
            let (p, m) = s.trim().split_once(':').unwrap_or((s.trim(), ""));
            (p.to_string(), m.to_string())
        })
        .collect();
    let out = PathBuf::from(std::env::var("CODEFLOW_DESIGN_BENCH_OUT").expect("CODEFLOW_DESIGN_BENCH_OUT=<carpeta>"));
    let only = std::env::var("CODEFLOW_DESIGN_BENCH_ONLY").unwrap_or_default();
    // A few at a time: each is a whole CLI turn, and the plan has its own limits.
    let slots = Arc::new(tokio::sync::Semaphore::new(4));
    let mut runs = Vec::new();
    for (key, ask) in REQUESTS.iter().filter(|(k, _)| only.is_empty() || only.split(',').any(|o| k.contains(o.trim()))) {
        for (provider, model) in &engines {
            let (slots, out, provider, model) = (slots.clone(), out.clone(), provider.clone(), model.clone());
            runs.push(tokio::spawn(async move {
                let _slot = slots.acquire().await.unwrap();
                one(provider, model, key, ask, &out).await
            }));
        }
    }
    let mut lines = Vec::new();
    for r in runs {
        lines.push(r.await.unwrap());
    }
    eprintln!("\n{}", lines.join("\n"));
}
