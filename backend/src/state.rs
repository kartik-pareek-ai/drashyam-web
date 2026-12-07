use std::collections::{HashMap, HashSet};
use std::hash::{BuildHasher, RandomState};
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::Instant;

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
        let clean = url
            .split(['?', '#'])
            .next()
            .unwrap_or(url)
            .to_ascii_lowercase();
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
    refs: Arc<Mutex<HashSet<u64>>>,
    hasher: RandomState,
    /// Hosts the `u=` override may fetch: the session URL's host plus every
    /// host seen in manifests this session served and provider-verified
    /// subtitle hosts. Anything else is refused so the proxy cannot be used
    /// as an open relay.
    pub allowed_hosts: Arc<Mutex<HashSet<String>>>,
}

impl ProxySession {
    pub fn new(url: String, headers: Vec<(String, String)>) -> Self {
        let kind = StreamKind::detect(&url);
        let mut allowed_hosts = HashSet::new();
        if let Ok(parsed) = url::Url::parse(&url) {
            if let Some(host) = parsed.host_str() {
                allowed_hosts.insert(host.to_ascii_lowercase());
            }
        }
        Self {
            url,
            headers,
            kind,
            created: Instant::now(),
            refs: Default::default(),
            hasher: RandomState::new(),
            allowed_hosts: Arc::new(Mutex::new(allowed_hosts)),
        }
    }

    pub fn register_reference(&self, url: &url::Url) {
        let mut refs = self.refs.lock().unwrap();
        if refs.len() < 32768 {
            refs.insert(self.hasher.hash_one(url.as_str()));
        }
        if let Some(host) = url.host_str() {
            self.allow_host(host);
        }
    }

    pub fn issued_reference(&self, raw: &str) -> bool {
        url::Url::parse(raw).ok().is_some_and(|u| {
            self.refs
                .lock()
                .unwrap()
                .contains(&self.hasher.hash_one(u.as_str()))
        })
    }

    pub fn allow_host(&self, host: &str) {
        let mut hosts = self.allowed_hosts.lock().unwrap();
        if hosts.len() < 128 {
            hosts.insert(host.to_ascii_lowercase());
        }
    }

    pub fn is_host_allowed(&self, host: &str) -> bool {
        self.allowed_hosts
            .lock()
            .unwrap()
            .contains(&host.to_ascii_lowercase())
    }

    pub fn is_expired(&self) -> bool {
        self.created.elapsed().as_secs() > 6 * 3600
    }
}

#[derive(Clone)]
pub struct AppState {
    pub service: Arc<MovieBoxService>,
    /// Client that never follows redirects automatically — the proxy validates
    /// each hop itself so a public URL cannot bounce the server into an
    /// internal address.
    pub http_stream: reqwest::Client,
    /// HTTP clients pinned to SSRF-validated addresses, keyed by domain, so a
    /// DNS rebind between the safety check and connect cannot reach internal
    /// IPs. Bounded — cleared wholesale when full.
    pub pinned: Arc<Mutex<HashMap<String, reqwest::Client>>>,
    pub sessions: Arc<Mutex<HashMap<String, ProxySession>>>,
}

impl AppState {
    pub fn new() -> Self {
        // No total deadline: media bodies legitimately stream for minutes.
        // Bound connection setup and per-read stalls instead.
        let http_stream = reqwest::Client::builder()
            .connect_timeout(std::time::Duration::from_secs(15))
            .read_timeout(std::time::Duration::from_secs(120))
            .pool_idle_timeout(std::time::Duration::from_secs(90))
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy()
            .user_agent(drashyam::net::APP_HTTP_USER_AGENT)
            // Fail closed: reqwest's default client follows redirects and
            // honours env proxies — neither is acceptable here.
            .build()
            .expect("failed to build stream HTTP client");
        Self {
            service: Arc::new(MovieBoxService::new()),
            http_stream,
            pinned: Arc::new(Mutex::new(HashMap::new())),
            sessions: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    /// Client whose DNS for `domain` is pinned to the already-validated
    /// `addrs` (see `ssrf::public_addrs`).
    pub fn pinned_client(&self, domain: &str, addrs: &[SocketAddr]) -> reqwest::Client {
        if let Some(client) = self.pinned.lock().unwrap().get(domain) {
            return client.clone();
        }
        let client = reqwest::Client::builder()
            .connect_timeout(std::time::Duration::from_secs(15))
            .read_timeout(std::time::Duration::from_secs(120))
            .pool_idle_timeout(std::time::Duration::from_secs(90))
            .redirect(reqwest::redirect::Policy::none())
            // Never route through env-configured proxies: the SSRF-checked,
            // DNS-pinned address must be the one actually connected to.
            .no_proxy()
            .resolve_to_addrs(domain, addrs)
            // A trailing-dot hostname (example.com.) bypasses the override
            // registered for example.com — pin both spellings.
            .resolve_to_addrs(&format!("{domain}."), addrs)
            .user_agent(drashyam::net::APP_HTTP_USER_AGENT)
            // Fail closed: an unpinned fallback would defeat the SSRF check.
            .build()
            .expect("failed to build pinned HTTP client");
        let mut map = self.pinned.lock().unwrap();
        if map.len() >= 64 {
            map.clear();
        }
        map.insert(domain.to_string(), client.clone());
        client
    }

    pub fn create_session(&self, url: String, headers: Vec<(String, String)>) -> String {
        let id = uuid::Uuid::new_v4().simple().to_string();
        let mut sessions = self.sessions.lock().unwrap();
        sessions.retain(|_, s| !s.is_expired());
        // Bound memory: each /api/play mints a session, so cap the map and
        // evict the oldest entries when full.
        const MAX_SESSIONS: usize = 8192;
        if sessions.len() >= MAX_SESSIONS {
            let mut by_age: Vec<_> = sessions
                .iter()
                .map(|(k, s)| (k.clone(), s.created))
                .collect();
            by_age.sort_by_key(|(_, created)| *created);
            for (k, _) in by_age.into_iter().take(1024) {
                sessions.remove(&k);
            }
        }
        sessions.insert(id.clone(), ProxySession::new(url, headers));
        id
    }

    pub fn get_session(&self, id: &str) -> Option<ProxySession> {
        let mut sessions = self.sessions.lock().unwrap();
        if sessions.get(id)?.is_expired() {
            sessions.remove(id);
            return None;
        }
        sessions.get(id).cloned()
    }
}
