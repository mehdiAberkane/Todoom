use super::*;

// ---- Public sites ---------------------------------------------------------------
// What WordPress.org says of a board's plugin (TOD-336). Read from here: the page may
// contact nothing. No account nor token is involved, the addresses are fixed
// (src/lib/pluginAsks.json, which the todoom MCP server reads too) and only the plugin's
// name goes in them. It comes from the board's file, which anyone who can write the
// synced folder controls: it is checked, and read once allowed on this computer.

/// More than any answer: a site that sends more is not believed.
const MAX_SITE_ANSWER: usize = 4 * 1024 * 1024;

/// A question to a site, in src/lib/*Asks.json.
#[derive(Clone, Debug, PartialEq, serde::Deserialize)]
pub(crate) struct SiteAsk {
    pub(crate) method: String,
    pub(crate) url: String,
    #[serde(default)]
    pub(crate) depth: Option<String>,
    #[serde(default)]
    pub(crate) body: Option<String>,
}

static PLUGIN_ASKS: std::sync::LazyLock<HashMap<String, SiteAsk>> =
    std::sync::LazyLock::new(|| {
        serde_json::from_str(include_str!("../../src/lib/pluginAsks.json"))
            .expect("pluginAsks.json")
    });

/// A plugin's short name on WordPress.org, as isPluginSlug in wpPlugin.ts.
pub(crate) fn is_plugin_slug(slug: &str) -> bool {
    (1..=100).contains(&slug.len())
        && !slug.starts_with('-')
        && slug
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

/// The question about a plugin, once it is allowed on this computer.
pub(crate) fn plugin_ask(
    slug: &str,
    what: &str,
    choices: &HashMap<String, bool>,
) -> Result<SiteAsk, String> {
    let ask = PLUGIN_ASKS
        .get(what)
        .filter(|_| is_plugin_slug(slug))
        .ok_or("badrepo")?;
    repo_allowed("wordpress", "wordpress.org", slug, choices)?;
    Ok(SiteAsk {
        url: ask.url.replace("{slug}", slug),
        ..ask.clone()
    })
}

/// One client for every question: https only, no redirect to follow elsewhere, no cookie.
static CLIENT: std::sync::LazyLock<Result<reqwest::Client, String>> =
    std::sync::LazyLock::new(|| {
        // The updater sets the same one, if it was asked first.
        let _ = rustls::crypto::ring::default_provider().install_default();
        reqwest::Client::builder()
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .timeout(REVIEW_TIMEOUT)
            .user_agent(concat!("Todoom/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|e| e.to_string())
    });

/// The code for a refusal, as the interface explains it (reviewError in reviews.ts).
fn status_error(status: u16) -> Option<String> {
    match status {
        200..=299 => None,
        404 | 410 => Some("notfound".into()),
        _ => Some(format!("failed:HTTP {status}")),
    }
}

/// Asks a site and gives its answer as text, at most MAX_SITE_ANSWER.
pub(crate) async fn ask_site(ask: SiteAsk) -> Result<String, String> {
    Ok(send_site(ask).await?.0)
}

/// The answer, and the latest revision when an SVN repository gave it.
async fn send_site(ask: SiteAsk) -> Result<(String, Option<String>), String> {
    let failed = |e: reqwest::Error| {
        if e.is_timeout() {
            "failed:timeout".to_string()
        } else {
            format!("failed:{}", e.without_url())
        }
    };
    let client = CLIENT.as_ref().map_err(|e| format!("failed:{e}"))?;
    let method = reqwest::Method::from_bytes(ask.method.as_bytes()).map_err(|_| "badrepo")?;
    let mut request = client.request(method, &ask.url);
    if let Some(depth) = ask.depth {
        request = request.header("Depth", depth);
    }
    if let Some(body) = ask.body {
        request = request.header("Content-Type", "text/xml").body(body);
    }
    let mut answer = request.send().await.map_err(failed)?;
    if let Some(error) = status_error(answer.status().as_u16()) {
        return Err(error);
    }
    let youngest = answer
        .headers()
        .get("SVN-Youngest-Rev")
        .and_then(|v| v.to_str().ok())
        .filter(|v| (1..=15).contains(&v.len()) && v.bytes().all(|b| b.is_ascii_digit()))
        .map(str::to_string);
    let mut kept = Vec::new();
    while let Some(chunk) = answer.chunk().await.map_err(failed)? {
        if kept.len() + chunk.len() > MAX_SITE_ANSWER {
            return Err("failed:answer too long".into());
        }
        kept.extend_from_slice(&chunk);
    }
    Ok((String::from_utf8_lossy(&kept).into_owned(), youngest))
}

/// The repositories and plugins allowed on this computer.
fn allowed_here(app: &AppHandle) -> HashMap<String, bool> {
    let state = app.state::<AppState>();
    let cfg = state.config.lock().unwrap();
    cfg.forge_repos.clone().unwrap_or_default()
}

/// What WordPress.org says of a plugin, as it says it (read by wpPlugin.ts).
#[tauri::command]
pub(crate) async fn read_plugin(
    app: AppHandle,
    slug: String,
    what: String,
) -> Result<String, String> {
    let ask = plugin_ask(&slug, &what, &allowed_here(&app))?;
    ask_site(ask).await
}

static SVN_ASKS: std::sync::LazyLock<HashMap<String, SiteAsk>> = std::sync::LazyLock::new(|| {
    serde_json::from_str(include_str!("../../src/lib/svnAsks.json")).expect("svnAsks.json")
});

/// A question to an SVN repository (TOD-340), once it is allowed on this computer: a
/// plugin's with the plugin, as svnKey in svn.ts.
fn svn_ask(
    host: &str,
    path: &str,
    what: &str,
    choices: &HashMap<String, bool>,
) -> Result<SiteAsk, String> {
    let ask = SVN_ASKS.get(what).ok_or("badrepo")?;
    repo_key("svn", host, path).ok_or("badrepo")?;
    if host == "plugins.svn.wordpress.org" {
        let slug = path.split('/').next().unwrap_or_default();
        repo_allowed("wordpress", "wordpress.org", slug, choices)?;
    } else {
        repo_allowed("svn", host, path, choices)?;
    }
    Ok(SiteAsk {
        url: ask.url.replace("{host}", host).replace("{path}", path),
        ..ask.clone()
    })
}

/// The latest commits of an SVN repository, as it says them (read by svn.ts): over https,
/// as the svn client asks, so none has to be installed.
#[tauri::command]
pub(crate) async fn read_svn(app: AppHandle, host: String, path: String) -> Result<String, String> {
    svn_log(&host, &path, &allowed_here(&app)).await
}

async fn svn_log(
    host: &str,
    path: &str,
    choices: &HashMap<String, bool>,
) -> Result<String, String> {
    let (_, youngest) = send_site(svn_ask(host, path, "head", choices)?).await?;
    let youngest = youngest.ok_or("failed:not svn")?;
    let mut log = svn_ask(host, path, "log", choices)?;
    log.body = log.body.map(|b| b.replace("{revision}", &youngest));
    ask_site(log).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn allowed(key: &str) -> HashMap<String, bool> {
        HashMap::from([(key.to_string(), true)])
    }

    #[test]
    fn a_plugin_is_read_at_fixed_addresses_once_allowed() {
        let yes = allowed("wordpress:wordpress.org/password-policy");
        for what in PLUGIN_ASKS.keys() {
            let ask = plugin_ask("password-policy", what, &yes).unwrap();
            let host = ask.url.strip_prefix("https://").unwrap();
            let host = host.split('/').next().unwrap();
            assert!(
                [
                    "api.wordpress.org",
                    "plugins.svn.wordpress.org",
                    "wordpress.org"
                ]
                .contains(&host),
                "{host}"
            );
            assert!(ask.url.contains("password-policy") && !ask.url.contains('{'));
            assert!(["GET", "PROPFIND"].contains(&ask.method.as_str()));
        }
        assert_eq!(
            plugin_ask("password-policy", "info", &HashMap::new()).unwrap_err(),
            "unapprovedrepo:wordpress.org/password-policy"
        );
        let no = HashMap::from([("wordpress:wordpress.org/akismet".to_string(), false)]);
        assert_eq!(
            plugin_ask("akismet", "info", &no).unwrap_err(),
            "refusedrepo:wordpress.org/akismet"
        );
        assert_eq!(
            plugin_ask("akismet", "secrets", &no).unwrap_err(),
            "badrepo"
        );
    }

    #[test]
    fn only_a_plain_name_is_a_plugin() {
        for slug in ["akismet", "password-policy", "404-page", "a"] {
            assert!(is_plugin_slug(slug), "{slug}");
            assert!(repo_key("wordpress", "wordpress.org", slug).is_some());
        }
        for slug in [
            "", "-x", "a/b", "../x", "a b", "A", "a?x=1", "a#b", "é", "a.b",
        ] {
            assert!(!is_plugin_slug(slug), "{slug}");
            assert_eq!(repo_key("wordpress", "wordpress.org", slug), None, "{slug}");
        }
        // A plugin is not a repository gh or glab may be asked about.
        assert!(review_args("wordpress", "wordpress.org", "akismet").is_none());
        assert!(ci_args("wordpress", "wordpress.org", "akismet", "runs", None).is_none());
    }

    #[test]
    fn a_refusal_gets_its_code() {
        assert_eq!(status_error(207), None);
        assert_eq!(status_error(404).as_deref(), Some("notfound"));
        assert_eq!(status_error(302).as_deref(), Some("failed:HTTP 302"));
    }

    /// Asks WordPress.org for real: cargo test -- --ignored asks_wordpress
    #[test]
    #[ignore = "needs the network"]
    fn asks_wordpress() {
        let yes = allowed("wordpress:wordpress.org/akismet");
        for what in PLUGIN_ASKS.keys() {
            let ask = plugin_ask("akismet", what, &yes).unwrap();
            let text = tauri::async_runtime::block_on(ask_site(ask)).unwrap();
            println!("{what}: {} {}", text.len(), &text[..80.min(text.len())]);
        }
        let none = allowed("wordpress:wordpress.org/zz-nope-nope-zz");
        let ask = plugin_ask("zz-nope-nope-zz", "info", &none).unwrap();
        assert_eq!(
            tauri::async_runtime::block_on(ask_site(ask)).unwrap_err(),
            "notfound"
        );
    }

    #[test]
    fn an_svn_repository_is_read_once_allowed() {
        let (host, path) = ("svn.example.org", "repos/Site/trunk");
        assert_eq!(
            svn_ask(host, path, "log", &HashMap::new()).unwrap_err(),
            "unapprovedrepo:svn.example.org/repos/site/trunk"
        );
        let yes = allowed("svn:svn.example.org/repos/site/trunk");
        let ask = svn_ask(host, path, "log", &yes).unwrap();
        assert_eq!(ask.url, "https://svn.example.org/repos/Site/trunk");
        assert!(ask.body.unwrap().contains("{revision}"));
        // A plugin's goes with the plugin, whatever the folder.
        let plugin = allowed("wordpress:wordpress.org/akismet");
        let wordpress = "plugins.svn.wordpress.org";
        assert!(svn_ask(wordpress, "akismet/trunk", "head", &plugin).is_ok());
        assert!(svn_ask(wordpress, "other", "head", &plugin).is_err());
        for (host, path) in [
            ("a/b", "x"),
            ("user:pass@host", "x"),
            ("host", "../x"),
            ("host", "x?y"),
            ("host", ""),
            ("host", "a//b"),
        ] {
            assert_eq!(
                svn_ask(host, path, "head", &yes).unwrap_err(),
                "badrepo",
                "{host} {path}"
            );
        }
    }

    /// Asks real repositories: cargo test -- --ignored asks_svn
    #[test]
    #[ignore = "needs the network"]
    fn asks_svn() {
        for (host, path, key) in [
            (
                "plugins.svn.wordpress.org",
                "password-policy",
                "wordpress:wordpress.org/password-policy",
            ),
            (
                "svn.apache.org",
                "repos/asf/subversion/trunk",
                "svn:svn.apache.org/repos/asf/subversion/trunk",
            ),
        ] {
            let text = tauri::async_runtime::block_on(svn_log(host, path, &allowed(key))).unwrap();
            println!("{host}: {} commits", text.matches("<S:log-item>").count());
            assert!(text.contains("log-item"));
        }
    }
}
