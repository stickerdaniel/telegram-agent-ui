import hashlib
import io
import tarfile
import urllib.request
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont

SOURCE = "https://github.com/liberationfonts/liberation-fonts/files/7261482/liberation-fonts-ttf-2.1.5.tar.gz"
SHA256 = "7191c669bf38899f73a2094ed00f7b800553364f90e2637010a69c0e268f25d0"
UNICODES = "U+0020-007E,U+00A1-00AC,U+00AE-00B6,U+00B8-017F,U+2010-2013,U+2015,U+2018-201F,U+2026,U+2039-203A,U+20AC"
FAMILY = "Label Sans"
TARGET = Path(__file__).parent.parent / "src" / "label"

archive = urllib.request.urlopen(SOURCE).read()
if hashlib.sha256(archive).hexdigest() != SHA256:
    raise SystemExit(f"{SOURCE} has another SHA-256 than {SHA256}")
files = tarfile.open(fileobj=io.BytesIO(archive))


def read(name: str) -> bytes:
    member = files.extractfile(f"liberation-fonts-ttf-2.1.5/{name}")
    if member is None:
        raise SystemExit(f"the archive holds no {name}")
    return member.read()


for style in ("Regular", "Bold"):
    font = TTFont(io.BytesIO(read(f"LiberationSans-{style}.ttf")), recalcTimestamp=False)
    options = subset.Options(hinting=False, notdef_outline=True, name_IDs=[0, 1, 2, 3, 4, 5, 6, 13, 14])
    cutter = subset.Subsetter(options)
    cutter.populate(unicodes=subset.parse_unicodes(UNICODES))
    cutter.subset(font)
    renamed = {1: FAMILY, 3: f"{FAMILY} {style}", 4: f"{FAMILY} {style}", 6: f"LabelSans-{style}"}
    for record in font["name"].names:
        if record.nameID in renamed:
            record.string = renamed[record.nameID]
    font.save(TARGET / f"label-sans-{style.lower()}.ttf")

(TARGET / "label-sans-license.txt").write_bytes(read("LICENSE"))
