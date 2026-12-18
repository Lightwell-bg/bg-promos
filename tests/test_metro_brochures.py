from __future__ import annotations

import dataclasses
import json
import os
import time
from datetime import date, datetime, timezone

import httpx
import pytest
from fastapi.testclient import TestClient

from bg_promos import cli
from bg_promos.http import HttpClient
from bg_promos.sources import metro_brochures as mb
from bg_promos.web.app import create_app

PAGE = "https://katalozi.bg/supermarketi/metro/"
UP = "https://katalozi.bg/wp-content/uploads/2024/11/"
TODAY = date(2026, 12, 18)

HTML = f"""
<html><body>
<a href="{UP}metro-hrani-17.12-31.12.pdf">Метро 17.12. до 31.12.2026</a>
<a href="/wp-content/uploads/2024/11/metro-koledni-17.12-05.01.pdf">Коледни</a>
<a href="{UP}metro-hrani-17.12-31.12.pdf?utm=1#page=2">dup with query</a>
<a href="https://evil.example/wp-content/uploads/2024/11/metro-hrani-17.12-31.12.pdf">foreign host</a>
<a href="https://katalozi.bg.evil.example/wp-content/uploads/x/metro-tehnika-17.12-31.12.pdf">lookalike host</a>
<a href="http://katalozi.bg/wp-content/uploads/2024/11/metro-hrani-01.12-31.12.pdf">http</a>
<a href="{UP}metro-hrani-17.12-31.12.html">not pdf</a>
<a href="https://katalozi.bg/other/metro-komplekti-17.12-31.12.pdf">wrong path</a>
<a href="javascript:alert(1)">js</a>
<a href="{UP}metro-nehranitelni-31.02-31.12.pdf">bad date</a>
<a href="{UP}metro-stara-01.11-30.11.pdf">expired</a>
<a href="{UP}lidl-hrani-17.12-31.12.pdf">other chain</a>
</body></html>
"""


def test_parse_filters_and_sorts():
    items = mb.parse_katalozi(HTML, PAGE, TODAY)
    assert items == [
        {"kind": "hrani", "url": UP + "metro-hrani-17.12-31.12.pdf", "valid_from": "2026-12-17", "valid_to": "2026-12-31"},
        {"kind": "koledni", "url": UP + "metro-koledni-17.12-05.01.pdf", "valid_from": "2026-12-17", "valid_to": "2027-01-05"},
    ]


def test_year_rollover():
    html = f'<a href="{UP}metro-koleda-17.12-05.01.pdf">x</a>'
    for today, year in ((date(2026, 12, 18), ("2026-12-17", "2027-01-05")), (date(2027, 1, 2), ("2026-12-17", "2027-01-05"))):
        (item,) = mb.parse_katalozi(html, PAGE, today)
        assert (item["valid_from"], item["valid_to"]) == year


def test_year_inference_expired_and_far_future():
    html = f'<a href="{UP}metro-koleda-17.12-05.01.pdf">x</a>'
    assert mb.parse_katalozi(html, PAGE, date(2027, 3, 10)) == []  # expired, not moved to 2027/28
    # starts in 5 weeks -> dropped; starts in 7 days -> kept
    far = f'<a href="{UP}metro-a-22.01-31.01.pdf">x</a>'
    near = f'<a href="{UP}metro-b-25.12-31.12.pdf">x</a>'
    assert mb.parse_katalozi(far, PAGE, TODAY) == []
    assert [i["valid_from"] for i in mb.parse_katalozi(near, PAGE, TODAY)] == ["2026-12-25"]


def test_invalid_port_drops_only_that_link():
    bad = "https://katalozi.bg:bad/wp-content/uploads/2024/11/metro-hrani-17.12-31.12.pdf"
    assert mb.clean_pdf_url(bad) is None
    html = f'<a href="{bad}">x</a><a href="{UP}metro-koledni-17.12-31.12.pdf">y</a>'
    assert [i["kind"] for i in mb.parse_katalozi(html, PAGE, TODAY)] == ["koledni"]


