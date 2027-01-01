use super::*;

// ---- Pull / merge requests ------------------------------------------------------
// The open pull requests (GitHub) or merge requests (GitLab) of a board's
// repository, read through the gh and glab tools already signed in on this
// computer: Todoom stores no token. The repository comes from the board's file,
// which anyone who can write the synced folder controls: host and path are
// checked, the arguments are fixed and no shell is involved.

pub(crate) const REVIEW_TIMEOUT: Duration = Duration::from_secs(25);

/// A host name: letters, digits, dots and dashes.
pub(crate) fn is_forge_host(host: &str) -> bool {
    !host.is_empty()
        && host.len() <= 253
        && !host.starts_with(['-', '.'])
        && host
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
}

/// owner/repo on GitHub, group/…/project on GitLab: plain names, never an option or "..".
pub(crate) fn is_forge_path(forge: &str, path: &str) -> bool {
    // A plugin of WordPress.org is allowed as a repository is, by its name alone (sites.rs).
    if forge == "wordpress" {
        return is_plugin_slug(path);
    }
    let parts: Vec<&str> = path.split('/').collect();
    let count_ok = match forge {
        "github" => parts.len() == 2,
        "gitlab" => (2..=20).contains(&parts.len()),
        // Any folder of an SVN repository (sites.rs).
        "svn" => parts.len() <= 20,
        _ => false,
    };
    count_ok
        && parts.iter().all(|p| {
            !p.is_empty()
                && p.len() <= 100
                && !p.starts_with(['-', '.'])
                && p.chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-'))
        })
}

/// One question per repository and per look (one gh or glab launched, not two):
/// the open ones, the latest merged ones (the interface keeps the last 24 hours),
/// the latest closed without merging (their cards' merge request becomes closed, TOD-69),
/// the release under way: the pipeline of the latest tag, and its release page
/// (TOD-78), and the CI of the default branch after a merge: its latest pipeline, found
/// among the latest branch pipelines by the default branch's name (TOD-110). Only the open
/// ones' CI is asked: nothing shows it once merged or closed (TOD-251). Read by
/// gitlabReviews in reviews.ts.
///
/// For GitHub, with each check of the last commit (the CI state is worked
/// out as before, in ciOfChecks), and the release under way: the workflows the latest
/// tag started (their check suites carry the tag's name), and its release page (TOD-78),
/// and the CI of the default branch after a merge: the workflows its latest commit
/// started on it (TOD-110). Read by githubReviews in reviews.ts.
///
/// The questions are in the file the todoom MCP server reads too (TOD-293).
static REVIEW_QUERIES: std::sync::LazyLock<HashMap<String, String>> =
    std::sync::LazyLock::new(|| {
        serde_json::from_str(include_str!("../../src/lib/reviewQueries.json"))
            .expect("reviewQueries.json")
    });

/// The hosts each tool talks to by default; any other one must be allowed on this computer.
pub(crate) const DEFAULT_FORGE_HOSTS: [&str; 2] = ["github.com", "gitlab.com"];

/// May the PR/MR panel contact this host? The repository comes from the board's file,
/// which anyone who can write the synced folder chooses: a host other than github.com
/// or gitlab.com is contacted only once the user allowed it here. Err holds the code
/// the interface explains: "unapproved:<host>" (to ask) or "refused:<host>".
pub(crate) fn forge_host_allowed(
    forge: &str,
    host: &str,
    choices: &HashMap<String, bool>,
) -> Result<(), String> {
    let host = host.to_ascii_lowercase();
    match forge {
        // Todoom reads GitHub at github.com only (gh would send GH_ENTERPRISE_TOKEN elsewhere).
        "github" if host == "github.com" => Ok(()),
        "github" => Err("badrepo".into()),
        _ if DEFAULT_FORGE_HOSTS.contains(&host.as_str()) => Ok(()),
        _ => match choices.get(&host) {
            Some(true) => Ok(()),
            Some(false) => Err(format!("refused:{host}")),
            None => Err(format!("unapproved:{host}")),
        },
    }
}

