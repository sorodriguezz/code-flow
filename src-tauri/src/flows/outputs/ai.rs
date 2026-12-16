//! What the AI nodes give (and the knowledge and memory nodes that answer like them).
//!
//! Read off the executors (`nodes::ai`, `nodes::ai::{agents, extra}`, `nodes::llm`, `nodes::vision`,
//! `nodes::transcribe`, `nodes::knowhow`, `nodes::integrations`): a key that only appears now and then
//! (an engine's account, a file list when an agent left files) is in the sample so that reading it is
//! not flagged as a mistake.

#[allow(unused_imports)]
use serde_json::{json, Map, Value};

#[allow(unused_imports)]
use super::{answer_sample, at_path, s, schema_sample, typed_sample, usage, Out};

/// What a node of this family gives, or `None` for a type it does not own.
pub(super) fn of(type_id: &str, params: &Value, input: &Out) -> Option<Out> {
    #[allow(unused_variables)]
    let _ = (params, input);
    Some(match type_id {
        // ------------------------------------------------------------------ AI
        "ai.agent" => {
            // `sessionId` and `account` come whenever the engine reports them, not only with «continue».
            let mut meta = json!({"sessionId": "…", "engine": "claude", "model": "…", "account": "…", "usage": usage(), "durationMs": 4200});
            if s(params, "runAs") == "rosterAgent" {
                meta["agent"] = json!("…");
            }
            if s(params, "access") == "edit" && s(params, "workIn") != "temp" {
                meta["changedFiles"] = json!(["src/app.ts"]);
                meta["repository"] = json!("/ruta/al/repo");
            }
            ai_answer(params, input, meta)
        }
        "ai.local" => {
            let mut meta = json!({"engine": "local", "server": "ollama", "model": "…", "usage": usage(), "cut": false, "durationMs": 1800});
            if has_list(params, "toolFlows") {
                meta["toolCalls"] = json!([]);
            }
            ai_answer(params, input, meta)
        }
        "ai.api" => {
            let provider = provider_word(s(params, "apiProvider"));
            let mut meta = json!({"engine": provider, "provider": provider, "model": "…", "usage": usage(), "cut": false, "durationMs": 1800});
            if has_list(params, "toolFlows") {
                meta["toolCalls"] = json!([]);
            }
            ai_answer(params, input, meta)
        }
        "ai.classify" => {
            let multiple = params.get("multiple").and_then(Value::as_bool) == Some(true);
            let target = match s(params, "target").trim() {
                "" if multiple => "categories",
                "" => "category",
                target => target,
            };
            let first = params
                .get("categories")
                .and_then(Value::as_array)
                .and_then(|list| list.iter().find_map(|c| c.get("name").and_then(Value::as_str).filter(|n| !n.trim().is_empty())))
                .unwrap_or("…categoría")
                .to_string();
            let value = if multiple { json!([first]) } else { json!(first) };
            Out::over(input, at_path(target, value))
        }
        "ai.extract" => {
            let fields = field_sample(params);
            match s(params, "target").trim() {
                "" => Out::over(input, fields),
                target => Out::over(input, at_path(target, fields)),
            }
        }
        "ai.summarize" => {
            let target = match s(params, "target").trim() {
                "" => "summary",
                target => target,
            };
            let mut fields = at_path(target, json!("…resumen"));
            fields["ai"] = cli_meta(2100);
            Out::over(input, fields)
        }
        "ai.vision" => {
            let target = match s(params, "target").trim() {
                "" => "vision",
                target => target,
            };
            let answer = if s(params, "visionTask") == "visionExtract" { field_sample(params) } else { json!("…texto de la imagen") };
            let meta = match s(params, "visionEngine") {
                "visionApi" => json!({"engine": provider_word(s(params, "apiProvider")), "model": "…", "usage": usage(), "durationMs": 2400}),
                "visionLocal" => json!({"engine": "local", "server": "ollama", "model": "…", "durationMs": 3100}),
                // macOS' Vision answers with its pages; tesseract elsewhere does not.
                "visionSystem" => json!({"engine": "system", "pages": 1, "durationMs": 900}),
                _ => cli_meta(3000),
            };
            let mut fields = at_path(target, answer);
            fields["ai"] = meta;
            Out::over(input, fields)
        }
        "ai.transcribe" => {
            let target = match s(params, "target").trim() {
                "" => "transcript",
                target => target,
            };
            let mut fields = at_path(target, json!("…texto transcrito"));
            if params.get("timestamps").and_then(Value::as_bool) == Some(true) {
                fields["segments"] = json!([{"start": 0.0, "end": 4.2, "text": "…"}]);
            }
            let engine = match s(params, "transcribeEngine") {
                "" => "openaiApi",
                engine => engine,
            };
            fields["ai"] = json!({"engine": engine, "model": "…", "language": "es", "durationMs": 5200});
            Out::over(input, fields)
        }
        "ai.guard" => {
            // Its first output is the items that passed; the second (blocked) has the same shape.
            Out::over(
                input,
                json!({"guard": {
                    "passed": true,
                    "violations": [{"check": "guardInjection", "reason": "…", "by": "rules"}],
                    "redacted": "…texto con los datos ocultos",
                    "checkedBy": {"engine": "claude", "model": "…"},
                }}),
            )
        }
        // The node runs JavaScript a model wrote once from «Qué cambiar»: what it returns is that code's.
        "ai.transform" => Out::open(),
        "ai.compare" => {
            let row = |label: &str| json!({"label": label, "engine": "claude", "model": "…", "text": "…respuesta", "durationMs": 3400, "usage": usage()});
            let mut fields = json!({"prompt": "…", "answers": [row("A"), row("B")], "durationMs": 3600});
            if s(params, "judge") == "judgeByEngine" {
                fields["winner"] = row("A");
                fields["reason"] = json!("…por qué ganó");
                fields["ranking"] = json!(["A", "B"]);
                fields["judge"] = json!({"engine": "codex", "model": "…"});
            }
            kept_or_own(params, input, fields)
        }
        "ai.agents" => kept_or_own(params, input, agents_item(params)),
        "ai.orchestrator" => {
            let mut item = json!({
                "text": "…respuesta final",
                "rounds": 2,
                "calls": [{"round": 1, "to": "…ayudante", "task": "…encargo", "durationMs": 5200, "text": "…lo que entregó", "folder": "ayudante"}],
                "engine": "claude", "model": "…", "account": "…", "usage": usage(), "durationMs": 26000,
            });
            if s(params, "runAs") == "rosterAgent" {
                item["lead"] = json!("…");
            }
            if desk(params) {
                item["folder"] = json!("/ruta/de/la/mesa");
                item["files"] = json!(["ayudante/entrega.md"]);
            }
            Out::item(item)
        }
        "ai.team" => Out::item(json!({
            "runId": "…", "team": "…equipo", "title": "…", "status": "done", "reason": "",
            "summary": "…última decisión del equipo",
            "work": [{"title": "…tarea", "member": "…", "kind": "task", "status": "done", "output": "…", "error": ""}],
            "repos": [{"name": "…repo", "target": "main", "branch": "team/…", "status": "merged", "error": ""}],
        })),
        "ai.chat" => {
            let fields = if params.get("waitReply").and_then(Value::as_bool) == Some(false) {
                json!({"conversationId": "…", "created": false, "sent": true})
            } else {
                json!({"conversationId": "…", "created": false, "text": "…respuesta", "reply": "…respuesta", "provider": "claude", "model": "…", "responseTimeMs": 8200})
            };
            kept_or_own(params, input, fields)
        }
        "ai.image" => {
            let file = json!({"$file": true, "path": "/ruta/imagen.png", "name": "imagen.png", "mimeType": "image/png", "size": 524288});
            let mut fields = json!({"file": file, "path": "/ruta/imagen.png", "provider": provider_word(s(params, "imageProvider")), "model": "…", "prompt": "…", "revisedPrompt": "…", "durationMs": 9000});
            if params.get("imageCount").and_then(Value::as_f64).unwrap_or(1.0) > 1.0 {
                fields["files"] = json!([file]);
            }
            kept_or_own(params, input, fields)
        }
        "ai.speech" => {
            let engine = match s(params, "speechEngine") {
                "" => "systemVoice",
                engine => engine,
            };
            let mut fields = if s(params, "savePath").trim().is_empty() {
                json!({"spoken": true})
            } else {
                json!({"path": "/ruta/voz.mp3", "file": {"$file": true, "path": "/ruta/voz.mp3", "name": "voz.mp3", "mimeType": "audio/mpeg", "size": 48000}})
            };
            fields["engine"] = json!(engine);
            fields["characters"] = json!(120);
            fields["durationMs"] = json!(1500);
            kept_or_own(params, input, fields)
        }
        "ai.embed" => {
            let target = match s(params, "targetField").trim() {
                "" => "embedding",
                target => target,
            };
            let mut fields = at_path(target, json!([0.012, -0.034, 0.051]));
            fields["dimensions"] = json!(1536);
            Out::over(input, fields)
        }
        "ai.vectors" => match s(params, "vectorOp") {
            "vectorQuery" => Out::item(json!({
                "query": "…pregunta", "collection": "…",
                "matches": [{"id": "…", "text": "…fragmento", "score": 0.82, "metadata": {}}],
                "context": "…fragmentos unidos",
            })),
            "vectorDelete" => Out::item(json!({"collection": "…", "deleted": 2, "all": false, "ids": ["…"]})),
            _ => Out::item(json!({"collection": "…", "stored": 3, "ids": ["…#1", "…#2", "…#3"], "dimensions": 1536})),
        },

        // ------------------------------------------------------------------ what CodeFlow knows
        "app.knowledge" => Out::item(json!({
            "source": "repo", "label": "…repo", "path": "docs/reembolsos.md", "startLine": 12, "endLine": 40,
            "heading": "…", "snippet": "…pasaje", "score": 0.74, "title": "…", "commit": "a1b2c3d",
            "indexedAt": 1765843200000_i64, "matchedBy": "hybrid", "rank": 1, "query": "…pregunta",
        })),
        "app.memory" => {
            let memory = json!({
                "id": "…", "scope": "project", "workspaceId": "…", "projectId": "…", "kind": "fact",
                "title": "…", "body": "…lo que se recuerda", "status": "approved", "source": "user",
                "createdAt": 1765843200000_i64, "updatedAt": 1765843200000_i64,
            });
            if s(params, "memoryOp") == "memoryPropose" {
                // Proposed: the new memory (a candidate) under `memory`, and nothing else.
                Out::item(json!({"memory": memory}))
            } else {
                // `ai_memory::Memory` as stored: the main keys here, and more (anchors, review…) besides.
                Out { sample: Some(memory), closed: false }
            }
        }
        "app.aiUsage" => {
            let group = match s(params, "usageGroup") {
                "byModel" => json!({"provider": "claude", "model": "…", "runs": 12, "tokens": 48000, "cost_usd": 0.42, "costed_runs": 12}),
                "byTask" => json!({"task": "flows", "runs": 12, "tokens": 48000, "cost_usd": 0.42, "costed_runs": 12}),
                _ => json!({"provider": "claude", "runs": 12, "input_tokens": 40000, "output_tokens": 8000, "cache_read_tokens": 0,
                            "cache_write_tokens": 0, "cost_usd": 0.42, "costed_runs": 12}),
            };
            let mut item = json!({"periodHours": 168, "runs": 12, "tokens": 48000, "costUsd": 0.42, "groups": [group], "since": "2026-01-01T00:00:00Z"});
            if params.get("includeQuota").and_then(Value::as_bool) != Some(false) {
                item["quota"] = json!([]);
            }
            Out::item(item)
        }

        _ => return None,
    })
}

