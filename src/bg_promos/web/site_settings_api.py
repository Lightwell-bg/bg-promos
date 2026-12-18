"""Admin-editable site settings (analytics ids, search-engine verification files).

Overrides live in data/control.sqlite3 (table site_settings) and win over config.ini; deleting an
override falls back to config.ini. A missing/broken control DB never breaks the public site: the
effective value then comes from config.ini. Reads are cached for a short TTL (no SQLite per request).
Validation errors answer 422 (the app-wide RequestValidationError handler would turn FastAPI's own into 400).
"""

from __future__ import annotations

import json
import logging
import re
import sqlite3
import threading
from collections.abc import Callable
from datetime import datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse, Response

from ..config import Settings
from ..control import ControlStore
from .analytics_api import AnalyticsService, make_admin_guard, read_body

log = logging.getLogger(__name__)

CACHE_TTL = timedelta(seconds=30)

# key -> (validation regex, human hint, Settings attribute holding the config.ini value)
SETTING_RULES: dict[str, tuple[re.Pattern[str], str, str]] = {
    "ga4_id": (re.compile(r"^G-[A-Z0-9]{4,20}$"), "expected G- followed by 4-20 capital letters/digits", "ga4_id"),
    "clarity_id": (re.compile(r"^[a-z0-9]{6,20}$"), "expected 6-20 lowercase letters/digits", "clarity_id"),
    "yandex_metrika_id": (re.compile(r"^[0-9]{4,12}$"), "expected 4-12 digits", "yandex_metrika_id"),
    "google_verification_file": (
        re.compile(r"^google[0-9a-f]{8,40}\.html$"),
        "expected a file name like google0123456789abcdef.html", "google_verification_file",
    ),
    "yandex_verification_file": (
        re.compile(r"^yandex_[0-9a-f]{8,40}\.html$"),
        "expected a file name like yandex_0123456789abcdef.html", "yandex_verification_file",
    ),
}
GOOGLE_FILE_RE = re.compile(r"^google[0-9a-f]{8,40}\.html$")
YANDEX_FILE_RE = re.compile(r"^yandex_([0-9a-f]{8,40})\.html$")

YANDEX_BODY = (
    '<html>\n    <head>\n        <meta http-equiv="Content-Type" content="text/html; charset=UTF-8">\n'
    "    </head>\n    <body>Verification: {token}</body>\n</html>"
)


class SiteSettingsService:
    """Effective values = admin override (if present) else config.ini, with a short-lived cache."""

    def __init__(self, settings: Settings, now_fn: Callable[[], datetime]) -> None:
        self.settings = settings
        self.now = now_fn
        self._lock = threading.Lock()
        self._cache: dict[str, tuple[str, str]] | None = None
        self._expires: datetime | None = None
        # Bumped by invalidate(); a loader publishes its snapshot only if the generation is unchanged.
        self._generation = 0

    def invalidate(self) -> None:
        with self._lock:
            self._generation += 1
            self._cache = None
            self._expires = None

    def _read_db(self) -> dict[str, tuple[str, str]]:
        with ControlStore(self.settings.control_db_path) as control:
            return {k: (r["value"], r["updated_at"]) for k, r in control.all_site_settings().items()}

    def _load(self, strict: bool) -> dict[str, tuple[str, str]]:
        """Read the DB outside the lock; cache the result only if no invalidate() happened meanwhile."""
        now = self.now()
        with self._lock:
            generation = self._generation
        try:
            data = self._read_db()
        except (sqlite3.Error, OSError):
            if strict:
                raise
            log.exception("control DB unavailable; using config.ini site settings")
            data = {}
        with self._lock:
            if generation == self._generation:
                self._cache, self._expires = data, now + CACHE_TTL
        return data

    def overrides(self) -> dict[str, tuple[str, str]]:
        """key -> (value, updated_at); {} when the control DB is unavailable (public paths)."""
        now = self.now()
        with self._lock:
            if self._cache is not None and self._expires is not None and now < self._expires:
                return self._cache
        return self._load(strict=False)

    def read_strict(self) -> dict[str, tuple[str, str]]:
        """Fresh read bypassing the cache; raises sqlite3.Error/OSError (admin paths)."""
        return self._load(strict=True)

    def config_value(self, key: str) -> str:
        return (getattr(self.settings, SETTING_RULES[key][2], "") or "").strip()

    def effective(self, key: str) -> str:
        """Override if present, else config.ini; a value failing validation counts as off."""
        over = self.overrides().get(key)
        value = over[0] if over is not None else self.config_value(key)
        return value if value and SETTING_RULES[key][0].match(value) else ""