/// A repository's name in this computer's answers: "forge:host/path", in lower case, as
/// repoKey in reviews.ts. None when it isn't a plain one.
pub(crate) fn repo_key(forge: &str, host: &str, path: &str) -> Option<String> {
    (is_forge_host(host) && is_forge_path(forge, path))
        .then(|| format!("{forge}:{host}/{path}").to_ascii_lowercase())
}

/// May this repository be read? A board names it, in a file others may write, and gh or
/// glab reads it with the user's own account: only once allowed on this computer (TOD-244).
pub(crate) fn repo_allowed(
    forge: &str,
    host: &str,
    path: &str,
    choices: &HashMap<String, bool>,
) -> Result<(), String> {
    let key = repo_key(forge, host, path).ok_or("badrepo")?;
    let shown = &key[forge.len() + 1..];
    match choices.get(&key) {
        Some(true) => Ok(()),
        Some(false) => Err(format!("refusedrepo:{shown}")),
        None => Err(format!("unapprovedrepo:{shown}")),
    }
}

/// Everything asked before gh or glab is launched: the command for a plain repository,
/// on a host and for a repository allowed here.
pub(crate) fn review_command(
    forge: &str,
    host: &str,
    path: &str,
    cfg: &Config,
) -> Result<(&'static str, Vec<String>), String> {
    let command = review_args(forge, host, path).ok_or("badrepo")?;
    forge_allowed(forge, host, path, cfg)?;
    Ok(command)
}

/// The same for the CI/CD page (see ci_args).
pub(crate) fn ci_command(
    forge: &str,
    host: &str,
    path: &str,
    what: &str,
    id: Option<&str>,
    cfg: &Config,
) -> Result<(&'static str, Vec<String>), String> {
    let command = ci_args(forge, host, path, what, id).ok_or("badrepo")?;
    forge_allowed(forge, host, path, cfg)?;
    Ok(command)
}

/// Its host, then the repository itself, allowed on this computer.
fn forge_allowed(forge: &str, host: &str, path: &str, cfg: &Config) -> Result<(), String> {
    forge_host_allowed(forge, host, &cfg.forge_hosts)?;
    let none = HashMap::new();
    repo_allowed(forge, host, path, cfg.forge_repos.as_ref().unwrap_or(&none))
}

/// Token variables a tool would attach to a request whatever the host: removed from
/// its environment unless the host is the tool's own default, so an allowed GitLab
/// instance only ever gets the token glab keeps for that very host.
pub(crate) fn token_vars_to_drop(tool: &str, host: &str) -> &'static [&'static str] {
    match (
        tool,
        host.eq_ignore_ascii_case(if tool == "gh" {
            "github.com"
        } else {
            "gitlab.com"
        }),
    ) {
        ("gh", true) => &["GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN", "GH_HOST"],
        ("gh", false) => &[
            "GH_TOKEN",
            "GITHUB_TOKEN",
            "GH_ENTERPRISE_TOKEN",
            "GITHUB_ENTERPRISE_TOKEN",
            "GH_HOST",
        ],
        (_, true) => &["GITLAB_HOST", "GL_HOST", "GITLAB_URI", "GITLAB_API_HOST"],
        _ => &[
            "GITLAB_TOKEN",
            "GITLAB_ACCESS_TOKEN",
            "OAUTH_TOKEN",
            "CI_JOB_TOKEN",
            "GITLAB_HOST",
            "GL_HOST",
            "GITLAB_URI",
            "GITLAB_API_HOST",
        ],
    }
}

