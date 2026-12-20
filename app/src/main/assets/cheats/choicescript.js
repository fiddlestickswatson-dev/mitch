// ==UserScript==
// @name         ChoiceScript Save Bar & Stat Editor
// @namespace    local.choicescript.tools
// @version      1.12
// @description  Adds save slots, back button, export/import, searchable unlocked-scene code viewer backed by IndexedDB, per-game offline mode + unlocked .html exporter, and live stat editor on ChoiceScript web games.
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
    var STORE_KEY = "cs_saves_" + idSlug;
    var VISITED_KEY = "cs_visited_" + idSlug;
    var LEGACY_CACHE_KEY = "cs_scene_cache_" + idSlug;
    var OFFLINE_KEY = "cs_offline_" + idSlug;
    var POS_KEY = "cs_global_bar_pos";
    var IDB_NAME = "cs_scene_cache_db";
    var IDB_STORE = "scenes";
    var KEY_PREFIX = idSlug + "::";
    var MIN_SLOTS = 12;
    var MAX_HISTORY = 25;
    var historyStack = [];
    var memSceneCache = window.__memSceneCache || {};
    window.__memSceneCache = memSceneCache;
    var idbPromise = null;
    var activeViewerRefresh = null;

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

    function extractSceneNameFromUrl(url) {
      if (typeof url !== "string") return null;
      var m = url.match(/(?:^|\/)scenes\/([^/?#]+?)\.txt(?:[?#]|$)/i);
      return m ? decodeURIComponent(m[1]) : null;
    }

    function installNetworkFallback() {
      if (window.__csOfflineNetHooked) return;
      window.__csOfflineNetHooked = true;

      if (typeof window.fetch === "function") {
        var origFetch = window.fetch;
        window.fetch = function (input, init) {
          var url = typeof input === "string" ? input : (input && input.url) || "";
          var sceneName = extractSceneNameFromUrl(url);
          if (!offlineEnabled || !sceneName) {
            return origFetch.apply(this, arguments);
          }
          var visited = readVisited();
          var cached = getUnlockedSceneLines(sceneName, visited);
          if (cached && navigator.onLine === false) {
            return Promise.resolve(new Response(cached.join("\n"), {
              status: 200,
              statusText: "OK",
              headers: { "Content-Type": "text/plain; charset=utf-8" }
            }));
          }
          return origFetch.apply(this, arguments).catch(function (err) {
            var fallbackLines = getUnlockedSceneLines(sceneName, readVisited());
            if (offlineEnabled && fallbackLines) {
              return new Response(fallbackLines.join("\n"), {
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
          if (offlineEnabled && sName) {
            xhr.addEventListener("error", function () {
              var fallbackLines = getUnlockedSceneLines(sName, readVisited());
              if (!fallbackLines || xhr.__csFallbackApplied) return;
              xhr.__csFallbackApplied = true;
              try {
                Object.defineProperty(xhr, "status", { value: 200 });
                Object.defineProperty(xhr, "readyState", { value: 4 });
                Object.defineProperty(xhr, "responseText", { value: fallbackLines.join("\n") });
                Object.defineProperty(xhr, "response", { value: fallbackLines.join("\n") });
              } catch (e) {}
              if (typeof xhr.onreadystatechange === "function") xhr.onreadystatechange();
              if (typeof xhr.onload === "function") xhr.onload();
            });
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
          req.onsuccess = function (ev) {
            resolve(ev.target.result);
          };
          req.onerror = function () {
            resolve(null);
          };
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
              if (typeof activeViewerRefresh === "function") activeViewerRefresh();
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

    function getUnlockedSceneLines(name, visited) {
      if (!name || visited.indexOf(name) === -1) return null;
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
      return next;
    }

    function readBarPos() {
      try {
        return localStorage.getItem(POS_KEY) === "bottom" ? "bottom" : "top";
      } catch (e) {
        return window.__barPos === "bottom" ? "bottom" : "top";
      }
    }

    function writeBarPos(pos) {
      window.__barPos = pos;
      try {
        localStorage.setItem(POS_KEY, pos);
      } catch (e) {}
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

      var s = getActiveScene();
      if (s && s.name) {
        add(s.name);
        recordVisited(s.name);
      }

      return names;
    }

    setInterval(function () {
      var s = getActiveScene();
      if (s && s.name) recordVisited(s.name);
    }, 1500);

    function exportOfflineHtml() {
      var active = getActiveScene();
      var currentName = active && active.name ? active.name : "startup";
      var visited = recordVisited(currentName);
      var unlockedScenes = {};
      var count = 0;

      visited.forEach(function (name) {
        var lines = getUnlockedSceneLines(name, visited);
        if (Array.isArray(lines) && lines.length) {
          unlockedScenes[name] = lines.slice();
          count++;
        }
      });

      if (!count) {
        statusEl.textContent = "No cached scenes yet";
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
        "body{margin:0;padding:48px 14px 32px;background:#121317;color:#e9ecef;font:16px/1.6 Georgia,serif;max-width:720px;margin-inline:auto;}" +
        "#bar{position:fixed;top:0;left:0;right:0;z-index:99;background:#1e2026;color:#fff;padding:6px 8px;display:flex;gap:6px;align-items:center;flex-wrap:wrap;font:12px monospace;border-bottom:1px solid #444;}" +
        "#text p{margin:0 0 12px;white-space:pre-wrap;}" +
        ".choice-btn{display:block;width:100%;text-align:left;margin:8px 0;padding:10px 12px;background:#222630;color:#f1f3f5;border:1px solid #4c566a;border-radius:6px;font:15px Georgia,serif;cursor:pointer;}" +
        ".choice-btn:active,.choice-btn:hover{background:#2d3340;border-color:#63e6be;}" +
        ".locked{padding:10px;border:1px solid #5c4b1e;background:#231e10;color:#ffd8a8;font:13px monospace;border-radius:6px;margin-top:12px;}" +
        "</style></head><body>" +
        "<div id=\"bar\"></div><div id=\"text\"></div>" +
        "<script>var BUNDLE=" + safeJson + ";<\/script>" +
        "<script>(function(){" +
        "var SAVE_KEY='cs_offline_saves_'+BUNDLE.slug;" +
        "var vars=Object.assign({},BUNDLE.initialStats||{});" +
        "var temps={};var curScene=BUNDLE.startScene;var lineNum=0;var callStack=[];var hist=[];" +
        "function readSaves(){try{return JSON.parse(localStorage.getItem(SAVE_KEY)||'null')||BUNDLE.saves||{};}catch(e){return BUNDLE.saves||{};}}" +
        "function writeSaves(o){BUNDLE.saves=o;try{localStorage.setItem(SAVE_KEY,JSON.stringify(o));}catch(e){}}" +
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
        "function snap(){return{sceneName:curScene,lineNum:lineNum,stats:JSON.parse(JSON.stringify(vars)),temps:JSON.parse(JSON.stringify(temps)),label:curScene+' @'+(lineNum+1)};}" +
        "function loadSnap(sn){if(!sn||!BUNDLE.scenes[sn.sceneName])return false;vars=Object.assign({},sn.stats||{});temps=Object.assign({},sn.temps||{});curScene=sn.sceneName;lineNum=Math.max(0,sn.lineNum||0);render();return true;}" +
        "var textEl=document.getElementById('text');var bar=document.getElementById('bar');" +
        "var sel=document.createElement('select');sel.style.cssText='padding:4px;background:#2c303a;color:#fff;border:1px solid #555;';" +
        "function syncSel(){var all=readSaves();sel.innerHTML='';for(var i=1;i<=12;i++){var o=document.createElement('option');o.value=String(i);o.textContent='Slot '+i+': '+(all[i]?all[i].label:'Empty');sel.appendChild(o);}}" +
        "function mkBtn(t,fn){var b=document.createElement('button');b.textContent=t;b.onclick=fn;return b;}" +
        "bar.appendChild(sel);" +
        "bar.appendChild(mkBtn('Save',function(){var all=readSaves();var lbl=prompt('Label:',curScene);if(lbl!==null){var sn=snap();sn.label=lbl||curScene;all[sel.value]=sn;writeSaves(all);syncSel();}}));" +
        "bar.appendChild(mkBtn('Load',function(){var all=readSaves();if(all[sel.value])loadSnap(all[sel.value]);}));" +
        "bar.appendChild(mkBtn('Back',function(){if(hist.length)loadSnap(hist.pop());}));" +
        "bar.appendChild(mkBtn('Resume Live Spot',function(){if(BUNDLE.snapshot)loadSnap(BUNDLE.snapshot);}));" +
        "bar.appendChild(mkBtn('Restart',function(){vars=Object.assign({},BUNDLE.initialStats||{});temps={};curScene=BUNDLE.startScene;lineNum=0;callStack=[];render();}));" +
        "syncSel();" +
        "function render(){" +
        "textEl.innerHTML='';" +
        "var lines=BUNDLE.scenes[curScene];" +
        "if(!lines){var lock=document.createElement('div');lock.className='locked';lock.textContent='Scene \"'+curScene+'.txt\" was not unlocked when this offline copy was exported.';textEl.appendChild(lock);return;}" +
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
        "if(/^\\*page_break\\b/.test(trim)){var nxt=document.createElement('button');nxt.className='choice-btn';nxt.textContent=fmt(trim.replace(/^\\*page_break\\s*/,'')||'Next');nxt.onclick=function(){hist.push(snap());lineNum++;render();window.scrollTo(0,0);};textEl.appendChild(nxt);return;}" +
        "if(/^\\*finish\\b/.test(trim)){var idx=BUNDLE.sceneOrder.indexOf(curScene);var nextName=idx>=0?BUNDLE.sceneOrder[idx+1]:null;var fin=document.createElement('button');fin.className='choice-btn';fin.textContent=nextName?'Next Chapter ('+nextName+'.txt)':'End of Unlocked Offline Scenes';fin.onclick=function(){if(nextName){hist.push(snap());curScene=nextName;temps={};lineNum=0;render();window.scrollTo(0,0);}};textEl.appendChild(fin);return;}" +
        "if(/^\\*(fake_choice|choice)\\b/.test(trim)){var isFake=/^\\*fake_choice\\b/.test(trim);var opts=[];var scan=lineNum+1;while(scan<lines.length){var ol=lines[scan]||'';var ot=ol.trim();var oi=indentOf(ol);if(ot&&oi<=ind)break;if(ot.indexOf('#')===0&&oi>ind){var bodyStart=scan+1;var bodyEnd=bodyStart;while(bodyEnd<lines.length){var bl=lines[bodyEnd]||'';if(bl.trim()&&indentOf(bl)<=oi)break;bodyEnd++;}opts.push({label:ot.slice(1).trim(),start:bodyStart,end:bodyEnd});scan=bodyEnd;continue;}scan++;}" +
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
      statusEl.textContent = "Exported " + count + " unlocked scene(s)";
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
        statusEl.textContent = "No active scene found";
        return false;
      }

      var textEl = document.getElementById("text");
      if (textEl) textEl.innerHTML = "";

      var rawScene = window.allScenes && window.allScenes[data.sceneName];
      if (rawScene && Array.isArray(rawScene.lines)) {
        s.lines = rawScene.lines.slice();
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
        "position:fixed;inset:12px;z-index:99999;background:#16181d;color:#f1f3f5;" +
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
              statusEl.textContent = "Export copied";
            }).catch(function () {
              document.execCommand("copy");
              statusEl.textContent = "Export copied";
            });
          } else {
            document.execCommand("copy");
            statusEl.textContent = "Export copied";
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
          statusEl.textContent = "Export downloaded";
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
            refreshBar();
            statusEl.textContent = "Saves imported";
            modal.remove();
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

    function openSceneViewer() {
      var existing = document.getElementById("cs-code-modal");
      if (existing) {
        activeViewerRefresh = null;
        existing.remove();
        return;
      }
      var s = getActiveScene();
      var currentName = s && s.name ? s.name : "startup";
      var selectedName = currentName;

      var modal = document.createElement("div");
      modal.id = "cs-code-modal";
      modal.style.cssText =
        "position:fixed;inset:12px;z-index:99999;background:#16181d;color:#f1f3f5;" +
        "border:1px solid #444;border-radius:8px;display:flex;flex-direction:column;gap:8px;padding:12px;font-family:monospace;";

      var top = document.createElement("div");
      top.style.cssText = "display:flex;justify-content:space-between;align-items:center;gap:8px;";
      var titleSpan = document.createElement("span");
      top.appendChild(titleSpan);

      var closeBtn = document.createElement("button");
      closeBtn.textContent = "Close";
      closeBtn.style.cssText = "padding:6px 10px;";
      closeBtn.onclick = function () {
        activeViewerRefresh = null;
        modal.remove();
      };
      top.appendChild(closeBtn);

      var progressRow = document.createElement("div");
      progressRow.style.cssText = "display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:11px;color:#b8c0cc;";
      var progressMeta = document.createElement("span");
      var resetBtn = document.createElement("button");
      resetBtn.textContent = "Reset visited";
      resetBtn.style.cssText = "padding:2px 8px;font-size:11px;";
      resetBtn.onclick = function () {
        if (confirm("Reset visited scene progress and cached code for this game?")) {
          resetVisited(currentName);
          selectedName = currentName;
          renderProgress();
          renderLines();
          statusEl.textContent = "Visited scenes reset";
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

      var sceneListBox = document.createElement("div");
      sceneListBox.style.cssText =
        "max-height:110px;overflow:auto;padding:6px 8px;background:#0e1014;border:1px solid #333;" +
        "display:flex;flex-wrap:wrap;gap:6px;font-size:11px;";

      function renderProgress() {
        var allNames = collectSceneNames();
        var visited = recordVisited(currentName);
        var totalCount = allNames.length || 1;
        var visitedCount = allNames.filter(function (n) { return visited.indexOf(n) !== -1; }).length;
        var pct = Math.round((visitedCount / totalCount) * 100);
        var viewIdx = allNames.indexOf(selectedName);

        titleSpan.textContent = selectedName + ".txt (" + (viewIdx >= 0 ? viewIdx + 1 : 1) + "/" + totalCount + ")";
        progressMeta.textContent =
          "Scenes known: " + totalCount + " | Visited: " + visitedCount + "/" + totalCount + " (" + pct + "%) — tap unlocked chip to view";
        progressFill.style.width = pct + "%";

        sceneListBox.innerHTML = "";
        allNames.forEach(function (name, idx) {
          var chip = document.createElement("span");
          var isCurrent = name === currentName;
          var isSeen = visited.indexOf(name) !== -1;
          var isViewing = name === selectedName;
          chip.textContent = (idx + 1) + ". " + name + ".txt" + (isCurrent ? " [HERE]" : isSeen ? " [✓]" : " [Locked]");
          chip.style.cssText =
            "padding:2px 6px;border-radius:4px;border:1px solid " +
            (isViewing ? "#ffd43b" : isCurrent ? "#63e6be" : isSeen ? "#4c6ef5" : "#444") +
            ";color:" + (isViewing ? "#ffd43b" : isCurrent ? "#63e6be" : isSeen ? "#bac8ff" : "#868e96") +
            ";cursor:" + (isSeen ? "pointer" : "not-allowed") + ";";
          if (isSeen) {
            chip.onclick = function () {
              selectedName = name;
              renderProgress();
              renderLines();
            };
          } else {
            chip.title = "Visit this scene in-game first to unlock its code.";
          }
          sceneListBox.appendChild(chip);
        });
      }

      var searchInput = document.createElement("input");
      searchInput.type = "search";
      searchInput.placeholder = "Search selected unlocked scene lines...";
      searchInput.style.cssText =
        "width:100%;box-sizing:border-box;padding:6px 8px;background:#0e1014;color:#fff;" +
        "border:1px solid #555;font-family:monospace;font-size:12px;";

      var pre = document.createElement("pre");
      pre.style.cssText =
        "flex:1;overflow:auto;margin:0;padding:10px;background:#0e1014;white-space:pre-wrap;word-break:break-word;font-size:12px;";

      function renderLines() {
        var visited = readVisited();
        var lines = getUnlockedSceneLines(selectedName, visited);
        if (!lines) {
          pre.textContent =
            visited.indexOf(selectedName) === -1
              ? "Locked: visit " + selectedName + ".txt in-game first to unlock its code."
              : "Cached lines unavailable for " + selectedName + ".txt (re-enter it once to cache).";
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

      activeViewerRefresh = renderLines;
      searchInput.oninput = renderLines;

      modal.appendChild(top);
      modal.appendChild(progressRow);
      modal.appendChild(progressTrack);
      modal.appendChild(sceneListBox);
      modal.appendChild(searchInput);
      modal.appendChild(pre);
      document.body.appendChild(modal);
      renderProgress();
      renderLines();
    }

    function openCheatModal() {
      var existing = document.getElementById("cs-cheat-modal");
      if (existing) {
        existing.remove();
        return;
      }

      var stats = window.stats;
      if (!stats) {
        statusEl.textContent = "Stats not ready yet";
        return;
      }

      var modal = document.createElement("div");
      modal.id = "cs-cheat-modal";
      modal.style.cssText =
        "position:fixed;inset:12px;z-index:99999;background:#16181d;color:#f1f3f5;" +
        "border:1px solid #444;border-radius:8px;display:flex;flex-direction:column;gap:8px;padding:12px;font-family:monospace;";

      var header = document.createElement("div");
      header.style.cssText = "display:flex;justify-content:space-between;align-items:center;";
      header.textContent = "Edit Stats";

      var closeBtn = document.createElement("button");
      closeBtn.textContent = "Close";
      closeBtn.style.cssText = "padding:6px 10px;";
      closeBtn.onclick = function () { modal.remove(); };
      header.appendChild(closeBtn);

      var searchInput = document.createElement("input");
      searchInput.type = "search";
      searchInput.placeholder = "Filter stats...";
      searchInput.style.cssText =
        "width:100%;box-sizing:border-box;padding:6px 8px;background:#0e1014;color:#fff;" +
        "border:1px solid #555;font-family:monospace;font-size:12px;";

      var list = document.createElement("div");
      list.style.cssText = "flex:1;overflow:auto;display:flex;flex-direction:column;gap:8px;";

      var rows = [];
      var skip = { scene: true, sceneName: true, choice_title: true, choice_purchased_adfree: true };
      Object.keys(stats).forEach(function (key) {
        if (skip[key] || key.indexOf("choice_") === 0) return;
        var val = stats[key];
        var t = typeof val;
        if (t !== "number" && t !== "string" && t !== "boolean") return;

        var row = document.createElement("div");
        row.style.cssText = "display:flex;align-items:center;gap:8px;";

        var label = document.createElement("span");
        label.textContent = key;
        label.style.cssText = "flex:1;font-size:12px;word-break:break-word;";

        var input;
        if (t === "boolean") {
          input = document.createElement("input");
          input.type = "checkbox";
          input.checked = val;
          input.onchange = function () {
            stats[key] = input.checked;
            statusEl.textContent = key + " = " + stats[key];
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
            "width:140px;padding:4px;background:#0e1014;color:#fff;border:1px solid #555;font-family:monospace;";
          input.onchange = function () {
            stats[key] = input.value;
            statusEl.textContent = key + " = " + stats[key];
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
            stats[key] = Number(input.value);
            statusEl.textContent = key + " = " + stats[key];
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

      modal.appendChild(header);
      modal.appendChild(searchInput);
      modal.appendChild(list);
      document.body.appendChild(modal);
    }

    var bar = document.createElement("div");
    bar.style.cssText =
      "position:fixed;left:0;right:0;z-index:9999;background:#1e2026;color:#fff;" +
      "padding:6px 8px;display:flex;gap:6px;align-items:center;flex-wrap:wrap;font-size:12px;";

    document.addEventListener("click", function (ev) {
      if (bar.contains(ev.target)) return;
      var btn = ev.target && ev.target.closest ? ev.target.closest("button.next, input[type='submit'], button") : null;
      if (!btn) return;
      if (btn.id === "statsButton" || btn.id === "menuButton" || btn.id === "restartButton") return;
      var snap = captureSnapshot("history");
      var last = historyStack[historyStack.length - 1];
      if (!last || last.sceneName !== snap.sceneName || last.lineNum !== snap.lineNum) {
        historyStack.push(snap);
        if (historyStack.length > MAX_HISTORY) historyStack.shift();
      }
    }, true);

    var barPos = readBarPos();
    var collapsed = false;
    var toggleBtn = document.createElement("button");
    toggleBtn.textContent = "Hide";

    var posBtn = document.createElement("button");

    var slotSelect = document.createElement("select");
    slotSelect.style.cssText = "padding:4px;background:#2c303a;color:#fff;border:1px solid #555;";

    function refreshBar() {
      var all = readAllSaves();
      var current = slotSelect.value || "1";
      var total = getTotalSlots(all);
      slotSelect.innerHTML = "";
      for (var i = 1; i <= total; i++) {
        var opt = document.createElement("option");
        opt.value = String(i);
        opt.textContent = "Slot " + i + ": " + (all[String(i)] ? all[String(i)].label : "Empty");
        slotSelect.appendChild(opt);
      }
      slotSelect.value = Number(current) <= total ? current : "1";
    }

    var addSlotBtn = document.createElement("button");
    addSlotBtn.textContent = "+ Slot";
    addSlotBtn.onclick = function () {
      var next = getTotalSlots(readAllSaves()) + 1;
      window.__extraMaxSlot = next;
      refreshBar();
      slotSelect.value = String(next);
      statusEl.textContent = "Added Slot " + next;
    };

    var saveBtn = document.createElement("button");
    saveBtn.textContent = "Save";
    saveBtn.onclick = function () {
      var label = prompt("Label for Slot " + slotSelect.value + ":", "Scene save");
      if (label !== null) {
        var all = readAllSaves();
        all[String(slotSelect.value)] = captureSnapshot(label || "Saved");
        writeAllSaves(all);
        refreshBar();
        statusEl.textContent = "Saved Slot " + slotSelect.value;
      }
    };

    var loadBtn = document.createElement("button");
    loadBtn.textContent = "Load";
    loadBtn.onclick = function () {
      var all = readAllSaves();
      var data = all[String(slotSelect.value)];
      if (!data) {
        statusEl.textContent = "Slot " + slotSelect.value + " is empty";
        return;
      }
      if (restoreSnapshot(data)) {
        statusEl.textContent = "Loaded Slot " + slotSelect.value;
      }
    };

    var delBtn = document.createElement("button");
    delBtn.textContent = "Del";
    delBtn.onclick = function () {
      var slot = slotSelect.value;
      var all = readAllSaves();
      if (!all[String(slot)]) {
        statusEl.textContent = "Slot " + slot + " is already empty";
        return;
      }
      if (confirm("Delete Slot " + slot + " (" + all[String(slot)].label + ")?")) {
        delete all[String(slot)];
        writeAllSaves(all);
        refreshBar();
        statusEl.textContent = "Deleted Slot " + slot;
      }
    };

    var backBtn = document.createElement("button");
    backBtn.textContent = "Back";
    backBtn.onclick = function () {
      if (!historyStack.length) {
        statusEl.textContent = "Nothing to undo";
        return;
      }
      var prev = historyStack.pop();
      if (restoreSnapshot(prev)) {
        statusEl.textContent = "Stepped back";
      }
    };

    var exportBtn = document.createElement("button");
    exportBtn.textContent = "Export";
    exportBtn.onclick = function () { openSaveTransferModal("export"); };

    var importBtn = document.createElement("button");
    importBtn.textContent = "Import";
    importBtn.onclick = function () { openSaveTransferModal("import"); };

    var offlineBtn = document.createElement("button");
    var dlOfflineBtn = document.createElement("button");
    dlOfflineBtn.textContent = "DL Offline";
    dlOfflineBtn.onclick = exportOfflineHtml;

    function syncOfflineButtons() {
      offlineBtn.textContent = offlineEnabled ? "Offline: On" : "Offline: Off";
      dlOfflineBtn.style.display = !collapsed && offlineEnabled ? "" : "none";
    }

    offlineBtn.onclick = function () {
      offlineEnabled = !offlineEnabled;
      writeOfflineEnabled(offlineEnabled);
      syncOfflineButtons();
      applyBarPosition();
      statusEl.textContent = offlineEnabled ? "Offline mode enabled for this game" : "Offline mode off";
    };

    var codeBtn = document.createElement("button");
    codeBtn.textContent = "Show Code";
    codeBtn.onclick = openSceneViewer;

    var cheatBtn = document.createElement("button");
    cheatBtn.textContent = "Cheats";
    cheatBtn.onclick = openCheatModal;

    var statusEl = document.createElement("span");
    statusEl.style.cssText = "margin-left:auto;color:#9be7a8;font-size:11px;";

    var collapsibleItems = [slotSelect, addSlotBtn, saveBtn, loadBtn, delBtn, backBtn, exportBtn, importBtn, offlineBtn, dlOfflineBtn, codeBtn, cheatBtn, statusEl, posBtn];

    function applyBarPosition() {
      syncOfflineButtons();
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
      toggleBtn.textContent = collapsed ? "Show" : "Hide";
      collapsibleItems.forEach(function (el) {
        el.style.display = collapsed ? "none" : "";
      });
      applyBarPosition();
    };

    collapsibleItems.forEach(function (el) {
      bar.appendChild(el);
    });
    bar.appendChild(toggleBtn);
    refreshBar();
    document.body.appendChild(bar);
    applyBarPosition();
  }
})();
