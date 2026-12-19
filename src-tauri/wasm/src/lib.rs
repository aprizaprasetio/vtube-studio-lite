//! Ayagami renderer for the session viewer (`?engine=wasm`). JS fetches the
//! model files and computes framing; this crate parses and draws.

use std::io::Cursor;
use std::sync::Arc;

use ayagami::core::Model as _;
use ayagami::file::ParsedModel;
use ayagami_render::{ModelRenderer, RenderColorspace, RenderOptions};
use glam::f32::{Affine2, Vec2};
use glam::UVec2;
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;
#[cfg(target_arch = "wasm32")]
use web_sys::HtmlCanvasElement;

type Renderer = ModelRenderer<ParsedModel, Arc<ParsedModel>>;

#[wasm_bindgen]
pub struct Engine {
    surface: wgpu::Surface<'static>,
    adapter: wgpu::Adapter,
    device: wgpu::Device,
    queue: wgpu::Queue,
    renderer: Renderer,
    format: wgpu::TextureFormat,
    alpha: wgpu::CompositeAlphaMode,
    width: u32,
    height: u32,
    transform: Affine2,
    dim: Vec2,
    center: Vec2,
    canvas_scale: f32,
}

#[wasm_bindgen]
impl Engine {
    #[cfg(target_arch = "wasm32")]
    pub async fn create(
        canvas: HtmlCanvasElement,
        width: u32,
        height: u32,
    ) -> Result<Engine, JsValue> {
        let mut descriptor = wgpu::InstanceDescriptor::new_without_display_handle();
        // OBS's CEF has WebGL2 but not WebGPU.
        descriptor.backends = wgpu::Backends::GL;
        let instance = wgpu::Instance::new(descriptor);
        let surface = instance
            .create_surface(wgpu::SurfaceTarget::Canvas(canvas))
            .map_err(err)?;
        let adapter = instance
            .request_adapter(&wgpu::RequestAdapterOptions {
                power_preference: wgpu::PowerPreference::HighPerformance,
                compatible_surface: Some(&surface),
                force_fallback_adapter: false,
            })
            .await
            .map_err(err)?;
        let mut device_descriptor = wgpu::DeviceDescriptor::default();
        // atlases can exceed the default 8192 limit
        device_descriptor.required_limits.max_texture_dimension_2d =
            adapter.limits().max_texture_dimension_2d;
        let (device, queue) = adapter
            .request_device(&device_descriptor)
            .await
            .map_err(err)?;

        let caps = surface.get_capabilities(&adapter);
        let format = caps
            .formats
            .iter()
            .copied()
            .find(wgpu::TextureFormat::is_srgb)
            .or_else(|| caps.formats.first().copied())
            .ok_or_else(|| JsValue::from_str("the canvas exposes no texture formats"))?;
        let alpha = if caps
            .alpha_modes
            .contains(&wgpu::CompositeAlphaMode::PreMultiplied)
        {
            wgpu::CompositeAlphaMode::PreMultiplied
        } else {
            caps.alpha_modes
                .first()
                .copied()
                .unwrap_or(wgpu::CompositeAlphaMode::Auto)
        };
        let renderer = ModelRenderer::new(device.clone(), queue.clone()).map_err(err)?;

        let engine = Engine {
            surface,
            adapter,
            device,
            queue,
            renderer,
            format,
            alpha,
            width: width.max(1),
            height: height.max(1),
            transform: Affine2::IDENTITY,
            dim: Vec2::ONE,
            center: Vec2::ZERO,
            canvas_scale: 1.0,
        };
        engine.configure()?;
        Ok(engine)
    }

    /// `moc` is the `.moc3` bytes; `textures` are PNG bytes in model3.json order.
    pub fn load(&mut self, moc: &[u8], textures: js_sys::Array) -> Result<(), JsValue> {
        let model = ParsedModel::load(&mut Cursor::new(moc))
            .map_err(|e| JsValue::from_str(&format!("could not parse .moc3: {e:?}")))?;
        let model = Arc::new(model);

        let mut owned = Vec::with_capacity(textures.length() as usize);
        for item in textures.iter() {
            let bytes: js_sys::Uint8Array = item
                .dyn_into()
                .map_err(|_| JsValue::from_str("textures must be Uint8Array values"))?;
            owned.push(bytes.to_vec());
        }
        let refs: Vec<&[u8]> = owned.iter().map(Vec::as_slice).collect();
        self.renderer
            .load_model(model.clone(), &refs)
            .map_err(|e| JsValue::from_str(&format!("could not load model: {e:#}")))?;

        let canvas = model.canvas_properties();
        self.dim = canvas.dimensions;
        self.center = canvas.center;
        self.canvas_scale = canvas.scale;
        Ok(())
    }

    pub fn model_width(&self) -> f32 {
        self.dim.x
    }

    pub fn model_height(&self) -> f32 {
        self.dim.y
    }

    pub fn set_param(&mut self, id: &str, value: f32) {
        // not every model defines every standard parameter
        let _ = self.renderer.driver().set_param_by_id(id, value);
    }

