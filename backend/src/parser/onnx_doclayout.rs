use super::{LayoutParserBackend, PageParseRequest};
use crate::schema::{
    LayoutEngineKind, NormalizedRectDto, ParsedLayoutZoneDto, ParsedPageLayoutDto, VisualZoneKind,
};
use crate::{BackendError, BackendResult};
use image::{imageops::FilterType, GenericImageView, ImageReader, Rgb, RgbImage};
use std::io::Cursor;
use std::path::{Path, PathBuf};
#[cfg(feature = "onnx-runtime")]
use std::sync::Mutex;

const MODEL_INPUT_SIZE: u32 = super::model_manager::DOCLAYOUT.input_size;
const MAX_IMAGE_BYTES: usize = 64 * 1024 * 1024;
const MAX_IMAGE_DIMENSION: u32 = 16_384;
const MAX_IMAGE_PIXELS: u64 = 64_000_000;
#[cfg(feature = "onnx-runtime")]
const CONFIDENCE_THRESHOLD: f32 = 0.25;
#[cfg(feature = "onnx-runtime")]
const IOU_THRESHOLD: f32 = 0.45;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LetterboxMeta {
    pub original_width: u32,
    pub original_height: u32,
    pub target_size: u32,
    pub scale: f32,
    pub pad_x: f32,
    pub pad_y: f32,
}

pub struct OnnxDocLayoutParser {
    model_path: PathBuf,
    #[cfg(feature = "onnx-runtime")]
    session: Mutex<Option<ort::session::Session>>,
}

impl OnnxDocLayoutParser {
    pub fn new(model_path: PathBuf) -> Self {
        Self {
            model_path,
            #[cfg(feature = "onnx-runtime")]
            session: Mutex::new(None),
        }
    }

    pub fn runtime_available(&self) -> bool {
        #[cfg(feature = "onnx-runtime")]
        {
            onnx_environment(&self.model_path).is_ok()
        }
        #[cfg(not(feature = "onnx-runtime"))]
        {
            false
        }
    }

    pub fn release_session(&self) {
        #[cfg(feature = "onnx-runtime")]
        if let Ok(mut session) = self.session.lock() {
            *session = None;
        }
    }

    pub fn model_path(&self) -> &PathBuf {
        &self.model_path
    }
}

pub fn preprocess_letterbox(
    image_bytes: &[u8],
    target_size: u32,
) -> BackendResult<(Vec<f32>, LetterboxMeta)> {
    validate_image_input(image_bytes)?;
    if target_size == 0 {
        return Err(BackendError::InvalidInput(
            "letterbox target size must be positive".to_string(),
        ));
    }
    let image = image::load_from_memory(image_bytes)
        .map_err(|error| BackendError::InvalidInput(format!("decode page image: {error}")))?;
    let (original_width, original_height) = image.dimensions();
    if original_width == 0 || original_height == 0 {
        return Err(BackendError::InvalidInput(
            "page image has zero dimensions".to_string(),
        ));
    }
    let scale = (target_size as f32 / original_width as f32)
        .min(target_size as f32 / original_height as f32);
    let resized_width = ((original_width as f32 * scale).round() as u32).clamp(1, target_size);
    let resized_height = ((original_height as f32 * scale).round() as u32).clamp(1, target_size);
    let pad_x = (target_size - resized_width) / 2;
    let pad_y = (target_size - resized_height) / 2;
    let resized = image::imageops::resize(
        &image.to_rgb8(),
        resized_width,
        resized_height,
        FilterType::Triangle,
    );
    let mut canvas = RgbImage::from_pixel(target_size, target_size, Rgb([114, 114, 114]));
    image::imageops::replace(&mut canvas, &resized, pad_x.into(), pad_y.into());

    let plane_len = target_size as usize * target_size as usize;
    let mut tensor = vec![0_f32; plane_len * 3];
    for (index, pixel) in canvas.pixels().enumerate() {
        tensor[index] = pixel[0] as f32 / 255.0;
        tensor[plane_len + index] = pixel[1] as f32 / 255.0;
        tensor[plane_len * 2 + index] = pixel[2] as f32 / 255.0;
    }
    Ok((
        tensor,
        LetterboxMeta {
            original_width,
            original_height,
            target_size,
            scale,
            pad_x: pad_x as f32,
            pad_y: pad_y as f32,
        },
    ))
}