/// An AI node's answer — `text`, `data` when it answers in fields, and how it ran — written over the
/// item it got when «Conservar la entrada» is on.
pub(super) fn ai_answer(params: &Value, input: &Out, meta: Value) -> Out {
    let mut answer = Map::new();
    answer.insert("text".into(), json!("…respuesta del modelo"));
    if let Some(data) = answer_sample(params) {
        answer.insert("data".into(), data);
    }
    if let Value::Object(meta) = meta {
        answer.extend(meta);
    }
    kept_or_own(params, input, Value::Object(answer))
}

/// `fields` on their own, or written over the item the node got with «Conservar la entrada»
/// (`nodes::answer_over_input`).
fn kept_or_own(params: &Value, input: &Out, fields: Value) -> Out {
    if params.get("keepInput").and_then(Value::as_bool) == Some(true) {
        Out::over(input, fields)
    } else {
        Out::item(fields)
    }
}

/// What a CLI engine's call adds (`Reply::stamp`), as the shortcuts nest it under `ai`.
fn cli_meta(ms: u64) -> Value {
    json!({"engine": "claude", "model": "…", "account": "…", "usage": usage(), "durationMs": ms})
}

/// The object the answer fields (`schemaFields`) describe, field by field.
fn field_sample(params: &Value) -> Value {
    let mut fields = Map::new();
    for field in params.get("schemaFields").and_then(Value::as_array).into_iter().flatten() {
        let name = field.get("name").and_then(Value::as_str).unwrap_or_default().trim();
        if !name.is_empty() {
            fields.insert(name.to_string(), typed_sample(field.get("type").and_then(Value::as_str).unwrap_or("string"), name));
        }
    }
    Value::Object(fields)
}