    /// `scale`/`x`/`y` are `placement()` values in CSS pixels.
    pub fn set_view(&mut self, scale: f32, x: f32, y: f32, css_width: f32, css_height: f32) {
        self.transform = view_transform(
            self.dim,
            self.center,
            self.canvas_scale,
            scale,
            x,
            y,
            css_width,
            css_height,
        );
    }

    pub fn resize(&mut self, width: u32, height: u32) -> Result<(), JsValue> {
        self.width = width.max(1);
        self.height = height.max(1);
        self.configure()
    }

    pub fn frame(&mut self) -> Result<(), JsValue> {
        let frame = match self.surface.get_current_texture() {
            wgpu::CurrentSurfaceTexture::Success(texture)
            | wgpu::CurrentSurfaceTexture::Suboptimal(texture) => texture,
            wgpu::CurrentSurfaceTexture::Outdated => {
                self.configure()?;
                return Ok(());
            }
            // timeout/occluded/lost: skip the frame
            _ => return Ok(()),
        };

        let view = frame
            .texture
            .create_view(&wgpu::TextureViewDescriptor::default());
        let mut encoder = self
            .device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor {
                label: Some("voidtube frame"),
            });
        let options = RenderOptions {
            transform: self.transform,
            mask_dimensions: UVec2::new(self.width, self.height),
            colorspace: RenderColorspace::SRgb,
        };
        self.renderer.prepare(&mut encoder, &options);
        {
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("voidtube model"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &view,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT),
                        store: wgpu::StoreOp::Store,
                    },
                    depth_slice: None,
                })],
                depth_stencil_attachment: None,
                occlusion_query_set: None,
                timestamp_writes: None,
                multiview_mask: None,
            });
            self.renderer.render(&mut pass, self.format);
        }
        self.queue.submit([encoder.finish()]);
        frame.present();
        Ok(())
    }
}

impl Engine {
    fn configure(&self) -> Result<(), JsValue> {
        let mut config = self
            .surface
            .get_default_config(&self.adapter, self.width, self.height)
            .ok_or_else(|| JsValue::from_str("this canvas cannot be used as a render surface"))?;
        config.format = self.format;
        config.alpha_mode = self.alpha;
        self.surface.configure(&self.device, &config);
        Ok(())
    }
}

#[cfg(target_arch = "wasm32")]
fn err<E: std::fmt::Display>(error: E) -> JsValue {
    JsValue::from_str(&error.to_string())
}

/// `placement()` in clip space: screen = (q - dim/2) * scale + (x, y), where
/// q = p * canvas_scale + center. Screen y grows down, clip y up.
fn view_transform(
    dim: Vec2,
    center: Vec2,
    canvas_scale: f32,
    scale: f32,
    x: f32,
    y: f32,
    css_width: f32,
    css_height: f32,
) -> Affine2 {
    let w = css_width.max(1.0);
    let h = css_height.max(1.0);
    let to_clip = Affine2::from_scale(Vec2::new(2.0 * scale / w, 2.0 * scale / h));
    let shift = Affine2::from_translation(Vec2::new(
        2.0 * x / w - 1.0 - dim.x * scale / w,
        1.0 - dim.y * scale / h - 2.0 * y / h,
    ));
    shift
        * to_clip
        * Affine2::from_translation(center)
        * Affine2::from_scale(Vec2::splat(canvas_scale))
}

#[cfg(test)]
mod tests {
    use super::*;

    // canvas center lands at the clip origin
    #[test]
    fn centred_model_maps_canvas_centre_to_clip_origin() {
        let dim = Vec2::new(800.0, 600.0);
        let centre = Vec2::new(400.0, 300.0);
        let transform = view_transform(dim, centre, 2.0, 1.5, 400.0, 300.0, 800.0, 600.0);
        let at = transform.transform_point2(Vec2::ZERO);
        assert!(at.abs_diff_eq(Vec2::ZERO, 1e-4), "{at:?}");
    }

    // full view: canvas corners to clip corners, y up
    #[test]
    fn full_view_maps_canvas_corners_to_clip_corners() {
        let dim = Vec2::new(800.0, 600.0);
        let centre = Vec2::ZERO;
        let transform = view_transform(dim, centre, 1.0, 1.0, 400.0, 300.0, 800.0, 600.0);
        let bottom_left = transform.transform_point2(Vec2::ZERO);
        let top_right = transform.transform_point2(dim);
        assert!(
            bottom_left.abs_diff_eq(Vec2::new(-1.0, -1.0), 1e-4),
            "{bottom_left:?}"
        );
        assert!(
            top_right.abs_diff_eq(Vec2::new(1.0, 1.0), 1e-4),
            "{top_right:?}"
        );
    }

    // offsets are screen fractions
    #[test]
    fn offsets_shift_by_screen_fractions() {
        let dim = Vec2::new(400.0, 400.0);
        let centre = dim / 2.0;
        let base = view_transform(dim, centre, 1.0, 1.0, 400.0, 300.0, 800.0, 600.0);
        let moved = view_transform(dim, centre, 1.0, 1.0, 800.0, 600.0, 800.0, 600.0);
        let delta = moved.transform_point2(Vec2::ZERO) - base.transform_point2(Vec2::ZERO);
        assert!(delta.abs_diff_eq(Vec2::new(1.0, -1.0), 1e-4), "{delta:?}");
    }
}
