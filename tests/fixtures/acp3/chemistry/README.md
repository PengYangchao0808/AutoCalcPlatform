# ACP3 chemistry fixtures

Single source for the ACP3 Chemical IR corpus; the B line reads these files by
path (they are not copied into the package).

## positive/

- `molecular-ir.json` — canonical molecular IR for ethene (6 atoms, 5 bonds,
  charge 0 / multiplicity 1, unknown isotope + unknown radical electrons).
- `reaction-ir.json` — two-endpoint reaction IR with atom mapping, one UNKNOWN
  mapping target, one `order_change` + one `formed` bond change, and an open
  system expressed through external participants (H+ and a solvent).
- `research-ir.json` — research IR reusing the ACP2 Question /
  ComparisonConditions contracts, one competing hypothesis, one stopping rule
  and an explicitly UNKNOWN electronic state.
- `open-system-charge-balanced.reaction-ir.json` (A-PR2) — an OPEN system that
  only balances with its external partner: ammonium (+1) gives ammonia (0) plus
  an external H+ (`side: "product"`). Without the proton both the charge ledger
  (reactants +1 vs products 0) and the hydrogen ledger are off, so the semantic
  layer reports errors instead of a balanced equation.

## negative/

Files here are rejected either by the IR codec (listed in `_build_fixtures.py`)
or by the semantic layer (`*.semantic.*.json`, which decode on purpose and are
rejected with the codes asserted in `tests/test_cccp_chemistry_semantic.py`).

- `stale-revision.molecular-ir.json` — `revision: 0` (stale/unset) must be
  rejected, not read as a first revision.
- `unknown-multiplicity-as-singlet.molecular-ir.json` — charge is explicitly
  UNKNOWN while multiplicity is filled with `1`; the fill must be rejected as a
  coding error, never silently accepted.
- `charge-imbalance.reaction-ir.json` — the charge ledger (reactant +0 vs
  product side +1 after the external proton) does not balance.
- `missing-atom-mapping.reaction-ir.json` — a bond change references an
  `atom_uid` with no atom-mapping entry; the mapping is incomplete.
- `unknown-field.molecular-ir.json` — an undeclared extra key
  (`revision_note`) is rejected by the closed-shape check.

### semantic negatives (A-PR2)

- `unknown-charge.semantic.molecular-ir.json` — a well-formed methyl IR whose
  charge and multiplicity are both explicitly UNKNOWN: the semantic layer must
  warn and claim no parity, never read the hole as a singlet or as `0`.
- `unmapped-atom.semantic.reaction-ir.json` — a well-formed reaction whose atom
  mapping covers only two of the atoms and whose only `unresolved` declaration
  names a ghost `atom_uid`; mapping coverage is an error while the ghost
  declaration is a warning.
- `underdeclared-research.semantic.research-ir.json` — a well-formed research IR
  with no required evidence types, a hypothesis that declares nothing that would
  refute it, and an `unresolved` path that resolves to no field: three warnings,
  no error.