def test_api_invalid_port_item_drops_only_itself(settings):
    good = {"kind": "hrani", "url": UP + "metro-hrani-17.12-31.12.pdf", "valid_from": "2026-12-17", "valid_to": "2026-12-31"}
    _write(settings, [
        {**good, "url": "https://katalozi.bg:bad/wp-content/uploads/2024/11/metro-x-17.12-31.12.pdf"},
        good,
        {**good, "kind": "early", "url": UP + "metro-early-22.01-31.01.pdf", "valid_from": "2027-01-22", "valid_to": "2027-01-31"},
    ])
    items = _api(settings).get("/api/v1/config").json()["extra_brochures"]["metro"]["items"]
    assert items == [good]  # bad port and too-early items dropped


def test_expiry_filter_keeps_today():
    html = f'<a href="{UP}metro-hrani-01.12-18.12.pdf">x</a><a href="{UP}metro-hrani-01.12-17.12.pdf">y</a>'
    assert [i["valid_to"] for i in mb.parse_katalozi(html, PAGE, TODAY)] == ["2026-12-18"]


def _http(handler):
    return HttpClient("ua", delay_seconds=0, retries=0, transport=httpx.MockTransport(handler), sleep=lambda s: None)


def test_fetch_and_save_writes_file(tmp_path):
    out = tmp_path / "m.json"
    with _http(lambda r: httpx.Response(200, text=HTML)) as http:
        assert mb.fetch_and_save(http, PAGE, out, TODAY) == 2
    data = json.loads(out.read_text(encoding="utf-8"))
    assert data["source"] == "katalozi.bg" and data["source_url"] == PAGE and len(data["items"]) == 2
    assert data["updated_at"].endswith("+00:00")


def test_403_keeps_old_file(tmp_path, caplog):
    out = tmp_path / "m.json"
    out.write_text('{"old": true}', encoding="utf-8")
    with _http(lambda r: httpx.Response(403)) as http, caplog.at_level("WARNING"):
        assert mb.fetch_and_save(http, PAGE, out, TODAY) == 0
    assert out.read_text(encoding="utf-8") == '{"old": true}' and "403" in caplog.text


def test_zero_items_keeps_old_file(tmp_path):
    out = tmp_path / "m.json"
    out.write_text('{"old": true}', encoding="utf-8")
    with _http(lambda r: httpx.Response(200, text="<html>nothing</html>")) as http:
        assert mb.fetch_and_save(http, PAGE, out, TODAY) == 0
    assert out.read_text(encoding="utf-8") == '{"old": true}'


def test_server_error_keeps_old_file(tmp_path):
    out = tmp_path / "m.json"
    with _http(lambda r: httpx.Response(500)) as http:
        assert mb.fetch_and_save(http, PAGE, out, TODAY) == 0
    assert not out.exists()


# ---- refresh trigger ---------------------------------------------------------------------

def _patch_http(monkeypatch, calls):
    def handler(request):
        calls.append(str(request.url))
        return httpx.Response(200, text=HTML)

    real = mb.HttpClient
    monkeypatch.setattr(
        mb, "HttpClient", lambda ua, *a, **kw: real(ua, delay_seconds=0, retries=0, transport=httpx.MockTransport(handler))
    )


def test_refresh_only_when_stale(settings, monkeypatch):
    calls: list[str] = []
    _patch_http(monkeypatch, calls)
    path = settings.metro_brochures_path
    # the fixture date is real "today": use a today-independent HTML via a far-future-proof check on the call count only
    monkeypatch.setattr(mb, "parse_katalozi", lambda *a, **kw: [{"kind": "hrani", "url": UP + "metro-hrani-17.12-31.12.pdf",
                                                                   "valid_from": "2026-12-17", "valid_to": "2026-12-31"}])
    assert mb.refresh(settings) == 1 and len(calls) == 1          # missing file -> fetch
    assert mb.refresh(settings) is None and len(calls) == 1       # fresh -> skip
    old = time.time() - 13 * 3600
    marker = path.with_name("metro_brochures.attempt")
    os.utime(marker, (old, old))
    assert mb.refresh(settings) == 1 and len(calls) == 2          # last attempt older than 12 h -> fetch
    assert mb.refresh(settings, force=True) == 1 and len(calls) == 3
    off = dataclasses.replace(settings, metro_enabled=False)
    assert mb.refresh(off, force=True) is None and len(calls) == 3