fn has_list(params: &Value, key: &str) -> bool {
    params.get(key).and_then(Value::as_array).is_some_and(|list| !list.is_empty())
}

/// A provider as `nodes::llm::provider_id` writes it into the item.
fn provider_word(raw: &str) -> &str {
    match raw {
        "" | "openaiApi" => "openai",
        other => other,
    }
}

/// Whether agents work at the node's desk (the run's own folder), where each leaves files of its own.
fn desk(params: &Value) -> bool {
    matches!(s(params, "workIn"), "" | "temp")
}

/// «Agentes en paralelo»: one agent's row (`agents::row_of`), or the answers joined as «Combinar» says.
fn agents_item(params: &Value) -> Value {
    let row = |name: &str| {
        let mut row = json!({"agent": name, "role": "…", "text": "…respuesta", "engine": "claude", "model": "…", "usage": usage(), "durationMs": 5200});
        if let Some(data) = answer_sample(params) {
            row["data"] = data;
        }
        if desk(params) {
            row["folder"] = json!("/ruta/de/la/mesa/agente");
            row["files"] = json!(["entrega.md"]);
        }
        row
    };
    if s(params, "mode") == "perItem" {
        return row("…agente");
    }
    let answers = json!([row("…agente A"), row("…agente B")]);
    let mut item = match s(params, "combine") {
        "firstAnswer" => row("…agente A"),
        "majority" => {
            let mut item = json!({"text": "…respuesta más votada", "votes": 2, "of": 3, "unanimous": false,
                                  "tally": [{"answer": "…", "votes": 2, "agents": ["…agente A", "…agente B"]}], "answers": answers});
            if let Some(data) = answer_sample(params) {
                item["data"] = data;
            }
            item
        }
        "judgeByAgent" => json!({"text": "…respuesta final del juez", "answers": answers, "winner": "…agente A", "reason": "…",
                                 "judge": {"agent": "…juez", "engine": "claude", "model": "…"}}),
        _ => json!({"text": "## …agente A\n…\n\n## …agente B\n…", "answers": answers}),
    };
    item["durationMs"] = json!(31000);
    item
}

