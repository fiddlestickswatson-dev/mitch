// ==UserScript==
// @name         Twine SugarCube Native Tools & Stat Editor
// @namespace    local.twine.tools
// @version      2.0
// @description  Injects a native-styled Tools button into SugarCube's sidebar with a live $variable editor, passage code viewer, visited progress tracker, and skip-to-passage warp.
// @include      /^https?://([^/]+\.)*itch\.io//
// @include      /^https?://([^/]+\.)*itch\.zone//
// @include      /^https?://([^/]+\.)*hwcdn\.net//
// @include      /^https?://([^/]+\.)*neocities\.org//
// @include      /^https?://([^/]+\.)*ifarchive\.org//
// @include      /^https?://([^/]+\.)*borogove\.io//
// @include      /^https?://([^/]+\.)*ifdb\.org//
// @include      /^https?://([^/]+\.)*textadventures\.co\.uk//
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  if (window.__scNativeToolsMounted) return;

  function getVars() {
    if (window.SugarCube && window.SugarCube.State && window.SugarCube.State.variables) {
      return window.SugarCube.State.variables;
    }
    return null;
  }

  function boot() {
    if (!getVars()) return false;
    if (window.__scNativeToolsMounted) return true;
    window.__scNativeToolsMounted = true;
    mountSugarCubeTools();
    return true;
  }

  if (!boot()) {
    var tries = 0;
    var timer = setInterval(function () {
      tries++;
      if (boot() || tries > 40) clearInterval(timer);
    }, 500);
  }

  function mountSugarCubeTools() {
    var idSlug = (location.pathname + "_" + (document.title || "default"))
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_");
    var VISITED_KEY = "sc_visited_" + idSlug;
    var statusToast = "";

    function setStatus(msg) {
      statusToast = msg || "";
      var el = document.getElementById("sc-tools-toast");
      if (el) el.textContent = statusToast;
    }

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

    function jumpToPassage(passageName) {
      if (!passageName) return false;
      var sc = window.SugarCube;
      if (sc && sc.Engine && typeof sc.Engine.play === "function") {
        sc.Engine.play(passageName);
        recordVisited(passageName);
        setStatus("Warped to " + passageName);
        return true;
      }
      alert("SugarCube Engine.play is not available on this page.");
      return false;
    }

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
    function getNativeTheme() {
      var bodyStyle = window.getComputedStyle(document.body);
      var bg = bodyStyle.backgroundColor || "";
      var refBtn =
        document.querySelector("#menu-core a") ||
        document.querySelector("#ui-bar button") ||
        document.querySelector("#passages button");
      var btnStyle = refBtn ? window.getComputedStyle(refBtn) : null;
      var isLight = false;
      var m = bg.match(/\d+/g);
      if (m && m.length >= 3) {
        var lum = (Number(m[0]) * 299 + Number(m[1]) * 587 + Number(m[2]) * 114) / 1000;
        isLight = lum > 140;
      }
      return {
        isLight: isLight,
        panelBg: isLight ? "#f4f1ea" : "#181a20",
        cardBg: isLight ? "#eae5d9" : "#101217",
        text: isLight ? "#222222" : "#f1f3f5",
        muted: isLight ? "#5c5850" : "#adb5bd",
        border: isLight ? "#c5beb0" : "#3b404c",
        accent: isLight ? "#2b6cb0" : "#63e6be",
        btnBg:
          btnStyle && btnStyle.backgroundColor && btnStyle.backgroundColor !== "rgba(0, 0, 0, 0)"
            ? btnStyle.backgroundColor
            : isLight
              ? "#e2dcd0"
              : "#252932",
        btnFg: (btnStyle && btnStyle.color) || (isLight ? "#1a1a1a" : "#f1f3f5"),
        btnBorder: (btnStyle && btnStyle.border) || (isLight ? "1px solid #b8b0a0" : "1px solid #495057"),
        fontFamily: bodyStyle.fontFamily || "Georgia, serif"
      };
    }

    function styleNativeActionBtn(btn, theme, active) {
      btn.style.cssText =
        "padding:6px 12px;border-radius:4px;cursor:pointer;font-family:" + theme.fontFamily + ";font-size:13px;" +
        "background:" + (active ? theme.accent : theme.btnBg) + ";" +
        "color:" + (active ? (theme.isLight ? "#fff" : "#111") : theme.btnFg) + ";" +
        "border:" + (active ? "1px solid " + theme.accent : theme.btnBorder) + ";" +
        "font-weight:" + (active ? "bold" : "normal") + ";";
    }

    function closeToolsModal() {
      var existing = document.getElementById("sc-native-tools-modal");
      if (existing) existing.remove();
    }

    function openToolsModal(initialTab) {
      if (document.getElementById("sc-native-tools-modal")) {
        closeToolsModal();
        return;
      }

      var theme = getNativeTheme();
      var currentTab = initialTab || "stats";

      var backdrop = document.createElement("div");
      backdrop.id = "sc-native-tools-modal";
      backdrop.style.cssText =
        "position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,0.62);" +
        "display:flex;align-items:center;justify-content:center;padding:10px;box-sizing:border-box;";
      backdrop.onclick = function (e) {
        if (e.target === backdrop) closeToolsModal();
      };

      var modal = document.createElement("div");
      modal.style.cssText =
        "width:100%;max-width:740px;height:88vh;max-height:760px;background:" + theme.panelBg + ";" +
        "color:" + theme.text + ";border:1px solid " + theme.border + ";border-radius:8px;" +
        "display:flex;flex-direction:column;gap:10px;padding:14px;box-sizing:border-box;" +
        "box-shadow:0 12px 32px rgba(0,0,0,0.45);font-family:" + theme.fontFamily + ";";

      var topBar = document.createElement("div");
      topBar.style.cssText = "display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;";

      var returnBtn = document.createElement("button");
      returnBtn.textContent = "Return to the Game";
      styleNativeActionBtn(returnBtn, theme, true);
      returnBtn.onclick = closeToolsModal;

      var toastEl = document.createElement("span");
      toastEl.id = "sc-tools-toast";
      toastEl.textContent = statusToast;
      toastEl.style.cssText = "font-size:12px;color:" + theme.accent + ";font-family:monospace;";

      topBar.appendChild(returnBtn);
      topBar.appendChild(toastEl);

      var tabRow = document.createElement("div");
      tabRow.style.cssText =
        "display:flex;gap:6px;flex-wrap:wrap;border-bottom:1px solid " + theme.border + ";padding-bottom:8px;";

      var tabDefs = [
        { id: "stats", label: "Stats ($vars)" },
        { id: "passages", label: "Passages & Jump" }
      ];
      var tabButtons = {};

      var bodyArea = document.createElement("div");
      bodyArea.style.cssText = "flex:1;overflow:auto;display:flex;flex-direction:column;gap:10px;min-height:0;";

      function renderStatsTab() {
        bodyArea.innerHTML = "";
        var vars = getVars();
        if (!vars) {
          bodyArea.textContent = "SugarCube $variables not ready yet.";
          return;
        }

        var searchInput = document.createElement("input");
        searchInput.type = "search";
        searchInput.placeholder = "Filter $variables...";
        searchInput.style.cssText =
          "width:100%;box-sizing:border-box;padding:8px;background:" + theme.cardBg + ";color:" + theme.text + ";" +
          "border:1px solid " + theme.border + ";border-radius:6px;font-family:monospace;font-size:13px;";

        var list = document.createElement("div");
        list.style.cssText = "flex:1;overflow:auto;display:flex;flex-direction:column;gap:6px;";

        var rows = [];
        Object.keys(vars).sort().forEach(function (key) {
          var val = vars[key];
          var t = typeof val;
          if (t !== "number" && t !== "string" && t !== "boolean") return;

          var row = document.createElement("div");
          row.style.cssText =
            "display:flex;align-items:center;gap:8px;padding:6px 8px;" +
            "background:" + theme.cardBg + ";border:1px solid " + theme.border + ";border-radius:4px;";

          var label = document.createElement("span");
          label.textContent = "$" + key;
          label.style.cssText = "flex:1;font-family:monospace;font-size:13px;word-break:break-word;";

          var input;
          if (t === "boolean") {
            input = document.createElement("input");
            input.type = "checkbox";
            input.checked = val;
            input.style.transform = "scale(1.2)";
            input.onchange = function () {
              vars[key] = input.checked;
              setStatus("$" + key + " = " + vars[key]);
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
              "width:160px;padding:5px;background:" + theme.panelBg + ";color:" + theme.text + ";" +
              "border:1px solid " + theme.border + ";border-radius:4px;font-family:monospace;";
            input.onchange = function () {
              vars[key] = input.value;
              setStatus("$" + key + " = " + vars[key]);
            };
            row.appendChild(label);
            row.appendChild(input);
            row.appendChild(datalist);
          } else {
            input = document.createElement("input");
            input.type = "number";
            input.value = String(val);
            input.style.cssText =
              "width:120px;padding:5px;background:" + theme.panelBg + ";color:" + theme.text + ";" +
              "border:1px solid " + theme.border + ";border-radius:4px;font-family:monospace;";
            input.onchange = function () {
              vars[key] = Number(input.value);
              setStatus("$" + key + " = " + vars[key]);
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

        bodyArea.appendChild(searchInput);
        bodyArea.appendChild(list);
      }
      function renderPassagesTab() {
        bodyArea.innerHTML = "";
        var passages = collectPassages();
        var storyPassages = passages.filter(function (p) { return !p.helper; });
        if (!storyPassages.length) storyPassages = passages;
        var activePassage = getActivePassage();
        if (activePassage) recordVisited(activePassage);

        var jumpBox = document.createElement("div");
        jumpBox.style.cssText =
          "display:flex;gap:6px;flex-wrap:wrap;align-items:center;padding:8px;" +
          "background:" + theme.cardBg + ";border:1px solid " + theme.border + ";border-radius:6px;";

        var jumpLabel = document.createElement("span");
        jumpLabel.textContent = "Skip to passage:";
        jumpLabel.style.cssText = "font-size:12px;font-weight:bold;";

        var jumpSelect = document.createElement("select");
        jumpSelect.style.cssText =
          "flex:1;min-width:150px;padding:5px;background:" + theme.panelBg + ";color:" + theme.text + ";" +
          "border:1px solid " + theme.border + ";border-radius:4px;font-family:monospace;";

        passages.forEach(function (p) {
          var opt = document.createElement("option");
          opt.value = p.name;
          opt.textContent = p.name + (p.helper ? " [helper]" : "");
          jumpSelect.appendChild(opt);
        });
        if (activePassage) jumpSelect.value = activePassage;

        var jumpBtn = document.createElement("button");
        jumpBtn.textContent = "Warp Now";
        styleNativeActionBtn(jumpBtn, theme, true);
        jumpBtn.onclick = function () {
          var target = jumpSelect.value;
          if (!target) return;
          if (jumpToPassage(target)) {
            closeToolsModal();
          }
        };

        jumpBox.appendChild(jumpLabel);
        jumpBox.appendChild(jumpSelect);
        jumpBox.appendChild(jumpBtn);

        var progressRow = document.createElement("div");
        progressRow.style.cssText =
          "display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:11px;color:" +
          theme.muted + ";font-family:monospace;";
        var progressMeta = document.createElement("span");
        var resetBtn = document.createElement("button");
        resetBtn.textContent = "Reset visited";
        styleNativeActionBtn(resetBtn, theme, false);
        resetBtn.style.padding = "3px 8px";
        resetBtn.style.fontSize = "11px";
        resetBtn.onclick = function () {
          if (confirm("Reset visited passage progress for this game?")) {
            resetVisited(activePassage);
            renderProgress();
            setStatus("Visited passages reset");
          }
        };
        progressRow.appendChild(progressMeta);
        progressRow.appendChild(resetBtn);

        var progressTrack = document.createElement("div");
        progressTrack.style.cssText =
          "width:100%;height:6px;background:" + theme.cardBg + ";border-radius:3px;overflow:hidden;";
        var progressFill = document.createElement("div");
        progressFill.style.cssText = "height:100%;background:" + theme.accent + ";width:0%;";
        progressTrack.appendChild(progressFill);

        var chipBox = document.createElement("div");
        chipBox.style.cssText =
          "max-height:110px;overflow:auto;padding:6px 8px;background:" + theme.cardBg + ";border:1px solid " + theme.border + ";" +
          "border-radius:6px;display:flex;flex-wrap:wrap;gap:6px;font-size:11px;font-family:monospace;";

        var searchRow = document.createElement("div");
        searchRow.style.cssText = "display:flex;gap:6px;flex-wrap:wrap;";

        var viewSelect = document.createElement("select");
        viewSelect.style.cssText =
          "flex:1;min-width:140px;padding:6px;background:" + theme.cardBg + ";color:" + theme.text + ";" +
          "border:1px solid " + theme.border + ";border-radius:6px;font-family:monospace;font-size:12px;";

        var searchInput = document.createElement("input");
        searchInput.type = "search";
        searchInput.placeholder = "Search all passages...";
        searchInput.style.cssText =
          "flex:2;min-width:160px;padding:6px 8px;background:" + theme.cardBg + ";color:" + theme.text + ";" +
          "border:1px solid " + theme.border + ";border-radius:6px;font-family:monospace;font-size:12px;";

        searchRow.appendChild(viewSelect);
        searchRow.appendChild(searchInput);

        var pre = document.createElement("pre");
        pre.style.cssText =
          "flex:1;overflow:auto;margin:0;padding:10px;background:" + theme.cardBg + ";border:1px solid " + theme.border + ";" +
          "border-radius:6px;white-space:pre-wrap;word-break:break-word;font-family:monospace;font-size:12px;";

        function renderPassageText() {
          var chosen = null;
          for (var i = 0; i < passages.length; i++) {
            if (passages[i].name === viewSelect.value) {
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
          viewSelect.innerHTML = "";
          filtered.forEach(function (p) {
            var opt = document.createElement("option");
            opt.value = p.name;
            opt.textContent = p.name;
            viewSelect.appendChild(opt);
          });
          if (preferredName && filtered.some(function (p) { return p.name === preferredName; })) {
            viewSelect.value = preferredName;
          }
          renderPassageText();
        }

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
              (isCurrent ? theme.accent : isSeen ? "#4c6ef5" : theme.border) +
              ";color:" + (isCurrent ? theme.accent : isSeen ? theme.text : theme.muted) + ";";
            chip.onclick = function () {
              viewSelect.value = p.name;
              jumpSelect.value = p.name;
              renderPassageText();
            };
            chipBox.appendChild(chip);
          });
        }

        viewSelect.onchange = function () {
          jumpSelect.value = viewSelect.value;
          renderPassageText();
        };
        searchInput.oninput = function () {
          populateDropdown(viewSelect.value);
        };

        bodyArea.appendChild(jumpBox);
        bodyArea.appendChild(progressRow);
        bodyArea.appendChild(progressTrack);
        bodyArea.appendChild(chipBox);
        bodyArea.appendChild(searchRow);
        bodyArea.appendChild(pre);
        renderProgress();
        populateDropdown(activePassage);
      }

      function switchTab(tabId) {
        currentTab = tabId;
        Object.keys(tabButtons).forEach(function (id) {
          styleNativeActionBtn(tabButtons[id], theme, id === tabId);
        });
        if (tabId === "stats") renderStatsTab();
        else if (tabId === "passages") renderPassagesTab();
      }

      tabDefs.forEach(function (t) {
        var b = document.createElement("button");
        b.textContent = t.label;
        b.onclick = function () { switchTab(t.id); };
        tabButtons[t.id] = b;
        tabRow.appendChild(b);
      });

      modal.appendChild(topBar);
      modal.appendChild(tabRow);
      modal.appendChild(bodyArea);
      backdrop.appendChild(modal);
      document.body.appendChild(backdrop);
      switchTab(currentTab);
    }

    function injectSidebarButton() {
      var menuCore = document.getElementById("menu-core");
      var uiBar = document.getElementById("ui-bar");
      var sidebarVisible = !!(
        menuCore &&
        uiBar &&
        !uiBar.classList.contains("stowed") &&
        menuCore.offsetParent !== null
      );

      if (menuCore && !document.getElementById("menu-item-native-tools")) {
        var li = document.createElement("li");
        li.id = "menu-item-native-tools";

        var link = document.createElement("a");
        link.tabIndex = 0;
        link.setAttribute("role", "button");
        link.textContent = "Tools";
        link.title = "Open SugarCube Tools (Stats, Passages & Skip to Passage)";
        link.onclick = function (e) {
          e.preventDefault();
          openToolsModal("stats");
        };
        link.onkeydown = function (e) {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            openToolsModal("stats");
          }
        };

        li.appendChild(link);
        menuCore.appendChild(li);
      }

      var fb = document.getElementById("sc-fallback-tools-btn");
      if (!sidebarVisible) {
        if (!fb) {
          fb = document.createElement("button");
          fb.id = "sc-fallback-tools-btn";
          fb.textContent = "Tools";
          fb.style.cssText =
            "position:fixed;bottom:10px;right:10px;z-index:9998;padding:5px 10px;opacity:0.82;" +
            "background:#252932;color:#f1f3f5;border:1px solid #555;border-radius:6px;font:12px Georgia,serif;cursor:pointer;";
          fb.onclick = function () { openToolsModal("stats"); };
          document.body.appendChild(fb);
        }
      } else if (fb) {
        fb.remove();
      }
    }
      var fbOld = document.getElementById("sc-fallback-tools-btn");
      if (fbOld) fbOld.remove();

      if (!document.getElementById("menu-item-native-tools")) {
        var li = document.createElement("li");
        li.id = "menu-item-native-tools";

        var link = document.createElement("a");
        link.tabIndex = 0;
        link.setAttribute("role", "button");
        link.textContent = "Tools";
        link.title = "Open SugarCube Tools (Stats, Passages & Skip to Passage)";
        link.onclick = function (e) {
          e.preventDefault();
          openToolsModal("stats");
        };
        link.onkeydown = function (e) {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            openToolsModal("stats");
          }
        };

        li.appendChild(link);
        menuCore.appendChild(li);
      }
    }

    injectSidebarButton();
    setInterval(function () {
      var active = getActivePassage();
      if (active) recordVisited(active);
      injectSidebarButton();
    }, 1500);
  }
})();
