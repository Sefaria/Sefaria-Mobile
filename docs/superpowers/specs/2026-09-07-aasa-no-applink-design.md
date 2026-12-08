# AASA `no_applink`: finishing PR #3631

**Date:** 2026-09-07
**Reviewed:** 2026-09-10
**Story:** [Shortcut 46559](https://app.shortcut.com/sefaria/story/46559) — "Deep link exclusions: keep the app router in sync with AASA, and add dev environments"
**Repos:** Sefaria-Project (primary), Sefaria-Mobile (Phase 2)
**Related:** [Sefaria-Project#3609](https://github.com/Sefaria/Sefaria-Project/pull/3609) (merged), [Sefaria-Project#3631](https://github.com/Sefaria/Sefaria-Project/pull/3631) (open, **approved**, merge blocked on unrelated pytest)

---

## Summary

PR #3631 replaces a static AASA path-exclusion list with a dynamic `no_applink=1` query
marker, so the *post-login landing redirect* — an arbitrary URL a static list can never
enumerate — stops being captured by the iOS app mid-SSO.

The design is sound. It cannot currently work, for a reason outside the PR: **nginx
intercepts both AASA URLs and serves a hardcoded body, so Django's
`apple_app_site_association` view is never reached in production.**

This spec covers unblocking that, recording that #3631's review-thread code is already on
PR HEAD, and one gap the PR reasons past on Android.

---

## The blocking defect

`helm-chart/sefaria/conf/nginx.template.conf.tpl` defines **four** `server {` blocks
(internal, apex-301, www, module). The AASA intercept is four `location` blocks: two paths
on the www server (lines 113–125) and two identical paths on the module server (lines 217–229).
Helm `range`s instantiate www + module **per root domain**, so production serves the same
hardcoded body on `www.sefaria.org`, `www.sefaria.org.il`, and `voices.sefaria.org`.

```nginx
location /apple-app-site-association {
  access_log off;
  autoindex on;
  default_type application/json;
  return 200 '{"applinks": {"apps": [], "details": [{"appID": "2626EW4BML.org.sefaria.sefariaApp", "paths": ["*"]}]}}';
}
location /.well-known/apple-app-site-association { ...identical... }
```

`return 200` terminates the request at nginx. Django never runs for either path.

The apex server (lines 69–74) is a **dedicated** `return 301` to www. It has **no** AASA
locations. Deleting the four www/module blocks does not change apex behaviour.

### Evidence from production (reconfirmed 2026-09-10)

| Request | Result |
|---|---|
| `GET /.well-known/apple-app-site-association` | `{"applinks":{"apps":[],"details":[{"appID":"2626EW4BML.org.sefaria.sefariaApp","paths":["*"]}]}}` — 103 bytes, **no** `via`/`x-varnish`/`vary` headers |
| `GET /apple-app-site-association` | identical 103-byte body |
| `GET /.well-known/assetlinks.json` (sibling Django view, no nginx block) | served **with** `via: 1.1 varnish`, `vary`, `url:` headers |
| `GET https://sefaria.org/.well-known/apple-app-site-association` (apex) | **301** to www (same for `sefaria.org.il`) |
| `www.sefaria.org.il` and `voices.sefaria.org` AASA | identical 103-byte nginx body, no varnish |

The body is the pre-#3609 shape: no `components`, no `appIDs`, no exclusions.
`cf-cache-status: DYNAMIC` on every response — not a CDN cache. The Django view exists on
`master` (`def apple_app_site_association` at `reader/views.py:5387`; `AASA_EXCLUDED_PATHS`
at `:5372`) and on `preprod`, merged 2026-08-12.

### Consequences

1. **#3609's exclusions have never been live.** The 2026-08-12 SSO outage's stated remedy
   never took effect in production. The incident was closed against a deploy that changed
   nothing observable.
2. **#3631 cannot work as written.** Its entire iOS mechanism is one entry in Django's
   `components` array.
3. **`applinks:sefaria.org` (and `.il`) is unverifiable.** The apex host 301s on the AASA
   path, and Apple does not follow redirects when fetching AASA. The entitlement claims
   those hosts (`ios/ReaderApp/ReaderApp.entitlements`).
4. **Tests assert a file that never ships.** #3631's
   `reader/tests/apple_app_site_association_test.py` passes while production serves
   something else — the same silent-success shape that let #3609 sit dead for a month.

---

## Phase 0 — Unshadow AASA · Sefaria-Project · **blocker**

One file: `helm-chart/sefaria/conf/nginx.template.conf.tpl`. Two edits.

### 0.1 Delete the four hardcoded `location` blocks

Remove both AASA `location` blocks from the www server and both from the module server.
Those paths then fall through to `location /` → Varnish → Django, exactly as
`/.well-known/assetlinks.json` already does.

### 0.2 Serve AASA on the apex 301 server

A server-level `return 301` wins for every request; locations never get a chance. Move the
redirect into `location /` and add two AASA locations that proxy to Varnish **before** that
catch-all. Set `Host` to the www domain so Django sees a host it already serves; the AASA
body is host-independent.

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
    # identical proxy_set_header / proxy_pass as above
  }
  location / {
    return 301 https://{{ $wwwDomain }}$request_uri;
  }
}
```

### Why deletion, not an updated nginx body

The exclusion list must have one source of truth. Keeping nginx in the serving path means
the list lives in both Python and Helm, and #3631's tests continue to verify a document
nobody receives.

**Cost:** AASA is no longer served at the nginx edge. It is a small, rarely-fetched JSON
document. VCL `vcl_recv` `return (pass)`s any GET that is not in the explicit API-cache
list (`helm-chart/sefaria/templates/configmap/varnish-config.yaml`), so AASA is **not
cached** by Varnish — it only gains a hop. `access_log off` is lost, which is an
improvement here — we currently have no visibility into whether Apple is fetching it.

Django `jsonResponse` serves `application/json; charset=utf-8` (`sefaria/client/util.py:34`)
rather than nginx's `application/json`. `assetlinks.json` already uses the Django type.

### Load-bearing invariant after deletion

`LanguageSettingsMiddleware` already excludes `/apple-app-site-association` and
`/.well-known/` (`sefaria/system/middleware.py:105-110`). After nginx deletion this
exclusion is the only guard against a language-domain 301 on those paths. Apple will not
follow that redirect. Do not touch that exclusion list in this work.

### Acceptance (Phase 0 alone — master Django body, **not** #3631)

Phase 0 is independent of #3631. After this ships, Django on **master** serves `components`
+ `appIDs` + **nine** static path exclusions (`/accounts/*`, `/_allauth/*`, `/login`,
`/login/`, `/register`, `/register/`, `/logout`, `/logout/`, `/password/reset*`) and
**no** `no_applink` rule.

```bash
curl -sD- https://www.sefaria.org/.well-known/apple-app-site-association
```

must show `via: 1.1 varnish` (proving the request left nginx) **and** a body containing
`components`, `appIDs`, and the nine static exclusions, ordered before the `{"/": "*"}`
catch-all. Repeat for `/apple-app-site-association`, `www.sefaria.org.il`, and
`voices.sefaria.org`.

Apex:

```bash
curl -sD- https://sefaria.org/.well-known/apple-app-site-association
```

must return **200** (not 301) with the same Django body. Repeat for `sefaria.org.il`.

The `no_applink` component is asserted only after #3631 deploys.

---

## Phase 1 — Close #3631's review threads · Sefaria-Project · **no new code**

As of 2026-09-10, [PR #3631](https://github.com/Sefaria/Sefaria-Project/pull/3631) is
**OPEN** and **APPROVED** (yitzhakc, 2026-09-09). Head:
`5ff5181732fc99b7f5878cd7a4f727b28762689e` on Yishai's
PR #3631 branch. `ahead_by: 7`, `behind_by: 216`,
`mergeStateStatus: BLOCKED` because Continuous Testing: PyTest failed (`2 failed, 1412
passed` — `linker_editor_test.py`, `library_test.py::test_schema_validity`; the new
AASA/`mark_no_applink` tests **passed**).

The four review items this spec originally treated as open work are **already on PR HEAD**.
Do not re-implement them.

| Item | Landed as |
|---|---|
| 1.1 `_known_domain_hostnames()` | `@lru_cache(maxsize=1)` + `setting_changed` cache_clear (`domains_and_languages.py:65-82`) |
| 1.2 `mark_no_applink()` double-mark | `parse_qsl(..., keep_blank_values=True)`; tests cover `=1`, bare `?no_applink`, and `?no_applink=` |
| 1.3 `replaceState` URL object | `history.replaceState(null, '', url.toString())` (`client.jsx`) |
| 1.4 External redirect targets | Already handled by `redirect_target_is_sefaria_domain` with the two named tests |

**Remaining (GitHub hygiene, not patches):** resolve leftover review threads (one Copilot
thread is outdated; yitzhakc's cache thread is unresolved in the UI but he later approved);
rebase the 216-commit lag; do not fight the two unrelated pytest failures unless they are
caused by this PR.

**Do not push onto Yishai Glasner's branch without an explicit human go-ahead.** The
commits are already there. A drive-by rebase is still outward-facing.

On the PR, leave a comment that Sefaria-Mobile already shipped
`['^(login|register|logout)$', this.catchAll]` in `1c1d56f9` (2026-08-12), so that follow-up
must not be re-done. That comment is also outward-facing — wait for go-ahead.

---

## Phase 2 — Android · Sefaria-Mobile

### The PR's premise does not hold

#3631 scopes Android out:

> "Android's App Links can't do path/query exclusion at all, and there's no evidence
> Android was ever affected by this particular redirect shape."

The first clause is true of the *manifest*, but it argues Android is **less** protected,
not unaffected:

- `assetlinks.json` (`reader/views.py::android_asset_links_json`) is
  `delegate_permission/common.handle_all_urls` — the Digital Asset Links format has no
  path scoping at all.
- `android/app/src/main/AndroidManifest.xml`'s intent-filter has **no** `pathPattern`
  entries — it claims `sefaria.org`, `www.sefaria.org`, `sefaria.org.il`,
  `www.sefaria.org.il` wholesale, with `android:autoVerify="true"`.
- Therefore `DeepLinkRouter.js` is the **only** gate on Android. The OS has already
  launched the app by the time the router runs.

The post-login landing is a URL on a claimed host. Android will open it in the app. That
is enough to warrant this phase; it does not depend on whether the OS follows a 302
into an App Link.

### `catchAll` is InAppBrowser, not the system browser

`catchAll` calls `this.props.openUri(url)` (`DeepLinkRouter.js:103-107`).
`ReaderApp.openUri` opens **InAppBrowser** (Chrome Custom Tabs / SFSafariViewController),
falling back to `Linking.openURL` only on error (`ReaderApp.js:1150-1162`). That is the
existing language-switch behaviour and is the correct in-app analogue of "stay on web":
the Custom Tab holds the browser session/cookies. Do not switch to `Linking.openURL` as
the primary path — it can re-trigger App Links and loop.

### The precedent already in the file

`DeepLinkRouter.route()` already carries a hand-written bailout for exactly this shape:

```js
if ('set-language-cookie' in query) {
  // The site switches interface language by redirecting across domains
  // (sefaria.org <-> sefaria.org.il) with this param. Android app links grab that
  // redirect, which strands the user in the app instead of on the site they asked for.
  // Hand it back to the browser so the language switch completes there.
  this.catchAll({ url });
  return;
}
```

That exists because Android app links captured the language-switch second hop. #3631 marks
*both* the language switch and the post-login landing with `no_applink` — they are the same
redirect shape, so Android will capture both.

### Change

Generalise the one-off into a single list of query keys meaning "hand this to InAppBrowser",
covering `set-language-cookie` and `no_applink`, rather than adding a third hardcoded `if`.
Match on key presence (`k in query`), not `=== '1'`, so `?no_applink`, `?no_applink=`, and
`?no_applink=1` all bail out — `url-parse` with `true` keeps blank values. Check **before**
the `decodeURIComponent` reduce on query values (`DeepLinkRouter.js:128`).

Tests alongside, following the existing `__tests__/DeepLinkRouter.test.js` patterns.

### Already done — no work needed

#3631's description flags a Mobile follow-up as needing to land:

> "add explicit routes for `/login`, `/register`, `/logout`, `/password/reset` straight to
> `catchAll` in `Mobile/DeepLinkRouter.js`, skipping the failed lookup"

**This shipped on 2026-08-12** in commit `1c1d56f9`. `DeepLinkRouter.js:37` on `master`
has `['^(login|register|logout)$', this.catchAll]` above the generic tref route, with tests
in `__tests__/DeepLinkRouter.test.js`. `/password/reset` is multi-segment and already falls
to the final `catchAll`. The PR description is stale on this point.

---

## Phase 3 — Verification

#3631's own test plan, unrunnable until Phase 0 ships. The `no_applink` assertions in
steps 2–3 also require #3631 to have deployed.

1. `curl` the deployed AASA — assert the **master** #3609 exclusions, ordering, **and**
   the `via: varnish` header. Assert apex returns 200 rather than 301. After #3631
   deploys, additionally assert the `no_applink` component precedes the catch-all.
2. SSO login **and** register, Google **and** Apple, from mobile Safari with the app
   installed — no app-bounce at the callback hop or the landing hop.
3. Interface-language switch on mobile Safari with the app installed — both hops stay in
   the browser.
4. A fresh `/login` link tapped from Notes/Messages — opens the app cleanly, with no
   `api/name` lookup.
5. Repeat 2–4 on Android, per Phase 2. Expect InAppBrowser / Custom Tabs, not the
   standalone Chrome/Safari app.

**Device-testing caveat:** AASA is cached per-domain per-device, independent of
distribution channel. Reinstall the app between iterations, or a working fix will look
broken and a broken one will look fixed.

---

## Delivery

Three separate changes, deliberately not one PR.

**PR 1 — Phase 0 (nginx).** Its own PR against `Sefaria-Project`. Independently urgent: it
repairs #3609, which is *already in production and inert*, and it does not depend on
#3631's review resolving. After this ships, production AASA is the **master** #3609 body
(nine static path exclusions). #3631 then adds `no_applink` on top.

**PR 2 — Phase 1 (review threads).** Already on Yishai Glasner's branch. No new patches
from this work. Rebase / leftover-thread resolution / the Mobile-already-shipped comment
all wait on an explicit human go-ahead before anyone pushes or comments.

**PR 3 — Phase 2 (Android).** Against `Sefaria-Mobile`. Separate repo, separate release
cycle. Land the query-key generalisation with tests; device QA is a ship gate, not a
build gate.

---

## Explicitly out of scope

**Dev-environment parity** — the original headline of the Shortcut story ("add dev
environments") — is not addressed here, per the agreed scope of finishing #3631. It
remains entirely undone, and the two traps found while investigating are recorded for
whoever picks it up:

- **iOS uses one bundle id for production and QA** (`org.sefaria.sefariaApp`, a single
  `ReaderApp.entitlements`). Adding cauldron/staging hosts to
  `com.apple.developer.associated-domains` means the **App Store production build claims
  those hosts for every user**. #3631's test plan proposes a throwaway TestFlight build
  with a scratch entitlement as the workaround.
- **Android QA builds override `applicationId`** via `qaApplicationId`
  (`android/app/build.gradle:102`), so each dev host's `assetlinks.json` needs those
  package names *plus* the debug keystore SHA256 — not just the production pair.
- `android:autoVerify="true"` **fails silently**: an unverified host simply does not open
  the app, which looks like success. Any dev-host work needs
  `adb shell pm get-app-links` as an explicit verification step.
- No JS change is needed for dev hosts: `DeepLinkRouter.route()`'s host gate is an
  unanchored substring match (`hostname.match('(?:www\.)?sefaria\.org')`), so
  `cauldron.sefaria.org` already passes.

**The cross-repo invariant guard.** The story names a "standing invariant" — the AASA
exclusion list and the DeepLinkRouter route table must change together, and neither repo's
tests can see the other. There is still no deterministic check enforcing this. Worth its
own story. #3631 also *removes* `/login` `/register` `/logout` `/password/reset` from AASA
in favour of `no_applink` + Mobile catchAll; shipping Phase 0 first then #3631 is the
correct order (static exclusions go live, then the dynamic marker replaces some of them).

**#3631's two unrelated pytest failures.** Out of scope unless they are caused by this PR.

---

## Risks

| Risk | Mitigation |
|---|---|
| Deleting the nginx blocks breaks AASA serving in an environment we did not check | Verify against every server block in the template; curl www, `.il`, voices, and apex post-deploy before closing |
| A server-level `return 301` on apex swallows the new AASA locations | Move the 301 into `location /`; do not leave `return` at server context |
| Apex proxy with `Host: sefaria.org` 400s if that host is not in `ALLOWED_HOSTS` | Set `Host` to `{{ $wwwDomain }}`; AASA body is host-independent |
| Apple caches the old AASA after the fix ships | Server-side file, so no app release needed; but device testing must reinstall to force a fresh fetch |
| `LanguageSettingsMiddleware` AASA exclusion is removed in a later change | Called out as load-bearing; do not touch it here |
| #3631's 216-commit lag causes conflicts on rebase | Not this work; human-gated, rebase on their branch |
| InAppBrowser fallback `Linking.openURL` re-triggers App Links | Keep InAppBrowser as the primary path; do not "fix" catchAll to the system browser |
