#!/usr/bin/env python3
"""
Independent check of site-facts-canonical-json/1 (contract section 7.1, canonical number rule).

Reads the fixed test-vector document, canonicalizes it with an implementation that shares nothing with the TypeScript one
(only json.loads and this file), and prints the canonical text and the SHA-256 of the document with its own `sha256` key
removed. Run it, compare with `canonical-vector.expected.json`; `--write` regenerates that file.

    python3 scripts/site-facts-canonical-check.py            # verify against the expected file
    python3 scripts/site-facts-canonical-check.py --write    # write the expected file

Rules (identical to the TypeScript canonicalizer):
  - UTF-8, no whitespace outside strings; strings as JSON with only the required escapes (ensure_ascii=False).
  - Object keys sorted by Unicode code point (Python's native str order), at every depth. Array order kept.
  - NUMBERS are written as ECMAScript Number::toString does (RFC 8785 section 3.2.2.3), which Python's json.dumps does NOT:
    shortest round-trip digits; integral values with no ".0" (5.0 -> 5); negative zero -> 0; plain decimal when
    1e-6 <= |x| < 1e21, otherwise exponent form with a sign and no padding (1e-7 -> 1e-7, 1e21 -> 1e+21).
  - NaN and infinities are an error.
"""
import hashlib
import json
import math
import sys
from decimal import Decimal
from pathlib import Path

HERE = Path(__file__).resolve().parent
FIXTURES = HERE.parent / "artifacts" / "api-server" / "src" / "lib" / "siteFacts" / "fixtures"


def es_number(x) -> str:
    if isinstance(x, bool):
        raise TypeError("bool is not a number")
    if isinstance(x, int):
        x = float(x)  # a JSON integer is read as the nearest double, as JSON.parse does
    if not math.isfinite(x):
        raise ValueError("non-finite number")
    if x == 0:
        return "0"
    sign = "-" if x < 0 else ""
    digits_t = Decimal(repr(abs(x))).as_tuple()
    digits = "".join(map(str, digits_t.digits)).rstrip("0") or "0"
    # position of the decimal point relative to the start of `digits` (ECMAScript's n)
    n = len(digits_t.digits) + digits_t.exponent
    k = len(digits)
    if k <= n <= 21:
        body = digits + "0" * (n - k)
    elif 0 < n <= 21:
        body = digits[:n] + "." + digits[n:]
    elif -6 < n <= 0:
        body = "0." + "0" * (-n) + digits
    else:
        e = n - 1
        exp = ("e+" if e >= 0 else "e-") + str(abs(e))
        body = digits[0] + ("." + digits[1:] if k > 1 else "") + exp
    return sign + body


def canonical(v) -> str:
    if v is None:
        return "null"
    if v is True:
        return "true"
    if v is False:
        return "false"
    if isinstance(v, (int, float)):
        return es_number(v)
    if isinstance(v, str):
        return json.dumps(v, ensure_ascii=False)
    if isinstance(v, list):
        return "[" + ",".join(canonical(i) for i in v) + "]"
    if isinstance(v, dict):
        return "{" + ",".join(json.dumps(k, ensure_ascii=False) + ":" + canonical(v[k]) for k in sorted(v)) + "}"
    raise TypeError(type(v))


def document_sha256(doc: dict) -> tuple[str, str]:
    body = {k: v for k, v in doc.items() if k != "sha256"}
    text = canonical(body)
    return text, hashlib.sha256(text.encode("utf-8")).hexdigest()


def main() -> int:
    doc = json.loads((FIXTURES / "canonical-vector.json").read_text(encoding="utf-8"))
    text, digest = document_sha256(doc)
    expected_path = FIXTURES / "canonical-vector.expected.json"
    if "--write" in sys.argv:
        expected_path.write_text(json.dumps({"canonical": text, "sha256": digest}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print("wrote", expected_path)
    expected = json.loads(expected_path.read_text(encoding="utf-8"))
    ok = expected["canonical"] == text and expected["sha256"] == digest
    print(digest)
    print("OK: matches the expected canonical text and sha256" if ok else "MISMATCH against canonical-vector.expected.json")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
