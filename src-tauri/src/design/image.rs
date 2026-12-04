//! Pictures for a design's image nodes, drawn by an image model — OpenAI's (`gpt-image-1`) or
//! Google's (Gemini's image model, or Imagen). The subscription engines the rest of «Diseño» runs on
//! draw no images, so this is the one part that uses an API key: the person's own, kept in the
//! secret store like Figma's token, never in the design.
//!
//! The picture is made smaller before it goes into the design (at most [`MAX_SIDE`] px a side, JPEG
//! unless it has transparency), because the design holds it as a `data:` URL: it travels with the
//! design, to a repository it is attached to and into the exported code as a file of its own.

use base64::Engine;
use serde_json::{json, Value};

/// The secret-store key of each provider's API key.
pub fn secret_key(provider: &str) -> Result<&'static str, String> {
    match provider {
        "openai" => Ok("design_image_key_openai"),
        "gemini" => Ok("design_image_key_gemini"),
        other => Err(format!("Proveedor de imágenes desconocido: {other}")),
    }
}

/// The longest side of a picture kept in a design.
pub const MAX_SIDE: u32 = 1024;

/// The shapes an image node can ask for.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Shape {
    Square,
    Landscape,
    Portrait,
}

impl Shape {
    /// From the node's size on the canvas, when it has one.
    pub fn of(width: Option<f64>, height: Option<f64>) -> Shape {
        match (width, height) {
            (Some(w), Some(h)) if w > 0.0 && h > 0.0 && w / h >= 1.25 => Shape::Landscape,
            (Some(w), Some(h)) if w > 0.0 && h > 0.0 && h / w >= 1.25 => Shape::Portrait,
            _ => Shape::Square,
        }
    }
    fn openai(self) -> &'static str {
        match self {
            Shape::Square => "1024x1024",
            Shape::Landscape => "1536x1024",
            Shape::Portrait => "1024x1536",
        }
    }
    fn aspect(self) -> &'static str {
        match self {
            Shape::Square => "1:1",
            Shape::Landscape => "3:2",
            Shape::Portrait => "2:3",
        }
    }
}

/// The prompt the model draws from: the person's words, and what the picture is for.
pub fn prompt_for(asked: &str, alt: &str, design: &str) -> String {
    let mut p = asked.trim().to_string();
    if p.is_empty() {
        p = alt.trim().to_string();
    }
    format!(
        "{p}\n\nFor a user interface («{design}»): a clean picture that works as an image in an app screen. No text, no letters, no logos, no UI chrome or device frames in the picture."
    )
}

/// Asks the provider for one picture: its bytes.
pub async fn draw(provider: &str, key: &str, model: Option<&str>, prompt: &str, shape: Shape) -> Result<Vec<u8>, String> {
    let http = crate::http_clients::plain();
    let model = model.map(str::trim).filter(|m| !m.is_empty());
    let (request, imagen) = match provider {
        "openai" => {
            let model = model.unwrap_or("gpt-image-1");
            let mut body = json!({"model": model, "prompt": prompt, "n": 1, "size": shape.openai()});
            if model.starts_with("dall-e") {
                body["response_format"] = json!("b64_json");
                body["size"] = json!("1024x1024");
            }
            (http.post("https://api.openai.com/v1/images/generations").bearer_auth(key).json(&body), false)
        }
        "gemini" => {
            let model = model.unwrap_or("gemini-2.5-flash-image").trim_start_matches("models/").to_string();
            let base = "https://generativelanguage.googleapis.com/v1beta";
            if model.starts_with("imagen") {
                let body = json!({"instances": [{"prompt": prompt}], "parameters": {"sampleCount": 1, "aspectRatio": shape.aspect()}});
                (http.post(format!("{base}/models/{model}:predict")).header("x-goog-api-key", key).json(&body), true)
            } else {
                let body = json!({
                    "contents": [{"role": "user", "parts": [{"text": prompt}]}],
                    "generationConfig": {"responseModalities": ["TEXT", "IMAGE"], "imageConfig": {"aspectRatio": shape.aspect()}},
                });
                (http.post(format!("{base}/models/{model}:generateContent")).header("x-goog-api-key", key).json(&body), false)
            }
        }
        other => return Err(format!("Proveedor de imágenes desconocido: {other}")),
    };
    let response = request.send().await.map_err(|e| format!("No se pudo llegar al proveedor: {e}"))?;
    let status = response.status();
    let text = response.text().await.map_err(|e| e.to_string())?;
    if !status.is_success() {
        return Err(format!("El proveedor respondió {}: {}", status.as_u16(), crate::oauth::describe(status, &text)));
    }
    let answer: Value = serde_json::from_str(&text).map_err(|_| "El proveedor no respondió JSON".to_string())?;
    let (images, said) = crate::flows::nodes::ai::extra::images_in(provider, imagen, &answer).map_err(|e| e.to_string())?;
    images
        .into_iter()
        .next()
        .map(|(bytes, _)| bytes)
        .ok_or_else(|| match said {
            Some(s) if !s.is_empty() => format!("El modelo no dibujó nada y dijo: {s}"),
            _ => "El modelo no devolvió ninguna imagen (puede haber rechazado el pedido)".into(),
        })
}