pub fn postprocess_detections(
    raw_boxes: &[[f32; 6]],
    meta: &LetterboxMeta,
    confidence_threshold: f32,
    iou_threshold: f32,
) -> Vec<ParsedLayoutZoneDto> {
    let mut candidates = raw_boxes
        .iter()
        .filter(|raw| raw.iter().all(|value| value.is_finite()))
        .filter(|raw| raw[4] >= confidence_threshold)
        .map(|raw| Candidate {
            x1: raw[0].min(raw[2]),
            y1: raw[1].min(raw[3]),
            x2: raw[0].max(raw[2]),
            y2: raw[1].max(raw[3]),
            confidence: raw[4].clamp(0.0, 1.0),
            class_id: raw[5].round().max(0.0) as usize,
        })
        .filter(|candidate| candidate.x2 > candidate.x1 && candidate.y2 > candidate.y1)
        .collect::<Vec<_>>();
    candidates.sort_by(|left, right| right.confidence.total_cmp(&left.confidence));
    let mut kept = Vec::<Candidate>::new();
    for candidate in candidates {
        if kept.iter().any(|existing| {
            existing.class_id == candidate.class_id && iou(existing, &candidate) > iou_threshold
        }) {
            continue;
        }
        kept.push(candidate);
    }
    kept.into_iter()
        .filter_map(|candidate| candidate_to_zone(candidate, meta))
        .collect()
}

impl LayoutParserBackend for OnnxDocLayoutParser {
    fn kind(&self) -> LayoutEngineKind {
        LayoutEngineKind::LocalOnnx
    }

    fn version(&self) -> &str {
        "doclayout-yolo-onnx-v1"
    }

    fn is_ready(&self) -> bool {
        if !regular_nonempty_file(&self.model_path) {
            return false;
        }
        #[cfg(not(feature = "onnx-runtime"))]
        {
            false
        }
        #[cfg(feature = "onnx-runtime")]
        {
            self.runtime_available()
        }
    }

    fn parse_page(&self, request: &PageParseRequest) -> BackendResult<ParsedPageLayoutDto> {
        if request.paper_hash.trim().is_empty() {
            return Err(BackendError::InvalidInput(
                "paper hash must not be blank".to_string(),
            ));
        }
        if !regular_nonempty_file(&self.model_path) {
            return Err(BackendError::Io(format!(
                "ONNX model file is missing, empty, or unsafe: {}",
                self.model_path.display()
            )));
        }
        let (tensor, meta) = preprocess_letterbox(&request.page_png_bytes, MODEL_INPUT_SIZE)?;
        #[cfg(not(feature = "onnx-runtime"))]
        {
            let _ = (tensor, meta);
            Err(BackendError::Io(
                "onnx-runtime feature not enabled in this build".to_string(),
            ))
        }
        #[cfg(feature = "onnx-runtime")]
        {
            let raw_boxes = self.run_onnx(tensor, MODEL_INPUT_SIZE)?;
            Ok(ParsedPageLayoutDto {
                paper_hash: request.paper_hash.clone(),
                page_number: request.page_number,
                engine: LayoutEngineKind::LocalOnnx,
                engine_version: self.version().to_string(),
                zones: postprocess_detections(
                    &raw_boxes,
                    &meta,
                    CONFIDENCE_THRESHOLD,
                    IOU_THRESHOLD,
                ),
            })
        }
    }
}

