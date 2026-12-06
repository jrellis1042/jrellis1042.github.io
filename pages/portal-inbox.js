/* Unified Conversations Inbox v2 — owner portal tab (TWO-WAY, Monday steal).
 *
 * Loaded AFTER the portal's inline script (script tag goes after its
 * closing </script>, before </body>). It registers the Inbox tab with the
 * portal's existing TAB_IDS / showTab() machinery — no edit to the
 * portal's inline script is needed:
 *   - TAB_IDS is a global var, so we add the inbox entry.
 *   - showTab() is a global function, so we wrap it to lazy-load the
 *     snapshot the first time the tab opens.
 *
 * Data comes from inbox-snapshot.json (written by hidden_files/
 * inbox-snapshot.py from the business Gmail, Google Voice
 * notifications, and Instagram DMs for @nocturnalstaffing). Email
 * threads get a Reply composer: typing a reply inserts a PENDING row
 * into Supabase table inbox_replies (raw fetch() + anon key, same
 * pattern as portal-pipeline.js; the anon key is public by design,
 * RLS decides what it can do). hidden_files/apply-inbox-replies.py
 * (cron) sends it from the business Gmail with `gmail +reply` — a
 * true in-thread reply whose recipients come from the source message.
 * The tab NEVER shows a reply as sent before Gmail confirms it: a
 * queued reply carries a QUEUED badge, and the next snapshot refresh
 * shows the sent reply under its thread. Instagram / Facebook /
 * Voice rows stay deep-link only (Facebook is deep-link only because
 * the CLI cannot read it — labeled as such, not silently absent).
 */
