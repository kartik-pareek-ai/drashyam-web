use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::Arc;

use axum::{
    body::Body,
    extract::{Path, State},
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;

use crate::state::{AppState, DownloadJob, DownloadStatus, StreamKind};

/// GET /api/downloads — list all download jobs.
pub async fn list(State(state): State<Arc<AppState>>) -> Response {
    let downloads = state.downloads.lock().unwrap();
    let mut jobs: Vec<DownloadJob> = downloads.values().cloned().collect();
    jobs.sort_by(|a, b| a.filename.cmp(&b.filename));
    Json(jobs).into_response()
}

#[derive(Debug, Deserialize)]
pub struct CreateDownloadRequest {
    /// Proxy session id created by /api/play.
    pub session_id: String,
    /// Desired file name (sanitized server-side).
    pub filename: Option<String>,
}

fn update_job(state: &AppState, id: &str, f: impl FnOnce(&mut DownloadJob)) {
    if let Some(job) = state.downloads.lock().unwrap().get_mut(id) {
        f(job);
    }
}

/// POST /api/downloads — start a download through the session's proxy.
///
/// The download is fetched from this server's own `/api/proxy/{session}`
/// endpoint so the stored headers (signed cookies etc.) are injected exactly
/// like during playback.
pub async fn create(
    State(state): State<Arc<AppState>>,
    Json(body): Json<CreateDownloadRequest>,
) -> Response {
    let Some(session) = state.get_session(&body.session_id) else {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "unknown or expired session" })),
        )
            .into_response();
    };
    if session.kind != StreamKind::File {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "only direct-file streams can be downloaded (DASH/HLS downloads are not supported yet)"
            })),
        )
            .into_response();
    }

    let id = uuid::Uuid::new_v4().simple().to_string();
    let raw_name = body
        .filename
        .clone()
        .unwrap_or_else(|| session.url.rsplit('/').next().unwrap_or("video").to_string());
    let dot = raw_name.rfind('.').filter(|&i| {
        let ext = &raw_name[i + 1..];
        !ext.is_empty() && ext.len() <= 5 && ext.chars().all(|c| c.is_ascii_alphanumeric())
    });
    let (stem_src, name_ext) = match dot {
        Some(i) => (&raw_name[..i], Some(raw_name[i + 1..].to_string())),
        None => (raw_name.as_str(), None),
    };
    let stem = drashyam::download::safe_file_stem(stem_src);
    let ext = name_ext.unwrap_or_else(|| {
        session
            .url
            .split(['?', '#'])
            .next()
            .unwrap_or("")
            .rsplit('.')
            .next()
            .filter(|e| e.len() <= 5 && e.chars().all(|c| c.is_ascii_alphanumeric()))
            .unwrap_or("mp4")
            .to_string()
    });
    let filename = format!("{stem}.{ext}");

    let dir = drashyam::service::resolve_download_dir(None);
    if let Err(e) = tokio::fs::create_dir_all(&dir).await {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("download dir: {e}") })),
        )
            .into_response();
    }
    // Internal path is unique per job so same-named jobs can never share a
    // .part file or overwrite each other's completed download.
    let destination = dir.join(format!("{id}.{ext}"));

    state.downloads.lock().unwrap().insert(
        id.clone(),
        DownloadJob {
            id: id.clone(),
            filename: filename.clone(),
            downloaded: 0,
            total: None,
            bytes_per_second: 0.0,
            status: DownloadStatus::Queued,
            error: None,
            path: Some(destination.to_string_lossy().to_string()),
        },
    );

    let cancel = Arc::new(std::sync::atomic::AtomicBool::new(false));
    state
        .download_cancels
        .lock()
        .unwrap()
        .insert(id.clone(), cancel.clone());

    let proxy_url = format!("http://{}/api/proxy/{}", state.bind_addr, body.session_id);
    // Downloads stream for a long time — use the client without a total deadline.
    let http = state.http_stream.clone();
    let state_for_task = state.clone();
    let job_id = id.clone();

    tokio::spawn(async move {
        update_job(&state_for_task, &job_id, |j| j.status = DownloadStatus::Downloading);
        let result = drashyam::download::download(
            &http,
            &proxy_url,
            &destination,
            cancel,
            |progress| {
                update_job(&state_for_task, &job_id, |j| {
                    j.downloaded = progress.downloaded;
                    j.total = progress.total;
                    j.bytes_per_second = progress.bytes_per_second;
                });
            },
        )
        .await;

        match result {
            Ok(drashyam::download::DownloadOutcome::Completed { bytes }) => {
                update_job(&state_for_task, &job_id, |j| {
                    j.status = DownloadStatus::Completed;
                    j.downloaded = bytes;
                    j.bytes_per_second = 0.0;
                });
            }
            Ok(drashyam::download::DownloadOutcome::Paused { .. }) => {
                update_job(&state_for_task, &job_id, |j| {
                    j.status = DownloadStatus::Paused;
                });
            }
            Err(drashyam::download::DownloadError::Paused) => {
                update_job(&state_for_task, &job_id, |j| {
                    j.status = DownloadStatus::Paused;
                });
            }
            Err(e) => {
                let cancelled = state_for_task
                    .download_cancels
                    .lock()
                    .unwrap()
                    .get(&job_id)
                    .is_some_and(|c| c.load(Ordering::Relaxed));
                update_job(&state_for_task, &job_id, |j| {
                    j.status = if cancelled {
                        DownloadStatus::Cancelled
                    } else {
                        DownloadStatus::Failed
                    };
                    j.error = Some(e.user_message());
                });
            }
        }
        state_for_task
            .download_cancels
            .lock()
            .unwrap()
            .remove(&job_id);
    });

    (
        StatusCode::ACCEPTED,
        Json(serde_json::json!({ "id": id, "filename": filename })),
    )
        .into_response()
}