fn validate_image_input(image_bytes: &[u8]) -> BackendResult<()> {
    if image_bytes.is_empty() {
        return Err(BackendError::InvalidInput(
            "page image must not be empty".to_string(),
        ));
    }
    if image_bytes.len() > MAX_IMAGE_BYTES {
        return Err(BackendError::InvalidInput(
            "page image exceeds 64 MiB".to_string(),
        ));
    }
    let reader = ImageReader::new(Cursor::new(image_bytes))
        .with_guessed_format()
        .map_err(|error| BackendError::InvalidInput(format!("inspect page image: {error}")))?;
    let (width, height) = reader
        .into_dimensions()
        .map_err(|error| BackendError::InvalidInput(format!("inspect page image: {error}")))?;
    let pixels = u64::from(width) * u64::from(height);
    if width == 0
        || height == 0
        || width > MAX_IMAGE_DIMENSION
        || height > MAX_IMAGE_DIMENSION
        || pixels > MAX_IMAGE_PIXELS
    {
        return Err(BackendError::InvalidInput(
            "page image dimensions exceed safety limits".to_string(),
        ));
    }
    Ok(())
}

fn regular_nonempty_file(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|metadata| {
        !metadata.file_type().is_symlink() && metadata.is_file() && metadata.len() > 0
    })
}

#[derive(Debug, Clone, Copy)]
struct Candidate {
    x1: f32,
    y1: f32,
    x2: f32,
    y2: f32,
    confidence: f32,
    class_id: usize,
}

fn candidate_to_zone(candidate: Candidate, meta: &LetterboxMeta) -> Option<ParsedLayoutZoneDto> {
    let original_width = meta.original_width as f32;
    let original_height = meta.original_height as f32;
    let x1 = ((candidate.x1 - meta.pad_x) / meta.scale / original_width).clamp(0.0, 1.0);
    let y1 = ((candidate.y1 - meta.pad_y) / meta.scale / original_height).clamp(0.0, 1.0);
    let x2 = ((candidate.x2 - meta.pad_x) / meta.scale / original_width).clamp(x1, 1.0);
    let y2 = ((candidate.y2 - meta.pad_y) / meta.scale / original_height).clamp(y1, 1.0);
    if x2 <= x1 || y2 <= y1 {
        return None;
    }
    Some(ParsedLayoutZoneDto {
        kind: class_to_kind(candidate.class_id),
        rect: NormalizedRectDto {
            x: x1 as f64,
            y: y1 as f64,
            width: (x2 - x1) as f64,
            height: (y2 - y1) as f64,
        },
        confidence: candidate.confidence,
        label: Some(class_label(candidate.class_id).to_string()),
        text: None,
    })
}

fn iou(left: &Candidate, right: &Candidate) -> f32 {
    let intersection_width = (left.x2.min(right.x2) - left.x1.max(right.x1)).max(0.0);
    let intersection_height = (left.y2.min(right.y2) - left.y1.max(right.y1)).max(0.0);
    let intersection = intersection_width * intersection_height;
    let left_area = (left.x2 - left.x1) * (left.y2 - left.y1);
    let right_area = (right.x2 - right.x1) * (right.y2 - right.y1);
    let union = left_area + right_area - intersection;
    if union <= 0.0 {
        0.0
    } else {
        intersection / union
    }
}

fn class_to_kind(class_id: usize) -> VisualZoneKind {
    match class_id {
        0 => VisualZoneKind::Heading,
        1 => VisualZoneKind::Body,
        2 | 7 => VisualZoneKind::Footnote,
        3 => VisualZoneKind::Figure,
        4 | 6 | 9 => VisualZoneKind::Caption,
        5 => VisualZoneKind::Table,
        8 => VisualZoneKind::Equation,
        10 => VisualZoneKind::Chart,
        11 => VisualZoneKind::Algorithm,
        _ => VisualZoneKind::Body,
    }
}

fn class_label(class_id: usize) -> &'static str {
    match class_id {
        0 => "title",
        1 => "plain_text",
        2 => "abandon",
        3 => "figure",
        4 => "figure_caption",
        5 => "table",
        6 => "table_caption",
        7 => "table_footnote",
        8 => "isolate_formula",
        9 => "formula_caption",
        10 => "chart",
        11 => "algorithm",
        _ => "body",
    }
}

