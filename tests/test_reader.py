import json
import threading
import urllib.error
import urllib.request
from pathlib import Path
from types import SimpleNamespace

import pytest
from test_fields import TD1, TD3, TUR

from mrz_live import MrzError, Reader, read, reader
from mrz_live.server import make_server

DATA = Path(__file__).parent / "data"


def reading(lines, passed=4, total=4, edits=0, bad_dates=0):
    return SimpleNamespace(lines=lines, passed=passed, total=total, edits=edits, bad_dates=bad_dates)


@pytest.mark.parametrize("live", [False, True])
@pytest.mark.parametrize("name, lines", [("td1", TD1), ("td3", TD3)])
def test_reads_photo(name, lines, live):
    r = read(DATA / f"specimen-{name}.jpg", live)
    assert (r["lines"], r["valid"], r["document_number"] != "") == (lines, True, True)
    assert "surname" not in r["uncertain"]


def test_accept():
    assert reader.accept(reading(TUR))["surname"] == "KONUK"
    assert reader.accept(reading(TD3, 5, 5, 1))["surname"] == "ERIKSSON"
    assert reader.accept(reading(TUR, passed=3)) is None                       # a check digit fails
    assert reader.accept(reading(TUR, edits=2)) is None                        # too much repair
    assert reader.accept(reading(TUR, bad_dates=1)) is None
    assert reader.accept(reading(TUR, 0, 0)) is None                           # nothing was checked
    for wrong in ("10000000147", "1000000O146", "<<<<<<<<<<<"):                # Turkish ID number wrong, misread, missing
        assert reader.accept(reading([TUR[0].replace("10000000146", wrong)] + TUR[1:])) is None


def test_uncertain_fields():
    raw = [(x, [1.0] * 30) for x in TUR]
    assert reader.uncertain_fields("TD1", TUR, raw) == []
    raw[2] = (TUR[2], [1.0, 0.7] + [1.0] * 28)
    assert reader.uncertain_fields("TD1", TUR, raw) == ["surname"]
    raw[2] = ("KONUK<<DENENE" + TUR[2][13:], [1.0] * 30)                       # a repaired letter
    assert reader.uncertain_fields("TD1", TUR, raw) == ["given_names"]
    raw[2] = raw[0]
    raw[1] = (TUR[1], [1.0] * 7 + [0.5] + [1.0] * 22)
    assert "sex" in reader.uncertain_fields("TD1", TUR, raw)
    raw[0] = (TUR[0], [1.0] * 3 + [0.6] + [1.0] * 26)
    assert "issuer" in reader.uncertain_fields("TD1", TUR, raw)


def test_cut_off_text():
    line = lambda x0, x1: [(x0, 10), (x1, 10), (x1, 40), (x0, 40)]  # noqa: E731
    assert not reader._cut_off([line(-5, 905)], 900)
    assert reader._cut_off([line(-20, 800)], 900) and reader._cut_off([line(5, 915)], 900)


def test_bad_images():
    huge = b"\xff\xd8\xff\xc0\x00\x11\x08" + (30000).to_bytes(2, "big") * 2 + b"\0" * 20
    for data in (b"", b"\xff\xd8", b"GIF89a", b"\xff\xd8not an image", huge):
        with pytest.raises(MrzError) as e:
            read(data)
        assert e.value.code == "bad_image"


def test_no_mrz():
    import cv2
    import numpy as np
    with pytest.raises(MrzError) as e:
        read(cv2.imencode(".jpg", np.full((600, 800), 128, np.uint8))[1].tobytes())
    assert e.value.code == "not_found"


def test_busy():
    r, gate = Reader(queue=1), threading.Event()
    r._run = lambda data, live: gate.wait(10)
    photo = (DATA / "specimen-td1.jpg").read_bytes()
    first = threading.Thread(target=r.read, args=(photo,))
    first.start()
    while r._slots._value:
        pass
    with pytest.raises(MrzError) as e:
        r.read(photo)
    gate.set()
    first.join()
    assert e.value.code == "busy"


@pytest.fixture(scope="module")
def url():
    server = make_server(0)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_port}"
    server.shutdown()


def call(url, data=None, **headers):
    try:
        with urllib.request.urlopen(urllib.request.Request(url, data, headers), timeout=30) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


def test_server(url):
    status, body = call(url + "/read?live=1", (DATA / "specimen-td3.jpg").read_bytes())
    assert (status, json.loads(body)["surname"]) == (200, "ERIKSSON")
    status, body = call(url + "/read", b"nonsense")
    assert (status, json.loads(body)["error"]) == (422, "bad_image")
    assert call(url + "/read", b"")[0] == 400
    assert call(url + "/other", b"x")[0] == 400
    assert b"MrzScanner" in call(url + "/")[1] and b"class MrzScanner" in call(url + "/mrz-live.js")[1]
    assert call(url + "/../reader.py")[0] == 404
    assert call(url + "/", Host="evil.example")[0] == 403                      # DNS rebinding
    assert call(url + "/", Host="[abc")[0] == 403
    assert call(url + "/read", b"x", Origin="https://evil.example")[0] == 403
    assert call(url + "/read", b"x", Origin=url)[0] == 422


def test_port_in_use(url):
    with pytest.raises(OSError):
        make_server(int(url.rsplit(":", 1)[1]))


def test_unexpected_failure_is_an_mrz_error(monkeypatch):
    r = Reader()
    monkeypatch.setattr(reader, "_read_gray", lambda *a: 1 / 0)
    with pytest.raises(MrzError):
        r.read(DATA / "specimen-td1.jpg")
