from __future__ import annotations

import dataclasses
import re
import sqlite3
from pathlib import Path
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from bg_promos.control import ControlStore
from bg_promos.web.app import create_app

PASSWORD = "correct horse"
NOW = datetime(2026, 12, 18, 12, 0, tzinfo=timezone.utc)
GFILE = "google0123456789abcdef.html"
YTOKEN = "0123456789abcdef"
YFILE = f"yandex_{YTOKEN}.html"


class Clock:
    def __init__(self) -> None:
        self.t = NOW

    def __call__(self) -> datetime:
        return self.t


def build(settings, clock=None, **overrides):
    cfg = dataclasses.replace(
        settings, analytics_secret="test-secret", admin_password=PASSWORD, admin_cookie_secure=False, **overrides
    )
    client = TestClient(create_app(cfg, now_fn=clock or (lambda: NOW)))
    client.cfg = cfg
    return client


@pytest.fixture
def api(settings):
    return build(settings, ga4_id="G-CONFIG1", clarity_id="cfgclarity1", yandex_metrika_id="111111")


@pytest.fixture
def admin(api):
    assert api.post("/api/admin/login", json={"password": PASSWORD}).status_code == 200
    return api


def by_key(body):
    return {i["key"]: i for i in body["items"]}


@pytest.mark.parametrize("method,url", [
    ("get", "/api/admin/settings"),
    ("put", "/api/admin/settings/ga4_id"),
    ("delete", "/api/admin/settings/ga4_id"),
])
def test_requires_admin_cookie(api, method, url):
    assert getattr(api, method)(url).status_code == 401


def test_list_shape(admin):
    items = by_key(admin.get("/api/admin/settings").json())
    assert set(items) == {
        "ga4_id", "clarity_id", "yandex_metrika_id", "google_verification_file", "yandex_verification_file"
    }
    assert items["ga4_id"] == {
        "key": "ga4_id", "effective": "G-CONFIG1", "config_value": "G-CONFIG1",
        "overridden": False, "updated_at": None,
    }
    assert items["google_verification_file"]["effective"] == ""


GOOD = [
    ("ga4_id", "G-ABCD1234"), ("clarity_id", "abc123xyz9"), ("yandex_metrika_id", "98765432"),
    ("google_verification_file", GFILE), ("yandex_verification_file", YFILE),
]
BAD = [
    ("ga4_id", "g-abcd1234"), ("ga4_id", "G-AB"), ("ga4_id", 'G-ABCD"><x'),
    ("clarity_id", "ABC"), ("clarity_id", "abc 123456"),
    ("yandex_metrika_id", "12"), ("yandex_metrika_id", "12a456"),
    ("google_verification_file", "google12.html"), ("google_verification_file", "../google0123456789abcdef.html"),
    ("google_verification_file", GFILE + "x"),
    ("yandex_verification_file", "yandex_ZZZZZZZZ.html"), ("yandex_verification_file", GFILE),
]


@pytest.mark.parametrize("key,value", GOOD)
def test_put_valid_then_reset(admin, key, value):
    r = admin.put(f"/api/admin/settings/{key}", json={"value": value})
    assert r.status_code == 200
    body = r.json()
    assert body["key"] == key and body["effective"] == value and body["overridden"] is True
    assert body["updated_at"] == "2026-12-18T12:00:00+00:00"
    assert by_key(admin.get("/api/admin/settings").json())[key]["effective"] == value
    r = admin.delete(f"/api/admin/settings/{key}")
    assert r.status_code == 200 and r.json()["overridden"] is False
    assert r.json()["effective"] == r.json()["config_value"]


@pytest.mark.parametrize("key,value", BAD)
def test_put_invalid_is_422(admin, key, value):
    r = admin.put(f"/api/admin/settings/{key}", json={"value": value})
    assert r.status_code == 422 and key in r.json()["detail"]
    assert by_key(admin.get("/api/admin/settings").json())[key]["overridden"] is False


