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

## negative/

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
