"""Strict ICAO Doc 9303 parsing. Nothing is repaired or guessed: a check digit that fails is reported in ``failed``."""
import re
from datetime import date

FORMATS = {30: ("TD1", 3), 36: ("TD2", 2), 44: ("TD3", 2)}


class MrzError(Exception):
    """``code``: not_mrz | not_found | not_sharp | bad_image | busy"""

    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def check_digit(text):
    return str(sum((0 if c == "<" else int(c, 36)) * (7, 3, 1)[i % 3] for i, c in enumerate(text)) % 10)


def turkish_id_valid(number):
    """Checksum of the 11 digit Turkish national ID number (T.C. kimlik no)."""
    if not re.fullmatch(r"[1-9][0-9]{10}", number or ""):
        return False
    d = [int(x) for x in number]
    return (sum(d[0:9:2]) * 7 - sum(d[1:8:2])) % 10 == d[9] and sum(d[:10]) % 10 == d[10]


def split_lines(text):
    """MRZ text, with or without line breaks (keyboard-wedge readers often send none) -> (type, lines)."""
    lines = [x for x in (re.sub(r"\s", "", x).upper() for x in (text or "").splitlines()) if x]
    if len(lines) == 1:
        n = {90: 30, 72: 36, 88: 44}.get(len(lines[0]), 0)
        lines = [lines[0][i:i + n] for i in range(0, len(lines[0]), n)] if n else lines
    kind, count = FORMATS.get(len(lines[0]) if lines else 0, ("", 0))
    if not count or len(lines) != count or any(len(x) != len(lines[0]) or re.search(r"[^A-Z0-9<]", x) for x in lines):
        raise MrzError("not_mrz", "Not an MRZ: expected 3 lines of 30, 2 of 36 or 2 of 44 characters.")
    if lines[0][0] == "V" and kind != "TD1":
        kind = {"TD3": "MRVA", "TD2": "MRVB"}[kind]
    return kind, lines


def _date(raw, birth):
    """YYMMDD -> date, or None when it is unknown ('<') or not a calendar date."""
    if not re.fullmatch(r"[0-9]{6}", raw):
        return None
    today = date.today()
    try:
        d = date(2000 + int(raw[:2]), int(raw[2:4]), int(raw[4:]))
        return d.replace(year=d.year - 100) if (d > today if birth else d.year > today.year + 50) else d
    except ValueError:
        return None


def parse(text):
    """MRZ text -> dict of fields. ``valid`` is True only when every check digit matches."""
    kind, lines = split_lines(text)
    checks = {}
    if kind == "TD1":
        a, b, names = lines
        number, number_check, optional = a[5:14], a[14], a[15:30]
        birth, sex, expiry, nationality = b[:7], b[7], b[8:15], b[15:18]
        extra = b[18:29]
        checks["composite"] = check_digit(a[5:30] + b[:7] + b[8:15] + b[18:29]) == b[29]
    else:
        a, b = lines
        names, number, number_check, nationality = a[5:], b[:9], b[9], b[10:13]
        birth, sex, expiry = b[13:20], b[20], b[21:28]
        optional, extra = {"TD3": b[28:42], "TD2": b[28:35]}.get(kind, b[28:]), ""
        if kind == "TD3":
            blank = not optional.strip("<") and b[42] == "<"
            checks["optional_data"] = blank or check_digit(optional) == b[42]
        if kind in ("TD2", "TD3"):
            checks["composite"] = check_digit(b[:10] + b[13:20] + b[21:-1]) == b[-1]
    rest = optional.split("<")[0]
    if kind in ("TD1", "TD2") and number_check == "<" and len(rest) > 1:   # longer than 9: continues in the optional field
        number, number_check, optional = number + rest[:-1], rest[-1], optional[len(rest):]
    checks["document_number"] = check_digit(number) == number_check
    checks["birth_date"] = check_digit(birth[:6]) == birth[6]
    checks["expiry_date"] = check_digit(expiry[:6]) == expiry[6]
    surname, _, given = names.partition("<<")
    clean = lambda s: re.sub("<+", " ", s).strip()  # noqa: E731
    born, expires = _date(birth[:6], True), _date(expiry[:6], False)
    issuer, optional = clean(a[2:5]), clean(optional)
    national_id = ""
    if issuer == "TUR":
        national_id = next((x for x in optional.split() if turkish_id_valid(x)), "")
    failed = sorted(k for k, ok in checks.items() if not ok)
    return {
        "type": kind,
        "document_code": clean(a[:2]),
        "issuer": issuer,
        "nationality": clean(nationality),
        "document_number": clean(number),
        "surname": clean(surname),
        "given_names": clean(given),
        "birth_date": born.isoformat() if born else "",
        "sex": sex if sex in "MF" else "",
        "expiry_date": expires.isoformat() if expires else "",
        "expired": bool(expires and expires < date.today()),
        "national_id": national_id,
        "optional_data": " ".join(x for x in (optional, clean(extra)) if x),
        "valid": not failed,
        "failed": failed,
        "lines": lines,
    }
