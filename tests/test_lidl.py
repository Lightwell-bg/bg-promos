from __future__ import annotations

import json
from datetime import date

import httpx
import pytest

from bg_promos.http import HttpClient
from bg_promos.sources.base import RawDocument, SourceFormatError
from bg_promos.sources.lidl import LidlSource

from conftest import fixture_bytes, fixture_doc

TODAY = date(2026, 10, 17)


def by_id(offers):
    return {o.source_key: o for o in offers}


def kinds(offer):
    return {(p.kind, p.program): p for p in offer.prices}


@pytest.fixture
def source():
    return LidlSource()


@pytest.fixture
def offers(source):
    return source.parse([fixture_doc("lidl_page.json")], today=TODAY)


def test_only_promotional_items_kept(offers):
    raw = json.loads(fixture_bytes("lidl_page.json"))
    all_ids = [i["gridbox"]["data"]["productId"] for i in raw["items"]]
    assert len(all_ids) == 8
    assert len(offers) == 6  # 2 plain items dropped
    plain = [str(i["gridbox"]["data"]["productId"]) for i in raw["items"]
             if not i["gridbox"]["data"]["lidlPlus"] and not i["gridbox"]["data"]["price"].get("oldPrice")]
    assert len(plain) == 2
    assert not set(plain) & {o.source_key for o in offers}


def test_discounted_item_mapping(offers):
    o = by_id(offers)["10064410"]
    assert o.chain == "lidl"
    assert o.product_ref == "10064410"
    assert o.brand == "MILKA"
    assert o.name.startswith("MILKA ")
    assert o.category == "Светове на нуждата/Храна и близки до нея храни/Хляб и тестени изделия/Сладки закуски"
    assert o.unit_text.startswith("56 g/")
    assert o.image_url.startswith("https://")
    assert o.product_url == "https://www.lidl.bg/p/milka-donat/p10064410"
    assert o.description is None
    assert (o.valid_from, o.valid_to) == (date(2026, 10, 12), date(2026, 11, 8))
    k = kinds(o)
    assert k[("regular", None)].price_cents == 92
    assert (k[("promo", None)].price_cents, k[("promo", None)].discount_pct) == (78, 15)
    assert o.raw["productId"] == 10064410 and "storeEndDate" in o.raw


def test_description_is_plain_text(offers):
    o = by_id(offers)["10064409"]
    assert o.description and "<" not in o.description and "  " not in o.description


def test_dates_converted_to_sofia(offers):
    # storeStartDate 1791752400 = 2026-10-11T21:00Z = 2026-10-12 00:00 Sofia
    o = by_id(offers)["10064390"]
    assert o.valid_from == date(2026, 10, 12)
    assert o.valid_to == date(2026, 10, 18)


def test_lidl_plus_only_item(offers):
    o = by_id(offers)["10064390"]
    k = kinds(o)
    assert ("promo", None) not in k
    assert k[("regular", None)].price_cents == 102
    lp = k[("loyalty", "lidl_plus")]
    assert (lp.price_cents, lp.discount_pct) == (51, 50)
    assert o.unit_text.startswith("100 g/")


def test_no_regular_equal_to_promo(offers):
    for o in offers:
        reg = o.price("regular")
        promo = o.price("promo")
        if reg and promo:
            assert reg.price_cents > promo.price_cents


def test_expired_items_dropped(source):
    assert len(source.parse([fixture_doc("lidl_page.json")], today=date(2026, 10, 19))) == 3


def test_dedupe(source):
    doc = fixture_doc("lidl_page.json")
    assert len(source.parse([doc, doc], today=TODAY)) == 6


def test_format_errors(source):
    with pytest.raises(SourceFormatError):
        source.parse([RawDocument("p", "u", b'{"unexpected": 1}')])
    with pytest.raises(SourceFormatError):
        source.parse([RawDocument("p", "u", b"<html>not json</html>")])
    with pytest.raises(SourceFormatError):
        source.parse([RawDocument("p", "u", b'{"items": [1, 2], "numFound": 2}')])