def _patch_failing_http(monkeypatch, calls, exc=None):
    def handler(request):
        calls.append(str(request.url))
        if exc is not None:
            raise exc
        return httpx.Response(403)

    real = mb.HttpClient
    monkeypatch.setattr(
        mb, "HttpClient", lambda ua, *a, **kw: real(ua, delay_seconds=0, retries=0, transport=httpx.MockTransport(handler))
    )


@pytest.mark.parametrize("exc", [None, httpx.ConnectError("down")])
def test_failed_attempt_counts_for_rate_limit(settings, monkeypatch, exc):
    calls: list[str] = []
    _patch_failing_http(monkeypatch, calls, exc)
    settings.metro_brochures_path.parent.mkdir(parents=True, exist_ok=True)
    settings.metro_brochures_path.write_text('{"items": []}', encoding="utf-8")  # existing file, failed fetch
    assert mb.refresh(settings, force=True) == 0 and len(calls) == 1
    assert mb.refresh(settings) is None and len(calls) == 1      # attempt marker blocks the auto refresh
    assert not settings.metro_brochures_path.with_name("metro_brochures.lock").exists()


def test_fresh_lock_skips_without_request(settings, monkeypatch):
    calls: list[str] = []
    _patch_http(monkeypatch, calls)
    settings.metro_brochures_path.parent.mkdir(parents=True, exist_ok=True)
    lock = settings.metro_brochures_path.with_name("metro_brochures.lock")
    lock.write_text("1", encoding="utf-8")
    assert mb.refresh(settings) is None and mb.refresh(settings, force=True) is None
    assert calls == [] and lock.exists()


def test_stale_lock_is_replaced(settings, monkeypatch):
    calls: list[str] = []
    _patch_http(monkeypatch, calls)
    monkeypatch.setattr(mb, "parse_katalozi", lambda *a, **kw: [{"kind": "hrani", "url": UP + "metro-hrani-17.12-31.12.pdf",
                                                                   "valid_from": "2026-12-17", "valid_to": "2026-12-31"}])
    settings.metro_brochures_path.parent.mkdir(parents=True, exist_ok=True)
    lock = settings.metro_brochures_path.with_name("metro_brochures.lock")
    lock.write_text("1", encoding="utf-8")
    old = time.time() - 11 * 60
    os.utime(lock, (old, old))
    assert mb.refresh(settings) == 1 and len(calls) == 1
    assert not lock.exists()


def test_missing_json_retries_after_an_hour_not_twelve(settings, monkeypatch):
    calls: list[str] = []
    _patch_failing_http(monkeypatch, calls)
    assert mb.refresh(settings) == 0 and len(calls) == 1          # first failed attempt
    marker = settings.metro_brochures_path.with_name("metro_brochures.attempt")
    recent = time.time() - 1800
    os.utime(marker, (recent, recent))
    assert mb.refresh(settings) is None and len(calls) == 1       # 30 min ago -> wait
    old = time.time() - 2 * 3600
    os.utime(marker, (old, old))
    assert mb.refresh(settings) == 0 and len(calls) == 2          # 2 h ago, still no JSON -> retry


def test_collect_cli_refresh_failure_keeps_exit_code(monkeypatch):
    seen = []
    monkeypatch.setattr(cli, "collect", lambda settings, **kw: 1)
    monkeypatch.setattr(cli.config, "load", lambda path=None: type("S", (), {"log_level": "INFO"})())

    def boom(settings, **kw):
        seen.append(1)
        raise RuntimeError("boom")

    monkeypatch.setattr(cli.metro_brochures, "refresh", boom)
    assert cli.main(["collect"]) == 1 and seen == [1]


