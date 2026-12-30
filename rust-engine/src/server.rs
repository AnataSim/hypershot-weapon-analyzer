use axum::{
    extract::{DefaultBodyLimit, Multipart, Path as AxumPath, Query, State},
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::RwLock;
use tower_http::compression::CompressionLayer;
use tower_http::cors::CorsLayer;
use tower_http::services::{ServeDir, ServeFile};

use crate::dispatch;
use crate::matcher::{match_weapon_catalog, CatalogWeapon};

const HSVALUES_SUPABASE_URL: &str = "https://uepsjpdgejyqrnhysjkj.supabase.co/rest/v1/weapons";
const HSVALUES_HOST_MARKER: &str = "uepsjpdgejyqrnhysjkj.supabase.co";
const HSVALUES_ANON_KEY: &str = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InVlcHNqcGRnZWp5cXJuaHlzamtqIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzU0NDg0NTUsImV4cCI6MjA5MTAyNDQ1NX0.hS9Ls3E0D5IJQYDMdtdNDQZmsFsC73_3Q5VJgKfHx04";
const CATALOG_CACHE_TTL: Duration = Duration::from_secs(1800);
const OCR_TIMEOUT: Duration = Duration::from_secs(30);

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(1);

#[derive(Clone)]
pub struct AppState {
    pub http: reqwest::Client,
    pub project_root: PathBuf,
    pub catalog_cache: Arc<RwLock<Option<CachedCatalog>>>,
}

#[derive(Clone, Debug)]
pub struct CachedCatalog {
    pub expires_at: Instant,
    pub items: Arc<Vec<CatalogWeapon>>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WeaponImageResponse {
    pub matched_name: Option<String>,
    pub rarity: Option<String>,
    pub image_url: Option<String>,
    pub confidence: f64,
}

#[derive(Deserialize)]
pub struct WeaponImageQuery {
    pub name: Option<String>,
    pub refresh: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncWeaponItemReq {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub image_url: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncWeaponBatchReq {
    #[serde(default)]
    pub weapons: Vec<SyncWeaponItemReq>,
    #[serde(default)]
    pub refresh: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncWeaponItemRes {
    pub id: String,
    pub matched_name: Option<String>,
    pub rarity: Option<String>,
    pub image_url: Option<String>,
    pub confidence: f64,
    pub clear_invalid: bool,
}

pub fn resolve_project_root() -> PathBuf {
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    if cwd.join("ocr_weapon.py").exists() || cwd.join("package.json").exists() {
        return cwd;
    }
    if let Some(parent) = cwd.parent() {
        if parent.join("ocr_weapon.py").exists() || parent.join("package.json").exists() {
            return parent.to_path_buf();
        }
    }
    cwd
}

pub fn build_state(project_root: PathBuf) -> AppState {
    let http = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .user_agent("HypershotWeaponAnalyzer-Rust/2.0")
        .build()
        .expect("build reqwest client");

    AppState {
        http,
        project_root,
        catalog_cache: Arc::new(RwLock::new(None)),
    }
}

pub fn build_router(state: AppState) -> Router {
    let static_dir = state.project_root.join("out");
    let ocr_route = Router::new()
        .route("/api/analyze-image", post(handle_analyze_image))
        .layer(DefaultBodyLimit::max(16 * 1024 * 1024));

    let api = Router::new()
        .route("/api/health", get(handle_health))
        .route("/api/weapon-image", get(handle_weapon_image))
        .route("/api/weapon-images/sync", post(handle_weapon_images_sync))
        .route("/api/engine/{op}", post(handle_engine_op))
        .merge(ocr_route)
        .with_state(state);

    let router = if static_dir.is_dir() {
        let index_file = static_dir.join("index.html");
        let serve_dir = ServeDir::new(&static_dir)
            .append_index_html_on_directories(true)
            .not_found_service(ServeFile::new(index_file));
        api.fallback_service(serve_dir)
    } else {
        api.route("/", get(handle_dev_root))
    };

    router
        .layer(CompressionLayer::new())
        .layer(CorsLayer::permissive())
}

async fn handle_dev_root() -> impl IntoResponse {
    Json(json!({
        "ok": true,
        "engine": "rust-axum",
        "message": "Rust backend aktif. Jalankan npm run build untuk menghasilkan UI statis di folder out/, atau akses lewat Next dev server."
    }))
}

async fn handle_health(State(state): State<AppState>) -> impl IntoResponse {
    let ocr_ready = state.project_root.join("ocr_weapon.py").exists();
    let static_ready = state.project_root.join("out").join("index.html").exists();
    let wasm_ready = state.project_root.join("public").join("hypershot_engine.wasm").exists()
        || state.project_root.join("out").join("hypershot_engine.wasm").exists();

    Json(json!({
        "ok": true,
        "engine": "rust-axum",
        "ocrReady": ocr_ready,
        "wasmReady": wasm_ready,
        "staticUiReady": static_ready
    }))
}

async fn handle_engine_op(AxumPath(op): AxumPath<String>, body: String) -> Response {
    let payload = if body.trim().is_empty() {
        "null"
    } else {
        body.as_str()
    };

    match dispatch(&op, payload) {
        Ok(val) => (StatusCode::OK, Json(val)).into_response(),
        Err(err) => (StatusCode::BAD_REQUEST, Json(json!({ "error": err }))).into_response(),
    }
}

async fn load_hsvalues_catalog(
    state: &AppState,
    force_fresh: bool,
) -> Result<Arc<Vec<CatalogWeapon>>, String> {
    if !force_fresh {
        let guard = state.catalog_cache.read().await;
        if let Some(cached) = guard.as_ref() {
            if Instant::now() < cached.expires_at {
                return Ok(Arc::clone(&cached.items));
            }
        }
    }

    let url = format!(
        "{}?select=name,rarity,public_image_url&order=name.asc&limit=2500",
        HSVALUES_SUPABASE_URL
    );

    let res = state
        .http
        .get(&url)
        .header("apikey", HSVALUES_ANON_KEY)
        .header(header::AUTHORIZATION, format!("Bearer {}", HSVALUES_ANON_KEY))
        .send()
        .await
        .map_err(|e| format!("Gagal menghubungi hsvalues: {}", e))?;

    if !res.status().is_success() {
        return Err(format!("Status hsvalues HTTP {}", res.status()));
    }

    let rows = res
        .json::<Vec<CatalogWeapon>>()
        .await
        .map_err(|e| format!("Format respons hsvalues tidak valid: {}", e))?;

    let arc_items = Arc::new(rows);
    {
        let mut guard = state.catalog_cache.write().await;
        *guard = Some(CachedCatalog {
            expires_at: Instant::now() + CATALOG_CACHE_TTL,
            items: Arc::clone(&arc_items),
        });
    }

    Ok(arc_items)
}

fn resolve_single_weapon(raw_name: &str, catalog: &[CatalogWeapon]) -> WeaponImageResponse {
    if let Some(hit) = match_weapon_catalog(raw_name, catalog) {
        let img = hit
            .entry
            .public_image_url
            .as_ref()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        WeaponImageResponse {
            matched_name: Some(hit.entry.name.clone()),
            rarity: hit.entry.rarity.clone(),
            image_url: img,
            confidence: (hit.confidence * 1000.0).round() / 1000.0,
        }
    } else {
        WeaponImageResponse {
            matched_name: None,
            rarity: None,
            image_url: None,
            confidence: 0.0,
        }
    }
}

async fn handle_weapon_image(
    State(state): State<AppState>,
    Query(q): Query<WeaponImageQuery>,
) -> Response {
    let raw_name = q.name.unwrap_or_default().trim().to_string();
    let force_fresh = q.refresh.as_deref() == Some("1");

    if raw_name.chars().count() < 2 {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Nama senjata terlalu pendek." })),
        )
            .into_response();
    }

    let catalog = match load_hsvalues_catalog(&state, force_fresh).await {
        Ok(c) => c,
        Err(msg) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": msg })),
            )
                .into_response();
        }
    };

    let payload = resolve_single_weapon(&raw_name, &catalog);
    (StatusCode::OK, Json(payload)).into_response()
}

async fn handle_weapon_images_sync(
    State(state): State<AppState>,
    Json(req): Json<SyncWeaponBatchReq>,
) -> Response {
    let catalog = match load_hsvalues_catalog(&state, req.refresh).await {
        Ok(c) => c,
        Err(msg) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": msg })),
            )
                .into_response();
        }
    };

    let results: Vec<SyncWeaponItemRes> = req
        .weapons
        .iter()
        .map(|w| {
            let resolved = resolve_single_weapon(&w.name, &catalog);
            let current_is_hsvalues = w
                .image_url
                .as_deref()
                .is_some_and(|u| u.contains(HSVALUES_HOST_MARKER));

            let clear_invalid = resolved.image_url.is_none() && current_is_hsvalues;

            SyncWeaponItemRes {
                id: w.id.clone(),
                matched_name: resolved.matched_name,
                rarity: resolved.rarity,
                image_url: resolved.image_url,
                confidence: resolved.confidence,
                clear_invalid,
            }
        })
        .collect();

    (
        StatusCode::OK,
        Json(json!({
            "catalogCount": catalog.len(),
            "results": results
        })),
    )
        .into_response()
}