#[cfg(test)]
mod tests {
    use super::super::of;
    use super::*;

    fn keys(out: &Out) -> Vec<String> {
        let mut keys: Vec<String> = out.sample.as_ref().and_then(Value::as_object).map(|m| m.keys().cloned().collect()).unwrap_or_default();
        keys.sort();
        keys
    }

    #[test]
    fn several_agents_give_what_their_combination_says() {
        let all = of("ai.agents", &json!({}), &Out::open());
        assert!(all.closed);
        assert_eq!(keys(&all), ["answers", "durationMs", "text"]);
        let vote = of("ai.agents", &json!({"combine": "majority", "output": "json", "schemaFields": [{"name": "ok", "type": "boolean"}]}), &Out::open());
        let vote = vote.sample.unwrap();
        assert_eq!(vote["data"], json!({"ok": true}));
        assert!(vote.get("votes").is_some() && vote.get("tally").is_some());
        let each = of("ai.agents", &json!({"mode": "perItem", "workIn": "project"}), &Out::open()).sample.unwrap();
        assert!(each.get("agent").is_some() && each.get("files").is_none(), "off the desk an agent leaves no files");
    }

    #[test]
    fn answers_that_used_to_replace_the_item_can_keep_it() {
        let input = Out::item(json!({"ticket": "T-1"}));
        for type_id in ["ai.compare", "ai.agents", "ai.chat", "ai.image", "ai.speech"] {
            let own = of(type_id, &json!({}), &input).sample.unwrap();
            assert!(own.get("ticket").is_none(), "{type_id} without «keep input» is the answer alone");
            let kept = of(type_id, &json!({"keepInput": true}), &input);
            assert!(kept.closed, "{type_id}: a closed input keeps it closed");
            assert_eq!(kept.sample.unwrap()["ticket"], json!("T-1"), "{type_id}");
        }
    }