def test_collect_cli_calls_refresh_once(monkeypatch):
    seen = []
    monkeypatch.setattr(cli, "collect", lambda settings, **kw: 0)
    monkeypatch.setattr(cli.config, "load", lambda path=None: type("S", (), {"log_level": "INFO"})())
    monkeypatch.setattr(cli.metro_brochures, "refresh", lambda settings, **kw: seen.append(kw) or None)
    assert cli.main(["collect"]) == 0 and seen == [{}]


def test_brochures_command(settings, monkeypatch, capsys):
    monkeypatch.setattr(cli.config, "load", lambda path=None: dataclasses.replace(settings))
    monkeypatch.setattr(cli.metro_brochures, "refresh", lambda s, force=False: 3 if force else None)
    assert cli.main(["brochures"]) == 0
    assert "3 item(s)" in capsys.readouterr().out


# ---- API ---------------------------------------------------------------------------------

NOW = datetime(2026, 12, 18, 12, 0, tzinfo=timezone.utc)


def _api(settings):
    return TestClient(create_app(settings, now_fn=lambda: NOW))


def _write(settings, items):
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    settings.metro_brochures_path.write_text(
        json.dumps({"source": "katalozi.bg", "source_url": PAGE, "updated_at": "x", "items": items}), encoding="utf-8"
    )


def test_api_missing_file_is_empty(settings):
    body = _api(settings).get("/api/v1/config").json()
    assert body["extra_brochures"] == {}


def test_api_broken_file_is_empty(settings):
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    settings.metro_brochures_path.write_text("{not json", encoding="utf-8")
    r = _api(settings).get("/api/v1/config")
    assert r.status_code == 200 and r.json()["extra_brochures"] == {}


def test_api_filters_expired_and_untrusted(settings):
    good = {"kind": "hrani", "url": UP + "metro-hrani-17.12-31.12.pdf", "valid_from": "2026-12-17", "valid_to": "2026-12-31"}
    _write(settings, [
        good,
        {**good, "url": UP + "metro-old-01.11-30.11.pdf", "valid_to": "2026-11-30"},
        {**good, "url": "https://evil.example/wp-content/uploads/metro-hrani-17.12-31.12.pdf"},
        {**good, "url": "javascript:alert(1)"},
        {**good, "valid_to": "garbage"},
    ])
    body = _api(settings).get("/api/v1/config").json()
    assert body["extra_brochures"] == {"metro": {"source": "katalozi.bg", "source_url": PAGE, "items": [good]}}


def test_api_cache_follows_mtime(settings):
    good = {"kind": "hrani", "url": UP + "metro-hrani-17.12-31.12.pdf", "valid_from": "2026-12-17", "valid_to": "2026-12-31"}
    _write(settings, [good])
    client = _api(settings)
    assert len(client.get("/api/v1/config").json()["extra_brochures"]["metro"]["items"]) == 1
    _write(settings, [good, {**good, "kind": "koledni", "url": UP + "metro-koledni-17.12-31.12.pdf"}])
    st = settings.metro_brochures_path.stat()
    os.utime(settings.metro_brochures_path, (st.st_atime, st.st_mtime + 5))
    assert len(client.get("/api/v1/config").json()["extra_brochures"]["metro"]["items"]) == 2


def test_config_defaults_without_section(tmp_path):
    from bg_promos import config

    ini = tmp_path / "config.ini"
    ini.write_text("[general]\ndata_dir = d\n[http]\n[schedule]\n[completeness]\n", encoding="utf-8")
    s = config.load(ini)
    assert s.metro_enabled is True and s.metro_refresh_hours == 12
    assert s.metro_url == "https://katalozi.bg/supermarketi/metro/"
    assert s.metro_brochures_path == s.data_dir / "metro_brochures.json"
    ini.write_text(ini.read_text() + "[metro_brochures]\nenabled = false\nrefresh_hours = 6\n", encoding="utf-8")
    s = config.load(ini)
    assert s.metro_enabled is False and s.metro_refresh_hours == 6