#[cfg(feature = "onnx-runtime")]
impl OnnxDocLayoutParser {
    fn ensure_session(
        &self,
    ) -> BackendResult<std::sync::MutexGuard<'_, Option<ort::session::Session>>> {
        let mut session = self
            .session
            .lock()
            .map_err(|_| BackendError::Io("ONNX session lock poisoned".to_string()))?;
        if session.is_none() {
            let environment = onnx_environment(&self.model_path)?;
            let loaded = ort::session::Session::builder(environment)
                .and_then(|mut builder| builder.commit_from_file(&self.model_path))
                .map_err(|error| BackendError::Io(format!("load ONNX model: {error}")))?;
            *session = Some(loaded);
        }
        Ok(session)
    }

    fn run_onnx(&self, tensor: Vec<f32>, target_size: u32) -> BackendResult<Vec<[f32; 6]>> {
        use ort::value::Tensor;

        let mut session = self.ensure_session()?;
        let session = session
            .as_mut()
            .ok_or_else(|| BackendError::Io("ONNX session was not initialized".to_string()))?;
        let input = Tensor::from_array((
            [1_usize, 3, target_size as usize, target_size as usize],
            tensor,
        ))
        .map_err(|error| BackendError::Io(format!("create ONNX input tensor: {error}")))?;
        let outputs = session
            .run(ort::inputs![input])
            .map_err(|error| BackendError::Io(format!("run ONNX inference: {error}")))?;
        if outputs.len() == 0 {
            return Err(BackendError::Io(
                "ONNX model returned no output tensors".to_string(),
            ));
        }
        let (shape, data) = outputs[0]
            .try_extract_tensor::<f32>()
            .map_err(|error| BackendError::Io(format!("read ONNX output tensor: {error}")))?;
        decode_model_output(shape, data)
    }
}

#[cfg(feature = "onnx-runtime")]
static ONNX_ENVIRONMENT: std::sync::OnceLock<Result<ort::environment::Environment, String>> =
    std::sync::OnceLock::new();

#[cfg(feature = "onnx-runtime")]
fn onnx_environment(model_path: &Path) -> BackendResult<&'static ort::environment::Environment> {
    if let Some(existing) = ONNX_ENVIRONMENT.get() {
        return existing
            .as_ref()
            .map_err(|error| BackendError::Io(format!("initialize ONNX Runtime: {error}")));
    }
    // Locate the shared library before initializing OnceLock so a missing DLL doesn't poison later retries.
    let dll_path = find_onnxruntime_dll(model_path).ok_or_else(|| {
        BackendError::Io(
            "onnxruntime.dll was not found; set ORT_DYLIB_PATH or place it beside the executable or model"
                .to_string(),
        )
    })?;
    match ONNX_ENVIRONMENT.get_or_init(|| {
        ort::init_from(&dll_path)
            .map_err(|error| error.to_string())?
            .with_name("refpin-doclayout")
            .with_telemetry(false)
            .build()
            .map_err(|error| error.to_string())
    }) {
        Ok(environment) => Ok(environment),
        Err(error) => Err(BackendError::Io(format!(
            "initialize ONNX Runtime: {error}"
        ))),
    }
}

#[cfg(feature = "onnx-runtime")]
fn find_onnxruntime_dll(model_path: &Path) -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    const LIB_NAME: &str = "onnxruntime.dll";
    #[cfg(target_os = "macos")]
    const LIB_NAME: &str = "libonnxruntime.dylib";
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    const LIB_NAME: &str = "libonnxruntime.so";

    let mut candidates = Vec::new();
    if let Some(path) = std::env::var_os("ORT_DYLIB_PATH") {
        candidates.push(PathBuf::from(path));
    }
    if let Ok(executable) = std::env::current_exe() {
        if let Some(parent) = executable.parent() {
            candidates.push(parent.join(LIB_NAME));
        }
    }
    if let Some(parent) = model_path.parent() {
        candidates.push(parent.join(LIB_NAME));
    }
    #[cfg(target_os = "windows")]
    if let Some(root) = std::env::var_os("SystemRoot") {
        candidates.push(PathBuf::from(root).join("System32").join(LIB_NAME));
    }
    candidates
        .into_iter()
        .find(|path| regular_nonempty_file(path))
}

