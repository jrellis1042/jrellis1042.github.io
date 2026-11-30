/* Unified Conversations Inbox v1 — owner portal tab (READ-ONLY).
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
 * inbox-snapshot.py from the business Gmail only). No sending UI in v1:
 * every row deep-links to the native app to reply (Gmail web, Facebook
 * Page inbox, Google Voice messages).
 */
(function () {
  'use strict';

  var SNAPSHOT_URL = 'inbox-snapshot.json';
  var loadedOnce = false;

  /* Deep links used when the snapshot cannot be fetched at all. */
  var FALLBACK_LINKS = {
    email: 'https://mail.google.com/mail/u/0/#inbox',
    facebook: 'https://www.facebook.com/1401264826410238/inbox/',
    voice: 'https://voice.google.com/u/0/messages'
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

  function rowHtml(t) {
    var title = t.subject || t.snippet || '(no subject)';
    var unread = !!t.unread;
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
      + '<br><span class="inbox-reply">Reply in '
      + esc(t.channel === 'email' ? 'Gmail' : t.channel === 'facebook' ? 'Facebook' : 'Google Voice')
      + ' &rarr;</span>'
      + '</a>';
  }

  function sectionHtml(label, channel, snap, threads) {
    var info = (snap.channels && snap.channels[channel]) || {};
    var link = info.deep_link || FALLBACK_LINKS[channel] || '#';
    var openLabel = channel === 'email' ? 'Open in Gmail'
      : channel === 'facebook' ? 'Open Page inbox' : 'Open Google Voice';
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
    var byChan = function (c) {
      return threads.filter(function (t) { return t.channel === c; });
    };
    body.innerHTML = meta
      + sectionHtml('Email', 'email', snap, byChan('email'))
      + sectionHtml('Facebook Page', 'facebook', snap, byChan('facebook'))
      + sectionHtml('Google Voice', 'voice', snap, byChan('voice'));
  }

  function renderError() {
    var body = el('inboxBody');
    if (!body) return;
    body.innerHTML = '<p class="muted">The inbox snapshot could not be loaded '
      + 'right now — it refreshes every 30 minutes. Open the apps directly:</p>'
      + '<p><a href="' + FALLBACK_LINKS.email + '" target="_blank" rel="noopener">Gmail inbox &rarr;</a><br>'
      + '<a href="' + FALLBACK_LINKS.facebook + '" target="_blank" rel="noopener">Facebook Page inbox &rarr;</a><br>'
      + '<a href="' + FALLBACK_LINKS.voice + '" target="_blank" rel="noopener">Google Voice messages &rarr;</a></p>';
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
      .then(function (snap) { loadedOnce = true; renderInbox(snap); })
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
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', register);
  } else {
    register();
  }
})();
