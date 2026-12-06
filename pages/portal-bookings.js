/* Owner Portal — Bookings tab loader.
   Loaded by owner-portal.html via <script src="portal-bookings.js"></script>
   (see portal-bookings-fragment.html for the insertion spec).
   Reads venue_bookings through the portal's own Supabase client (window.sb)
   and the owner's session token — no key lives in this file. Owner-only:
   the portal's owner gate already runs before this tab is reachable, and
   RLS on venue_bookings allows SELECT only to owner accounts.
   If the table is not live yet (SQL not run in the dashboard), the tab says
   so honestly instead of showing an empty list. */
(function(){
  var REST = "https://mkyrzikeqpqncgemlsds.supabase.co/rest/v1";
  var ANON = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im1reXJ6aWtlcXBxbmNnZW1sc2RzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTIzNjU0MjcsImV4cCI6MjEwNzk0MTQyN30.N1v7Ndd8hjDDkYCzu5kvQU3St3_mkzNpxwlZVy_SD4g";
  var filter = "all";
  var rows = [];

  function esc(s){
    if (typeof window.esc === "function") return window.esc(s);
    return String(s == null ? "" : s).replace(/[&<>"']/g, function(c){
      return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c];
    });
  }
  function typeLabel(t){ return t === "site_visit" ? "Site visit" : "Phone call"; }
  function statusLabel(s){
    return {pending: "PENDING", confirmed: "CONFIRMED", done: "DONE", cancelled: "CANCELLED"}[s] || String(s || "").toUpperCase();
  }
  function fmtDate(d){
    if (!d) return "";
    var p = String(d).split("-");
    var dt = new Date(parseInt(p[0], 10), parseInt(p[1], 10) - 1, parseInt(p[2], 10), 12, 0, 0, 0);
    return isNaN(dt) ? d : dt.toLocaleDateString("en-US", {weekday: "short", month: "short", day: "numeric", year: "numeric"});
  }
  function fmtTime(t){
    if (!t) return "";
    var p = String(t).split(":");
    var h = parseInt(p[0], 10), m = parseInt(p[1], 10) || 0;
    if (isNaN(h)) return t;
    var ap = h >= 12 ? "PM" : "AM", h12 = h % 12; if (h12 === 0) h12 = 12;
    return h12 + ":" + (m < 10 ? "0" + m : m) + " " + ap;
  }
  function fmtCreated(iso){
    if (!iso) return "";
    var d = new Date(iso);
    return isNaN(d) ? "" : d.toLocaleString("en-US", {month: "short", day: "numeric", hour: "numeric", minute: "2-digit"});
  }
  function missingTable(res){
    if (!res) return true;
    if (res.status === 404) return true;
    var b = res.body || {};
    if (b.code === "PGRST205" || b.code === "PGRST204") return true;
    if (typeof b.message === "string" && /relation .* does not exist|Could not find the table/i.test(b.message)) return true;
    return false;
  }

  function render(){
    var el = document.getElementById("bookingsData");
    if (!el) return;
    var list = rows.filter(function(r){ return filter === "all" || r.status === filter; });
    var h = "<h2>Venue Bookings (" + rows.length + ")</h2>";
    h += '<p class="muted">Fee collection: the Reserve / placement fee for a booking is collected in Juju\u2019s private conversation with the venue \u2014 not on this page and not by a payment link. When it happens, file the fee-collection activity on the venue\u2019s P2 deal (hidden_files/fee-collection-activity-template.md). P2 (NSA Placements) stays empty by design until the first booking lands \u2014 the mirror creates the CRM deal then.</p>';
    h += '<div class="filters" id="bookingFilters" style="margin:.5rem 0">'
      + ["all", "pending", "confirmed", "done", "cancelled"].map(function(f){
          return '<button class="btn ghost' + (filter === f ? " on" : "") + '" data-f="' + f + '" style="padding:.4rem .9rem;font-size:.85rem">' + (f === "all" ? "All" : statusLabel(f)) + "</button>";
        }).join("") + "</div>";
    h += '<p><button class="btn ghost" id="bookingRefresh" type="button">Refresh</button></p>';
    if (!list.length){
      h += '<p class="muted">' + (rows.length ? "No bookings with this status." : "No bookings yet — the first venue booking will appear here.") + "</p>";
      el.innerHTML = h;
      wire(el);
      return;
    }
    h += '<div style="max-height:480px;overflow:auto"><table class="roster-table"><tr><th>When</th><th>Venue</th><th>Contact</th><th>Type</th><th>Status</th><th>Notes</th></tr>';
    list.forEach(function(r){
      h += "<tr><td>" + esc(fmtDate(r.booking_date)) + "<br>" + esc(fmtTime(r.booking_time)) + "</td>"
        + "<td><b>" + esc(r.venue_name) + "</b><br><span class=\"muted\">Requested " + esc(fmtCreated(r.created_at)) + "</span></td>"
        + "<td>" + esc(r.contact_name) + "<br><span class=\"muted\">" + esc(r.contact_email) + "<br>" + esc(r.contact_phone) + "</span></td>"
        + "<td>" + esc(typeLabel(r.booking_type)) + "</td>"
        + "<td><b>" + esc(statusLabel(r.status)) + "</b></td>"
        + "<td>" + esc(r.notes || "") + "</td></tr>";
    });
    h += "</table></div>";
    el.innerHTML = h;
    wire(el);
  }
  function wire(el){
    var f = document.getElementById("bookingFilters");
    if (f) f.addEventListener("click", function(e){
      var b = e.target.closest("button"); if (!b) return;
      filter = b.getAttribute("data-f");
      render();
    });
    var r = document.getElementById("bookingRefresh");
    if (r) r.addEventListener("click", function(){ loadBookings(); });
  }
  function showSetup(el){
    el.innerHTML = "<h2>Venue Bookings</h2>"
      + '<div class="note" style="border:1px dashed rgba(255,255,255,.35);border-radius:12px;padding:.8rem 1rem;color:#bbb;font-size:.9rem;margin:1rem 0">'
      + "<b style=\"color:#ffd75e\">Bookings table is not live yet.</b> Run "
      + "hidden_files/supabase-venue-bookings.sql in the Supabase dashboard and refresh — "
      + "bookings from book-a-visit.html will appear here. Nothing is hidden; the table simply does not exist yet.</div>";
  }

  /* Called by the portal's showTab('bookings'). Uses the portal's sb client
     (same session that passed the owner gate); falls back to a raw REST
     fetch with the session token from localStorage if sb is unavailable. */
  window.loadBookings = function(){
    var el = document.getElementById("bookingsData");
    if (!el) return;
    el.innerHTML = '<p class="muted">Loading bookings…</p>';
    if (window.sb && window.sb.from){
      window.sb.from("venue_bookings").select("*").order("created_at", {ascending: false}).then(function(res){
        if (res.error){
          var code = (res.error && res.error.code) || "";
          if (code === "PGRST205" || code === "42P01" || /does not exist|Could not find the table/i.test(res.error.message || "")){ showSetup(el); return; }
          el.innerHTML = '<p class="muted">Could not load bookings right now — ' + esc(res.error.message || "try refreshing the page.") + "</p>";
          return;
        }
        rows = res.data || [];
        render();
      }).catch(function(){ el.innerHTML = '<p class="muted">Connection problem — bookings did not load. Refresh and try again.</p>'; });
      return;
    }
    /* Fallback: raw REST with the owner's session token, if one is stored. */
    var token = null;
    try {
      var raw = window.localStorage.getItem("nocturnal-auth-v1");
      if (raw){ var s = JSON.parse(raw); token = s && s.access_token; }
    } catch (e) {}
    if (!token){
      el.innerHTML = '<p class="muted">Sign in through the portal to load bookings — the owner session was not found.</p>';
      return;
    }
    fetch(REST + "/venue_bookings?select=*&order=created_at.desc", {
      headers: {"apikey": ANON, "Authorization": "Bearer " + token}
    }).then(function(r){
      return r.text().then(function(t){ var j = null; try { j = JSON.parse(t); } catch (e) {} return {status: r.status, body: j}; });
    }).then(function(res){
      if (missingTable(res)){ showSetup(el); return; }
      if (res.status !== 200 || !Array.isArray(res.body)){
        el.innerHTML = '<p class="muted">Could not load bookings right now — refresh and try again.</p>';
        return;
      }
      rows = res.body;
      render();
    }).catch(function(){ el.innerHTML = '<p class="muted">Connection problem — bookings did not load. Refresh and try again.</p>'; });
  };
})();