@pytest.mark.parametrize("payload", [{}, {"value": 5}, {"value": None}, [1]])
def test_put_bad_body_is_422(admin, payload):
    assert admin.put("/api/admin/settings/ga4_id", json=payload).status_code == 422


def test_unknown_key_is_404(admin):
    assert admin.put("/api/admin/settings/nope", json={"value": "x"}).status_code == 404
    assert admin.delete("/api/admin/settings/nope").status_code == 404


def test_override_wins_and_empty_means_off(admin):
    assert admin.get("/api/v1/config").json()["ga4_id"] == "G-CONFIG1"
    admin.put("/api/admin/settings/ga4_id", json={"value": "G-NEW12345"})
    assert admin.get("/api/v1/config").json()["ga4_id"] == "G-NEW12345"
    admin.put("/api/admin/settings/ga4_id", json={"value": ""})
    item = by_key(admin.get("/api/admin/settings").json())["ga4_id"]
    assert item["overridden"] is True and item["effective"] == "" and item["config_value"] == "G-CONFIG1"
    assert admin.get("/api/v1/config").json()["ga4_id"] is None
    admin.delete("/api/admin/settings/ga4_id")
    assert admin.get("/api/v1/config").json()["ga4_id"] == "G-CONFIG1"


def test_config_exposes_overridden_clarity_and_metrika(admin):
    admin.put("/api/admin/settings/clarity_id", json={"value": "zzclarity9"})
    admin.put("/api/admin/settings/yandex_metrika_id", json={"value": "424242"})
    body = admin.get("/api/v1/config").json()
    assert body["clarity_id"] == "zzclarity9" and body["yandex_metrika_id"] == "424242"


def test_broken_control_db_falls_back_to_config(settings):
    cfg_path = settings.data_dir / "control.sqlite3"
    cfg_path.parent.mkdir(parents=True, exist_ok=True)
    cfg_path.write_bytes(b"this is not a sqlite database" * 50)
    client = build(settings, ga4_id="G-CONFIG1", yandex_verification_file=YFILE)
    r = client.get("/api/v1/config")
    assert r.status_code == 200 and r.json()["ga4_id"] == "G-CONFIG1"
    assert client.get(f"/{YFILE}").status_code == 200
    assert client.get(f"/{GFILE}").status_code == 404


def test_nginx_regex_locations_with_braces_are_quoted():
    """nginx reads an unquoted '{' as a block start, so such regexes must be quoted."""
    conf = Path(__file__).resolve().parents[1] / "web" / "nginx.conf"
    for line in conf.read_text(encoding="utf-8").splitlines():
        m = re.match(r"\s*location\s+~\*?\s+(.*?)\s*\{\s*$", line)
        if not m:
            continue
        pattern = m.group(1)
        quoted = len(pattern) >= 2 and pattern[0] == pattern[-1] and pattern[0] in "\"'"
        assert quoted or "{" not in pattern, f"unquoted regex with braces: {line.strip()}"


def test_broken_control_db_admin_is_503_public_still_200(settings):
    path = settings.data_dir / "control.sqlite3"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"this is not a sqlite database" * 50)
    client = build(settings, ga4_id="G-CONFIG1")
    assert client.post("/api/admin/login", json={"password": PASSWORD}).status_code == 200
    for r in (
        client.get("/api/admin/settings"),
        client.put("/api/admin/settings/ga4_id", json={"value": "G-NEW12345"}),
        client.delete("/api/admin/settings/ga4_id"),
    ):
        assert r.status_code == 503 and r.json()["detail"] == "control database unavailable"
    assert client.get("/api/v1/config").json()["ga4_id"] == "G-CONFIG1"


def test_write_failure_after_open_is_503(admin, monkeypatch):
    def boom(*args, **kwargs):
        raise sqlite3.OperationalError("database is locked")

    monkeypatch.setattr(ControlStore, "set_site_setting", boom)
    monkeypatch.setattr(ControlStore, "delete_site_setting", boom)
    r = admin.put("/api/admin/settings/ga4_id", json={"value": "G-NEW12345"})
    assert r.status_code == 503 and r.json()["detail"] == "control database unavailable"
    r = admin.delete("/api/admin/settings/ga4_id")
    assert r.status_code == 503 and r.json()["detail"] == "control database unavailable"


