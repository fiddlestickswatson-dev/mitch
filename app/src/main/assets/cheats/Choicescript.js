// ==UserScript==
// @name         ChoiceScript Native Tools & Stat Editor
// @namespace    local.choicescript.tools
// @version      2.0
// @description  Injects a native-styled Tools & Back button into ChoiceScript's header bar with a tabbed modal for Save Slots, Live Stat Editor, Scene Jumper, Searchable Code Viewer (IndexedDB), and Standalone Offline HTML Exporter.
// @include      /^https?:\/\/([^/]+\.)?cogdemos\.ink\//
// @include      /^https?:\/\/([^/]+\.)?choiceofgames\.com\//
// @include      /^https?:\/\/([^/]+\.)?hostedgames\.org\//
// @include      /^https?:\/\/([^/]+\.)?heartschoice\.com\//
// @include      /^https?:\/\/([^/]+\.)?itch\.io\//
// @include      /^https?:\/\/([^/]+\.)?itch\.zone\//
// @include      /^https?:\/\/([^/]+\.)?hwcdn\.net\//
// @include      /^https?:\/\/([^/]+\.)?neocities\.org\//
// @include      /^https?:\/\/([^/]+\.)?ifdb\.org\//
// @include      /^https?:\/\/([^/]+\.)?textadventures\.co\.uk\//
// @include      /^https?:\/\/([^/]+\.)?ifarchive\.org\//
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  if (window.__csBarMounted) return;

  function boot() {
    if (!window.stats || !(window.stats.scene || window.scene)) return false;
    if (window.__csBarMounted) return true;
    window.__csBarMounted = true;
    mountTools();
    return true;
  }

  if (!boot()) {
    var tries = 0;
    var timer = setInterval(function () {
      tries++;
      if (boot() || tries > 40) clearInterval(timer);
    }, 500);
  }

  function mountTools() {
    var idSlug = (location.pathname + "_" + (document.title || "default"))
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_");
    var STORE_KEY = "cs_saves_" + idSlug;
    var VISITED_KEY = "cs_visited_" + idSlug;
    var LEGACY_CACHE_KEY = "cs_scene_cache_" + idSlug;
    var OFFLINE_KEY = "cs_offline_" + idSlug;
    var IDB_NAME = "cs_scene_cache_db";
    var IDB_STORE = "scenes";
    var KEY_PREFIX = idSlug + "::";
    var PREFETCH_SCENES = ["startup", "choicescript_stats"];
    var MIN_SLOTS = 12;
    var MAX_HISTORY = 25;
    var historyStack = [];
    var memSceneCache = window.__memSceneCache || {};
    window.__memSceneCache = memSceneCache;
    var idbPromise = null;
    var activeModalRefresh = null;
    var statusToast = "";

    function setStatus(msg) {
      statusToast = msg || "";
      var el = document.getElementById("cs-tools-toast");
      if (el) el.textContent = statusToast;
    }

    function readOfflineEnabled() {
      try {
        return localStorage.getItem(OFFLINE_KEY) === "1";
      } catch (e) {
        return !!window.__csOfflineEnabled;
      }
    }

    function writeOfflineEnabled(flag) {
      window.__csOfflineEnabled = !!flag;
      try {
        localStorage.setItem(OFFLINE_KEY, flag ? "1" : "0");
      } catch (e) {}
    }

    var offlineEnabled = readOfflineEnabled();

    function isSceneViewable(name, visited) {
      if (!name) return false;
      if (visited.indexOf(name) !== -1) return true;
      return (
        offlineEnabled &&
        name === "choicescript_stats" &&
        Array.isArray(memSceneCache[name]) &&
        memSceneCache[name].length > 0
      );
    }

    function isSceneOfflineEligible(name, visited) {
      if (!name) return false;
      if (visited.indexOf(name) !== -1) return true;
      return (
        offlineEnabled &&
        PREFETCH_SCENES.indexOf(name) !== -1 &&
        Array.isArray(memSceneCache[name]) &&
        memSceneCache[name].length > 0
      );
    }

    function fetchSceneText(name) {
      return new Promise(function (resolve) {
        if (Array.isArray(memSceneCache[name]) && memSceneCache[name].length) {
          resolve(memSceneCache[name]);
          return;
        }
        if (window.allScenes && window.allScenes[name] && Array.isArray(window.allScenes[name].lines)) {
          cacheSceneLines(name, window.allScenes[name].lines);
          resolve(window.allScenes[name].lines);
          return;
        }
        if (typeof window.fetch !== "function") {
          resolve(null);
          return;
        }
        var base = location.href.replace(/[?#].*$/, "").replace(/[^/]*$/, "");
        var urls = [];
        if (window.__csSceneUrlTemplate) {
          urls.push(window.__csSceneUrlTemplate.replace("{SCENE}", encodeURIComponent(name)));
        }
        urls.push(base + "scenes/" + encodeURIComponent(name) + ".txt");
        (function tryNext(i) {
          if (i >= urls.length) {
            resolve(null);
            return;
          }
          window.fetch(urls[i])
            .then(function (r) { return r && r.ok ? r.text() : ""; })
            .then(function (txt) {
              if (!txt) {
                tryNext(i + 1);
                return;
              }
              var lines = txt.split(/\r?\n/);
              cacheSceneLines(name, lines);
              if (typeof activeModalRefresh === "function") activeModalRefresh();
              resolve(lines);
            })
            .catch(function () { tryNext(i + 1); });
        })(0);
      });
    }

    function prefetchCoreScenes() {
      if (!offlineEnabled) return;
      PREFETCH_SCENES.forEach(function (name) {
        fetchSceneText(name);
      });
    }

    function extractSceneNameFromUrl(url) {
      if (typeof url !== "string") return null;
      var m = url.match(/([^/?#]+?)\.txt(?:[?#]|$)/i);
      if (!m) return null;
      if (/^https?:|^\/|\//.test(url)) {
        window.__csSceneUrlTemplate = url.replace(
          /([^/?#]+?)\.txt([?#].*)?$/i,
          "{SCENE}.txt$2"
        );
      }
      return decodeURIComponent(m[1]);
    }

    function installNetworkFallback() {
      if (window.__csOfflineNetHooked) return;
      window.__csOfflineNetHooked = true;

      if (typeof window.fetch === "function") {
        var origFetch = window.fetch;
        window.fetch = function (input) {
          var url = typeof input === "string" ? input : (input && input.url) || "";
          var sceneName = extractSceneNameFromUrl(url);
          if (!offlineEnabled || !sceneName) {
            return origFetch.apply(this, arguments);
          }
          var visited = readVisited();
          var cached = isSceneOfflineEligible(sceneName, visited) ? memSceneCache[sceneName] : null;
          if (cached && navigator.onLine === false) {
            return Promise.resolve(new Response(cached.join("\n"), {
              status: 200,
              statusText: "OK",
              headers: { "Content-Type": "text/plain; charset=utf-8" }
            }));
          }
          return origFetch.apply(this, arguments).catch(function (err) {
            var v2 = readVisited();
            var fb = isSceneOfflineEligible(sceneName, v2) ? memSceneCache[sceneName] : null;
            if (offlineEnabled && fb) {
              return new Response(fb.join("\n"), {
                status: 200,
                statusText: "OK",
                headers: { "Content-Type": "text/plain; charset=utf-8" }
              });
            }
            throw err;
          });
        };
      }

      if (typeof XMLHttpRequest !== "undefined" && XMLHttpRequest.prototype) {
        var origOpen = XMLHttpRequest.prototype.open;
        var origSend = XMLHttpRequest.prototype.send;
        XMLHttpRequest.prototype.open = function (method, url) {
          this.__csSceneName = extractSceneNameFromUrl(String(url || ""));
          return origOpen.apply(this, arguments);
        };
        XMLHttpRequest.prototype.send = function () {
          var xhr = this;
          var sName = xhr.__csSceneName;
          function fulfillFromCache() {
            var v2 = readVisited();
            var fb = isSceneOfflineEligible(sName, v2) ? memSceneCache[sName] : null;
            if (!fb || xhr.__csFallbackApplied) return false;
            xhr.__csFallbackApplied = true;
            var body = fb.join("\n");
            try {
              Object.defineProperty(xhr, "status", { configurable: true, value: 200 });
              Object.defineProperty(xhr, "statusText", { configurable: true, value: "OK" });
              Object.defineProperty(xhr, "readyState", { configurable: true, value: 4 });
              Object.defineProperty(xhr, "responseText", { configurable: true, value: body });
              Object.defineProperty(xhr, "response", { configurable: true, value: body });
            } catch (e) {}
            if (typeof xhr.onreadystatechange === "function") xhr.onreadystatechange();
            if (typeof xhr.onload === "function") xhr.onload();
            if (typeof xhr.onloadend === "function") xhr.onloadend();
            return true;
          }
          if (offlineEnabled && sName) {
            if (navigator.onLine === false && fulfillFromCache()) return;
            xhr.addEventListener("error", fulfillFromCache);
            xhr.addEventListener("abort", fulfillFromCache);
            xhr.addEventListener("timeout", fulfillFromCache);
          }
          return origSend.apply(this, arguments);
        };
      }
    }

    function openSceneDB() {
      if (idbPromise) return idbPromise;
      idbPromise = new Promise(function (resolve) {
        if (!window.indexedDB) {
          resolve(null);
          return;
        }
        try {
          var req = indexedDB.open(IDB_NAME, 1);
          req.onupgradeneeded = function (ev) {
            var db = ev.target.result;
            if (!db.objectStoreNames.contains(IDB_STORE)) {
              db.createObjectStore(IDB_STORE);
            }
          };
          req.onsuccess = function (ev) { resolve(ev.target.result); };
          req.onerror = function () { resolve(null); };
        } catch (e) {
          resolve(null);
        }
      });
      return idbPromise;
    }

    function idbPutScene(name, lines) {
      openSceneDB().then(function (db) {
        if (!db) return;
        try {
          var tx = db.transaction(IDB_STORE, "readwrite");
          tx.objectStore(IDB_STORE).put(lines, KEY_PREFIX + name);
        } catch (e) {}
      });
    }

    function idbClearGameScenes(keepName, keepLines) {
      openSceneDB().then(function (db) {
        if (!db) return;
        try {
          var tx = db.transaction(IDB_STORE, "readwrite");
          var store = tx.objectStore(IDB_STORE);
          var range = typeof IDBKeyRange !== "undefined"
            ? IDBKeyRange.bound(KEY_PREFIX, KEY_PREFIX + "\uffff")
            : null;
          var req = store.openCursor(range);
          req.onsuccess = function (ev) {
            var cursor = ev.target.result;
            if (!cursor) {
              if (keepName && Array.isArray(keepLines) && keepLines.length) {
                store.put(keepLines, KEY_PREFIX + keepName);
              }
              return;
            }
            if (typeof cursor.key === "string" && cursor.key.indexOf(KEY_PREFIX) === 0) {
              cursor.delete();
            }
            cursor.continue();
          };
        } catch (e) {}
      });
    }

    function hydrateSceneCache() {
      try {
        var legacyRaw = localStorage.getItem(LEGACY_CACHE_KEY);
        if (legacyRaw) {
          var legacy = JSON.parse(legacyRaw);
          if (legacy && typeof legacy === "object" && !Array.isArray(legacy)) {
            Object.keys(legacy).forEach(function (name) {
              if (Array.isArray(legacy[name]) && legacy[name].length) {
                memSceneCache[name] = legacy[name];
                idbPutScene(name, legacy[name]);
              }
            });
          }
          localStorage.removeItem(LEGACY_CACHE_KEY);
        }
      } catch (e) {}

      openSceneDB().then(function (db) {
        if (!db) return;
        try {
          var tx = db.transaction(IDB_STORE, "readonly");
          var store = tx.objectStore(IDB_STORE);
          var range = typeof IDBKeyRange !== "undefined"
            ? IDBKeyRange.bound(KEY_PREFIX, KEY_PREFIX + "\uffff")
            : null;
          var req = store.openCursor(range);
          req.onsuccess = function (ev) {
            var cursor = ev.target.result;
            if (!cursor) {
              if (typeof activeModalRefresh === "function") activeModalRefresh();
              return;
            }
            if (typeof cursor.key === "string" && cursor.key.indexOf(KEY_PREFIX) === 0) {
              var sceneName = cursor.key.slice(KEY_PREFIX.length);
              if (Array.isArray(cursor.value) && !memSceneCache[sceneName]) {
                memSceneCache[sceneName] = cursor.value;
              }
            }
            cursor.continue();
          };
        } catch (e) {}
      });
    }

    hydrateSceneCache();
    installNetworkFallback();
    if (offlineEnabled) prefetchCoreScenes();

    function readAllSaves() {
      try {
        return JSON.parse(localStorage.getItem(STORE_KEY) || "{}");
      } catch (e) {
        return window.__memSaves || {};
      }
    }

    function writeAllSaves(obj) {
      window.__memSaves = obj;
      try {
        localStorage.setItem(STORE_KEY, JSON.stringify(obj));
      } catch (e) {}
    }

    function cacheSceneLines(name, lines) {
      if (!name || !Array.isArray(lines) || !lines.length) return;
      if (!memSceneCache[name] || memSceneCache[name].length !== lines.length) {
        var copy = lines.slice();
        memSceneCache[name] = copy;
        idbPutScene(name, copy);
      }
    }

    function clearCachedScenesOnly() {
      memSceneCache = {};
      window.__memSceneCache = memSceneCache;
      idbClearGameScenes(null, null);
    }

    function getUnlockedSceneLines(name, visited) {
      if (!isSceneViewable(name, visited)) return null;
      var active = getActiveScene();
      if (active && active.name === name && Array.isArray(active.lines)) {
        cacheSceneLines(name, active.lines);
        return active.lines;
      }
      if (Array.isArray(memSceneCache[name])) return memSceneCache[name];
      if (window.allScenes && window.allScenes[name] && Array.isArray(window.allScenes[name].lines)) {
        cacheSceneLines(name, window.allScenes[name].lines);
        return window.allScenes[name].lines;
      }
      return null;
    }

    function readVisited() {
      try {
        var parsed = JSON.parse(localStorage.getItem(VISITED_KEY) || "[]");
        return Array.isArray(parsed) ? parsed : [];
      } catch (e) {
        return Array.isArray(window.__memVisited) ? window.__memVisited : [];
      }
    }

    function recordVisited(name) {
      if (!name) return readVisited();
      var list = readVisited();
      if (list.indexOf(name) === -1) {
        list.push(name);
        window.__memVisited = list;
        try {
          localStorage.setItem(VISITED_KEY, JSON.stringify(list));
        } catch (e) {}
      }
      var active = getActiveScene();
      if (active && active.name === name && Array.isArray(active.lines)) {
        cacheSceneLines(name, active.lines);
      }
      return list;
    }

    function resetVisited(keepCurrent) {
      var next = keepCurrent ? [keepCurrent] : [];
      window.__memVisited = next;
      try {
        localStorage.setItem(VISITED_KEY, JSON.stringify(next));
      } catch (e) {}
      memSceneCache = {};
      window.__memSceneCache = memSceneCache;
      var keepLines = null;
      if (keepCurrent) {
        var active = getActiveScene();
        if (active && active.name === keepCurrent && Array.isArray(active.lines)) {
          keepLines = active.lines.slice();
          memSceneCache[keepCurrent] = keepLines;
        }
      }
      idbClearGameScenes(keepCurrent, keepLines);
      if (offlineEnabled) prefetchCoreScenes();
      return next;
    }

    function clonePlainData(obj) {
      var out = {};
      if (!obj) return out;
      Object.keys(obj).forEach(function (k) {
        if (k === "scene") return;
        var v = obj[k];
        var t = typeof v;
        if (t === "string" || t === "number" || t === "boolean" || v === null) {
          out[k] = v;
        } else if (Array.isArray(v)) {
          out[k] = v.filter(function (item) {
            var it = typeof item;
            return it === "string" || it === "number" || it === "boolean" || item === null;
          });
        }
      });
      return out;
    }

    function getActiveScene() {
      return (window.stats && window.stats.scene) || window.scene || (window.nav && window.nav.scene) || null;
    }

    function collectSceneNames() {
      var seen = {};
      var names = [];
      function add(n) {
        if (typeof n !== "string") return;
        var clean = n.trim().replace(/\.txt$/i, "");
        if (clean && !seen[clean]) {
          seen[clean] = true;
          names.push(clean);
        }
      }

      if (window.nav && Array.isArray(window.nav._sceneList)) {
        window.nav._sceneList.forEach(add);
      }
      if (window.nav && Array.isArray(window.nav.sceneList)) {
        window.nav.sceneList.forEach(add);
      }
      if (window.allScenes && typeof window.allScenes === "object") {
        Object.keys(window.allScenes).forEach(add);
      }
      readVisited().forEach(add);
      Object.keys(memSceneCache).forEach(function (n) {
        if (Array.isArray(memSceneCache[n]) && memSceneCache[n].length) add(n);
      });

      var s = getActiveScene();
      if (s && s.name) {
        add(s.name);
        recordVisited(s.name);
      }

      return names;
    }

    function extractLabelsFromLines(lines) {
      var labels = [];
      if (!Array.isArray(lines)) return labels;
      lines.forEach(function (line, idx) {
        var m = (line || "").match(/^\s*\*label\s+([a-zA-Z0-9_]+)/i);
        if (m) labels.push({ name: m[1], lineNum: idx });
      });
      return labels;
    }

    function jumpToScene(targetSceneName, targetLabel) {
      if (!targetSceneName) return Promise.resolve(false);
      var snapBefore = captureSnapshot("Before jump");
      historyStack.push(snapBefore);
      if (historyStack.length > MAX_HISTORY) historyStack.shift();

      return fetchSceneText(targetSceneName).then(function (lines) {
        if (!Array.isArray(lines) || !lines.length) {
          setStatus("Could not load " + targetSceneName + ".txt");
          return false;
        }
        var targetLine = 0;
        var targetIndent = 0;
        if (targetLabel) {
          var labels = extractLabelsFromLines(lines);
          for (var i = 0; i < labels.length; i++) {
            if (labels[i].name.toLowerCase() === targetLabel.toLowerCase()) {
              targetLine = labels[i].lineNum;
              var lead = (lines[targetLine] || "").match(/^\s*/);
              targetIndent = lead ? lead[0].length : 0;
              break;
            }
          }
        }

        if (window.allScenes && typeof window.allScenes === "object") {
          if (!window.allScenes[targetSceneName]) {
            window.allScenes[targetSceneName] = { lines: lines.slice() };
          } else {
            window.allScenes[targetSceneName].lines = lines.slice();
          }
        }

        var ok = restoreSnapshot({
          sceneName: targetSceneName,
          lineNum: targetLine,
          indent: targetIndent,
          stats: clonePlainData(window.stats),
          temps: {}
        });

        if (ok) {
          setStatus("Jumped to " + targetSceneName + (targetLabel ? " *" + targetLabel : ""));
        }
        return ok;
      });
    }

    setInterval(function () {
      var s = getActiveScene();
      if (s && s.name) recordVisited(s.name);
      injectHeaderButtons();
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
      var s = getActiveScene();
      if (s && Array.isArray(s.lines)) {
        var re = new RegExp("^\\s*\\*set\\s+" + key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s+\"([^\"]*)\"");
        s.lines.forEach(function (line) {
          var m = line.match(re);
          if (m) add(m[1]);
        });
      }
      return list;
    }

    function captureSnapshot(label) {
      var s = getActiveScene();
      var savedLine = s && typeof s.lineNum === "number" ? s.lineNum : 0;
      var savedIndent = 0;

      if (s && Array.isArray(s.lines)) {
        var i = Math.min(savedLine, s.lines.length - 1);
        var choiceFallback = null;
        while (i > 0) {
          var line = s.lines[i] || "";
          var lead = (line.match(/^\s*/) || [""])[0].length;
          if (/^\s*(\*label\b|\*page_break\b)/.test(line)) {
            savedLine = /^\s*\*page_break\b/.test(line) ? Math.min(i + 1, s.lines.length - 1) : i;
            savedIndent = lead;
            choiceFallback = null;
            break;
          }
          if (choiceFallback === null && /^\s*(\*choice\b|\*fake_choice\b)/.test(line)) {
            choiceFallback = { line: i, indent: lead };
          }
          i--;
        }
        if (choiceFallback !== null) {
          savedLine = choiceFallback.line;
          savedIndent = choiceFallback.indent;
        }
      }

      return {
        label: label || new Date().toLocaleString(),
        sceneName: s && s.name ? s.name : "startup",
        lineNum: savedLine,
        indent: savedIndent,
        stats: clonePlainData(window.stats),
        temps: clonePlainData(s && s.temps)
      };
    }

    function restoreSnapshot(data) {
      if (window.stats && data.stats) {
        Object.keys(data.stats).forEach(function (k) {
          window.stats[k] = data.stats[k];
        });
      }

      var s = getActiveScene();
      if (!s) {
        setStatus("No active scene found");
        return false;
      }

      var textEl = document.getElementById("text");
      if (textEl) textEl.innerHTML = "";

      var rawScene = window.allScenes && window.allScenes[data.sceneName];
      if (rawScene && Array.isArray(rawScene.lines)) {
        s.lines = rawScene.lines.slice();
      } else if (Array.isArray(memSceneCache[data.sceneName])) {
        s.lines = memSceneCache[data.sceneName].slice();
      }
      if (rawScene && rawScene.labels) {
        s.labels = rawScene.labels;
      }

      s.name = data.sceneName;
      s.temps = clonePlainData(data.temps);
      s.lineNum = Math.max(0, typeof data.lineNum === "number" ? data.lineNum : 0);
      s.indent = typeof data.indent === "number" ? data.indent : 0;
      s.finished = false;
      s.screenEmpty = true;

      recordVisited(data.sceneName);

      if (typeof s.resetPage === "function") {
        s.resetPage();
      } else if (typeof s.execute === "function") {
        s.execute();
      }
      return true;
    }

    function getTotalSlots(all) {
      var maxSlot = MIN_SLOTS;
      Object.keys(all).forEach(function (k) {
        var n = parseInt(k, 10);
        if (!isNaN(n) && n > maxSlot) maxSlot = n;
      });
      if (window.__extraMaxSlot && window.__extraMaxSlot > maxSlot) {
        maxSlot = window.__extraMaxSlot;
      }
      return maxSlot;
    }

    function openSaveTransferModal(mode) {
      var existing = document.getElementById("cs-transfer-modal");
      if (existing) existing.remove();

      var modal = document.createElement("div");
      modal.id = "cs-transfer-modal";
      modal.style.cssText =
        "position:fixed;inset:16px;z-index:100000;background:#16181d;color:#f1f3f5;" +
        "border:1px solid #444;border-radius:8px;display:flex;flex-direction:column;gap:8px;padding:12px;font-family:monospace;";

      var header = document.createElement("div");
      header.style.cssText = "display:flex;justify-content:space-between;align-items:center;";
      header.textContent = mode === "export" ? "Export All Saves" : "Import Saves (paste exported text)";

      var closeBtn = document.createElement("button");
      closeBtn.textContent = "Close";
      closeBtn.style.cssText = "padding:6px 10px;";
      closeBtn.onclick = function () { modal.remove(); };
      header.appendChild(closeBtn);

      var area = document.createElement("textarea");
      area.style.cssText =
        "flex:1;width:100%;box-sizing:border-box;background:#0e1014;color:#f1f3f5;" +
        "border:1px solid #555;padding:8px;font-family:monospace;font-size:12px;";

      var btnRow = document.createElement("div");
      btnRow.style.cssText = "display:flex;gap:8px;flex-wrap:wrap;";

      if (mode === "export") {
        var payload = JSON.stringify({
          title: document.title || "",
          saves: readAllSaves()
        });
        area.value = payload;
        area.readOnly = true;

        var copyBtn = document.createElement("button");
        copyBtn.textContent = "Copy to Clipboard";
        copyBtn.style.cssText = "padding:8px 12px;flex:1;";
        copyBtn.onclick = function () {
          area.select();
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(area.value).then(function () {
              setStatus("Export copied");
            }).catch(function () {
              document.execCommand("copy");
              setStatus("Export copied");
            });
          } else {
            document.execCommand("copy");
            setStatus("Export copied");
          }
        };

        var dlBtn = document.createElement("button");
        dlBtn.textContent = "Download .json";
        dlBtn.style.cssText = "padding:8px 12px;flex:1;";
        dlBtn.onclick = function () {
          var blob = new Blob([payload], { type: "application/json" });
          var url = URL.createObjectURL(blob);
          var a = document.createElement("a");
          a.href = url;
          a.download = STORE_KEY + ".json";
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
          setStatus("Export downloaded");
        };

        btnRow.appendChild(copyBtn);
        btnRow.appendChild(dlBtn);
      } else {
        var applyBtn = document.createElement("button");
        applyBtn.textContent = "Apply Imported Saves";
        applyBtn.style.cssText = "padding:8px 12px;flex:1;";
        applyBtn.onclick = function () {
          try {
            var parsed = JSON.parse(area.value.trim());
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
              throw new Error("Invalid format");
            }
            var savesObj = parsed;
            if (parsed.saves && typeof parsed.saves === "object" && !Array.isArray(parsed.saves)) {
              var currentTitle = document.title || "";
              if (parsed.title && currentTitle && parsed.title !== currentTitle) {
                if (!confirm("This export is from \"" + parsed.title + "\", not \"" + currentTitle + "\". Import anyway?")) {
                  return;
                }
              }
              savesObj = parsed.saves;
            }
            writeAllSaves(savesObj);
            setStatus("Saves imported");
            modal.remove();
            closeToolsModal();
            openToolsModal("saves");
          } catch (e) {
            alert("Could not read that save text. Make sure you pasted the full export string.");
          }
        };
        btnRow.appendChild(applyBtn);
      }

      modal.appendChild(header);
      modal.appendChild(area);
      modal.appendChild(btnRow);
      document.body.appendChild(modal);
      if (mode === "export") area.select();
    }
    function getNativeTheme() {
      var bodyStyle = window.getComputedStyle(document.body);
      var bg = bodyStyle.backgroundColor || "";
      var refBtn = document.getElementById("statsButton") || document.querySelector("#buttons button");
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
        btnBg: (btnStyle && btnStyle.backgroundColor && btnStyle.backgroundColor !== "rgba(0, 0, 0, 0)")
          ? btnStyle.backgroundColor
          : (isLight ? "#e2dcd0" : "#252932"),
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
      var existing = document.getElementById("cs-native-tools-modal");
      if (existing) existing.remove();
      activeModalRefresh = null;
    }

    function openToolsModal(initialTab) {
      if (document.getElementById("cs-native-tools-modal")) {
        closeToolsModal();
        return;
      }

      var theme = getNativeTheme();
      var currentTab = initialTab || "saves";

      var backdrop = document.createElement("div");
      backdrop.id = "cs-native-tools-modal";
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
      toastEl.id = "cs-tools-toast";
      toastEl.textContent = statusToast;
      toastEl.style.cssText = "font-size:12px;color:" + theme.accent + ";font-family:monospace;";

      topBar.appendChild(returnBtn);
      topBar.appendChild(toastEl);

      var tabRow = document.createElement("div");
      tabRow.style.cssText =
        "display:flex;gap:6px;flex-wrap:wrap;border-bottom:1px solid " + theme.border + ";padding-bottom:8px;";

      var tabDefs = [
        { id: "saves", label: "Saves" },
        { id: "stats", label: "Stats" },
        { id: "scenes", label: "Scenes & Jump" },
        { id: "offline", label: "Offline" }
      ];
      var tabButtons = {};

      var bodyArea = document.createElement("div");
      bodyArea.style.cssText = "flex:1;overflow:auto;display:flex;flex-direction:column;gap:10px;min-height:0;";

      function renderSavesTab() {
        bodyArea.innerHTML = "";
        var all = readAllSaves();
        var total = getTotalSlots(all);

        var topControls = document.createElement("div");
        topControls.style.cssText = "display:flex;gap:8px;flex-wrap:wrap;align-items:center;";

        var addBtn = document.createElement("button");
        addBtn.textContent = "+ Add Save Slot";
        styleNativeActionBtn(addBtn, theme, false);
        addBtn.onclick = function () {
          var next = getTotalSlots(readAllSaves()) + 1;
          window.__extraMaxSlot = next;
          setStatus("Added Slot " + next);
          renderSavesTab();
        };

        var expBtn = document.createElement("button");
        expBtn.textContent = "Export JSON";
        styleNativeActionBtn(expBtn, theme, false);
        expBtn.onclick = function () { openSaveTransferModal("export"); };

        var impBtn = document.createElement("button");
        impBtn.textContent = "Import JSON";
        styleNativeActionBtn(impBtn, theme, false);
        impBtn.onclick = function () { openSaveTransferModal("import"); };

        topControls.appendChild(addBtn);
        topControls.appendChild(expBtn);
        topControls.appendChild(impBtn);
        bodyArea.appendChild(topControls);

        var list = document.createElement("div");
        list.style.cssText = "display:flex;flex-direction:column;gap:6px;";

        for (var i = 1; i <= total; i++) {
          (function (slotNum) {
            var key = String(slotNum);
            var entry = all[key];
            var row = document.createElement("div");
            row.style.cssText =
              "display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;" +
              "padding:8px 10px;background:" + theme.cardBg + ";border:1px solid " + theme.border + ";border-radius:6px;";

            var info = document.createElement("div");
            info.style.cssText = "flex:1;min-width:160px;font-size:13px;";
            var title = document.createElement("div");
            title.style.fontWeight = "bold";
            title.textContent = "Slot " + slotNum + ": " + (entry ? entry.label : "Empty");
            var sub = document.createElement("div");
            sub.style.cssText = "font-size:11px;color:" + theme.muted + ";font-family:monospace;";
            sub.textContent = entry ? (entry.sceneName + ".txt (line " + (entry.lineNum + 1) + ")") : "No save data";
            info.appendChild(title);
            info.appendChild(sub);

            var btns = document.createElement("div");
            btns.style.cssText = "display:flex;gap:6px;";

            var sBtn = document.createElement("button");
            sBtn.textContent = "Save";
            styleNativeActionBtn(sBtn, theme, false);
            sBtn.onclick = function () {
              var s = getActiveScene();
              var defLabel = (s && s.name ? s.name : "Scene") + " save";
              var lbl = prompt("Label for Slot " + slotNum + ":", entry ? entry.label : defLabel);
              if (lbl !== null) {
                var fresh = readAllSaves();
                fresh[key] = captureSnapshot(lbl || defLabel);
                writeAllSaves(fresh);
                setStatus("Saved Slot " + slotNum);
                renderSavesTab();
              }
            };

            var lBtn = document.createElement("button");
            lBtn.textContent = "Load";
            styleNativeActionBtn(lBtn, theme, !!entry);
            lBtn.disabled = !entry;
            lBtn.onclick = function () {
              if (!entry) return;
              if (restoreSnapshot(entry)) {
                setStatus("Loaded Slot " + slotNum);
                closeToolsModal();
              }
            };

            var dBtn = document.createElement("button");
            dBtn.textContent = "Del";
            styleNativeActionBtn(dBtn, theme, false);
            dBtn.disabled = !entry;
            dBtn.onclick = function () {
              if (!entry) return;
              if (confirm("Delete Slot " + slotNum + " (" + entry.label + ")?")) {
                var fresh = readAllSaves();
                delete fresh[key];
                writeAllSaves(fresh);
                setStatus("Deleted Slot " + slotNum);
                renderSavesTab();
              }
            };

            btns.appendChild(sBtn);
            btns.appendChild(lBtn);
            btns.appendChild(dBtn);
            row.appendChild(info);
            row.appendChild(btns);
            list.appendChild(row);
          })(i);
        }

        bodyArea.appendChild(list);
      }

      function renderStatsTab() {
        bodyArea.innerHTML = "";
        var stats = window.stats;
        if (!stats) {
          bodyArea.textContent = "Stats not ready yet.";
          return;
        }

        var searchInput = document.createElement("input");
        searchInput.type = "search";
        searchInput.placeholder = "Filter variables...";
        searchInput.style.cssText =
          "width:100%;box-sizing:border-box;padding:8px;background:" + theme.cardBg + ";color:" + theme.text + ";" +
          "border:1px solid " + theme.border + ";border-radius:6px;font-family:monospace;font-size:13px;";

        var list = document.createElement("div");
        list.style.cssText = "flex:1;overflow:auto;display:flex;flex-direction:column;gap:6px;";

        var rows = [];
        var skip = { scene: true, sceneName: true, choice_title: true, choice_purchased_adfree: true };
        Object.keys(stats).sort().forEach(function (key) {
          if (skip[key] || key.indexOf("choice_") === 0) return;
          var val = stats[key];
          var t = typeof val;
          if (t !== "number" && t !== "string" && t !== "boolean") return;

          var row = document.createElement("div");
          row.style.cssText =
            "display:flex;align-items:center;gap:8px;padding:6px 8px;" +
            "background:" + theme.cardBg + ";border:1px solid " + theme.border + ";border-radius:4px;";

          var label = document.createElement("span");
          label.textContent = key;
          label.style.cssText = "flex:1;font-family:monospace;font-size:13px;word-break:break-word;";

          var input;
          if (t === "boolean") {
            input = document.createElement("input");
            input.type = "checkbox";
            input.checked = val;
            input.style.transform = "scale(1.2)";
            input.onchange = function () {
              stats[key] = input.checked;
              setStatus(key + " = " + stats[key]);
            };
            row.appendChild(label);
            row.appendChild(input);
          } else if (t === "string") {
            var listId = "cs-dl-" + key.replace(/[^a-zA-Z0-9_-]/g, "_");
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
              stats[key] = input.value;
              setStatus(key + " = " + stats[key]);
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
              stats[key] = Number(input.value);
              setStatus(key + " = " + stats[key]);
            };
            row.appendChild(label);
            row.appendChild(input);
          }

          list.appendChild(row);
          rows.push({ key: key.toLowerCase(), row: row });
        });

        searchInput.oninput = function () {
          var q = searchInput.value.trim().toLowerCase();
          rows.forEach(function (entry) {
            entry.row.style.display = !q || entry.key.indexOf(q) !== -1 ? "flex" : "none";
          });
        };

        bodyArea.appendChild(searchInput);
        bodyArea.appendChild(list);
      }
      function renderScenesTab() {
        bodyArea.innerHTML = "";
        var s = getActiveScene();
        var currentName = s && s.name ? s.name : "startup";
        var selectedName = currentName;

        var jumpBox = document.createElement("div");
        jumpBox.style.cssText =
          "display:flex;gap:6px;flex-wrap:wrap;align-items:center;padding:8px;" +
          "background:" + theme.cardBg + ";border:1px solid " + theme.border + ";border-radius:6px;";

        var jumpLabel = document.createElement("span");
        jumpLabel.textContent = "Jump to:";
        jumpLabel.style.cssText = "font-size:12px;font-weight:bold;";

        var sceneSelect = document.createElement("select");
        sceneSelect.style.cssText =
          "padding:5px;background:" + theme.panelBg + ";color:" + theme.text + ";" +
          "border:1px solid " + theme.border + ";border-radius:4px;font-family:monospace;max-width:190px;";

        var labelSelect = document.createElement("select");
        labelSelect.style.cssText =
          "padding:5px;background:" + theme.panelBg + ";color:" + theme.text + ";" +
          "border:1px solid " + theme.border + ";border-radius:4px;font-family:monospace;max-width:170px;";

        var jumpBtn = document.createElement("button");
        jumpBtn.textContent = "Warp Now";
        styleNativeActionBtn(jumpBtn, theme, true);

        function syncLabelSelect() {
          var target = sceneSelect.value;
          labelSelect.innerHTML = "";
          var topOpt = document.createElement("option");
          topOpt.value = "";
          topOpt.textContent = "(Top of scene)";
          labelSelect.appendChild(topOpt);

          var lines = memSceneCache[target] || (window.allScenes && window.allScenes[target] && window.allScenes[target].lines);
          if (!lines && s && s.name === target) lines = s.lines;
          if (Array.isArray(lines)) {
            extractLabelsFromLines(lines).forEach(function (lbl) {
              var opt = document.createElement("option");
              opt.value = lbl.name;
              opt.textContent = "*" + lbl.name + " (L" + (lbl.lineNum + 1) + ")";
              labelSelect.appendChild(opt);
            });
          }
        }

        sceneSelect.onchange = function () {
          selectedName = sceneSelect.value;
          fetchSceneText(selectedName).then(function () {
            syncLabelSelect();
            renderProgress();
            renderLines();
          });
        };

        jumpBtn.onclick = function () {
          var target = sceneSelect.value;
          var lbl = labelSelect.value;
          if (!target) return;
          jumpToScene(target, lbl).then(function (ok) {
            if (ok) closeToolsModal();
          });
        };

        jumpBox.appendChild(jumpLabel);
        jumpBox.appendChild(sceneSelect);
        jumpBox.appendChild(labelSelect);
        jumpBox.appendChild(jumpBtn);

        var progressRow = document.createElement("div");
        progressRow.style.cssText = "display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:11px;color:" + theme.muted + ";font-family:monospace;";
        var progressMeta = document.createElement("span");
        var resetBtn = document.createElement("button");
        resetBtn.textContent = "Reset visited";
        styleNativeActionBtn(resetBtn, theme, false);
        resetBtn.style.padding = "3px 8px";
        resetBtn.style.fontSize = "11px";
        resetBtn.onclick = function () {
          if (confirm("Reset visited scene progress and cached code for this game?")) {
            resetVisited(currentName);
            selectedName = currentName;
            renderProgress();
            renderLines();
            setStatus("Visited scenes reset");
          }
        };
        progressRow.appendChild(progressMeta);
        progressRow.appendChild(resetBtn);

        var progressTrack = document.createElement("div");
        progressTrack.style.cssText = "width:100%;height:6px;background:" + theme.cardBg + ";border-radius:3px;overflow:hidden;";
        var progressFill = document.createElement("div");
        progressFill.style.cssText = "height:100%;background:" + theme.accent + ";width:0%;";
        progressTrack.appendChild(progressFill);

        var sceneListBox = document.createElement("div");
        sceneListBox.style.cssText =
          "max-height:110px;overflow:auto;padding:6px 8px;background:" + theme.cardBg + ";border:1px solid " + theme.border + ";" +
          "border-radius:6px;display:flex;flex-wrap:wrap;gap:6px;font-size:11px;font-family:monospace;";

        var searchInput = document.createElement("input");
        searchInput.type = "search";
        searchInput.placeholder = "Search selected unlocked scene lines...";
        searchInput.style.cssText =
          "width:100%;box-sizing:border-box;padding:6px 8px;background:" + theme.cardBg + ";color:" + theme.text + ";" +
          "border:1px solid " + theme.border + ";border-radius:6px;font-family:monospace;font-size:12px;";

        var pre = document.createElement("pre");
        pre.style.cssText =
          "flex:1;overflow:auto;margin:0;padding:10px;background:" + theme.cardBg + ";border:1px solid " + theme.border + ";" +
          "border-radius:6px;white-space:pre-wrap;word-break:break-word;font-family:monospace;font-size:12px;";

        function renderProgress() {
          var allNames = collectSceneNames();
          var visited = recordVisited(currentName);
          var totalCount = allNames.length || 1;
          var visitedCount = allNames.filter(function (n) { return visited.indexOf(n) !== -1; }).length;
          var cachedCount = allNames.filter(function (n) {
            return Array.isArray(memSceneCache[n]) && memSceneCache[n].length > 0;
          }).length;
          var pct = Math.round((visitedCount / totalCount) * 100);

          var prevVal = sceneSelect.value || selectedName;
          sceneSelect.innerHTML = "";
          allNames.forEach(function (n) {
            var opt = document.createElement("option");
            opt.value = n;
            opt.textContent = n + ".txt";
            sceneSelect.appendChild(opt);
          });
          if (allNames.indexOf(prevVal) !== -1) sceneSelect.value = prevVal;
          syncLabelSelect();

          progressMeta.textContent =
            "Visited: " + visitedCount + "/" + totalCount + " (" + pct + "%) | Cached: " + cachedCount + "/" + totalCount;
          progressFill.style.width = pct + "%";

          sceneListBox.innerHTML = "";
          allNames.forEach(function (name, idx) {
            var chip = document.createElement("span");
            var isCurrent = name === currentName;
            var isSeen = visited.indexOf(name) !== -1;
            var isCached = Array.isArray(memSceneCache[name]) && memSceneCache[name].length > 0;
            var canView = isSceneViewable(name, visited);
            var isViewing = name === selectedName;
            var badge = isCurrent ? " [HERE]" : isSeen ? " [✓]" : canView ? " [Stats]" : " [Locked]";
            if (isCached) badge += " [Cached]";
            chip.textContent = (idx + 1) + ". " + name + ".txt" + badge;
            chip.style.cssText =
              "padding:2px 6px;border-radius:4px;border:1px solid " +
              (isViewing ? theme.accent : isCurrent ? theme.accent : canView ? theme.border : "#666") +
              ";color:" + (isViewing ? theme.accent : canView ? theme.text : theme.muted) +
              ";cursor:" + (canView ? "pointer" : "not-allowed") + ";";
            if (canView) {
              chip.onclick = function () {
                selectedName = name;
                sceneSelect.value = name;
                syncLabelSelect();
                renderProgress();
                renderLines();
              };
            } else {
              chip.title = "Visit in-game to unlock code view (or use Warp Now above to jump directly).";
            }
            sceneListBox.appendChild(chip);
          });
        }

        function renderLines() {
          var visited = readVisited();
          var lines = getUnlockedSceneLines(selectedName, visited);
          if (!lines) {
            pre.textContent =
              !isSceneViewable(selectedName, visited)
                ? "Locked: visit " + selectedName + ".txt in-game first to view its code (or Warp Now above)."
                : "Cached lines unavailable for " + selectedName + ".txt.";
            return;
          }
          var q = searchInput.value.trim().toLowerCase();
          if (!q) {
            pre.textContent = lines.join("\n");
            return;
          }
          var matches = [];
          lines.forEach(function (line, idx) {
            if (line.toLowerCase().indexOf(q) !== -1) {
              matches.push((idx + 1) + ": " + line);
            }
          });
          pre.textContent = matches.length ? matches.join("\n") : "No matching lines in " + selectedName + ".txt.";
        }

        activeModalRefresh = function () {
          if (currentTab === "scenes") {
            renderProgress();
            renderLines();
          }
        };
        searchInput.oninput = renderLines;

        bodyArea.appendChild(jumpBox);
        bodyArea.appendChild(progressRow);
        bodyArea.appendChild(progressTrack);
        bodyArea.appendChild(sceneListBox);
        bodyArea.appendChild(searchInput);
        bodyArea.appendChild(pre);
        renderProgress();
        renderLines();
      }

      function renderOfflineTab() {
        bodyArea.innerHTML = "";
        var info = document.createElement("div");
        info.style.cssText = "font-size:13px;line-height:1.5;color:" + theme.muted + ";";
        info.textContent =
          "Caching stores visited scene .txt files alongside startup.txt and choicescript_stats.txt in IndexedDB so you can export a standalone offline HTML copy.";

        var toggleBtnModal = document.createElement("button");
        styleNativeActionBtn(toggleBtnModal, theme, offlineEnabled);

        var fileList = document.createElement("div");
        fileList.style.cssText =
          "flex:1;overflow:auto;padding:8px;background:" + theme.cardBg + ";border:1px solid " + theme.border + ";" +
          "border-radius:6px;display:flex;flex-direction:column;gap:6px;font-size:12px;font-family:monospace;";

        var actions = document.createElement("div");
        actions.style.cssText = "display:flex;gap:8px;flex-wrap:wrap;";

        var dlBtn = document.createElement("button");
        dlBtn.textContent = "Download Offline HTML";
        styleNativeActionBtn(dlBtn, theme, true);
        dlBtn.style.flex = "1";
        dlBtn.onclick = function () {
          exportOfflineHtml();
          drawOffline();
        };

        var delCacheBtn = document.createElement("button");
        delCacheBtn.textContent = "Delete Cached Files";
        styleNativeActionBtn(delCacheBtn, theme, false);
        delCacheBtn.style.flex = "1";
        delCacheBtn.onclick = function () {
          if (confirm("Delete all cached scene files for this game? (Saves & visited list stay intact.)")) {
            clearCachedScenesOnly();
            drawOffline();
            setStatus("Cached scene files deleted");
          }
        };

        actions.appendChild(dlBtn);
        actions.appendChild(delCacheBtn);

        function drawOffline() {
          toggleBtnModal.textContent = offlineEnabled ? "Scene Caching: ON (tap to turn off)" : "Scene Caching: OFF (tap to turn on)";
          styleNativeActionBtn(toggleBtnModal, theme, offlineEnabled);
          var visited = readVisited();
          var cachedNames = Object.keys(memSceneCache).filter(function (n) {
            return Array.isArray(memSceneCache[n]) && memSceneCache[n].length > 0;
          }).sort();

          fileList.innerHTML = "";
          if (!cachedNames.length) {
            var empty = document.createElement("div");
            empty.style.color = theme.muted;
            empty.textContent = "No scene files cached for this game yet.";
            fileList.appendChild(empty);
            return;
          }

          cachedNames.forEach(function (name) {
            var row = document.createElement("div");
            var lineCount = memSceneCache[name].length;
            var isSeen = visited.indexOf(name) !== -1;
            var note = isSeen || name === "choicescript_stats" ? "[Cached]" : "[Cached — hidden until visited]";
            row.textContent = name + ".txt (" + lineCount + " lines) " + note;
            fileList.appendChild(row);
          });
        }

        toggleBtnModal.onclick = function () {
          offlineEnabled = !offlineEnabled;
          writeOfflineEnabled(offlineEnabled);
          if (offlineEnabled) prefetchCoreScenes();
          drawOffline();
          setStatus(offlineEnabled ? "Scene caching enabled" : "Scene caching off");
        };

        bodyArea.appendChild(info);
        bodyArea.appendChild(toggleBtnModal);
        bodyArea.appendChild(fileList);
        bodyArea.appendChild(actions);
        drawOffline();
      }

      function switchTab(tabId) {
        currentTab = tabId;
        activeModalRefresh = null;
        Object.keys(tabButtons).forEach(function (id) {
          styleNativeActionBtn(tabButtons[id], theme, id === tabId);
        });
        if (tabId === "saves") renderSavesTab();
        else if (tabId === "stats") renderStatsTab();
        else if (tabId === "scenes") renderScenesTab();
        else if (tabId === "offline") renderOfflineTab();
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

    function exportOfflineHtml() {
      var active = getActiveScene();
      var currentName = active && active.name ? active.name : "startup";
      var visited = recordVisited(currentName);
      var candidates = visited.slice();
      PREFETCH_SCENES.forEach(function (n) {
        if (candidates.indexOf(n) === -1) candidates.push(n);
      });
      var unlockedScenes = {};
      var count = 0;

      candidates.forEach(function (name) {
        if (!isSceneOfflineEligible(name, visited)) return;
        var lines = memSceneCache[name];
        if (!Array.isArray(lines) && active && active.name === name && Array.isArray(active.lines)) {
          lines = active.lines;
        }
        if (Array.isArray(lines) && lines.length) {
          unlockedScenes[name] = lines.slice();
          count++;
        }
      });

      if (!count) {
        setStatus("No cached scenes yet");
        return;
      }

      var orderedNames = collectSceneNames().filter(function (n) {
        return Array.isArray(unlockedScenes[n]);
      });
      if (!orderedNames.length) orderedNames = Object.keys(unlockedScenes);

      var bundle = {
        title: document.title || idSlug,
        slug: idSlug,
        startScene: unlockedScenes.startup ? "startup" : currentName,
        sceneOrder: orderedNames,
        scenes: unlockedScenes,
        visited: visited.slice(),
        initialStats: clonePlainData(window.stats),
        saves: readAllSaves(),
        snapshot: captureSnapshot("Exported point")
      };

      var safeJson = JSON.stringify(bundle).replace(/</g, "\\u003c");
      var html =
        "<!doctype html><html><head><meta charset=\"utf-8\">" +
        "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">" +
        "<title>" + (document.title || "Offline WIP").replace(/</g, "&lt;") + " (Offline)</title>" +
        "<style>" +
        "body{margin:0 auto;padding:18px 14px 32px;background:#121317;color:#e9ecef;font:16px/1.6 Georgia,serif;max-width:720px;box-sizing:border-box;}" +
        "#text p{margin:0 0 12px;white-space:pre-wrap;}" +
        ".choice-btn{display:block;width:100%;text-align:left;margin:8px 0;padding:10px 12px;background:#222630;color:#f1f3f5;border:1px solid #4c566a;border-radius:6px;font:15px Georgia,serif;cursor:pointer;}" +
        ".choice-btn:active,.choice-btn:hover{background:#2d3340;border-color:#63e6be;}" +
        ".locked{padding:10px;border:1px solid #5c4b1e;background:#231e10;color:#ffd8a8;font:13px monospace;border-radius:6px;margin-top:12px;}" +
        "</style></head><body>" +
        "<div id=\"bar\"></div><div id=\"text\"></div>" +
        "<script>var BUNDLE=" + safeJson + ";<\/script>" +
        "<script>(function(){" +
        "var SAVE_KEY='cs_offline_saves_'+BUNDLE.slug;" +
        "var VIS_KEY='cs_offline_visited_'+BUNDLE.slug;" +
        "var POS_KEY='cs_offline_bar_pos_'+BUNDLE.slug;" +
        "var vars=Object.assign({},BUNDLE.initialStats||{});" +
        "var temps={};var curScene=BUNDLE.startScene;var lineNum=0;var callStack=[];var hist=[];var extraMax=12;" +
        "function readSaves(){try{return JSON.parse(localStorage.getItem(SAVE_KEY)||'null')||BUNDLE.saves||{};}catch(e){return BUNDLE.saves||{};}}" +
        "function writeSaves(o){BUNDLE.saves=o;try{localStorage.setItem(SAVE_KEY,JSON.stringify(o));}catch(e){}}" +
        "function readVis(){try{var p=JSON.parse(localStorage.getItem(VIS_KEY)||'null');return Array.isArray(p)?p:(BUNDLE.visited||[]).slice();}catch(e){return (BUNDLE.visited||[]).slice();}}" +
        "function markVis(n){var v=readVis();if(n&&v.indexOf(n)===-1){v.push(n);BUNDLE.visited=v;try{localStorage.setItem(VIS_KEY,JSON.stringify(v));}catch(e){}}return v;}" +
        "function canView(n,v){return v.indexOf(n)!==-1||(n==='choicescript_stats'&&Array.isArray(BUNDLE.scenes[n]));}" +
        "function readPos(){try{return localStorage.getItem(POS_KEY)==='bottom'?'bottom':'top';}catch(e){return 'top';}}" +
        "function writePos(p){try{localStorage.setItem(POS_KEY,p);}catch(e){}}" +
        "function indentOf(l){var m=(l||'').match(/^\\s*/);return m?m[0].length:0;}" +
        "function getVal(k){if(Object.prototype.hasOwnProperty.call(temps,k))return temps[k];return vars[k];}" +
        "function setVal(k,v){if(Object.prototype.hasOwnProperty.call(temps,k))temps[k]=v;else vars[k]=v;}" +
        "function evalExpr(expr){" +
        "var s=String(expr||'').trim();if(!s)return '';" +
        "if(s==='true')return true;if(s==='false')return false;" +
        "if(/^\"[^\"]*\"$/.test(s))return s.slice(1,-1);" +
        "if(/^-?\\d+(\\.\\d+)?$/.test(s))return Number(s);" +
        "var replaced=s.replace(/\\band\\b/gi,'&&').replace(/\\bor\\b/gi,'||').replace(/\\bnot\\b/gi,'!').replace(/([^<>!=])=([^=])/g,'$1==$2');" +
        "replaced=replaced.replace(/\\b([a-zA-Z_][a-zA-Z0-9_]*)\\b/g,function(w){" +
        "if(w==='true'||w==='false'||w==='null'||w==='undefined')return w;" +
        "return JSON.stringify(getVal(w));});" +
        "try{return Function('return ('+replaced+')')();}catch(e){return getVal(s);}}" +
        "function fmt(txt){return String(txt||'').replace(/\\$(\\!?)\\{([^}]+)\\}/g,function(_,cap,k){var v=evalExpr(k);var out=v==null?'':String(v);return cap&&out?out[0].toUpperCase()+out.slice(1):out;});}" +
        "function findLabel(lines,lbl){var re=new RegExp('^\\\\s*\\\\*label\\\\s+'+lbl.replace(/[.*+?^${}()|[\\]\\\\]/g,'\\\\$&')+'\\\\b','i');for(var i=0;i<lines.length;i++){if(re.test(lines[i]))return i;}return -1;}" +
        "function totalSlots(all){var m=extraMax;Object.keys(all).forEach(function(k){var n=parseInt(k,10);if(!isNaN(n)&&n>m)m=n;});return m;}" +
        "function snap(){return{sceneName:curScene,lineNum:lineNum,stats:JSON.parse(JSON.stringify(vars)),temps:JSON.parse(JSON.stringify(temps)),label:curScene+' @'+(lineNum+1)};}" +
        "function loadSnap(sn){if(!sn||!BUNDLE.scenes[sn.sceneName])return false;vars=Object.assign({},sn.stats||{});temps=Object.assign({},sn.temps||{});curScene=sn.sceneName;lineNum=Math.max(0,sn.lineNum||0);markVis(curScene);render();return true;}" +
        "var textEl=document.getElementById('text');var bar=document.getElementById('bar');" +
        "var sel=document.createElement('select');sel.style.cssText='padding:4px;background:#2c303a;color:#fff;border:1px solid #555;max-width:150px;';" +
        "function syncSel(){var all=readSaves();var cur=sel.value||'1';var tot=totalSlots(all);sel.innerHTML='';for(var i=1;i<=tot;i++){var o=document.createElement('option');o.value=String(i);o.textContent='Slot '+i+': '+(all[i]?all[i].label:'Empty');sel.appendChild(o);}sel.value=Number(cur)<=tot?cur:'1';}" +
        "function mkBtn(t,fn){var b=document.createElement('button');b.textContent=t;b.onclick=fn;return b;}" +
        "function openTransfer(mode){" +
        "var ex=document.getElementById('off-tr');if(ex)ex.remove();" +
        "var mod=document.createElement('div');mod.id='off-tr';mod.style.cssText='position:fixed;inset:12px;z-index:9999;background:#16181d;color:#f1f3f5;border:1px solid #444;border-radius:8px;display:flex;flex-direction:column;gap:8px;padding:12px;font:12px monospace;';" +
        "var hd=document.createElement('div');hd.style.cssText='display:flex;justify-content:space-between;align-items:center;';hd.textContent=mode==='export'?'Export Saves':'Import Saves';" +
        "hd.appendChild(mkBtn('Close',function(){mod.remove();}));" +
        "var ta=document.createElement('textarea');ta.style.cssText='flex:1;width:100%;box-sizing:border-box;background:#0e1014;color:#fff;border:1px solid #555;padding:8px;font:12px monospace;';" +
        "var row=document.createElement('div');row.style.cssText='display:flex;gap:8px;';" +
        "if(mode==='export'){var pay=JSON.stringify({title:BUNDLE.title,saves:readSaves()});ta.value=pay;ta.readOnly=true;" +
        "row.appendChild(mkBtn('Copy',function(){ta.select();document.execCommand('copy');}));" +
        "row.appendChild(mkBtn('Download .json',function(){var bl=new Blob([pay],{type:'application/json'});var u=URL.createObjectURL(bl);var a=document.createElement('a');a.href=u;a.download=SAVE_KEY+'.json';a.click();setTimeout(function(){URL.revokeObjectURL(u);},1000);}));}" +
        "else{row.appendChild(mkBtn('Apply',function(){try{var p=JSON.parse(ta.value.trim());var sObj=p.saves&&typeof p.saves==='object'?p.saves:p;writeSaves(sObj);syncSel();mod.remove();}catch(e){alert('Invalid save JSON');}}));}" +
        "mod.appendChild(hd);mod.appendChild(ta);mod.appendChild(row);document.body.appendChild(mod);}" +
        "function openCode(){" +
        "var ex=document.getElementById('off-code');if(ex){ex.remove();return;}" +
        "var picked=curScene;" +
        "var mod=document.createElement('div');mod.id='off-code';mod.style.cssText='position:fixed;inset:12px;z-index:9999;background:#16181d;color:#f1f3f5;border:1px solid #444;border-radius:8px;display:flex;flex-direction:column;gap:8px;padding:12px;font:12px monospace;';" +
        "var hd=document.createElement('div');hd.style.cssText='display:flex;justify-content:space-between;align-items:center;';var ttl=document.createElement('span');hd.appendChild(ttl);hd.appendChild(mkBtn('Close',function(){mod.remove();}));" +
        "var pr=document.createElement('div');pr.style.cssText='display:flex;justify-content:space-between;align-items:center;font-size:11px;color:#b8c0cc;';var pm=document.createElement('span');pr.appendChild(pm);" +
        "pr.appendChild(mkBtn('Reset visited',function(){if(confirm('Reset visited progress?')){BUNDLE.visited=[curScene];try{localStorage.setItem(VIS_KEY,JSON.stringify(BUNDLE.visited));}catch(e){}picked=curScene;drawProg();drawLines();}}));" +
        "var trk=document.createElement('div');trk.style.cssText='width:100%;height:6px;background:#262a33;border-radius:3px;overflow:hidden;';var fl=document.createElement('div');fl.style.cssText='height:100%;background:#63e6be;width:0%;';trk.appendChild(fl);" +
        "var chips=document.createElement('div');chips.style.cssText='max-height:100px;overflow:auto;padding:6px;background:#0e1014;border:1px solid #333;display:flex;flex-wrap:wrap;gap:6px;font-size:11px;';" +
        "var qIn=document.createElement('input');qIn.type='search';qIn.placeholder='Search unlocked scene lines...';qIn.style.cssText='width:100%;box-sizing:border-box;padding:6px;background:#0e1014;color:#fff;border:1px solid #555;font:12px monospace;';" +
        "var pre=document.createElement('pre');pre.style.cssText='flex:1;overflow:auto;margin:0;padding:10px;background:#0e1014;white-space:pre-wrap;word-break:break-word;font-size:12px;';" +
        "function drawProg(){var v=markVis(curScene);var tot=BUNDLE.sceneOrder.length||1;var vc=BUNDLE.sceneOrder.filter(function(n){return v.indexOf(n)!==-1;}).length;var pct=Math.round((vc/tot)*100);ttl.textContent=picked+'.txt';pm.textContent='Visited: '+vc+'/'+tot+' ('+pct+'%)';fl.style.width=pct+'%';chips.innerHTML='';BUNDLE.sceneOrder.forEach(function(n,i){var ok=canView(n,v);var sp=document.createElement('span');sp.textContent=(i+1)+'. '+n+'.txt'+(n===curScene?' [HERE]':v.indexOf(n)!==-1?' [✓]':ok?' [Stats]':' [Locked]');sp.style.cssText='padding:2px 6px;border-radius:4px;border:1px solid '+(n===picked?'#ffd43b':ok?'#4c6ef5':'#444')+';color:'+(n===picked?'#ffd43b':ok?'#bac8ff':'#868e96')+';cursor:'+(ok?'pointer':'not-allowed')+';';if(ok)sp.onclick=function(){picked=n;drawProg();drawLines();};chips.appendChild(sp);});}" +
        "function drawLines(){var v=readVis();if(!canView(picked,v)){pre.textContent='Locked until visited in-game.';return;}var ls=BUNDLE.scenes[picked]||[];var q=qIn.value.trim().toLowerCase();if(!q){pre.textContent=ls.join('\\n');return;}var m=[];ls.forEach(function(ln,ix){if(ln.toLowerCase().indexOf(q)!==-1)m.push((ix+1)+': '+ln);});pre.textContent=m.length?m.join('\\n'):'No matching lines.';}" +
        "qIn.oninput=drawLines;mod.appendChild(hd);mod.appendChild(pr);mod.appendChild(trk);mod.appendChild(chips);mod.appendChild(qIn);mod.appendChild(pre);document.body.appendChild(mod);drawProg();drawLines();}" +
        "function openCheats(){" +
        "var ex=document.getElementById('off-ch');if(ex){ex.remove();return;}" +
        "var mod=document.createElement('div');mod.id='off-ch';mod.style.cssText='position:fixed;inset:12px;z-index:9999;background:#16181d;color:#f1f3f5;border:1px solid #444;border-radius:8px;display:flex;flex-direction:column;gap:8px;padding:12px;font:12px monospace;';" +
        "var hd=document.createElement('div');hd.style.cssText='display:flex;justify-content:space-between;align-items:center;';hd.textContent='Edit Stats';hd.appendChild(mkBtn('Close',function(){mod.remove();}));" +
        "var flt=document.createElement('input');flt.type='search';flt.placeholder='Filter stats...';flt.style.cssText='width:100%;box-sizing:border-box;padding:6px;background:#0e1014;color:#fff;border:1px solid #555;font:12px monospace;';" +
        "var lst=document.createElement('div');lst.style.cssText='flex:1;overflow:auto;display:flex;flex-direction:column;gap:8px;';var rows=[];" +
        "Object.keys(vars).sort().forEach(function(k){var val=vars[k];var t=typeof val;if(t!=='number'&&t!=='string'&&t!=='boolean')return;var r=document.createElement('div');r.style.cssText='display:flex;align-items:center;gap:8px;';var lb=document.createElement('span');lb.textContent=k;lb.style.cssText='flex:1;';r.appendChild(lb);" +
        "var inp;if(t==='boolean'){inp=document.createElement('input');inp.type='checkbox';inp.checked=val;inp.onchange=function(){vars[k]=inp.checked;};r.appendChild(inp);}" +
        "else if(t==='string'){var dlId='odl-'+k.replace(/[^a-zA-Z0-9_-]/g,'_');var dl=document.createElement('datalist');dl.id=dlId;var re=new RegExp('^\\\\s*\\\\*set\\\\s+'+k+'\\\\s+\"([^\"]*)\"');Object.keys(BUNDLE.scenes).forEach(function(sn){(BUNDLE.scenes[sn]||[]).forEach(function(ln){var mm=ln.match(re);if(mm){var op=document.createElement('option');op.value=mm[1];dl.appendChild(op);}});});inp=document.createElement('input');inp.type='text';inp.setAttribute('list',dlId);inp.value=val;inp.style.cssText='width:130px;padding:4px;background:#0e1014;color:#fff;border:1px solid #555;';inp.onchange=function(){vars[k]=inp.value;};r.appendChild(inp);r.appendChild(dl);}" +
        "else{inp=document.createElement('input');inp.type='number';inp.value=String(val);inp.style.cssText='width:110px;padding:4px;background:#0e1014;color:#fff;border:1px solid #555;';inp.onchange=function(){vars[k]=Number(inp.value);};r.appendChild(inp);}" +
        "lst.appendChild(r);rows.push({k:k.toLowerCase(),r:r});});" +
        "flt.oninput=function(){var q=flt.value.trim().toLowerCase();rows.forEach(function(x){x.r.style.display=!q||x.k.indexOf(q)!==-1?'flex':'none';});};" +
        "mod.appendChild(hd);mod.appendChild(flt);mod.appendChild(lst);document.body.appendChild(mod);}" +
        "var addBtn=mkBtn('+ Slot',function(){extraMax=totalSlots(readSaves())+1;syncSel();sel.value=String(extraMax);});" +
        "var saveBtn=mkBtn('Save',function(){var all=readSaves();var lbl=prompt('Label for Slot '+sel.value+':',curScene);if(lbl!==null){var sn=snap();sn.label=lbl||curScene;all[sel.value]=sn;writeSaves(all);syncSel();}});" +
        "var loadBtn=mkBtn('Load',function(){var all=readSaves();if(all[sel.value])loadSnap(all[sel.value]);});" +
        "var delBtn=mkBtn('Del',function(){var all=readSaves();if(all[sel.value]&&confirm('Delete Slot '+sel.value+'?')){delete all[sel.value];writeSaves(all);syncSel();}});" +
        "var backBtn=mkBtn('Back',function(){if(hist.length)loadSnap(hist.pop());});" +
        "var expBtn=mkBtn('Export',function(){openTransfer('export');});" +
        "var impBtn=mkBtn('Import',function(){openTransfer('import');});" +
        "var codeBtn=mkBtn('Show Code',openCode);" +
        "var cheatBtn=mkBtn('Cheats',openCheats);" +
        "var resumeBtn=mkBtn('Resume Live Spot',function(){if(BUNDLE.snapshot)loadSnap(BUNDLE.snapshot);});" +
        "var restartBtn=mkBtn('Restart',function(){vars=Object.assign({},BUNDLE.initialStats||{});temps={};curScene=BUNDLE.startScene;lineNum=0;callStack=[];render();});" +
        "var posBtn=mkBtn('Bottom',function(){barPos=barPos==='top'?'bottom':'top';writePos(barPos);applyBar();});" +
        "var toggleBtn=mkBtn('Hide',function(){collapsed=!collapsed;applyBar();});" +
        "var barPos=readPos();var collapsed=false;" +
        "var items=[sel,addBtn,saveBtn,loadBtn,delBtn,backBtn,expBtn,impBtn,codeBtn,cheatBtn,resumeBtn,restartBtn,posBtn];" +
        "items.forEach(function(el){bar.appendChild(el);});bar.appendChild(toggleBtn);" +
        "function applyBar(){" +
        "items.forEach(function(el){el.style.display=collapsed?'none':'';});" +
        "if(collapsed){" +
        "bar.style.cssText='position:fixed;right:12px;z-index:99;background:#1e2026;color:#fff;padding:0;display:flex;align-items:center;border:1px solid #444;';" +
        "toggleBtn.style.cssText='background:transparent;color:#fff;border:none;padding:2px 10px;font:11px/1.2 monospace;cursor:pointer;';" +
        "document.body.style.paddingTop='18px';document.body.style.paddingBottom='32px';" +
        "if(barPos==='bottom'){bar.style.top='';bar.style.bottom='0';bar.style.borderBottom='none';bar.style.borderRadius='6px 6px 0 0';toggleBtn.textContent='▲';}" +
        "else{bar.style.bottom='';bar.style.top='0';bar.style.borderTop='none';bar.style.borderRadius='0 0 6px 6px';toggleBtn.textContent='▼';}" +
        "return;}" +
        "bar.style.cssText='position:fixed;left:0;right:0;z-index:99;background:#1e2026;color:#fff;padding:6px 8px;display:flex;gap:6px;align-items:center;flex-wrap:wrap;font:12px monospace;';" +
        "toggleBtn.style.cssText='';toggleBtn.textContent='Hide';" +
        "if(barPos==='bottom'){bar.style.top='';bar.style.bottom='0';bar.style.borderBottom='';bar.style.borderTop='1px solid #444';posBtn.textContent='Top';document.body.style.paddingTop='18px';document.body.style.paddingBottom=(bar.offsetHeight+18)+'px';}" +
        "else{bar.style.bottom='';bar.style.top='0';bar.style.borderTop='';bar.style.borderBottom='1px solid #444';posBtn.textContent='Bottom';document.body.style.paddingBottom='32px';document.body.style.paddingTop=(bar.offsetHeight+18)+'px';}}" +
        "window.addEventListener('resize',applyBar);" +
        "syncSel();applyBar();" +
        "function render(){" +
        "textEl.innerHTML='';markVis(curScene);" +
        "var lines=BUNDLE.scenes[curScene];" +
        "if(!lines){var lock=document.createElement('div');lock.className='locked';lock.textContent='Scene \"'+curScene+'.txt\" was not cached when this offline copy was downloaded.';textEl.appendChild(lock);return;}" +
        "var steps=0;var ifTaken={};" +
        "while(lineNum<lines.length&&steps<800){steps++;" +
        "var raw=lines[lineNum]||'';var trim=raw.trim();var ind=indentOf(raw);" +
        "if(!trim||trim.indexOf('*comment')===0||trim.indexOf('*label')===0||trim.indexOf('*title')===0||trim.indexOf('*author')===0||trim.indexOf('*scene_list')===0){lineNum++;continue;}" +
        "if(trim.indexOf('*')===0){" +
        "var m;" +
        "if((m=trim.match(/^\\*create\\s+([a-zA-Z0-9_]+)\\s+(.+)$/))){if(vars[m[1]]===undefined)vars[m[1]]=evalExpr(m[2]);lineNum++;continue;}" +
        "if((m=trim.match(/^\\*temp\\s+([a-zA-Z0-9_]+)(?:\\s+(.+))?$/))){temps[m[1]]=m[2]!==undefined?evalExpr(m[2]):'';lineNum++;continue;}" +
        "if((m=trim.match(/^\\*set\\s+([a-zA-Z0-9_]+)\\s*([%+\\-\\/])\\s*(.+)$/))){var cur=Number(getVal(m[1])||0),rhs=Number(evalExpr(m[3])||0);if(m[2]==='+')setVal(m[1],cur+rhs);else if(m[2]==='-')setVal(m[1],cur-rhs);else if(m[2]==='/')setVal(m[1],rhs?cur/rhs:cur);else if(m[2]==='%')setVal(m[1],Math.round(cur+(100-cur)*(rhs/100)));lineNum++;continue;}" +
        "if((m=trim.match(/^\\*set\\s+([a-zA-Z0-9_]+)\\s+(.+)$/))){setVal(m[1],evalExpr(m[2]));lineNum++;continue;}" +
        "if((m=trim.match(/^\\*if\\s+(.+)$/))){var ok=!!evalExpr(m[1]);ifTaken[ind]=ok;lineNum++;if(!ok){while(lineNum<lines.length){var nr=lines[lineNum]||'';if(nr.trim()&&indentOf(nr)<=ind)break;lineNum++;}}continue;}" +
        "if((m=trim.match(/^\\*elseif\\s+(.+)$/))){if(ifTaken[ind]){lineNum++;while(lineNum<lines.length){var nr2=lines[lineNum]||'';if(nr2.trim()&&indentOf(nr2)<=ind)break;lineNum++;}}else{var ok2=!!evalExpr(m[1]);ifTaken[ind]=ok2;lineNum++;if(!ok2){while(lineNum<lines.length){var nr3=lines[lineNum]||'';if(nr3.trim()&&indentOf(nr3)<=ind)break;lineNum++;}}}continue;}" +
        "if(/^\\*else\\b/.test(trim)){if(ifTaken[ind]){lineNum++;while(lineNum<lines.length){var nr4=lines[lineNum]||'';if(nr4.trim()&&indentOf(nr4)<=ind)break;lineNum++;}}else{ifTaken[ind]=true;lineNum++;}continue;}" +
        "if((m=trim.match(/^\\*goto\\s+([a-zA-Z0-9_]+)/))){var li=findLabel(lines,m[1]);if(li>=0){lineNum=li;continue;}lineNum++;continue;}" +
        "if((m=trim.match(/^\\*gosub\\s+([a-zA-Z0-9_]+)/))){var gi=findLabel(lines,m[1]);if(gi>=0){callStack.push({scene:curScene,line:lineNum+1});lineNum=gi;continue;}lineNum++;continue;}" +
        "if(/^\\*return\\b/.test(trim)){if(callStack.length){var ret=callStack.pop();curScene=ret.scene;lineNum=ret.line;render();return;}lineNum++;continue;}" +
        "if((m=trim.match(/^\\*goto_scene\\s+([a-zA-Z0-9_\\-]+)(?:\\s+([a-zA-Z0-9_]+))?/))){curScene=m[1];temps={};var tgt=BUNDLE.scenes[curScene];lineNum=tgt&&m[2]?Math.max(0,findLabel(tgt,m[2])):0;render();return;}" +
        "if((m=trim.match(/^\\*input_text\\s+([a-zA-Z0-9_]+)/))){var txIn=document.createElement('input');txIn.type='text';txIn.value=String(getVal(m[1])||'');txIn.style.cssText='display:block;width:100%;box-sizing:border-box;margin:8px 0;padding:10px;background:#1a1d24;color:#fff;border:1px solid #4c566a;border-radius:6px;font:15px Georgia,serif;';var txGo=document.createElement('button');txGo.className='choice-btn';txGo.textContent='Next';txGo.onclick=function(){hist.push(snap());setVal(m[1],txIn.value);lineNum++;render();window.scrollTo(0,0);};textEl.appendChild(txIn);textEl.appendChild(txGo);return;}" +
        "if((m=trim.match(/^\\*input_number\\s+([a-zA-Z0-9_]+)\\s+([^\\s]+)\\s+([^\\s]+)/))){var nmIn=document.createElement('input');nmIn.type='number';nmIn.min=String(evalExpr(m[2]));nmIn.max=String(evalExpr(m[3]));nmIn.value=String(getVal(m[1])||nmIn.min);nmIn.style.cssText='display:block;width:100%;box-sizing:border-box;margin:8px 0;padding:10px;background:#1a1d24;color:#fff;border:1px solid #4c566a;border-radius:6px;font:15px Georgia,serif;';var nmGo=document.createElement('button');nmGo.className='choice-btn';nmGo.textContent='Next';nmGo.onclick=function(){hist.push(snap());var v=Number(nmIn.value);if(isNaN(v))v=Number(nmIn.min)||0;v=Math.max(Number(nmIn.min),Math.min(Number(nmIn.max),v));setVal(m[1],v);lineNum++;render();window.scrollTo(0,0);};textEl.appendChild(nmIn);textEl.appendChild(nmGo);return;}" +
        "if(/^\\*page_break\\b/.test(trim)){var nxt=document.createElement('button');nxt.className='choice-btn';nxt.textContent=fmt(trim.replace(/^\\*page_break\\s*/,'')||'Next');nxt.onclick=function(){hist.push(snap());lineNum++;render();window.scrollTo(0,0);};textEl.appendChild(nxt);return;}" +
        "if(/^\\*finish\\b/.test(trim)){var idx=BUNDLE.sceneOrder.indexOf(curScene);var nextName=idx>=0?BUNDLE.sceneOrder[idx+1]:null;var fin=document.createElement('button');fin.className='choice-btn';fin.textContent=nextName?'Next Chapter ('+nextName+'.txt)':'End of Cached Offline Scenes';fin.onclick=function(){if(nextName){hist.push(snap());curScene=nextName;temps={};lineNum=0;render();window.scrollTo(0,0);}};textEl.appendChild(fin);return;}" +
        "if(/^\\*(fake_choice|choice)\\b/.test(trim)){var opts=[];var scan=lineNum+1;while(scan<lines.length){var ol=lines[scan]||'';var ot=ol.trim();var oi=indentOf(ol);if(ot&&oi<=ind)break;if(ot.indexOf('#')===0&&oi>ind){var bodyStart=scan+1;var bodyEnd=bodyStart;while(bodyEnd<lines.length){var bl=lines[bodyEnd]||'';if(bl.trim()&&indentOf(bl)<=oi)break;bodyEnd++;}opts.push({label:ot.slice(1).trim(),start:bodyStart,end:bodyEnd});scan=bodyEnd;continue;}scan++;}" +
        "opts.forEach(function(op){var cb=document.createElement('button');cb.className='choice-btn';cb.textContent=fmt(op.label);cb.onclick=function(){hist.push(snap());lineNum=op.start<op.end?op.start:scan;render();window.scrollTo(0,0);};textEl.appendChild(cb);});return;}" +
        "lineNum++;continue;}" +
        "var p=document.createElement('p');p.textContent=fmt(raw);textEl.appendChild(p);lineNum++;}" +
        "}render();})();<\/script></body></html>";

      var blob = new Blob([html], { type: "text/html;charset=utf-8" });
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url;
      a.download = idSlug + "-offline.html";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
      setStatus("Downloaded " + count + " cached scene(s)");
    }

    function cloneHeaderButtonStyle(btn, refBtn) {
      if (refBtn) {
        btn.className = refBtn.className || "spacedLink";
        if (refBtn.getAttribute("style")) {
          btn.setAttribute("style", refBtn.getAttribute("style"));
        }
      } else {
        btn.className = "spacedLink";
      }
      btn.style.marginLeft = "4px";
    }

    function injectHeaderButtons() {
      var bar = document.getElementById("buttons") ||
                document.querySelector(".buttonBar") ||
                document.getElementById("headerLinks");

      if (!bar) {
        if (!document.getElementById("cs-fallback-tools-btn")) {
          var fb = document.createElement("button");
          fb.id = "cs-fallback-tools-btn";
          fb.textContent = "Tools";
          fb.style.cssText =
            "position:fixed;top:8px;right:8px;z-index:9998;padding:6px 12px;" +
            "background:#252932;color:#f1f3f5;border:1px solid #555;border-radius:4px;font:13px Georgia,serif;cursor:pointer;";
          fb.onclick = function () { openToolsModal("saves"); };
          document.body.appendChild(fb);
        }
        return;
      }

      var fbOld = document.getElementById("cs-fallback-tools-btn");
      if (fbOld) fbOld.remove();

      var refBtn = document.getElementById("statsButton") || bar.querySelector("button, a");

      var backBtn = document.getElementById("cs-native-back-btn");
      if (!backBtn) {
        backBtn = document.createElement("button");
        backBtn.id = "cs-native-back-btn";
        backBtn.type = "button";
        backBtn.textContent = "Back";
        backBtn.title = "Undo last choice / page";
        backBtn.onclick = function (e) {
          e.preventDefault();
          if (!historyStack.length) {
            alert("Nothing to step back to yet.");
            return;
          }
          var prev = historyStack.pop();
          restoreSnapshot(prev);
        };
        bar.appendChild(backBtn);
      }
      cloneHeaderButtonStyle(backBtn, refBtn);

      var toolsBtn = document.getElementById("cs-native-tools-btn");
      if (!toolsBtn) {
        toolsBtn = document.createElement("button");
        toolsBtn.id = "cs-native-tools-btn";
        toolsBtn.type = "button";
        toolsBtn.textContent = "Tools";
        toolsBtn.title = "Open ChoiceScript Tools (Saves, Stats, Scenes & Offline)";
        toolsBtn.onclick = function (e) {
          e.preventDefault();
          openToolsModal();
        };
        bar.appendChild(toolsBtn);
      }
      cloneHeaderButtonStyle(toolsBtn, refBtn);
    }

    document.addEventListener("click", function (ev) {
      var modal = document.getElementById("cs-native-tools-modal");
      if (modal && modal.contains(ev.target)) return;
      var btn = ev.target && ev.target.closest ? ev.target.closest("button.next, input[type='submit'], button") : null;
      if (!btn) return;
      if (
        btn.id === "statsButton" ||
        btn.id === "menuButton" ||
        btn.id === "restartButton" ||
        btn.id === "achievementsButton" ||
        btn.id === "cs-native-back-btn" ||
        btn.id === "cs-native-tools-btn"
      ) return;
      var snap = captureSnapshot("history");
      var last = historyStack[historyStack.length - 1];
      if (!last || last.sceneName !== snap.sceneName || last.lineNum !== snap.lineNum) {
        historyStack.push(snap);
        if (historyStack.length > MAX_HISTORY) historyStack.shift();
      }
    }, true);
        function injectHeaderButtons() {
      var bar = document.getElementById("buttons") ||
                document.querySelector(".buttonBar") ||
                document.getElementById("headerLinks");
      var barVisible = !!(bar && bar.offsetParent !== null);

      var fb = document.getElementById("cs-fallback-tools-btn");
      if (!barVisible) {
        if (!fb) {
          fb = document.createElement("button");
          fb.id = "cs-fallback-tools-btn";
          fb.textContent = "Tools";
          fb.style.cssText =
            "position:fixed;bottom:10px;right:10px;z-index:9998;padding:5px 10px;opacity:0.82;" +
            "background:#252932;color:#f1f3f5;border:1px solid #555;border-radius:6px;font:12px Georgia,serif;cursor:pointer;";
          fb.onclick = function () { openToolsModal("saves"); };
          document.body.appendChild(fb);
        }
        return;
      }

      if (fb) fb.remove();

      var refBtn = document.getElementById("statsButton") || bar.querySelector("button, a");

      var backBtn = document.getElementById("cs-native-back-btn");
      if (!backBtn) {
        backBtn = document.createElement("button");
        backBtn.id = "cs-native-back-btn";
        backBtn.type = "button";
        backBtn.textContent = "Back";
        backBtn.title = "Undo last choice / page";
        backBtn.onclick = function (e) {
          e.preventDefault();
          if (!historyStack.length) {
            alert("Nothing to step back to yet.");
            return;
          }
          var prev = historyStack.pop();
          restoreSnapshot(prev);
        };
        bar.appendChild(backBtn);
      }
      cloneHeaderButtonStyle(backBtn, refBtn);
      backBtn.style.display = "inline-block";

      var toolsBtn = document.getElementById("cs-native-tools-btn");
      if (!toolsBtn) {
        toolsBtn = document.createElement("button");
        toolsBtn.id = "cs-native-tools-btn";
        toolsBtn.type = "button";
        toolsBtn.textContent = "Tools";
        toolsBtn.title = "Open ChoiceScript Tools (Saves, Stats, Scenes & Offline)";
        toolsBtn.onclick = function (e) {
          e.preventDefault();
          openToolsModal("saves");
        };
        bar.appendChild(toolsBtn);
      }
      cloneHeaderButtonStyle(toolsBtn, refBtn);
      toolsBtn.style.display = "inline-block";
    }
})();
