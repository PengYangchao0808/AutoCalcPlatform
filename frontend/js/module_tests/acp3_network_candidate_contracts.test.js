/* CN-02 consumes the exact Python/science corpus. No chemical validation in UI. */
"use strict";
const fs = require("node:fs");
const path = require("node:path");

module.exports.register = async function (h) {
  const { test, assert, assertEq, loadScript, makeSandbox } = h;
  const corpus = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../../tests/fixtures/acp3/network/candidate-corpus.json"), "utf8"));
  function pageFor(item) {
    const page = JSON.parse(JSON.stringify(corpus.base_page));
    item.changes.forEach(change => {
      let target = page;
      change.path.slice(0, -1).forEach(key => { target = target[key]; });
      target[change.path.at(-1)] = JSON.parse(JSON.stringify(change.value));
    });
    return page;
  }
  for (const item of corpus.cases) {
    await test("CN-02 shared consumer: " + item.name, () => {
      const sandbox = makeSandbox();
      loadScript("js/client/chemistry-graph-query.js", sandbox);
      const page = pageFor(item);
      const before = JSON.stringify(page);
      let result, error;
      try { result = sandbox.ACPClient.chemistryGraph.parseSnapshotPage(page, item.context); }
      catch (caught) { error = caught; }
      assertEq(!error, item.expected.frontend, error && error.message);
      assertEq(JSON.stringify(page), before, "consumer never rewrites scientific data");
      if (!item.expected.frontend) {
        assertEq(error.acpShell.code, "E_SNAPSHOT");
        return;
      }
      assertEq(result.scientific_validation, "producer_required");
      assertEq(result.page.science.steps[0].claims.length, 2, "no winning-claim collapse");
      assertEq(result.page.tasks.length, 3);
      assertEq(result.page.science.memberships.length, 2, "three tasks are not three conformers");
      assert(result.page.graph.edges.some(edge => edge.edge_id === "p0"), "folding retains the original edge");
    });
  }
};
