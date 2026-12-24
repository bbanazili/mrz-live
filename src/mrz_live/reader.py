"""Photo or live camera frame -> MRZ fields, on top of FastMRZ (Apache-2.0).

Images are only held in memory: nothing is written to disk, logged or sent anywhere.
Rule: a doubtful read is an error ("show it again"), never a filled-in form. MRZ check digits are only mod 10 and
names have none at all, so the amount of repair, the dates and the confidence of every letter count as well.
"""
import copy
import itertools
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import cv2
from fastmrz import FastMRZ
from fastmrz.detector import warp_line
from fastmrz.recognizer import LINE_H, LINE_W

from .fields import MrzError, parse

MAX_REPAIRS = 1               # structural fixes made by FastMRZ; more only when a second read agrees
MAX_REPAIRS_CONFIRMED = 3
LETTER_CONFIDENCE = 0.95      # below this the field is listed in "uncertain"
MAX_PIXELS = 25_000_000
LIVE_SECONDS = 0.8            # a blurred live frame is not worth more: the next frame is already waiting
# Live search order: (detector stage, x0, x1, y0, y1). The document is held in the middle with the MRZ in the lower
# half; a narrow window keeps the room behind it and the portrait away from the line finder.
LIVE_SEARCH = ((0, .08, .92, .4, 1), (0, .1, .9, .1, .9), (0, 0, 1, 0, 1), (1, .1, .9, .1, .9))


def _size_ok(data):
    """Pixel count from the file header, before decoding: a tiny file must not unpack into gigabytes."""
    if data[:8] == b"\x89PNG\r\n\x1a\n" and len(data) > 24:
        return int.from_bytes(data[16:20], "big") * int.from_bytes(data[20:24], "big") <= MAX_PIXELS
    if data[:2] != b"\xff\xd8":
        return False
    i = 2
    while i + 9 < len(data):
        if data[i] != 0xFF:
            return False
        marker = data[i + 1]
        if marker == 0xFF:
            i += 1
        elif 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):
            return int.from_bytes(data[i + 5:i + 7], "big") * int.from_bytes(data[i + 7:i + 9], "big") <= MAX_PIXELS
        else:
            i += 2 + int.from_bytes(data[i + 2:i + 4], "big")
    return False


def accept(reading, max_repairs=MAX_REPAIRS):
    """Is this read good enough to fill a form with? -> parsed fields or None."""
    if not reading.total or reading.passed != reading.total or reading.edits > max_repairs or reading.bad_dates:
        return None
    fields = parse("\n".join(reading.lines))
    if not fields["valid"]:
        return None
    if fields["type"] == "TD1" and fields["issuer"] == "TUR" and not fields["national_id"]:
        return None           # Turkish ID cards carry the national ID number, which has its own checksum
    return fields


def _spans(kind, lines):
    """Field -> (line, start, end) for the fields whose letters are worth doubting."""
    row, start = (2, 0) if kind == "TD1" else (0, 5)
    end = len(lines[row].rstrip("<"))
    gap = lines[row].find("<<", start, end)
    spans = {"surname": (row, start, gap if gap > 0 else end), "issuer": (0, 2, 5)}
    if gap > 0:
        spans["given_names"] = (row, gap + 2, end)
    if kind == "TD1":
        spans.update(document_number=(0, 5, 14), nationality=(1, 15, 18), sex=(1, 7, 8))
    else:
        spans.update(document_number=(1, 0, 9), nationality=(1, 10, 13), sex=(1, 20, 21))
    return spans


def uncertain_fields(kind, lines, raw):
    """raw: per line (text, [letter confidence]) before repair. Fields with a repaired or low confidence letter."""
    result = []
    for name, (row, a, b) in _spans(kind, lines).items():
        text, confidence = raw[row]
        if text[:b] != lines[row][:b] or min(confidence[a:b], default=0) < LETTER_CONFIDENCE:
            result.append(name)
    return result