pub fn decode_model_output(shape: &[i64], data: &[f32]) -> BackendResult<Vec<[f32; 6]>> {
    if shape.len() != 3 || shape[0] != 1 {
        return Err(BackendError::Io("unexpected ONNX output shape".to_string()));
    }
    let dimensions = shape
        .iter()
        .map(|dimension| {
            if *dimension <= 0 {
                return Err(BackendError::Io(
                    "ONNX output dimensions must be positive".to_string(),
                ));
            }
            usize::try_from(*dimension)
                .map_err(|_| BackendError::Io("ONNX output dimension is too large".to_string()))
        })
        .collect::<BackendResult<Vec<_>>>()?;
    let rows = dimensions[1];
    let columns = dimensions[2];
    let expected = rows
        .checked_mul(columns)
        .ok_or_else(|| BackendError::Io("ONNX output shape overflow".to_string()))?;
    if expected != data.len() {
        return Err(BackendError::Io(
            "ONNX output shape does not match tensor data".to_string(),
        ));
    }
    // Reject the square [1, 6, 6] case as genuinely ambiguous; otherwise 6 columns is post-NMS [1, N, 6],
    // while 5..=64 rows with columns != 6 is channel-major [1, C, N] (rejecting transposed [1, N>64, C]).
    let row_major = columns == 6 && rows != 6;
    let channel_major = (5..=64).contains(&rows) && columns != 6;
    if row_major {
        return Ok(data.as_chunks::<6>().0.to_vec());
    }
    if !channel_major {
        return Err(BackendError::Io(
            "ambiguous or unsupported ONNX output shape".to_string(),
        ));
    }
    let channels = rows;
    let anchors = columns;
    let mut boxes = Vec::with_capacity(anchors);
    for index in 0..anchors {
        let x = data[index];
        let y = data[anchors + index];
        let width = data[anchors * 2 + index];
        let height = data[anchors * 3 + index];
        let mut best_class = 0_usize;
        let mut best_score = f32::NEG_INFINITY;
        for class_id in 0..channels - 4 {
            let score = data[anchors * (class_id + 4) + index];
            if score > best_score {
                best_score = score;
                best_class = class_id;
            }
        }
        boxes.push([
            x - width / 2.0,
            y - height / 2.0,
            x + width / 2.0,
            y + height / 2.0,
            best_score,
            best_class as f32,
        ]);
    }
    Ok(boxes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{DynamicImage, ImageFormat};
    use std::io::Cursor;
    use tempfile::tempdir;

    fn synthetic_png(width: u32, height: u32) -> Vec<u8> {
        let image = DynamicImage::ImageRgb8(RgbImage::from_pixel(width, height, Rgb([255, 0, 0])));
        let mut bytes = Cursor::new(Vec::new());
        image.write_to(&mut bytes, ImageFormat::Png).unwrap();
        bytes.into_inner()
    }

    #[test]
    fn letterbox_produces_nchw_tensor_and_expected_padding() {
        let (tensor, meta) = preprocess_letterbox(&synthetic_png(200, 100), 100).unwrap();
        assert_eq!(tensor.len(), 3 * 100 * 100);
        assert_eq!(meta.original_width, 200);
        assert_eq!(meta.original_height, 100);
        assert!((meta.scale - 0.5).abs() < f32::EPSILON);
        assert_eq!(meta.pad_x, 0.0);
        assert_eq!(meta.pad_y, 25.0);
        assert!((tensor[25 * 100] - 1.0).abs() < f32::EPSILON);
    }

    #[test]
    fn nms_is_class_aware_and_coordinates_are_clamped() {
        let meta = LetterboxMeta {
            original_width: 100,
            original_height: 100,
            target_size: 100,
            scale: 1.0,
            pad_x: 0.0,
            pad_y: 0.0,
        };
        let zones = postprocess_detections(
            &[
                [-10.0, -20.0, 120.0, 130.0, 0.95, 3.0],
                [0.0, 0.0, 100.0, 100.0, 0.80, 3.0],
                [0.0, 0.0, 100.0, 100.0, 0.70, 5.0],
            ],
            &meta,
            0.25,
            0.5,
        );
        assert_eq!(zones.len(), 2);
        assert_eq!(zones[0].kind, VisualZoneKind::Figure);
        assert_eq!(zones[0].rect.x, 0.0);
        assert_eq!(zones[0].rect.y, 0.0);
        assert_eq!(zones[0].rect.width, 1.0);
        assert_eq!(zones[0].rect.height, 1.0);
        assert_eq!(zones[1].kind, VisualZoneKind::Table);
    }

    #[test]
    fn decodes_row_major_and_channel_major_outputs() {
        let row_major = decode_model_output(
            &[1, 2, 6],
            &[1.0, 2.0, 3.0, 4.0, 0.9, 2.0, 5.0, 6.0, 7.0, 8.0, 0.8, 1.0],
        )
        .unwrap();
        assert_eq!(row_major.len(), 2);
        assert_eq!(row_major[0], [1.0, 2.0, 3.0, 4.0, 0.9, 2.0]);

        let page_detections = decode_model_output(&[1, 12, 6], &vec![1.0; 12 * 6]).unwrap();
        assert_eq!(page_detections.len(), 12);

        let channel_major = decode_model_output(
            &[1, 6, 2],
            &[
                10.0, 20.0, 10.0, 20.0, 4.0, 8.0, 6.0, 12.0, 0.1, 0.8, 0.9, 0.2,
            ],
        )
        .unwrap();
        assert_eq!(channel_major.len(), 2);
        assert_eq!(channel_major[0], [8.0, 7.0, 12.0, 13.0, 0.9, 1.0]);
    }

    #[test]
    fn rejects_invalid_output_shapes() {
        for (shape, data) in [
            (vec![2, 1, 6], vec![0.0; 6]),
            (vec![1, 0, 6], Vec::new()),
            (vec![1, -1, 6], Vec::new()),
            (vec![1, 6, 6], vec![0.0; 36]),
            (vec![1, 2, 6], vec![0.0; 11]),
            (vec![1, 4, 10], vec![0.0; 40]),
            (vec![1, 84, 16], vec![0.0; 84 * 16]),
        ] {
            assert!(decode_model_output(&shape, &data).is_err(), "{shape:?}");
        }
    }

    #[test]
    fn rejects_decompression_bomb_dimensions_before_full_decode() {
        // Minimal PNG signature + IHDR chunk declaring 20000x20000 pixels (no IDAT payload).
        let mut crafted = Vec::from([
            0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, b'I', b'H',
            b'D', b'R',
        ]);
        crafted.extend_from_slice(&20_000_u32.to_be_bytes());
        crafted.extend_from_slice(&20_000_u32.to_be_bytes());
        crafted.extend_from_slice(&[8, 2, 0, 0, 0, 0, 0, 0, 0]);
        assert!(matches!(
            preprocess_letterbox(&crafted, 100),
            Err(BackendError::InvalidInput(_))
        ));
    }

    #[test]
    fn missing_model_and_disabled_runtime_have_descriptive_errors() {
        let directory = tempdir().unwrap();
        let missing = OnnxDocLayoutParser::new(directory.path().join("missing.onnx"));
        let request = PageParseRequest {
            paper_hash: "p1".into(),
            page_number: 1,
            page_png_bytes: synthetic_png(10, 10),
            page_width_pt: 10.0,
            page_height_pt: 10.0,
        };
        assert!(matches!(
            missing.parse_page(&request),
            Err(BackendError::Io(_))
        ));

        let empty_model = directory.path().join("empty.onnx");
        std::fs::write(&empty_model, []).unwrap();
        let empty = OnnxDocLayoutParser::new(empty_model);
        assert!(!empty.is_ready());
        let mut blank_request = request.clone();
        blank_request.paper_hash = "  ".into();
        assert!(matches!(
            missing.parse_page(&blank_request),
            Err(BackendError::InvalidInput(_))
        ));

        #[cfg(not(feature = "onnx-runtime"))]
        {
            let model = directory.path().join("model.onnx");
            std::fs::write(&model, b"placeholder").unwrap();
            let parser = OnnxDocLayoutParser::new(model);
            let error = parser.parse_page(&request).unwrap_err();
            assert!(error
                .to_string()
                .contains("onnx-runtime feature not enabled in this build"));
        }
    }
}