/// POST /api/downloads/{id}/cancel
pub async fn cancel(State(state): State<Arc<AppState>>, Path(id): Path<String>) -> Response {
    if let Some(cancel) = state.download_cancels.lock().unwrap().get(&id) {
        cancel.store(true, Ordering::Relaxed);
    }
    update_job(&state, &id, |j| {
        if matches!(j.status, DownloadStatus::Downloading | DownloadStatus::Queued) {
            j.status = DownloadStatus::Cancelled;
        }
    });
    Json(serde_json::json!({ "ok": true })).into_response()
}

/// GET /api/downloads/{id}/file — stream the finished file to the browser.
pub async fn file(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Response {
    let (path, filename) = {
        let downloads = state.downloads.lock().unwrap();
        match downloads.get(&id) {
            Some(job) if job.status == DownloadStatus::Completed => (
                job.path.clone().map(PathBuf::from),
                job.filename.clone(),
            ),
            Some(_) => {
                return (
                    StatusCode::CONFLICT,
                    Json(serde_json::json!({ "error": "download not completed" })),
                )
                    .into_response()
            }
            None => return StatusCode::NOT_FOUND.into_response(),
        }
    };
    let Some(path) = path else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let file = match tokio::fs::File::open(&path).await {
        Ok(f) => f,
        Err(_) => return StatusCode::NOT_FOUND.into_response(),
    };
    let stream = futures_util::stream::unfold(file, |mut f| async move {
        let mut buf = vec![0u8; 64 * 1024];
        use tokio::io::AsyncReadExt;
        match f.read(&mut buf).await {
            Ok(0) => None,
            Ok(n) => {
                buf.truncate(n);
                Some((Ok::<bytes::Bytes, std::io::Error>(bytes::Bytes::from(buf)), f))
            }
            Err(e) => Some((Err(e), f)),
        }
    });
    let mut res = Response::new(Body::from_stream(stream));
    let headers = res.headers_mut();
    let mime = match path.extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase()) {
        Some(ext) if ext == "mp4" || ext == "m4v" => "video/mp4",
        Some(ext) if ext == "mkv" => "video/x-matroska",
        Some(ext) if ext == "webm" => "video/webm",
        Some(ext) if ext == "ts" || ext == "m2ts" => "video/mp2t",
        Some(ext) if ext == "mov" => "video/quicktime",
        Some(ext) if ext == "avi" => "video/x-msvideo",
        _ => "application/octet-stream",
    };
    if let Ok(v) = header::HeaderValue::from_str(mime) {
        headers.insert(header::CONTENT_TYPE, v);
    }
    if let Ok(v) = header::HeaderValue::from_str(&format!("attachment; filename=\"{filename}\"")) {
        headers.insert(header::CONTENT_DISPOSITION, v);
    }
    res
}

/// DELETE /api/downloads/{id} — remove the job record (keeps the file on disk).
pub async fn remove(State(state): State<Arc<AppState>>, Path(id): Path<String>) -> Response {
    if let Some(cancel) = state.download_cancels.lock().unwrap().remove(&id) {
        cancel.store(true, Ordering::Relaxed);
    }
    state.downloads.lock().unwrap().remove(&id);
    Json(serde_json::json!({ "ok": true })).into_response()
}
