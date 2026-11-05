# ACP3 Chemical IR — unknown-state convention

The Chemical IR is a research-object layer. A value that an importer, a bond
perception step or an atom-mapping step could not derive **must stay unknown**.
Filling a hole with a plausible number turns a finding into fabricated science,
so the contract makes the hole explicit and refuses to coerce it later.

## One convention, used everywhere

| concrete value        | explicitly-unknown value                          |
| --------------------- | ------------------------------------------------- |
| `0`, `1`, `"aromatic"`| `{"unknown_reason": "<closed-set code>"}`          |

* The encoded unknown is **an object**, never `null`, never `0` and never a
  "singlet-like" fill. `null` is reserved for the ACP2 science contracts that
  already use it together with an `unknown_fields` declaration; the Chemical IR
  does not use `null` for an unknown scientific value.
* The reason is mandatory and comes from the closed set below.
* The Python-side single definition is
  `cccp.chemistry.ir.unknown.UNKNOWN_REASONS`; the JSON schemas repeat the same
  enum in `$defs.unknown_reason`.
* Code that needs a number must call
  `cccp.chemistry.ir.unknown.read_value(value, where)`; it raises
  `UnknownStateError` instead of returning `0`/`1`.

## Closed reason set

| reason                                | meaning                                                                 |
| ------------------------------------- | ----------------------------------------------------------------------- |
| `not_specified`                       | the source document simply does not state the value                     |
| `not_derived_from_bond_perception`    | no bond/charge perception was run or it produced no answer              |
| `charge_required`                     | the value cannot be derived before the charge is known                  |
| `unresolved_import`                   | the import referenced an artefact/atom it could not resolve             |
| `not_applicable`                      | the value does not apply in this state (e.g. `from_order` of a formed bond) |

Adding a reason is a contract change: update this document, both JSON schema
files, `UNKNOWN_REASONS` and the fixtures in the same commit.

## Where unknown values may appear

| field                                   | unknown allowed | notes                                                        |
| --------------------------------------- | --------------- | ------------------------------------------------------------ |
| `MolecularIR.charge`                    | yes             |                                                              |
| `MolecularIR.multiplicity`              | yes             | a concrete multiplicity next to an unknown charge is rejected |
| `MolecularIR.atoms[].isotope`           | yes             | unlabelled isotope is normally `not_specified`               |
| `MolecularIR.atoms[].formal_charge`     | yes             |                                                              |
| `MolecularIR.atoms[].radical_electrons` | yes             | usually `not_derived_from_bond_perception`                   |
| `MolecularIR.bonds[].order`             | yes             | only when bond perception was not run                        |
| `ReactionIR.atom_mapping[].product_uid` | yes             | an unresolved mapping target                                 |
| `ReactionIR.external_participants[].charge` | yes         | a solvent with no declared charge                            |
| `ReactionIR.bond_changes[].from_order` / `to_order` | yes  | `not_applicable` for formed/broken bonds                     |
| `ResearchIR.electronic_state`           | yes             | an explicitly unknown state is legal; a guessed singlet is not |

A missing required key is a **shape violation**, not an unknown: shape errors
are rejected by `reject_unknown_keys` / `require_keys` (closed-shape check).
An unknown value is a declared **scientific hole**; the two never collapse.

## Cross-field guards that keep unknowns honest

1. A concrete `multiplicity` with an explicitly unknown `charge` is rejected:
   the multiplicity cannot be derived from an unknown charge, so any integer is
   a filled guess ("unknown multiplicity encoded as singlet").
2. A concrete `charge`/`multiplicity` pair is checked against electron parity.
   A closed-shell electron count needs an odd multiplicity; an odd count needs
   an even multiplicity. A wrong fill is a coding error, never a legal state.
3. `ReactionIR` validates its charge ledger only when **every** declared
   partner charge is known. An unknown charge disables the check instead of
   silently treating the unknown as `0`; a balanced ledger that only balances
   because an external partner was dropped is rejected.
4. The codec never derives `Participant.charge` from a molecular IR. It is an
   explicit ledger projection; the molecular IR stays authoritative.

## Unresolved declarations

`ReactionIR.unresolved` and `ResearchIR.unresolved` are
`{"where": "<dotted field path>", "reason": "<code>"}` entries. They point at a
field whose value is explicitly unknown; they never replace the value and they
never stand in for a missing key.
