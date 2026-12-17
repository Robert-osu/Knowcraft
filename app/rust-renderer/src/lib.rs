use wasm_bindgen::prelude::*;
mod camera;
mod chunks;
mod geometry;
#[cfg(target_arch = "wasm32")]
mod renderer;
#[cfg(target_arch = "wasm32")]
mod persistent;

#[cfg(target_arch = "wasm32")]
pub use persistent::WebGpuRenderer;

#[wasm_bindgen(start)]
pub fn initialize() {
    console_error_panic_hook::set_once();
}

/// Initializes WebGPU on the supplied canvas and draws a deterministic terrain chunk.
/// This entry point is deliberately separate from the production game renderer.
#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
pub async fn start(
    canvas_id: &str,
    tile_records: &[u8],
    atlas_pixels: &[u8],
    atlas_width: u32,
    atlas_height: u32,
    atlas_rects: &[f32],
) -> Result<(), JsValue> {
    let window = web_sys::window().ok_or_else(|| JsValue::from_str("Window is unavailable"))?;
    let document = window
        .document()
        .ok_or_else(|| JsValue::from_str("Document is unavailable"))?;
    let element = document
        .get_element_by_id(canvas_id)
        .ok_or_else(|| JsValue::from_str("WebGPU test canvas was not found"))?;
    let canvas = element
        .dyn_into::<web_sys::HtmlCanvasElement>()
        .map_err(|_| JsValue::from_str("The selected element is not a canvas"))?;

    renderer::render_test_triangle(canvas, tile_records, atlas_pixels, atlas_width, atlas_height, atlas_rects).await
}
