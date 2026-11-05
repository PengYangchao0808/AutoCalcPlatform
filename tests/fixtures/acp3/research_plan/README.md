# ACP3 research-plan fixtures (A-PR3)

Single source of the Chemical Compiler fixture corpus. The expected plan JSON is
stored **byte-exactly** (canonical JSON: sorted keys, two-space indent, one
trailing newline), so determinism is pinned by data and not only by comparing a
compiler against itself.

```
positive/
  path-connectivity.research-ir.json   ResearchIR: path_connectivity, unknown electronic state
  path-connectivity.plan.json          expected ResearchPlan (diagnostics + diagnostic-only steps)
  activation-energy.research-ir.json   ResearchIR: activation_energy, concrete singlet state
  activation-energy.plan.json          expected ResearchPlan (no diagnostics)
negative/
  missing-required-evidence.research-ir.json   IRC required without its prerequisites
  missing-required-evidence.refusal.json       expected refusal record
  unknown-electronic-state.research-ir.json    barrier asked with an explicitly unknown state
  unknown-electronic-state.refusal.json        expected refusal record
```

Regenerate only through the canonical codec (`research_ir_to_json` /
`research_plan_to_json`) when the contract intentionally changes, then re-run
`_build_fixtures.py` (read-only integrity check) and
`tests/test_acp3_research_plan_compiler.py`.

These fixtures are scientific-contract fixtures, not verified chemistry: a
compiled plan states capability requirements and scientific constraints, and
proves nothing about any calculation.
