"""Generate a realistic 6-page engineering specification & contract PDF (test_spec.pdf)."""

from pathlib import Path
import fitz  # PyMuPDF


def add_footer(page: fitz.Page, page_num: int, total_pages: int) -> None:
    page.insert_text(
        (50, 810),
        f"Doc No: ENG-SPEC-2026-001 | Customer Specification & GCC",
        fontsize=8.5,
        color=(0.45, 0.45, 0.45),
    )
    page.insert_text(
        (485, 810),
        f"Page {page_num} of {total_pages}",
        fontsize=8.5,
        color=(0.45, 0.45, 0.45),
    )


def add_table(page: fitz.Page, x_cols: list[float], y_start: float, rows: list[list[str]], row_h: float = 20) -> float:
    y = y_start
    for r_idx, row in enumerate(rows):
        is_header = r_idx == 0
        if is_header:
            rect = fitz.Rect(x_cols[0] - 4, y - 13, x_cols[-1] + 115, y + 6)
            page.draw_rect(rect, color=(0.7, 0.75, 0.82), fill=(0.92, 0.94, 0.97))
        for c_idx, cell in enumerate(row):
            page.insert_text(
                (x_cols[c_idx], y),
                cell,
                fontsize=9.5,
                fontname="helv" if not is_header else "hebo",
                color=(0.1, 0.1, 0.12),
            )
        y += row_h
    return y