def test_stale_read_is_not_published_after_invalidate(admin, monkeypatch):
    site = admin.app.state.site_settings
    real_read = site._read_db
    calls = {"n": 0}
    put_body: dict = {}

    def racing_read():
        calls["n"] += 1
        stale = real_read()
        if calls["n"] == 1:
            # A write + invalidate lands while this (public) loader is mid-read.
            put_body.update(admin.put("/api/admin/settings/ga4_id", json={"value": "G-NEW12345"}).json())
        return stale

    site.invalidate()
    monkeypatch.setattr(site, "_read_db", racing_read)
    assert site.overrides() == {}  # the stale snapshot is returned to this caller only
    assert put_body["overridden"] is True and put_body["effective"] == "G-NEW12345"
    monkeypatch.setattr(site, "_read_db", real_read)
    assert admin.get("/api/v1/config").json()["ga4_id"] == "G-NEW12345"  # cache was not poisoned


def test_google_verification_route(settings):
    client = build(settings, google_verification_file=GFILE)
    r = client.get(f"/{GFILE}")
    assert r.status_code == 200
    assert r.text == f"google-site-verification: {GFILE}"
    assert r.headers["content-type"].startswith("text/html")
    assert r.headers["cache-control"] == "no-cache"
    assert client.get("/google0123456789abcdee.html").status_code == 404
    assert client.get("/google.html").status_code == 404


def test_yandex_verification_route(settings):
    client = build(settings, yandex_verification_file=YFILE)
    r = client.get(f"/{YFILE}")
    assert r.status_code == 200
    assert r.headers["content-type"] == "text/html; charset=UTF-8"
    assert r.headers["cache-control"] == "no-cache"
    assert r.text == (
        '<html>\n    <head>\n        <meta http-equiv="Content-Type" content="text/html; charset=UTF-8">\n'
        f"    </head>\n    <body>Verification: {YTOKEN}</body>\n</html>"
    )
    assert client.get("/yandex_fedcba9876543210.html").status_code == 404


def test_verification_404_when_unset(api):
    assert api.get(f"/{GFILE}").status_code == 404
    assert api.get(f"/{YFILE}").status_code == 404


def test_verification_file_served_after_put_and_gone_after_reset(admin):
    assert admin.get(f"/{GFILE}").status_code == 404  # primes the cache
    admin.put("/api/admin/settings/google_verification_file", json={"value": GFILE})
    assert admin.get(f"/{GFILE}").text == f"google-site-verification: {GFILE}"
    admin.put("/api/admin/settings/yandex_verification_file", json={"value": YFILE})
    assert admin.get(f"/{YFILE}").status_code == 200
    admin.delete("/api/admin/settings/google_verification_file")
    assert admin.get(f"/{GFILE}").status_code == 404


def test_override_replaces_config_file_name(settings):
    client = build(settings, google_verification_file=GFILE)
    other = "google00000000ffff.html"
    client.post("/api/admin/login", json={"password": PASSWORD})
    client.put("/api/admin/settings/google_verification_file", json={"value": other})
    assert client.get(f"/{other}").status_code == 200
    assert client.get(f"/{GFILE}").status_code == 404


def test_cache_ttl_picks_up_external_change(settings):
    clock = Clock()
    client = build(settings, clock=clock, ga4_id="G-CONFIG1")
    assert client.get("/api/v1/config").json()["ga4_id"] == "G-CONFIG1"
    with ControlStore(client.cfg.control_db_path) as c:
        c.set_site_setting("ga4_id", "G-EXTERN99", clock.t)
    assert client.get("/api/v1/config").json()["ga4_id"] == "G-CONFIG1"  # still cached
    clock.t += timedelta(seconds=31)
    assert client.get("/api/v1/config").json()["ga4_id"] == "G-EXTERN99"
