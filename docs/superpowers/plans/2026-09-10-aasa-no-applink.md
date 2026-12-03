# AASA `no_applink` Unblock Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Unshadow production AASA so Django's association file is actually served, serve it on apex too, and teach Android's DeepLinkRouter to hand `no_applink` URLs to InAppBrowser the same way it already handles `set-language-cookie`.

**Architecture:** Two independent PRs in two repos. Sefaria-Project nginx stops `return 200`ing a hardcoded AASA body (www + module servers) and proxies AASA on the apex 301 server to Varnish with `Host` set to www. Sefaria-Mobile replaces the one-off `set-language-cookie` query check with a small list that also includes `no_applink`. Phase 1 of the spec (#3631 review-thread code) is already on PR HEAD — do not implement it.

**Tech Stack:** nginx (Helm template), Varnish pass-through, Django `apple_app_site_association`, React Native `DeepLinkRouter.js` + Jest

## Global Constraints

- Do not re-implement Phase 1 (`_known_domain_hostnames`, `mark_no_applink`, `replaceState`, external-redirect tests). That code is already on Sefaria-Project PR #3631 HEAD (`5ff51817`).
- Do not push to Yishai's PR #3631 branch or comment on that PR without an explicit human go-ahead.
- Do not touch `LanguageSettingsMiddleware`'s `/apple-app-site-association` and `/.well-known/` exclusions (`sefaria/system/middleware.py`).
- Do not change `catchAll` / `openUri` to `Linking.openURL` as the primary path; InAppBrowser stays.
- Match `no_applink` and `set-language-cookie` on **key presence** (`k in query`), not `=== '1'`.
- Check those query keys **before** the `decodeURIComponent` reduce in `DeepLinkRouter.route()`.
- Apex AASA locations must set `Host` to `{{ $wwwDomain }}`, not `$host`.
- Apex 301 must live in `location /`, never as a server-context `return`.
- Phase 0 acceptance is the **master** #3609 AASA body (nine static path exclusions, no `no_applink` component). Do not assert `no_applink` in the nginx PR.
- Commit messages: conventional commits, no Shortcut story IDs in source files this work creates.
- Work in isolated git worktrees. Sefaria-Project base: `origin/master`. Sefaria-Mobile Phase 2 base: `origin/master` (not the docs branch).
- TDD for Task 2. Task 1 is a Helm config file — verify by exact template inspection, not a unit-test harness that does not exist.

## File structure

- Modify: `Sefaria-Project/helm-chart/sefaria/conf/nginx.template.conf.tpl` — only file for Task 1. Owns HTTP routing: delete hardcoded AASA bodies; add apex AASA proxy; move apex 301 into `location /`.
- Modify: `Sefaria-Mobile/DeepLinkRouter.js` — query-key bailout list in `route()`.
- Modify: `Sefaria-Mobile/__tests__/DeepLinkRouter.test.js` — tests for `no_applink` variants plus existing language-switch coverage.

---

### Task 1: Unshadow AASA in nginx (Sefaria-Project)

**Files:**
- Modify: `/Users/yotamfromm/dev/sefaria/Sefaria-Project/helm-chart/sefaria/conf/nginx.template.conf.tpl` (apex server ~69-74; www AASA locations ~113-125; module AASA locations ~217-229)

**Interfaces:**
- Consumes: existing `upstream varnishupstream`, existing `{{ $rootDomain }}` / `{{ $wwwDomain }}` template vars in the `range .Values.domains.root` loop
- Produces: www + module AASA paths fall through to `location /` → varnish; apex AASA paths proxy to varnish with `Host: {{ $wwwDomain }}`; all other apex paths still 301 to www

Work from a new worktree of Sefaria-Project at `.worktrees/aasa-nginx-unshadow`, branch `fix/aasa-nginx-unshadow`, created from `origin/master` (current checkout `master` is dirty and 16 commits behind — do not work there).

- [ ] **Step 1: Create the isolated worktree and branch**

```bash
cd /Users/yotamfromm/dev/sefaria/Sefaria-Project
git fetch origin master
git worktree add .worktrees/aasa-nginx-unshadow -b fix/aasa-nginx-unshadow origin/master
cd .worktrees/aasa-nginx-unshadow
```

Expected: worktree exists, `git status` clean, branch `fix/aasa-nginx-unshadow`.

- [ ] **Step 2: Confirm the four hardcoded blocks and the apex server-level return still exist**

```bash
rg -n "apple-app-site-association|return 301 https://\{\{ \$wwwDomain \}\}" helm-chart/sefaria/conf/nginx.template.conf.tpl
```

Expected: four `location` lines for AASA (www 113/120, module 217/224) each followed by `return 200 '{"applinks":...paths": ["*"]...`; apex `return 301` at server context (~line 73), **not** inside `location /`.

- [ ] **Step 3: Replace the apex server block so AASA proxies and the 301 is in `location /`**

Replace this exact block:

```nginx
  server {
    listen 80;
    listen [::]:80;
    server_name {{ $rootDomain }};
    return 301 https://{{ $wwwDomain }}$request_uri;
  }
```

with:

```nginx
  server {
    listen 80;
    listen [::]:80;
    server_name {{ $rootDomain }};

    location /apple-app-site-association {
      proxy_set_header Host {{ $wwwDomain }};
      proxy_set_header X-Real-IP $remote_addr;
      proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
      proxy_set_header X-Forwarded-Proto https;
      proxy_set_header X-Forwarded-Port 443;
      proxy_set_header X-Internal-Proxy 1;
      proxy_pass http://varnishupstream;
    }

    location /.well-known/apple-app-site-association {
      proxy_set_header Host {{ $wwwDomain }};
      proxy_set_header X-Real-IP $remote_addr;
      proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
      proxy_set_header X-Forwarded-Proto https;
      proxy_set_header X-Forwarded-Port 443;
      proxy_set_header X-Internal-Proxy 1;
      proxy_pass http://varnishupstream;
    }

    location / {
      return 301 https://{{ $wwwDomain }}$request_uri;
    }
  }
```

Do not add `opentracing` on these locations. Do not `return 200` a JSON body.

- [ ] **Step 4: Delete both www-server AASA `location` blocks**

Delete this exact pair (currently immediately after `location /robots.txt` in the www server):

```nginx
    location /apple-app-site-association {
      access_log off;
      autoindex on;
      default_type application/json;
      return 200 '{"applinks": {"apps": [], "details": [{"appID": "2626EW4BML.org.sefaria.sefariaApp", "paths": ["*"]}]}}';
    }

    location /.well-known/apple-app-site-association {
      access_log off;
      autoindex on;
      default_type application/json;
      return 200 '{"applinks": {"apps": [], "details": [{"appID": "2626EW4BML.org.sefaria.sefariaApp", "paths": ["*"]}]}}';
    }
```

Leave `location /` (the varnish proxy) untouched so AASA falls through to it.

- [ ] **Step 5: Delete both module-server AASA `location` blocks**

Delete the identical pair in the module server (currently immediately after that server's `location /robots.txt`). Do not delete anything else in the module server.

- [ ] **Step 6: Verify the template**

```bash
rg -n "apple-app-site-association|paths.: .\*" helm-chart/sefaria/conf/nginx.template.conf.tpl
```

Expected:
- **Zero** `return 200` lines containing `applinks` or `paths": ["*"]`
- **Zero** `default_type application/json` tied to AASA
- Two apex `location` paths (`/apple-app-site-association` and `/.well-known/apple-app-site-association`) each with `proxy_pass http://varnishupstream` and `proxy_set_header Host {{ $wwwDomain }}`
- One `location / { return 301 https://{{ $wwwDomain }}$request_uri; }` inside the apex server
- **No** server-context `return 301` (the directive must not sit directly in the `server { }` body)
- www and module servers still have `location /` proxying to `varnishupstream`

Also confirm VCL still passes non-API GETs (do not edit this file):

```bash
rg -n "return \(pass\)" helm-chart/sefaria/templates/configmap/varnish-config.yaml
```

Expected: the `else { return (pass); }` after the API-cache GET list is still present.

- [ ] **Step 7: Commit**

```bash
git add helm-chart/sefaria/conf/nginx.template.conf.tpl
git commit -m "$(cat <<'EOF'
fix(helm): unshadow AASA so Django serves the association file

Nginx was returning a hardcoded pre-exclusion body for both AASA paths,
so the 2026-08-12 Django exclusions never reached Apple. Fall www/module
through to Varnish and proxy apex AASA before the www 301.
EOF
)"
```

---

### Task 2: Android `no_applink` query-key bailout (Sefaria-Mobile)

**Files:**
- Modify: `/Users/yotamfromm/dev/sefaria/Sefaria-Mobile/DeepLinkRouter.js:108-128`
- Test: `/Users/yotamfromm/dev/sefaria/Sefaria-Mobile/__tests__/DeepLinkRouter.test.js`

**Interfaces:**
- Consumes: `url-parse` `URL(url, base, true)` so `query` is an object that keeps blank values; existing `catchAll` → `props.openUri` (InAppBrowser)
- Produces: `BROWSER_ONLY_QUERY_KEYS = ['set-language-cookie', 'no_applink']`; `route()` bails to `catchAll` when any of those keys is present, before the `decodeURIComponent` reduce

Work from a new worktree of Sefaria-Mobile at `.worktrees/aasa-android-no-applink`, branch `fix/aasa-android-no-applink`, created from `origin/master` (not from the docs design branch).

- [ ] **Step 1: Create the isolated worktree and branch**

```bash
cd /Users/yotamfromm/dev/sefaria/Sefaria-Mobile
git fetch origin master
git worktree add .worktrees/aasa-android-no-applink -b fix/aasa-android-no-applink origin/master
cd .worktrees/aasa-android-no-applink
```

Expected: worktree exists, `git status` clean, branch `fix/aasa-android-no-applink`.

- [ ] **Step 2: Write the failing tests**

Add this `describe` block to `__tests__/DeepLinkRouter.test.js` immediately after the existing `'DeepLinkRouter interface language switching'` describe (after its last test, still inside the file). Reuse `makeProps` already defined above that describe. Do not rewrite the language-switch tests — they stay as the regression that `set-language-cookie` still bails out.

```javascript
describe('DeepLinkRouter browser-only query keys', () => {
  test.each([
    'https://www.sefaria.org/Genesis.1?no_applink=1',
    'https://www.sefaria.org/Genesis.1?no_applink=',
    'https://www.sefaria.org/Genesis.1?no_applink',
    'https://www.sefaria.org.il/Genesis.1?no_applink=1',
  ])('hands %s to openUri and does not openRef', (url) => {
    const props = makeProps();
    const router = new DeepLinkRouter(props);
    router.route(url, true);
    expect(props.openUri).toHaveBeenCalledWith(url);
    expect(props.openRef).not.toHaveBeenCalled();
  });

  test('still opens ordinary deep links in the app when no_applink is absent', () => {
    const props = makeProps();
    const router = new DeepLinkRouter(props);
    router.route('https://www.sefaria.org/texts', true);
    expect(props.openNav).toHaveBeenCalled();
    expect(props.openUri).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 3: Run tests to verify they fail**

```bash
npx jest __tests__/DeepLinkRouter.test.js --watchAll=false
```

Expected: FAIL on the `no_applink` cases — `openRef` is called (Genesis.1 matches the tref route) and/or `openUri` is not called with the full URL. The existing language-switch and auth-path tests still PASS. The new "ordinary deep links" test PASSES (same assertion as the existing language-switch regression).

- [ ] **Step 4: Write the minimal implementation**

In `DeepLinkRouter.js`, inside `route()`, replace the `set-language-cookie` block with a list check **immediately after** the non-sefaria host gate and **before** pathname stripping / the `decodeURIComponent` reduce:

Replace:

```javascript
    if ('set-language-cookie' in query) {
      // The site switches interface language by redirecting across domains
      // (sefaria.org <-> sefaria.org.il) with this param. Android app links grab that
      // redirect, which strands the user in the app instead of on the site they asked for.
      // Hand it back to the browser so the language switch completes there.
      this.catchAll({ url });
      return;
    }
```

with:

```javascript
    const BROWSER_ONLY_QUERY_KEYS = ['set-language-cookie', 'no_applink'];
    if (BROWSER_ONLY_QUERY_KEYS.some((key) => key in query)) {
      // Query markers meaning "this navigation must complete on the web".
      // set-language-cookie: cross-domain interface-language switch.
      // no_applink: post-login landing (and any other hop WebSessionRedirectMiddleware marks).
      // Android App Links claim these hosts wholesale, so the OS has already opened the
      // app; catchAll → openUri (InAppBrowser / Custom Tabs) holds the browser session.
      this.catchAll({ url });
      return;
    }
```

Do not move `BROWSER_ONLY_QUERY_KEYS` to module scope unless a second call site appears. Do not change `catchAll` or `ReaderApp.openUri`.

- [ ] **Step 5: Run tests to verify they pass**

```bash
npx jest __tests__/DeepLinkRouter.test.js --watchAll=false
```

Expected: PASS, all tests in that file, output pristine.

- [ ] **Step 6: Commit**

```bash
git add DeepLinkRouter.js __tests__/DeepLinkRouter.test.js
git commit -m "$(cat <<'EOF'
fix(android): hand no_applink URLs to InAppBrowser

Android App Links claim sefaria.org wholesale, so the post-login landing
is captured even though the manifest cannot exclude by query. Generalise
the set-language-cookie bailout to a list of browser-only query keys.
EOF
)"
```

---

## Out of this plan

- Rebase / comment / push on PR #3631 (human-gated).
- Deploy, production curls, Varnish purge (VCL already passes AASA; ops after merge).
- Device SSO QA (Phase 3 of the spec; ship gate, not this plan).
- Dev-environment associated-domains / `assetlinks.json` package names.
- Cross-repo invariant guard between `AASA_EXCLUDED_PATHS` and `DeepLinkRouter` routes.
