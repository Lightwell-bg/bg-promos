"""METRO brochure list (no prices).

metro.bg blocks bots (403) and we never bypass that. The owner decided (2026-12-18) to show only the
list of currently valid METRO brochure PDFs, taken from the aggregator katalozi.bg (robots.txt allows it).
METRO is NOT a chain: no offers, no cart, no completeness guard.
"""

from __future__ import annotations

import json
import logging
import os
import re
import time
from datetime import date, datetime, timedelta, timezone
from html.parser import HTMLParser
from pathlib import Path
from typing import Any
from urllib.parse import urljoin, urlsplit

import httpx

from ..export import write_json_atomic
from ..http import HttpBlockedError, HttpClient

log = logging.getLogger(__name__)

SOURCE_NAME = "katalozi.bg"
ALLOWED_HOST = "katalozi.bg"
ALLOWED_PATH_PREFIX = "/wp-content/uploads/"
_FILE_RE = re.compile(r"^metro-([a-z0-9-]+?)-(\d{1,2})\.(\d{1,2})-(\d{1,2})\.(\d{1,2})\.pdf$", re.IGNORECASE)
_UPCOMING_DAYS = 14
_ATTEMPT_NAME = "metro_brochures.attempt"
_LOCK_NAME = "metro_brochures.lock"
_LOCK_STALE_SECONDS = 600
_RETRY_NO_FILE_SECONDS = 3600


class _AnchorParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.hrefs: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag == "a":
            for key, value in attrs:
                if key == "href" and value:
                    self.hrefs.append(value.strip())


def clean_pdf_url(url: str) -> tuple[str, str] | None:
    """Validate an untrusted URL; return (url without query/fragment, lowercase filename) or None."""
    try:
        parts = urlsplit(url)
        port = parts.port  # may raise ValueError for e.g. ":bad"
        hostname = parts.hostname
    except ValueError:
        return None
    if parts.scheme != "https" or hostname != ALLOWED_HOST or port not in (None, 443):
        return None
    if parts.username or parts.password:
        return None
    if not parts.path.startswith(ALLOWED_PATH_PREFIX) or ".." in parts.path.split("/"):
        return None
    filename = parts.path.rsplit("/", 1)[-1]
    if not _FILE_RE.match(filename):
        return None
    return f"https://{ALLOWED_HOST}{parts.path}", filename


def _infer_range(fd: int, fm: int, td: int, tm: int, today: date) -> tuple[date, date] | None:
    """The filename has no year: pick the candidate range closest to ``today`` (ties -> the earlier one)."""
    crosses = (tm, td) < (fm, fd)  # the range crosses New Year
    best: tuple[int, date, date] | None = None
    for year in (today.year - 1, today.year, today.year + 1):
        try:
            valid_from = date(year, fm, fd)
            valid_to = date(year + 1 if crosses else year, tm, td)
        except ValueError:
            continue
        if valid_from <= today <= valid_to:
            dist = 0
        elif today < valid_from:
            dist = (valid_from - today).days
        else:
            dist = (today - valid_to).days
        if best is None or (dist, valid_from) < (best[0], best[1]):
            best = (dist, valid_from, valid_to)
    return (best[1], best[2]) if best else None


def _is_current(valid_from: date, valid_to: date, today: date) -> bool:
    """Not yet expired and not published more than ``_UPCOMING_DAYS`` ahead."""
    return valid_to >= today and valid_from <= today + timedelta(days=_UPCOMING_DAYS)


def _item_current(item: dict[str, Any], today: date) -> bool:
    try:
        return _is_current(date.fromisoformat(item["valid_from"]), date.fromisoformat(item["valid_to"]), today)
    except (KeyError, ValueError):
        return False


def is_valid_item_url(url: object) -> bool:
    return isinstance(url, str) and clean_pdf_url(url) is not None


def parse_katalozi(html: str, page_url: str, today: date) -> list[dict[str, str]]:
    """Extract current METRO brochure PDFs from the katalozi.bg page."""
    parser = _AnchorParser()
    try:
        parser.feed(html)
    except Exception:  # broken markup must not crash the refresh
        log.warning("katalozi.bg page could not be fully parsed")
    items: dict[str, dict[str, str]] = {}
    for href in parser.hrefs:
        try:
            absolute = urljoin(page_url, href)
        except ValueError:
            continue
        cleaned = clean_pdf_url(absolute)
        if cleaned is None:
            continue
        url, filename = cleaned
        if url in items:
            continue
        m = _FILE_RE.match(filename)
        assert m is not None
        kind = m.group(1).lower()
        rng = _infer_range(int(m.group(2)), int(m.group(3)), int(m.group(4)), int(m.group(5)), today)
        if rng is None or not _is_current(rng[0], rng[1], today):
            continue
        items[url] = {"kind": kind, "url": url, "valid_from": rng[0].isoformat(), "valid_to": rng[1].isoformat()}
    ordered = sorted(items.values(), key=lambda i: i["kind"])
    ordered.sort(key=lambda i: i["valid_from"], reverse=True)
    return ordered


