/* Global project scope. Selected project is WorkspaceContext.projectId; this module only owns the fetched option list.
 * Contract: existing GET /api/v1/projects -> { projects: [{ project_id, name, ... }] }, already
 * filtered by the verified server identity. There is no polling and no second project state. */
window.ACPShell = window.ACPShell || {};
ACPShell.projectSwitcher = (function () {
  "use strict";
  var initialized = false, context = null, request = null, i18n = null;
  var button = null, popover = null, nameEl = null, search = null, statusEl = null, listEl = null, retry = null, refreshBtn = null;
  var projects = [], state = "idle", error = null, loading = null, opener = null, filter = "";
  var projectListeners = [];
  function subscribeProjects(callback) {
    projectListeners.push(callback);
    return function() { projectListeners = projectListeners.filter(function(fn) { return fn !== callback; }); };
  }
  function doc() { return ACPShell.env ? ACPShell.env.doc() : document; }
  function t(key) { try { return i18n ? i18n.t(key) : key; } catch (e) { return key; } }
  function tx(key, fallback, vars) { var v = t(key); if (!v || v === key) v = fallback; if (vars) Object.keys(vars).forEach(function (k) { v = v.split("{" + k + "}").join(String(vars[k])); }); return v; }
  function currentId() { try { var s = context.getSnapshot(); return s && s.projectId ? String(s.projectId) : ""; } catch (e) { return ""; } }
  function currentLabel() {
    var id = currentId();
    if (!id) return tx("shell.project.all", "全部项目");
    if (state === "loading") return id;
    for (var i = 0; i < projects.length; i += 1) if (String(projects[i].project_id) === id) return String(projects[i].name || projects[i].project_id);
    return id + " （不可见）";
  }
  function syncButton() {
    if (!nameEl) return;
    nameEl.textContent = currentLabel();
    if (button) {
      button.title = currentLabel();
      button.setAttribute("aria-label", "当前项目：" + currentLabel());
    }
  }
  function el(tag, cls, text) { var n = doc().createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function message(kind, text) {
    if (!statusEl) return;
    statusEl.hidden = !text;
    statusEl.className = "acp-project-status is-" + kind;
    statusEl.textContent = text || "";
  }
  function option(id, label, description) {
    var b = el("button", "acp-project-option", "");
    b.type = "button"; b.setAttribute("role", "option"); b.setAttribute("data-project-id", id || "");
    var text = el("span", "acp-project-option-copy");
    text.appendChild(el("strong", "", label));
    if (description) text.appendChild(el("small", "", description));
    b.appendChild(text);
    var on = (id || "") === currentId();
    b.setAttribute("aria-selected", on ? "true" : "false");
    if (on) b.setAttribute("aria-current", "true");
    b.addEventListener("click", function () { select(id); });
    b.addEventListener("keydown", function (e) {
      var options = Array.prototype.slice.call(listEl.querySelectorAll("[role='option']")), index = options.indexOf(b), next = null;
      if (e.key === "ArrowDown") next = (index + 1) % options.length;
      else if (e.key === "ArrowUp") next = (index - 1 + options.length) % options.length;
      else if (e.key === "Home") next = 0;
      else if (e.key === "End") next = options.length - 1;
      else if (e.key === "Escape") { e.preventDefault(); close(); return; }
      if (next == null) return;
      e.preventDefault(); options[next].focus();
    });
    return b;
  }
  function renderList() {
    if (!listEl) return;
    listEl.replaceChildren();
    var q = filter.trim().toLowerCase();
    var allLabel = tx("shell.project.all", "全部项目");
    var allVisible = !q || allLabel.toLowerCase().indexOf(q) !== -1;
    if (allVisible) listEl.appendChild(option("", allLabel, tx("shell.project.visible_all", "当前身份可见的全部项目")));
    projects.forEach(function (project) {
      var id = String(project.project_id || "");
      var name = String(project.name || id);
      if (!id || (q && name.toLowerCase().indexOf(q) === -1 && id.toLowerCase().indexOf(q) === -1)) return;
      listEl.appendChild(option(id, name, String(project.project_id || "")));
    });
    if (!listEl.children.length) {
      message("empty", q ? "没有匹配的项目" : tx("shell.project.empty", "当前身份没有可用项目。"));
    } else if (!projects.length) {
      message("empty", tx("shell.project.empty", "当前身份没有可用项目。"));
    } else if (state === "ready") message("", "");
  }
  function refresh() {
    if (!request) { state = "error"; error = new Error("项目接口不可用"); render(); return Promise.resolve([]); }
    if (loading) return loading;
    state = "loading"; error = null; message("loading", tx("shell.project.loading", "正在读取项目…"));
    if (retry) retry.hidden = true;
    loading = Promise.resolve(request("/projects", { method: "GET" })).then(function (body) {
      if (!body || !Array.isArray(body.projects)) throw new Error("项目列表响应缺少 projects[]");
      projects = body.projects.filter(function (p) { return p && p.project_id != null && String(p.project_id); });
      state = "ready"; loading = null; render(); projectListeners.slice().forEach(function(fn) { fn(); }); return projects;
    }).catch(function (e) {
      loading = null; state = "error"; error = e || new Error("项目列表读取失败"); render(); return projects;
    });
    return loading;
  }
  function render() {
    syncButton();
    if (refreshBtn) refreshBtn.disabled = state === "loading";
    if (!listEl) return;
    if (state === "loading") { listEl.replaceChildren(); message("loading", tx("shell.project.loading", "正在读取项目…")); if (retry) retry.hidden = true; return; }
    if (state === "error") {
      listEl.replaceChildren();
      var code = error && error.status;
      var text = code === 401 || code === 403 ? tx("shell.project.forbidden", "无权查看项目列表。") : tx("shell.project.load_failed", "项目列表加载失败：{message}", { message: (error && error.message) || "未知错误" });
      message("error", text);
      if (retry) retry.hidden = false;
      return;
    }
    if (state === "ready") { if (!projects.length) message("empty", tx("shell.project.empty", "当前身份没有可用项目。")); else message("", ""); renderList(); }
  }
  function select(id) {
    var next = id ? String(id) : null;
    if (next !== (currentId() || null)) {
      var nav = ACPShell.researchNavigation;
      if (nav && nav.requestProjectSwitch) {
        var result = nav.requestProjectSwitch(next, { source: "project-switcher" });
        if (!result.ok) return;
      } else context.setFocus({ projectId: next }, "project-switcher");
    }
    var navigation = ACPShell.researchNavigation;
    if (next && navigation && navigation.isGuide() && ACPShell.commands) {
      ACPShell.commands.switchSurface("chemical-network");
    }
    close(true);
  }
  function open(trigger) {
    if (!popover || !button) return;
    setOpen(true); opener = trigger || button;
    if (filter) { filter = ""; if (search) search.value = ""; }
    render();
    if (state === "idle") refresh();
    if (search && search.focus) search.focus();
  }
  function setOpen(open) {
    if (!popover || !button) return;
    popover.hidden = !open;
    button.setAttribute("aria-expanded", open ? "true" : "false");
  }
  function close(restore) {
    if (!popover || popover.hidden) return;
    setOpen(false);
    if (restore !== false && opener && opener.focus) opener.focus();
    opener = null;
  }
  function onContext() { syncButton(); if (!popover || popover.hidden) return; renderList(); }
  function init(options) {
    if (initialized) return; initialized = true;
    options = options || {}; context = options.context; request = options.request; i18n = options.i18n || ACPShell.i18n;
    button = doc().getElementById("acp-project-btn"); popover = doc().getElementById("acp-project-popover");
    nameEl = doc().getElementById("acp-project-name"); search = doc().getElementById("acp-project-search");
    statusEl = doc().getElementById("acp-project-status"); listEl = doc().getElementById("acp-project-list"); retry = doc().getElementById("acp-project-retry"); refreshBtn = doc().getElementById("acp-project-refresh");
    if (!button || !popover || !listEl || !context) return;
    button.addEventListener("click", function (e) {
      e.stopPropagation();
      if (doc().getElementById("acp-guide")) { managementPage(); return; }
      if (!popover.hidden) close(); else {
        if (ACPShell.topbar && ACPShell.topbar.closeMenus) ACPShell.topbar.closeMenus(false);
        open(button);
      }
    });
    if (search) search.addEventListener("input", function () { filter = String(search.value || ""); renderList(); });
    if (search) search.addEventListener("keydown", function (e) {
      if (e.key === "ArrowDown") { var first = listEl.querySelector("[role='option']"); if (first) { e.preventDefault(); first.focus(); } }
    });
    if (retry) retry.addEventListener("click", function () { refresh(); });
    if (refreshBtn) refreshBtn.addEventListener("click", function () { refresh(); });
    popover.addEventListener("keydown", function (e) {
      if (e.key === "Escape") { e.preventDefault(); close(); return; }
      if (e.key !== "Tab") return;
      var items = Array.prototype.slice.call(popover.querySelectorAll("button:not([disabled]):not([hidden]), input:not([disabled]), [tabindex='0']"));
      if (!items.length) return;
      var first = items[0], last = items[items.length - 1], active = doc().activeElement;
      if (e.shiftKey && active === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
    });
    doc().addEventListener("click", function (e) {
      var target = e.target, cur = target, inside = false;
      while (cur) { if (cur === popover || cur === button) { inside = true; break; } cur = cur.parentNode; }
      if (!inside) close(false);
    });
    syncButton();
    try { context.subscribe(onContext); } catch (e) { /* host context is mandatory; callback unavailable is non-fatal */ }
    doc().addEventListener("acp:langchange", function () { syncButton(); render(); });
    doc().addEventListener("keydown", function(e) {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && String(e.key).toLowerCase() === "n") {
        e.preventDefault(); if (!e.repeat) createPage();
      }
    });
    refresh();
  }
  var pageCleanup = null, visits = Object.create(null);
  function readVisits() {
    try { visits = JSON.parse(window.localStorage.getItem("acp-project-visits") || "{}") || {}; } catch (err) { visits = {}; }
  }
  function recentProjects() {
    readVisits();
    return projects.filter(function(p) { return !(p.settings || {}).archived; }).sort(function(a,b) {
      return (visits[b.project_id] || 0) - (visits[a.project_id] || 0) || String(b.updated_at || "").localeCompare(String(a.updated_at || ""));
    }).slice(0, 3);
  }
  function formatProjectTime(value) {
    var date = new Date(value);
    if (!value || !Number.isFinite(date.getTime())) return "暂无访问记录";
    var elapsed = Date.now() - date.getTime();
    if (elapsed >= 0 && elapsed < 60000) return "刚刚";
    if (elapsed >= 60000 && elapsed < 3600000) return Math.floor(elapsed / 60000) + " 分钟前";
    function pad(n) { return String(n).padStart(2, "0"); }
    return pad(date.getMonth() + 1) + "-" + pad(date.getDate()) + " " + pad(date.getHours()) + ":" + pad(date.getMinutes());
  }
  function writeProject(path, method, body) {
    return request(path, {method: method, headers: {"Content-Type": "application/json"}, body: JSON.stringify(body)});
  }
  function attachPage(page) {
    var moved = ACPShell.commands.goHome();
    if (moved && moved.ok === false) return false;
    if (pageCleanup) pageCleanup();
    var host = doc().getElementById("acp-guide"), children = Array.prototype.slice.call(host.children), hidden = children.map(function(n) { return n.hidden; });
    children.forEach(function(n) { n.hidden = true; }); host.appendChild(page);
    pageCleanup = function() { host.removeAttribute("data-project-page"); if (page.parentNode) page.parentNode.removeChild(page); children.forEach(function(n,i) { n.hidden = hidden[i]; }); pageCleanup = null; };
    return true;
  }
  function openProject(id, drawing) {
    if (ACPShell.rphPSnapshot && ACPShell.rphPSnapshot.source && ACPShell.rphPSnapshot.source.isActive()) {
      ACPShell.rphPSnapshot.source.deactivate();
    }
    var nav = ACPShell.researchNavigation;
    var result = nav.requestProjectSwitch(id, {source: "project-page"});
    if (result && !result.ok) return;
    readVisits(); visits[id] = Date.now();
    try { window.localStorage.setItem("acp-project-visits", JSON.stringify(visits)); } catch (err) { /* optional ordering */ }
    projectListeners.slice().forEach(function(fn) { fn(); });
    if (pageCleanup) pageCleanup();
    ACPShell.commands.switchSurface(drawing ? "research-canvas" : "chemical-network");
  }
  function managementPage() {
    var page = el("section", "acp-project-page"), heading = el("h1", "", "项目管理"), tools = el("div", "acp-project-page-tools"), query = el("input"), add = el("button", "acp-primary", "+ 新建项目"), importRph = el("button", "acp-ghost", "导入 RPH 结果"), home = el("button", "acp-ghost", "← 返回首页"), filters = el("div", "acp-segmented"), status = el("p"), list = el("div", "acp-project-page-list"), showArchived = false;
    query.type = "search"; query.placeholder = "搜索项目名称或备注"; query.setAttribute("aria-label", "搜索项目"); status.setAttribute("role", "status");
    filters.setAttribute("role", "group"); filters.setAttribute("aria-label", "项目状态");
    var active = el("button", "", "活跃项目"), archived = el("button", "", "已归档");
    [active, archived].forEach(function(b, i) { b.type = "button"; filters.appendChild(b); b.addEventListener("click", function() { showArchived = !!i; draw(); }); });
    page.appendChild(home); page.appendChild(heading); page.appendChild(tools); [query, filters, importRph, add].forEach(function(n) { tools.appendChild(n); }); page.appendChild(status); page.appendChild(list);
    if (!attachPage(page)) return;
    page.parentNode.setAttribute("data-project-page", "true");
    home.addEventListener("click", function() { if (pageCleanup) pageCleanup(); }); add.addEventListener("click", createPage);
    importRph.type = "button";
    importRph.addEventListener("click", function() {
      if (window.ACPRphPSnapshotSource && typeof window.ACPRphPSnapshotSource.openPicker === "function") {
        window.ACPRphPSnapshotSource.openPicker();
      }
    });
    readVisits();
    function reload() { status.textContent = "正在读取项目…"; return refresh().then(function() { if (state === "error") status.textContent = error.message; else draw(); }); }
    function edit(project) {
      var form = el("form", "acp-project-create"), fields = {};
      [["name", "项目名称", project.name], ["description", "简短备注", project.description]].forEach(function(spec) { var label = el("label", "", spec[1]), input = el("input"); input.value = spec[2] || ""; label.appendChild(input); form.appendChild(label); fields[spec[0]] = input; });
      fields.name.required = true;
      var actions = el("div", "acp-dialog-actions"), save = el("button", "acp-primary", "保存修改"), cancel = el("button", "acp-ghost", "取消"); save.type = "submit"; cancel.type = "button"; actions.appendChild(cancel); actions.appendChild(save); form.appendChild(actions); list.replaceChildren(form); cancel.addEventListener("click", draw);
      form.addEventListener("submit", function(e) { e.preventDefault(); if (!fields.name.value.trim()) return; save.disabled = true; writeProject("/projects/" + encodeURIComponent(project.project_id), "PATCH", {name: fields.name.value.trim(), description: fields.description.value}).then(reload).catch(function(err) { status.textContent = err.message; save.disabled = false; }); }); fields.name.focus();
    }
    function draw() {
      if (!page.parentNode) return; list.replaceChildren(); var q = query.value.trim().toLowerCase();
      active.setAttribute("aria-pressed", String(!showArchived)); archived.setAttribute("aria-pressed", String(showArchived));
      var matches = projects.filter(function(p) { return !!(p.settings || {}).archived === showArchived && (!q || [p.name, p.description].join(" ").toLowerCase().indexOf(q) >= 0); });
      matches.sort(function(a,b) { return (visits[b.project_id] || 0) - (visits[a.project_id] || 0) || String(b.updated_at || "").localeCompare(String(a.updated_at || "")); });
      matches.forEach(function(p) {
        var rphMeta = p.settings && p.settings.rph ? p.settings.rph : null;
        var isRph = (Array.isArray(p.tags) && p.tags.indexOf("rph") !== -1) || !!rphMeta;
        var badgeLabel = showArchived ? "已归档"
          : (rphMeta && rphMeta.species_count ? ("RPH · " + rphMeta.species_count + " 物种") : (isRph ? "RPH 项目" : "项目工作区"));
        var row = el("div", "acp-project-page-row"), open = el("button", "acp-project-open", p.name), copy = el("div", "acp-project-copy"), summary = el("span", "acp-badge", badgeLabel), updated = el("time", "", formatProjectTime(visits[p.project_id] || p.updated_at)), editButton = el("button", "acp-icon-button", "✎"), archive = el("button", "acp-icon-button", showArchived ? "↶" : "▣");
        updated.setAttribute("datetime", new Date(visits[p.project_id] || p.updated_at).toJSON() || "");
        editButton.setAttribute("aria-label", "重命名或编辑备注：" + p.name); archive.setAttribute("aria-label", (showArchived ? "取消归档：" : "归档：") + p.name); editButton.title = "重命名 / 编辑备注"; archive.title = showArchived ? "取消归档" : "归档";
        copy.appendChild(open); copy.appendChild(summary); if (p.description) copy.appendChild(el("small", "", p.description));
        [copy, updated, editButton, archive].forEach(function(n) { row.appendChild(n); }); list.appendChild(row);
        row.addEventListener("click", function() { openProject(p.project_id, false); });
        editButton.addEventListener("click", function(e) { e.stopPropagation(); edit(p); });
        archive.addEventListener("click", function(e) { e.stopPropagation(); archive.disabled = true; writeProject("/projects/" + encodeURIComponent(p.project_id), "PATCH", {settings: Object.assign({}, p.settings || {}, {archived: !showArchived})}).then(reload).catch(function(err) { status.textContent = err.message; archive.disabled = false; }); });
      }); status.textContent = matches.length ? matches.length + " 个项目 · 最近访问优先" : "没有匹配的项目";
    }
    query.addEventListener("input", draw); reload(); query.focus();
  }
  var modalClose = null;
  function createPage() {
    if (!request || modalClose) return;
    var opener = doc().activeElement, overlay = el("div", "acp-project-modal"), page = el("form", "acp-project-create"), title = el("h2", "", "新建项目"), busy = false;
    page.setAttribute("role", "dialog"); page.setAttribute("aria-modal", "true"); page.setAttribute("aria-labelledby", "acp-create-title"); title.id = "acp-create-title";
    page.appendChild(title); page.appendChild(el("p", "acp-dialog-hint", "为分子、计算与反应网络创建一个工作区。"));
    var fields = {};
    [["name", "项目名称", true], ["description", "简短备注（可选）", false]].forEach(function(spec) {
      var label = el("label", "", spec[1]), input = el("input"); input.required = spec[2]; input.name = spec[0]; input.maxLength = spec[0] === "name" ? 200 : 500; label.appendChild(input); page.appendChild(label); fields[spec[0]] = input;
    });
    var actions = el("div", "acp-dialog-actions"), submit = el("button", "acp-primary", "创建并进入 →"), back = el("button", "acp-ghost", "取消"), status = el("p");
    submit.type = "submit"; back.type = "button"; status.setAttribute("role", "status");
    actions.appendChild(back); actions.appendChild(submit); page.appendChild(status); page.appendChild(actions); overlay.appendChild(page);
    // Keep the modal inside ACP's token scope in both standalone and DSH hosts.
    var container = doc().getElementById("acp-shell") || doc().body;
    var siblings = Array.prototype.slice.call(container.children), inertBefore = siblings.map(function(n) { return !!n.inert; });
    siblings.forEach(function(n) { n.inert = true; }); container.appendChild(overlay);
    function restore() { if (busy) return; if (overlay.parentNode) overlay.parentNode.removeChild(overlay); siblings.forEach(function(n,i) { n.inert = inertBefore[i]; }); modalClose = null; if (opener && opener.focus) opener.focus(); }
    modalClose = restore; back.addEventListener("click", restore);
    overlay.addEventListener("click", function(e) { if (e.target === overlay) restore(); });
    page.addEventListener("keydown", function(e) {
      if (e.key === "Escape") { e.preventDefault(); restore(); }
      if (e.key === "Tab") { var first = fields.name, last = submit.disabled ? back : submit; if (e.shiftKey && doc().activeElement === first) { e.preventDefault(); last.focus(); } else if (!e.shiftKey && doc().activeElement === last) { e.preventDefault(); first.focus(); } }
    });
    page.addEventListener("submit", function(event) {
      event.preventDefault(); var name = fields.name.value.trim(); if (!name || busy) return;
      busy = true; submit.disabled = true; back.disabled = true; status.textContent = "正在创建项目…";
      writeProject("/projects", "POST", {name: name, description: fields.description.value}).then(function(project) {
        if (!project || !project.project_id) throw new Error("创建响应缺少项目标识");
        busy = false; restore(); refresh(); openProject(project.project_id, true);
      }).catch(function(err) { busy = false; status.textContent = err.message; submit.disabled = false; back.disabled = false; });
    });
    fields.name.focus();
  }
  return { managementPage: managementPage, closePage: function() { if (pageCleanup) pageCleanup(); }, createPage: createPage, openProject: openProject, recentProjects: recentProjects, subscribeProjects: subscribeProjects, formatProjectTime: formatProjectTime, init: init, refresh: refresh, open: open, close: close, _projects: function() { return projects.slice(); }, _state: function() { return state; } };
})();