def create_test_spec(out_path: Path) -> None:
    doc = fitz.open()
    total_pages = 8

    # ---------------- PAGE 1 ----------------
    p1 = doc.new_page(width=595, height=842)
    p1.insert_text((50, 62), "CUSTOMER TECHNICAL SPECIFICATION & CONTRACT CONDITIONS", fontsize=14, fontname="hebo")
    p1.insert_text((50, 82), "Project: 2x660 MW Industrial Substation & Structural Package", fontsize=10.5, fontname="helv")
    p1.insert_text((50, 120), "SECTION-I GENERAL CONDITIONS OF CONTRACT", fontsize=12, fontname="hebo")

    y = 148
    p1.insert_text((50, y), "1.1 Scope of Work", fontsize=11, fontname="hebo")
    y += 18
    for line in [
        "The Contractor shall execute the complete engineering, procurement, fabrication, civil foundation",
        "works, erection, testing, and commissioning of structural steel frames and reinforced concrete",
        "substructures in strict compliance with applicable Indian Standards and project schedules.",
    ]:
        p1.insert_text((50, y), line, fontsize=10)
        y += 15

    y += 12
    p1.insert_text((50, y), "1.2 Definitions and Applicable Standards", fontsize=11, fontname="hebo")
    y += 18
    for line in [
        "All structural concrete works shall conform to IS 456:2000 unless otherwise specified in the",
        "Technical Specifications. Structural steel design and fabrication shall comply with IS 800:2007.",
        "Wind loads shall be evaluated per IS 875 (Part 3) and seismic forces per IS 1893 (Part 1).",
    ]:
        p1.insert_text((50, y), line, fontsize=10)
        y += 15
    add_footer(p1, 1, total_pages)

    # ---------------- PAGE 2 ----------------
    p2 = doc.new_page(width=595, height=842)
    y = 64
    p2.insert_text((50, y), "SECTION-II COMMERCIAL & CONTRACTUAL TERMS", fontsize=12, fontname="hebo")
    y += 28
    p2.insert_text((50, y), "Clause 4.2 Liquidated Damages", fontsize=11, fontname="hebo")
    y += 18
    for line in [
        "Time is the essence of this Contract. If the Contractor fails to achieve Completion of the Works",
        "within the stipulated Time for Completion, the Contractor shall pay delay damages to the",
        "Employer for such default without prejudice to other remedies under the Contract.",
    ]:
        p2.insert_text((50, y), line, fontsize=10)
        y += 15

    y += 16
    p2.insert_text((50, y), "4.2.1 Delay Damages Calculation and Cap", fontsize=11, fontname="hebo")
    y += 18
    for line in [
        "The rate of Liquidated Damages (LD) for delay in achieving the milestone completion date",
        "shall be 0.5% (half percent) of the Total Contract Price per week of delay or part thereof.",
        "Such penalty shall be deducted directly from running account bills or retention money.",
        "The determination of delay attributable to the Contractor shall exclude approved force majeure",
        "events. (Continued on next physical page for aggregate cap and bank guarantee recovery.)",
    ]:
        p2.insert_text((50, y), line, fontsize=10)
        y += 15
    add_footer(p2, 2, total_pages)

    # ---------------- PAGE 3 ----------------
    p3 = doc.new_page(width=595, height=842)
    y = 64
    for line in [
        "Notwithstanding the weekly accrual rate stated above, the maximum aggregate Liquidated Damages",
        "recoverable from the Contractor under this sub-clause 4.2.1 shall not exceed 10% (ten percent)",
        "of the total Contract Price. Payment of delay damages shall not relieve the Contractor from",
        "its obligation to complete the Works.",
    ]:
        p3.insert_text((50, y), line, fontsize=10)
        y += 15

    y += 18
    p3.insert_text((50, y), "Clause 4.3 Extension of Time", fontsize=11, fontname="hebo")
    y += 18
    for line in [
        "The Contractor may apply for an Extension of Time (EOT) if delayed by Employer-caused",
        "impediments, abnormal adverse weather, or variation orders, provided written notice is issued",
        "within 14 days of the delaying event occurring.",
    ]:
        p3.insert_text((50, y), line, fontsize=10)
        y += 15

    y += 18
    p3.insert_text((50, y), "Art. 12(b) Performance Bank Guarantee", fontsize=11, fontname="hebo")
    y += 18
    for line in [
        "Within 28 days of Letter of Award, the Contractor shall furnish an irrevocable Performance Bank",
        "Guarantee (PBG) equal to 10% of the Contract Price from a scheduled commercial bank. This",
        "security deposit / BG shall remain valid until 90 days beyond the Defects Liability Period.",
    ]:
        p3.insert_text((50, y), line, fontsize=10)
        y += 15
    add_footer(p3, 3, total_pages)

    # ---------------- PAGE 4 ----------------
    p4 = doc.new_page(width=595, height=842)
    y = 64
    p4.insert_text((50, y), "SECTION-III TECHNICAL SPECIFICATIONS - CIVIL WORKS", fontsize=12, fontname="hebo")
    y += 28
    p4.insert_text((50, y), "TS-04.01 Concrete Works and Grade Requirements", fontsize=11, fontname="hebo")
    y += 18
    for line in [
        "All reinforced cement concrete (RCC) structures shall use design mix concrete conforming to",
        "IS 456:2000 for Severe exposure conditions. Minimum grade of concrete for foundations shall",
        "be M30 and for equipment pedestals shall be M35. Plain cement concrete leveling course shall",
        "use M15 or M25 nominal mix. Rebar lap splices shall be staggered and mechanical splicing",
        "couplers shall develop 125% of specified yield strength.",
    ]:
        p4.insert_text((50, y), line, fontsize=10)
        y += 15

    y += 14
    p4.insert_text((50, y), "Table 4.1: Specified Concrete Grades and Minimum Cementitious Content", fontsize=10, fontname="hebo")
    y += 22
    y = add_table(
        p4,
        x_cols=[54, 155, 290, 425],
        y_start=y,
        rows=[
            ["Grade", "Min Cement (kg/m3)", "Max W/C Ratio", "Structural Element"],
            ["M25", "300 kg/m3", "0.50", "PCC / Grade Slabs"],
            ["M30", "340 kg/m3", "0.45", "Footings & Tie Beams"],
            ["M35", "370 kg/m3", "0.42", "Equipment Pedestals"],
        ],
    )
    add_footer(p4, 4, total_pages)

    # ---------------- PAGE 5 ----------------
    p5 = doc.new_page(width=595, height=842)
    y = 64
    p5.insert_text((50, y), "Section 5.1 Structural Steel Design and Fabrication", fontsize=11, fontname="hebo")
    y += 18
    for line in [
        "Structural steel members, trusses, and pipe racks shall be designed using Limit State Method",
        "in accordance with IS 800:2007. Primary rolled sections and built-up girders shall conform to",
        "IS 2062 Grade E250 (BR) or Grade E350 (BO). Welded steel splices shall be 100% UT tested",
        "and bolted flange splice plates shall use HSFG bolts Grade 10.9.",
        "The min. thickness of web for plate girders shall be kept as 12 mm.",
        "b) Size of fillet weld for flange to web connection for built up section shall be as follows:",
        "i) For box section weld size shall be designed for full shear capacity.",
        "ii) For built up I section, weld size shall be designed for 80% of full shear capacity.",
        "However, weld size shall not be less than 0.5 times the web thickness.",
        "iii) All welds shall be continuous. The minimum size of the fillet weld shall be 6 mm.",
    ]:
        p5.insert_text((50, y), line, fontsize=10)
        y += 15

    y += 18
    p5.insert_text((50, y), "2.3.4 Wind and Seismic Design Parameters", fontsize=11, fontname="hebo")
    y += 18
    for line in [
        "Wind load calculations shall follow IS 875 (Part 3) considering a basic wind speed Vb = 47 m/s,",
        "Terrain Category 2, and Risk Coefficient k1 = 1.08. Seismic lateral forces shall be computed",
        "using IS 1893 (Part 1) for Seismic Zone IV with Zone Factor Z = 0.24 and Importance Factor 1.5.",
    ]:
        p5.insert_text((50, y), line, fontsize=10)
        y += 15

    y += 14
    y = add_table(
        p5,
        x_cols=[54, 210, 385],
        y_start=y,
        rows=[
            ["Load Case", "Governing Standard", "Design Parameter"],
            ["Wind Load", "IS 875 Part 3", "Basic Wind Speed 47 m/s"],
            ["Seismic Load", "IS 1893 Part 1", "Zone IV, Z = 0.24"],
            ["Steel Design", "IS 800:2007", "Grade E250 / E350"],
        ],
    )
    add_footer(p5, 5, total_pages)

    # ---------------- PAGE 6 ----------------
    p6 = doc.new_page(width=595, height=842)
    y = 64
    p6.insert_text((50, y), "14.2.1.3 Defects Liability Period and Warranty", fontsize=11, fontname="hebo")
    y += 18
    for line in [
        "The Defects Liability Period (DLP) shall be 24 (twenty-four) months from the date of",
        "Operational Acceptance Certificate. During this warranty period, the Contractor shall rectify",
        "all defects in civil or mechanical workmanship at zero cost to the Employer.",
    ]:
        p6.insert_text((50, y), line, fontsize=10)
        y += 15

    y += 20
    p6.insert_text((50, y), "Annexure-A Schedule of Payment Milestones", fontsize=11, fontname="hebo")
    y += 18
    for line in [
        "Terms of payment shall follow verified monthly progress billing against approved milestones:",
        "10% advance against BG, 70% upon supply and structural erection, 10% after commissioning,",
        "and 10% retention released upon successful completion of the Defects Liability Period.",
    ]:
        p6.insert_text((50, y), line, fontsize=10)
        y += 15
    add_footer(p6, 6, total_pages)

    # ---------------- PAGE 7 ----------------
    p7 = doc.new_page(width=595, height=842)
    y = 64
    p7.insert_text((50, y), "TS-07.01 Types of Doors & Windows", fontsize=11, fontname="hebo")
    y += 18
    for line in [
        "All doors and windows in the plant buildings shall conform to IS 2202 (Part 1) for flush",
        "shutters and IS 1948 for anodized aluminium windows. Fire-rated doors in switchgear and",
        "cable gallery zones shall achieve 2 hours fire rating per IS 3614 with panic hardware.",
    ]:
        p7.insert_text((50, y), line, fontsize=10)
        y += 15

    y += 14
    p7.insert_text((50, y), "Table 7.1: Schedule of Doors and Windows Types", fontsize=10, fontname="hebo")
    y += 22
    y = add_table(
        p7,
        x_cols=[54, 118, 255, 375],
        y_start=y,
        rows=[
            ["Mark", "Type Description", "Size (mm)", "Material & Standard"],
            ["D1", "Double Leaf Hollow Metal", "1800 x 2100 mm", "GI 1.6 mm / IS 3614 (2 hr)"],
            ["D2", "Solid Core Flush Door", "1000 x 2100 mm", "Teak Veneer / IS 2202"],
            ["W1", "Sliding Aluminium Window", "1500 x 1200 mm", "Powder Coated / IS 1948"],
            ["V1", "Fixed Louver Ventilator", "900 x 600 mm", "Anodized Aluminium"],
        ],
    )
    add_footer(p7, 7, total_pages)

    # ---------------- PAGE 8 ----------------
    p8 = doc.new_page(width=595, height=842)
    y = 64
    p8.insert_text((50, y), "TS-08.01 Finishing Schedule of Power House Building", fontsize=11, fontname="hebo")
    y += 18
    for line in [
        "Interior and exterior finishes for the Power House Building shall resist oil, dust, and",
        "thermal cycling. Epoxy floor coating in Turbine Hall shall be minimum 2 mm thick self-leveling.",
        "Control Room areas shall receive acoustic mineral fiber false ceiling and anti-static tiles.",
    ]:
        p8.insert_text((50, y), line, fontsize=10)
        y += 15

    y += 14
    p8.insert_text((50, y), "Table 8.1: Finishing Schedule - Power House Building", fontsize=10, fontname="hebo")
    y += 22
    y = add_table(
        p8,
        x_cols=[54, 175, 315, 445],
        y_start=y,
        rows=[
            ["Area / Room", "Flooring", "Wall Finish", "Ceiling Finish"],
            ["Turbine Hall", "2 mm Epoxy Screed", "Oil Resistant Paint", "Exposed Steel Primer"],
            ["Control Room", "Anti-static PVC", "Acrylic Emulsion", "Acoustic False Ceiling"],
            ["Switchgear Room", "Heavy Duty Vitrified", "Cement Primer", "12 mm Gypsum Board"],
            ["Battery Room", "Acid Resistant Tile", "Acid Proof Epoxy", "Epoxy Coated Plaster"],
        ],
    )
    add_footer(p8, 8, total_pages)

    doc.save(out_path)
    doc.close()
    print(f"Generated {out_path} ({out_path.stat().st_size:,} bytes, {total_pages} pages)")


