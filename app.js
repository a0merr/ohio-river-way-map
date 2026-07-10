/* =========================================================================
   Ohio River Way - Verified Improvements Map
   Vanilla JS + Leaflet. No framework, no build step.

   Data source: data/sites.json (canonical, human-editable).
   When opened over http(s) we fetch() that file directly. When opened by
   double-clicking index.html (file://), browsers block fetch of local JSON,
   so we fall back to the auto-generated data/sites.js snapshot
   (window.ORW_DATA). Both are produced by build_data.py.
   ========================================================================= */

(function () {
  "use strict";

  /* ---- amenity vocabulary: glyph + readable label ---- */
  var AMENITY = {
    access:       { glyph: "🛶", label: "Access / ramp" },   // canoe
    marina:       { glyph: "⚓",       label: "Marina" },          // anchor
    park:         { glyph: "🌳", label: "Park" },            // tree
    historic:     { glyph: "🏰", label: "Historic site" },   // castle
    interpretive: { glyph: "📖", label: "Interpretive" },    // book
    museum:       { glyph: "🏛", label: "Museum" },          // classical bldg
    garden:       { glyph: "🌷", label: "Garden" },          // tulip
    outfitter:    { glyph: "🚣", label: "Outfitter" },       // rowboat
    landmark:     { glyph: "🗼", label: "Landmark" },        // tower
    destination:  { glyph: "⭐",       label: "Destination" }      // star
  };

  var REC_LABEL = {
    keep:   "Keep",
    update: "Update",
    add:    "Add",
    remove: "Remove",
    verify: "Verify / awaiting"
  };
  // short labels for the compact site-list chips (avoid wrapping)
  var REC_SHORT = {
    keep: "Keep", update: "Update", add: "Add", remove: "Remove", verify: "Verify"
  };

  // honor the OS "reduce motion" setting: no fly animations, no count-ups
  var REDUCE_MOTION = window.matchMedia &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* ---------- application state ---------- */
  var DATA = null;
  var map = null;
  var markers = {};                 // id -> { marker, site }
  var activeRec = {                 // recommendation filter state
    keep: true, update: true, add: true, remove: true, verify: true
  };
  var activeAmenity = {};           // amenity type -> bool
  var searchTerm = "";
  var corridorBounds = null;

  /* =======================================================================
     DATA LOADING (fetch with file:// fallback)
     ======================================================================= */
  function loadData() {
    if (window.ORW_DATA) { return Promise.resolve(window.ORW_DATA); }
    return fetch("data/sites.json")
      .then(function (r) {
        if (!r.ok) { throw new Error("HTTP " + r.status); }
        return r.json();
      })
      .catch(function () {
        // file:// or fetch blocked -> load the generated snapshot
        return new Promise(function (resolve, reject) {
          var s = document.createElement("script");
          s.src = "data/sites.js";
          s.onload = function () {
            if (window.ORW_DATA) { resolve(window.ORW_DATA); }
            else { reject(new Error("sites.js loaded but ORW_DATA missing")); }
          };
          s.onerror = function () { reject(new Error("Could not load site data")); };
          document.head.appendChild(s);
        });
      });
  }

  /* =======================================================================
     MAP + MARKERS
     ======================================================================= */
  function initMap() {
    var b = DATA.meta.bounds;
    corridorBounds = L.latLngBounds([b.south, b.west], [b.north, b.east]);

    map = L.map("map", {
      zoomControl: true,
      scrollWheelZoom: true,
      maxZoom: 18
    }).fitBounds(corridorBounds.pad(0.04));

    var tiles = L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: "&copy; OpenStreetMap contributors"
    });
    // surface a friendly note if tiles can't load (offline) - pins still render
    var noted = false;
    tiles.on("tileerror", function () {
      if (!noted) { noted = true; document.getElementById("tileNote").classList.remove("hidden"); }
    });
    tiles.addTo(map);
  }

  // build the corner status badge (most salient single indicator)
  function pinBadge(site) {
    if (site.operatingStatus === "closed")       { return "⛔"; }      // no entry
    if (site.operatingStatus === "opening_soon") { return "🆕"; } // NEW
    if (site.accessType === "paid")              { return "💲"; } // money
    if (site.accessType === "private" ||
        site.accessType === "restricted")        { return "🔒"; } // lock
    if (site.accessType === "no_river_access")   { return "🚫"; } // prohibited
    if (site.operatingStatus === "seasonal")     { return "📅"; } // calendar
    return "";
  }

  function makeIcon(site) {
    var amen = AMENITY[site.type] || AMENITY.access;
    var badge = pinBadge(site);
    var html =
      '<div class="pin-body"><span class="pin-glyph">' + amen.glyph + "</span></div>" +
      (badge ? '<span class="pin-badge">' + badge + "</span>" : "");
    return L.divIcon({
      className: "orw-pin rec-" + site.recommendation,
      html: html,
      iconSize: [30, 30],
      iconAnchor: [6, 30],       // tip of the teardrop
      popupAnchor: [9, -28]
    });
  }

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function badgeChips(site) {
    var out = [];
    if (site.accessType === "paid")            { out.push('<span class="pop-badge pay">💲 Paid access</span>'); }
    if (site.accessType === "private")         { out.push('<span class="pop-badge warn">🔒 Private</span>'); }
    if (site.accessType === "restricted")      { out.push('<span class="pop-badge warn">🔒 Restricted</span>'); }
    if (site.accessType === "no_river_access") { out.push('<span class="pop-badge">🚫🛶 No river access</span>'); }
    if (site.accessType === "public_free")     { out.push('<span class="pop-badge">✓ Public / free</span>'); }
    return out.join("");
  }

  function ribbon(site) {
    if (site.operatingStatus === "closed")       { return '<div class="ribbon ribbon-closed">⛔ Temporarily closed</div>'; }
    if (site.operatingStatus === "opening_soon") { return '<div class="ribbon ribbon-soon">🆕 Opening soon</div>'; }
    if (site.operatingStatus === "seasonal")     { return '<div class="ribbon ribbon-seasonal">📅 Seasonal</div>'; }
    return "";
  }

  function verifyBlock(site) {
    if (site.verificationState === "verified") {
      var who = site.verifiedWith ? esc(site.verifiedWith) : "stakeholder";
      var when = site.verifiedDate ? ", " + esc(site.verifiedDate) : "";
      return '<div class="pop-verified">✓ <strong>Verified</strong> with ' + who + when + ".</div>";
    }
    if (site.verificationState === "lead_unverified") {
      return '<div class="pop-lead">🔎 <strong>Lead</strong> &mdash; reported but not yet confirmed.</div>';
    }
    return '<div class="pop-await">⏳ <strong>Awaiting contact</strong> &mdash; stakeholder reply pending.</div>';
  }

  function contactBlock(c) {
    if (!c) { return ""; }
    var parts = ['<div class="pop-contact">'];
    if (c.org)   { parts.push('<div class="ct-org">' + esc(c.org) + "</div>"); }
    if (c.name)  { parts.push("<div>" + esc(c.name) + "</div>"); }
    if (c.phone) { parts.push('<div>☎ <a href="tel:' + esc(c.phone.replace(/[^0-9+]/g, "")) + '">' + esc(c.phone) + "</a></div>"); }
    if (c.email) { parts.push('<div>✉ <a href="mailto:' + esc(c.email) + '">' + esc(c.email) + "</a></div>"); }
    parts.push("</div>");
    return parts.join("");
  }

  function fact(dt, dd) {
    if (!dd) { return ""; }
    return "<dt>" + dt + "</dt><dd>" + esc(dd) + "</dd>";
  }

  function buildPopup(site) {
    var amen = AMENITY[site.type] || AMENITY.access;
    var rc = site.recommendation;
    var head =
      '<div class="pop-head rec-' + rc + '">' +
        '<span class="pop-rec-tag">' + esc(REC_LABEL[rc] || rc) + "</span>" +
        "<h3>" + esc(site.name) + "</h3>" +
        '<div class="pop-sub">' + amen.glyph + " " + esc(amen.label) +
          " &middot; " + esc(site.bank) +
          (site.city ? " &middot; " + esc(site.city) : "") +
          (site.approxRiverMile ? " &middot; RM ~" + esc(site.approxRiverMile) : "") +
        "</div>" +
      "</div>";

    var facts =
      fact("Hours", site.hours) +
      fact("Fees", site.fees) +
      fact("Access", site.access);

    var improve = site.improvement
      ? '<p class="pop-improve"><b>Field note:</b> ' + esc(site.improvement) + "</p>"
      : "";

    var summary = site.summary ? "<p>" + esc(site.summary) + "</p>" : "";

    var approx = site.coordPrecision === "approx"
      ? '<div class="pop-approx">📍 GPS needs verification &mdash; this pin is approximate.</div>'
      : "";

    var onmap = '<div class="pop-onmap">On live paddletheohio.com map: <strong>' +
      (site.onCurrentMap ? "yes" : "no") + "</strong></div>";

    var sources = (site.sources && site.sources.length)
      ? '<div class="pop-sources">Sources: ' + esc(site.sources.join(" · ")) + "</div>"
      : "";

    var body =
      '<div class="pop-body">' +
        ribbon(site) +
        (badgeChips(site) ? '<div class="pop-badges">' + badgeChips(site) + "</div>" : "") +
        improve +
        summary +
        (facts ? '<dl class="pop-facts">' + facts + "</dl>" : "") +
        verifyBlock(site) +
        contactBlock(site.contact) +
        onmap +
        approx +
        sources +
      "</div>";

    return '<div class="pop">' + head + body + "</div>";
  }

  function addMarkers() {
    DATA.sites.forEach(function (site) {
      if (site.lat == null || site.lng == null) { return; }
      var m = L.marker([site.lat, site.lng], {
        icon: makeIcon(site),
        title: site.name,
        riseOnHover: true
      });
      m.bindPopup(buildPopup(site), { maxWidth: 300, autoPanPadding: [30, 60] });
      m.addTo(map);
      markers[site.id] = { marker: m, site: site };
    });
  }

  /* =======================================================================
     SIDE PANEL: counts, filters, site list, amenity chips, audit
     ======================================================================= */
  function recColor(rec) {
    return getComputedStyle(document.documentElement)
      .getPropertyValue("--c-" + rec).trim() || "#666";
  }

  // fly to a site's pin and open its popup (instant under reduced motion)
  function goToSite(ref) {
    if (REDUCE_MOTION) {
      map.setView([ref.site.lat, ref.site.lng], 14);
      ref.marker.openPopup();
      return;
    }
    map.flyTo([ref.site.lat, ref.site.lng], 14, { duration: 0.8 });
    setTimeout(function () { ref.marker.openPopup(); }, 820);
  }

  function animateCount(el, target) {
    if (REDUCE_MOTION) { el.textContent = target; return; }
    var dur = 750, start = null;
    // guarantee the final value lands even if rAF is throttled/paused
    var safety = setTimeout(function () { el.textContent = target; }, dur + 400);
    function step(ts) {
      if (!start) { start = ts; }
      var p = Math.min((ts - start) / dur, 1);
      el.textContent = Math.round(p * target);
      if (p < 1) { requestAnimationFrame(step); }
      else { clearTimeout(safety); el.textContent = target; }
    }
    requestAnimationFrame(step);
  }

  function renderCounts() {
    var t = DATA.counts.recommendation;
    document.querySelectorAll("#whatChanged .stat[data-rec]").forEach(function (el) {
      var rec = el.getAttribute("data-rec");
      animateCount(el.querySelector(".stat-num"), t[rec] || 0);
    });
    var resp = document.querySelector(".stat-resp .stat-num");
    animateCount(resp, DATA.counts.stakeholdersResponded || 0);

    document.querySelectorAll("[data-reccount]").forEach(function (el) {
      var rec = el.getAttribute("data-reccount");
      el.textContent = t[rec] || 0;
    });
  }

  // freshness stamp under the counters - meta.dataAsOf is an ISO date, or
  // absent on an undated build (then the stamp stays hidden). Split the parts
  // by hand: new Date("YYYY-MM-DD") parses as UTC midnight, which would show
  // the previous day to US viewers.
  function renderAsOf() {
    var iso = DATA.meta.dataAsOf, el = document.getElementById("dataAsOf");
    if (!el || !iso) { return; }
    var MONTHS = ["January", "February", "March", "April", "May", "June", "July",
                  "August", "September", "October", "November", "December"];
    var p = String(iso).split("-");
    var m = MONTHS[+p[1] - 1];
    el.textContent = "Data as of " + (m ? m + " " + (+p[2]) + ", " + p[0] : iso);
    el.classList.remove("hidden");
  }

  function renderAmenityChips() {
    var present = {};
    DATA.sites.forEach(function (s) { present[s.type] = (present[s.type] || 0) + 1; });
    var wrap = document.getElementById("amenityFilters");
    Object.keys(AMENITY).forEach(function (type) {
      if (!present[type]) { return; }
      activeAmenity[type] = true;
      var chip = document.createElement("button");
      chip.className = "chip";
      chip.setAttribute("data-amenity", type);
      chip.setAttribute("aria-pressed", "true");
      chip.innerHTML = AMENITY[type].glyph + " " + AMENITY[type].label + " (" + present[type] + ")";
      chip.addEventListener("click", function () {
        activeAmenity[type] = !activeAmenity[type];
        chip.classList.toggle("off", !activeAmenity[type]);
        chip.setAttribute("aria-pressed", String(activeAmenity[type]));
        applyFilters();
      });
      wrap.appendChild(chip);
    });
  }

  function renderSiteList() {
    var ol = document.getElementById("siteList");
    DATA.sites.forEach(function (site) {
      var li = document.createElement("li");
      var hasPin = !!markers[site.id];
      li.className = "site-item" + (hasPin ? "" : " site-item--nopin");
      li.setAttribute("data-id", site.id);
      if (!hasPin) {
        li.setAttribute("title", "No map pin yet - coordinates not verified");
      }

      var amen = AMENITY[site.type] || AMENITY.access;
      var badge = pinBadge(site);

      li.innerHTML =
        '<span class="site-dot" style="background:' + recColor(site.recommendation) + '"></span>' +
        "<div>" +
          '<div class="site-name">' + esc(site.name) + "</div>" +
          '<div class="site-meta">' + amen.glyph + " " + esc(amen.label) +
            " &middot; " + esc(site.city || site.bank) +
            " &middot; <span class=\"tag tag-" + site.recommendation + '">' + esc(REC_SHORT[site.recommendation]) + "</span>" +
          "</div>" +
        "</div>" +
        '<div style="text-align:right">' +
          '<div class="site-rm">RM ~' + esc(site.approxRiverMile || "?") + "</div>" +
          '<div class="site-badges">' + badge +
            (hasPin ? "" : ' <span class="nopin-tag">no pin yet</span>') + "</div>" +
        "</div>";

      function activate() {
        var ref = markers[site.id];
        if (!ref) { return; }
        goToSite(ref);
        if (window.matchMedia("(max-width: 820px)").matches) {
          document.getElementById("app").classList.add("panel-closed");
        }
      }
      li.setAttribute("tabindex", "0");
      li.setAttribute("role", "button");
      li.addEventListener("click", activate);
      li.addEventListener("keydown", function (e) {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); activate(); }
      });
      ol.appendChild(li);
    });
  }

  function renderAudit() {
    var list = DATA.auditFindings || [];
    document.getElementById("auditCount").textContent = list.length;
    var byTown = {};
    list.forEach(function (f) { (byTown[f.town] = byTown[f.town] || []).push(f); });
    var host = document.getElementById("auditList");
    Object.keys(byTown).forEach(function (town) {
      var h = document.createElement("div");
      h.className = "audit-town";
      h.textContent = town;
      host.appendChild(h);
      byTown[town].forEach(function (f) {
        var row = document.createElement("div");
        row.className = "audit-item";
        row.innerHTML =
          '<span class="tag tag-' + (f.kind === "add" ? "add" : "update") + '">' + f.kind + "</span>" +
          '<span><span class="amen">' + esc(f.amenity) + ":</span> " + esc(f.detail) + "</span>";
        host.appendChild(row);
      });
    });
  }

  /* =======================================================================
     FILTERING
     ======================================================================= */
  function matchesSearch(site) {
    if (!searchTerm) { return true; }
    var hay = [
      site.name, site.city, site.county, site.summary, site.improvement,
      site.access, site.hours, site.fees, site.id, (AMENITY[site.type] || {}).label
    ].join(" ").toLowerCase();
    return hay.indexOf(searchTerm) !== -1;
  }

  function visible(site) {
    return activeRec[site.recommendation] &&
           activeAmenity[site.type] !== false &&
           matchesSearch(site);
  }

  function applyFilters() {
    var shown = 0;
    DATA.sites.forEach(function (site) {
      var ref = markers[site.id];
      var show = visible(site);
      if (ref) {
        if (show) { if (!map.hasLayer(ref.marker)) { ref.marker.addTo(map); } }
        else      { if (map.hasLayer(ref.marker)) { map.removeLayer(ref.marker); } }
      }
      var li = document.querySelector('.site-item[data-id="' + site.id + '"]');
      if (li) { li.classList.toggle("hide", !show); }
      if (show) { shown++; }
    });
    // reflect rec state on the header stat chips
    document.querySelectorAll("#whatChanged .stat[data-rec]").forEach(function (el) {
      var on = activeRec[el.getAttribute("data-rec")];
      el.classList.toggle("dim", !on);
      el.setAttribute("aria-pressed", String(on));
    });
    // tell the user what the filters are doing - especially "nothing matches"
    var status = document.getElementById("filterStatus");
    if (status) {
      var total = DATA.sites.length;
      if (shown === total) { status.textContent = ""; }
      else if (shown === 0) {
        status.textContent = "No sites match - clear the search or re-enable filters.";
      } else {
        status.textContent = "Showing " + shown + " of " + total + " sites.";
      }
    }
  }

  /* =======================================================================
     WIRING
     ======================================================================= */
  function wireControls() {
    // recommendation checkboxes
    document.querySelectorAll(".rec-toggle").forEach(function (cb) {
      cb.addEventListener("change", function () {
        activeRec[cb.value] = cb.checked;
        applyFilters();
      });
    });
    // header stat chips toggle their recommendation
    document.querySelectorAll("#whatChanged .stat[data-rec]").forEach(function (el) {
      el.addEventListener("click", function () {
        var rec = el.getAttribute("data-rec");
        var cb = document.querySelector('.rec-toggle[value="' + rec + '"]');
        cb.checked = !cb.checked;
        activeRec[rec] = cb.checked;
        applyFilters();
      });
    });
    // search
    var s = document.getElementById("search");
    s.addEventListener("input", function () {
      searchTerm = s.value.trim().toLowerCase();
      applyFilters();
    });
    // reset view
    document.getElementById("resetView").addEventListener("click", function () {
      map.fitBounds(corridorBounds.pad(0.04));
    });
    // panel toggle (mobile)
    document.getElementById("panelToggle").addEventListener("click", function () {
      document.getElementById("app").classList.toggle("panel-closed");
    });
    // collapsible sections (keyboard-operable: they act as buttons)
    document.querySelectorAll(".collapsible").forEach(function (h) {
      var target = document.getElementById(h.getAttribute("data-target"));
      if (!target) { return; }
      h.setAttribute("tabindex", "0");
      h.setAttribute("role", "button");
      h.setAttribute("aria-expanded", String(!target.classList.contains("hidden")));
      function toggle() {
        var nowHidden = target.classList.toggle("hidden");
        h.classList.toggle("collapsed", nowHidden);
        h.setAttribute("aria-expanded", String(!nowHidden));
      }
      h.addEventListener("click", toggle);
      h.addEventListener("keydown", function (e) {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); }
      });
    });
  }

  // deep link: index.html#site=OR-23 flies to and opens that site's popup
  // (tolerates an unpadded number, e.g. #site=OR-1 -> OR-01)
  function openFromHash() {
    var m = (location.hash || "").match(/site=OR-?(\d+)/i);
    if (!m) { return; }
    var num = m[1];
    var ref = markers["OR-" + num] ||
              markers["OR-" + (num.length < 2 ? "0" + num : num)];
    if (!ref) { return; }
    goToSite(ref);
  }

  function showError(msg) {
    var el = document.getElementById("map");
    el.innerHTML = '<div style="padding:24px;font-family:sans-serif;color:#333">' +
      "<h3>Could not load site data</h3><p>" + esc(msg) + "</p>" +
      "<p>If you opened this by double-clicking, make sure <code>data/sites.js</code> exists " +
      "(run <code>py build_data.py</code>), or serve the folder with " +
      "<code>py -m http.server</code> and open the localhost URL.</p></div>";
  }

  /* ---------- boot ---------- */
  loadData()
    .then(function (data) {
      DATA = data;
      // start with all present amenities on
      initMap();
      addMarkers();
      renderCounts();
      renderAsOf();
      renderAmenityChips();
      renderSiteList();
      renderAudit();
      wireControls();
      applyFilters();
      openFromHash();
      window.addEventListener("hashchange", openFromHash);
      // on phones, open to the map (panel is an overlay)
      if (window.matchMedia("(max-width: 820px)").matches) {
        document.getElementById("app").classList.add("panel-closed");
      }
    })
    .catch(function (err) {
      showError(err.message || String(err));
    });
})();