/// The picture as the design keeps it: at most [`MAX_SIDE`] a side, as a `data:` URL — JPEG, or
/// PNG when it has transparency to keep.
pub fn to_data_url(bytes: &[u8]) -> Result<String, String> {
    let img = image::load_from_memory(bytes).map_err(|e| format!("La imagen no se pudo leer: {e}"))?;
    let img = if img.width() > MAX_SIDE || img.height() > MAX_SIDE { img.thumbnail(MAX_SIDE, MAX_SIDE) } else { img };
    let transparent = img.color().has_alpha() && img.to_rgba8().pixels().any(|p| p.0[3] < 250);
    let mut out = std::io::Cursor::new(Vec::new());
    let mime = if transparent {
        img.write_to(&mut out, image::ImageFormat::Png).map_err(|e| e.to_string())?;
        "image/png"
    } else {
        let rgb = image::DynamicImage::ImageRgb8(img.to_rgb8());
        let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 84);
        encoder.encode_image(&rgb).map_err(|e| e.to_string())?;
        "image/jpeg"
    };
    Ok(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(out.into_inner())))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn png(w: u32, h: u32, alpha: u8) -> Vec<u8> {
        let img = image::RgbaImage::from_pixel(w, h, image::Rgba([40, 90, 200, alpha]));
        let mut out = std::io::Cursor::new(Vec::new());
        image::DynamicImage::ImageRgba8(img).write_to(&mut out, image::ImageFormat::Png).unwrap();
        out.into_inner()
    }

    #[test]
    fn a_picture_is_made_smaller_and_jpeg_unless_transparent() {
        let url = to_data_url(&png(2048, 1024, 255)).unwrap();
        assert!(url.starts_with("data:image/jpeg;base64,"), "{}", &url[..40]);
        let bytes = base64::engine::general_purpose::STANDARD.decode(url.split_once(',').unwrap().1).unwrap();
        let back = image::load_from_memory(&bytes).unwrap();
        assert_eq!((back.width(), back.height()), (1024, 512));
        assert!(to_data_url(&png(64, 64, 100)).unwrap().starts_with("data:image/png;base64,"));
        assert!(to_data_url(b"not an image").is_err());
    }

    #[test]
    fn the_shape_follows_the_node() {
        assert_eq!(Shape::of(Some(400.0), Some(200.0)), Shape::Landscape);
        assert_eq!(Shape::of(Some(200.0), Some(400.0)), Shape::Portrait);
        assert_eq!(Shape::of(Some(300.0), Some(280.0)), Shape::Square);
        assert_eq!(Shape::of(None, None), Shape::Square);
    }

    #[test]
    fn the_prompt_falls_back_to_the_alt_text() {
        let p = prompt_for("  ", "Una persona usando el teléfono", "App");
        assert!(p.starts_with("Una persona usando el teléfono"));
        assert!(p.contains("No text"));
        assert!(secret_key("x").is_err());
    }
}
