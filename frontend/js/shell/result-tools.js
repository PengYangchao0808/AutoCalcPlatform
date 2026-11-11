/* Result exports contain only the selected source projection. */
window.ACPResultTools = {
  download: function (name, content, type) {
    var url = URL.createObjectURL(new Blob([content], { type: type || "application/json" }));
    var link = document.createElement("a"); link.href = url; link.download = name;
    document.body.appendChild(link); link.click(); link.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  },
  energyCsv: function (view, task) {
    function cell(value) { return '"' + String(value == null ? "" : value).replace(/"/g, '""') + '"'; }
    var provenance = view.provenance || {};
    var raw = provenance.energySource || {};
    var rows = [["job_id", "attempt", "series", "label", "energy_kind", "unit", "method", "x", "value", "source"]];
    (view.series || []).forEach(function (series) {
      var original = (raw.series || []).filter(function (item) { return item.id === series.id; })[0] || {};
      (series.points || []).forEach(function (point) {
        rows.push([task.jobId, task.attempt, series.id, series.label, original.energy_kind || original.kind,
          series.unit, original.method_ref || original.method || (raw.provenance && raw.provenance.method_ref),
          point.x, point.y, JSON.stringify(provenance)]);
      });
    });
    return rows.map(function (row) { return row.map(cell).join(","); }).join("\n");
  },
  openModule: function (moduleId, title, deps, snapshot) {
    var entry = window.ACPNextModules && window.ACPNextModules[moduleId];
    if (!entry) throw new Error("结果模块未注册：" + moduleId);
    var dialog = document.createElement("dialog"); dialog.className = "acp-result-dialog";
    var heading = document.createElement("h2"); heading.id = "acp-result-dialog-title"; heading.textContent = title; dialog.appendChild(heading);
    dialog.setAttribute("aria-labelledby", heading.id);
    var close = document.createElement("button"); close.type = "button"; close.textContent = "返回计算结果";
    dialog.appendChild(close);
    var host = document.createElement("div"); host.className = "acp-result-dialog-body"; dialog.appendChild(host);
    var frozen = JSON.parse(JSON.stringify(snapshot));
    var instance = entry.factory(Object.assign({}, deps, {
      doc: document, client: deps.client || window.ACPClient,
      context: { getSnapshot: function () { return frozen; }, subscribe: function () { return function () {}; } },
      panel: { el: host, bodyEl: host, setState: function (state) { host.setAttribute("data-acp-state", state); }, reportError: function (error) { host.textContent = error.message; } }
    }));
    var unsubscribe = null;
    function dispose() {
      if (unsubscribe) { unsubscribe(); unsubscribe = null; }
      if (instance) { instance.dispose(); instance = null; }
      dialog.remove();
    }
    close.addEventListener("click", function () { dialog.close(); });
    dialog.addEventListener("close", dispose);
    if (deps.context && deps.context.subscribe) unsubscribe = deps.context.subscribe(function (next) {
      if (JSON.stringify([next.projectId, next.taskRef]) !== JSON.stringify([frozen.projectId, frozen.taskRef])) { dialog.close(); }
    });
    document.body.appendChild(dialog); dialog.showModal();
    Promise.resolve(instance.mount(host, frozen)).catch(function (error) { host.textContent = error.message; });
  },
  classicUrl: function (task, project) {
    var query = new URLSearchParams({ job: task.jobId, view: "energy" });
    if (task.attempt != null) query.set("attempt", String(task.attempt));
    if (project) query.set("project", project);
    var env = window.ACPShell && window.ACPShell.env;
    var base = env && env.apiBase ? env.apiBase() : "/api/v1";
    return base.replace(/\/api\/v1\/?$/, "/") + "?" + query.toString();
  }
};
