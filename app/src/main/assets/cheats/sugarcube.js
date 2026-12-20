// ==UserScript==
// @name         Twine SugarCube Stat Editor
// @namespace    local.twine.tools
// @version      1.3
// @description  Adds a collapsible Top/Bottom corner pull-tab live variable editor and searchable passage code viewer with visited passage progress on Twine SugarCube games.
// @include      /^https?:\/\/([^/]+\.)*itch\.io\//
// @include      /^https?:\/\/([^/]+\.)*itch\.zone\//
// @include      /^https?:\/\/([^/]+\.)*hwcdn\.net\//
// @include      /^https?:\/\/([^/]+\.)*neocities\.org\//
// @include      /^https?:\/\/([^/]+\.)*ifarchive\.org\//
// @include      /^https?:\/\/([^/]+\.)*borogove\.io\//
// @include      /^https?:\/\/([^/]+\.)*ifdb\.org\//
// @include      /^https?:\/\/([^/]+\.)*textadventures\.co\.uk\//
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  if (window.__scCheatBarMounted) return;

  function getVars() {
    if (window.SugarCube && window.SugarCube.State && window.SugarCube.State.variables) {
      return window.SugarCube.State.variables;
    }
    return null;
  }

  function boot() {
    if (!getVars()) return false;
    if (window.__scCheatBarMounted) return true;
    window.__scCheatBarMounted = true;
    mountBar();
    return true;
  }

  if (!boot()) {
    var tries = 0;
    var timer = setInterval(function () {
      tries++;
      if (boot() || tries > 40) clearInterval(timer);
    }, 500);
  }

  function mountBar() {
    var idSlug = (location.pathname + "_" + (document.title || "default"))
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_");
    var VISITED_KEY = "sc_visited_" + idSlug;
    var POS_KEY = "sc_cheat_bar_pos";

    function readVisited() {
      try {
        var parsed = JSON.parse(localStorage.getItem(VISITED_KEY) || "[]");
        return Array.isArray(parsed) ? parsed : [];
      } catch (e) {
        return Array.isArray(window.__scMemVisited) ? window.__scMemVisited : [];
      }
    }

    function recordVisited(name) {
      if (!name) return readVisited();
      var list = readVisited();
      if (list.indexOf(name) === -1) {
        list.push(name);
        window.__scMemVisited = list;
        try {
          localStorage.setItem(VISITED_KEY, JSON.stringify(list));
        } catch (e) {}
      }
      return list;
    }

    function resetVisited(keepCurrent) {
      var next = keepCurrent ? [keepCurrent] : [];
      window.__scMemVisited = next;
      try {
        localStorage.setItem(VISITED_KEY, JSON.stringify(next));
      } catch (e) {}
      return next;
    }

    function readBarPos() {
      try {
        return localStorage.getItem(POS_KEY) === "bottom" ? "bottom" : "top";
      } catch (e) {
        return window.__scBarPos === "bottom" ? "bottom" : "top";
      }
    }

    function writeBarPos(pos) {
      window.__scBarPos = pos;
      try {
        localStorage.setItem(POS_KEY, pos);
      } catch (e) {}
    }

    function escapeRegExp(str) {
      return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }

    function isHelperPassage(name, tags) {
      var t = " " + (tags || "").toLowerCase() + " ";
      if (t.indexOf(" widget ") !== -1 || t.indexOf(" stylesheet ") !== -1 || t.indexOf(" script ") !== -1) {
        return true;
      }
      return /^(Story|Passage)[A-Z]/.test(name || "");
    }

    function collectPassages() {
      var list = [];
      document.querySelectorAll("tw-passagedata").forEach(function (node) {
        var name = node.getAttribute("name") || "(unnamed)";
        var tags = node.getAttribute("tags") || "";
        list.push({
          name: name,
          tags: tags,
          helper: isHelperPassage(name, tags),
          text: node.textContent || ""
        });
      });
      return list;
    }

    function getActivePassage() {
      return (window.SugarCube && window.SugarCube.State && window.SugarCube.State.passage) || "";
    }

    setInterval(function () {
      var active = getActivePassage();
      if (active) recordVisited(active);
    }, 1500);

    function collectStringSuggestions(key, currentVal) {
      var seen = {};
      var list = [];
      function add(v) {
        if (typeof v === "string" && !seen[v]) {
          seen[v] = true;
          list.push(v);
        }
      }
      add(currentVal);

      var passages = collectPassages();
      if (!passages.length) return list;

      var esc = escapeRegExp(key);
      var setRe = new RegExp("<<set\\s+\\$" + esc + "\\s+(?:to|=)\\s+(['\"])([^'\"]*)\\1", "g");
      var widgetRe = new RegExp("<<(?:listbox|cycle)\\s+(['\"])\\$" + esc + "\\1[^>]*>>([\\s\\S]*?)<</(?:listbox|cycle)>>", "g");
      var optRe = /<<option\s+(['"])([^'"]*)\1/g;

      passages.forEach(function (p) {
        var m;
        setRe.lastIndex = 0;
        while ((m = setRe.exec(p.text)) !== null) {
          add(m[2]);
        }
        widgetRe.lastIndex = 0;
        while ((m = widgetRe.exec(p.text)) !== null) {
          var body = m[2];
          var om;
          optRe.lastIndex = 0;
          while ((om = optRe.exec(body)) !== null) {
            add(om[2]);
          }
        }
      });

      return list;
    }

    function openCodeModal() {
      var existing = document.getElementById("sc-code-modal");
      if (existing) {
        existing.remove();
        return;
      }

      var passages = collectPassages();
      var storyPassages = passages.filter(function (p) { return !p.helper; });
      if (!storyPassages.length) storyPassages = passages;
      var activePassage = getActivePassage();
      if (activePassage) recordVisited(activePassage);

      var modal = document.createElement("div");
      modal.id = "sc-code-modal";
      modal.style.cssText =
        "position:fixed;inset:12px;z-index:99999;background:#16181d;color:#f1f3f5;" +
        "border:1px solid #444;border-radius:8px;display:flex;flex-direction:column;gap:8px;padding:12px;font-family:monospace;";

      var top = document.createElement("div");
      top.style.cssText = "display:flex;gap:8px;align-items:center;";

      var select = document.createElement("select");
      select.style.cssText = "flex:1;min-width:0;padding:6px;background:#23262e;color:#fff;border:1px solid #555;";

      var closeBtn = document.createElement("button");
      closeBtn.textContent = "Close";
      closeBtn.style.cssText = "padding:6px 10px;";
      closeBtn.onclick = function () { modal.remove(); };

      top.appendChild(select);
      top.appendChild(closeBtn);

      var progressRow = document.createElement("div");
      progressRow.style.cssText = "display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:11px;color:#b8c0cc;";
      var progressMeta = document.createElement("span");
      var resetBtn = document.createElement("button");
      resetBtn.textContent = "Reset visited";
      resetBtn.style.cssText = "padding:2px 8px;font-size:11px;";
      resetBtn.onclick = function () {
        if (confirm("Reset visited passage progress for this game?")) {
          resetVisited(activePassage);
          renderProgress();
          statusEl.textContent = "Visited passages reset";
        }
      };
      progressRow.appendChild(progressMeta);
      progressRow.appendChild(resetBtn);

      var progressTrack = document.createElement("div");
      progressTrack.style.cssText =
        "width:100%;height:6px;background:#262a33;border-radius:3px;overflow:hidden;";
      var progressFill = document.createElement("div");
      progressFill.style.cssText = "height:100%;background:#63e6be;width:0%;";
      progressTrack.appendChild(progressFill);

      var chipBox = document.createElement("div");
      chipBox.style.cssText =
        "max-height:96px;overflow:auto;padding:6px 8px;background:#0e1014;border:1px solid #333;" +
        "display:flex;flex-wrap:wrap;gap:6px;font-size:11px;";

      function renderProgress() {
        var visited = readVisited();
        var total = storyPassages.length || 1;
        var seenCount = storyPassages.filter(function (p) { return visited.indexOf(p.name) !== -1; }).length;
        var pct = Math.round((seenCount / total) * 100);
        progressMeta.textContent =
          "Passages: " + seenCount + "/" + total + " visited (" + pct + "%) | Now: " + (activePassage || "?");
        progressFill.style.width = pct + "%";

        chipBox.innerHTML = "";
        storyPassages.forEach(function (p, idx) {
          var chip = document.createElement("span");
          var isCurrent = p.name === activePassage;
          var isSeen = visited.indexOf(p.name) !== -1;
          chip.textContent = (idx + 1) + ". " + p.name + (isCurrent ? " [HERE]" : isSeen ? " [✓]" : "");
          chip.style.cssText =
            "padding:2px 6px;border-radius:4px;cursor:pointer;border:1px solid " +
            (isCurrent ? "#63e6be" : isSeen ? "#4c6ef5" : "#444") +
            ";color:" + (isCurrent ? "#63e6be" : isSeen ? "#bac8ff" : "#868e96") + ";";
          chip.onclick = function () {
            select.value = p.name;
            renderPassageText();
          };
          chipBox.appendChild(chip);
        });
      }

      var searchInput = document.createElement("input");
      searchInput.type = "search";
      searchInput.placeholder = "Search all passages (filters dropdown & lines)...";
      searchInput.style.cssText =
        "width:100%;box-sizing:border-box;padding:6px 8px;background:#0e1014;color:#fff;" +
        "border:1px solid #555;font-family:monospace;font-size:12px;";

      var pre = document.createElement("pre");
      pre.style.cssText =
        "flex:1;overflow:auto;margin:0;padding:10px;background:#0e1014;white-space:pre-wrap;word-break:break-word;font-size:12px;";

      function renderPassageText() {
        var chosen = null;
        for (var i = 0; i < passages.length; i++) {
          if (passages[i].name === select.value) {
            chosen = passages[i];
            break;
          }
        }
        if (!chosen) {
          pre.textContent = "No matching passage.";
          return;
        }
        var q = searchInput.value.trim().toLowerCase();
        if (!q) {
          pre.textContent = chosen.text;
          return;
        }
        var matchedLines = chosen.text.split(/\r?\n/).filter(function (line) {
          return line.toLowerCase().indexOf(q) !== -1;
        });
        pre.textContent = matchedLines.length
          ? matchedLines.join("\n")
          : "(No line matches inside \"" + chosen.name + "\"; matched passage title.)";
      }

      function populateDropdown(preferredName) {
        var q = searchInput.value.trim().toLowerCase();
        var filtered = passages.filter(function (p) {
          return !q || p.name.toLowerCase().indexOf(q) !== -1 || p.text.toLowerCase().indexOf(q) !== -1;
        });
        select.innerHTML = "";
        filtered.forEach(function (p) {
          var opt = document.createElement("option");
          opt.value = p.name;
          opt.textContent = p.name;
          select.appendChild(opt);
        });
        if (preferredName && filtered.some(function (p) { return p.name === preferredName; })) {
          select.value = preferredName;
        }
        renderPassageText();
      }

      select.onchange = renderPassageText;
      searchInput.oninput = function () {
        populateDropdown(select.value);
      };

      modal.appendChild(top);
      modal.appendChild(progressRow);
      modal.appendChild(progressTrack);
      modal.appendChild(chipBox);
      modal.appendChild(searchInput);
      modal.appendChild(pre);
      document.body.appendChild(modal);
      renderProgress();
      populateDropdown(activePassage);
    }

    function openCheatModal() {
      var existing = document.getElementById("sc-cheat-modal");
      if (existing) {
        existing.remove();
        return;
      }

      var vars = getVars();
      if (!vars) {
        statusEl.textContent = "Variables not ready";
        return;
      }

      var modal = document.createElement("div");
      modal.id = "sc-cheat-modal";
      modal.style.cssText =
        "position:fixed;inset:12px;z-index:99999;background:#16181d;color:#f1f3f5;" +
        "border:1px solid #444;border-radius:8px;display:flex;flex-direction:column;gap:8px;padding:12px;font-family:monospace;";

      var header = document.createElement("div");
      header.style.cssText = "display:flex;justify-content:space-between;align-items:center;";
      header.textContent = "Edit SugarCube $vars";

      var closeBtn = document.createElement("button");
      closeBtn.textContent = "Close";
      closeBtn.style.cssText = "padding:6px 10px;";
      closeBtn.onclick = function () { modal.remove(); };
      header.appendChild(closeBtn);

      var searchInput = document.createElement("input");
      searchInput.type = "search";
      searchInput.placeholder = "Filter variables...";
      searchInput.style.cssText =
        "width:100%;box-sizing:border-box;padding:6px 8px;background:#0e1014;color:#fff;" +
        "border:1px solid #555;font-family:monospace;font-size:12px;";

      var list = document.createElement("div");
      list.style.cssText = "flex:1;overflow:auto;display:flex;flex-direction:column;gap:8px;";

      var rows = [];
      Object.keys(vars).sort().forEach(function (key) {
        var val = vars[key];
        var t = typeof val;
        if (t !== "number" && t !== "string" && t !== "boolean") return;

        var row = document.createElement("div");
        row.style.cssText = "display:flex;align-items:center;gap:8px;";

        var label = document.createElement("span");
        label.textContent = "$" + key;
        label.style.cssText = "flex:1;font-size:12px;word-break:break-word;";

        var input;
        if (t === "boolean") {
          input = document.createElement("input");
          input.type = "checkbox";
          input.checked = val;
          input.onchange = function () {
            vars[key] = input.checked;
            statusEl.textContent = "$" + key + " = " + vars[key];
          };
          row.appendChild(label);
          row.appendChild(input);
        } else if (t === "string") {
          var listId = "sc-dl-" + key.replace(/[^a-zA-Z0-9_-]/g, "_");
          var datalist = document.createElement("datalist");
          datalist.id = listId;
          collectStringSuggestions(key, val).forEach(function (optVal) {
            var opt = document.createElement("option");
            opt.value = optVal;
            datalist.appendChild(opt);
          });

          input = document.createElement("input");
          input.type = "text";
          input.setAttribute("list", listId);
          input.value = val;
          input.style.cssText =
            "width:140px;padding:4px;background:#0e1014;color:#fff;border:1px solid #555;font-family:monospace;";
          input.onchange = function () {
            vars[key] = input.value;
            statusEl.textContent = "$" + key + " = " + vars[key];
          };
          row.appendChild(label);
          row.appendChild(input);
          row.appendChild(datalist);
        } else {
          input = document.createElement("input");
          input.type = "number";
          input.value = String(val);
          input.style.cssText =
            "width:120px;padding:4px;background:#0e1014;color:#fff;border:1px solid #555;font-family:monospace;";
          input.onchange = function () {
            vars[key] = Number(input.value);
            statusEl.textContent = "$" + key + " = " + vars[key];
          };
          row.appendChild(label);
          row.appendChild(input);
        }

        list.appendChild(row);
        rows.push({ key: key.toLowerCase(), row: row });
      });

      searchInput.oninput = function () {
        var q = searchInput.value.trim().toLowerCase().replace(/^\$/, "");
        rows.forEach(function (entry) {
          entry.row.style.display = !q || entry.key.indexOf(q) !== -1 ? "flex" : "none";
        });
      };

      modal.appendChild(header);
      modal.appendChild(searchInput);
      modal.appendChild(list);
      document.body.appendChild(modal);
    }

    var bar = document.createElement("div");
    var barPos = readBarPos();
    var collapsed = false;

    var codeBtn = document.createElement("button");
    codeBtn.textContent = "Show Code";
    codeBtn.onclick = openCodeModal;

    var cheatBtn = document.createElement("button");
    cheatBtn.textContent = "Cheats";
    cheatBtn.onclick = openCheatModal;

    var statusEl = document.createElement("span");
    statusEl.style.cssText = "margin-left:auto;color:#9be7a8;font-size:11px;";

    var posBtn = document.createElement("button");
    var toggleBtn = document.createElement("button");

    var collapsibleItems = [codeBtn, cheatBtn, statusEl, posBtn];

    function applyBarPosition() {
      collapsibleItems.forEach(function (el) {
        el.style.display = collapsed ? "none" : "";
      });

      if (collapsed) {
        bar.style.cssText =
          "position:fixed;right:12px;z-index:9999;background:#1e2026;color:#fff;" +
          "padding:0;display:flex;align-items:center;border:1px solid #444;";
        toggleBtn.style.cssText =
          "background:transparent;color:#fff;border:none;padding:2px 10px;font-size:11px;line-height:1.2;cursor:pointer;";
        document.body.style.paddingTop = "";
        document.body.style.paddingBottom = "";
        if (barPos === "bottom") {
          bar.style.top = "";
          bar.style.bottom = "0";
          bar.style.borderBottom = "none";
          bar.style.borderRadius = "6px 6px 0 0";
          toggleBtn.textContent = "▲";
        } else {
          bar.style.bottom = "";
          bar.style.top = "0";
          bar.style.borderTop = "none";
          bar.style.borderRadius = "0 0 6px 6px";
          toggleBtn.textContent = "▼";
        }
        return;
      }

      bar.style.cssText =
        "position:fixed;left:0;right:0;z-index:9999;background:#1e2026;color:#fff;" +
        "padding:6px 8px;display:flex;gap:6px;align-items:center;flex-wrap:wrap;font-size:12px;";
      toggleBtn.style.cssText = "";
      toggleBtn.textContent = "Hide";

      var pad = (bar.offsetHeight + 8) + "px";
      if (barPos === "bottom") {
        bar.style.top = "";
        bar.style.bottom = "0";
        bar.style.borderBottom = "";
        bar.style.borderTop = "1px solid #444";
        document.body.style.paddingTop = "";
        document.body.style.paddingBottom = pad;
        posBtn.textContent = "Top";
      } else {
        bar.style.bottom = "";
        bar.style.top = "0";
        bar.style.borderTop = "";
        bar.style.borderBottom = "1px solid #444";
        document.body.style.paddingBottom = "";
        document.body.style.paddingTop = pad;
        posBtn.textContent = "Bottom";
      }
    }

    posBtn.onclick = function () {
      barPos = barPos === "top" ? "bottom" : "top";
      writeBarPos(barPos);
      applyBarPosition();
    };

    toggleBtn.onclick = function () {
      collapsed = !collapsed;
      applyBarPosition();
    };

    collapsibleItems.forEach(function (el) {
      bar.appendChild(el);
    });
    bar.appendChild(toggleBtn);
    document.body.appendChild(bar);
    applyBarPosition();
  }
})();