    #[test]
    fn a_judge_adds_its_verdict() {
        let plain = of("ai.compare", &json!({}), &Out::open()).sample.unwrap();
        assert!(plain.get("winner").is_none());
        let judged = of("ai.compare", &json!({"judge": "judgeByEngine"}), &Out::open()).sample.unwrap();
        assert_eq!(judged["ranking"], json!(["A", "B"]));
        assert!(judged["winner"].get("text").is_some(), "the winner is the whole answer row");
    }

    #[test]
    fn the_vector_store_gives_what_each_operation_does() {
        assert_eq!(keys(&of("ai.vectors", &json!({}), &Out::open())), ["collection", "dimensions", "ids", "stored"]);
        assert_eq!(keys(&of("ai.vectors", &json!({"vectorOp": "vectorQuery"}), &Out::open())), ["collection", "context", "matches", "query"]);
        assert_eq!(keys(&of("ai.vectors", &json!({"vectorOp": "vectorDelete"}), &Out::open())), ["all", "collection", "deleted", "ids"]);
    }

    #[test]
    fn files_seen_and_heard_land_in_the_item() {
        let input = Out::item(json!({"path": "/x.png"}));
        let seen = of("ai.vision", &json!({"visionTask": "visionExtract", "schemaFields": [{"name": "total", "type": "number"}]}), &input).sample.unwrap();
        assert_eq!(seen["vision"], json!({"total": 0.8}));
        assert_eq!(seen["path"], json!("/x.png"));
        assert_eq!(seen["ai"]["engine"], json!("claude"));
        let heard = of("ai.transcribe", &json!({"timestamps": true, "target": "texto"}), &input).sample.unwrap();
        assert!(heard.get("texto").is_some() && heard.get("segments").is_some());
        let embedded = of("ai.embed", &json!({"targetField": "v.e"}), &input).sample.unwrap();
        assert!(embedded["v"]["e"].is_array() && embedded["dimensions"].is_number());
    }

    #[test]
    fn speech_and_chat_follow_their_switches() {
        assert!(of("ai.speech", &json!({}), &Out::open()).sample.unwrap().get("spoken").is_some());
        let saved = of("ai.speech", &json!({"savePath": "~/a.mp3"}), &Out::open()).sample.unwrap();
        assert!(saved.get("file").is_some() && saved.get("spoken").is_none());
        let sent = of("ai.chat", &json!({"waitReply": false}), &Out::open()).sample.unwrap();
        assert!(sent.get("reply").is_none() && sent["sent"] == json!(true));
        let answered = of("ai.chat", &json!({}), &Out::open()).sample.unwrap();
        assert_eq!(answered["text"], answered["reply"]);
    }

    #[test]
    fn memory_and_usage_say_what_they_hand_on() {
        assert!(!of("app.memory", &json!({}), &Out::open()).closed, "a recalled memory has more keys than the sample");
        assert_eq!(keys(&of("app.memory", &json!({"memoryOp": "memoryPropose"}), &Out::open())), ["memory"]);
        assert!(of("app.aiUsage", &json!({"includeQuota": false}), &Out::open()).sample.unwrap().get("quota").is_none());
        assert_eq!(of("app.aiUsage", &json!({"usageGroup": "byTask"}), &Out::open()).sample.unwrap()["groups"][0]["task"], json!("flows"));
        assert!(of("ai.transform", &json!({}), &Out::open()).sample.is_none());
    }
}
