"""Depiction provenance and passive SVG regression checks."""

from __future__ import annotations

import pytest

from acp.api.chemistry_depictions import prepare_depiction
from cccp.chemistry.foundation import rdkit_provider
from cccp.chemistry.foundation.depiction import passive_svg
from cccp.chemistry.foundation.errors import FoundationUnavailable


def test_refusals_keep_source_and_do_not_invent_a_drawing(monkeypatch: pytest.MonkeyPatch) -> None:
    identity = {
        "identity_key": "mol_a",
        "canonical_smiles": "CCO",
        "charge": 0,
        "multiplicity": 1,
        "scheme": "mol_identity_v1",
        "project_id": "p",
    }
    digest = "sha256:" + "a" * 64
    source = {
        "project_id": "p",
        "molecule_identity_key": "mol_a",
        "source_uid": "ss_a",
        "content_checksum": digest,
    }

    def missing() -> None:
        raise FoundationUnavailable("backend_not_importable")

    monkeypatch.setattr(rdkit_provider, "_backend", missing)
    for changed_identity, changed_source, checksum, expected in (
        (identity, source, digest, "provider_unavailable"),
        ({**identity, "canonical_smiles": ""}, source, digest, "unknown_topology"),
        (identity, {**source, "role": "TS"}, digest, "ts_not_applicable"),
        (identity, source, None, "source_unavailable"),
    ):
        depiction = prepare_depiction(changed_identity, changed_source, verified_checksum=checksum)
        assert depiction.state == expected
        assert depiction.svg is None
        assert depiction.structure_checksum == digest


def test_passive_profile_rejects_external_style_and_active_elements() -> None:
    svg = '<svg xmlns="http://www.w3.org/2000/svg">{}</svg>'
    for content in (
        '<path d="M 0,0 L 10,10" style="fill:url(https://example.invalid/a)"/>',
        '<path d="M 0,0 L 10,10" onclick="alert(1)"/>',
        '<animate attributeName="href" to="https://example.invalid/a"/>',
    ):
        with pytest.raises(ValueError):
            passive_svg(svg.format(content))


def test_stereoisomers_have_distinct_drawings() -> None:
    provider = rdkit_provider.RDKitFoundation()
    first = provider.depict_smiles("C[C@H](O)F", charge=0)
    other = provider.depict_smiles("C[C@@H](O)F", charge=0)
    assert first.svg != other.svg
    assert passive_svg(first.svg) == first.svg
