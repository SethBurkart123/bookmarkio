use std::{
    path::Path,
    process::{Child, Command},
    thread,
    time::{Duration, Instant},
};

/// Both desktop clients can share a server. Stop only a process this window started.
pub struct Backend(Option<Child>);
impl Backend {
    pub fn start() -> Result<Self, String> {
        if std::env::var_os("BOOKMARKIO_URL").is_some() {
            return Ok(Self(None));
        }
        let port = std::env::var("BOOKMARKEST_PORT").unwrap_or_else(|_| "4747".into());
        let health = format!("http://127.0.0.1:{port}/api/health");
        let ready = || {
            ureq::get(&health)
                .config()
                .timeout_global(Some(Duration::from_millis(500)))
                .build()
                .call()
                .is_ok()
        };
        if ready() {
            return Ok(Self(None));
        }

        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let dir = exe.parent().unwrap();
        let (bun, server) = if dir.ends_with("Contents/MacOS") {
            let resources = dir.join("../Resources");
            (resources.join("bun"), resources.join("server"))
        } else {
            (
                "bun".into(),
                Path::new(env!("CARGO_MANIFEST_DIR")).join("../.."),
            )
        };
        let path = std::env::var("PATH").unwrap_or_default();
        let child = Command::new(bun)
            .arg("src/main.ts")
            .current_dir(server)
            .env("NODE_ENV", "production")
            .env("PATH", format!("{path}:/opt/homebrew/bin:/usr/local/bin"))
            .spawn()
            .map_err(|e| e.to_string())?;
        let mut owner = Self(Some(child));
        let end = Instant::now() + Duration::from_secs(30);
        while !ready() {
            if Instant::now() > end
                || owner
                    .0
                    .as_mut()
                    .unwrap()
                    .try_wait()
                    .map_err(|e| e.to_string())?
                    .is_some()
            {
                return Err(format!("Could not start Bookmarkio at {health}"));
            }
            thread::sleep(Duration::from_millis(150));
        }
        Ok(owner)
    }
}
impl Drop for Backend {
    fn drop(&mut self) {
        if let Some(child) = &mut self.0 {
            let _ = Command::new("kill")
                .args(["-TERM", &child.id().to_string()])
                .status();
            let _ = child.wait();
        }
    }
}