def _cut_off(quads, width):
    """Does the text touch the left or right edge? Names have no check digit: "ONUK" must not pass for "KONUK".
    FastMRZ pads lines by about one letter; reaching out by more than 0.3 line heights means the text is at the edge."""
    for q in quads:
        pad = 0.3 * ((q[3][0] - q[0][0]) ** 2 + (q[3][1] - q[0][1]) ** 2) ** 0.5
        x = [p[0] for p in q]
        if min(x) < -pad or max(x) > width + pad:
            return True
    return False


def _single_stage(engine, stage):
    one = copy.copy(engine)
    one._stages = lambda gray: itertools.islice(engine._stages(gray), stage, stage + 1)
    return one


def _read_gray(engine, gray):
    """-> (FastMRZ reading or None, accepted fields or None)"""
    reading = engine._read(gray)
    if reading is None:
        return None, None
    fields = accept(reading)
    if fields is None and accept(reading, MAX_REPAIRS_CONFIRMED):
        second = engine._read(cv2.resize(gray, None, fx=0.8, fy=0.8, interpolation=cv2.INTER_AREA))
        if second is not None and list(second.lines) == list(reading.lines):
            fields = accept(second, MAX_REPAIRS_CONFIRMED)
    if fields:
        raw = engine.recognizer([warp_line(gray, q, LINE_W, LINE_H, flip=reading.flip) for q in reading.quads])
        fields["uncertain"] = uncertain_fields(
            fields["type"], fields["lines"], [(text, [max(p) for p in probs]) for text, probs, _ in raw])
    return reading, fields


def _read_live(engine, gray):
    """Camera frame: a short search in the places where the MRZ is expected."""
    h, w = gray.shape
    start, seen = time.monotonic(), None
    for i, (stage, x0, x1, y0, y1) in enumerate(LIVE_SEARCH):
        if i and time.monotonic() - start > LIVE_SECONDS:
            break
        area = gray[int(h * y0):int(h * y1), int(w * x0):int(w * x1)]
        reading, fields = _read_gray(_single_stage(engine, stage), area)
        if fields and not _cut_off(reading.quads, area.shape[1]):
            return reading, fields
        seen = seen or reading
    return seen, None


class Reader:
    """Thread safe. Reads one image at a time so it cannot starve the machine it shares; when ``queue`` reads are
    already waiting, further calls fail at once with ``busy``."""

    def __init__(self, queue=4):
        self._slots = threading.BoundedSemaphore(queue)
        self._pool = ThreadPoolExecutor(1, "mrz-live")
        self._engine = None

    def warm_up(self):
        """Load the model in the background (about a second) so that the first read does not wait."""
        self._pool.submit(self._load)

    def _load(self):
        self._engine = self._engine or FastMRZ()
        return self._engine

    def read(self, image, live=False):
        """image: JPEG/PNG bytes or a path. live: short search for camera frames. -> dict, see README. Raises MrzError."""
        data = image if isinstance(image, (bytes, bytearray)) else Path(image).read_bytes()
        if not _size_ok(data):
            raise MrzError("bad_image", "Not a JPEG or PNG image, or larger than 25 megapixels.")
        if not self._slots.acquire(blocking=False):
            raise MrzError("busy", "The reader is busy, try again in a moment.")
        try:
            return self._pool.submit(self._run, bytes(data), live).result()
        finally:
            self._slots.release()

    def _run(self, data, live):
        engine = self._load()
        try:
            gray = engine._to_gray(engine._load(data, "bytes"))
            reading, fields = (_read_live if live else _read_gray)(engine, gray)
        except Exception as e:  # noqa: BLE001 - OpenCV and the model raise many kinds; the caller gets one
            raise MrzError("bad_image", "The image could not be processed.") from e
        if reading is None:
            raise MrzError("not_found", "No MRZ found. Show the side with the <<< lines, close up and fully visible.")
        if fields is None:
            raise MrzError("not_sharp", "The MRZ is not readable with certainty. Avoid glare, hold it closer and steady.")
        return fields


_default = Reader()


def read(image, live=False):
    """Read one JPEG/PNG (bytes or path) with a shared :class:`Reader`."""
    return _default.read(image, live)
