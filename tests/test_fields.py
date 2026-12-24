import pytest

from mrz_live import MrzError, parse, turkish_id_valid
from mrz_live.fields import check_digit

# ICAO Doc 9303 specimens (Utopia)
TD1 = ["I<UTOD231458907<<<<<<<<<<<<<<<", "7408122F1204159UTO<<<<<<<<<<<6", "ERIKSSON<<ANNA<MARIA<<<<<<<<<<"]
TD2 = ["I<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<", "D231458907UTO7408122F1204159<<<<<<<6"]
TD3 = ["P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<", "L898902C36UTO7408122F1204159ZE184226B<<<<<10"]
MRVA = ["V<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<", "L8988901C4XXX4009078F96121096ZE184226B<<<<<<"]
TUR = ["I<TURA12B345675<10000000146<<<", "9005042M3001019TUR<<<<<<<<<<<2", "KONUK<<DENEME<<<<<<<<<<<<<<<<<"]   # made up; 10000000146 is a well-known test number


@pytest.mark.parametrize("kind, lines, number", [("TD1", TD1, "D23145890"), ("TD2", TD2, "D23145890"), ("TD3", TD3, "L898902C3")])
def test_specimens(kind, lines, number):
    r = parse("\n".join(lines))
    assert (r["type"], r["document_number"], r["surname"], r["given_names"]) == (kind, number, "ERIKSSON", "ANNA MARIA")
    assert (r["birth_date"], r["sex"], r["expiry_date"], r["nationality"], r["issuer"]) == ("1974-08-12", "F", "2012-04-15", "UTO", "UTO")
    assert r["valid"] and r["expired"] and not r["failed"]
    assert parse("".join(lines).lower())["valid"]          # one line, as keyboard-wedge readers send it


def test_visa():
    r = parse("\n".join(MRVA))
    assert (r["type"], r["valid"], r["birth_date"], r["nationality"]) == ("MRVA", True, "1940-09-07", "XXX")


def test_turkish_card():
    r = parse("\n".join(TUR))
    assert (r["national_id"], r["surname"], r["given_names"], r["valid"]) == ("10000000146", "KONUK", "DENEME", True)
    assert turkish_id_valid("10000000146")
    for bad in ("10000000147", "00000000146", "1000000014", "", None, "١٠٠٠٠٠٠٠١٤٦"):
        assert not turkish_id_valid(bad)


def test_long_document_number():
    number = "D23145890734"                                # ICAO: the rest and the check digit move to the optional field
    a = "I<UTO" + number[:9] + "<" + (number[9:] + check_digit(number)).ljust(15, "<")
    b = "7408122F1204159UTO" + "<" * 11
    b += check_digit(a[5:30] + b[:7] + b[8:15] + b[18:29])
    r = parse("\n".join([a, b, TD1[2]]))
    assert (r["document_number"], r["valid"], r["optional_data"]) == (number, True, "")
    b = number[:9] + "<UTO7408122F1204159" + (number[9:] + check_digit(number)).ljust(7, "<")
    r = parse(TD2[0] + "\n" + b + check_digit(b[:10] + b[13:20] + b[21:]))
    assert (r["type"], r["document_number"], r["valid"], r["optional_data"]) == ("TD2", number, True, "")


@pytest.mark.parametrize("row, column, name", [(0, 6, "document_number"), (1, 1, "birth_date"), (1, 9, "expiry_date")])
def test_wrong_digit_is_reported(row, column, name):
    lines = [list(x) for x in TD1]
    lines[row][column] = "0" if lines[row][column] != "0" else "1"
    r = parse("\n".join(map("".join, lines)))
    assert not r["valid"] and {name, "composite"} <= set(r["failed"])


@pytest.mark.parametrize("text", ["", None, "hello", "\n".join(TD1[:2]), TD3[0], TD3[0] + "\n" + TD3[1][:-1], "\n".join(TD1).replace("U", "Ü")])
def test_not_an_mrz(text):
    with pytest.raises(MrzError) as e:
        parse(text)
    assert e.value.code == "not_mrz"
