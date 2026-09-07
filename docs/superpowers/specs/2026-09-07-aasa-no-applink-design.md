# AASA `no_applink`: finishing PR #3631

**Date:** 2026-09-07
**Story:** [sc-46559](https://app.shortcut.com/sefaria/story/46559) — "Deep link exclusions: keep the app router in sync with AASA, and add dev environments"
**Repos:** Sefaria-Project (primary), Sefaria-Mobile (Phase 2)
**Related:** [Sefaria-Project#3609](https://github.com/Sefaria/Sefaria-Project/pull/3609) (merged), [Sefaria-Project#3631](https://github.com/Sefaria/Sefaria-Project/pull/3631) (open, changes requested)

---

## Summary

PR #3631 replaces a static AASA path-exclusion list with a dynamic `no_applink=1` query
marker, so the *post-login landing redirect* — an arbitrary URL a static list can never
enumerate — stops being captured by the iOS app mid-SSO.

The design is sound. It cannot currently work, for a reason outside the PR: **nginx
intercepts both AASA URLs and serves a hardcoded body, so Django's
`apple_app_site_association` view is never reached in production.**

This spec covers unblocking that, closing #3631's four unresolved review threads, and one
gap the PR reasons past on Android.

---

## The blocking defect

`helm-chart/sefaria/conf/nginx.template.conf.tpl` contains four `location` blocks
(two server blocks × two paths, lines ~113–125 and ~217–229):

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

### Evidence from production (2026-09-07)

| Request | Result |
|---|---|
| `GET /.well-known/apple-app-site-association` | `{"applinks":{"apps":[],"details":[{"appID":"2626EW4BML.org.sefaria.sefariaApp","paths":["*"]}]}}` — 103 bytes, **no** `via`/`x-varnish`/`vary` headers |
| `GET /apple-app-site-association` | identical 103-byte body |
| `GET /.well-known/assetlinks.json` (sibling Django view, no nginx block) | served **with** `via: 1.1 varnish`, `vary`, `url:` headers |
| `GET https://sefaria.org/.well-known/apple-app-site-association` (apex) | **301** |

The body is the pre-#3609 shape: no `components`, no `appIDs`, no exclusions.
`cf-cache-status: DYNAMIC` on every response — not a CDN cache. The Django view exists on
both `master` (`reader/views.py:5372`) and `preprod`, merged 2026-08-12.

### Consequences

1. **#3609's exclusions have never been live.** The 2026-08-12 SSO outage's stated remedy
   never took effect in production. The incident was closed against a deploy that changed
   nothing observable.
2. **#3631 cannot work as written.** Its entire iOS mechanism is one entry in Django's
   `components` array.
3. **`applinks:sefaria.org` is unverifiable.** The apex host 301s on the AASA path, and
   Apple does not follow redirects when fetching AASA. The entitlement claims that host.
4. **Tests assert a file that never ships.** #3631's new
   `reader/tests/apple_app_site_association_test.py` passes while production serves
   something else — the same silent-success shape that let #3609 sit dead for a month.

---

## Phase 0 — Unshadow AASA · Sefaria-Project · **blocker**

### Change

Delete all four `location` blocks from `helm-chart/sefaria/conf/nginx.template.conf.tpl`.
Both paths then fall through to `location /` → Varnish → Django, exactly as
`/.well-known/assetlinks.json` already does.

### Why deletion, not an updated nginx body

The exclusion list must have one source of truth. Keeping nginx in the serving path means
the list lives in both Python and Helm, and #3631's tests continue to verify a document
nobody receives. Deletion also resolves the apex-domain 301, since the fall-through path
is the one that already handles apex correctly for every other URL.

**Cost:** AASA is no longer served at the edge. It is a small, rarely-fetched JSON
document; the added Varnish/Django hop is negligible. `access_log off` is lost, which is
an improvement here — we currently have no visibility into whether Apple is fetching it.

### Acceptance

```bash
curl -sD- https://www.sefaria.org/.well-known/apple-app-site-association
```

must show `via: 1.1 varnish` (proving Django served it) **and** a body containing
`components`, `appIDs`, the three static exclusions, and the `no_applink` rule ordered
before the `{"/": "*"}` catch-all.

Also verify apex: `curl -sI https://sefaria.org/.well-known/apple-app-site-association`
returns `200`, not `301`.

---

## Phase 1 — Close #3631's review threads · Sefaria-Project

Three code changes and one reply.

### 1.1 `_known_domain_hostnames()` recomputed per request

`sefaria/utils/domains_and_languages.py:62` — flagged by **yitzhakc**.

Parses every URL in `settings.DOMAIN_MODULES` on each call.
`WebSessionRedirectMiddleware.process_response` calls it up to twice per redirect, and the
middleware runs on every response.

**Fix:** compute once at module import into a module-level frozenset. `DOMAIN_MODULES` is
static configuration; nothing mutates it at runtime. Keep the existing test coverage that
uses `@override_settings(DOMAIN_MODULES=...)` working — a module-level constant computed at
import time will not see `override_settings`, so this needs a lazily-populated cache
(compute-on-first-use with a module-level sentinel) rather than a bare import-time
constant, or the existing middleware tests break.

> This is the one item in Phase 1 with a real trap: the naive "just move it to module
> level" fix silently breaks the existing middleware and language-switching tests, which override `DOMAIN_MODULES` at 41 call sites.

### 1.2 `mark_no_applink()` can double-mark

`sefaria/utils/views_utils.py:44` — flagged by **Copilot**.

```python
if NO_APPLINK_PARAM in dict(parse_qsl(urlparse(url).query)):
    return url
```

`parse_qsl` defaults to `keep_blank_values=False`, so a URL already carrying
`?no_applink` or `?no_applink=` reads as unmarked and gets a second marker appended.
`add_query_param` *does* preserve blank values, so the function is non-idempotent for
exactly the input its guard exists to catch.

**Fix:** `parse_qsl(..., keep_blank_values=True)`.

The existing test in `sefaria/utils/tests/views_utils_test.py` only round-trips the `=1`
form, so it passes today. Extend it with the blank-value case.

### 1.3 `replaceState` receives a `URL` object

`static/js/client.jsx:18` — flagged by **Copilot**.

```js
history.replaceState(null, '', url);   // url is a URL instance
```

Relies on implicit stringification. Inconsistent on older Safari — which is precisely the
browser population this entire bug affects.

**Fix:** `history.replaceState(null, '', String(url))`.

### 1.4 External redirect targets — reply, no code

`sefaria/system/middleware.py:206` — flagged by **Copilot**.

Already addressed by `redirect_target_is_sefaria_domain`, with two tests covering exactly
the `/wiki → developers.sefaria.org` case named in the comment
(`test_external_redirect_target_is_not_marked_even_with_sefaria_referer`,
`test_external_redirect_target_is_not_marked_from_oauth_path_either`).

**Action:** reply pointing at those tests, resolve the thread.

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
- Therefore `DeepLinkRouter.js` is the **only** gate on Android.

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

Generalise the one-off into a single list of query keys meaning "hand this back to the
browser", covering `set-language-cookie` and `no_applink`, rather than adding a third
hardcoded `if`. Tests alongside, following the existing
`__tests__/DeepLinkRouter.test.js` patterns.

### Verify before building

Confirm on a physical Android device that the app actually captures the `no_applink`-marked
landing URL. The fix is roughly ten lines and low-risk, but the claim that Android follows a
302 into an app-link capture should be established empirically, not from recall. If it does
not reproduce, drop this phase.

### Already done — no work needed

#3631's description flags a Mobile follow-up as needing to land:

> "add explicit routes for `/login`, `/register`, `/logout`, `/password/reset` straight to
> `catchAll` in `Mobile/DeepLinkRouter.js`, skipping the failed lookup"

**This shipped on 2026-08-12** in commit `1c1d56f9`. `DeepLinkRouter.js:38` on `master`
has `['^(login|register|logout)$', this.catchAll]` above the generic tref route, with tests
in `__tests__/DeepLinkRouter.test.js`. `/password/reset` is multi-segment and already falls
to the final `catchAll`. The PR description is stale on this point; leave a comment so it
is not re-done.

---

## Phase 3 — Verification

#3631's own test plan, unrunnable until Phase 0 ships.

1. `curl` the deployed AASA — assert exclusions, ordering, **and** the `via: varnish`
   header. Assert apex returns 200 rather than 301.
2. SSO login **and** register, Google **and** Apple, from mobile Safari with the app
   installed — no app-bounce at the callback hop or the landing hop.
3. Interface-language switch on mobile Safari with the app installed — both hops stay in
   the browser.
4. A fresh `/login` link tapped from Notes/Messages — opens the app cleanly, with no
   `api/name` lookup.
5. Repeat 2–4 on Android, per Phase 2.

**Device-testing caveat:** AASA is cached per-domain per-device, independent of
distribution channel. Reinstall the app between iterations, or a working fix will look
broken and a broken one will look fixed.

---

## Delivery

Three separate changes, deliberately not one PR.

**PR 1 — Phase 0 (nginx).** Its own PR against `Sefaria-Project`. One file, four deleted
blocks. Independently urgent: it repairs #3609, which is *already in production and
inert*, and it does not depend on #3631's review resolving.

**PR 2 — Phase 1 (review threads).** #3631 is authored by **Yishai Glasner**, based on
`master`, and is currently **200 commits behind**. Two viable routes — push onto their
branch, or branch from its head and open a superseding PR. Both are outward-facing and
touch someone else's work, so **the route is confirmed with a human before anything is
pushed.** The commits are prepared either way.

**PR 3 — Phase 2 (Android).** Against `Sefaria-Mobile`, only if device verification
reproduces the capture. Separate repo, separate release cycle.

---

## Explicitly out of scope

**Dev-environment parity** — the original headline of sc-46559 ("add dev environments") —
is not addressed here, per the agreed scope of finishing #3631. It remains entirely
undone, and the two traps found while investigating are recorded for whoever picks it up:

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
own story.

---

## Risks

| Risk | Mitigation |
|---|---|
| Deleting the nginx blocks breaks AASA serving in an environment we did not check | Verify against every server block in the template, and curl each host post-deploy before closing |
| Apple caches the old AASA after the fix ships | Server-side file, so no app release needed; but device testing must reinstall to force a fresh fetch |
| The 1.1 lazy-cache fix silently breaks `override_settings` in the existing tests (41 `DOMAIN_MODULES` override call sites) | Run `sefaria/system/tests/test_middleware.py` and `test_language_module_switching.py` explicitly before pushing |
| Android verification is inconclusive | Phase 2 is dropped rather than shipped on a guess |
| #3631's 200-commit lag causes conflicts on rebase | Rebase early, before writing the Phase 1 fixes |
