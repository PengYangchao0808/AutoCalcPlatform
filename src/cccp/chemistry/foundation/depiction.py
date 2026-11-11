"""Neutral prepared depiction and a passive SVG drawing profile."""

from __future__ import annotations

import re
from dataclasses import dataclass
from xml.etree import ElementTree

DEPICTION_RULE = "rdkit-2d-svg-v1"
_NAMESPACE = "{http://www.w3.org/2000/svg}"
_PATH = re.compile(r"[MmZzLlHhVvCcSsQqTtAaEe0-9.,+\- \t\r\n]+")
_STYLE_NAMES = frozenset(
    {
        "fill",
        "fill-rule",
        "fill-opacity",
        "stroke",
        "stroke-width",
        "stroke-linecap",
        "stroke-linejoin",
        "stroke-miterlimit",
        "stroke-opacity",
        "opacity",
        "stroke-dasharray",
    }
)
_STYLE_VALUE = re.compile(
    r"(?:#[0-9a-fA-F]{6}|none|evenodd|nonzero|butt|round|square|miter|bevel|[-+0-9., ]+(?:px)?)"
)


@dataclass(frozen=True)
class MolecularDepiction:
    """Prepared illustration of one supplied isomeric connectivity graph."""

    svg: str
    renderer_version: str
    rule: str = DEPICTION_RULE


def passive_svg(value: str) -> str:
    """Rebuild only the fixed drawing vocabulary, dropping renderer annotations."""
    if len(value) > 100_000 or "<!" in value.replace("<!-- END OF HEADER -->", ""):
        raise ValueError("SVG exceeds the depiction profile")
    try:
        root = ElementTree.fromstring(value)
    except ElementTree.ParseError as exc:
        raise ValueError("invalid depiction XML") from exc
    if root.tag != _NAMESPACE + "svg" or not len(root) or len(root) > 1500:
        raise ValueError("invalid depiction root")
    if set(root.attrib) - {
        "version",
        "baseProfile",
        "{http://www.w3.org/XML/1998/namespace}space",
        "width",
        "height",
        "viewBox",
    }:
        raise ValueError("unsupported depiction root attribute")
    out = ElementTree.Element(
        "svg",
        {
            "xmlns": "http://www.w3.org/2000/svg",
            "viewBox": "0 0 216 136",
            "width": "216",
            "height": "136",
        },
    )
    for element in root:
        if element.tag != _NAMESPACE + "path" or len(element):
            raise ValueError("unsupported depiction element")
        attributes = {}
        for key, item in element.attrib.items():
            if key == "class" and re.fullmatch(r"(?:[A-Za-z0-9 -]+)", item):
                continue
            if key == "d" and _PATH.fullmatch(item):
                attributes[key] = item
            elif key == "fill" and re.fullmatch(r"#[0-9a-fA-F]{6}|none", item):
                attributes[key] = item
            elif key == "style":
                declarations = [part.strip() for part in item.split(";") if part.strip()]
                for declaration in declarations:
                    property_name, separator, property_value = declaration.partition(":")
                    if (
                        not separator
                        or property_name not in _STYLE_NAMES
                        or not _STYLE_VALUE.fullmatch(property_value)
                    ):
                        raise ValueError("unsupported depiction style")
                attributes[key] = ";".join(declarations)
            else:
                raise ValueError("unsupported depiction attribute")
        ElementTree.SubElement(out, "path", attributes)
    if not any(element.tag == "path" and element.get("d") for element in out):
        raise ValueError("depiction contains no drawn paths")
    return ElementTree.tostring(out, encoding="unicode")
