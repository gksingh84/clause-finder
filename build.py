"""Build script to assemble the self-contained ClauseFinder.html offline application."""

from pathlib import Path
import tarfile
import urllib.request

ROOT = Path(__file__).resolve().parent
VENDOR_DIR = ROOT / "vendor"
PDFJS_MIN = VENDOR_DIR / "package" / "legacy" / "build" / "pdf.min.js"
PDFJS_WORKER_MIN = VENDOR_DIR / "package" / "legacy" / "build" / "pdf.worker.min.js"
PDFJS_TARBALL_URL = "https://registry.npmjs.org/pdfjs-dist/-/pdfjs-dist-3.11.174.tgz"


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


def build_html() -> Path:
    ensure_pdfjs_assets()
    template = (ROOT / "src" / "template.html").read_text(encoding="utf-8")
    css = (ROOT / "src" / "styles.css").read_text(encoding="utf-8")
    app_js = (ROOT / "src" / "app.js").read_text(encoding="utf-8")
    pdf_lib = PDFJS_MIN.read_text(encoding="utf-8")
    pdf_worker = PDFJS_WORKER_MIN.read_text(encoding="utf-8")

    # Safety: ensure no raw </script> or </style> inside embedded code
    for label, payload in [("app.js", app_js), ("pdf.min.js", pdf_lib), ("pdf.worker.min.js", pdf_worker)]:
        if "</script>" in payload.lower():
            raise ValueError(f"{label} contains </script>, which would break inline HTML bundling.")
    if "</style>" in css.lower():
        raise ValueError("styles.css contains </style>, which would break inline HTML bundling.")

    output_html = (
        template
        .replace("{{CSS}}", css)
        .replace("{{PDFJS_LIB}}", pdf_lib)
        .replace("{{PDFJS_WORKER}}", pdf_worker)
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
