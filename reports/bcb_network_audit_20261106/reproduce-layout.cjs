// Run from repository root: node reports/bcb_network_audit_20261106/reproduce-layout.cjs
// Real bundled Cytoscape, headless. This does not assert browser pixel layout.
const fs = require('node:fs');
const vm = require('node:vm');
global.window = {};
vm.runInThisContext(fs.readFileSync('frontend/js/modules/reaction-network/module.js', 'utf8'));
const api = window.ACPNextReactionNetwork;
const payload = JSON.parse(fs.readFileSync('reports/bcb_network_audit_20261106/live-graph.json', 'utf8'));
const graph = api.groupGraph(api.mapGraphPayload(payload));
const layout = api.layoutLayered(graph);
const cytoscape = require('../../frontend/js/vendor/cytoscape-3.34.4.min.js');
for (const preset of [false, true]) {
  const options = { headless: true, styleEnabled: true,
    elements: api.layeredElements(graph, layout, { presentation: 'main' }) };
  if (preset) options.layout = { name: 'preset' };
  const cy = cytoscape(options);
  console.log(JSON.stringify({ preset, nodes: cy.nodes().map(n => ({
    id: n.id(), layer: n.data('layer'), x: n.position('x'), y: n.position('y')
  })) }));
  cy.destroy();
}
