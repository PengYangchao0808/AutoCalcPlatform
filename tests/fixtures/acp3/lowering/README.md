# ACP3 lowering fixtures (A-PR4)

Single source of the ``ResearchPlan`` → ``WorkflowRecipe`` lowering corpus. Every
expected ``Recipe`` and every expected refusal record is stored **byte-exactly**
(canonical JSON: sorted keys, two-space indent, one trailing newline), so
determinism is pinned by data and not only by comparing the adapter against
itself.

```
../catalog/
  capability_catalog_snapshot.fixture.json   frozen capability catalog snapshot:
                                             content digest + platform-side
                                             provenance (retrieved_at / source /
                                             freshness); verified on load

positive/
  path-connectivity.plan.json    ResearchPlan of the structural evidence types
                                 (transition_state_geometry + imaginary_frequency)
  path-connectivity.recipe.json  expected Recipe (2 steps, both diagnostic-only)
  activation-energy.recipe.json  expected Recipe for the shipped activation-energy plan
                                 (the plan itself lives in ../research_plan/positive/)

negative/
  cases.json                                 manifest: case -> plan / catalog / refusal
  empty.capability_catalog_snapshot.json      verified snapshot with no capability (stale)
  tampered.capability_catalog_snapshot.json   snapshot whose declared digest is wrong
  installed-not-enabled.plan.json             step hinting an installed-but-disabled capability
  runtime-unavailable.plan.json               step hinting an enabled-but-unavailable capability
  validation-failure.plan.json                diagnostic-only step feeding a required step
  <case>.refusal.json                         expected canonical refusal record (with its gap list)
```

The two positive cases are the two frozen question types of the shipped rulepack:

* ``activation-energy`` uses ``../research_plan/positive/activation-energy.plan.json``
  verbatim;
* ``path-connectivity`` uses the plan compiled from the structural evidence types
  only. The shipped four-step path plan additionally requires an IRC integration
  in both directions, and the capability catalog declares **no** IRC capability —
  lowering it is the real refusal recorded as ``no-capability-for-irc-step``: its
  gap list names ``sp_3`` *and* ``sp_4``. The plan is not weakened anywhere: it is
  refused, which is why a second (smaller, fully resolvable) path plan exists for
  the positive direction.

Refusal records carry a ``gaps`` array — one entry per plan step whose capability
requirement nothing in the catalog satisfies (``step_id``,
``capability_requirement``, ``preferred_capability_ids``, the per-gap ``code``,
and the examined ``blocked_capability_ids`` / ``blocked_reasons``). The refusal
``code`` is the code of the first gap.

Snapshot provenance (``retrieved_at`` / ``source`` / ``freshness``) is
platform-side and **never** appears inside a produced ``Recipe``; the lowering
records only ``catalog_snapshot_digest`` in its own traceability record, and the
provenance is deliberately excluded from the content digest (re-fetching the same
catalog keeps the same digest).

Regeneration is done by hand through the canonical encoders
(``research_plan_to_json`` / ``Recipe.to_json`` / ``LoweringRefused.to_dict``)
when the contract intentionally changes, then re-run ``_build_fixtures.py``
(read-only integrity check) and ``tests/test_acp3_recipe_lowering.py``.

These fixtures are scientific-contract fixtures, not verified chemistry: a
lowered recipe states which declared capability a plan step resolves to and
proves nothing about any calculation. ``NOT_VERIFIED``: real provider execution,
scientific validation of any claim, and the parameter defaults a capability would
apply (the snapshot deliberately declares no parameter schema, so no step
carries invented ``parameters``).
