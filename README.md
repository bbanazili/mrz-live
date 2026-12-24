# mrz-live

**Hands-free MRZ scanning with an ordinary webcam.** Hold an ID card or passport in front of the camera, it is read by itself, then show the next one. Made for any front desk: accommodation, clinics, car rental, visitor registration. Everything runs on your own computer; no account, no API key.

Developed by [SİSTEK Bilişim ve Güvenlik](https://ereglisistek.com.tr) · [Türkçe](#türkçe)

![Demo page reading a synthetic specimen card](docs/demo.png)

- **No button, no holding still.** The browser watches the picture and sends the sharpest frames as soon as something moves. The first certain read wins.
- **One read per showing.** A shaking hand does not repeat a document. Taking it away and showing it again does count.
- **Doubt is shown, not hidden.** Names have no check digit in an MRZ. When the model was unsure about a letter in the names, document number, nationality, issuing state or sex, that field is marked `uncertain`. Reads with a failing check digit are rejected.
- **Private by design.** Images stay in memory. Nothing is stored, logged or sent to a cloud service.
- TD1 and TD2 ID cards, TD3 passports, MRV-A and MRV-B visas (ICAO Doc 9303). The Turkish national ID number is checked with its own checksum.

The text recognition is done by [FastMRZ](https://github.com/sivakumar-mahalingam/fastmrz). This project adds the live camera part and stricter rules for accepting a read.

## Try it

Python 3.10 or newer:

```
pip install git+https://github.com/sistekbilisim/mrz-live
mrz-live
```

The page opens at `http://localhost:8765`. Hold the side with the `<<<` lines 20-30 cm from the camera, flat and without glare. To read photos instead:

```
mrz-live card.jpg passport.png
```

## Use it in your own program

```python
from mrz_live import MrzError, parse, read

try:
    r = read("passport.jpg")          # path or JPEG/PNG bytes; live=True for camera frames
except MrzError as e:
    print(e.code)                     # not_found, not_sharp, bad_image, busy
else:
    print(r["surname"], r["given_names"], r["birth_date"], r["uncertain"])

parse("P<UTO...\nL898...")            # MRZ text only, for example from a USB reader; see "valid" and "failed"
```

| Field | |
|---|---|
| `type` | `TD1`, `TD2`, `TD3`, `MRVA`, `MRVB` |
| `surname`, `given_names`, `sex`, `nationality`, `issuer`, `document_code` | as printed in the MRZ (`sex`: `M`, `F` or empty) |
| `document_number`, `national_id`, `optional_data` | `national_id`: valid Turkish ID number, otherwise empty |
| `birth_date`, `expiry_date`, `expired` | `YYYY-MM-DD`, empty when unknown |
| `uncertain` | fields to compare with the document by eye (`read` only) |
| `valid`, `failed`, `lines` | check digits and the raw MRZ lines |

In a web page, serve [`mrz-live.js`](src/mrz_live/web/mrz-live.js) (no dependencies) and give it a `<video>` element:

```js
import { MrzScanner, httpReader } from './mrz-live.js';

const scanner = new MrzScanner({
  video: document.querySelector('video'),
  read: httpReader('/read'),
  onRead(result, { update }) { /* fill the form; update: same document, now without uncertain fields */ },
  onStatus(code, message) { /* ready, reading, not_sharp, read, unreadable, error, camera_lost, ... */ },
});
await scanner.start();      // also: stop(), pause(), resume(), capture(), cameras()
```

`/read` receives a JPEG and returns the JSON above, or an error status with `{"error": code, "message": ...}`. [`server.py`](src/mrz_live/server.py) is a complete example. With Flask, keep one `Reader` for the whole program:

```python
reader = Reader()        # from mrz_live import MrzError, Reader
app.config["MAX_CONTENT_LENGTH"] = 8 * 1024 * 1024

@app.post("/read")
def read_mrz():
    try:
        return reader.read(request.get_data(), live=request.args.get("live") == "1")
    except MrzError as e:
        return {"error": e.code, "message": str(e)}, 503 if e.code == "busy" else 422
```

Browsers open the camera only on `https` or `localhost`. The included server therefore listens on `localhost` only and has no login. For other computers, put the endpoint behind the https and the login of your own application.

## Accuracy

240 synthetic photos of made-up Turkish ID cards and passports (blur, shadow, noise, perspective, some rotated), read in photo mode on an i3-9100F without GPU:

| | |
|---|---|
| every field correct | 216 (92 of them with at least one field marked `uncertain`) |
| wrong, and marked `uncertain` | 8 |
| **wrong without a mark** | **0** |
| rejected ("show it again") | 16 |

The median was about 0.25 s per photo. Turkish ID cards have one more checksum than most documents, which helps to reject bad reads. Half of the photos were made after the acceptance rules were fixed; both halves gave zero unmarked errors. They use ordinary monospace fonts instead of OCR-B, and the set is not published. Real documents and cameras will differ: test with yours, and let a person confirm the data. An MRZ read says nothing about whether a document is genuine.

## Good to know

- The MRZ has no accents or special letters: `AYŞE` is printed as `AYSE`.
- Turkish ID cards (TD1, issuer `TUR`) are only accepted with a valid national ID number.
- FastMRZ is pinned to 3.1.1 because internal functions are used.
- ID data is personal data. Rules such as GDPR and KVKK apply to whatever you do with the result. Please never attach pictures of real documents to an issue.

## Tests

```
pip install pytest && python -m pytest
node --test tests/watcher.test.mjs
```

The two pictures in `tests/data` are synthetic and carry the ICAO specimen text.

## Türkçe

**Sıradan bir web kamerasıyla, düğmeye basmadan MRZ okuma.** Kimliğin arka yüzünü ya da pasaportun fotoğraflı sayfasını kameraya gösterin, kendiliğinden okunur, sonra sıradakini gösterin. Belge kaydı yapan her işletme kullanabilir: konaklama, klinik, araç kiralama, ziyaretçi girişi. Her şey kendi bilgisayarınızda çalışır; hesap ya da API anahtarı gerekmez. Görüntü diske yazılmaz, günlüğe girmez, buluta gitmez.

- Belgenin durmasını beklemez. En net kareler aynı anda okunur, ilk kesin okuma alınır.
- Elde titreyen belge bir kez okunur. Çekip yeniden gösterirseniz yeniden okunur.
- Ad, soyad, belge no, uyruk, veren ülke ya da cinsiyette emin olunmayan harf varsa alan `uncertain` olarak işaretlenir ve sayfada renkli görünür. Kontrol rakamı tutmayan okuma kabul edilmez.
- T.C. kimlik numarası kendi algoritmasıyla denetlenir.

Kurulum (Python 3.10+): `pip install git+https://github.com/sistekbilisim/mrz-live`, ardından `mrz-live`. Sayfa Türkçe tarayıcıda Türkçe açılır. Belgeyi 20-30 cm uzakta, düz ve parlamasız tutun.

Doğruluk ölçümü yalnız sentetik fotoğraflarla yapıldı (yukarıdaki tablo). Sonucu her zaman bir kişi belgeyle karşılaştırmalı. Okunan veri kişisel veridir, KVKK yükümlülükleri kullanana aittir.

Geliştiren: [SİSTEK Bilişim ve Güvenlik](https://ereglisistek.com.tr). Karadeniz Ereğli'de güvenlik kamerası, yapısal kablolama, ağ ve sunucu kurulumu, özel yazılım ve sistem entegrasyonu.

## Developer

[SİSTEK Bilişim ve Güvenlik](https://ereglisistek.com.tr) in Karadeniz Ereğli, Türkiye: security cameras, structured cabling, networks and servers, custom software and system integration.

## License

MIT, see [LICENSE](LICENSE). Dependencies have their own licenses, see [THIRD_PARTY.md](THIRD_PARTY.md); note that FastMRZ also installs PyMuPDF, which is AGPL.