/// The command line for a forge, arguments as a list: one GraphQL question for the
/// open pull/merge requests and the latest merged ones. The repository goes in
/// variables (-f: always a string), never into the query text.
pub(crate) fn review_args(
    forge: &str,
    host: &str,
    path: &str,
) -> Option<(&'static str, Vec<String>)> {
    if !is_forge_host(host) || !is_forge_path(forge, path) {
        return None;
    }
    match forge {
        "github" => {
            let (owner, name) = path.split_once('/')?;
            Some((
                "gh",
                [
                    "api",
                    "graphql",
                    "--hostname",
                    host,
                    "-f",
                    &format!("query={}", REVIEW_QUERIES["github"]),
                    "-f",
                    &format!("owner={owner}"),
                    "-f",
                    &format!("name={name}"),
                ]
                .map(String::from)
                .to_vec(),
            ))
        }
        "gitlab" => Some((
            "glab",
            [
                "api",
                "graphql",
                "--hostname",
                host,
                "-f",
                &format!("query={}", REVIEW_QUERIES["gitlab"]),
                "-f",
                &format!("path={path}"),
            ]
            .map(String::from)
            .to_vec(),
        )),
        _ => None,
    }
}

/// The GitLab questions of the CI/CD page (TOD-285), in the file the todoom command reads too.
static CI_QUERIES: std::sync::LazyLock<HashMap<String, String>> = std::sync::LazyLock::new(|| {
    serde_json::from_str(include_str!("../../src/lib/ciQueries.json")).expect("ciQueries.json")
});

/// A run's or a workflow's number, as the forge gave it: digits only, never an option or a path.
pub(crate) fn is_ci_id(id: &str) -> bool {
    (1..=20).contains(&id.len()) && id.chars().all(|c| c.is_ascii_digit())
}

/// Runs whose jobs GitLab gives in one question (TOD-307): it counts the questions, and
/// refuses one too heavy. The same as JOBS_AT_ONCE in ciArgs.ts.
const JOBS_AT_ONCE: usize = 5;

/// The jobs of these runs, in one question. The runs are in its text: only digits get there.
fn gitlab_jobs(ids: &[&str]) -> String {
    let runs: Vec<String> = ids
        .iter()
        .enumerate()
        .map(|(i, id)| format!("r{i}: pipeline(iid: \"{id}\") {{ ...Jobs }}"))
        .collect();
    format!(
        "query($path: ID!) {{ project(fullPath: $path) {{ {} }} }} {}",
        runs.join(" "),
        CI_QUERIES["gitlabJobs"]
    )
}

/// The command line for the CI of a repository: its latest runs ("runs"), the jobs of one
/// ("jobs", with their steps on GitHub; on GitLab, without steps, of up to JOBS_AT_ONCE runs
/// separated by commas), or the successful runs of a
/// workflow ("past": a GitLab project has a single CI, no id there). Read by ci.ts. The same cases
/// check it here and in ciArgs.ts.
pub(crate) fn ci_args(
    forge: &str,
    host: &str,
    path: &str,
    what: &str,
    id: Option<&str>,
) -> Option<(&'static str, Vec<String>)> {
    let ids: Vec<&str> = id.map(|id| id.split(',').collect()).unwrap_or_default();
    let most = if forge == "gitlab" && what == "jobs" {
        JOBS_AT_ONCE
    } else {
        1
    };
    if !is_forge_host(host)
        || !is_forge_path(forge, path)
        || ids.len() > most
        || !ids.iter().all(|id| is_ci_id(id))
    {
        return None;
    }
    let (tool, args) = match forge {
        "github" if what == "branches" => {
            let (owner, name) = path.split_once('/')?;
            let args = vec![
                "graphql".into(),
                "-f".into(),
                format!("query={}", CI_QUERIES["githubBranches"]),
                "-f".into(),
                format!("owner={owner}"),
                "-f".into(),
                format!("name={name}"),
            ];
            ("gh", args)
        }
        "github" => {
            let page = match (what, id) {
                ("runs", _) => "runs?per_page=30".to_string(),
                ("jobs", Some(run)) => format!("runs/{run}/jobs?per_page=100"),
                ("past", Some(flow)) => {
                    format!("workflows/{flow}/runs?status=success&per_page=20")
                }
                ("approvals", Some(run)) => format!("runs/{run}/pending_deployments"),
                _ => return None,
            };
            ("gh", vec![format!("repos/{path}/actions/{page}")])
        }
        "gitlab" => {
            let query = match what {
                "runs" => CI_QUERIES["gitlabRuns"].clone(),
                "past" => CI_QUERIES["gitlabPast"].clone(),
                "branches" => CI_QUERIES["gitlabBranches"].clone(),
                "jobs" if !ids.is_empty() => gitlab_jobs(&ids),
                _ => return None,
            };
            let args = vec![
                "graphql".into(),
                "-f".into(),
                format!("query={query}"),
                "-f".into(),
                format!("path={path}"),
            ];
            ("glab", args)
        }
        _ => return None,
    };
    let mut start = vec!["api".to_string()];
    // GitLab's headers say what the account may still ask (ciQuota.ts).
    if tool == "glab" {
        start.push("--include".into());
    }
    start.extend(["--hostname".into(), host.into()]);
    start.extend(args);
    Some((tool, start))
}