def create_ntpc_header_test_pdf(out_path: Path) -> None:
    """Create a 5-page PDF with multi-line EPC/NTPC running headers and bottom footers across sub-sections."""
    doc = fitz.open()
    pages_data = [
        ("179 OF 340", "SUB-SECTION-D-01", "10.04.00 Structural Steel", "Structural steel (including embedded steel) shall be straight, sound, and free from defects.", "header"),
        ("180 OF 340", "SUB-SECTION-D-01", "10.04.01 Mild Steel", "Rolled sections and plates shall be of grade designation E350 conforming to IS 2062.", "header"),
        ("181 OF 340", "SUB-SECTION-D-01", "10.04.02 Medium and High Tensile Steel", "Plates beyond 12mm thickness and up to 40mm thickness shall be normalized rolled.", "header"),
        ("15 OF 340", "SUB-SECTION-D-01", "10.04.03 Foundation Anchor Bolts", "Anchor bolts for column bases shall use Grade E250 steel with double lock nuts.", "bottom_footer"),
        ("16 OF 340", "SUB-SECTION-D-02", "10.04.04 High Strength Friction Grip Bolts", "HSFG bolts of property class 8.8 or 10.9 shall comply with IS 3757 and IS 4000.", "bottom_footer"),
    ]
    for footer_pg, subsec, heading, body, layout in pages_data:
        p = doc.new_page(width=595, height=842)
        if layout == "header":
            p.insert_text((50, 42), "EPC PACKAGE FOR", fontsize=8.5, fontname="hebo")
            p.insert_text((320, 42), "TECHNICAL SPECIFICATION", fontsize=8.5, fontname="hebo")
            p.insert_text((50, 54), subsec, fontsize=8.5)
            p.insert_text((320, 54), "PAGE", fontsize=8.5)
            p.insert_text((50, 66), "PATRATU SUPER THERMAL POWER", fontsize=8.5)
            p.insert_text((320, 66), "SECTION-VI, PART-B", fontsize=8.5)
            p.insert_text((50, 78), "CIVIL WORKS", fontsize=8.5)
            p.insert_text((320, 78), footer_pg, fontsize=8.5, fontname="hebo")
            p.insert_text((50, 90), "STATION EXPANSION PHASE-I (3X 800MW)", fontsize=8.5)
            p.insert_text((320, 90), "BID DOC NO. CS--9585-001-2", fontsize=8.5)
            p.insert_text((50, 150), heading, fontsize=11, fontname="hebo")
            p.insert_text((50, 172), body, fontsize=10)
        else:
            p.insert_text((50, 72), heading, fontsize=11, fontname="hebo")
            p.insert_text((50, 96), body, fontsize=10)
            # Exact horizontal bottom footer reported by user (same Y across columns)
            p.insert_text((50, 780), f"EPC PACKAGE FOR  TECHNICAL SPECIFICATION  {subsec}  PAGE", fontsize=8)
            p.insert_text((50, 794), f"PATRATU SUPER THERMAL POWER  SECTION-VI, PART-B  CIVIL WORKS  {footer_pg}", fontsize=8)

    # Extra sparse vector divider page (no raster image, <12 chars) — must NOT trigger OCR
    p_div = doc.new_page(width=595, height=842)
    p_div.insert_text((250, 420), "PART-C", fontsize=14, fontname="hebo")

    doc.save(out_path)
    doc.close()
    print(f"Generated {out_path} ({out_path.stat().st_size:,} bytes, {len(pages_data)} pages)")