def build_site_settings_router(svc: AnalyticsService, site: SiteSettingsService) -> APIRouter:
    router = APIRouter()
    s = svc.settings
    guard = [Depends(make_admin_guard(svc))]

    def item(key: str, overrides: dict[str, tuple[str, str]]) -> dict:
        over = overrides.get(key)
        cfg = site.config_value(key)
        return {
            "key": key,
            "effective": over[0] if over is not None else cfg,
            "config_value": cfg,
            "overridden": over is not None,
            "updated_at": over[1] if over is not None else None,
        }

    def unavailable() -> HTTPException:
        return HTTPException(503, "control database unavailable")

    def read_all() -> dict:
        # Strict fresh read (not the cache): the admin screen shows the stored state or a 503.
        try:
            over = site.read_strict()
        except (sqlite3.Error, OSError):
            log.exception("control DB unavailable")
            raise unavailable() from None
        return {"items": [item(k, over) for k in SETTING_RULES]}

    @router.get("/api/admin/settings", dependencies=guard)
    async def list_settings() -> JSONResponse:
        return JSONResponse(await run_in_threadpool(read_all))

    def write(key: str, value: str) -> dict:
        try:
            with ControlStore(s.control_db_path) as control:
                control.set_site_setting(key, value, svc.now())
            site.invalidate()
            over = site.read_strict()
        except (sqlite3.Error, OSError):
            log.exception("control DB unavailable")
            site.invalidate()
            raise unavailable() from None
        log.info("admin site setting %s changed (%s)", key, "off" if not value else "set")
        return item(key, over)

    @router.put("/api/admin/settings/{key}", dependencies=guard)
    async def put_setting(key: str, request: Request) -> JSONResponse:
        if key not in SETTING_RULES:
            raise HTTPException(404, "unknown setting")
        try:
            body = json.loads(await read_body(request, 8 * 1024))
        except ValueError:
            raise HTTPException(422, "invalid JSON") from None
        value = body.get("value") if isinstance(body, dict) else None
        if not isinstance(value, str):
            raise HTTPException(422, 'expected {"value": string}')
        value = value.strip()
        pattern, hint, _ = SETTING_RULES[key]
        if value and not pattern.match(value):
            raise HTTPException(422, f"invalid {key}: {hint}")
        return JSONResponse(await run_in_threadpool(write, key, value))

    def reset(key: str) -> dict:
        try:
            with ControlStore(s.control_db_path) as control:
                control.delete_site_setting(key)
            site.invalidate()
            over = site.read_strict()
        except (sqlite3.Error, OSError):
            log.exception("control DB unavailable")
            site.invalidate()
            raise unavailable() from None
        log.info("admin site setting %s reset to config.ini", key)
        return item(key, over)

    @router.delete("/api/admin/settings/{key}", dependencies=guard)
    async def delete_setting(key: str) -> JSONResponse:
        if key not in SETTING_RULES:
            raise HTTPException(404, "unknown setting")
        return JSONResponse(await run_in_threadpool(reset, key))

    # ---- public verification files (explicit routes, never arbitrary paths) ----------------
    headers = {"Cache-Control": "no-cache"}

    @router.get("/google{token}.html")
    def google_file(token: str) -> Response:
        name = f"google{token}.html"
        if not GOOGLE_FILE_RE.match(name) or site.effective("google_verification_file") != name:
            raise HTTPException(404, "not found")
        return Response(f"google-site-verification: {name}", media_type="text/html", headers=headers)

    @router.get("/yandex_{token}.html")
    def yandex_file(token: str) -> Response:
        name = f"yandex_{token}.html"
        m = YANDEX_FILE_RE.match(name)
        if not m or site.effective("yandex_verification_file") != name:
            raise HTTPException(404, "not found")
        return Response(
            YANDEX_BODY.format(token=m.group(1)), media_type="text/html; charset=UTF-8", headers=headers
        )

    return router
