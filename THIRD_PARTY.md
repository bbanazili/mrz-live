# Third-party software

Nothing below is included in this repository. `pip` installs it as a dependency.

| Package | License | Used for |
|---|---|---|
| [FastMRZ](https://github.com/sivakumar-mahalingam/fastmrz) 3.1.1 | Apache-2.0 | finding and reading the MRZ, with its bundled model |
| [OpenCV](https://github.com/opencv/opencv-python) (headless) | Apache-2.0; the wheels include FFmpeg, LGPL-2.1 | image processing |
| [NumPy](https://numpy.org) | BSD-3-Clause | required by the two above |
| [PyMuPDF](https://github.com/pymupdf/PyMuPDF) | AGPL-3.0 or commercial | **not used by mrz-live**; FastMRZ requires it for PDF input |

FastMRZ imports PyMuPDF only when a PDF is read, which mrz-live never does. To leave it out, for example when you
distribute a closed-source product:

```
pip install numpy opencv-python-headless
pip install --no-deps fastmrz==3.1.1
pip install --no-deps git+https://github.com/sistekbilisim/mrz-live
```