def fetch_and_save(http: HttpClient, url: str, out_path: Path, today: date) -> int:
    """One GET of the aggregator page; rewrite the file only when at least one item was found."""
    try:
        resp = http.get(url)
    except HttpBlockedError:
        log.warning("METRO brochures: %s answered 403, keeping the old file", url)
        return 0
    except httpx.HTTPError as exc:
        log.warning("METRO brochures: cannot fetch %s (%s), keeping the old file", url, type(exc).__name__)
        return 0
    items = parse_katalozi(resp.text, str(resp.url) if resp.url else url, today)
    if not items:
        log.warning("METRO brochures: no current brochures found on %s, keeping the old file", url)
        return 0
    payload: dict[str, Any] = {
        "source": SOURCE_NAME,
        "source_url": url,
        "updated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "items": items,
    }
    write_json_atomic(out_path, payload)
    log.info("METRO brochures: saved %d item(s) to %s", len(items), out_path)
    return len(items)


def is_due(path: Path, marker: Path, refresh_hours: float, now_ts: float | None = None) -> bool:
    """Auto refresh is due when the last ATTEMPT (marker mtime) is older than refresh_hours.

    A missing marker is due. Without a saved JSON the wait is at most one hour, so a failed first fetch
    is retried soon but never more than once an hour.
    """
    try:
        age = (time.time() if now_ts is None else now_ts) - marker.stat().st_mtime
    except OSError:
        return True
    limit = refresh_hours * 3600 if path.exists() else min(refresh_hours * 3600, _RETRY_NO_FILE_SECONDS)
    return age >= limit


def _claim_lock(lock: Path) -> bool:
    """Atomically create the lock file; a lock older than 10 minutes is considered dead and replaced once."""
    for attempt in range(2):
        try:
            fd = os.open(str(lock), os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        except FileExistsError:
            try:
                age = time.time() - lock.stat().st_mtime
            except OSError:
                continue  # vanished meanwhile: retry the claim
            if age < _LOCK_STALE_SECONDS or attempt == 1:
                return False
            try:
                lock.unlink()
            except OSError:
                return False
            continue
        try:
            os.write(fd, str(os.getpid()).encode("ascii"))
        finally:
            os.close(fd)
        return True
    return False


def _write_marker(marker: Path) -> None:
    tmp = marker.with_name(marker.name + ".tmp")
    tmp.write_text(datetime.now(timezone.utc).isoformat(timespec="seconds"), encoding="utf-8")
    os.replace(tmp, marker)


def refresh(settings: Any, force: bool = False, http: HttpClient | None = None) -> int | None:
    """Refresh the file when enabled and (forced or the last attempt is older than refresh_hours).

    The rate limit counts attempts (marker file written before the request), and a lock file keeps
    concurrent processes from fetching twice. Returns the item count, or None when nothing was
    attempted. Never raises.
    """
    try:
        if not settings.metro_enabled:
            return None
        path = settings.metro_brochures_path
        marker = path.with_name(_ATTEMPT_NAME)
        lock = path.with_name(_LOCK_NAME)
        hours = settings.metro_refresh_hours
        if not force and not is_due(path, marker, hours):
            return None
        path.parent.mkdir(parents=True, exist_ok=True)
        if not _claim_lock(lock):
            log.info("METRO brochures: another run is fetching, skipping")
            return None
        try:
            if not force and not is_due(path, marker, hours):  # re-check under the lock
                return None
            _write_marker(marker)  # before the request: failed attempts count too
            own = http is None
            client = http or HttpClient(
                settings.user_agent, settings.timeout, settings.delay_seconds, settings.retries, settings.backoff_seconds
            )
            try:
                today = datetime.now(settings.tz).date()
                return fetch_and_save(client, settings.metro_url, path, today)
            finally:
                if own:
                    client.close()
        finally:
            try:
                lock.unlink()
            except OSError:
                pass
    except Exception:
        log.exception("METRO brochures refresh failed")
        return None


class BrochureFileCache:
    """Parsed brochure file cached by mtime; expiry is applied per request."""

    def __init__(self, path: Path) -> None:
        self.path = path
        self._mtime: float | None = None
        self._data: dict[str, Any] = {}

    def get(self, today: date) -> dict[str, Any]:
        try:
            mtime = self.path.stat().st_mtime
        except OSError:
            self._mtime, self._data = None, {}
            return {}
        if mtime != self._mtime:
            self._data = _read_validated(self.path)
            self._mtime = mtime
        items = [i for i in self._data.get("items", []) if _item_current(i, today)]
        if not items:
            return {}
        return {**self._data, "items": items}


def load_for_api(path: Path, today: date) -> dict[str, Any]:
    """Read the saved file for the API: drop expired/too-early/untrusted items. Broken or missing file -> {}."""
    data = _read_validated(path)
    items = [i for i in data.get("items", []) if _item_current(i, today)]
    return {**data, "items": items} if items else {}


def _read_validated(path: Path) -> dict[str, Any]:
    """Parse the file and re-validate every item (URL rule, dates); {} when broken."""
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        raw_items = data["items"]
        if not isinstance(raw_items, list):
            return {}
        items = []
        for it in raw_items:
            if not isinstance(it, dict) or not is_valid_item_url(it.get("url")):
                continue
            try:
                date.fromisoformat(str(it["valid_to"]))
                date.fromisoformat(str(it["valid_from"]))
            except (KeyError, ValueError):
                continue
            items.append({
                "kind": str(it.get("kind", "")),
                "url": clean_pdf_url(it["url"])[0],  # type: ignore[index]
                "valid_from": str(it["valid_from"]),
                "valid_to": str(it["valid_to"]),
            })
        return {"source": str(data.get("source", SOURCE_NAME)), "source_url": str(data.get("source_url", "")), "items": items}
    except Exception:
        log.warning("METRO brochures file unreadable: %s", path)
        return {}