/// Where gh or glab is: on the PATH, else where their installers put them
/// (an app opened from the Dock or the Start menu doesn't get the shell's PATH).
/// The folders of PATH, absolute ones only: an empty entry (`;;`, a leading `;`)
/// or a relative one (`.`) would look for gh in the current folder.
pub(crate) fn path_dirs(path: Option<std::ffi::OsString>) -> Vec<PathBuf> {
    path.map(|p| {
        std::env::split_paths(&p)
            .filter(|d| d.is_absolute())
            .collect()
    })
    .unwrap_or_default()
}

pub(crate) fn find_tool(name: &str) -> Option<PathBuf> {
    let exe = if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_string()
    };
    let mut dirs = path_dirs(std::env::var_os("PATH"));
    if cfg!(windows) {
        for var in ["ProgramFiles", "LOCALAPPDATA"] {
            if let Some(base) = std::env::var_os(var).map(PathBuf::from) {
                dirs.push(base.join("GitHub CLI"));
                dirs.push(base.join("Programs").join(name));
                dirs.push(base.join("Programs").join("GitHub CLI"));
            }
        }
    } else {
        dirs.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"].map(PathBuf::from));
        if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
            dirs.push(home.join(".local/bin"));
        }
    }
    dirs.into_iter().map(|d| d.join(&exe)).find(|p| p.is_file())
}

/// More than any list of PRs/MRs: a tool that writes beyond it is not believed.
const MAX_TOOL_OUTPUT: u64 = 8 * 1024 * 1024;

/// Reads a pipe to its end, so the tool is never blocked, keeping at most `max`
/// bytes. True with the text when there was more.
fn read_capped(mut pipe: impl std::io::Read, max: u64) -> (String, bool) {
    use std::io::Read;
    let mut kept = Vec::new();
    let _ = (&mut pipe).take(max).read_to_end(&mut kept);
    let more = std::io::copy(&mut pipe, &mut std::io::sink()).unwrap_or(0) > 0;
    (String::from_utf8_lossy(&kept).into_owned(), more)
}

/// Runs the tool and returns its output, or an error code the interface explains:
/// "missing:<tool>", "auth:<tool>", "notfound", "limited:<tool>:<seconds>", or "failed:<message>".
pub(crate) fn run_review_tool(tool: &str, host: &str, args: &[String]) -> Result<String, String> {
    let program = find_tool(tool).ok_or_else(|| format!("missing:{tool}"))?;
    let mut cmd = std::process::Command::new(program);
    for var in token_vars_to_drop(tool, host) {
        cmd.env_remove(var);
    }
    cmd.args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        // No colors, no prompts, no pager: plain JSON.
        .env("NO_COLOR", "1")
        .env("GH_PROMPT_DISABLED", "1")
        .env("GLAB_NO_PROMPT", "1")
        .env("GH_PAGER", "")
        .env("PAGER", "");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW: no console flashing
    }
    let mut child = cmd.spawn().map_err(|e| format!("failed:{e}"))?;
    // Read both pipes on threads, so a full pipe never blocks the tool.
    let out_pipe = child.stdout.take();
    let err_pipe = child.stderr.take();
    let out = thread::spawn(move || out_pipe.map(|p| read_capped(p, MAX_TOOL_OUTPUT)));
    let err = thread::spawn(move || err_pipe.map(|p| read_capped(p, MAX_TOOL_OUTPUT)));
    let started = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|e| format!("failed:{e}"))? {
            break status;
        }
        if started.elapsed() > REVIEW_TIMEOUT {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!("failed:{tool} timeout"));
        }
        thread::sleep(Duration::from_millis(100));
    };
    let (stdout, too_long) = out.join().ok().flatten().unwrap_or_default();
    let (stderr, _) = err.join().ok().flatten().unwrap_or_default();
    if status.success() {
        if too_long {
            return Err(format!("failed:{tool} output too long"));
        }
        return Ok(stdout);
    }
    Err(limit_error(tool, &stderr, &stdout).unwrap_or_else(|| review_error(tool, &stderr)))
}

