"""Build script to assemble the self-contained ClauseFinder.html offline application."""

import base64
import gzip
import json
from pathlib import Path
import tarfile
import urllib.request

ROOT = Path(__file__).resolve().parent
VENDOR_DIR = ROOT / "vendor"
PDFJS_MIN = VENDOR_DIR / "package" / "legacy" / "build" / "pdf.min.js"
PDFJS_WORKER_MIN = VENDOR_DIR / "package" / "legacy" / "build" / "pdf.worker.min.js"
PDFJS_TARBALL_URL = "https://registry.npmjs.org/pdfjs-dist/-/pdfjs-dist-3.11.174.tgz"

OCR_VENDOR_DIR = VENDOR_DIR / "ocr"
TESSERACT_MIN = OCR_VENDOR_DIR / "tesseract.js" / "package" / "dist" / "tesseract.min.js"
TESSERACT_WORKER_MIN = OCR_VENDOR_DIR / "tesseract.js" / "package" / "dist" / "worker.min.js"
TESSERACT_CORE_LSTM = OCR_VENDOR_DIR / "tesseract.js-core" / "package" / "tesseract-core-simd-lstm.wasm.js"
TESSERACT_ENG_GZ = OCR_VENDOR_DIR / "tesseract.js-data__eng" / "package" / "4.0.0_best_int" / "eng.traineddata.gz"


def ensure_pdfjs_assets() -> None:
    if PDFJS_MIN.exists() and PDFJS_WORKER_MIN.exists():
        return
    VENDOR_DIR.mkdir(parents=True, exist_ok=True)
    tgz_path = VENDOR_DIR / "pdfjs-dist.tgz"
    print(f"Downloading {PDFJS_TARBALL_URL}...")
    urllib.request.urlretrieve(PDFJS_TARBALL_URL, tgz_path)
    target_members = {
        "package/legacy/build/pdf.min.js",
        "package/legacy/build/pdf.worker.min.js",
    }
    with tarfile.open(tgz_path, "r:gz") as tf:
        members = [m for m in tf.getmembers() if m.name in target_members]
        tf.extractall(VENDOR_DIR, members=members)
    print("Extracted PDF.js legacy UMD build.")


def ensure_ocr_assets() -> None:
    required = [TESSERACT_MIN, TESSERACT_WORKER_MIN, TESSERACT_CORE_LSTM, TESSERACT_ENG_GZ]
    if all(p.exists() for p in required):
        return
    OCR_VENDOR_DIR.mkdir(parents=True, exist_ok=True)
    for pkg in ["tesseract.js", "tesseract.js-core", "@tesseract.js-data/eng"]:
        safe = pkg.replace("/", "__").replace("@", "")
        tgz = OCR_VENDOR_DIR / f"{safe}.tgz"
        out = OCR_VENDOR_DIR / safe
        if not out.exists():
            with urllib.request.urlopen(f"https://registry.npmjs.org/{pkg}/latest") as r:
                meta = json.loads(r.read().decode("utf-8"))
            print(f"Downloading {pkg}@{meta['version']}...")
            urllib.request.urlretrieve(meta["dist"]["tarball"], tgz)
            with tarfile.open(tgz, "r:gz") as tf:
                tf.extractall(out)


def build_html() -> Path:
    ensure_pdfjs_assets()
    ensure_ocr_assets()
    template = (ROOT / "src" / "template.html").read_text(encoding="utf-8")
    css = (ROOT / "src" / "styles.css").read_text(encoding="utf-8")
    app_js = (ROOT / "src" / "app.js").read_text(encoding="utf-8")
    pdf_lib = PDFJS_MIN.read_text(encoding="utf-8")
    pdf_worker = PDFJS_WORKER_MIN.read_text(encoding="utf-8")

    # Offline OCR assets (disable dormant CDN fallback strings inside vendor bundles)
    tess_lib = TESSERACT_MIN.read_text(encoding="utf-8").replace("https://cdn.jsdelivr.net/npm", "offline-ocr://disabled")
    tess_worker = TESSERACT_WORKER_MIN.read_text(encoding="utf-8").replace("https://cdn.jsdelivr.net/npm", "offline-ocr://disabled")
    tess_core_gz_b64 = base64.b64encode(gzip.compress(TESSERACT_CORE_LSTM.read_bytes(), compresslevel=9)).decode("ascii")
    tess_eng_gz_b64 = base64.b64encode(TESSERACT_ENG_GZ.read_bytes()).decode("ascii")

    # Safety: ensure no raw </script> or </style> inside embedded code
    for label, payload in [
        ("app.js", app_js),
        ("pdf.min.js", pdf_lib),
        ("pdf.worker.min.js", pdf_worker),
        ("tesseract.min.js", tess_lib),
        ("tesseract.worker.min.js", tess_worker),
    ]:
        if "</script>" in payload.lower():
            raise ValueError(f"{label} contains </script>, which would break inline HTML bundling.")
    if "</style>" in css.lower():
        raise ValueError("styles.css contains </style>, which would break inline HTML bundling.")

    output_html = (
        template
        .replace("{{CSS}}", css)
        .replace("{{PDFJS_LIB}}", pdf_lib)
        .replace("{{PDFJS_WORKER}}", pdf_worker)
        .replace("{{TESSERACT_LIB}}", tess_lib)
        .replace("{{TESSERACT_WORKER}}", tess_worker)
        .replace("{{TESSERACT_CORE_GZ_B64}}", tess_core_gz_b64)
        .replace("{{TESSERACT_ENG_GZ_B64}}", tess_eng_gz_b64)
        .replace("{{APP_JS}}", app_js)
    )

    out_path = ROOT / "ClauseFinder.html"
    out_path.write_text(output_html, encoding="utf-8")
    index_path = ROOT / "index.html"
    index_path.write_text(output_html, encoding="utf-8")
    print(f"Built {out_path} and {index_path} ({out_path.stat().st_size:,} bytes)")
    return out_path


if __name__ == "__main__":
    build_html()
