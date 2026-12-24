# Quizzy — Updating a Production Server

These steps assume the [production layout](DEPLOY.md) with a root-owned
checkout in `/srv/quizzy` and Caddy configuration in `/etc/caddy`.

**Restarting the backend ends every running lecture and practice game**, because
room state lives only in its memory. Restart it when no lecture is running.

**Never restart it during an exam.** All answers would be lost, and nobody can bring
them back. Ask lecturers to announce their exams. On those days also mind the
[automatic security updates](#5a-automatic-security-updates-once) between 6:00 and 7:00: an exam must not begin before
they are done.

The steps below say which of them restart something:

| Step | Ends running lectures? |
|---|---|
| §1 Updating the application | **yes** — restarts the backend |
| §2 Caddyfile or TLS snippet changed | no — but connected clients reconnect |
| §3 Changing the practice quizzes | no |
| §4 Changing the configuration | backend: **yes**; Caddy: no, but clients reconnect |
| §5 System packages, Node.js and Caddy | when Node.js or a library it uses changed: **yes** |
| §5a Automatic security updates (every morning, 6:00–7:00) | on mornings when Node.js or a library it uses changed: **yes** |
| §6 Once: the reorganized repository | **yes** — restarts the backend |
| §7 Once: the practice quizzes moved | **yes** — restarts the backend |

---

## 1. Updating the application

First see what the update brings:

```bash
cd /srv/quizzy
sudo git fetch
sudo git log --oneline HEAD..@{u}       # the new commits
sudo git diff --stat HEAD @{u}          # the files they change
```

For a limited change, pull once in `/srv/quizzy` with `sudo git pull`
and apply each relevant step.

- **Demo files** in `apps/web/demo-quizzes/` — run `sudo pnpm build`. Caddy serves
  copies from `dist/app/demo-quizzes/`. If the catalog also lists a changed
  demo, reload it too.
- **Caddyfile or TLS snippets** — [update the installed copies](#2-when-the-caddyfile-or-a-tls-snippet-changed).
- **Repository notes only** — no further action. The AI prompt in
  `apps/web/src/` is part of the site and needs a build.

For a full application update, use the commands below. Then follow §2
whenever the pull changed `deploy/caddy/`; `git diff --stat` above shows it.
If the pull reorganizes the repository, do [§6](#6-once-the-reorganized-repository) first.
If it removes `quizzes/practice.json`, do [§7](#7-once-the-practice-quizzes-moved) before you
restart the backend.

```bash
cd /srv/quizzy
sudo git pull
sudo pnpm install --frozen-lockfile
sudo pnpm build
sudo systemctl restart quizzy-backend
```

The build replaces `dist/`, including [versioned component URLs](../development/PUBLISH.md#4-after-the-publish).
Caddy serves the new files immediately. Restarting Node loads the backend
and practice catalog.

Check the result:

```bash
systemctl status quizzy-backend --no-pager
sudo journalctl -u quizzy-backend -n 20 --no-pager   # "Quizzy backend listening on …"
curl -s https://<HOST>/component/version.json       # the deployed component version
curl -s https://<HOST>/api/config                   # serverVersion, protocolVersion
```

---

## 2. When the Caddyfile or a TLS snippet changed

Caddy runs on the copies in `/etc/caddy`, not on the checkout, so a pull never
changes its configuration by itself. A feature that needs the new Caddyfile,
such as [`QUIZZY_THEME`](THEMING.md), does nothing until the copy is updated.
After every pull, compare the two:

```bash
sudo diff /srv/quizzy/deploy/caddy/Caddyfile /etc/caddy/Caddyfile
sudo diff -r /srv/quizzy/deploy/caddy/tls /etc/caddy/tls
```

No output means there is nothing to do. Otherwise:

1. Copy both again:

   ```bash
   sudo cp /srv/quizzy/deploy/caddy/Caddyfile /etc/caddy/Caddyfile
   sudo cp -r /srv/quizzy/deploy/caddy/tls /etc/caddy/
   ```

   Both lines are required: the Caddyfile imports its TLS snippet from
   `/etc/caddy/tls/` ([DEPLOY.md §10a](DEPLOY.md#10a-install-the-caddyfile-and-its-snippets)).
2. If you changed `email` in the installed Caddyfile (DEPLOY.md §10b), make that
   change again.
3. Validate with the `caddy validate` line for your profile from [DEPLOY.md §12](DEPLOY.md#12-start-and-verify).
4. Apply it. If you edited only the Caddyfile or the snippets, reload:

   ```bash
   sudo systemctl reload caddy
   ```

   If you also edited `/etc/caddy/quizzy.env`, for example to set a variable the
   new Caddyfile reads, restart instead:

   ```bash
   sudo systemctl restart caddy
   ```

5. Check that the site answers:

   ```bash
   curl -fsSI https://<HOST>/ >/dev/null   # silent on success; an unknown QUIZZY_THEME returns 404
   ```

### Reload or restart?

| What changed | Command | Why |
|---|---|---|
| Only the Caddyfile or a TLS snippet | `sudo systemctl reload caddy` | Caddy rereads the files and switches over without stopping. A configuration it rejects is not applied: the running one stays, and `sudo journalctl -u caddy -n 20` says why |
| `/etc/caddy/quizzy.env`, alone or together with the Caddyfile | `sudo systemctl restart caddy` | A reload keeps the environment the running Caddy started with. Values it reads while serving, `QUIZZY_THEME`, `TSIG_KEY_NAME` and `TSIG_SECRET`, would keep their old values without any error |
| The Caddy binary ([§5](#5-system-packages-nodejs-and-caddy)) or its unit file | `sudo systemctl restart caddy` | Only a new process runs the new binary or unit settings. After editing the unit with `tee`, run `sudo systemctl daemon-reload` first |

When in doubt, restart. Neither command touches the backend, so rooms and
scores survive both. Both close the WebSocket connections Caddy proxies:
participants reconnect automatically, and the control window may need a refresh
if it reports a lost connection. A restart also refuses requests for the second
or two Caddy needs to start.

---

## 3. Changing the practice quizzes

**If the quizzes come from a repository of their own**
([DEPLOY.md §11d](DEPLOY.md#11d-practice-quizzes-from-a-git-repository-optional)), the helper
checks for changes every ten minutes by default. A webhook requests an earlier
check. The backend still has to notice the release and load it. Check the
active version and the logs before announcing a new quiz.

```bash
curl -s https://<HOST>/api/practice | grep -o '"version":"[^"]*"'
sudo journalctl -u quizzy-practice-sync -u quizzy-backend -n 40 --no-pager
```

With the optional [practice update log](DEPLOY.md#11d-practice-quizzes-from-a-git-repository-optional),
run `sudo tail -n 20 /var/log/quizzy/practice-updates.log`. Each line has a UTC
timestamp. A `sync` entry shows the candidate commit and the current release on
disk. A `failed` check leaves details in the journal. A `refused` entry
means the helper skipped a previously rejected commit. If that commit is also the
current release, it stays in use, but the installed Quizzy version would not
publish it again. An `unchanged` check does not trigger a reload. Look for a
`backend` entry for the active version and quiz count.
`published` means the helper switched the files. `activated` means the backend
accepted them. `kept` means it continues serving the previous catalog. Compare
`active` with the API version above. Use the journals for detailed errors.
The file contains no quiz content or student data.

To take a change back, revert it in the repository. To stop following it for a while, set
`PRACTICE_REPO_REF` to the id of a commit (`sudo systemctl edit --full quizzy-practice-sync`,
then restart that unit; no lecture is affected). The helper checks that commit like a new
one. If it is refused, the version in use stays. After updating Quizzy itself, restart the
helper too: `sudo systemctl restart quizzy-practice-sync`. Its journal then says if the
new version would refuse the release in use. In the practice
repository, update `.quizzy-version` to the deployed Quizzy commit and confirm
the validation workflow passes. Remove any `secret` fields from practice quizzes
before enabling this version of the publisher.

To change an existing server over to such a repository, install the current Caddyfile
([§2](#2-when-the-caddyfile-or-a-tls-snippet-changed)), which has the address for the webhook,
and follow DEPLOY.md §11d.

**If they come from a catalog on this server:** after editing the
[practice catalog](../../README.md#practice-mode) or one of its quizzes, reload the
backend. It rereads the catalog and its quiz files without interrupting active games.
Check the files first. An explicit reload replaces the list for new games even
when entries fail or no quizzes load. The automatic watcher keeps the previous
list in those cases.

```bash
sudo systemctl reload quizzy-backend
sudo journalctl -u quizzy-backend -n 20 --no-pager   # "Practice catalog …: N quiz(zes) available."
```

Check the log for skipped entries. Active games keep their original quiz.

Keep such a catalog outside the checkout in `/srv/quizzy`, together with the quiz
files it lists, and point `PRACTICE_CATALOG` at it (§4). Do not put it
under `/home`: the backend unit's `ProtectHome=true` hides that from the backend.

---

## 4. Changing the configuration

**Backend** — see [backend settings](DEPLOY.md#13-backend-configuration). They live in the unit file:

```bash
sudo systemctl edit --full quizzy-backend    # add or change Environment= lines
sudo systemctl restart quizzy-backend
```

`systemctl edit` reloads systemd's view of the unit when the editor closes; the
restart is what makes the backend see the new values.

**Caddy** — host name, backend address, TLS snippet and DNS-01 credentials are in
`/etc/caddy/quizzy.env` (DEPLOY.md §10c, §10d):

```bash
sudoedit /etc/caddy/quizzy.env
sudo systemctl restart caddy
curl -fsSI https://<HOST>/ >/dev/null  # an unknown QUIZZY_THEME returns 404
```

Restart rather than reload here: values such as `QUIZZY_THEME` and
`TSIG_SECRET` are read from the environment of the running Caddy process, which
only a restart replaces ([reload or restart?](#reload-or-restart)). Running
lectures survive it; connected clients reconnect.

---

## 5. System packages, Node.js and Caddy

Once §5a is set up, security updates install themselves. To update by hand, pick a
time **when no lecture is running**:

```bash
sudo apt update && sudo apt upgrade
```

This also updates Node.js (from the NodeSource repository) and, on the `http-01`
profile, Caddy. **It can restart the backend by itself.** Ubuntu Server ships
`needrestart`, which runs after every `apt` transaction and restarts each service
whose program or libraries were just replaced. That includes the backend whenever
Node.js changed, or a library Node.js uses (glibc, for one). Caddy's package restarts
Caddy when Caddy is upgraded, which running lectures survive; connected clients
reconnect. On a host without `needrestart` (`dpkg -s needrestart` says), the backend
keeps running on the old Node.js until you restart it:

```bash
sudo systemctl restart quizzy-backend
```

`sudo needrestart -r l` lists what is still running replaced code, without
restarting anything.

To move to another Node.js major version, run the NodeSource setup script of that
line (DEPLOY.md §5, e.g. `setup_28.x` instead of `setup_26.x`), then
`sudo apt install -y nodejs`, check `node --version`, and restart the backend.
The backend unit and the render worker units (DEPLOY.md §11) need no change: both
start `/usr/bin/node`.

**`dns-01` profile only:** Caddy runs as `/usr/local/bin/caddy`, which `apt` never
touches (DEPLOY.md §6b). Rebuild it when a Caddy or Go release matters to you (§5b
says when): repeat part 2 of DEPLOY.md §6b, which fetches the latest `xcaddy`, builds
the latest Caddy release and installs it, then `sudo systemctl restart caddy`.
Check the new binary as described at the end of §5b.

### 5a. Automatic security updates (once)

Ubuntu installs its own security updates every morning, because `unattended-upgrades`
is enabled on a fresh server. It takes them only from Ubuntu's archive, though.
Node.js and Caddy come from the NodeSource and Cloudsmith repositories (DEPLOY.md §5,
§6), which are left out until you allow them:

```bash
sudo tee /etc/apt/apt.conf.d/51quizzy-unattended-upgrades >/dev/null <<'EOF'
// Also upgrade Node.js (NodeSource, DEPLOY.md §5) and Caddy (Cloudsmith,
// DEPLOY.md §6) automatically. See UPDATE.md §5a.
Unattended-Upgrade::Origins-Pattern {
        "site=deb.nodesource.com";
        "origin=cloudsmith/caddy/stable";
};
EOF
```

Check that the daily run is on, and that both patterns are now allowed:

```bash
apt-config dump APT::Periodic::Unattended-Upgrade              # ... "1";
sudo unattended-upgrade --dry-run --debug 2>&1 | grep 'Allowed origins'
systemctl list-timers apt-daily-upgrade.timer                  # the next run
```

What that means:

- **Every release is installed, not only security fixes.** Neither repository has a
  separate security channel. For Node.js that stays within its major line: the
  NodeSource repository of DEPLOY.md §5 holds only 26.x, and an LTS line takes no
  breaking changes. Caddy gets every stable release. Moving to another Node.js major
  version stays a manual step (§5).
- **It restarts the backend.** The run starts between 6:00 and 7:00
  (`apt-daily-upgrade.timer`). When it replaced Node.js or a library Node.js uses,
  `needrestart` (§5) restarts the backend, which ends whatever lectures and practice
  games are running then. Ubuntu's own updates did that before this step too, glibc
  for one; the file only adds Node.js to the reasons. 6:00 is before the first
  lecture. If lectures can run that early, move the run:

  ```bash
  sudo systemctl edit apt-daily-upgrade.timer
  ```

  ```ini
  [Timer]
  OnCalendar=
  OnCalendar=*-*-* 03:00
  RandomizedDelaySec=30m
  ```

- **No cooldown.** Unlike the npm dependencies (SECURITY_ARCHITECTURE.md §10), a
  Node.js or Caddy release is installed within about a day of its publication. That
  trusts the two repositories' signing keys, as every manual `apt upgrade` does. To
  keep Node.js and Caddy manual instead, leave the file out; the announcements in
  §5b then tell you when to run §5.
- **Reboots stay manual.** Kernel updates are installed, but take effect only after
  a reboot, which ends every lecture, so you choose when. `/var/run/reboot-required`
  exists when one is due, and `/var/run/reboot-required.pkgs` says which packages
  want it. Livepatch, part of Ubuntu Pro, applies most kernel security fixes without
  a reboot (`sudo pro attach <token>`, then `sudo pro enable livepatch`). Ubuntu
  Pro is free for personal use on up to five machines; for a DHBW server, ask
  whether DHBW has a subscription.
- **The `dns-01` Caddy binary is not covered** (DEPLOY.md §6b). §5b says when to
  rebuild it.

`/var/log/unattended-upgrades/unattended-upgrades.log` records what each run
installed.

### 5b. Knowing when to act

Automatic updates install fixes. What they leave to you: reboots, Node.js major
versions, the `dns-01` Caddy binary, and Quizzy's own dependencies. These channels
tell you when one of them needs you. All of them post rarely:

| for | subscribe to | when it posts |
|---|---|---|
| Node.js | the announcement-only [nodejs-sec](https://groups.google.com/g/nodejs-sec) list, or the feed `https://nodejs.org/en/feed/vulnerability.xml` | Security releases are announced about a week ahead, with the highest severity for each release line. With §5a, the fixed 26.x release arrives within a day (`node --version`). A line past its end of life gets no fix: move to a supported one (§5) |
| Caddy | on GitHub, `caddyserver/caddy` → Watch → Custom → Releases; advisories are under its Security tab | `http-01`: nothing to do, §5a installs it. `dns-01`: rebuild (§5) |
| Go (`dns-01` only) | [golang-announce](https://groups.google.com/g/golang-announce) | Fixes in Go's standard library (`net/http`, `crypto/tls`, …) reach a Caddy binary only when it is rebuilt with the fixed Go: rebuild (§5) |
| Ubuntu, including the kernel | Ubuntu Security Notices: the [ubuntu-security-announce](https://lists.ubuntu.com/mailman/listinfo/ubuntu-security-announce) list, or the feed `https://ubuntu.com/security/notices/rss.xml` | Usually nothing, because §5a installed it. Reboot when one is due (§5a). Follow these, not upstream kernel CVEs: the kernel project publishes thousands a year, and a notice says which ones affect this release and how urgent they are |
| Quizzy's dependencies | Dependabot alerts on the repository (Settings → Code security, where Dependabot security updates are switched on too) | Fix it in the repository (SECURITY_ARCHITECTURE.md §10), then §1 |

**Checking the `dns-01` Caddy binary.** `govulncheck` reads the Go version and
module versions built into a binary and looks them up in Go's vulnerability
database. Install it once, with the Go from DEPLOY.md §6b:

```bash
go install golang.org/x/vuln/cmd/govulncheck@latest
~/go/bin/govulncheck -mode=binary /usr/local/bin/caddy
```

"No vulnerabilities found" means there is nothing to do. Otherwise rebuild (§5) and
run it again. If a finding in the standard library is still there, the Go that
built Caddy is older than the fix (the report says "Fixed in: go1.…"; Ubuntu's
`golang-go` package is often months behind). Build with a newer release instead,
which the `go` command downloads by itself. `go1.X.Y` below is a placeholder:
replace it with the current release named at <https://go.dev/dl/>, which must be at
least the highest "Fixed in" of the report:

```bash
cd ~/caddy-build        # not /srv/quizzy, see DEPLOY.md §6b
GOTOOLCHAIN=go1.X.Y ~/go/bin/xcaddy build --with github.com/caddy-dns/rfc2136
sudo install -o root -g root -m 0755 ./caddy /usr/local/bin/caddy
sudo systemctl restart caddy
```

A finding under "Module:" (`golang.org/x/net`, `google.golang.org/grpc`, …) is in a
library whose version Caddy's own release pins. A newer Go does not change it; it
goes away with the Caddy release that raises that version.

---

## 6. Once: the reorganized repository

In December 2026 the repository was reorganized. A server installed before then
needs these steps once, right after `sudo git pull`: until step 5 is done, a
restart of the backend fails, because its start line names a file that moved.
`git diff --stat` shows the moves: `Caddyfile` became `deploy/caddy/Caddyfile`,
the TLS snippets in `caddy/` moved to `deploy/caddy/tls/`, and the backend to
`apps/server/`.

1. Install the Caddyfile and the snippets from their new place:

   ```bash
   sudo cp /srv/quizzy/deploy/caddy/Caddyfile /etc/caddy/Caddyfile
   sudo cp -r /srv/quizzy/deploy/caddy/tls /etc/caddy/
   ```

   Leave the old snippets in `/etc/caddy/caddy/` for now: until the new
   configuration runs, they are what you go back to (step 6).
2. If `/etc/caddy/quizzy.env` sets `TLS_CONFIG` (the DNS-01 profile,
   [DEPLOY.md §10d](DEPLOY.md#10d-dns-01-credentials--profile_cert--dns-01-only)), change
   `caddy/tls-dns01.txt` to `tls/tls-dns01.txt` there.
3. Make your `email` change again, if you had one (DEPLOY.md §10b).
4. Validate, apply and check the site as in
   [§2](#2-when-the-caddyfile-or-a-tls-snippet-changed), steps 3–5. If step 2
   changed `quizzy.env`, restart Caddy instead of reloading it.
5. The backend moved from `packages/server/` to `apps/server/`, and the quiz
   logic it shares with the pages and the tools to `packages/quiz-core/`. In
   `/etc/systemd/system/quizzy-backend.service`, change the start line to

   ```ini
   ExecStart=/usr/bin/node apps/server/src/server.js
   ```

   If you installed the render worker service, write
   `/etc/systemd/system/quizzy-render@.service` again from
   [DEPLOY.md §11c](DEPLOY.md#11c-render-worker-service-recommended): it names
   both new directories. Then, when no lecture is running:

   ```bash
   sudo systemctl daemon-reload
   cd /srv/quizzy && sudo pnpm install --frozen-lockfile && sudo pnpm build
   sudo systemctl restart quizzy-backend
   ```

   `pnpm build` still writes `dist/` at the repository root, so the Caddy
   roots do not change.
6. Once the site answers, compare the old snippets with the new ones:

   ```bash
   sudo diff -r /etc/caddy/caddy /etc/caddy/tls
   ```

   No output means the old directory holds nothing that is not in the new one,
   and you can remove it with `sudo rm -r /etc/caddy/caddy`. If the comparison
   lists a file of your own, or one you changed, move it to `/etc/caddy/tls/`
   (and point `TLS_CONFIG` at it) before you remove the rest.

---

## 7. Once: the practice quizzes moved

The practice quizzes are no longer part of this repository but of
[quizzy-practice](https://github.com/LectureDoc2/quizzy-practice). The pull that brings this
change removes `quizzes/practice.json`. The running backend still has the quizzes in
memory; **after a restart, the practice page would be empty.** So, after `sudo git pull`
and before restarting the backend:

1. Install the current Caddyfile ([§2](#2-when-the-caddyfile-or-a-tls-snippet-changed)).
2. Set up the helper that follows the new repository:
   [DEPLOY.md §11d](DEPLOY.md#11d-practice-quizzes-from-a-git-repository-optional). Wait for the first successful publication
   before restarting the backend.
3. Check that `/practice.html` lists the quizzes.

If `PRACTICE_CATALOG` already names a catalog of your own, there is nothing to do.
Links to practice quizzes and the usage totals are not affected; the quizzes kept their ids.

---

## 8. Troubleshooting

Errors from `pnpm install` or `pnpm build` (`ERR_PNPM_…`) are covered in
[DEPLOY.md §14](DEPLOY.md#14-troubleshooting-quick-reference).

| symptom | cause | fix |
|---|---|---|
| `git pull` → `cannot open '.git/FETCH_HEAD': Permission denied` | The pull ran without `sudo` | Pull with `sudo`: the tree belongs to root |
| `git pull` → `Your local changes … would be overwritten` | A file was edited inside `/srv/quizzy`, e.g. `pnpm-workspace.yaml` by pnpm | `sudo git status` shows which. Discard with `sudo git checkout <file>` |
| Every new quiz is refused with "could not be prepared for display" | The render worker fails | [DEPLOY.md §14](DEPLOY.md#14-troubleshooting-quick-reference) |
| `systemctl reload caddy` fails | Caddy rejected the new configuration and kept the old one | `sudo journalctl -u caddy -n 20`; validate as in §2 |
| The backend restarted with nobody restarting it, between 6:00 and 7:00 or during an `apt upgrade` | `needrestart` restarted it after an upgrade replaced Node.js or a library it uses (§5) | Expected. `/var/log/unattended-upgrades/` says what was installed. Run §5 when no lecture is running; if lectures start that early, move the automatic run (§5a) |