/// The code when the forge was asked too much (TOD-307): "limited:<tool>:<seconds>", with the
/// seconds it says to wait when its headers are there (glab writes them, see ci_args).
pub(crate) fn limit_error(tool: &str, stderr: &str, stdout: &str) -> Option<String> {
    let lower = stderr.to_lowercase();
    if !["http 429", "rate limit", "too many requests"]
        .iter()
        .any(|w| lower.contains(w))
    {
        return None;
    }
    let headers = if stdout.starts_with("HTTP/") {
        stdout
    } else {
        ""
    };
    let wait = headers
        .lines()
        .take_while(|l| !l.trim().is_empty())
        .filter_map(|l| l.split_once(':'))
        .find(|(name, _)| name.eq_ignore_ascii_case("retry-after"))
        .map(|(_, value)| value.trim())
        .filter(|v| (1..=6).contains(&v.len()) && v.chars().all(|c| c.is_ascii_digit()))
        .unwrap_or("");
    Some(format!("limited:{tool}:{wait}"))
}

/// The error code for what the tool wrote on failure.
pub(crate) fn review_error(tool: &str, stderr: &str) -> String {
    let lower = stderr.to_lowercase();
    const SIGNED_OUT: [&str; 6] = [
        "auth login",
        "not logged",
        "401",
        "unauthorized",
        "invalid token",
        "token is expired",
    ];
    if SIGNED_OUT.iter().any(|w| lower.contains(w)) {
        format!("auth:{tool}")
    } else if lower.contains("could not resolve")
        || lower.contains("404")
        || lower.contains("not found")
    {
        "notfound".to_string()
    } else {
        let line = stderr
            .lines()
            .map(str::trim)
            .find(|l| !l.is_empty())
            .unwrap_or("?");
        format!("failed:{}", line.chars().take(200).collect::<String>())
    }
}

/// The open pull/merge requests of a repository and its latest merged ones, as the
/// tool's GraphQL answer ({ open, merged }, see REVIEW_QUERIES).
#[tauri::command]
pub(crate) async fn list_reviews(
    app: AppHandle,
    forge: String,
    host: String,
    path: String,
) -> Result<String, String> {
    blocking(app, move |app| {
        let cfg = app.state::<AppState>().config.lock().unwrap().clone();
        let (tool, args) = review_command(&forge, &host, &path, &cfg)?;
        run_review_tool(tool, &host, &args)
    })
    .await
}

/// The CI of a repository, as the tool answers (see ci_args for what can be asked).
#[tauri::command]
pub(crate) async fn read_ci(
    app: AppHandle,
    forge: String,
    host: String,
    path: String,
    what: String,
    id: Option<String>,
) -> Result<String, String> {
    blocking(app, move |app| {
        let cfg = app.state::<AppState>().config.lock().unwrap().clone();
        let (tool, args) = ci_command(&forge, &host, &path, &what, id.as_deref(), &cfg)?;
        run_review_tool(tool, &host, &args)
    })
    .await
}