(function () {
  'use strict';

  var SNAPSHOT_URL = 'inbox-snapshot.json';
  var REST = 'https://mkyrzikeqpqncgemlsds.supabase.co/rest/v1';
  var ANON = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im1reXJ6aWtlcXBxbmNnZW1sc2RzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTIzNjU0MjcsImV4cCI6MjEwNzk0MTQyN30.N1v7Ndd8hjDDkYCzu5kvQU3St3_mkzNpxwlZVy_SD4g';
  var STORE = 'nocturnal-auth-v1';
  var MAX_BODY = 5000;

  var loadedOnce = false;
  var sessionToken = null;
  var requestedBy = '';
  var replyLive = null; /* null = unknown, true/false once probed */
  var queuedIds = {};   /* message ids queued this session, until snapshot shows them */

  /* Deep links used when the snapshot cannot be fetched at all. */
  var FALLBACK_LINKS = {
    email: 'https://mail.google.com/mail/u/0/#inbox',
    instagram: 'https://www.instagram.com/direct/inbox/',
    facebook: 'https://www.facebook.com/1401264826410238/inbox/',
    voice: 'https://voice.google.com/u/0/messages'
  };

  /* Human label for the "Reply in …" deep-link line (non-email rows). */
  var CHANNEL_LABELS = {
    instagram: 'Instagram',
    facebook: 'Facebook',
    voice: 'Google Voice'
  };

  function el(id) { return document.getElementById(id); }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function relTime(iso) {
    if (!iso) return '';
    var t = Date.parse(iso);
    if (isNaN(t)) return '';
    var mins = Math.max(0, Math.round((Date.now() - t) / 60000));
    if (mins < 1) return 'just now';
    if (mins < 60) return mins + 'm ago';
    var hrs = Math.floor(mins / 60);
    if (hrs < 24) return hrs + 'h ago';
    var days = Math.floor(hrs / 24);
    if (days < 7) return days + 'd ago';
    var d = new Date(t);
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  function fullTime(local) {
    if (!local) return '';
    var d = new Date(local);
    if (isNaN(d.getTime())) return local;
    return d.toLocaleString(undefined, {
      weekday: 'short', month: 'short', day: 'numeric',
      hour: 'numeric', minute: '2-digit'
    });
  }

  /* Session: same pattern as portal-pipeline.js — the portal's own
     Supabase client (`sb`) first, stored GoTrue session second. */
  function getSession() {
    if (window.sb && window.sb.auth && window.sb.auth.getSession) {
      return window.sb.auth.getSession().then(function (res) {
        var s = res && res.data && res.data.session;
        if (s && s.access_token) {
          sessionToken = s.access_token;
          requestedBy = (s.user && s.user.email) || '';
          return true;
        }
        return getSessionFromStorage();
      }).catch(function () { return getSessionFromStorage(); });
    }
    return Promise.resolve(getSessionFromStorage());
  }
  function getSessionFromStorage() {
    try {
      var s = JSON.parse(localStorage.getItem(STORE) || 'null');
      if (s && s.access_token) {
        sessionToken = s.access_token;
        requestedBy = (s.user && s.user.email) || '';
        return true;
      }
    } catch (e) {}
    return false;
  }

  function rest(path, method, body, auth) {
    var h = {
      'apikey': ANON,
      'Authorization': 'Bearer ' + (auth || ANON),
      'Content-Type': 'application/json',
      'Prefer': 'return=representation'
    };
    var o = { method: method || 'GET', headers: h };
    if (body !== undefined && body !== null) o.body = JSON.stringify(body);
    return fetch(REST + path, o).then(function (r) {
      return r.text().then(function (t) {
        var j = null;
        try { j = JSON.parse(t); } catch (e) {}
        return { status: r.status, body: j, text: t };
      });
    });
  }
  function missingTable(res) {
    if (!res) return true;
    if (res.status === 404) return true;
    var b = res.body || {};
    if (b.code === 'PGRST205' || b.code === 'PGRST204') return true;
    if (typeof b.message === 'string' && /relation .* does not exist|Could not find the table/i.test(b.message)) return true;
    return false;
  }

  /* Probe once whether the reply queue table exists (a zero-row select).
     Until it does, the composer stays hidden and a setup note shows. */
  function probeReplyQueue() {
    if (replyLive !== null) return Promise.resolve(replyLive);
    if (!sessionToken) { replyLive = false; return Promise.resolve(false); }
    return rest('/inbox_replies?select=id&limit=1', 'GET', null, sessionToken)
      .then(function (res) {
        replyLive = !missingTable(res) && res.status === 200;
        return replyLive;
      })
      .catch(function () { replyLive = false; return false; });
  }

  function replyStateHtml(t) {
    if (t.portal_reply) {
      return '<span class="inbox-sentreply">You replied'
        + (t.portal_reply.sent_at ? ' &middot; ' + esc(relTime(t.portal_reply.sent_at)) : '')
        + ': &ldquo;' + esc(t.portal_reply.body || '') + '&rdquo;</span>';
    }
    if (t.portal_reply_pending || queuedIds[t.id]) {
      return '<span class="inbox-queued">REPLY QUEUED — sends from the business Gmail within a few minutes.</span>';
    }
    return '';
  }

  function rowHtml(t) {
    var title = t.subject || t.snippet || '(no subject)';
    var unread = !!t.unread;
    var state = replyStateHtml(t);
    if (t.channel !== 'email') {
      return '<a class="inbox-row' + (unread ? ' inbox-unread' : '') + '"'
        + ' href="' + esc(t.deep_link || '#') + '" target="_blank" rel="noopener">'
        + '<span class="inbox-top">'
        + (unread ? '<span class="inbox-dot" title="Unread">&#9679;</span>' : '')
        + '<span class="inbox-sender">' + esc(t.sender || '(unknown)') + '</span>'
        + '<span class="inbox-badge">' + esc(t.channel || '') + '</span>'
        + '<span class="inbox-time" title="' + esc(fullTime(t.time_local)) + '">'
        + esc(relTime(t.time_utc)) + '</span>'
        + '</span>'
        + '<span class="inbox-subj">' + esc(title) + '</span>'
        + (t.snippet ? '<span class="inbox-snip">' + esc(t.snippet) + '</span>' : '')
        + (state ? '<br>' + state : '')
        + '<br><span class="inbox-reply">Reply in '
        + esc(CHANNEL_LABELS[t.channel] || t.channel || '')
        + ' &rarr;</span>'
        + '</a>';
    }
    /* Email rows: a div, not a link — the row carries its own Reply
       composer plus the Gmail deep link. */
    var h = '<div class="inbox-row' + (unread ? ' inbox-unread' : '') + '" data-msg-id="' + esc(t.id) + '">'
      + '<span class="inbox-top">'
      + (unread ? '<span class="inbox-dot" title="Unread">&#9679;</span>' : '')
      + '<span class="inbox-sender">' + esc(t.sender || '(unknown)') + '</span>'
      + '<span class="inbox-badge">email</span>'
      + '<span class="inbox-time" title="' + esc(fullTime(t.time_local)) + '">'
      + esc(relTime(t.time_utc)) + '</span>'
      + '</span>'
      + '<span class="inbox-subj">' + esc(title) + '</span>'
      + (t.snippet ? '<span class="inbox-snip">' + esc(t.snippet) + '</span>' : '')
      + (state ? '<br>' + state : '')
      + '<span class="inbox-actions">'
      + (replyLive === true
          ? '<button type="button" class="inbox-replybtn" data-reply-for="' + esc(t.id) + '">Reply here</button>'
          : '')
      + '<a href="' + esc(t.deep_link || '#') + '" target="_blank" rel="noopener">Open in Gmail &rarr;</a>'
      + '</span>'
      + '<div class="inbox-composer hidden" data-composer-for="' + esc(t.id) + '"></div>'
      + '</div>';
    return h;
  }

  function sectionHtml(label, channel, snap, threads) {
    var info = (snap.channels && snap.channels[channel]) || {};
    var link = info.deep_link || FALLBACK_LINKS[channel] || '#';
    var openLabel = channel === 'email' ? 'Open in Gmail'
      : channel === 'instagram' ? 'Open Instagram DMs'
      : channel === 'facebook' ? 'Open Page inbox (deep-link only)' : 'Open Google Voice';
    var h = '<div class="inbox-chan"><h3>' + esc(label) + ' (' + threads.length + ')</h3>'
      + '<a href="' + esc(link) + '" target="_blank" rel="noopener">' + openLabel + ' &rarr;</a></div>';
    if (info.note) h += '<p class="muted inbox-meta">' + esc(info.note) + '</p>';
    if (!threads.length) {
      h += '<p class="muted">No threads in this snapshot.</p>';
    } else {
      h += threads.map(rowHtml).join('');
    }
    return h;
  }

  function renderInbox(snap) {
    var body = el('inboxBody');
    if (!body) return;
    var threads = (snap && snap.threads) || [];
    var counts = (snap && snap.counts) || {};
    var unread = counts.unread || 0;

    /* Unread badge on the tab button. */
    var tab = el('tabInbox');
    if (tab) tab.textContent = unread > 0 ? 'Inbox (' + unread + ')' : 'Inbox';

    var meta = '<p class="muted inbox-meta">Snapshot: '
      + esc(snap.generated_at_local || snap.generated_at_utc || 'unknown')
      + ' &middot; ' + (counts.total || 0) + ' threads &middot; '
      + unread + ' unread. Refreshes every 30 minutes.</p>';
    if (replyLive === false) {
      meta += '<p class="muted inbox-meta">Replies are being set up — run hidden_files/supabase-inbox-replies.sql in the Supabase dashboard and the Reply buttons will switch on. Until then, open a thread in Gmail to reply.</p>';
    }
    var byChan = function (c) {
      return threads.filter(function (t) { return t.channel === c; });
    };
    body.innerHTML = meta
      + sectionHtml('Email', 'email', snap, byChan('email'))
      + sectionHtml('Instagram', 'instagram', snap, byChan('instagram'))
      + sectionHtml('Facebook Page (deep-link only)', 'facebook', snap, byChan('facebook'))
      + sectionHtml('Google Voice', 'voice', snap, byChan('voice'));
  }

  function renderError() {
    var body = el('inboxBody');
    if (!body) return;
    body.innerHTML = '<p class="muted">The inbox snapshot could not be loaded '
      + 'right now — it refreshes every 30 minutes. Open the apps directly:</p>'
      + '<p><a href="' + FALLBACK_LINKS.email + '" target="_blank" rel="noopener">Gmail inbox &rarr;</a><br>'
      + '<a href="' + FALLBACK_LINKS.instagram + '" target="_blank" rel="noopener">Instagram DMs &rarr;</a><br>'
      + '<a href="' + FALLBACK_LINKS.facebook + '" target="_blank" rel="noopener">Facebook Page inbox &rarr;</a><br>'
      + '<a href="' + FALLBACK_LINKS.voice + '" target="_blank" rel="noopener">Google Voice messages &rarr;</a></p>';
  }

  function closeAllComposers() {
    var open = document.querySelectorAll('#inboxBody .inbox-composer:not(.hidden)');
    Array.prototype.forEach.call(open, function (c) {
      c.classList.add('hidden');
      c.innerHTML = '';
    });
  }

  function openComposer(msgId, thread) {
    closeAllComposers();
    var box = document.querySelector('#inboxBody .inbox-composer[data-composer-for="' + msgId + '"]');
    if (!box) return;
    box.classList.remove('hidden');
    box.innerHTML = '<label class="inbox-clabel" for="inbox-ta-' + esc(msgId) + '">Reply to '
      + esc(thread.sender || 'this thread') + ' — sends from the business Gmail, in this thread.</label>'
      + '<textarea id="inbox-ta-' + esc(msgId) + '" class="inbox-ta" rows="4" maxlength="' + MAX_BODY + '" placeholder="Type your reply…"></textarea>'
      + '<span class="inbox-cbtns"><button type="button" class="inbox-send" data-send-for="' + esc(msgId) + '">Send reply</button>'
      + '<button type="button" class="ghost inbox-cancel" data-cancel-for="' + esc(msgId) + '">Cancel</button></span>'
      + '<span class="inbox-cstatus" data-status-for="' + esc(msgId) + '"></span>';
    var ta = box.querySelector('textarea');
    if (ta) ta.focus();
  }

  function sendReply(msgId, thread) {
    var box = document.querySelector('#inboxBody .inbox-composer[data-composer-for="' + msgId + '"]');
    if (!box) return;
    var ta = box.querySelector('textarea');
    var status = box.querySelector('[data-status-for]');
    var btn = box.querySelector('[data-send-for]');
    var body = ta ? ta.value.replace(/^\s+|\s+$/g, '') : '';
    if (!body) {
      if (status) status.textContent = 'Write something first — a blank reply never sends.';
      return;
    }
    if (body.length > MAX_BODY) {
      if (status) status.textContent = 'That reply is over ' + MAX_BODY + ' characters — shorten it.';
      return;
    }
    if (!sessionToken) {
      if (status) status.textContent = 'Your sign-in expired — sign in again on the portal and retry. Nothing was queued.';
      return;
    }
    if (btn) btn.disabled = true;
    if (status) status.textContent = 'Queueing…';
    rest('/inbox_replies', 'POST', {
      message_id: msgId,
      thread_subject: thread.subject || null,
      sender_email: thread.sender_email || null,
      sender_name: thread.sender || null,
      body: body,
      requested_by: requestedBy || 'owner',
      status: 'pending'
    }, sessionToken).then(function (res) {
      if (missingTable(res)) {
        replyLive = false;
        if (status) status.textContent = 'The reply queue table does not exist yet — run hidden_files/supabase-inbox-replies.sql in the Supabase dashboard. Nothing was queued.';
        if (btn) btn.disabled = false;
        return;
      }
      if (res.status !== 201) {
        if (status) status.textContent = 'That reply did not queue (error ' + res.status + ') — nothing was sent. Try again.';
        if (btn) btn.disabled = false;
        return;
      }
      queuedIds[msgId] = true;
      box.innerHTML = '<span class="inbox-queued">REPLY QUEUED — sends from the business Gmail within a few minutes. It will show under this thread once sent.</span>';
    }).catch(function () {
      if (status) status.textContent = 'Connection problem — the reply was not queued. Try again.';
      if (btn) btn.disabled = false;
    });
  }

  function wireInboxClicks() {
    var body = el('inboxBody');
    if (!body || body.__replyWired) return;
    body.__replyWired = true;
    body.addEventListener('click', function (e) {
      var t = e.target;
      if (!t) return;
      var replyBtn = t.closest ? t.closest('[data-reply-for]') : null;
      if (replyBtn) {
        var msgId = replyBtn.getAttribute('data-reply-for');
        var thread = (window.__inboxThreads || []).filter(function (x) { return x.id === msgId; })[0];
        if (thread) openComposer(msgId, thread);
        return;
      }
      var cancelBtn = t.closest ? t.closest('[data-cancel-for]') : null;
      if (cancelBtn) {
        closeAllComposers();
        return;
      }
      var sendBtn = t.closest ? t.closest('[data-send-for]') : null;
      if (sendBtn) {
        var sid = sendBtn.getAttribute('data-send-for');
        var st = (window.__inboxThreads || []).filter(function (x) { return x.id === sid; })[0];
        if (st) sendReply(sid, st);
        return;
      }
    });
  }

  function loadInboxTab(force) {
    var body = el('inboxBody');
    if (!body) return;
    if (loadedOnce && !force) return;
    if (force) body.innerHTML = '<p class="muted">Refreshing the inbox…</p>';
    /* Cache-buster: the snapshot file is rewritten on a schedule and
       GitHub Pages can serve a stale copy otherwise. */
    fetch(SNAPSHOT_URL + '?ts=' + Date.now(), { cache: 'no-store' })
      .then(function (r) {
        if (!r.ok) throw new Error('snapshot HTTP ' + r.status);
        return r.json();
      })
      .then(function (snap) {
        loadedOnce = true;
        window.__inboxThreads = (snap && snap.threads) || [];
        return getSession().then(function () { return probeReplyQueue(); })
          .then(function () { renderInbox(snap); });
      })
      .catch(function () { renderError(); });
  }

  /* Register with the portal's tab system (no inline-script edit needed). */
  function register() {
    var tab = el('tabInbox');
    if (!tab || !el('inboxData')) return; /* fragment not inserted yet */
    if (typeof window.TAB_IDS === 'object' && window.TAB_IDS) {
      window.TAB_IDS.inbox = ['tabInbox', 'inboxData'];
    }
    if (typeof window.showTab === 'function' && !window.showTab.__inboxWrapped) {
      var origShowTab = window.showTab;
      var wrapped = function (which) {
        origShowTab(which);
        if (which === 'inbox') loadInboxTab(false);
      };
      wrapped.__inboxWrapped = true;
      window.showTab = wrapped;
    }
    tab.addEventListener('click', function () { window.showTab('inbox'); });
    var refresh = el('inboxRefresh');
    if (refresh) refresh.addEventListener('click', function () { loadInboxTab(true); });
    wireInboxClicks();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', register);
  } else {
    register();
  }
})();
