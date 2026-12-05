use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use drashyam::favorites::FavoritesManager;
use drashyam::history::HistoryManager;
use drashyam::service::MovieBoxService;

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum StreamKind {
    File,
    Dash,
    Hls,
}

impl StreamKind {
    pub fn detect(url: &str) -> Self {
        let clean = url.split(['?', '#']).next().unwrap_or(url).to_ascii_lowercase();
        if clean.ends_with(".mpd") || clean.contains("/dash/") {
            Self::Dash
        } else if clean.ends_with(".m3u8") || clean.contains(".m3u8?") {
            Self::Hls
        } else {
            Self::File
        }
    }
}

#[derive(Debug, Clone)]
pub struct ProxySession {
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub kind: StreamKind,
    pub created: Instant,
}

impl ProxySession {
    pub fn new(url: String, headers: Vec<(String, String)>) -> Self {
        let kind = StreamKind::detect(&url);
        Self {
            url,
            headers,
            kind,
            created: Instant::now(),
        }
    }

    pub fn is_expired(&self) -> bool {
        self.created.elapsed().as_secs() > 6 * 3600
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DownloadStatus {
    Queued,
    Downloading,
    Paused,
    Completed,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct DownloadJob {
    pub id: String,
    pub filename: String,
    pub downloaded: u64,
    pub total: Option<u64>,
    pub bytes_per_second: f64,
    pub status: DownloadStatus,
    pub error: Option<String>,
    pub path: Option<String>,
}

#[derive(Clone)]
pub struct AppState {
    pub service: Arc<MovieBoxService>,
    pub http: reqwest::Client,
    /// Client that never follows redirects automatically — the proxy validates
    /// each hop itself so a public URL cannot bounce the server into an
    /// internal address.
    pub http_stream: reqwest::Client,
    pub sessions: Arc<Mutex<HashMap<String, ProxySession>>>,
    pub history: Arc<Mutex<HistoryManager>>,
    pub favorites: Arc<Mutex<FavoritesManager>>,
    pub downloads: Arc<Mutex<HashMap<String, DownloadJob>>>,
    pub download_cancels: Arc<Mutex<HashMap<String, Arc<std::sync::atomic::AtomicBool>>>>,
    pub bind_addr: String,
}

impl AppState {
    pub fn new(bind_addr: String) -> Self {
        let http = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(30))
            .user_agent(drashyam::net::APP_HTTP_USER_AGENT)
            .build()
            .unwrap_or_default();
        let http_stream = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(60))
            .redirect(reqwest::redirect::Policy::none())
            .user_agent(drashyam::net::APP_HTTP_USER_AGENT)
            .build()
            .unwrap_or_else(|_| http.clone());
        Self {
            service: Arc::new(MovieBoxService::new()),
            http,
            http_stream,
            sessions: Arc::new(Mutex::new(HashMap::new())),
            history: Arc::new(Mutex::new(HistoryManager::new())),
            favorites: Arc::new(Mutex::new(FavoritesManager::new())),
            downloads: Arc::new(Mutex::new(HashMap::new())),
            download_cancels: Arc::new(Mutex::new(HashMap::new())),
            bind_addr,
        }
    }

    pub fn create_session(&self, url: String, headers: Vec<(String, String)>) -> String {
        let id = uuid::Uuid::new_v4().simple().to_string();
        let mut sessions = self.sessions.lock().unwrap();
        sessions.retain(|_, s| !s.is_expired());
        sessions.insert(id.clone(), ProxySession::new(url, headers));
        id
    }

    pub fn get_session(&self, id: &str) -> Option<ProxySession> {
        let mut sessions = self.sessions.lock().unwrap();
        sessions.retain(|_, s| !s.is_expired());
        sessions.get(id).cloned()
    }
}