def test_member_price_inside_price_object(source):
    page = {
        "numFound": 1,
        "items": [{"gridbox": {"data": {
            "productId": 5, "fullTitle": "X", "storeEndDate": 1792357199,
            "price": {"price": 1.0, "lidlPlus": [{"price": {"price": 0.8, "oldPrice": 1.0,
                                                           "discount": {"discountText": "20% по-ниско"}}}]},
        }}}],
    }
    [o] = source.parse([RawDocument("p", "u", json.dumps(page).encode())], today=TODAY)
    k = kinds(o)
    assert k[("regular", None)].price_cents == 100
    assert k[("loyalty", "lidl_plus")].price_cents == 80


def test_category_falls_back_to_coarse_value(source):
    def page(keyfacts):
        return {"numFound": 1, "items": [{"gridbox": {"data": {
            "productId": 6, "fullTitle": "X", "category": "Хранителни", "keyfacts": keyfacts,
            "storeEndDate": 1792357199, "price": {"price": 0.8, "oldPrice": 1.0},
        }}}]}

    [o] = source.parse([RawDocument("p", "u", json.dumps(page({}), ensure_ascii=False).encode())], today=TODAY)
    assert o.category == "Хранителни"
    [o] = source.parse(
        [RawDocument("p", "u", json.dumps(page({"wonCategoryPrimary": "A/B"}), ensure_ascii=False).encode())],
        today=TODAY,
    )
    assert o.category == "A/B"


def test_pagination():
    raw = json.loads(fixture_bytes("lidl_page.json"))
    items = raw["items"]
    seen_offsets = []

    def handler(request: httpx.Request) -> httpx.Response:
        q = request.url.params
        assert q["assortment"] == "BG" and q["locale"] == "bg_BG" and q["version"] == "v2.0.0"
        assert q["fetchsize"] == "4"
        offset = int(q["offset"])
        seen_offsets.append(offset)
        page = dict(raw, offset=offset, items=items[offset:offset + 4], numFound=8)
        return httpx.Response(200, json=page)

    source = LidlSource(page_size=4, max_pages=10, campaign_pages=False)
    with HttpClient("ua", delay_seconds=0, transport=httpx.MockTransport(handler), sleep=lambda s: None) as http:
        docs = source.fetch(http)
    assert seen_offsets == [0, 4]
    assert [d.name for d in docs] == ["page-0000", "page-0001"]
    assert len(source.parse(docs, today=TODAY)) == 6


def test_max_pages_reached_before_numfound_is_format_error():
    raw = json.loads(fixture_bytes("lidl_page.json"))
    calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(1)
        return httpx.Response(200, json=dict(raw, numFound=1000, items=raw["items"][:2]))

    source = LidlSource(page_size=2, max_pages=3)
    with HttpClient("ua", delay_seconds=0, transport=httpx.MockTransport(handler), sleep=lambda s: None) as http:
        with pytest.raises(SourceFormatError, match="truncated"):
            source.fetch(http)
    assert len(calls) == 3


def test_empty_page_before_numfound_is_format_error():
    raw = json.loads(fixture_bytes("lidl_page.json"))

    def handler(request: httpx.Request) -> httpx.Response:
        items = raw["items"][:2] if request.url.params["offset"] == "0" else []
        return httpx.Response(200, json=dict(raw, numFound=10, items=items))

    source = LidlSource(page_size=2, max_pages=10)
    with HttpClient("ua", delay_seconds=0, transport=httpx.MockTransport(handler), sleep=lambda s: None) as http:
        with pytest.raises(SourceFormatError, match="truncated"):
            source.fetch(http)


# ---- campaign pages (weekly promos are no longer in the search index) ----

CAMPAIGN_TODAY = date(2026, 12, 9)
CAMPAIGN_LINKS = [
    "https://www.lidl.bg/c/aktsiya/a10107965",
    "https://www.lidl.bg/c/deluxe/a10104733",
    "https://www.lidl.bg/c/lidl-plus-promotsii/a10039565",
    "https://www.lidl.bg/c/store/plodove-i-zelenchutsi/a10074998",
    "https://www.lidl.bg/c/top-marki-na-top-tseni/a10107966",
]