/// How long a whole look at the repositories took, in the log: only numbers, never which.
#[tauri::command]
pub(crate) fn log_review_pass(repos: u32, failed: u32, ms: u64) {
    log::info!("PR/MR : {repos} dépôts lus en {ms} ms, {failed} en échec");
}

/// The hosts allowed (true) or refused (false) on this computer.
#[tauri::command]
pub(crate) fn forge_hosts(state: State<AppState>) -> HashMap<String, bool> {
    state.config.lock().unwrap().forge_hosts.clone()
}

/// The user's answer for a host, kept in this computer's settings (not in Drive).
#[tauri::command]
pub(crate) async fn set_forge_host(
    app: AppHandle,
    host: String,
    allowed: bool,
) -> Result<(), String> {
    blocking(app, move |app| {
        let host = host.to_ascii_lowercase();
        if !is_forge_host(&host) || DEFAULT_FORGE_HOSTS.contains(&host.as_str()) {
            return Err("badrepo".into());
        }
        let state = app.state::<AppState>();
        let mut cfg = state.config.lock().unwrap();
        cfg.forge_hosts.insert(host, allowed);
        save_config(app, &cfg)
    })
    .await
}

/// The repositories allowed (true) or refused (false) on this computer; null: never asked yet.
#[tauri::command]
pub(crate) fn forge_repos(state: State<AppState>) -> Option<HashMap<String, bool>> {
    state.config.lock().unwrap().forge_repos.clone()
}

