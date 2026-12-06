/* Nocturnal Pipeline board — Kanban tab for the owner portal.
   (GoHighLevel steal #2: visual pipeline board, $0 build.)
   Loaded by owner-portal.html AFTER its own inline script, so the
   portal's Supabase client (`sb`) and session already exist.
   - Board data: pipeline-snapshot.json (same folder), rebuilt by
     hidden_files/pipeline-snapshot.py from the in-house CRM. The static
     site cannot reach the local CRM host directly — the snapshot is
     the bridge.
   - A drag inserts a PENDING row into Supabase table crm_stage_changes
     (raw fetch() + anon key, same pattern as approvals.html; the anon
     key below is public by design, RLS decides what it can do). The
     row is applied to the CRM by hidden_files/apply-stage-changes.py.
   - The board NEVER shows a move as done before the CRM confirms it:
     moved cards carry a PENDING badge until the next snapshot refresh
     shows the deal in its new stage. If the queue table is not live
     yet, cards are not draggable at all and the setup note says so.
   - P1 DERIVED STAGES (R1/T1, 2026-12-06): pipeline-1 cards are NEVER
     draggable — their stages follow touch state (see
     hidden_files/p1_stage_rule.py) and the applier ignores P1 drags.
     The board says so under the P1 columns. Other pipelines drag
     normally.
   - No external asset refs. Works in the portal's responsive layout:
     columns scroll horizontally on narrow screens, cards never cut off.
*/
(function(){
"use strict";
var REST = "https://mkyrzikeqpqncgemlsds.supabase.co/rest/v1";
var ANON = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im1reXJ6aWtlcXBxbmNnZW1sc2RzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTIzNjU0MjcsImV4cCI6MjEwNzk0MTQyN30.N1v7Ndd8hjDDkYCzu5kvQU3St3_mkzNpxwlZVy_SD4g";
var STORE = "nocturnal-auth-v1";
var SNAP_URL = "pipeline-snapshot.json";

var snapshot = null, pendingByDeal = {}, queueLive = null, sessionToken = null, requestedBy = "";
var selectedPipeline = 1, loadedOnce = false;

function $(id){ return document.getElementById(id); }
function esc(s){ return String(s == null ? "" : s).replace(/[&<>"']/g, function(c){ return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]; }); }
function fmtDate(iso){ if(!iso) return ""; var d = new Date(iso); return isNaN(d) ? "" : d.toLocaleString("en-US", {month:"short", day:"numeric", year:"numeric", hour:"numeric", minute:"2-digit"}); }

function rest(path, method, body, auth){
  var h = {"apikey": ANON, "Authorization": "Bearer " + (auth || ANON), "Content-Type": "application/json", "Prefer": "return=representation"};
  var o = {method: method || "GET", headers: h};
  if (body !== undefined && body !== null) o.body = JSON.stringify(body);
  return fetch(REST + path, o).then(function(r){
    return r.text().then(function(t){ var j = null; try { j = JSON.parse(t); } catch(e){} return {status: r.status, body: j, text: t}; });
  });
}
function missingTable(res){
  if (!res) return true;
  if (res.status === 404) return true;
  var b = res.body || {};
  if (b.code === "PGRST205" || b.code === "PGRST204") return true;
  if (typeof b.message === "string" && /relation .* does not exist|Could not find the table/i.test(b.message)) return true;
  return false;
}

/* Session: prefer the portal's own Supabase client (`sb`, created by
   owner-portal.html); fall back to the stored GoTrue session JSON,
   the same key approvals.html reads. */
function getSession(){
  if (window.sb && window.sb.auth && window.sb.auth.getSession){
    return window.sb.auth.getSession().then(function(res){
      var s = res && res.data && res.data.session;
      if (s && s.access_token){ sessionToken = s.access_token; requestedBy = (s.user && s.user.email) || ""; return true; }
      return getSessionFromStorage();
    }).catch(function(){ return getSessionFromStorage(); });
  }
  return Promise.resolve(getSessionFromStorage());
}
function getSessionFromStorage(){
  try{
    var s = JSON.parse(localStorage.getItem(STORE) || "null");
    if (s && s.access_token){ sessionToken = s.access_token; requestedBy = (s.user && s.user.email) || ""; return true; }
  }catch(e){}
  return false;
}

function showSetup(msg){
  var el = $("pipelineSetup");
  if (!el) return;
  el.classList.remove("hidden");
  el.innerHTML = '<span class="pipeline-badge setup">SETUP</span> ' + esc(msg);
}
function setMeta(msg){ var el = $("pipelineMeta"); if (el) el.textContent = msg; }

function stageName(sid){
  if (!snapshot) return "Stage " + sid;
  var st = null;
  for (var i = 0; i < snapshot.stages.length; i++){ if (snapshot.stages[i].id === sid){ st = snapshot.stages[i]; break; } }
  return st ? st.name : "Stage " + sid;
}

function cardHTML(deal){
  var pend = pendingByDeal[deal.id];
  /* P1 cards are never draggable: their stages are derived from touch
     state (R1/T1), not moved by hand. Every other pipeline drags when
     the queue is live. */
  var canDrag = (queueLive === true) && (deal.pipeline_id !== 1);
  var h = '<div class="pipeline-card' + (pend ? " pending" : "") + '" draggable="' + (canDrag ? "true" : "false") + '" data-deal-id="' + deal.id + '" data-stage-id="' + deal.stage_id + '" data-pipeline-id="' + deal.pipeline_id + '">';
  h += '<div class="card-title">' + esc(deal.org || deal.title || ("Deal " + deal.id)) + '</div>';
  if (deal.org && deal.title && deal.title !== deal.org) h += '<div class="card-org">' + esc(deal.title) + '</div>';
  h += '<div class="card-meta">#' + deal.id;
  if (deal.next_activity_date) h += ' &middot; next: ' + esc(deal.next_activity_date);
  if (deal.value) h += ' &middot; $' + esc(String(deal.value));
  h += '</div>';
  if (pend) h += '<span class="pipeline-badge pending">PENDING &rarr; ' + esc(stageName(pend.to_stage_id)) + '</span>';
  h += '</div>';
  return h;
}

function renderBoard(){
  var board = $("pipelineBoard");
  if (!board || !snapshot) return;
  var stages = snapshot.stages.filter(function(s){ return s.pipeline_id === selectedPipeline; })
    .sort(function(a, b){ return a.order_nr - b.order_nr; });
  var deals = snapshot.deals.filter(function(d){ return d.pipeline_id === selectedPipeline; });
  var byStage = {};
  deals.forEach(function(d){ (byStage[d.stage_id] = byStage[d.stage_id] || []).push(d); });
  var known = {};
  stages.forEach(function(s){ known[s.id] = true; });
  var stray = deals.filter(function(d){ return !known[d.stage_id]; });

  var h = "";
  stages.forEach(function(s){
    var cards = byStage[s.id] || [];
    h += '<div class="pipeline-col" data-stage-id="' + s.id + '"><h3>' + esc(s.name) + ' <span class="count">(' + cards.length + ')</span></h3><div class="pipeline-cards">';
    h += cards.map(cardHTML).join("");
    h += '</div></div>';
  });
  if (stray.length){
    h += '<div class="pipeline-col" data-stage-id=""><h3>Unmapped stage <span class="count">(' + stray.length + ')</span></h3><div class="pipeline-cards">';
    h += stray.map(cardHTML).join("");
    h += '</div></div>';
  }
  board.innerHTML = h || '<p class="muted">No open deals in this pipeline yet.</p>';
  wireDragDrop();
  var total = deals.length;
  /* T9 fix (Dec 6): the old line printed the SELECTED pipeline's count as
     "N open deals" — with P1 selected that read as the portal's total
     (440 from the stale Nov 30 snapshot). Name the pipeline and show the
     snapshot-wide total from meta.open_deals alongside it. */
  var allTotal = (snapshot.meta && typeof snapshot.meta.open_deals === "number") ? snapshot.meta.open_deals : snapshot.deals.length;
  var pname = "";
  for (var i = 0; i < snapshot.pipelines.length; i++){ if (snapshot.pipelines[i].id === selectedPipeline){ pname = snapshot.pipelines[i].name; break; } }
  /* P1 derived stages (R1/T1, Dec 6): say so under the P1 columns —
     the cards are not draggable and the stage follows touch state. */
  var p1Note = (selectedPipeline === 1)
    ? " · P1 stages follow touch state — cards are not draggable; a stage moves when the Engine records a touch, reply, meeting, pilot, or signing."
    : "";
  setMeta(total + " open deal" + (total === 1 ? "" : "s") + " in " + (pname || "this pipeline") + " · " + allTotal + " open across all pipelines · snapshot " + fmtDate(snapshot.generated_at) + (snapshot.meta && snapshot.meta.unmapped_stage_ids && snapshot.meta.unmapped_stage_ids.length ? " · " + snapshot.meta.unmapped_stage_ids.length + " stage(s) without a known name" : "") + p1Note);
}

function renderPipelineSelect(){
  var sel = $("pipelineSelect");
  if (!sel || !snapshot) return;
  sel.innerHTML = snapshot.pipelines.map(function(p){
    var n = snapshot.deals.filter(function(d){ return d.pipeline_id === p.id; }).length;
    return '<option value="' + p.id + '"' + (p.id === selectedPipeline ? " selected" : "") + '>' + esc(p.name) + ' (' + n + ')</option>';
  }).join("");
}

function wireDragDrop(){
  var board = $("pipelineBoard");
  if (!board) return;
  var cards = board.querySelectorAll(".pipeline-card");
  Array.prototype.forEach.call(cards, function(card){
    card.addEventListener("dragstart", function(e){
      if (queueLive !== true){ e.preventDefault(); return; }
      /* P1 cards never drag (derived stages, R1/T1) — belt and braces
         behind draggable="false" in cardHTML. */
      if (parseInt(card.getAttribute("data-pipeline-id"), 10) === 1){ e.preventDefault(); return; }
      e.dataTransfer.setData("text/plain", JSON.stringify({
        dealId: parseInt(card.getAttribute("data-deal-id"), 10),
        fromStage: parseInt(card.getAttribute("data-stage-id"), 10)
      }));
      card.classList.add("dragging");
    });
    card.addEventListener("dragend", function(){ card.classList.remove("dragging"); });
  });
  var cols = board.querySelectorAll(".pipeline-col");
  Array.prototype.forEach.call(cols, function(col){
    col.addEventListener("dragover", function(e){ e.preventDefault(); col.classList.add("drag-over"); });
    col.addEventListener("dragleave", function(){ col.classList.remove("drag-over"); });
    col.addEventListener("drop", function(e){
      e.preventDefault();
      col.classList.remove("drag-over");
      var raw = e.dataTransfer.getData("text/plain");
      var toStage = parseInt(col.getAttribute("data-stage-id"), 10);
      if (!raw || isNaN(toStage)) return;
      var drag;
      try { drag = JSON.parse(raw); } catch(err){ return; }
      queueStageChange(drag.dealId, drag.fromStage, toStage);
    });
  });
}

function queueStageChange(dealId, fromStage, toStage){
  if (fromStage === toStage) return;
  if (queueLive !== true){ showSetup("The stage-change queue is not set up yet — run the SQL in the Supabase dashboard and this board will start queueing moves."); return; }
  if (!sessionToken){ showSetup("Your sign-in expired — sign in again on the portal and retry the move. Nothing was queued."); return; }
  var deal = null;
  for (var i = 0; i < snapshot.deals.length; i++){ if (snapshot.deals[i].id === dealId){ deal = snapshot.deals[i]; break; } }
  if (!deal) return;
  /* Optimistic move WITH a pending badge — the card shows in the new
     column, but badged PENDING, never as done. A failed queue insert
     reverts it to the original column. */
  var before = deal.stage_id;
  deal.stage_id = toStage;
  pendingByDeal[dealId] = {to_stage_id: toStage, from_stage_id: fromStage};
  renderBoard();
  setMeta("Queueing the move for deal #" + dealId + "…");
  rest("/crm_stage_changes", "POST", {
    deal_id: dealId, from_stage_id: fromStage, to_stage_id: toStage,
    requested_by: requestedBy || "owner", status: "pending"
  }, sessionToken).then(function(res){
    if (missingTable(res)){
      queueLive = false;
      deal.stage_id = before;
      delete pendingByDeal[dealId];
      renderBoard();
      showSetup("The stage-change queue table does not exist yet — run hidden_files/supabase-crm-stage-changes.sql in the Supabase dashboard. The move was NOT queued and the card is back where it was.");
      return;
    }
    if (res.status !== 201){
      deal.stage_id = before;
      delete pendingByDeal[dealId];
      renderBoard();
      setMeta("That move did not queue (error " + res.status + ") — the card is back where it was. Try again.");
      return;
    }
    setMeta("Move queued as PENDING for deal #" + dealId + " — it applies to the CRM within a few minutes, then the badge clears on refresh.");
  }).catch(function(){
    deal.stage_id = before;
    delete pendingByDeal[dealId];
    renderBoard();
    setMeta("Connection problem — the move was not queued. The card is back where it was.");
  });
}

function loadPending(){
  if (!sessionToken) return Promise.resolve();
  return rest("/crm_stage_changes?status=eq.pending&select=deal_id,from_stage_id,to_stage_id&order=created_at.asc", "GET", null, sessionToken)
    .then(function(res){
      if (missingTable(res)){ queueLive = false; showSetup("Stage-change queue is being set up — run hidden_files/supabase-crm-stage-changes.sql in the Supabase dashboard and drags will switch on. The board below is read-only until then."); return; }
      if (res.status === 200 && Array.isArray(res.body)){
        queueLive = true;
        pendingByDeal = {};
        res.body.forEach(function(r){ pendingByDeal[r.deal_id] = r; });
      }
    }).catch(function(){ /* pending badges unavailable; board still renders */ });
}

function loadSnapshot(){
  return fetch(SNAP_URL + "?v=" + Date.now(), {cache: "no-store"})
    .then(function(r){
      if (!r.ok) throw new Error("snapshot HTTP " + r.status);
      return r.json();
    })
    .then(function(j){ snapshot = j; return j; });
}

function loadPipelineTab(){
  var board = $("pipelineBoard");
  if (!board) return;
  if (!loadedOnce){
    var sel = $("pipelineSelect");
    if (sel) sel.addEventListener("change", function(){ selectedPipeline = parseInt(sel.value, 10); renderBoard(); });
    var btn = $("pipelineRefresh");
    if (btn) btn.addEventListener("click", function(){ loadedOnce = false; loadPipelineTab(); });
    loadedOnce = true;
  }
  setMeta("Loading the board…");
  getSession().then(function(){
    return loadSnapshot();
  }).then(function(){
    renderPipelineSelect();
    return loadPending();
  }).then(function(){
    renderBoard();
  }).catch(function(e){
    setMeta("Board unavailable right now — the snapshot did not load. It refreshes every 30 minutes; try Refresh.");
    if (board && !board.innerHTML) board.innerHTML = '<p class="muted">Could not load pipeline-snapshot.json. The snapshot rebuilds every 30 minutes — try Refresh in a moment.</p>';
  });
}
window.loadPipelineTab = loadPipelineTab;
})();