def campaign_doc(name="campaign-a10107965", content=None):
    return RawDocument(name, "https://www.lidl.bg/c/aktsiya/a10107965", content or fixture_bytes("lidl_campaign.html"))


def test_extract_campaign_links():
    from bg_promos.sources.lidl import extract_campaign_links

    # keeps multi-segment a-pages, dedupes (query/fragment/trailing slash), drops assets, s-pages, foreign hosts
    assert extract_campaign_links(fixture_bytes("lidl_home.html").decode("utf-8")) == CAMPAIGN_LINKS


def test_campaign_page_offers(source):
    offers = source.parse([campaign_doc()], today=CAMPAIGN_TODAY)
    ids = {o.source_key for o in offers}
    assert ids == {"11467967", "11208576", "11588819"}  # 11588819 only has the «Акция» label
    discounted = by_id(offers)["11467967"]
    assert {p.kind for p in discounted.prices} >= {"regular", "promo"}
    assert by_id(offers)["11208576"].price("loyalty") is not None


def _campaign_item(product_id):
    from bs4 import BeautifulSoup

    html = fixture_bytes("lidl_campaign.html").decode("utf-8")
    for el in BeautifulSoup(html, "html.parser").find_all(attrs={"data-grid-data": True}):
        g = json.loads(el["data-grid-data"])
        if str(g["productId"]) == product_id:
            return g
    raise AssertionError(product_id)


def _parse_one(source, g):
    page = {"numFound": 1, "items": [{"gridbox": {"data": g}}]}
    return source.parse([RawDocument("page-0000", "u", json.dumps(page).encode())], today=CAMPAIGN_TODAY)


def _with_label(g, text, show_discount=False):
    g = json.loads(json.dumps(g))
    for region in g["regionsPrices"].values():
        d = region["currentPrice"]["discount"]
        d["discountText"] = text
        d["showDiscount"] = show_discount
    g["price"].pop("discount", None)
    return g


def test_akcia_label_without_old_price_is_promo_only(source):
    g = _campaign_item("11588819")
    [o] = _parse_one(source, g)
    assert [(p.kind, p.discount_pct) for p in o.prices] == [("promo", None)]
    assert o.price("promo").price_cents == 511
    assert o.price("regular") is None
    assert (o.valid_from, o.valid_to) == (date(2026, 12, 7), date(2026, 12, 13))


def test_akcia_label_only_in_region_with_price_fallback(source):
    g = _campaign_item("11588819")
    g["price"].pop("price")
    [o] = _parse_one(source, g)
    assert o.price("promo").price_cents == 511


def test_akcia_label_without_any_price_is_dropped(source):
    g = _campaign_item("11588819")
    g["price"].pop("price")
    for region in g["regionsPrices"].values():
        region["currentPrice"].pop("price", None)
    assert _parse_one(source, g) == []


def test_unlabelled_and_percent_claim_items_stay_excluded(source):
    g = _campaign_item("11588819")
    assert _parse_one(source, _with_label(g, "")) == []
    assert _parse_one(source, _with_label(g, "20% по-евтино", show_discount=False)) == []
    assert _parse_one(source, _with_label(g, "2+1 безплатно")) == []


def _search_page_with(g, title):
    g = dict(g, fullTitle=title)
    return RawDocument("page-0000", "u", json.dumps({"numFound": 1, "items": [{"gridbox": {"data": g}}]}).encode())


def test_search_wins_over_campaign_for_same_product(source):
    from bs4 import BeautifulSoup

    html = fixture_bytes("lidl_campaign.html").decode("utf-8")
    g = json.loads(BeautifulSoup(html, "html.parser").find(attrs={"data-grid-data": True})["data-grid-data"])
    search = _search_page_with(g, "FROM SEARCH")
    offers = source.parse([campaign_doc(), search], today=CAMPAIGN_TODAY)  # campaign listed first on purpose
    assert len(offers) == 3
    assert by_id(offers)[str(g["productId"])].name == "FROM SEARCH"