def create_scanned_image_pdf(out_path: Path) -> None:
    """Create a 2-page image-only scanned PDF (zero embedded text, light paper noise + table)."""
    src_doc = fitz.open()

    # Page 1: Title-case headings + engineering requirements
    p1 = src_doc.new_page(width=595, height=842)
    p1.draw_rect(fitz.Rect(0, 0, 595, 842), color=None, fill=(0.94, 0.94, 0.94))
    for i in range(45):
        px = 20 + (i * 97) % 555
        py = 25 + (i * 151) % 790
        p1.draw_rect(fitz.Rect(px, py, px + 1.5, py + 1.5), color=None, fill=(0.45, 0.45, 0.45))
    y = 74
    p1.insert_text((50, y), "Larkspur Substation Maintenance Specification", fontsize=14, fontname="hebo")
    y += 28
    p1.insert_text((50, y), "1. Structural Design Basis", fontsize=12, fontname="hebo")
    y += 20
    for line in [
        "All transformer foundations shall use M35 grade concrete conforming to IS 456.",
        "Minimum clear cover to main reinforcement in oil pits shall be 50 mm.",
        "Contractor shall inspect cable trench walls for waterproofing integrity.",
    ]:
        p1.insert_text((50, y), line, fontsize=11)
        y += 18
    p1.insert_text((480, 812), "Page 1 of 2", fontsize=9)

    # Page 2: Numbered heading + schedule table
    p2 = src_doc.new_page(width=595, height=842)
    p2.draw_rect(fitz.Rect(0, 0, 595, 842), color=None, fill=(0.95, 0.95, 0.95))
    y = 74
    p2.insert_text((50, y), "2. Maintenance Schedule", fontsize=12, fontname="hebo")
    y += 26
    add_table(
        p2,
        x_cols=[54, 155, 295, 430],
        y_start=y,
        rows=[
            ["Block", "Day", "Shutdown", "Maintenance Work"],
            ["Block A", "Mon 12 Oct", "09:00 - 13:00", "Tank cleaning"],
            ["Block B", "Tue 13 Oct", "10:00 - 14:00", "Pump inspection"],
        ],
    )
    p2.insert_text((480, 812), "Page 2 of 2", fontsize=9)

    # Rasterize pages to JPEG (zero text objects!) and assemble image-only PDF
    img_doc = fitz.open()
    for page in src_doc:
        pix = page.get_pixmap(dpi=180)
        img_bytes = pix.tobytes("jpeg", jpg_quality=88)
        img_page = img_doc.new_page(width=page.rect.width, height=page.rect.height)
        img_page.insert_image(img_page.rect, stream=img_bytes)
    src_doc.close()

    img_doc.save(out_path)
    img_doc.close()
    print(f"Generated {out_path} ({out_path.stat().st_size:,} bytes, 2 scanned image pages)")


if __name__ == "__main__":
    root = Path(__file__).resolve().parent
    create_test_spec(root / "test_spec.pdf")
    create_ntpc_header_test_pdf(root / "test_ntpc_spec.pdf")
    create_scanned_image_pdf(root / "test_scanned_spec.pdf")