/// The user's answer for some repositories, kept in this computer's settings (not in Drive).
#[tauri::command]
pub(crate) async fn set_forge_repos(
    app: AppHandle,
    repos: Vec<String>,
    allowed: bool,
) -> Result<(), String> {
    blocking(app, move |app| {
        let state = app.state::<AppState>();
        let mut cfg = state.config.lock().unwrap();
        let answers = cfg.forge_repos.get_or_insert_with(HashMap::new);
        for repo in &repos {
            let key = repo
                .split_once(':')
                .and_then(|(forge, rest)| {
                    let (host, path) = rest.split_once('/')?;
                    repo_key(forge, host, path)
                })
                .ok_or("badrepo")?;
            answers.insert(key, allowed);
        }
        save_config(app, &cfg)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tool_output_is_cut_at_its_limit_and_read_to_the_end() {
        assert_eq!(read_capped(&b"abc"[..], 3), ("abc".to_string(), false));
        let mut long = std::io::Cursor::new(vec![b'a'; 10_000]);
        assert_eq!(read_capped(&mut long, 4), ("aaaa".to_string(), true));
        assert_eq!(long.position(), 10_000);
    }

    #[test]
    fn review_commands_take_only_plain_repositories() {
        let (tool, args) = review_args("github", "github.com", "mehdiAberkane/Todoom").unwrap();
        assert_eq!(tool, "gh");
        assert_eq!(&args[..4], ["api", "graphql", "--hostname", "github.com"]);
        assert!(args.contains(&"owner=mehdiAberkane".to_string()));
        assert!(args.contains(&"name=Todoom".to_string()));
        // One launch brings both lists.
        let query = args.iter().find(|a| a.starts_with("query=")).unwrap();
        assert!(query.contains("states: OPEN") && query.contains("states: MERGED"));
        // The checks of the open ones only (TOD-251): the merged and closed ones don't show them.
        assert_eq!(query.matches("...C").count(), 1);
        assert_eq!(query.matches("statusCheckRollup").count(), 1);
        // The default branch's CI after a merge (TOD-110), in the same question.
        assert!(query.contains("main: defaultBranchRef"));
        assert!(!query.contains("Todoom"), "the repository is a variable");
        let (tool, args) = review_args("gitlab", "gitlab.example.com", "g/sub/project").unwrap();
        assert_eq!(tool, "glab");
        assert!(args.contains(&"path=g/sub/project".to_string()));
        assert!(args.contains(&"gitlab.example.com".to_string()));
        let query = args.iter().find(|a| a.starts_with("query=")).unwrap();
        assert!(query.contains("state: opened") && query.contains("state: merged"));
        assert!(query.contains("rootRef") && query.contains("branches: pipelines(scope: BRANCHES"));
    }

    #[test]
    fn review_commands_follow_the_shared_cases() {
        let cases: serde_json::Value =
            serde_json::from_str(include_str!("../../src/lib/reviewArgs.cases.json")).unwrap();
        for case in cases.as_array().unwrap() {
            let text = |name: &str| case[name].as_str().unwrap();
            let got = review_args(text("forge"), text("host"), text("path"));
            let want = case["args"].as_array().map(|args| {
                args.iter()
                    .map(|a| a.as_str().unwrap())
                    .map(|a| match a.strip_prefix("query=@") {
                        Some(name) => format!("query={}", REVIEW_QUERIES[name]),
                        None => a.to_string(),
                    })
                    .collect::<Vec<_>>()
            });
            assert_eq!(got.as_ref().map(|c| c.1.clone()), want, "{case}");
            assert_eq!(got.map(|c| c.0), case["tool"].as_str(), "{case}");
        }
    }

    #[test]
    fn ci_commands_follow_the_shared_cases() {
        let cases: serde_json::Value =
            serde_json::from_str(include_str!("../../src/lib/ciArgs.cases.json")).unwrap();
        let text = |v: &serde_json::Value| v.as_str().unwrap().to_string();
        for case in cases.as_array().unwrap() {
            let got = ci_args(
                &text(&case["forge"]),
                &text(&case["host"]),
                &text(&case["path"]),
                &text(&case["what"]),
                case["id"].as_str(),
            );
            let want = case["args"].as_array().map(|args| {
                args.iter()
                    .map(text)
                    .map(|a| match a.split_once('@') {
                        Some((before, name)) => format!("{before}{}", CI_QUERIES[name]),
                        None => a,
                    })
                    .collect::<Vec<_>>()
            });
            assert_eq!(got.as_ref().map(|c| c.1.clone()), want, "{case}");
            assert_eq!(got.map(|c| c.0), case["tool"].as_str(), "{case}");
        }
    }

    #[test]
    fn a_repository_never_allowed_here_launches_nothing() {
        assert_eq!(
            ci_command(
                "github",
                "github.com",
                "Some/Repo",
                "runs",
                None,
                &Config::default()
            )
            .unwrap_err(),
            "unapprovedrepo:github.com/some/repo"
        );
        let mut cfg = Config::default();
        for (forge, host) in [("github", "github.com"), ("gitlab", "gitlab.com")] {
            assert_eq!(
                review_command(forge, host, "Some/Repo", &cfg).unwrap_err(),
                format!("unapprovedrepo:{host}/some/repo")
            );
        }
        cfg.forge_repos = Some(HashMap::from([
            ("github:github.com/some/repo".into(), true),
            ("gitlab:gitlab.com/some/repo".into(), false),
        ]));
        assert_eq!(
            review_command("github", "github.com", "Some/Repo", &cfg).map(|c| c.0),
            Ok("gh")
        );
        assert_eq!(
            review_command("gitlab", "gitlab.com", "some/repo", &cfg).unwrap_err(),
            "refusedrepo:gitlab.com/some/repo"
        );
        // An allowed repository doesn't allow its host.
        cfg.forge_repos = Some(HashMap::from([("gitlab:evil.test/g/p".into(), true)]));
        assert_eq!(
            review_command("gitlab", "evil.test", "g/p", &cfg).unwrap_err(),
            "unapproved:evil.test"
        );
    }

    #[test]
    fn only_allowed_forge_hosts_are_contacted() {
        let mut choices = HashMap::new();
        assert_eq!(forge_host_allowed("github", "github.com", &choices), Ok(()));
        assert_eq!(forge_host_allowed("gitlab", "GitLab.com", &choices), Ok(()));
        // GitHub elsewhere than github.com: never (gh would hand it GH_ENTERPRISE_TOKEN).
        assert_eq!(
            forge_host_allowed("github", "evil.test", &choices),
            Err("badrepo".into())
        );
        // A host named in a board file: asked first, then the answer stands.
        assert_eq!(
            forge_host_allowed("gitlab", "evil.test", &choices),
            Err("unapproved:evil.test".into())
        );
        choices.insert("evil.test".into(), false);
        assert_eq!(
            forge_host_allowed("gitlab", "evil.test", &choices),
            Err("refused:evil.test".into())
        );
        choices.insert("git.example.fr".into(), true);
        assert_eq!(
            forge_host_allowed("gitlab", "git.example.fr", &choices),
            Ok(())
        );
    }

    #[test]
    fn token_variables_only_reach_the_tools_own_host() {
        // glab sends GITLAB_TOKEN / GITLAB_ACCESS_TOKEN to any host (checked: Private-Token header).
        assert!(token_vars_to_drop("glab", "git.example.fr").contains(&"GITLAB_TOKEN"));
        assert!(token_vars_to_drop("glab", "git.example.fr").contains(&"GITLAB_ACCESS_TOKEN"));
        // Every variable glab reads a host from, for gitlab.com as for another host.
        for host in ["gitlab.com", "git.example.fr"] {
            for var in ["GITLAB_HOST", "GL_HOST", "GITLAB_URI", "GITLAB_API_HOST"] {
                assert!(
                    token_vars_to_drop("glab", host).contains(&var),
                    "{host} {var}"
                );
            }
        }
        assert!(!token_vars_to_drop("glab", "gitlab.com").contains(&"GITLAB_TOKEN"));
        assert!(!token_vars_to_drop("gh", "github.com").contains(&"GH_TOKEN"));
        assert!(token_vars_to_drop("gh", "github.com").contains(&"GH_ENTERPRISE_TOKEN"));
    }

    #[test]
    fn review_errors_say_what_to_do() {
        assert_eq!(review_error("glab", "glab: Invalid token"), "auth:glab");
        assert_eq!(
            review_error(
                "gh",
                "To get started with GitHub CLI, please run:  gh auth login"
            ),
            "auth:gh"
        );
        assert_eq!(
            review_error(
                "glab",
                "GET https://gitlab.com/api/v4/user: 401 {message: 401 Unauthorized}"
            ),
            "auth:glab"
        );
        assert_eq!(
            review_error(
                "gh",
                "GraphQL: Could not resolve to a Repository with the name 'a/b'."
            ),
            "notfound"
        );
        assert_eq!(review_error("gh", "\nboom\nmore"), "failed:boom");
    }

    #[test]
    fn asked_too_much_says_how_long_to_wait() {
        let refused = "HTTP/1.1 429 Too Many Requests\nRatelimit-Remaining: 0\r\nRetry-After: 42\r\n\r\nRetry-After: 7\n";
        let error = |stderr, stdout| limit_error("glab", stderr, stdout);
        assert_eq!(
            error("glab: HTTP 429\n", refused).unwrap(),
            "limited:glab:42"
        );
        assert_eq!(
            error("glab: HTTP 429\n", "Retry later\n").unwrap(),
            "limited:glab:"
        );
        assert_eq!(
            limit_error("gh", "gh: API rate limit exceeded (HTTP 403)", "").unwrap(),
            "limited:gh:"
        );
        assert_eq!(error("glab: HTTP 500", refused), None);
    }

    #[test]
    fn tools_are_never_looked_for_in_the_current_folder() {
        let (abs, other) = if cfg!(windows) {
            (r"C:\Tools", r"D:\Bin")
        } else {
            ("/usr/bin", "/opt/bin")
        };
        let sep = if cfg!(windows) { ";" } else { ":" };
        let path = [sep, abs, sep, sep, ".", sep, "bin", sep, other].concat();
        assert_eq!(
            path_dirs(Some(path.into())),
            vec![PathBuf::from(abs), PathBuf::from(other)]
        );
        assert!(path_dirs(None).is_empty());
    }
}