def test_invalid_campaign_json_item_skipped(source):
    html = fixture_bytes("lidl_campaign.html").decode("utf-8")
    html = html.replace("</body>", '<div data-grid-data="{not json"></div><div data-grid-data="[1,2]"></div></body>')
    offers = source.parse([campaign_doc(content=html.encode("utf-8"))], today=CAMPAIGN_TODAY)
    assert len(offers) == 3


def test_campaign_page_without_grid_items_is_fine(source):
    assert source.parse([campaign_doc(content=b"<html><body>nothing</body></html>")], today=CAMPAIGN_TODAY) == []


def _fetch_all(handler, **kwargs):
    source = LidlSource(page_size=60, max_pages=5, **kwargs)
    with HttpClient("ua", delay_seconds=0, transport=httpx.MockTransport(handler), sleep=lambda s: None) as http:
        return source.fetch(http)


def _handler(home, campaign_status=lambda path: 200, requested=None):
    raw = json.loads(fixture_bytes("lidl_page.json"))

    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if requested is not None:
            requested.append(path)
        if path == "/q/api/search":
            return httpx.Response(200, json=dict(raw, numFound=len(raw["items"])))
        if path == "/":
            return home() if callable(home) else httpx.Response(200, text=home)
        status = campaign_status(path)
        if status != 200:
            return httpx.Response(status)
        return httpx.Response(200, content=fixture_bytes("lidl_campaign.html"), headers={"content-type": "text/html"})

    return handler


def test_fetch_collects_campaign_pages():
    docs = _fetch_all(_handler(fixture_bytes("lidl_home.html").decode("utf-8")))
    names = [d.name for d in docs]
    assert names[0] == "page-0000"
    assert names[1:] == [
        "campaign-a10107965", "campaign-a10104733", "campaign-a10039565", "campaign-a10074998", "campaign-a10107966",
    ]
    assert not any(d.url.rstrip("/") == "https://www.lidl.bg" for d in docs)  # homepage is not stored


def test_fetch_campaign_cap_exceeded_is_format_error():
    with pytest.raises(SourceFormatError, match="exceed max_campaign_pages=2"):
        _fetch_all(_handler(fixture_bytes("lidl_home.html").decode("utf-8")), max_campaign_pages=2)
    # exactly at the cap is fine
    docs = _fetch_all(_handler(fixture_bytes("lidl_home.html").decode("utf-8")), max_campaign_pages=5)
    assert len([d for d in docs if d.name.startswith("campaign-")]) == 5


def test_campaign_page_with_only_invalid_items_is_format_error(source):
    html = '<html><body><div data-grid-data="{not json"></div><div data-grid-data="[1]"></div></body></html>'
    with pytest.raises(SourceFormatError, match="no valid data-grid-data"):
        source.parse([campaign_doc(content=html.encode("utf-8"))], today=CAMPAIGN_TODAY)


def test_fetch_campaign_pages_disabled():
    requested = []
    docs = _fetch_all(_handler("", requested=requested), campaign_pages=False)
    assert [d.name for d in docs] == ["page-0000"] and "/" not in requested


def test_campaign_404_skipped():
    docs = _fetch_all(
        _handler(fixture_bytes("lidl_home.html").decode("utf-8"), lambda p: 404 if p.endswith("a10107965") else 200)
    )
    assert "campaign-a10107965" not in [d.name for d in docs]
    assert len(docs) == 5  # search page + 4 campaign pages


def test_campaign_server_error_propagates():
    with pytest.raises(httpx.HTTPStatusError):
        _fetch_all(_handler(fixture_bytes("lidl_home.html").decode("utf-8"), lambda p: 500))


def test_homepage_without_links_or_404_falls_back_to_search_only(caplog):
    docs = _fetch_all(_handler("<html><body><a href='/c/broshura/s10020060'>x</a></body></html>"))
    assert [d.name for d in docs] == ["page-0000"]
    assert "no campaign page links" in caplog.text
    docs = _fetch_all(_handler(lambda: httpx.Response(404)))
    assert [d.name for d in docs] == ["page-0000"]
    assert len(LidlSource().parse(docs, today=TODAY)) == 6