fn sanitize_image_ext(filename: Option<&str>) -> &'static str {
    let ext = filename
        .and_then(|f| Path::new(f).extension())
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase());
    match ext.as_deref() {
        Some("jpg") | Some("jpeg") => ".jpg",
        Some("webp") => ".webp",
        Some("bmp") => ".bmp",
        _ => ".png",
    }
}

async fn handle_analyze_image(State(state): State<AppState>, mut multipart: Multipart) -> Response {
    let mut image_bytes: Option<Vec<u8>> = None;
    let mut image_filename: Option<String> = None;

    while let Ok(Some(field)) = multipart.next_field().await {
        if field.name() == Some("image") {
            image_filename = field.file_name().map(|s| s.to_string());
            match field.bytes().await {
                Ok(b) if !b.is_empty() => {
                    image_bytes = Some(b.to_vec());
                    break;
                }
                Ok(_) => {}
                Err(e) => {
                    return (
                        StatusCode::BAD_REQUEST,
                        Json(json!({ "error": format!("Gagal membaca file upload: {}", e) })),
                    )
                        .into_response();
                }
            }
        }
    }

    let Some(bytes) = image_bytes else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "File gambar tidak ditemukan." })),
        )
            .into_response();
    };

    let ext = sanitize_image_ext(image_filename.as_deref());
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let seq = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let temp_path = std::env::temp_dir().join(format!("hypershot-ocr-{}-{}{}", stamp, seq, ext));

    if let Err(e) = tokio::fs::write(&temp_path, &bytes).await {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": format!("Gagal menyimpan file sementara: {}", e) })),
        )
            .into_response();
    }

    let script_path = state.project_root.join("ocr_weapon.py");
    let run_result = tokio::time::timeout(
        OCR_TIMEOUT,
        tokio::process::Command::new("python")
            .arg(&script_path)
            .arg(&temp_path)
            .env("PYTHONIOENCODING", "utf-8")
            .output(),
    )
    .await;

    let _ = tokio::fs::remove_file(&temp_path).await;

    let output = match run_result {
        Ok(Ok(out)) => out,
        Ok(Err(e)) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": format!("Gagal menjalankan Python OCR: {}", e) })),
            )
                .into_response();
        }
        Err(_) => {
            return (
                StatusCode::GATEWAY_TIMEOUT,
                Json(json!({ "error": "Analisis gambar melebihi batas waktu 30 detik." })),
            )
                .into_response();
        }
    };

    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();

    if !stderr.is_empty() && stdout.is_empty() {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": stderr })),
        )
            .into_response();
    }

    let json_line = stdout
        .lines()
        .rev()
        .find(|line| line.trim_start().starts_with('{'))
        .unwrap_or(stdout.as_str())
        .trim();

    match serde_json::from_str::<Value>(json_line) {
        Ok(parsed) => (StatusCode::OK, Json(parsed)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({
                "error": format!("Gagal memproses output OCR: {}", e),
                "raw": stdout
            })),
        )
            .into_response(),
    }
}

pub async fn run() {
    let host = std::env::var("HOST").unwrap_or_else(|_| "127.0.0.1".to_string());
    let port: u16 = std::env::var("PORT")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(3000);

    let root = resolve_project_root();
    let state = build_state(root.clone());
    let static_exists = root.join("out").join("index.html").exists();
    let app = build_router(state);

    let addr: SocketAddr = format!("{}:{}", host, port)
        .parse()
        .expect("valid HOST:PORT bind address");

    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .expect("bind TCP listener");

    println!(
        "Hypershot Rust server berjalan di http://{} (UI statis: {})",
        addr,
        if static_exists {
            "aktif (out/)"
        } else {
            "mode API only"
        }
    );

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await
        .expect("serve axum app");
}

async fn shutdown_signal() {
    let _ = tokio::signal::ctrl_c().await;
    println!("Mematikan Hypershot Rust server...");
}
