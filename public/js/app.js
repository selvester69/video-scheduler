import { API, api } from "./api.js";
import { appState } from "./state.js";
import { confirmAction } from "./modal.js";
import { syncWorkspaceNav } from "./workspace-nav.js";
import { initHomeWorkspace } from "./workspaces/home.js";
import { isCaptionWithinLimit, normalizeHashtags, updateCaptionCounter } from "./workspaces/upload.js";
import { initScheduleWorkspace } from "./workspaces/schedule.js";
import { renderRotationSlots } from "./workspaces/automations.js";
import { initLibraryWorkspace } from "./workspaces/library.js";
import { initConnectionsWorkspace } from "./workspaces/connections.js";
import { initSettingsWorkspace } from "./workspaces/settings.js";

const $ = (id) => document.getElementById(id);

    const nowSec = () => Math.floor(Date.now() / 1000);

    function formatBytes(n) {
      if (!n || n < 0) return "—";
      const u = ["B", "KB", "MB", "GB", "TB"]; let i = 0; let v = n;
      while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
      return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${u[i]}`;
    }

    // Queue entries staged in the unified Upload workspace.
    const bulkFileRows = appState.bulkFileRows;

    // Format an epoch-second value as a `datetime-local` value in the BROWSER's
    // local timezone (NOT toISOString, which would render UTC-shifted).
    function toLocalDateTime(epochSec) {
      const d = new Date(epochSec * 1000);
      const pad = (n) => String(n).padStart(2, "0");
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }

    // ---- Top tab sync (active nav follows the hash; only matched section shown) ----
    const mobileNavMedia = window.matchMedia("(max-width: 760px)");
    const mobileNavToggle = $("mobileNavToggle");
    const mobileNavSidebar = $("appSidebar");
    const mobileNavScrim = $("sidebarScrim");
    function setMobileNavOpen(open, restoreFocus = false) {
      const expanded = mobileNavMedia.matches && Boolean(open);
      mobileNavSidebar.classList.toggle("nav-open", expanded);
      mobileNavSidebar.inert = mobileNavMedia.matches && !expanded;
      mobileNavSidebar.setAttribute("aria-hidden", String(mobileNavMedia.matches && !expanded));
      document.body.classList.toggle("mobile-nav-open", expanded);
      mobileNavToggle.setAttribute("aria-expanded", String(expanded));
      mobileNavToggle.setAttribute("aria-label", expanded ? "Close navigation menu" : "Open navigation menu");
      mobileNavScrim.hidden = !expanded;
      if (expanded) mobileNavSidebar.querySelector(".tablink.active")?.focus();
      else if (restoreFocus && mobileNavMedia.matches) mobileNavToggle.focus();
    }

    function setActiveNav() {
      const rawHash = location.hash || "#desk";
      const hash = (rawHash === "#compose" || rawHash === "#bulk-upload") ? "#upload" : rawHash;
      syncWorkspaceNav(hash, document.querySelector(".tabs"), $("workspaceSubnav"));
      // Dashboard show/hide: only the hash-matched section is visible.
      document.querySelectorAll("main > section").forEach(s => {
        s.classList.toggle("active", "#" + s.id === hash);
      });
      if ($("editDialog")?.open) $("editDialog").close();
      if (hash === "#media") loadJobs({ refreshMedia: true });
      if (hash === "#calendar") window.renderScheduleCalendar?.();
      if (hash === "#insights") setTimeout(() => window.loadInsights?.(), 0);
      if (hash === "#orchestrator") setTimeout(() => loadTaskViewer({ reset: true, populateConfig: true, clearMessage: true }), 0);
      if (hash === "#review") setTimeout(() => loadReviewVideos(), 0);
      if (hash === "#system-status") setTimeout(() => window.loadHealth?.(), 0);
    }
    mobileNavToggle.addEventListener("click", () => {
      setMobileNavOpen(mobileNavToggle.getAttribute("aria-expanded") !== "true");
    });
    mobileNavScrim.addEventListener("click", () => setMobileNavOpen(false, true));
    document.querySelector(".tabs").addEventListener("click", event => {
      if (event.target instanceof Element && event.target.closest("a.tablink")) setMobileNavOpen(false);
    });
    window.addEventListener("keydown", event => {
      if (event.key === "Escape" && mobileNavToggle.getAttribute("aria-expanded") === "true") {
        setMobileNavOpen(false, true);
      }
    });
    mobileNavMedia.addEventListener("change", () => setMobileNavOpen(false));
    setMobileNavOpen(false);
    window.addEventListener("hashchange", setActiveNav);
    setActiveNav();

    function formatMetric(value) {
      return Number(value || 0).toLocaleString();
    }

    function insightsLine(values, width, height, padding, colorClass = "") {
      if (!values.length) return "";
      const max = Math.max(1, ...values);
      const usableWidth = width - padding * 2;
      const usableHeight = height - padding * 2;
      const points = values.map((value, index) => {
        const x = padding + (values.length === 1 ? usableWidth / 2 : index * usableWidth / (values.length - 1));
        const y = height - padding - (value / max) * usableHeight;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      }).join(" ");
      return `<polyline class="${colorClass}" points="${points}" />`;
    }

    function renderInsightsChart(daily) {
      const box = $("insightsChart");
      if (!daily.length) {
        box.innerHTML = '<div class="explorer-empty">No YouTube analytics data is available for this range.</div>';
        return;
      }
      const width = 800, height = 220, padding = 18;
      const views = daily.map((row) => row.views);
      const comments = daily.map((row) => row.comments);
      const grid = [0, 1, 2, 3].map((index) => {
        const y = padding + index * (height - padding * 2) / 3;
        return `<line x1="${padding}" y1="${y}" x2="${width - padding}" y2="${y}" />`;
      }).join("");
      box.innerHTML = `<svg class="insights-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="Daily views and comments line chart">${grid}${insightsLine(views, width, height, padding)}${insightsLine(comments, width, height, padding, "comments-line")}</svg><div class="muted" style="display:flex;justify-content:space-between;font-size:.72rem"><span>${escape(daily[0].date)}</span><span>${escape(daily[daily.length - 1].date)}</span></div>`;
    }

    function renderInsights(data) {
      const { totals, channels, daily } = data;
      const hasData = data.availableChannelCount > 0;
      $("insightViews").textContent = hasData ? formatMetric(totals.views) : "—";
      $("insightComments").textContent = hasData ? formatMetric(totals.comments) : "—";
      $("insightLikes").textContent = hasData ? formatMetric(totals.likes) : "—";
      $("insightWatchTime").textContent = hasData ? `${(totals.watchMinutes / 60).toLocaleString(undefined, { maximumFractionDigits: 1 })} hrs` : "—";
      $("insightsDateRange").textContent = `${data.startDate} – ${data.endDate}`;
      $("insightsChartRange").textContent = `Daily totals · ${data.days} days`;
      renderInsightsChart(daily);

      const usable = channels.filter((channel) => channel.available);
      const unavailable = channels.filter((channel) => !channel.available);
      const channelRows = usable.map((channel) => `<tr><td>${escape(channel.name)}</td><td>${formatMetric(channel.totals.views)}</td><td>${formatMetric(channel.totals.comments)}</td><td>${formatMetric(channel.totals.likes)}</td><td>${formatMetric(channel.totals.subscribers)}</td><td>${(channel.totals.watchMinutes / 60).toLocaleString(undefined, { maximumFractionDigits: 1 })} hrs</td></tr>`).join("");
      const errors = unavailable.map((channel) => {
        const action = channel.errorCode === "api_disabled"
          ? '<a class="cc-btn" href="https://console.cloud.google.com/apis/library/youtubeanalytics.googleapis.com" target="_blank" rel="noopener noreferrer">Enable Analytics API ↗</a>'
          : channel.errorCode === "reauthorize"
            ? `<a class="cc-btn" href="${API}/auth/channels/${encodeURIComponent(channel.id)}/reauth">Reconnect YouTube</a>`
            : "";
        return `<div class="rule-row"><div><strong>${escape(channel.name)}</strong><p class="muted" style="margin:.2rem 0">${escape(channel.error)}</p></div>${action}</div>`;
      }).join("");
      $("insightsChannels").innerHTML = usable.length
        ? `<div class="table-wrap"><table class="insights-channel-table"><thead><tr><th>Channel</th><th>Views</th><th>Comments</th><th>Likes</th><th>Subscribers gained</th><th>Watch time</th></tr></thead><tbody>${channelRows}</tbody></table></div>${errors}`
        : channels.length
          ? `<div class="explorer-empty">YouTube Analytics is unavailable for ${unavailable.length} connected channel${unavailable.length === 1 ? "" : "s"}. See the channel-specific reason below.</div>${errors}`
          : '<div class="explorer-empty">No active YouTube channels are connected. <a class="inline-link" href="/api/auth/connect">Connect a channel</a> to load insights.</div>';
      $("insightsStatus").textContent = unavailable.length && usable.length
        ? `${unavailable.length} channel${unavailable.length === 1 ? " is" : "s are"} unavailable; totals include connected channels only.`
        : unavailable.length
          ? `Analytics unavailable: ${unavailable.map((channel) => `${channel.name}: ${channel.error}`).join(" · ")}`
          : "YouTube Analytics data can be delayed by up to a few days. The report ends on the last complete day.";
    }

    window.loadInsights = async function () {
      const status = $("insightsStatus");
      if (!status) return;
      status.textContent = "Loading channel analytics…";
      const channelSelect = $("insightsChannel");
      const selectedChannel = channelSelect.value;
      const channels = (window._channels || []).filter((channel) => channel.active);
      channelSelect.innerHTML = '<option value="">All channels</option>' + channels.map((channel) => `<option value="${escape(channel.id)}">${escape(channel.name)}</option>`).join("");
      if (channels.some((channel) => channel.id === selectedChannel)) channelSelect.value = selectedChannel;
      const query = new URLSearchParams({ days: $("insightsDays").value });
      if (channelSelect.value) query.set("channelId", channelSelect.value);
      try {
        const response = await api(`${API}/analytics/youtube?${query}`);
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Could not load insights");
        renderInsights(data);
      } catch (error) {
        status.textContent = error.message;
        $("insightsChannels").innerHTML = `<div class="pill error"><span class="dot"></span>${escape(error.message)}</div>`;
        $("insightsChart").innerHTML = '<div class="explorer-empty">Analytics report unavailable.</div>';
        ["insightViews", "insightComments", "insightLikes", "insightWatchTime"].forEach((id) => { $(id).textContent = "—"; });
      }
    };

    function renderFacebookInsights(data) {
      const pages = data.pages || [];
      const videos = pages.flatMap((page) => (page.videos || []).map((video) => ({ ...video, pageName: page.name })))
        .sort((a, b) => Number(b.publishedAt) - Number(a.publishedAt));
      $("facebookInsightViews").textContent = formatMetric(data.totals.views);
      $("facebookInsightVideos").textContent = formatMetric(data.totals.videos);
      $("facebookInsightPages").textContent = formatMetric(data.availablePageCount);
      $("facebookInsightsRange").textContent = `${data.startDate} – ${data.endDate} · ${data.metricScope}`;
      const unavailable = pages.flatMap((page) => (page.errors || []).map((error) => ({ pageName: page.name, ...error })));
      const warning = unavailable.length
        ? `<div class="explorer-empty">Some video insights are unavailable. Confirm Meta <code>read_insights</code> access and reconnect affected Pages.</div>${unavailable.map((item) => `<p class="muted">${escape(item.pageName)} · ${escape(item.title)}: ${escape(item.error)}</p>`).join("")}<p><a class="inline-link" href="${API}/facebook/connect">Reconnect Facebook Pages</a></p>`
        : "";
      $("facebookInsightsTable").innerHTML = videos.length
        ? `${warning}<div class="table-wrap"><table class="insights-channel-table"><thead><tr><th>Video</th><th>Facebook Page</th><th>Published</th><th>Lifetime views</th><th>Link</th></tr></thead><tbody>${videos.map((video) => `<tr><td>${escape(video.title)}</td><td>${escape(video.pageName)}</td><td>${video.publishedAt ? new Date(Number(video.publishedAt) * 1000).toLocaleDateString() : "—"}</td><td>${video.available ? formatMetric(video.views) : "—"}</td><td>${video.permalink ? `<a class="inline-link" href="${escape(video.permalink)}" target="_blank" rel="noopener noreferrer">Open</a>` : "—"}</td></tr>`).join("")}</tbody></table></div>`
        : `${warning}<div class="explorer-empty">${pages.length ? "No Facebook videos were published during this date range." : "No active Facebook Pages are connected. Connect a Page to load video insights."}</div>`;
      $("facebookInsightsStatus").textContent = data.truncated
        ? "Showing the 100 most recent videos in this date range. Shorten the range to see a smaller set."
        : "Views are lifetime totals for each video; the date range filters videos by publishing date.";
    }

    window.loadFacebookInsights = async function () {
      const status = $("facebookInsightsStatus");
      if (!status) return;
      status.textContent = "Loading Facebook video insights…";
      const pageSelect = $("facebookInsightsPage");
      const selectedPage = pageSelect.value;
      const pages = (window._facebookPages || []).filter((page) => page.active);
      pageSelect.innerHTML = '<option value="">All Pages</option>' + pages
        .map((page) => `<option value="${escape(page.id)}">${escape(page.name)}</option>`).join("");
      if (pages.some((page) => page.id === selectedPage)) pageSelect.value = selectedPage;
      const query = new URLSearchParams({ days: $("insightsDays").value });
      if (pageSelect.value) query.set("pageId", pageSelect.value);
      try {
        const response = await api(`${API}/analytics/facebook?${query}`);
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Could not load Facebook insights");
        renderFacebookInsights(data);
      } catch (error) {
        status.textContent = error.message;
        $("facebookInsightsTable").innerHTML = `<div class="pill error"><span class="dot"></span>${escape(error.message)}</div>`;
        ["facebookInsightViews", "facebookInsightVideos", "facebookInsightPages"].forEach((id) => { $(id).textContent = "—"; });
      }
    };

    function renderInstagramInsights(data) {
      const accounts = data.accounts || [];
      const reels = accounts.flatMap((account) => account.reels.map((reel) => ({
        ...reel,
        username: account.username,
      }))).sort((a, b) => Number(b.publishedAt) - Number(a.publishedAt));
      const displayMetric = (value) => value == null ? "—" : formatMetric(value);
      $("instagramInsightViews").textContent = displayMetric(data.totals.views);
      $("instagramInsightReach").textContent = displayMetric(data.totals.reach);
      $("instagramInsightLikes").textContent = displayMetric(data.totals.likes);
      $("instagramInsightComments").textContent = displayMetric(data.totals.comments);
      $("instagramInsightsRange").textContent = `${data.startDate} – ${data.endDate} · ${data.metricScope}`;
      const unavailable = accounts.flatMap((account) => account.errors
        .map((error) => ({ username: account.username, ...error })));
      const warning = unavailable.length
        ? `<div class="explorer-empty">Some Reel insights are unavailable. Confirm the Instagram insights permission and reconnect affected accounts.</div>${unavailable.map((item) => `<p class="muted">@${escape(item.username)} · ${escape(item.title)}: ${escape(item.error)}</p>`).join("")}<p><a class="inline-link" href="${API}/instagram/connect">Reconnect Instagram account</a></p>`
        : "";
      $("instagramInsightsTable").innerHTML = reels.length
        ? `${warning}<div class="table-wrap"><table class="insights-channel-table"><thead><tr><th>Reel</th><th>Account</th><th>Published</th><th>Views</th><th>Reach</th><th>Likes</th><th>Comments</th><th>Saves</th><th>Shares</th><th>Link</th></tr></thead><tbody>${reels.map((reel) => {
          const metrics = reel.insights || {};
          return `<tr><td>${escape(reel.title)}</td><td>@${escape(reel.username)}</td><td>${reel.publishedAt ? new Date(Number(reel.publishedAt) * 1000).toLocaleDateString() : "—"}</td><td>${reel.available ? displayMetric(metrics.views) : "—"}</td><td>${reel.available ? displayMetric(metrics.reach) : "—"}</td><td>${reel.available ? displayMetric(metrics.likes) : "—"}</td><td>${reel.available ? displayMetric(metrics.comments) : "—"}</td><td>${reel.available ? displayMetric(metrics.saved) : "—"}</td><td>${reel.available ? displayMetric(metrics.shares) : "—"}</td><td>${reel.permalink ? `<a class="inline-link" href="${escape(reel.permalink)}" target="_blank" rel="noopener noreferrer">Open</a>` : "—"}</td></tr>`;
        }).join("")}</tbody></table></div>`
        : `${warning}<div class="explorer-empty">${accounts.length ? "No Reels were published through this app during this date range." : "No active Instagram accounts are connected. Connect a professional account to load Reel insights."}</div>`;
      $("instagramInsightsStatus").textContent = data.truncated
        ? "Showing the 100 most recent Reels in this date range. Shorten the range to see a smaller set."
        : "Insights may be delayed by Meta. Missing metrics are shown as unavailable, not zero.";
    }

    window.loadInstagramInsights = async function () {
      const status = $("instagramInsightsStatus");
      if (!status) return;
      status.textContent = "Loading Instagram Reel insights…";
      const accountSelect = $("instagramInsightsAccount");
      const selectedAccount = accountSelect.value;
      const accounts = (window._instagramAccounts || []).filter((account) => account.active);
      accountSelect.innerHTML = '<option value="">All accounts</option>' + accounts
        .map((account) => `<option value="${escape(account.id)}">@${escape(account.username)}</option>`).join("");
      if (accounts.some((account) => account.id === selectedAccount)) accountSelect.value = selectedAccount;
      const query = new URLSearchParams({ days: $("insightsDays").value });
      if (accountSelect.value) query.set("accountId", accountSelect.value);
      try {
        const response = await api(`${API}/analytics/instagram?${query}`);
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Could not load Instagram insights");
        renderInstagramInsights(data);
      } catch (error) {
        status.textContent = error.message;
        $("instagramInsightsTable").innerHTML = `<div class="pill error"><span class="dot"></span>${escape(error.message)}</div>`;
        ["instagramInsightViews", "instagramInsightReach", "instagramInsightLikes", "instagramInsightComments"]
          .forEach((id) => { $(id).textContent = "—"; });
      }
    };

    window.refreshActiveInsights = function () {
      if (!$("instagramInsights").hidden) return window.loadInstagramInsights();
      if (!$("facebookInsights").hidden) return window.loadFacebookInsights();
      return window.loadInsights();
    };

    // ---- Channel connect + header toggle ----
    async function loadChannels() {
      try {
        const res = await api(`${API}/auth/channels`);
        const list = await res.json();
        if (!res.ok || !Array.isArray(list)) throw new Error(list.error || "Could not load YouTube channels");
        window._channels = list;
        appState.channels = list;
        if (Array.isArray(window._jobs)) renderQuickStats(window._jobs);
        renderMedia(window._jobs || []);
      /* Bulk-upload: populate the "Channels (multi)" select from active channels. */
      const bsel = $("bulkChannelsSelect");
      if (bsel) {
        const prev = new Set(Array.from(bsel.selectedOptions).map(o => o.value));
        bsel.innerHTML = "";
        (list || []).filter(c => c.active).forEach(c => {
          const opt = document.createElement("option");
          opt.value = c.id;
          opt.textContent = `${c.name} — ${c.quota_used ?? 0} used`;
          if (prev.has(c.id)) opt.selected = true;
          bsel.appendChild(opt);
        });
      }
        renderBulkDestinationOptions();
        renderChannelConnectCards();
        if (location.hash === "#insights") setTimeout(() => window.loadInsights?.(), 0);
        if (location.hash === "#orchestrator") setTimeout(() => loadTaskViewer({ populateConfig: true }), 0);

        // Schedule form channel dropdown
        renderComposeDestinations();

        const box = $("channelList");
        if (!list.length) {
          box.innerHTML = '<p class="muted">No YouTube channels connected yet. Use Add channel above to connect one.</p>';
          return;
        }
        // Card layout (guide §13.5): avatar, name, platform, status badge, quota, connect/disconnect.
        const qmax = 10000;
        box.innerHTML = list.map(c => {
          const qu = c.quota_used || 0;
          const w = qmax ? Math.max(2, Math.min(90, Math.round(qu / qmax * 100))) : 0;
          const active = !!c.active;
          const tokenExpired = Number(c.token_expires_at) > 0 && Number(c.token_expires_at) <= Math.floor(Date.now() / 1000);
          const needsReauth = tokenExpired || !active;
          const status = tokenExpired
            ? `<span class="pill failed"><span class="dot"></span> Access token expired</span>`
            : active
              ? `<span class="pill done"><span class="dot"></span> Active</span>`
              : `<span class="pill failed"><span class="dot"></span> Reauthorization required</span>`;
          const escapedId = escape(c.id);
          const reauthAction = `<a class="cc-btn cc-btn--ghost" href="${API}/auth/channels/${encodeURIComponent(c.id)}/reauth">${active ? "Reauthenticate" : "Reconnect"}</a>`;
          const deactivateAction = active
            ? `<button type="button" class="cc-btn cc-btn--danger" onclick="deactivateChannel('${escapedId}')" title="Disconnect">Deactivate</button>`
            : "";
          const action = `<div class="cc-actions">${reauthAction}${deactivateAction}</div>`;
          const last = c.last_used_at ? new Date(c.last_used_at * 1000).toLocaleString() : '—';
          return `<div class="channel-card${tokenExpired ? " token-expired" : needsReauth ? " needs-reauth" : ""}">
          <div class="cc-left">
            <span class="cc-avo cc-yt" aria-hidden="true">YT</span>
            <div class="cc-meta">
              <div class="cc-name">${escape(c.name)}</div>
              <div class="cc-sub"><span class="cc-platform">YouTube</span> ${status}</div>
              <div class="cc-sub"><span class="muted">${escape(c.id)}</span> · <span class="muted">last: ${last}</span></div>
            </div>
          </div>
          <div class="cc-quota">
            <div class="cc-bar"><span class="cc-fill" style="width:${w}%"></span></div>
            <div class="cc-q muted">${qu} / ${qmax} used</div>
            ${action}
          </div>
        </div>`;
        }).join("");
      } catch (error) {
        console.error("Could not load YouTube channels:", error.message);
        $("channelList").innerHTML = `<p class="pill failed"><span class="dot"></span>Could not load connected accounts: ${escape(error.message)}</p>`;
      }
    }

    // Disconnect (deactivate) a channel from its card; refreshes the list.
    window.deactivateChannel = async function (id) {
      if (!(await confirmAction("Disconnect this YouTube channel?", { title: "Disconnect YouTube channel", confirmLabel: "Disconnect", danger: true }))) return;
      try {
        const res = await api(`${API}/auth/channels/${encodeURIComponent(id)}/deactivate`, { method: "POST" });
        const j = await res.json();
        if (!res.ok || !j.ok) throw new Error(j.error || "deactivate failed");
        loadChannels();
      } catch (e) { if (e.message !== "not authenticated") toast(e.message, "error"); }
    };
    window.refreshQueue = function () {
      loadJobs();
      loadChannels();
    };

    function renderBulkRows() {
      const list = $("bulkFileList");
      if (!list) return;
      list.replaceChildren();
      if (!bulkFileRows.length) {
        const empty = document.createElement("tr");
        empty.innerHTML = '<td colspan="4" class="bulk-empty">Add videos to configure them individually.</td>';
        list.appendChild(empty);
        updateBulkSelection();
        return;
      }

      const channels = (window._channels || []).filter((channel) => channel.active);
      const accounts = (window._instagramAccounts || []).filter((account) => account.active);
      bulkFileRows.forEach((entry, index) => {
        const row = document.createElement("tr");
        const checkCell = document.createElement("td");
        checkCell.className = "bulk-check-cell";
        const selected = document.createElement("input");
        selected.type = "checkbox";
        selected.checked = entry.selected;
        selected.setAttribute("aria-label", `Select ${entry.file.name}`);
        selected.addEventListener("change", () => {
          entry.selected = selected.checked;
          updateBulkSelection();
        });
        checkCell.appendChild(selected);

        const videoCell = document.createElement("td");
        const media = document.createElement("div");
        media.className = "bulk-media-cell";
        const thumbnail = document.createElement("video");
        thumbnail.className = "bulk-thumbnail";
        thumbnail.src = entry.previewUrl;
        thumbnail.muted = true;
        thumbnail.playsInline = true;
        thumbnail.preload = "metadata";
        thumbnail.addEventListener("loadedmetadata", () => {
          if (thumbnail.duration > 0) thumbnail.currentTime = Math.min(0.1, thumbnail.duration / 2);
        }, { once: true });
        thumbnail.addEventListener("seeked", () => {
          try {
            const canvas = document.createElement("canvas");
            canvas.width = thumbnail.videoWidth;
            canvas.height = thumbnail.videoHeight;
            canvas.getContext("2d")?.drawImage(thumbnail, 0, 0, canvas.width, canvas.height);
            thumbnail.poster = canvas.toDataURL("image/jpeg", 0.75);
          } catch (error) {
            console.warn(`Could not create preview for ${entry.file.name}:`, error.message);
          }
        }, { once: true });
        const fileInfo = document.createElement("div");
        const file = document.createElement("div");
        file.className = "bulk-file-name";
        file.title = entry.file.name;
        file.textContent = entry.file.name;
        const size = document.createElement("div");
        size.className = "bulk-file-size";
        size.textContent = formatBytes(entry.file.size);
        fileInfo.append(file, size);
        media.append(thumbnail, fileInfo);
        videoCell.appendChild(media);

        const descriptionCell = document.createElement("td");
        const description = document.createElement("textarea");
        description.className = "bulk-description";
        description.placeholder = "Describe this video so people know what it is about";
        description.value = entry.description;
        description.setAttribute("aria-label", `Description or caption for ${entry.file.name}`);
        const effectivePlatforms = entry.platformOverride
          ? [entry.platform]
          : (window.bulkTargetPlatforms?.length ? window.bulkTargetPlatforms : [entry.platform]);
        const captionCounter = document.createElement("span");
        captionCounter.className = "bulk-caption-count";
        const updateCounter = () => updateCaptionCounter(captionCounter, description.value, effectivePlatforms, $("bulkHashtags").value);
        description.addEventListener("input", () => {
          entry.description = description.value;
          updateCounter();
        });
        updateCounter();
        descriptionCell.append(description, captionCounter);

        const optionsCell = document.createElement("td");
        const actions = document.createElement("div");
        actions.className = "bulk-row-actions";
        const timing = document.createElement("select");
        timing.className = "field";
        timing.setAttribute("aria-label", `Publishing time for ${entry.file.name}`);
        timing.innerHTML = '<option value="now">Publish now</option><option value="scheduled">Schedule</option>';
        timing.value = entry.scheduleMode;
        timing.hidden = entry.scheduleMode === "scheduled" && entry.autoScheduled;
        const more = document.createElement("button");
        more.type = "button";
        more.className = "bulk-more";
        more.textContent = entry.showOptions ? "Hide options" : "More edit options";
        more.setAttribute("aria-expanded", String(entry.showOptions));
        more.addEventListener("click", () => { entry.showOptions = !entry.showOptions; renderBulkRows(); });
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "bulk-remove";
        remove.textContent = "×";
        remove.setAttribute("aria-label", `Remove ${entry.file.name}`);
        remove.addEventListener("click", () => {
          URL.revokeObjectURL(entry.previewUrl);
          bulkFileRows.splice(index, 1);
          updateBulkSelection();
          renderBulkRows();
        });
        const schedule = document.createElement("input");
        schedule.type = "datetime-local";
        schedule.className = "field";
        schedule.value = entry.scheduleAt;
        schedule.hidden = entry.scheduleMode !== "scheduled" || entry.autoScheduled;
        schedule.setAttribute("aria-label", `Schedule date and time for ${entry.file.name}`);
        schedule.addEventListener("change", () => { entry.scheduleAt = schedule.value; entry.autoScheduled = false; });
        timing.addEventListener("change", () => {
          entry.scheduleMode = timing.value;
          renderBulkRows();
        });
        if (entry.scheduleMode === "scheduled" && entry.autoScheduled) {
          const scheduledLabel = document.createElement("span");
          scheduledLabel.className = "muted bulk-scheduled-label";
          scheduledLabel.textContent = "Scheduled";
          actions.append(timing, scheduledLabel, more, remove);
        } else {
          actions.append(timing, schedule, more, remove);
        }
        optionsCell.appendChild(actions);
        row.append(checkCell, videoCell, descriptionCell, optionsCell);
        list.appendChild(row);

        if (entry.showOptions) {
          const editRow = document.createElement("tr");
          editRow.className = "bulk-edit-row";
          const editCell = document.createElement("td");
          editCell.colSpan = 4;
          const fields = document.createElement("div");
          fields.className = "bulk-edit-fields";
          const platform = document.createElement("select");
          platform.className = "field";
          platform.setAttribute("aria-label", `Platform and format for ${entry.file.name}`);
          platform.innerHTML = '<option value="">Use global selection</option><option value="youtube:video">YouTube video</option><option value="youtube:short">YouTube Short</option><option value="instagram:reel">Instagram Reel</option><option value="facebook:video">Facebook video</option>';
          platform.value = entry.platformOverride ? entry.platform : "";

          const title = document.createElement("input");
          title.type = "text";
          title.className = "field";
          title.maxLength = 2200;
          title.value = entry.title;
          title.placeholder = `Use file name: ${entry.file.name}`;
          title.setAttribute("aria-label", `Title or caption for ${entry.file.name}`);
          const titleLabel = document.createElement("label");
          titleLabel.className = "field-label";
          titleLabel.textContent = "Title";
          titleLabel.appendChild(title);
          const titleCounter = document.createElement("span");
          titleCounter.className = "bulk-caption-count";
          const updateTitleCounter = () => {
            const targets = entry.platformOverride
              ? [entry.platform]
              : (window.bulkTargetPlatforms?.length ? window.bulkTargetPlatforms : [entry.platform]);
            const hasYouTube = targets.some((value) => value.startsWith("youtube:"));
            const titleLength = (title.value.trim() || entry.file.name).length;
            titleCounter.textContent = hasYouTube ? `${titleLength} / 100 characters (YouTube title)` : `${titleLength} characters`;
            titleCounter.classList.toggle("is-over-limit", hasYouTube && titleLength > 100);
          };
          updateTitleCounter();
          title.addEventListener("input", updateTitleCounter);
          titleLabel.appendChild(titleCounter);

          const channel = document.createElement("select");
          channel.className = "field";
          channel.setAttribute("aria-label", `YouTube channel for ${entry.file.name}`);
          channel.innerHTML = '<option value="">Use global channel selection</option>';
          channels.forEach((item) => {
            const option = document.createElement("option");
            option.value = item.id;
            option.textContent = item.name;
            channel.appendChild(option);
          });
          channel.value = entry.channelOverride ? entry.channelId : "";
          const channelLabel = document.createElement("label");
          channelLabel.className = "field-label";
          channelLabel.textContent = "YouTube channel";
          channelLabel.appendChild(channel);

          const account = document.createElement("select");
          account.className = "field";
          account.setAttribute("aria-label", `Instagram account for ${entry.file.name}`);
          account.innerHTML = '<option value="">Use global account selection</option>';
          accounts.forEach((item) => {
            const option = document.createElement("option");
            option.value = item.id;
            option.textContent = `@${item.username}`;
            account.appendChild(option);
          });
          account.value = entry.accountOverride ? entry.instagramAccountId : "";
          const accountLabel = document.createElement("label");
          accountLabel.className = "field-label";
          accountLabel.textContent = "Instagram account";
          accountLabel.appendChild(account);
          const facebookPage = document.createElement("select");
          facebookPage.className = "field";
          facebookPage.setAttribute("aria-label", `Facebook Page for ${entry.file.name}`);
          facebookPage.innerHTML = '<option value="">Use global Page selection</option>';
          (window._facebookPages || []).filter((item) => item.active).forEach((item) => {
            const option = document.createElement("option");
            option.value = item.id;
            option.textContent = item.name;
            facebookPage.appendChild(option);
          });
          facebookPage.value = entry.facebookPageOverride ? entry.facebookPageId : "";
          const facebookPageLabel = document.createElement("label");
          facebookPageLabel.className = "field-label";
          facebookPageLabel.textContent = "Facebook Page";
          facebookPageLabel.appendChild(facebookPage);
          const privacy = document.createElement("select");
          privacy.className = "field";
          privacy.innerHTML = '<option value="">Use global privacy</option><option value="private">Private</option><option value="unlisted">Unlisted</option><option value="public">Public</option>';
          privacy.value = entry.privacyOverride ? entry.privacy : "";
          privacy.setAttribute("aria-label", `YouTube privacy for ${entry.file.name}`);
          const privacyLabel = document.createElement("label");
          privacyLabel.className = "field-label";
          privacyLabel.textContent = "YouTube privacy";
          privacyLabel.appendChild(privacy);

          platform.addEventListener("change", () => {
            entry.platformOverride = Boolean(platform.value);
            if (entry.platformOverride) entry.platform = platform.value;
            renderBulkRows();
          });
          title.addEventListener("input", () => { entry.title = title.value; });
          channel.addEventListener("change", () => { entry.channelOverride = Boolean(channel.value); entry.channelId = channel.value; });
          account.addEventListener("change", () => { entry.accountOverride = Boolean(account.value); entry.instagramAccountId = account.value; });
          facebookPage.addEventListener("change", () => { entry.facebookPageOverride = Boolean(facebookPage.value); entry.facebookPageId = facebookPage.value; });
          privacy.addEventListener("change", () => { entry.privacyOverride = Boolean(privacy.value); if (privacy.value) entry.privacy = privacy.value; });
          const platformLabel = document.createElement("label");
          platformLabel.className = "field-label";
          platformLabel.textContent = "Publish to";
          platformLabel.appendChild(platform);
          fields.append(platformLabel, titleLabel, channelLabel, accountLabel, facebookPageLabel, privacyLabel);
          editCell.appendChild(fields);
          editRow.appendChild(editCell);
          list.appendChild(editRow);
          const hasYouTube = effectivePlatforms.some((value) => value.startsWith("youtube:"));
          const hasInstagram = effectivePlatforms.some((value) => value.startsWith("instagram:"));
          const hasFacebook = effectivePlatforms.some((value) => value.startsWith("facebook:"));
          channelLabel.hidden = !hasYouTube;
          accountLabel.hidden = !hasInstagram;
          facebookPageLabel.hidden = !hasFacebook;
          titleLabel.hidden = !(hasYouTube || hasFacebook);
          privacyLabel.hidden = !hasYouTube;
        }
      });
      updateBulkSelection();
    }

    function updateBulkSelection() {
      const selectedCount = bulkFileRows.filter((entry) => entry.selected).length;
      $("bulkHeaderSelect").checked = selectedCount === bulkFileRows.length && bulkFileRows.length > 0;
      $("bulkHeaderSelect").indeterminate = selectedCount > 0 && selectedCount < bulkFileRows.length;
      $("bulkSubmitBtn").textContent = `Schedule ${selectedCount} selected video${selectedCount === 1 ? "" : "s"}`;
    }

    function toLocalDateTimeValue(date) {
      const pad = (value) => String(value).padStart(2, "0");
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
    }

    const AUTO_SCHEDULE_SETTINGS_KEY = "castline-bulk-schedule-settings";
    const savedAutoSettings = (() => {
      try { return JSON.parse(localStorage.getItem(AUTO_SCHEDULE_SETTINGS_KEY) || "{}"); }
      catch { return {}; }
    })();
    const autoScheduleStart = new Date();
    autoScheduleStart.setMinutes(autoScheduleStart.getMinutes() + 30, 0, 0);
    $("bulkAutoStart").value = savedAutoSettings.start || toLocalDateTimeValue(autoScheduleStart);
    $("bulkAutoInterval").value = savedAutoSettings.interval || "30";
    const persistAutoScheduleSettings = () => localStorage.setItem(AUTO_SCHEDULE_SETTINGS_KEY, JSON.stringify({
      start: $("bulkAutoStart").value,
      interval: $("bulkAutoInterval").value,
    }));
    $("bulkAutoStart").addEventListener("change", persistAutoScheduleSettings);
    $("bulkAutoInterval").addEventListener("change", persistAutoScheduleSettings);

    $("bulkAutoApply")?.addEventListener("click", () => {
      const selected = bulkFileRows.filter((entry) => entry.selected);
      const intervalMinutes = Number($("bulkAutoInterval").value);
      const startTime = new Date($("bulkAutoStart").value);
      const message = $("bulkMsg");

      if (!selected.length) {
        message.textContent = "Select at least one video to auto-schedule.";
        return;
      }
      if (!$("bulkAutoStart").value || Number.isNaN(startTime.getTime())) {
        message.textContent = "Choose a valid start date and time.";
        return;
      }
      if (!Number.isInteger(intervalMinutes) || intervalMinutes < 1 || intervalMinutes > 10080) {
        message.textContent = "Enter an interval from 1 to 10,080 minutes (7 days).";
        return;
      }

      const now = Date.now();
      const scheduleTimes = selected.map((_, index) => startTime.getTime() + index * intervalMinutes * 60_000);
      if (scheduleTimes.some((time) => time <= now)) {
        message.textContent = "The first scheduled time must be in the future.";
        return;
      }
      selected.forEach((entry, index) => {
        entry.scheduleMode = "scheduled";
        entry.scheduleAt = toLocalDateTimeValue(new Date(scheduleTimes[index]));
        entry.autoScheduled = true;
      });
      renderBulkRows();
      message.textContent = "";
    });

    $("bulkVideoInput")?.addEventListener("change", () => {
      const files = Array.from($("bulkVideoInput").files || []);
      const existing = new Set(bulkFileRows.map((entry) => `${entry.file.name}:${entry.file.size}:${entry.file.lastModified}`));
      files.filter((file) => !existing.has(`${file.name}:${file.size}:${file.lastModified}`)).forEach((file) => bulkFileRows.push({
        file,
        previewUrl: URL.createObjectURL(file),
        selected: true,
        platform: "youtube:video",
        platformOverride: false,
        title: file.name,
        description: "",
        channelId: "",
        channelOverride: false,
        instagramAccountId: "",
        accountOverride: false,
        facebookPageId: "",
        facebookPageOverride: false,
        privacy: "",
        privacyOverride: false,
        scheduleMode: "now",
        scheduleAt: "",
        autoScheduled: false,
        showOptions: false,
      }));
      $("bulkVideoInput").value = "";
      renderBulkRows();
    });

    $("bulkAddVideos")?.addEventListener("click", () => $("bulkVideoInput").click());

    // Destination selections can fan each selected file out to multiple jobs.
    window.bulkDefaults = {
      platform: "youtube:video",
      privacy: $("bulkPrivacySelect").value,
      madeForKids: $("bulkMadeForKidsSelect").value,
      hashtags: $("bulkHashtags").value,
      tags: $("bulkTags").value,
    };
    window.bulkTargetPlatforms = ["youtube:video"];
    window.bulkTargetIds = new Set();
    window._facebookPages = [];
    const bulkCheckboxMenus = [$("bulkChannelsMenu"), $("bulkPublishMenu")].filter(Boolean);
    bulkCheckboxMenus.forEach((menu) => {
      menu.addEventListener("toggle", () => {
        if (!menu.open) return;
        bulkCheckboxMenus.forEach((other) => { if (other !== menu) other.open = false; });
      });
      menu.addEventListener("focusout", (event) => {
        if (!event.relatedTarget || !menu.contains(event.relatedTarget)) menu.open = false;
      });
      menu.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
          menu.open = false;
          menu.querySelector("summary")?.focus();
        }
      });
    });
    document.addEventListener("pointerdown", (event) => {
      bulkCheckboxMenus.forEach((menu) => {
        if (menu.open && !menu.contains(event.target)) menu.open = false;
      });
    });

    function renderBulkDestinationOptions() {
      const accountsBox = $("bulkChannelsOptions");
      if (!accountsBox) return;
      const channels = (window._channels || []).filter((item) => item.active);
      const instagramAccounts = (window._instagramAccounts || []).filter((item) => item.active);
      const facebookPages = (window._facebookPages || []).filter((item) => item.active);
      const entries = [
        ...channels.map((item) => ({ id: `youtube:${item.id}`, text: `${item.name} · ${Number(item.quota_used || 0).toLocaleString()} used` })),
        ...instagramAccounts.map((item) => ({ id: `instagram:${item.id}`, text: `@${item.username}` })),
        ...facebookPages.map((item) => ({ id: `facebook:${item.id}`, text: `Facebook · ${item.name}` })),
      ];
      accountsBox.replaceChildren();
      entries.forEach((entry) => {
        const label = document.createElement("label");
        label.className = "bulk-checkbox-option";
        const input = document.createElement("input");
        input.type = "checkbox";
        input.value = entry.id;
        input.checked = window.bulkTargetIds.has(entry.id);
        input.addEventListener("change", () => {
          if (input.checked) window.bulkTargetIds.add(entry.id);
          else window.bulkTargetIds.delete(entry.id);
          updateBulkDestinationSummaries();
        });
        label.append(input, document.createTextNode(entry.text));
        accountsBox.appendChild(label);
      });
      if (!entries.length) accountsBox.innerHTML = '<span class="muted" style="display:block;padding:.5rem">No connected destinations</span>';
      updateBulkDestinationSummaries();
    }
    function updateBulkDestinationSummaries() {
      const selectedIds = [...window.bulkTargetIds];
      $("bulkChannelsSummary").textContent = selectedIds.length ? `${selectedIds.length} account${selectedIds.length === 1 ? "" : "s"} selected` : "Choose accounts";
      const platforms = window.bulkTargetPlatforms;
      $("bulkPublishSummary").textContent = platforms?.length
        ? `${platforms.length} destination${platforms.length === 1 ? "" : "s"} selected`
        : "Choose platforms";
    }
    $("bulkPublishOptions")?.querySelectorAll('input[type="checkbox"]').forEach((input) => {
      input.addEventListener("change", () => {
        window.bulkTargetPlatforms = Array.from($("bulkPublishOptions").querySelectorAll('input:checked')).map((item) => item.value);
        updateBulkDestinationSummaries();
        renderBulkRows();
      });
    });
    updateBulkDestinationSummaries();
    $("bulkPrivacySelect")?.addEventListener("change", () => {
      window.bulkDefaults.privacy = $("bulkPrivacySelect").value;
      renderBulkRows();
    });
    $("bulkMadeForKidsSelect")?.addEventListener("change", () => {
      window.bulkDefaults.madeForKids = $("bulkMadeForKidsSelect").value;
      renderBulkRows();
    });
    const updateYoutubeMetadataCounts = () => {
      window.bulkDefaults.hashtags = $("bulkHashtags").value;
      window.bulkDefaults.tags = $("bulkTags").value;
      $("bulkHashtagsCount").textContent = `${normalizeHashtags(window.bulkDefaults.hashtags).length} / 5000 description characters`;
      $("bulkTagsCount").textContent = `${window.bulkDefaults.tags.length} / 500 characters`;
      renderBulkRows();
    };
    $("bulkHashtags")?.addEventListener("input", updateYoutubeMetadataCounts);
    $("bulkTags")?.addEventListener("input", updateYoutubeMetadataCounts);
    updateYoutubeMetadataCounts();
    function applyGlobalToSelected(what) {
      if (what === "privacy") renderBulkRows();
    }
    $("bulkHeaderSelect")?.addEventListener("change", () => {
      bulkFileRows.forEach((entry) => { entry.selected = $("bulkHeaderSelect").checked; });
      renderBulkRows();
    });
    async function loadInstagramAccounts() {
      try {
        const response = await api(`${API}/instagram/status`);
        const status = await response.json();
        if (!response.ok) throw new Error(status.error || "Could not load Instagram accounts");
        window._instagramAccounts = status.accounts || [];
        renderComposeDestinations();
        window._instagramConnectionStatus = status;
        renderChannelConnectCards();
        renderBulkDestinationOptions();
        renderBulkRows();
        renderMedia(window._jobs || []);
      } catch (error) {
        console.error("Could not load Instagram accounts:", error.message);
        window._instagramAccounts = [];
        renderComposeDestinations();
        window._instagramConnectionStatus = { unavailable: true };
        renderChannelConnectCards();
        renderBulkDestinationOptions();
        renderMedia(window._jobs || []);
      }
    }

    async function loadFacebookPages() {
      try {
        const response = await api(`${API}/facebook/status`);
        const status = await response.json();
        if (!response.ok) throw new Error(status.error || "Could not load Facebook Pages");
        window._facebookPages = status.pages || [];
        renderComposeDestinations();
        window._facebookConnectionStatus = status;
        renderChannelConnectCards();
        renderFacebookPageList();
        renderBulkDestinationOptions();
        renderBulkRows();
        renderMedia(window._jobs || []);
        if (location.hash === "#insights" && !$("facebookInsights").hidden) window.loadFacebookInsights();
      } catch (error) {
        console.error("Could not load Facebook Pages:", error.message);
        window._facebookPages = [];
        renderComposeDestinations();
        window._facebookConnectionStatus = { unavailable: true };
        renderChannelConnectCards();
        renderFacebookPageList(error.message);
        renderBulkDestinationOptions();
        renderMedia(window._jobs || []);
      }
    }

    function renderFacebookPageList(errorMessage = "") {
      const list = $("facebookPageList");
      if (!list) return;
      const pages = window._facebookPages || [];
      if (errorMessage) {
        list.innerHTML = `<p class="pill failed"><span class="dot"></span>Could not load Facebook Pages: ${escape(errorMessage)}</p>`;
        return;
      }
      if (!pages.length) {
        list.innerHTML = '<p class="muted">No Facebook Pages connected yet. Use Connect Facebook above to authorize a Page.</p>';
        return;
      }
      list.innerHTML = pages.map((page) => {
        const active = Boolean(page.active);
        const expired = Number(page.token_expires_at) > 0 && Number(page.token_expires_at) <= Math.floor(Date.now() / 1000);
        const status = active && !expired
          ? '<span class="pill done"><span class="dot"></span>Active</span>'
          : '<span class="pill failed"><span class="dot"></span>Reauthorization required</span>';
        const action = active && !expired
          ? `<button type="button" class="cc-btn cc-btn--danger" onclick="disconnectFacebookPage('${escape(page.id)}')">Disconnect</button>`
          : `<a class="cc-btn cc-btn--ghost" href="${API}/facebook/connect">Reconnect</a>`;
        return `<article class="channel-card${expired || !active ? " needs-reauth" : ""}">
          <div class="cc-left"><span class="cc-avo" style="background:#1877f2;color:white" aria-hidden="true">f</span>
            <div class="cc-meta"><div class="cc-name">${escape(page.name)}</div>
              <div class="cc-sub"><span class="cc-platform">Facebook Page</span> ${status}</div>
              <div class="cc-sub"><span class="muted">${escape(page.id)}</span></div>
            </div>
          </div><div class="cc-actions">${action}</div>
        </article>`;
      }).join("");
    }

    window.disconnectFacebookPage = async function (id) {
      if (!(await confirmAction("Disconnect this Facebook Page?", { title: "Disconnect Facebook Page", confirmLabel: "Disconnect", danger: true }))) return;
      try {
        const response = await api(`${API}/facebook/pages/${encodeURIComponent(id)}/disconnect`, { method: "POST" });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Could not disconnect Facebook Page");
        await loadFacebookPages();
      } catch (error) {
        alert(error.message);
      }
    };

    function renderChannelConnectCards() {
      const grid = $("channelConnectGrid");
      if (!grid) return;
      const youtubeCount = (window._channels || []).filter((channel) => channel.active).length;
      const instagramStatus = window._instagramConnectionStatus;
      const instagramCount = (window._instagramAccounts || []).filter((account) => account.active).length;
      const instagramReady = Boolean(instagramStatus?.configured);
      const facebookStatus = window._facebookConnectionStatus;
      const facebookCount = (window._facebookPages || []).filter((page) => page.active).length;
      const facebookReady = Boolean(facebookStatus?.configured);
      const setupHelp = $("metaSetupHelp");
      if (setupHelp) setupHelp.hidden = instagramReady && facebookReady;
      const instagramNote = instagramReady
        ? `${instagramCount} connected account${instagramCount === 1 ? "" : "s"}`
        : instagramStatus?.unavailable
          ? "Could not check Instagram setup"
          : "Missing Meta app credentials · setup steps below";
      const facebookNote = facebookReady
        ? `${facebookCount} connected Page${facebookCount === 1 ? "" : "s"}${facebookStatus.publicUrlHttps ? "" : " · Public HTTPS APP_PUBLIC_URL required for uploads"}`
        : facebookStatus?.unavailable
          ? "Could not check Facebook setup"
          : "Missing Meta app credentials · setup steps below";
      grid.innerHTML = `
        <article class="channel-connect-card">
          <span class="channel-connect-logo youtube" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="currentColor"><path d="M23.5 6.2a3 3 0 0 0-2.1-2.1C19.5 3.6 12 3.6 12 3.6s-7.5 0-9.4.5A3 3 0 0 0 .5 6.2 31 31 0 0 0 0 12a31 31 0 0 0 .5 5.8 3 3 0 0 0 2.1 2.1c1.9.5 9.4.5 9.4.5s7.5 0 9.4-.5a3 3 0 0 0 2.1-2.1A31 31 0 0 0 24 12a31 31 0 0 0-.5-5.8ZM9.6 15.6V8.4l6.2 3.6-6.2 3.6Z"/></svg>
          </span>
          <div class="channel-connect-info"><strong>YouTube</strong><span>${youtubeCount} active channel${youtubeCount === 1 ? "" : "s"}</span></div>
          <a class="channel-connect-action" href="${API}/auth/connect">${youtubeCount ? "＋ Add another channel" : "＋ Connect YouTube"}</a>
        </article>
        <article class="channel-connect-card">
          <span class="channel-connect-logo instagram" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><path d="M17.5 6.5h.01"/></svg>
          </span>
          <div class="channel-connect-info"><strong>Instagram</strong><span>${escape(instagramNote)}</span></div>
          ${instagramReady
          ? `<a class="channel-connect-action" href="${API}/instagram/connect">${instagramCount ? "＋ Add another account" : "＋ Connect Instagram"}</a>`
          : `<span class="channel-connect-action" aria-disabled="true" title="Set INSTAGRAM_APP_ID and INSTAGRAM_APP_SECRET on the server, then restart the API">Setup required</span>`}
        </article>
        <article class="channel-connect-card">
          <span class="channel-connect-logo facebook" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="currentColor"><path d="M13.4 21v-8h2.7l.4-3.1h-3.1v-2c0-.9.3-1.5 1.6-1.5h1.7V3.6c-.3 0-1.3-.1-2.4-.1-2.4 0-4 1.5-4 4.2v2.3H7.6V13h2.7v8h3.1Z"/></svg>
          </span>
          <div class="channel-connect-info"><strong>Facebook Pages</strong><span>${escape(facebookNote)}</span></div>
          ${facebookReady
          ? `<a class="channel-connect-action" href="${API}/facebook/connect">${facebookCount ? "＋ Add another Page" : "＋ Connect Facebook"}</a>`
          : `<span class="channel-connect-action" aria-disabled="true" title="Set FACEBOOK_APP_ID and FACEBOOK_APP_SECRET on the server, then restart the API">Setup required</span>`}
        </article>`;
    }

    async function loadHealth() {
      const health = $("health");
      health.textContent = "Checking service…";
      try {
        const [healthRes, readyRes, opsRes] = await Promise.all([
          api(`${API}/health`),
          api("/ready"),
          api(`${API}/videos/operations/summary`),
        ]);
        const h = await healthRes.json();
        if (!healthRes.ok) throw new Error(h.error || "Health check failed");
        const ready = await readyRes.json().catch(() => null);
        const ops = opsRes.ok ? await opsRes.json().catch(() => null) : null;
        const statusPill = (ok, okLabel = "ready", badLabel = "unavailable") =>
          `<span class="pill ${ok ? "done" : "failed"}"><span class="dot"></span> ${escape(ok ? okLabel : badLabel)}</span>`;
        const checks = ready?.checks || {};
        const workerCheck = checks.worker;
        const workerDetail = workerCheck?.status === "ready"
          ? `active (${Number(workerCheck.heartbeatAgeSeconds || 0)}s ago)`
          : workerCheck?.heartbeatAgeSeconds != null
            ? `stale (${Number(workerCheck.heartbeatAgeSeconds)}s ago)`
            : "no heartbeat";
        const vaultCheck = checks.tokenVault;
        const counts = ops?.counts || {};
        health.innerHTML = `
          <table>
            <tr><th>API status</th><td>${statusPill(h.status === "ok", h.status, h.status || "error")}</td></tr>
            <tr><th>Readiness</th><td>${ready ? statusPill(readyRes.ok && ready.status === "ready", "ready", "not ready") : "—"}</td></tr>
            <tr><th>Database</th><td>${escape(h.dbDriver)} ${checks.database ? statusPill(checks.database.status === "ready") : ""}</td></tr>
            <tr><th>Asset store</th><td>${checks.assetStore ? statusPill(checks.assetStore.status === "ready") : "—"}</td></tr>
            <tr><th>Worker heartbeat</th><td>${workerCheck ? `${statusPill(workerCheck.status === "ready", "running", "unavailable")} <span class="muted">${escape(workerDetail)}</span>` : "—"}</td></tr>
            <tr><th>Token vault</th><td>${vaultCheck ? `${statusPill(vaultCheck.status === "ready")} ${vaultCheck.reason ? `<span class="muted">${escape(vaultCheck.reason)}</span>` : ""}` : "—"}</td></tr>
            <tr><th>Mode / Channels</th><td>${h.dryRun ? "dry-run" : "real"} · ${Number(h.channels) || 0} connected</td></tr>
            <tr><th>Uptime</th><td>${h.uptime != null ? `${Math.round(Number(h.uptime))} s` : "—"}</td></tr>
          </table>
          ${ops ? `<h3 style="margin-top:1.1rem">Queue operations</h3>
          <table>
            <tr><th>Queue state</th><td>${ops.queueDegraded ? statusPill(false, "healthy", "degraded (stale attempts)") : statusPill(true, "healthy")}</td></tr>
            <tr><th>Counts</th><td>Pending: ${Number(counts.pending || 0)} · Uploading: ${Number(counts.uploading || 0)} · Done: ${Number(counts.done || 0)} · Failed: ${Number(counts.failed || 0)} · Exhausted: ${Number(counts.exhausted || 0)}</td></tr>
            <tr><th>Worker attempts</th><td>Active: ${Number(ops.activeAttemptCount || 0)} · Stale: ${Number(ops.staleAttemptCount || 0)}</td></tr>
            <tr><th>Oldest pending age</th><td>${ops.oldestPendingAgeSeconds == null ? "None pending" : `${Number(ops.oldestPendingAgeSeconds)} s`}</td></tr>
          </table>` : ""}`;
      } catch (error) {
        if (error.message === "not authenticated") return;
        health.textContent = `Could not load service status: ${error.message}`;
      }
    }
    window.loadHealth = loadHealth;

    function statusPillClass(s) {
      return ({ pending: "pending", processing: "processing", uploading: "uploading", done: "done", failed: "failed", exhausted: "exhausted", deleted: "deleted" }[s] || "pending");
    }
    function statusLabel(s) {
      return ({ pending: "Pending", processing: "Processing", uploading: "Uploading", done: "Done", failed: "Failed", exhausted: "Exhausted", deleted: "Deleted" }[s] || s);
    }

    function jobMatchesSearch(job, query) {
      const haystack = `${job.title || ""} ${job.filename || ""} ${job.last_error || ""}`.toLowerCase();
      return haystack.includes(query.trim().toLowerCase());
    }

    function cleanTitle(job) {
      const name = String(job?.title || job?.filename || "Untitled video");
      return name.replace(/\.[^.]+$/, "").replace(/(?:[_\s-]\d{10,})$/, "").replace(/_/g, " ").trim();
    }
    function relTime(epochSeconds) {
      if (!epochSeconds) return "—";
      const seconds = Math.max(0, Math.floor(Date.now() / 1000 - Number(epochSeconds)));
      if (seconds < 60) return "just now";
      const minutes = Math.floor(seconds / 60);
      if (minutes < 60) return `${minutes} min${minutes === 1 ? "" : "s"} ago`;
      const hours = Math.floor(minutes / 60);
      if (hours < 24) return `${hours} hr${hours === 1 ? "" : "s"} ago`;
      const days = Math.floor(hours / 24);
      if (days === 1) return "Yesterday";
      if (days < 7) return `${days} days ago`;
      return new Date(Number(epochSeconds) * 1000).toLocaleDateString();
    }
    function countdown(epochSeconds) {
      const remaining = Math.max(0, Number(epochSeconds) - Math.floor(Date.now() / 1000));
      if (!remaining) return "Due now";
      const minutes = Math.ceil(remaining / 60);
      const days = Math.floor(minutes / 1440);
      const hours = Math.floor((minutes % 1440) / 60);
      const rest = minutes % 60;
      return `in ${days ? `${days}d ${hours}h` : hours ? `${hours}h ${rest}m` : `${rest}m`}`;
    }
    function platformLabel(job) {
      if (job.platform === "facebook") return { name: "Facebook", icon: "f", destination: job.facebook_page_name || "Facebook Page" };
      if (job.platform === "instagram") return { name: "Instagram", icon: "◎", destination: job.instagram_username ? `@${job.instagram_username}` : "Instagram account" };
      const channel = (window._channels || []).find((item) => item.id === job.channel_id);
      return { name: "YouTube", icon: "▶", destination: channel?.name || "YouTube channel" };
    }
    function toast(message, type = "success") {
      const node = $("appToast");
      if (!node) return;
      node.textContent = message;
      node.classList.toggle("error", type === "error");
      node.hidden = false;
      clearTimeout(window._dashboardToastTimer);
      window._dashboardToastTimer = setTimeout(() => { node.hidden = true; }, 4000);
    }
    window.toast = toast;

    function renderStats(list) {
      const counts = {
        pending: list.filter((job) => job.status === "pending").length,
        progress: list.filter((job) => ["processing", "uploading"].includes(job.status)).length,
        done: list.filter((job) => job.status === "done").length,
        failed: list.filter((job) => ["failed", "exhausted"].includes(job.status)).length,
        rotation: list.filter((job) => job.source === "rotation" && ["pending", "processing", "uploading"].includes(job.status)).length,
      };
      const qc = $("queueCount");
      if (qc) qc.textContent = counts.rotation || "";
      const cards = [
        { label: "Scheduled", value: counts.pending, hint: "Waiting to publish", href: "#queue", filter: "pending", icon: '<path d="M7 3v3m10-3v3M4 9h16M5 5h14a1 1 0 0 1 1 1v13H4V6a1 1 0 0 1 1-1Z"/>' },
        { label: "In progress", value: counts.progress, hint: "Uploading now", href: "#queue", filter: "in_progress", icon: '<path d="M12 3a9 9 0 1 0 9 9M12 7v5l3 2M19 3v5h-5"/>' },
        { label: "Published", value: counts.done, hint: "Successfully published", href: "#history", filter: "done", icon: '<path d="m5 12 4 4L19 6"/>' },
        { label: "Failed", value: counts.failed, hint: "Need review", href: "#history", filter: "failed", icon: '<path d="M12 8v5m0 4h.01M4 20h16L12 4 4 20Z"/>' },
        { label: "Rotation", value: counts.rotation, hint: "Active rotation uploads", href: "#rotation", icon: '<path d="M20 7v5h-5M4 17v-5h5M5.6 9A7 7 0 0 1 18 6l2 2M4 16l2 2a7 7 0 0 0 12.4-3"/>' },
      ];
      $("dashboardStats").innerHTML = cards.map((card) => `
        <a class="dashboard-stat" href="${card.href}" ${card.filter ? `data-dashboard-filter="${card.filter}"` : ""} aria-label="${card.label}: ${card.value}. ${card.hint}${card.value === 0 ? ". Schedule a video." : ""}">
          <span class="dashboard-stat-head"><span class="dashboard-stat-label">${card.label}</span><span class="dashboard-stat-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${card.icon}</svg></span></span>
          <span><span class="dashboard-stat-value">${card.value}</span>${card.value === 0 ? '<span class="dashboard-stat-cta">＋ Schedule</span>' : ""}<span class="dashboard-stat-hint">${card.hint}</span></span>
        </a>`).join("");
      return counts;
    }
    function renderAlertBanner(failedJobs) {
      const alert = $("dashboardAlert");
      alert.hidden = !failedJobs.length;
      if (failedJobs.length) alert.innerHTML = `<div class="dashboard-alert-copy"><span class="dashboard-alert-icon" aria-hidden="true">!</span><div><strong>${failedJobs.length} upload${failedJobs.length === 1 ? "" : "s"} need attention</strong><p>Review the failed uploads and retry when ready.</p></div></div><a href="#dashboardAttention" onclick="document.getElementById('dashboardAttention').scrollIntoView({behavior:'smooth'});return false;">Review ↓</a>`;
    }
    function dashboardThumb(job, compact = false) {
      const label = compact ? "Video thumbnail" : `Preview ${cleanTitle(job)}`;
      return job.filename
        ? `<span class="${compact ? "dashboard-video-thumb" : "dashboard-thumb"}"><video muted playsinline preload="metadata" src="${API}/media/${encodeURIComponent(job.filename)}" aria-label="${escape(label)}"></video></span>`
        : `<span class="${compact ? "dashboard-video-thumb" : "dashboard-thumb"}" aria-hidden="true">▶</span>`;
    }
    function renderUpNext(list) {
      const upcoming = list.filter((job) => job.status === "pending" && job.scheduled_at).sort((a, b) => a.scheduled_at - b.scheduled_at);
      const host = $("dashboardNext");
      if (!upcoming.length) {
        host.innerHTML = '<div class="dashboard-empty"><strong>Nothing scheduled</strong><span>Your queue is clear for now.</span><a class="btn-primary" href="#compose">＋ Schedule video</a></div>';
        return;
      }
      const job = upcoming[0];
      const destination = platformLabel(job);
      const absolute = new Date(job.scheduled_at * 1000);
      host.innerHTML = `<div class="dashboard-next-feature">
        ${dashboardThumb(job)}
        <div><div class="dashboard-title" title="${escape(job.title)}">${escape(cleanTitle(job))}</div><div class="dashboard-sub">${escape(destination.icon)} ${escape(destination.name)} · ${escape(destination.destination)} · ${escape(absolute.toLocaleString())}</div><div class="dashboard-countdown" data-dashboard-countdown="${job.scheduled_at}">${countdown(job.scheduled_at)}</div></div>
        <div class="dashboard-actions"><button type="button" class="btn-ghost" onclick="openEdit('${escape(job.id)}')">Edit</button><button type="button" class="btn-ghost" onclick="cancelJob('${escape(job.id)}',this)">Cancel</button></div>
      </div>${upcoming.length > 1 ? `<ul class="dashboard-upcoming">${upcoming.slice(1, 4).map((item) => `<li><span class="dashboard-title" title="${escape(item.title)}">${escape(cleanTitle(item))}</span><time title="${escape(new Date(item.scheduled_at * 1000).toLocaleString())}">${escape(new Date(item.scheduled_at * 1000).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }))}</time></li>`).join("")}</ul>` : ""}`;
    }
    function renderFailed(failedJobs) {
      const panel = $("dashboardAttention");
      panel.hidden = !failedJobs.length;
      $("dashboardAttentionCount").innerHTML = `<span class="dot"></span>${failedJobs.length} failed`;
      $("dashboardColumns").classList.toggle("no-attention", !failedJobs.length);
      if (!failedJobs.length) { $("dashboardFailed").innerHTML = ""; return; }
      $("dashboardFailed").innerHTML = `<div class="dashboard-fail-list">${failedJobs.map((job) => `<div class="dashboard-fail-item">
        <div class="dashboard-fail-top"><strong class="dashboard-title" title="${escape(job.title)}">${escape(cleanTitle(job))}</strong><span class="pill ${statusPillClass(job.status)}"><span class="dot"></span>${statusLabel(job.status)}</span></div>
        <p class="dashboard-fail-error" title="${escape(job.last_error || "Upload failed")}">${escape((job.last_error || "Upload failed").slice(0, 120))}${(job.last_error || "").length > 120 ? "…" : ""}</p>
        <div class="dashboard-fail-meta">${escape(platformLabel(job).name)}${job.retry_count ? ` · ${Number(job.retry_count)} attempt${Number(job.retry_count) === 1 ? "" : "s"}` : ""} · ${escape(relTime(job.updated_at || job.created_at))}</div>
        <div class="dashboard-actions"><button type="button" class="btn-primary" onclick="retryJob('${escape(job.id)}')">Retry</button><button type="button" class="btn-ghost" onclick="openEdit('${escape(job.id)}')">Edit</button><button type="button" class="btn-ghost" onclick="dismissJob('${escape(job.id)}',this)">Dismiss</button></div>
      </div>`).join("")}</div>`;
    }
    function localDateKey(date) {
      return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    }
    function jobActivityDay(job) {
      const value = job.status === "done" ? (job.updated_at || job.scheduled_at) : job.scheduled_at;
      return value ? localDateKey(new Date(value * 1000)) : "";
    }
    function renderWeekStrip(list) {
      const host = $("dashboardWeek");
      const today = new Date(); today.setHours(0, 0, 0, 0);
      const days = Array.from({ length: 7 }, (_, index) => {
        const day = new Date(today); day.setDate(today.getDate() + index);
        const key = localDateKey(day);
        const count = list.filter((job) => job.status !== "deleted" && jobActivityDay(job) === key).length;
        const label = day.toLocaleDateString([], { weekday: "short" });
        const date = day.toLocaleDateString([], { month: "short", day: "numeric" });
        return `<button type="button" class="dashboard-day${index === 0 ? " today" : ""}" onclick="filterQueueByDate('${key}')" aria-label="${escape(day.toLocaleDateString([], { dateStyle: "full" }))}: ${count} upload${count === 1 ? "" : "s"}"><span class="dashboard-day-name">${escape(label)}${index === 0 ? " · Today" : ""}</span><strong class="dashboard-day-date">${escape(date)}</strong><span class="dashboard-day-count">${count ? `<i class="dashboard-day-dot" aria-hidden="true"></i>${count} item${count === 1 ? "" : "s"}` : "No posts"}</span></button>`;
      });
      host.innerHTML = days.join("");
      const end = new Date(today); end.setDate(today.getDate() + 6);
      $("dashboardWeekRange").textContent = `${today.toLocaleDateString([], { month: "short", day: "numeric" })} – ${end.toLocaleDateString([], { month: "short", day: "numeric" })}`;
    }
    function renderQuickStats(list) {
      const now = Math.floor(Date.now() / 1000);
      const done = list.filter((job) => job.status === "done");
      const failed = list.filter((job) => ["failed", "exhausted"].includes(job.status));
      const published7 = done.filter((job) => Number(job.updated_at || 0) >= now - 7 * 86400).length;
      const denominator = done.length + failed.length;
      const rate = denominator ? Math.round(done.length / denominator * 100) : null;
      const occupied = new Set(list.filter((job) => job.status !== "deleted").map(jobActivityDay).filter(Boolean));
      const today = new Date(); today.setHours(0, 0, 0, 0);
      let nextFree = "No free day";
      for (let index = 0; index < 7; index++) { const day = new Date(today); day.setDate(today.getDate() + index); if (!occupied.has(localDateKey(day))) { nextFree = day.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" }); break; } }
      const activeChannel = (window._channels || []).find((channel) => channel.active);
      const stats = [
        ["Published · last 7 days", String(published7)],
        ["Success rate", rate == null ? "—" : `${rate}%`],
        ["Next free slot", nextFree],
        ["Connected channel", activeChannel ? `${activeChannel.name}` : "No channels"],
      ];
      $("dashboardQuickStats").innerHTML = stats.map(([label, value], index) => `<div class="dashboard-quick-stat"><span>${label}</span><strong>${index === 3 && activeChannel ? '<i class="dashboard-channel-dot" aria-hidden="true"></i>' : ""}${escape(value)}</strong></div>`).join("");
    }
    let dashboardPlatformFilter = "all";
    function renderRecent(list) {
      const filters = ["all", "youtube", "facebook", "instagram"];
      $("dashboardPlatformFilters").innerHTML = filters.map((platform) => `<button type="button" class="dashboard-filter-chip" aria-pressed="${dashboardPlatformFilter === platform}" data-platform-filter="${platform}">${platform === "all" ? "All" : platform[0].toUpperCase() + platform.slice(1)}</button>`).join("");
      const recent = list.filter((job) => job.status !== "deleted")
        .filter((job) => dashboardPlatformFilter === "all" || (job.platform || "youtube") === dashboardPlatformFilter)
        .sort((a, b) => Number(b.updated_at || b.created_at || 0) - Number(a.updated_at || a.created_at || 0)).slice(0, 8);
      if (!recent.length) {
        $("recentActivity").innerHTML = `<div class="dashboard-empty"><strong>${dashboardPlatformFilter === "all" ? "No recent activity yet" : `No ${escape(dashboardPlatformFilter)} activity yet`}</strong><span>Schedule your first video to see publishing activity here.</span><a class="btn-primary" href="#compose">＋ Schedule video</a></div>`;
        return;
      }
      const titleCounts = new Map();
      recent.forEach((job) => { const key = cleanTitle(job).toLowerCase(); titleCounts.set(key, (titleCounts.get(key) || 0) + 1); });
      const seenTitles = new Map();
      const rows = recent.map((job) => {
        const platform = platformLabel(job);
        const updatedSeconds = Number(job.updated_at || job.created_at || 0);
        const updated = updatedSeconds ? new Date(updatedSeconds * 1000) : null;
        const key = cleanTitle(job).toLowerCase();
        const duplicateIndex = (seenTitles.get(key) || 0) + 1; seenTitles.set(key, duplicateIndex);
        const duplicate = titleCounts.get(key) > 1 ? `<span class="dashboard-duplicate">#${duplicateIndex}</span>` : "";
        const scheduled = job.scheduled_at ? new Date(job.scheduled_at * 1000).toLocaleString([], { dateStyle: "short", timeStyle: "short" }) : "";
        const title = job.published_url && job.status === "done"
          ? `<a class="dashboard-video-title" href="${escape(job.published_url)}" target="_blank" rel="noopener noreferrer" title="${escape(job.title)}">${escape(cleanTitle(job))}</a>`
          : `<span class="dashboard-video-title" title="${escape(job.title)}">${escape(cleanTitle(job))}</span>`;
        const actions = `<details class="dashboard-menu"><summary aria-label="Actions for ${escape(cleanTitle(job))}">⋯</summary><div class="dashboard-menu-items">${job.published_url ? `<a href="${escape(job.published_url)}" target="_blank" rel="noopener noreferrer">View on ${escape(platform.name)}</a>` : ""}${job.status === "pending" ? `<button type="button" onclick="openEdit('${escape(job.id)}')">Edit</button><button type="button" onclick="cancelJob('${escape(job.id)}',this)">Cancel</button>` : ""}${["failed", "exhausted"].includes(job.status) ? `<button type="button" onclick="retryJob('${escape(job.id)}')">Retry</button>` : ""}<button type="button" ${job.published_url ? `onclick="copyPublishedLink('${escape(job.published_url)}')"` : "disabled title=\"No published link available\""}>Copy link</button></div></details>`;
        return `<tr><td><div class="dashboard-video-cell">${dashboardThumb(job, true)}<div class="dashboard-video-title-wrap">${title}${duplicate}${scheduled ? `<small class="dashboard-video-meta">Scheduled ${escape(scheduled)}</small>` : ""}</div></div></td><td><span class="dashboard-platform"><span aria-hidden="true">${escape(platform.icon)}</span> ${escape(platform.name)} · ${escape(platform.destination)}</span></td><td><span class="pill ${statusPillClass(job.status)}"><span class="dot"></span>${statusLabel(job.status)}</span></td><td title="${updated ? escape(updated.toLocaleString()) : ""}">${escape(relTime(updatedSeconds))}</td><td>${actions}</td></tr>`;
      });
      $("recentActivity").innerHTML = `<table class="dashboard-table"><thead><tr><th>Video</th><th>Destination</th><th>Status</th><th>Updated</th><th><span class="sr-only">Actions</span></th></tr></thead><tbody>${rows.join("")}</tbody></table>`;
    }
    function renderDashboard(list) {
      const failedJobs = list.filter((job) => ["failed", "exhausted"].includes(job.status)).sort((a, b) => Number(b.updated_at || 0) - Number(a.updated_at || 0));
      renderStats(list);
      renderAlertBanner(failedJobs);
      renderUpNext(list);
      renderFailed(failedJobs);
      renderWeekStrip(list);
      renderQuickStats(list);
      renderRecent(list);
    }
    function updateDashboardCountdowns() {
      document.querySelectorAll("[data-dashboard-countdown]").forEach((node) => { node.textContent = countdown(node.dataset.dashboardCountdown); });
    }
    function filterQueueByDate(date) {
      $("queueStatus").value = "all";
      $("queueSearch").value = "";
      $("queueDate").value = date;
      location.hash = "#queue";
      renderQueue(window._jobs || []);
    }
    window.filterQueueByDate = filterQueueByDate;
    $("dashboardStats")?.addEventListener("click", (event) => {
      const card = event.target.closest("[data-dashboard-filter]");
      if (!card) return;
      const filter = card.dataset.dashboardFilter;
      if (card.getAttribute("href") === "#history") {
        $("historyStatus").value = filter;
        $("historySearch").value = "";
        renderHistory(window._jobs || []);
      } else if (card.getAttribute("href") === "#queue") {
        $("queueStatus").value = filter;
        $("queueSearch").value = "";
        $("queueDate").value = "";
        renderQueue(window._jobs || []);
      }
    });
    $("dashboardPlatformFilters")?.addEventListener("click", (event) => {
      const button = event.target.closest("[data-platform-filter]");
      if (!button) return;
      dashboardPlatformFilter = button.dataset.platformFilter;
      renderRecent(window._jobs || []);
    });

    function renderJobTable(list, showHistory = false) {
      if (!list.length) return `<div class="empty"><h3>${showHistory ? "No matching upload history." : "Your queue is clear."}</h3><p>${showHistory ? "Change the filters or publish a video to see activity here." : "Schedule a video and it will appear here."}</p>${showHistory ? "" : '<a class="inline-link" href="#compose">＋ Schedule video</a>'}</div>`;
      const rows = list.map((job) => {
        const timestamp = job.scheduled_at ? new Date(job.scheduled_at * 1000).toLocaleString() : "—";
        const platform = platformLabel(job);
        const actions = `<div class="queue-row-actions">${job.published_url ? `<a href="${escape(job.published_url)}" target="_blank" rel="noopener noreferrer">View on ${escape(platform.name)}</a>` : ""}${job.status === "pending" ? `<button type="button" class="btn-ghost" onclick="openEdit('${escape(job.id)}')">Edit</button><button type="button" class="btn-ghost" onclick="cancelJob('${escape(job.id)}',this)">Cancel</button>` : ""}${["failed", "exhausted"].includes(job.status) ? `<button type="button" class="btn-ghost" onclick="retryJob('${escape(job.id)}')">Retry</button>` : ""}${!job.published_url && !["pending", "failed", "exhausted"].includes(job.status) ? "—" : ""}</div>`;
        return `<tr><td>${escape(job.title)}${job.source === "rotation" ? '<span class="tag rotation">rotation</span>' : ""}</td><td><span class="pill ${statusPillClass(job.status)}"><span class="dot"></span>${statusLabel(job.status)}</span></td><td class="muted">${escape(timestamp)}</td><td class="muted" title="${escape(job.last_error || "")}">${escape((job.last_error || "").slice(0, 120)) || "—"}</td><td>${actions}</td></tr>`;
      }).join("");
      return `<div class="table-wrap"><table><thead><tr><th>Video</th><th>Status</th><th>Scheduled</th><th>${showHistory ? "Result" : "Last error"}</th><th>Action</th></tr></thead><tbody>${rows}</tbody></table></div>`;
    }

    function matchesLocalDate(epochSeconds, dateValue) {
      if (!dateValue) return true;
      return epochSeconds ? localDateKey(new Date(Number(epochSeconds) * 1000)) === dateValue : false;
    }
    function renderQueue(list) {
      const active = list.filter((job) => ["pending", "processing", "uploading"].includes(job.status));
      const status = $("queueStatus").value;
      const query = $("queueSearch").value;
      const date = $("queueDate").value;
      const filtered = active.filter((job) => {
        const statusMatch = status === "all" || (status === "in_progress" ? ["processing", "uploading"].includes(job.status) : job.status === status);
        return statusMatch && matchesLocalDate(job.scheduled_at, date) && jobMatchesSearch(job, query);
      }).sort((a, b) => Number(a.scheduled_at || 0) - Number(b.scheduled_at || 0));
      $("jobs").innerHTML = renderJobTable(filtered);
    }

    function renderHistory(list) {
      const status = $("historyStatus").value;
      const history = list.filter((job) => !job.history_hidden_at && ["done", "failed", "exhausted", "deleted"].includes(job.status));
      const filtered = history.filter((job) => {
        const statusMatch = status === "all" || (status === "failed" ? ["failed", "exhausted"].includes(job.status) : job.status === status);
        return statusMatch && jobMatchesSearch(job, $("historySearch").value);
      }).sort((a, b) => Number(b.updated_at || b.created_at || 0) - Number(a.updated_at || a.created_at || 0));
      $("historyJobs").innerHTML = renderJobTable(filtered, true);
      $("clearHistory").disabled = history.length === 0;
    }

    function renderAuditLog(list) {
      const status = $("auditStatus").value;
      const query = $("auditSearch").value.trim().toLowerCase();
      const records = list.filter((job) => {
        const statusMatch = status === "all"
          || (status === "failed" ? ["failed", "exhausted"].includes(job.status)
            : status === "uploading" ? ["processing", "uploading"].includes(job.status)
              : job.status === status);
        const destination = job.platform === "instagram" ? job.instagram_username
          : job.platform === "facebook" ? job.facebook_page_name : job.channel_name;
        const haystack = `${job.title || ""} ${job.filename || ""} ${job.platform || ""} ${job.format || ""} ${destination || ""} ${job.description || ""} ${job.last_error || ""}`.toLowerCase();
        return statusMatch && haystack.includes(query);
      }).sort((a, b) => Number(b.updated_at || b.created_at || 0) - Number(a.updated_at || a.created_at || 0));
      const time = (value) => value ? new Date(Number(value) * 1000).toLocaleString() : "—";
      const platformName = (job) => job.platform === "instagram" ? "Instagram Reel"
        : job.platform === "facebook" ? "Facebook video"
          : `YouTube ${job.format === "short" ? "Short" : "video"}`;
      const destinationName = (job) => job.platform === "instagram"
        ? (job.instagram_username ? `@${job.instagram_username}` : job.instagram_account_id || "Instagram account")
        : job.platform === "facebook"
          ? (job.facebook_page_name || job.facebook_page_id || "Facebook Page")
          : (job.channel_name || job.channel_id || "Auto-selected YouTube channel");
      $("auditLogRecords").innerHTML = records.length
        ? `<div class="table-wrap"><table class="audit-log-table"><thead><tr>
            <th>Video</th><th>Platform / destination</th><th>Status</th><th>Created</th><th>Scheduled</th><th>Published / updated</th><th>Details</th>
          </tr></thead><tbody>${records.map((job) => {
            const detailRows = [
              ["Record ID", job.id],
              ["File", job.filename],
              ["Format", job.format],
              ["Description / caption", job.description],
              ["Privacy", job.privacy],
              ["Retries", String(job.retry_count ?? 0)],
              ["Last error", job.last_error],
              ["History cleaned", time(job.history_hidden_at)],
            ].filter(([, value]) => value !== null && value !== undefined && value !== "");
            const details = detailRows.map(([label, value]) => `<div><strong>${escape(label)}:</strong> ${escape(value)}</div>`).join("");
            const publishLink = job.published_url
              ? `<a href="${escape(job.published_url)}" target="_blank" rel="noopener noreferrer">Open published video</a>`
              : "";
            return `<tr>
              <td><strong>${escape(job.title || job.filename || "Untitled video")}</strong></td>
              <td>${escape(platformName(job))}<span class="audit-log-destination">${escape(destinationName(job))}</span></td>
              <td><span class="pill ${statusPillClass(job.status)}"><span class="dot"></span>${statusLabel(job.status)}</span></td>
              <td class="muted">${time(job.created_at)}</td>
              <td class="muted">${time(job.scheduled_at)}</td>
              <td class="muted">${time(job.published_at || job.updated_at)}${publishLink ? `<br>${publishLink}` : ""}</td>
              <td><details class="audit-log-details"><summary>View</summary><div>${details}</div></details></td>
            </tr>`;
          }).join("")}</tbody></table></div>`
        : `<div class="empty"><h3>No matching upload records.</h3><p>Upload attempts will appear here and remain available after cleaning History.</p></div>`;
    }

    let taskViewerCursorStack = [null];
    let taskViewerPage = null;
    let taskViewerRefreshSeconds = 60;
    let taskViewerLastRefresh = 0;
    let taskWorkflowDefinitions = [];
    let editingTaskWorkflowId = null;
    let taskDetailActiveId = null;
    const taskPlatformName = (value) => ({ youtube: "YouTube", instagram: "Instagram", facebook: "Facebook" }[value] || value || "—");
    const taskStatusName = (value) => ({ pending: "Pending", queued: "Queued", waiting_approval: "Waiting approval", uploading: "Uploading", processing: "Processing", done: "Published", published: "Published", failed: "Failed", exhausted: "Needs attention", deferred: "Deferred", deleted: "Cancelled", cancelled: "Cancelled" }[value] || value || "—");
    const taskDate = (seconds) => seconds ? new Date(Number(seconds) * 1000).toLocaleString() : "—";
    function taskMessage(message, error = false) {
      const node = $("taskViewerMessage");
      node.textContent = message || "";
      node.classList.toggle("error", error);
    }
    async function loadTaskState({ populateConfig = false } = {}) {
      const response = await api(`${API}/orchestrator/state`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not load task viewer state");
      taskViewerRefreshSeconds = data.config?.selectionIntervalSeconds || 60;
      $("taskViewerMode").value = data.mode || "monitor";
      const modeLabel = { monitor: "Monitor only", assisted: "Assisted", automatic: "Automatic" }[data.mode] || "Monitor only";
      $("taskViewerState").innerHTML = `<span class="dot"></span>${escape(data.state === "paused" ? `${modeLabel} · Paused` : `${modeLabel} · Running`)}`;
      $("taskViewerPause").textContent = data.state === "paused" ? "Resume orchestrator" : "Pause orchestrator";
      $("taskViewerLastCycle").textContent = taskDate(data.lastCycleAt);
      $("taskViewerModeExplanation").textContent = `${modeLabel} mode`;
      $("taskViewerModeDescription").textContent = data.mode === "automatic"
        ? "The selector chooses eligible jobs and hands scheduled work to the existing upload worker. The worker validates, claims, and publishes."
        : data.mode === "assisted"
          ? "The selector prepares tasks and holds them for operator approval. Approved jobs are published by the existing worker at their scheduled time."
          : "Shows task recommendations without the orchestrator selecting jobs for execution. The existing worker still publishes scheduled uploads.";
      const summary = data.summary || {};
      $("taskViewerStats").innerHTML = [["Pending", summary.pending], ["Uploading", summary.uploading], ["Waiting approval", summary.waiting_approval], ["Failed", summary.failed], ["Needs attention", summary.exhausted]]
        .map(([label, value]) => `<div class="task-viewer-stat"><span>${label}</span><strong>${Number(value || 0).toLocaleString()}</strong></div>`).join("");
      if (populateConfig) {
        const cfg = data.config || {};
        taskViewerRefreshSeconds = cfg.selectionIntervalSeconds || 60;
        $("taskConfigMaxTasks").value = cfg.maxTasksPerCycle || 5;
        $("taskConfigInterval").value = cfg.selectionIntervalSeconds || 60;
        $("taskConfigQuotaMargin").value = Math.round((cfg.quotaSafetyMargin ?? 0.1) * 100);
        $("taskConfigFairness").checked = cfg.fairness !== false;
        const weights = cfg.weights || {};
        $("taskWeightDeadline").value = weights.deadline ?? 30;
        $("taskWeightQuota").value = weights.quotaFit ?? 10;
        $("taskWeightHealth").value = weights.channelHealth ?? 15;
        $("taskWeightRetry").value = weights.retryPenalty ?? 5;
        $("taskWeightBase").value = weights.basePriority ?? 1;
        $("taskWeightQuotaRisk").value = weights.quotaRisk ?? 15;
        $("taskWeightCampaign").value = weights.campaignContinuity ?? 5;
        $("taskPlatformOrder").value = (cfg.platformOrder || ["youtube", "instagram", "facebook"]).join(", ");
      const destinations = [
          ...(window._channels || []).filter((item) => item.active).map((item) => ({ id: item.id, type: "youtube", name: item.name })),
          ...(window._instagramAccounts || []).filter((item) => item.active).map((item) => ({ id: item.id, type: "instagram", name: `@${item.username}` })),
          ...(window._facebookPages || []).filter((item) => item.active).map((item) => ({ id: item.id, type: "facebook", name: item.name })),
        ];
        const channelSelect = $("taskChannelFilter");
        const oldChannel = channelSelect.value;
        const options = '<option value="">All channels</option>' + destinations.map((item) => `<option value="${escape(item.id)}">${escape(taskPlatformName(item.type))} · ${escape(item.name)}</option>`).join("");
        [channelSelect, $("taskActionChannelFilter")].forEach((select) => {
          if (!select) return;
          const previous = select.value;
          select.innerHTML = options;
          if (destinations.some((item) => item.id === previous)) select.value = previous;
        });
      }
      return data;
    }
    function renderTaskViewerTasks(data) {
      const target = $("taskViewerTable");
      const tasks = data.tasks || [];
      if (!tasks.length) {
        target.innerHTML = `<div class="empty"><h3>No matching tasks</h3><p>Try widening the filters or check the upload queue.</p></div>`;
      } else {
        target.innerHTML = `<table class="task-table"><thead><tr><th>Select</th><th>Task</th><th>Destination</th><th>Status</th><th>Scheduled</th><th>Priority / risk</th><th>Quota</th><th>Suggested window</th><th>Workflow / campaign</th><th>Latest action</th><th>Operator</th></tr></thead><tbody>${tasks.map((task) => {
          const riskClass = task.riskScore >= 65 ? "high" : task.riskScore >= 35 ? "medium" : "";
          const quota = task.estimatedQuotaCost == null ? "Not metered" : `${Number(task.estimatedQuotaCost).toLocaleString()} estimated · ${Number(task.remainingQuota || 0).toLocaleString()} left`;
          const latest = task.latestAction ? `${task.latestAction.type}: ${task.latestAction.reason}` : "—";
          const workflow = [task.campaignId ? `Campaign ${task.campaignId}` : "", task.workflowStep == null ? "" : `Step ${task.workflowStep + 1}`].filter(Boolean).join(" · ") || "—";
          const reprioritize = ["pending", "waiting_approval", "failed", "exhausted"].includes(task.status)
            ? `<form class="task-priority-form" data-task-priority="${escape(task.id)}"><input class="field" type="number" min="0" max="100" value="${Number(task.priority)}" aria-label="Base priority for ${escape(task.title)}" style="width:4.4rem;padding:.3rem" /><button type="submit" class="btn-ghost" title="Save priority">Save</button></form>` : "—";
          const pending = ["pending", "waiting_approval"].includes(task.status);
          const waiting = task.approvalStatus === "waiting";
          const actions = `<div class="task-row-actions"><button type="button" class="btn-ghost" data-task-detail="${escape(task.id)}">Details</button>${waiting ? `<button type="button" class="btn-primary" data-task-approve="${escape(task.id)}">Approve</button><button type="button" class="btn-ghost" data-task-reject="${escape(task.id)}">Reject</button>` : ""}${pending ? `<button type="button" class="btn-ghost" data-task-defer="${escape(task.id)}">Defer</button><button type="button" class="btn-ghost" data-task-force="${escape(task.id)}">Force</button><button type="button" class="btn-ghost" data-task-skip="${escape(task.id)}">Cancel</button>` : ""}</div>`;
          return `<tr class="${waiting ? "task-approval-row" : ""}"><td><input type="checkbox" class="task-row-select" value="${escape(task.id)}" aria-label="Select ${escape(task.title)}" /></td><td><strong>${escape(task.title)}</strong><div class="muted">${escape(task.filename)} · ${task.fileExists ? "file ready" : "file missing"}</div><div class="muted">${escape(task.description || "")}</div></td>
            <td>${escape(taskPlatformName(task.platform))}<div class="muted">${escape(task.channelName)}</div>${task.destinationActive ? "" : '<span class="pill error"><span class="dot"></span>Inactive</span>'}</td>
            <td>${escape(taskStatusName(task.status))}${task.lastError ? `<div class="muted">${escape(task.lastError)}</div>` : ""}</td>
            <td>${escape(taskDate(task.scheduledAt))}</td><td><strong>${Number(task.priorityScore)}</strong> score<br><span class="task-risk ${riskClass}">${Number(task.riskScore)} risk</span><div class="muted">Base ${Number(task.priority)}</div></td>
            <td>${escape(quota)}${task.quotaResetAt ? `<div class="muted">Reset ${escape(taskDate(task.quotaResetAt))}</div>` : ""}</td>
            <td>${escape(task.suggestedWindow)}${task.riskFactors?.length ? `<div class="muted">${escape(task.riskFactors.join(" · "))}</div>` : ""}</td>
            <td>${escape(workflow)}</td><td>${escape(latest)}</td><td>${reprioritize}${actions}</td></tr>`;
        }).join("")}</tbody></table>`;
      }
      const pageIndex = taskViewerCursorStack.length;
      $("taskViewerPageStatus").textContent = `${tasks.length} task${tasks.length === 1 ? "" : "s"} on page ${pageIndex}${data.nextCursor ? " · more available" : ""}`;
      $("taskViewerPrev").disabled = taskViewerCursorStack.length <= 1;
      $("taskViewerNext").disabled = !data.nextCursor;
      taskViewerPage = data;
      $("taskSelectAll").checked = false;
    }
    async function loadTaskPage({ reset = false } = {}) {
      if (reset) taskViewerCursorStack = [null];
      const params = new URLSearchParams({ limit: "25", sort: $("taskSort").value });
      const mapping = { search: "taskSearch", status: "taskStatusFilter", platform: "taskPlatformFilter", channelId: "taskChannelFilter", from: "taskDateFrom", to: "taskDateTo", priorityMin: "taskPriorityMin", priorityMax: "taskPriorityMax", campaignId: "taskCampaignFilter" };
      for (const [key, id] of Object.entries(mapping)) {
        const value = $(id).value;
        if (value && value !== "all") params.set(key, value);
      }
      const cursor = taskViewerCursorStack.at(-1);
      if (cursor) params.set("cursor", cursor);
      const response = await api(`${API}/orchestrator/tasks?${params}`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not load task list");
      renderTaskViewerTasks(data);
    }
    async function loadTaskActions() {
      const params = new URLSearchParams({ limit: "30" });
      const actionFilters = { platform: "taskActionPlatformFilter", channelId: "taskActionChannelFilter", from: "taskActionDateFrom", to: "taskActionDateTo", actionType: "taskActionTypeFilter" };
      for (const [key, id] of Object.entries(actionFilters)) {
        const value = $(id)?.value || "";
        if (value && value !== "all") params.set(key, value);
      }
      const response = await api(`${API}/orchestrator/actions?${params}`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not load action history");
      const host = $("taskViewerActions");
      host.innerHTML = data.items?.length ? data.items.map((item) => `<div class="task-action-row"><span>${escape(taskDate(item.createdAt))}</span><strong>${escape(item.actionType)} <small>${escape(item.result || "")}</small></strong><span>${escape(item.reason)}${item.jobId ? `<div class="muted">Task ${escape(item.jobId)}</div>` : ""}</span><span>${escape(item.actor || "orchestrator")}${item.details?.priorityScore != null ? ` · Score ${item.details.priorityScore}` : ""}</span></div>`).join("") : '<p class="muted">No orchestrator actions recorded yet.</p>';
    }
    async function loadTaskMetrics() {
      const [metricsResponse, channelsResponse] = await Promise.all([
        api(`${API}/orchestrator/metrics`), api(`${API}/orchestrator/channels`),
      ]);
      const [metrics, channels] = await Promise.all([metricsResponse.json(), channelsResponse.json()]);
      if (!metricsResponse.ok) throw new Error(metrics.error || "Could not load orchestrator metrics");
      if (!channelsResponse.ok) throw new Error(channels.error || "Could not load destination status");
      $("taskMetricsSummary").innerHTML = [["Cycles", metrics.cycles], ["Selected", metrics.selected], ["Executed", metrics.executed], ["Deferred", metrics.deferred], ["Avg. cycle", `${Number(metrics.averageSelectionDurationMs || 0)} ms`]]
        .map(([label, value]) => `<div class="task-viewer-stat"><span>${escape(label)}</span><strong>${Number.isFinite(Number(value)) ? Number(value).toLocaleString() : escape(value)}</strong></div>`).join("");
      const quotaById = new Map((metrics.quota || []).map((item) => [item.channelId, item]));
      $("taskQuotaChannels").innerHTML = channels.length ? channels.map((channel) => {
        const quota = quotaById.get(channel.id);
        const used = quota ? Math.min(100, Math.round(quota.used * 100 / Math.max(1, quota.limit))) : null;
        const status = channel.paused ? "Paused" : channel.active ? "Active" : "Disconnected";
        return `<div class="task-quota-row"><strong>${escape(taskPlatformName(channel.platform))} · ${escape(channel.name)}</strong><span>${escape(status)}</span>${quota ? `<div class="task-quota-meter"><i style="width:${used}%"></i></div><span>${Number(quota.remaining).toLocaleString()} upload units remain · reset ${escape(taskDate(quota.resetsAt))}</span>` : `<span>Platform quota usage is not available through this connector.</span>`}<button type="button" class="btn-ghost" data-channel-control="${channel.paused ? "resume" : "pause"}" data-channel-platform="${escape(channel.platform)}" data-channel-id="${escape(channel.id)}">${channel.paused ? "Resume channel" : "Pause channel"}</button></div>`;
      }).join("") : '<p class="muted">No connected destinations.</p>';
    }
    async function loadTaskWorkflows() {
      const response = await api(`${API}/orchestrator/workflows`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not load workflows");
      taskWorkflowDefinitions = data;
      $("taskWorkflowList").innerHTML = data.length ? data.map((workflow) => `<div class="task-workflow-item"><span><strong>${escape(workflow.name)}</strong> · ${workflow.definition.length} steps · ${workflow.active ? "Active" : "Inactive"}</span><span><button type="button" class="btn-ghost" data-workflow-edit="${escape(workflow.id)}">Edit</button> <button type="button" class="btn-ghost" data-workflow-delete="${escape(workflow.id)}">Delete</button></span></div>`).join("") : '<p class="muted">No workflows defined.</p>';
      const selector = $("taskDetailWorkflow");
      if (selector && taskDetailActiveId) {
        const current = selector.value;
        selector.innerHTML = '<option value="">No workflow</option>' + data.filter((workflow) => workflow.active).map((workflow) => `<option value="${escape(workflow.id)}">${escape(workflow.name)}</option>`).join("");
        if (data.some((workflow) => workflow.id === current && workflow.active)) selector.value = current;
      }
    }
    async function loadTaskViewer({ reset = false, populateConfig = false, clearMessage = false } = {}) {
      try {
        await Promise.all([loadTaskState({ populateConfig }), loadTaskPage({ reset }), loadTaskActions(), loadTaskMetrics(), loadTaskWorkflows()]);
        taskViewerLastRefresh = Date.now();
        if (clearMessage) taskMessage("");
      } catch (error) { taskMessage(error.message, true); }
    }
    $("taskViewerRefresh")?.addEventListener("click", () => loadTaskViewer({ reset: true, populateConfig: true, clearMessage: true }));
    $("taskViewerActionsRefresh")?.addEventListener("click", () => loadTaskActions().catch((error) => taskMessage(error.message, true)));
    $("taskMetricsRefresh")?.addEventListener("click", () => loadTaskMetrics().catch((error) => taskMessage(error.message, true)));
    $("taskWorkflowSave")?.addEventListener("click", async () => {
      try {
        const name = $("taskWorkflowName").value.trim();
        const definition = JSON.parse($("taskWorkflowDefinition").value);
        const editing = editingTaskWorkflowId;
        const response = await api(`${API}/orchestrator/workflows${editing ? `/${encodeURIComponent(editing)}` : ""}`, {
          method: editing ? "PATCH" : "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name, definition }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Could not save workflow");
        editingTaskWorkflowId = null; $("taskWorkflowName").value = ""; $("taskWorkflowDefinition").value = '[{"action":"upload"}]'; $("taskWorkflowSave").textContent = "Save workflow";
        taskMessage("Workflow definition saved."); await loadTaskWorkflows();
      } catch (error) { taskMessage(error.message, true); }
    });
    $("taskWorkflowList")?.addEventListener("click", async (event) => {
      const edit = event.target.closest("[data-workflow-edit]");
      const remove = event.target.closest("[data-workflow-delete]");
      if (edit) {
        const workflow = taskWorkflowDefinitions.find((item) => item.id === edit.dataset.workflowEdit);
        if (!workflow) return;
        editingTaskWorkflowId = workflow.id; $("taskWorkflowName").value = workflow.name;
        $("taskWorkflowDefinition").value = JSON.stringify(workflow.definition, null, 2); $("taskWorkflowSave").textContent = "Update workflow";
      } else if (remove) {
        const confirmed = await confirmAction("Delete this workflow definition? Tasks already assigned keep their recorded workflow ID.", {
          title: "Delete workflow definition",
          confirmLabel: "Delete",
          danger: true,
        });
        if (!confirmed) return;
        try {
          const response = await api(`${API}/orchestrator/workflows/${encodeURIComponent(remove.dataset.workflowDelete)}`, { method: "DELETE" });
          const result = await response.json(); if (!response.ok) throw new Error(result.error || "Could not delete workflow");
          taskMessage("Workflow deleted."); await loadTaskWorkflows();
        } catch (error) { taskMessage(error.message, true); }
      }
    });
    $("taskDetailAssignWorkflow")?.addEventListener("click", async () => {
      if (!taskDetailActiveId) return;
      try {
        const response = await api(`${API}/orchestrator/tasks/${encodeURIComponent(taskDetailActiveId)}/workflow`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ workflowId: $("taskDetailWorkflow").value }) });
        const result = await response.json(); if (!response.ok) throw new Error(result.error || "Could not assign workflow");
        taskMessage("Workflow assigned and recorded."); await loadTaskViewer(); await openTaskDetails(taskDetailActiveId);
      } catch (error) { taskMessage(error.message, true); }
    });
    $("taskQuotaChannels")?.addEventListener("click", async (event) => {
      const button = event.target.closest("[data-channel-control]");
      if (!button) return;
      const action = button.dataset.channelControl;
      if (action === "pause" && !(await confirmAction("Pause this destination? Its pending jobs will remain queued.", {
        title: "Pause destination",
        confirmLabel: "Pause",
      }))) return;
      try {
        const response = await api(`${API}/orchestrator/channels/${encodeURIComponent(button.dataset.channelPlatform)}/${encodeURIComponent(button.dataset.channelId)}/${action}`, { method: "POST" });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "Could not change destination state");
        taskMessage(`Destination ${action}d.`); await loadTaskMetrics();
      } catch (error) { taskMessage(error.message, true); }
    });
    ["taskActionPlatformFilter", "taskActionChannelFilter", "taskActionDateFrom", "taskActionDateTo", "taskActionTypeFilter"].forEach((id) => $(id)?.addEventListener("change", () => loadTaskActions().catch((error) => taskMessage(error.message, true))));
    $("taskViewerPause")?.addEventListener("click", async () => {
      const paused = $("taskViewerState").textContent.includes("Paused");
      try {
        const response = await api(`${API}/orchestrator/${paused ? "resume" : "pause"}`, { method: "POST" });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "Could not change task viewer state");
        taskMessage(body.message || "State updated.");
        await loadTaskViewer();
      } catch (error) { taskMessage(error.message, true); }
    });
    $("taskViewerMode")?.addEventListener("change", async (event) => {
      const requestedMode = event.target.value;
      if (requestedMode === "automatic" && !(await confirmAction("Enable Automatic mode? The existing worker may publish eligible scheduled uploads without further approval.", {
        title: "Enable Automatic mode",
        confirmLabel: "Enable",
      }))) {
        await loadTaskState(); return;
      }
      try {
        const response = await api(`${API}/orchestrator/config`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode: requestedMode, confirmAutomatic: requestedMode === "automatic" }) });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "Could not change operating mode");
        taskMessage(`Orchestrator mode changed to ${requestedMode}.`);
        await loadTaskViewer({ reset: true, populateConfig: true });
      } catch (error) { taskMessage(error.message, true); await loadTaskState(); }
    });
    $("taskViewerCycle")?.addEventListener("click", async () => {
      const button = $("taskViewerCycle"); button.disabled = true; button.textContent = "Calculating…";
      try {
        const response = await api(`${API}/orchestrator/cycle`, { method: "POST" });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "Selection preview failed");
        const titles = (body.selected || []).map((task) => task.title).slice(0, 3).join(", ");
        const modeMessage = body.mode === "automatic" ? "Selected tasks are available to the existing upload worker."
          : body.mode === "assisted" ? "Selected tasks are waiting for operator approval."
            : "Monitor preview only; no task was selected for execution.";
        taskMessage(`${body.selected?.length || 0} selected from ${body.considered} tasks; ${body.deferred} deferred. ${modeMessage}${titles ? ` First: ${titles}` : ""}`);
        await loadTaskViewer({ reset: true });
      } catch (error) { taskMessage(error.message, true); }
      finally { button.disabled = false; button.textContent = "Run selection cycle"; }
    });
    $("taskViewerConfig")?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const message = $("taskConfigMessage");
      const body = { maxTasksPerCycle: Number($("taskConfigMaxTasks").value), selectionIntervalSeconds: Number($("taskConfigInterval").value), fairness: $("taskConfigFairness").checked,
        quotaSafetyMargin: Number($("taskConfigQuotaMargin").value) / 100,
        platformOrder: $("taskPlatformOrder").value.split(",").map((value) => value.trim().toLowerCase()).filter(Boolean),
        weights: { deadline: Number($("taskWeightDeadline").value), quotaFit: Number($("taskWeightQuota").value), channelHealth: Number($("taskWeightHealth").value), retryPenalty: Number($("taskWeightRetry").value), basePriority: Number($("taskWeightBase").value), quotaRisk: Number($("taskWeightQuotaRisk").value), campaignContinuity: Number($("taskWeightCampaign").value) } };
      try {
        const response = await api(`${API}/orchestrator/config`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Could not save selection rules");
        taskViewerRefreshSeconds = result.config?.selectionIntervalSeconds || taskViewerRefreshSeconds;
        message.textContent = "Selection rules saved.";
        await loadTaskViewer({ populateConfig: true });
      } catch (error) { message.textContent = error.message; }
    });
    const taskFilterChanged = () => loadTaskViewer({ reset: true });
    ["taskStatusFilter", "taskPlatformFilter", "taskChannelFilter", "taskDateFrom", "taskDateTo", "taskPriorityMin", "taskPriorityMax", "taskSort"].forEach((id) => $(id)?.addEventListener("change", taskFilterChanged));
    let taskSearchTimeout;
    ["taskSearch", "taskCampaignFilter"].forEach((id) => $(id)?.addEventListener("input", () => { clearTimeout(taskSearchTimeout); taskSearchTimeout = setTimeout(taskFilterChanged, 250); }));
    $("taskViewerNext")?.addEventListener("click", () => { if (taskViewerPage?.nextCursor) { taskViewerCursorStack.push(taskViewerPage.nextCursor); loadTaskViewer(); } });
    $("taskViewerPrev")?.addEventListener("click", () => { if (taskViewerCursorStack.length > 1) { taskViewerCursorStack.pop(); loadTaskViewer(); } });
    $("taskSelectAll")?.addEventListener("change", (event) => document.querySelectorAll(".task-row-select").forEach((checkbox) => { checkbox.checked = event.target.checked; }));
    $("taskViewerTable")?.addEventListener("submit", async (event) => {
      const form = event.target.closest("[data-task-priority]");
      if (!form) return;
      event.preventDefault();
      const priority = Number(form.querySelector("input").value);
      try {
        const response = await api(`${API}/orchestrator/tasks/${encodeURIComponent(form.dataset.taskPriority)}/priority`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ priority }) });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Could not change task priority");
        taskMessage("Base priority updated and recorded in the action history.");
        await loadTaskViewer();
      } catch (error) { taskMessage(error.message, true); }
    });
    async function runTaskAction(id, action, body = {}) {
      const method = action === "priority" ? "PATCH" : "POST";
      const endpoint = action === "priority" ? "priority" : action === "cancel" ? "skip" : action;
      const response = await api(`${API}/orchestrator/tasks/${encodeURIComponent(id)}/${endpoint}`, {
        method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || `Could not ${action} task`);
      return result;
    }
    async function openTaskDetails(id) {
      const task = (taskViewerPage?.tasks || []).find((item) => item.id === id);
      if (!task) return;
      const response = await api(`${API}/orchestrator/actions?jobId=${encodeURIComponent(id)}&limit=100`);
      const log = await response.json();
      if (!response.ok) throw new Error(log.error || "Could not load task history");
      const panel = $("taskDetailContent");
      const values = [
        ["Status", taskStatusName(task.status)], ["Platform", taskPlatformName(task.platform)], ["Channel / page", task.channelName],
        ["File", `${task.filename} · ${task.fileExists ? "readable" : "missing / unreadable"}`], ["Scheduled", taskDate(task.scheduledAt)],
        ["Privacy", task.privacy], ["Tags", task.tags || "—"], ["Description", task.description || "—"],
        ["Priority score", `${task.priorityScore} (base ${task.priority})`], ["Risk", `${task.riskScore} · ${task.riskFactors?.join("; ") || "No active risk factors"}`],
        ["Quota impact", task.estimatedQuotaCost == null ? "Not metered for this platform" : `${task.estimatedQuotaCost} estimated · ${task.remainingQuota} remaining`],
        ["Suggested window", task.suggestedWindow], ["Workflow / campaign", `${task.workflowStep == null ? "No workflow step" : `Step ${task.workflowStep + 1}`} · ${task.campaignId || "No campaign"}`],
        ["Retry count", task.retryCount], ["Last error", task.lastError || "—"],
      ];
      panel.innerHTML = `<div class="task-detail-grid">${values.map(([label, value]) => `<div class="task-detail-block"><strong>${escape(label)}</strong><div>${escape(value)}</div></div>`).join("")}<div class="task-detail-block"><strong>Priority score breakdown</strong><div>${escape(JSON.stringify(task.priorityBreakdown || {}))}</div></div></div><h3>Task action history</h3>${log.items?.length ? log.items.map((item) => `<div class="task-action-row"><span>${escape(taskDate(item.createdAt))}</span><strong>${escape(item.actionType)} · ${escape(item.result || "")}</strong><span>${escape(item.reason)}</span><span>${escape(item.actor || "orchestrator")}</span></div>`).join("") : '<p class="muted">No action history recorded.</p>'}`;
      $("taskDetailTitle").textContent = task.title || "Task details";
      taskDetailActiveId = id;
      $("taskDetailWorkflow").innerHTML = '<option value="">No workflow</option>' + taskWorkflowDefinitions.filter((workflow) => workflow.active).map((workflow) => `<option value="${escape(workflow.id)}">${escape(workflow.name)}</option>`).join("");
      $("taskDetailWorkflow").value = task.workflowId || "";
      $("taskDetailDialog").showModal();
    }
    let taskActionHandler = null;
    function openTaskActionDialog({ title, description = "", confirmLabel = "Confirm", showReason = false, defaultReason = "Rejected by operator", showDefer = false, defaultDeferAt = "", onConfirm }) {
      $("taskActionTitle").textContent = title;
      $("taskActionDescription").textContent = description;
      $("taskActionConfirm").textContent = confirmLabel;
      $("taskActionReasonWrap").hidden = !showReason;
      $("taskActionReason").value = showReason ? defaultReason : "";
      $("taskActionDeferWrap").hidden = !showDefer;
      $("taskActionDeferUntil").value = showDefer ? (defaultDeferAt || toLocalDateTime(Math.floor(Date.now() / 1000) + 3600)) : "";
      $("taskActionError").hidden = true;
      $("taskActionError").textContent = "";
      taskActionHandler = onConfirm;
      $("taskActionDialog").showModal();
    }
    $("taskActionCancel")?.addEventListener("click", () => { taskActionHandler = null; $("taskActionDialog").close(); });
    $("taskActionForm")?.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!taskActionHandler) return;
      const errorBox = $("taskActionError");
      const confirmBtn = $("taskActionConfirm");
      errorBox.hidden = true;
      const payload = {};
      if (!$("taskActionReasonWrap").hidden) {
        const reason = $("taskActionReason").value.trim();
        if (!reason) { errorBox.textContent = "Enter a reason first."; errorBox.hidden = false; return; }
        payload.reason = reason;
      }
      if (!$("taskActionDeferWrap").hidden) {
        const raw = $("taskActionDeferUntil").value;
        const parsed = raw ? new Date(raw) : null;
        if (!parsed || Number.isNaN(parsed.getTime()) || parsed.getTime() <= Date.now()) {
          errorBox.textContent = "Choose a future date and time."; errorBox.hidden = false; return;
        }
        payload.deferUntil = parsed.toISOString();
      }
      confirmBtn.disabled = true;
      try {
        await taskActionHandler(payload);
        taskActionHandler = null;
        $("taskActionDialog").close();
      } catch (error) {
        errorBox.textContent = error.message || "Action failed";
        errorBox.hidden = false;
      } finally {
        confirmBtn.disabled = false;
      }
    });
    $("taskViewerTable")?.addEventListener("click", async (event) => {
      const detail = event.target.closest("[data-task-detail]");
      const approve = event.target.closest("[data-task-approve]");
      const reject = event.target.closest("[data-task-reject]");
      const defer = event.target.closest("[data-task-defer]");
      const force = event.target.closest("[data-task-force]");
      const cancel = event.target.closest("[data-task-skip]");
      if (detail) { try { await openTaskDetails(detail.dataset.taskDetail); } catch (error) { taskMessage(error.message, true); } return; }
      if (!approve && !reject && !defer && !force && !cancel) return;
      const id = approve?.dataset.taskApprove || reject?.dataset.taskReject || defer?.dataset.taskDefer || force?.dataset.taskForce || cancel?.dataset.taskSkip;
      if (approve) {
        try {
          await runTaskAction(id, "approve");
          taskMessage("Task action saved to the audit history.");
          await loadTaskViewer({ reset: true });
        } catch (error) { taskMessage(error.message, true); }
        return;
      }
      if (reject) {
        openTaskActionDialog({
          title: "Reject task",
          description: "This pending task will be marked rejected and removed from the queue.",
          confirmLabel: "Reject task",
          showReason: true,
          onConfirm: async ({ reason }) => {
            await runTaskAction(id, "reject", { reason });
            taskMessage("Task action saved to the audit history.");
            await loadTaskViewer({ reset: true });
          },
        });
      } else if (defer) {
        openTaskActionDialog({
          title: "Defer task",
          description: "Push this task's scheduled time and retry window to a later time.",
          confirmLabel: "Defer task",
          showDefer: true,
          onConfirm: async ({ deferUntil }) => {
            await runTaskAction(id, "defer", { deferUntil });
            taskMessage("Task action saved to the audit history.");
            await loadTaskViewer({ reset: true });
          },
        });
      } else if (force) {
        openTaskActionDialog({
          title: "Force execute task",
          description: "Move this task to the front of the existing worker queue immediately?",
          confirmLabel: "Force execute",
          onConfirm: async () => {
            await runTaskAction(id, "force", {});
            taskMessage("Task action saved to the audit history.");
            await loadTaskViewer({ reset: true });
          },
        });
      } else {
        openTaskActionDialog({
          title: "Cancel pending task",
          description: "Cancel this pending task? It will not be uploaded.",
          confirmLabel: "Cancel task",
          onConfirm: async () => {
            await runTaskAction(id, "skip", {});
            taskMessage("Task action saved to the audit history.");
            await loadTaskViewer({ reset: true });
          },
        });
      }
    });
    const selectedTaskIds = () => [...document.querySelectorAll(".task-row-select:checked")].map((checkbox) => checkbox.value);
    async function runBulkTaskAction(action) {
      const ids = selectedTaskIds();
      if (!ids.length) { taskMessage("Select at least one task.", true); return; }
      const executeBulk = async (body = {}) => {
        let succeeded = 0; const failures = [];
        for (const id of ids) {
          try { await runTaskAction(id, action, body); succeeded++; }
          catch (error) { failures.push(error.message); }
        }
        taskMessage(`${succeeded} of ${ids.length} task actions saved.${failures.length ? ` ${failures.length} could not be applied: ${failures[0]}` : ""}`, failures.length > 0);
        await loadTaskViewer({ reset: true });
      };
      if (action === "reject") {
        openTaskActionDialog({
          title: `Reject ${ids.length} selected task${ids.length === 1 ? "" : "s"}`,
          description: "Rejected tasks are marked deleted and recorded in the audit history.",
          confirmLabel: "Reject selected",
          showReason: true,
          onConfirm: ({ reason }) => executeBulk({ reason }),
        });
        return;
      }
      if (action === "defer") {
        const value = $("taskBulkDeferUntil").value;
        if (!value) { taskMessage("Choose a defer time first.", true); return; }
        await executeBulk({ deferUntil: new Date(value).toISOString() });
        return;
      }
      if (action === "priority") {
        await executeBulk({ priority: Number($("taskBulkPriority").value) });
        return;
      }
      if (["force", "skip", "cancel"].includes(action)) {
        const isForce = action === "force";
        openTaskActionDialog({
          title: isForce ? `Force execute ${ids.length} task${ids.length === 1 ? "" : "s"}` : `Cancel ${ids.length} task${ids.length === 1 ? "" : "s"}`,
          description: isForce
            ? "Force the selected tasks to run as soon as the existing worker can claim them?"
            : "Cancel all selected pending tasks? They will not be uploaded.",
          confirmLabel: isForce ? "Force execute" : "Cancel selected",
          onConfirm: () => executeBulk({}),
        });
        return;
      }
      try { await executeBulk({}); } catch (error) { taskMessage(error.message, true); }
    }
    $("taskBulkApprove")?.addEventListener("click", () => runBulkTaskAction("approve"));
    $("taskBulkReject")?.addEventListener("click", () => runBulkTaskAction("reject"));
    $("taskBulkDefer")?.addEventListener("click", () => runBulkTaskAction("defer"));
    $("taskBulkCancel")?.addEventListener("click", () => runBulkTaskAction("skip"));
    $("taskBulkPriorityApply")?.addEventListener("click", () => runBulkTaskAction("priority"));
    $("taskBulkForce")?.addEventListener("click", () => runBulkTaskAction("force"));
    setInterval(() => {
      const now = Date.now();
      if (location.hash === "#orchestrator" && document.visibilityState === "visible"
          && now - taskViewerLastRefresh >= taskViewerRefreshSeconds * 1000) {
        taskViewerLastRefresh = now;
        loadTaskViewer();
      }
    }, 5000);

    let mediaLibrarySource = "local";
    let remoteMedia = [];
    let remoteMediaCursor = null;
    let editingRemoteMedia = null;
    let mediaPage = 1;
    let mediaSortKey = "date";
    let mediaSortDirection = "desc";
    function renderMedia(list) {
      const platformFilter = $("mediaPlatformFilter")?.value || "all";
      const destinationFilter = $("mediaDestinationFilter")?.value || "all";
      const activeDestinations = [
        ...(window._channels || []).filter((channel) => channel.active).map((channel) => ({
          platform: "youtube", id: channel.id, name: channel.name,
        })),
        ...(window._instagramAccounts || []).filter((account) => account.active).map((account) => ({
          platform: "instagram", id: account.id, name: `@${account.username}`,
        })),
        ...(window._facebookPages || []).filter((page) => page.active).map((page) => ({
          platform: "facebook", id: page.id, name: page.name,
        })),
      ].filter((destination) => platformFilter === "all" || destination.platform === platformFilter);
      const destinationSelect = $("mediaDestinationFilter");
      const availableOptions = new Set(activeDestinations.map((destination) => `${destination.platform}:${destination.id}`));
      const nextDestinationFilter = destinationFilter === "all" || availableOptions.has(destinationFilter)
        ? destinationFilter : "all";
      destinationSelect.innerHTML = `<option value="all">All active channels and accounts</option>${activeDestinations
        .map((destination) => `<option value="${escape(`${destination.platform}:${destination.id}`)}">${escape(destination.platform[0].toUpperCase() + destination.platform.slice(1))} · ${escape(destination.name)}</option>`)
        .join("")}`;
      destinationSelect.value = nextDestinationFilter;

      const assets = list.filter((job) => job.filename && job.status !== "deleted"
        && (platformFilter === "all" || job.platform === platformFilter)
        && (nextDestinationFilter === "all" || `${job.platform}:${job.platform === "instagram" ? job.instagram_account_id : job.platform === "facebook" ? job.facebook_page_id : job.channel_id}` === nextDestinationFilter));
      const destinationsById = new Map(activeDestinations.map((destination) => [`${destination.platform}:${destination.id}`, destination.name]));
      const platformName = (platform) => ({ youtube: "YouTube", instagram: "Instagram", facebook: "Facebook" }[platform] || "Other");
      const selectedDestination = activeDestinations.find((destination) => `${destination.platform}:${destination.id}` === nextDestinationFilter);
      const library = $("mediaLibrary");
      const statusFilter = $("mediaStatusFilter")?.value || "all";
      const privacyFilter = $("mediaPrivacyFilter")?.value || "all";
      const dateFrom = $("mediaDateFrom")?.value ? new Date(`${$("mediaDateFrom").value}T00:00:00`).getTime() : null;
      const dateTo = $("mediaDateTo")?.value ? new Date(`${$("mediaDateTo").value}T23:59:59.999`).getTime() : null;
      const sourceRows = mediaLibrarySource === "remote"
        ? remoteMedia.filter((item) => (platformFilter === "all" || item.platform === platformFilter)
            && (nextDestinationFilter === "all" || `${item.platform}:${item.destinationId}` === nextDestinationFilter)).map((item) => ({
            id: item.id, platform: item.platform, destinationId: item.destinationId,
            destinationName: item.destinationName, name: item.title || "Untitled video",
            description: item.description || "", status: "done", date: item.publishedAt ? new Date(item.publishedAt).getTime() : 0,
            dateLabel: "Published", url: item.url || "#", filename: "", privacy: item.platform === "youtube" ? String(item.privacy || "").toLowerCase() : "", remote: item,
          }))
        : assets.map((job) => {
            const destinationId = job.platform === "instagram" ? job.instagram_account_id
              : job.platform === "facebook" ? job.facebook_page_id : job.channel_id;
            const key = `${job.platform}:${destinationId || ""}`;
            const fallbackName = job.platform === "instagram" ? (job.instagram_username ? `@${job.instagram_username}` : "Instagram account")
              : job.platform === "facebook" ? (job.facebook_page_name || "Facebook Page") : (job.channel_name || "YouTube channel");
            const published = job.published_at ? Number(job.published_at) * 1000 : 0;
            const uploaded = Number(job.created_at || 0) * 1000;
            return {
              id: job.id, platform: job.platform || "youtube", destinationId,
              destinationName: destinationsById.get(key) || fallbackName,
              name: job.title || job.filename || "Untitled video", description: job.description || "",
              privacy: job.platform === "youtube" ? String(job.privacy || "").toLowerCase() : "",
              status: job.status, date: published || uploaded, dateLabel: published ? "Published" : "Uploaded",
              url: `${API}/media/${encodeURIComponent(job.filename)}`, filename: job.filename, job,
            };
          });
      const filteredRows = sourceRows.filter((row) => {
        const statusMatch = statusFilter === "all" || (statusFilter === "done" ? row.status === "done" : row.status === statusFilter);
        const dateMatch = (!dateFrom || row.date >= dateFrom) && (!dateTo || row.date <= dateTo);
        const visibility = ["public", "unlisted", "private"].includes(row.privacy) ? row.privacy : "unknown";
        const privacyMatch = privacyFilter === "all" || (row.platform === "youtube" && visibility === privacyFilter);
        return statusMatch && dateMatch && privacyMatch;
      });
      const sortValue = (row) => ({ name: row.name.toLocaleLowerCase(), description: row.description.toLocaleLowerCase(), status: row.status, privacy: row.privacy, destination: `${row.platform} ${row.destinationName}`.toLocaleLowerCase(), date: row.date })[mediaSortKey];
      filteredRows.sort((a, b) => {
        const av = sortValue(a), bv = sortValue(b);
        const cmp = av < bv ? -1 : av > bv ? 1 : 0;
        return mediaSortDirection === "asc" ? cmp : -cmp;
      });
      const pageSize = Number($("mediaPageSize")?.value || 10);
      const pageCount = Math.max(1, Math.ceil(filteredRows.length / pageSize));
      mediaPage = Math.min(mediaPage, pageCount);
      const start = (mediaPage - 1) * pageSize;
      const rows = filteredRows.slice(start, start + pageSize);
      const sortHeader = (key, label) => `<button type="button" class="media-sort-button" data-media-sort="${key}">${label}${mediaSortKey === key ? (mediaSortDirection === "asc" ? " ↑" : " ↓") : ""}</button>`;
      const eyeIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M2.5 12s3.5-7 9.5-7 9.5 7 9.5 7-3.5 7-9.5 7-9.5-7-9.5-7Z"/><circle cx="12" cy="12" r="3"/></svg>';
      const dateText = (row) => row.date ? `${row.dateLabel} ${new Date(row.date).toLocaleDateString()}` : "Date unavailable";
      const privacyText = (row) => row.platform !== "youtube" ? "—" : (["public", "unlisted", "private"].includes(row.privacy) ? row.privacy[0].toUpperCase() + row.privacy.slice(1) : "Not available");
      $("mediaTablePagination").hidden = filteredRows.length === 0;
      $("mediaPageStatus").textContent = filteredRows.length ? `Showing ${start + 1}–${Math.min(start + pageSize, filteredRows.length)} of ${filteredRows.length}` : "";
      $("mediaPrevPage").disabled = mediaPage <= 1;
      $("mediaNextPage").disabled = mediaPage >= pageCount;
      if (mediaLibrarySource === "remote") {
        if (!filteredRows.length) {
          library.innerHTML = `<div class="empty"><h3>No published videos found.</h3><p>${remoteMedia.length ? "Try changing the filters." : "Use Refresh to pull videos from your connected accounts."}</p></div>`;
        } else library.innerHTML = `<table class="media-library-table"><thead><tr>
            <th>${sortHeader("name", "Name")}</th><th>${sortHeader("description", "Description")}</th><th>${sortHeader("status", "Status")}</th><th>${sortHeader("privacy", "Visibility")}</th><th>${sortHeader("destination", "Uploaded via")}</th><th>${sortHeader("date", "Published date")}</th><th aria-label="View"></th>
          </tr></thead><tbody>${rows.map((row) => `<tr>
            <td class="media-name">${escape(row.name)}${row.remote && row.platform !== "instagram" ? `<br><button type="button" class="btn-ghost media-edit-button" data-edit-remote="${escape(row.platform)}:${escape(row.destinationId)}:${escape(row.id)}">Edit details</button>` : row.remote ? `<br><a class="btn-ghost media-edit-button" href="${escape(row.url)}" target="_blank" rel="noopener noreferrer">Edit on Instagram ↗</a>` : ""}</td>
            <td class="media-description">${escape(row.description || "—")}</td>
            <td><span class="pill ${statusPillClass(row.status)}"><span class="dot"></span>${escape(statusLabel(row.status))}</span></td>
            <td>${escape(privacyText(row))}</td>
            <td class="media-destination">${escape(platformName(row.platform))} · ${escape(row.destinationName)}</td>
            <td class="media-date">${escape(dateText(row))}</td>
            <td><a class="media-eye-link" href="${escape(row.url)}" target="_blank" rel="noopener noreferrer" aria-label="View ${escape(row.name)}">${eyeIcon}</a></td>
          </tr>`).join("")}</tbody></table>`;
        $("mediaRemotePager").hidden = false;
        $("mediaLoadMore").hidden = !remoteMediaCursor || platformFilter === "all" || nextDestinationFilter === "all";
        return;
      }
      $("mediaRemotePager").hidden = true;
      if (!filteredRows.length) {
        library.innerHTML = `<div class="empty"><h3>${selectedDestination ? `No videos for ${escape(selectedDestination.name)} yet.` : "No videos in your library."}</h3><p>Deleted videos are hidden from this library. Adjust your filters or schedule a new upload.</p></div>`;
      } else library.innerHTML = `<table class="media-library-table"><thead><tr>
          <th>${sortHeader("name", "Name")}</th><th>${sortHeader("description", "Description")}</th><th>${sortHeader("status", "Status")}</th><th>${sortHeader("privacy", "Visibility")}</th><th>${sortHeader("destination", "Uploaded via")}</th><th>${sortHeader("date", "Uploaded / published date")}</th><th aria-label="View"></th>
        </tr></thead><tbody>${rows.map((row) => `<tr>
          <td class="media-name">${escape(row.name)}</td><td class="media-description">${escape(row.description || "—")}</td>
          <td><span class="pill ${statusPillClass(row.status)}"><span class="dot"></span>${escape(statusLabel(row.status))}</span></td>
          <td>${escape(privacyText(row))}</td>
          <td class="media-destination">${escape(platformName(row.platform))} · ${escape(row.destinationName)}</td><td class="media-date">${escape(dateText(row))}</td>
          <td><a class="media-eye-link" href="${escape(row.url)}" target="_blank" rel="noopener noreferrer" aria-label="View ${escape(row.name)}">${eyeIcon}</a></td>
        </tr>`).join("")}</tbody></table>`;
    }

    $("mediaPlatformFilter")?.addEventListener("change", () => {
      if (mediaLibrarySource === "remote") { remoteMedia = []; remoteMediaCursor = null; $("mediaRemoteStatus").textContent = "Filter changed. Load again to fetch the selected library."; }
      mediaPage = 1;
      renderMedia(window._jobs || []);
    });
    $("mediaDestinationFilter")?.addEventListener("change", () => {
      if (mediaLibrarySource === "remote") { remoteMedia = []; remoteMediaCursor = null; $("mediaRemoteStatus").textContent = "Filter changed. Load again to fetch the selected library."; }
      mediaPage = 1;
      renderMedia(window._jobs || []);
    });
    ["mediaStatusFilter", "mediaPrivacyFilter", "mediaDateFrom", "mediaDateTo"].forEach((id) => $(id)?.addEventListener("change", () => { mediaPage = 1; renderMedia(window._jobs || []); }));
    $("mediaPageSize")?.addEventListener("change", () => { mediaPage = 1; renderMedia(window._jobs || []); });
    $("mediaPrevPage")?.addEventListener("click", () => { mediaPage = Math.max(1, mediaPage - 1); renderMedia(window._jobs || []); });
    $("mediaNextPage")?.addEventListener("click", () => { mediaPage += 1; renderMedia(window._jobs || []); });
    $("mediaLibrary")?.addEventListener("click", (event) => {
      const sort = event.target.closest("[data-media-sort]");
      if (!sort) return;
      if (mediaSortKey === sort.dataset.mediaSort) mediaSortDirection = mediaSortDirection === "asc" ? "desc" : "asc";
      else { mediaSortKey = sort.dataset.mediaSort; mediaSortDirection = mediaSortKey === "date" ? "desc" : "asc"; }
      mediaPage = 1; renderMedia(window._jobs || []);
    });
    $("mediaLocalSource")?.addEventListener("click", () => {
      mediaLibrarySource = "local";
      $("mediaLocalSource").classList.add("active"); $("mediaLocalSource").setAttribute("aria-pressed", "true");
      $("mediaPublishedSource").classList.remove("active"); $("mediaPublishedSource").setAttribute("aria-pressed", "false");
      $("mediaRefreshRemote").hidden = true;
      $("mediaTablePagination").hidden = false;
      mediaPage = 1;
      renderMedia(window._jobs || []);
    });
    $("mediaPublishedSource")?.addEventListener("click", () => {
      mediaLibrarySource = "remote";
      $("mediaPublishedSource").classList.add("active"); $("mediaPublishedSource").setAttribute("aria-pressed", "true");
      $("mediaLocalSource").classList.remove("active"); $("mediaLocalSource").setAttribute("aria-pressed", "false");
      $("mediaRefreshRemote").hidden = false;
      remoteMedia = []; remoteMediaCursor = null;
      $("mediaRemoteStatus").textContent = "Load published posts from your connected accounts.";
      $("mediaRefreshRemote").textContent = "↻ Refresh videos";
      mediaPage = 1;
      renderMedia(window._jobs || []);
    });
    async function fetchRemoteMedia({ append = false } = {}) {
      const button = $("mediaRefreshRemote");
      button.disabled = true;
      $("mediaRemoteStatus").textContent = "Loading published videos from connected accounts…";
      const params = new URLSearchParams({ platform: $("mediaPlatformFilter").value || "all" });
      const destination = $("mediaDestinationFilter").value || "all";
      if (destination !== "all") params.set("destinationId", destination.split(":").slice(1).join(":"));
      if (append && remoteMediaCursor) params.set("cursor", remoteMediaCursor);
      try {
        const response = await api(`${API}/media/library?${params}`);
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "Could not load published videos");
        remoteMedia = append ? [...remoteMedia, ...(body.items || [])] : (body.items || []);
        remoteMediaCursor = body.nextCursor || null;
        if (!append) mediaPage = 1;
        $("mediaRemoteStatus").textContent = `${remoteMedia.length} published video${remoteMedia.length === 1 ? "" : "s"} loaded from connected platforms.`;
        renderMedia(window._jobs || []);
      } catch (error) {
        $("mediaRemoteStatus").textContent = error.message;
      } finally { button.disabled = false; }
    }
    $("mediaRefreshRemote")?.addEventListener("click", () => fetchRemoteMedia());
    $("mediaLoadMore")?.addEventListener("click", () => fetchRemoteMedia({ append: true }));

    let reviewVideos = [];
    let reviewNotes = [];
    const reviewSelectionKey = (video) => `${encodeURIComponent(video.destinationId)}:${encodeURIComponent(video.id)}`;
    const selectedReviewVideo = () => reviewVideos.find((video) => reviewSelectionKey(video) === $("reviewVideoSelect")?.value);
    function showReviewMessage(message, error = false) {
      const output = $("reviewMessage");
      output.textContent = message;
      output.hidden = !message;
      output.classList.toggle("error", error);
    }
    function renderReviewVideo() {
      const video = selectedReviewVideo();
      const area = $("reviewPlayerArea");
      if (!video) {
        area.innerHTML = `<p>${reviewVideos.length ? "Select a video to start your review." : "No published videos are available from connected YouTube channels."}</p>`;
        $("reviewNotes").innerHTML = `<p class="muted">Choose a video to see its review notes.</p>`;
        return;
      }
      const videoId = encodeURIComponent(video.id);
      area.classList.remove("empty");
      area.innerHTML = `<iframe class="review-video-frame" src="https://www.youtube-nocookie.com/embed/${videoId}?rel=0" title="YouTube video player" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe>
        <h3 class="review-video-title">${escape(video.title || "Untitled video")}</h3>
        <a class="inline-link" href="${escape(video.url || `https://www.youtube.com/watch?v=${videoId}`)}" target="_blank" rel="noopener noreferrer">Open on YouTube ↗</a>`;
    }
    function formatReviewTimestamp(seconds) {
      const value = Math.max(0, Number(seconds) || 0);
      return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")}`;
    }
    function renderReviewNotes() {
      const target = $("reviewNotes");
      if (!reviewNotes.length) {
        target.innerHTML = `<p class="muted">No review notes for this video yet.</p>`;
        return;
      }
      target.innerHTML = reviewNotes.map((item) => `<article class="review-note-card">
        <div class="review-note-head"><strong>${escape(item.category)}</strong>
          <div><button type="button" class="review-note-time" data-review-seek="${Number(item.timestampSeconds) || 0}" aria-label="Jump to ${formatReviewTimestamp(item.timestampSeconds)}">${formatReviewTimestamp(item.timestampSeconds)}</button>
          <button type="button" class="btn-ghost review-note-delete" data-review-delete="${escape(item.id)}" aria-label="Delete review note">×</button></div>
        </div><p class="review-note-content">${escape(item.note)}</p>
      </article>`).join("");
    }
    async function loadReviewNotes() {
      const video = selectedReviewVideo();
      if (!video) { reviewNotes = []; renderReviewNotes(); return; }
      const params = new URLSearchParams({ channelId: video.destinationId });
      const response = await api(`${API}/reviews/youtube/${encodeURIComponent(video.id)}/notes?${params}`);
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Could not load review notes");
      reviewNotes = body.items || [];
      renderReviewNotes();
    }
    async function loadReviewVideos() {
      const button = $("reviewRefresh");
      if (!button) return;
      const previous = $("reviewVideoSelect").value;
      button.disabled = true;
      button.textContent = "Loading videos…";
      try {
        const response = await api(`${API}/media/library?platform=youtube`);
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "Could not load YouTube videos");
        reviewVideos = body.items || [];
        const select = $("reviewVideoSelect");
        select.innerHTML = reviewVideos.length
          ? reviewVideos.map((video) => `<option value="${escape(reviewSelectionKey(video))}">${escape(video.title || "Untitled video")} · ${escape(video.destinationName || "YouTube channel")}</option>`).join("")
          : `<option value="">No published videos found</option>`;
        if (reviewVideos.some((video) => reviewSelectionKey(video) === previous)) select.value = previous;
        renderReviewVideo();
        await loadReviewNotes();
        showReviewMessage("");
      } catch (error) {
        $("reviewVideoSelect").innerHTML = `<option value="">Could not load videos</option>`;
        $("reviewPlayerArea").innerHTML = `<p>${escape(error.message)}</p>`;
        $("reviewNotes").innerHTML = "";
        showReviewMessage(error.message, true);
      } finally {
        button.disabled = false;
        button.textContent = "↻ Refresh videos";
      }
    }
    $("reviewRefresh")?.addEventListener("click", loadReviewVideos);
    $("reviewVideoSelect")?.addEventListener("change", async () => {
      renderReviewVideo();
      showReviewMessage("");
      try { await loadReviewNotes(); } catch (error) { showReviewMessage(error.message, true); }
    });
    $("reviewNoteForm")?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const video = selectedReviewVideo();
      if (!video) return showReviewMessage("Choose a published YouTube video first.", true);
      const button = $("reviewSaveNote");
      button.disabled = true;
      try {
        const response = await api(`${API}/reviews/youtube/${encodeURIComponent(video.id)}/notes`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ channelId: video.destinationId, category: $("reviewCategory").value,
            timestampSeconds: Number($("reviewTimestamp").value), note: $("reviewNoteText").value }),
        });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "Could not save review note");
        $("reviewNoteText").value = "";
        showReviewMessage("Review note saved.");
        await loadReviewNotes();
      } catch (error) { showReviewMessage(error.message, true); }
      finally { button.disabled = false; }
    });
    $("reviewNotes")?.addEventListener("click", async (event) => {
      const seek = event.target.closest("[data-review-seek]");
      if (seek) {
        const player = $("reviewPlayerArea").querySelector("iframe");
        const video = selectedReviewVideo();
        if (player && video) player.src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(video.id)}?start=${Number(seek.dataset.reviewSeek) || 0}&rel=0`;
        return;
      }
      const remove = event.target.closest("[data-review-delete]");
      const video = selectedReviewVideo();
      if (!remove || !video) return;
      try {
        const params = new URLSearchParams({ channelId: video.destinationId });
        const response = await api(`${API}/reviews/youtube/${encodeURIComponent(video.id)}/notes/${encodeURIComponent(remove.dataset.reviewDelete)}?${params}`, { method: "DELETE" });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "Could not delete review note");
        await loadReviewNotes();
      } catch (error) { showReviewMessage(error.message, true); }
    });
    $("mediaLibrary")?.addEventListener("click", (event) => {
      const button = event.target.closest("[data-edit-remote]");
      if (!button) return;
      const [platform, destinationId, mediaId] = button.dataset.editRemote.split(":");
      editingRemoteMedia = remoteMedia.find((item) => item.platform === platform && item.destinationId === destinationId && item.id === mediaId);
      if (!editingRemoteMedia) return;
      $("mediaEditTitle").value = editingRemoteMedia.title || "";
      $("mediaEditDescription").value = editingRemoteMedia.description || "";
      $("mediaEditTags").value = editingRemoteMedia.tags || "";
      $("mediaEditTitle").disabled = false;
      $("mediaEditTags").disabled = platform !== "youtube";
      $("mediaEditPlatformNote").textContent = platform === "facebook" ? "Facebook videos support a title and description. Separate tags are not available." : "YouTube supports title, description, and tags. Reconnect this channel if Google asks for expanded edit permission.";
      $("mediaEditDialog").showModal();
    });
    $("mediaEditCancel")?.addEventListener("click", () => $("mediaEditDialog").close());
    $("mediaEditForm")?.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!editingRemoteMedia) return;
      const save = $("mediaEditSave"); save.disabled = true;
      try {
        const item = editingRemoteMedia;
        const response = await api(`${API}/media/library/${encodeURIComponent(item.platform)}/${encodeURIComponent(item.destinationId)}/${encodeURIComponent(item.id)}`, {
          method: "PATCH", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: $("mediaEditTitle").value, description: $("mediaEditDescription").value, tags: $("mediaEditTags").value }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Could not update video details");
        item.title = $("mediaEditTitle").value;
        item.description = $("mediaEditDescription").value;
        item.tags = $("mediaEditTags").value;
        $("mediaEditDialog").close(); renderMedia(window._jobs || []);
        toast("Published video details updated.");
      } catch (error) { toast(error.message, "error"); }
      finally { save.disabled = false; }
    });
    async function loadJobs({ refreshMedia = false } = {}) {
      try {
        const res = await api(`${API}/videos`);
        const list = await res.json();
        if (!res.ok || !Array.isArray(list)) throw new Error(list.error || "Could not load uploads");
        window._jobs = list;
        appState.jobs = list;
        renderDashboard(list);
        renderQueue(list);
        renderHistory(list);
        renderAuditLog(list);
        renderMedia(list);
        window.renderScheduleCalendar?.();
        const stamp = $("lastRefresh");
        if (stamp) stamp.textContent = `Updated ${new Date().toLocaleTimeString()}`;
        $("dashboardError").hidden = true;
        return list;
      } catch (error) {
        if (error.message === "not authenticated") return null;
        const errorBox = $("dashboardError");
        errorBox.hidden = false;
        errorBox.innerHTML = `Could not load uploads: ${escape(error.message)} <button type="button" class="btn-ghost" onclick="loadJobs()">Retry</button>`;
        if (!Array.isArray(window._jobs)) {
          $("dashboardStats").innerHTML = "";
          $("dashboardNext").innerHTML = '<div class="dashboard-empty">Dashboard data is temporarily unavailable.</div>';
          $("recentActivity").innerHTML = '<div class="dashboard-empty">Activity could not be loaded.</div>';
        }
        toast(`Could not refresh uploads: ${error.message}`, "error");
        return null;
      }
    }

    function showInlineConfirm(button, prompt, onConfirm) {
      const host = button.parentElement;
      host.querySelector(".dashboard-inline-confirm")?.remove();
      const popover = document.createElement("div");
      popover.className = "dashboard-inline-confirm";
      const message = document.createElement("span");
      message.textContent = prompt;
      const confirm = document.createElement("button");
      confirm.className = "confirm-yes";
      confirm.type = "button";
      confirm.textContent = "Confirm";
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.textContent = "Keep";
      cancel.addEventListener("click", () => popover.remove());
      confirm.addEventListener("click", async () => { popover.remove(); await onConfirm(); });
      popover.append(message, confirm, cancel);
      button.after(popover);
      confirm.focus();
    }
    async function deleteJob(id, message) {
      try {
        const res = await api(`${API}/videos/${encodeURIComponent(id)}`, { method: "DELETE" });
        const result = await res.json();
        if (!res.ok) throw new Error(result.error || "Could not cancel upload");
        await loadJobs();
        toast(message);
      } catch (error) {
        toast(error.message || "Could not update upload", "error");
      }
    }
    window.cancelJob = (id, button) => {
      if (!button) return toast("Use the Cancel action beside the scheduled upload.", "error");
      showInlineConfirm(button, "Cancel upload?", () => deleteJob(id, "Upload cancelled."));
    };
    window.dismissJob = (id, button) => showInlineConfirm(button, "Dismiss failed upload?", () => deleteJob(id, "Upload dismissed from attention. It remains in History."));
    window.retryJob = async (id) => {
      try {
        const res = await api(`${API}/videos/${encodeURIComponent(id)}/retry`, { method: "POST" });
        const result = await res.json();
        if (!res.ok) throw new Error(result.error || "Could not retry upload");
        await loadJobs();
        toast("Retry scheduled for two minutes from now.");
      } catch (error) {
        toast(error.message || "Could not retry upload", "error");
      }
    };
    window.copyPublishedLink = async (url) => {
      try {
        await navigator.clipboard.writeText(url);
        toast("Published link copied.");
      } catch {
        toast("Could not copy the link. Open the published video and copy its address.", "error");
      }
    };

    $("queueSearch").addEventListener("input", () => renderQueue(window._jobs || []));
    $("queueStatus").addEventListener("change", () => renderQueue(window._jobs || []));
    $("queueDate").addEventListener("change", () => renderQueue(window._jobs || []));
    $("historySearch").addEventListener("input", () => renderHistory(window._jobs || []));
    $("historyStatus").addEventListener("change", () => renderHistory(window._jobs || []));
    $("auditSearch").addEventListener("input", () => renderAuditLog(window._jobs || []));
    $("auditStatus").addEventListener("change", () => renderAuditLog(window._jobs || []));
    $("clearHistory").addEventListener("click", async () => {
      if (!(await confirmAction("Clean completed and past uploads from History? The records will remain in Audit Log.", {
        title: "Clean upload history",
        confirmLabel: "Clean history",
      }))) return;
      const button = $("clearHistory");
      button.disabled = true;
      try {
        const response = await api(`${API}/videos/history/clear`, { method: "POST" });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Could not clean upload history");
        await loadJobs();
        toast(`Cleaned ${result.hiddenCount} history record${result.hiddenCount === 1 ? "" : "s"}. They remain in Audit Log.`);
      } catch (error) {
        button.disabled = false;
        toast(error.message || "Could not clean upload history", "error");
      }
    });

    // ---- Edit a scheduled job ----
    let _editingId = null;
    let _editingPlatform = "youtube";
    window.openEdit = async function (id) {
      try {
        const res = await api(`${API}/videos/${encodeURIComponent(id)}`);
        const j = await res.json();
        if (!res.ok) throw new Error(j.error || "Could not load upload details");
        _editingId = id;
        _editingPlatform = j.platform || "youtube";
        const isYouTube = _editingPlatform === "youtube";
        const isInstagram = _editingPlatform === "instagram";
        $("editId").textContent = id.slice(0, 8);
        $("editPlatformPill").textContent = isInstagram ? "Instagram" : _editingPlatform === "facebook" ? "Facebook" : "YouTube";
        $("eTitleLabel").textContent = isInstagram ? "Caption (Instagram)" : "Title";
        $("eTitle").maxLength = isInstagram ? 2200 : isYouTube ? 100 : 500;
        $("eTitle").value = j.title || "";
        $("eDescription").value = j.description || "";
        $("eHashtags").value = j.hashtags || "";
        $("eTags").value = j.tags || "";
        $("ePrivacy").value = j.privacy || "private";
        $("eMadeForKids").value = j.made_for_kids === 1 ? "true" : j.made_for_kids === 0 ? "false" : "";
        $("eScheduleAt").value = j.scheduled_at ? toLocalDateTime(j.scheduled_at) : "";
        $("editYoutubeTopRow").hidden = !isYouTube;
        $("editDescriptionWrap").hidden = isInstagram;
        $("editYoutubeMetaRow").hidden = !isYouTube;
        $("editChannelWrap").hidden = !isYouTube;
        const ch = $("eChannel");
        while (ch.options.length > 1) ch.remove(1);
        (window._channels || []).forEach(c => {
          const o = document.createElement("option");
          o.value = c.id; o.textContent = `${c.name}${c.active ? "" : " (inactive)"}`;
          ch.appendChild(o);
        });
        $("eChannel").value = j.channel_id || "";
        $("editMsg").textContent = "";
        $("saveBtn").disabled = false;
        $("editDialog").showModal();
        $("eTitle").focus();
      } catch (error) {
        if (error.message !== "not authenticated") toast(error.message, "error");
      }
    };
    window.cancelEdit = function () { if ($("editDialog")?.open) $("editDialog").close(); _editingId = null; };

    $("editJobForm").addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!_editingId) return;
      const btn = $("saveBtn"); btn.disabled = true;
      $("editMsg").textContent = "Saving…";
      if (_editingPlatform === "youtube" && $("eMadeForKids").value === "") {
        $("editMsg").textContent = "Choose whether this YouTube video is made for kids.";
        btn.disabled = false;
        return;
      }
      const sa = $("eScheduleAt").value;
      const body = { title: $("eTitle").value.trim() };
      if (_editingPlatform === "youtube") {
        body.description = $("eDescription").value;
        body.hashtags = $("eHashtags").value;
        body.tags = $("eTags").value;
        body.privacy = $("ePrivacy").value;
        body.channelId = $("eChannel").value || null;
        if ($("eMadeForKids").value !== "") body.selfDeclaredMadeForKids = $("eMadeForKids").value === "true";
      } else if (_editingPlatform === "facebook") {
        body.description = $("eDescription").value;
      }
      if (sa) body.scheduleAt = new Date(sa).toISOString(); // browser-local → absolute UTC
      try {
        const res = await api(`${API}/videos/${encodeURIComponent(_editingId)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        const j = await res.json();
        if (!res.ok) throw new Error(j.error || "failed");
        $("editMsg").innerHTML = '<span class="pill done"><span class="dot"></span> saved</span>';
        setTimeout(() => { cancelEdit(); loadJobs(); toast("Upload details updated."); }, 350);
      } catch (e) {
        if (e.message !== "not authenticated") {
          $("editMsg").innerHTML = `<span class="pill failed"><span class="dot"></span> ${escape(e.message)}</span>`;
        }
      }
      btn.disabled = false;
    });
    $("cancelEdit").addEventListener("click", cancelEdit);

    function escape(s) { return String(s || "").replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m])); }

    /* ---- Folder rotation editor (Phase 2) ---- */
    function freqLabel(r) {
      if (r.frequency === "every_n_days") return `Every ${r.intervalN || 1} days @ ${r.timeOfDay}`;
      if (r.frequency === "weekdays") return `Weekdays (${r.weekdays}) @ ${r.timeOfDay}`;
      return `Daily @ ${r.timeOfDay}`;
    }
    async function loadFolders() {
      const res = await api(`${API}/folders`);
      const folders = await res.json();
      const box = $("folders");
      if (!folders.length) { box.innerHTML = '<p class="muted">No watched folders. Add one below.</p>'; return; }
      box.innerHTML = "";
      for (const f of folders) {
        const card = document.createElement("article");
        card.className = "folder-card";
        await renderFolderCard(card, f);
        box.appendChild(card);
      }
    }
    async function renderFolderCard(card, f) {
      const it = await (await api(`${API}/folders/${encodeURIComponent(f.id)}/items`)).json();
      const rules = await (await api(`${API}/folders/${encodeURIComponent(f.id)}/rules`)).json();
      const reach = f.status === "reachable";
      card.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; gap:1rem; flex-wrap:wrap">
          <div>
            <strong>${escape(f.path)}</strong>
            <span class="pill ${reach ? "done" : "failed"}"><span class="dot"></span>${f.status}</span>
            <span class="muted"> · ${f.itemCount} file(s) · scan interval ${f.scanInterval}s</span>
          </div>
          <div style="display:flex; gap:.5rem">
            <button type="button" class="btn-ghost" onclick="rescanFolder('${f.id}')">Rescan</button>
            <button type="button" class="btn-ghost" onclick="openRuleForm('${f.id}', null)">+ Schedule</button>
          </div>
        </div>
        <div class="table-wrap" style="margin-top:.6rem">
          <table style="font-size:.8rem">
            <thead><tr><th>File</th><th>Size</th><th>Hash</th><th>State</th></tr></thead><tbody>
            ${it.map(i => `<tr><td>${escape(i.filename)}</td><td class="muted">${formatBytes(i.sizeBytes)}</td><td class="muted">${escape(i.sha256).slice(0, 12)}…</td><td>${i.status}</td></tr>`).join("")}
            </tbody></table>
        </div>
        <div style="margin-top:.75rem">
          <div class="muted" style="font-size:.72rem; text-transform:uppercase">Schedules (${rules.length})</div>
          ${rules.length ? rules.map(r => ruleRow(f.id, r)).join("") : '<p class="muted" style="margin:0">No schedules yet.</p>'}
        </div>`;
      card.querySelectorAll("[data-rule-slots]").forEach((preview) => {
        renderRotationSlots(preview, preview.dataset.ruleSlots, api, (jobId) => window.openEdit(jobId));
      });
    }
    function ruleRow(folderId, r) {
      const reach = r.channel_id;
      return `<div>
      <div class="rule-row">
        <div>
          <strong>${escape(r.channel_id.slice(0, 8))}</strong>
          <span class="muted"> · ${freqLabel(r)} · ${r.timezone || "UTC"} · ${r.pool_mode}</span>
          ${r.caption_template ? `<span class="muted"> · template: ${escape(r.caption_template)}</span>` : ""}
          <span class="pill ${r.active ? "done" : "deleted"}"><span class="dot"></span>${r.active ? "active" : "paused"}</span>
        </div>
        <div style="display:flex; gap:.4rem">
          <button type="button" class="btn-ghost" onclick="openRuleForm('${folderId}', '${r.id}')">Edit</button>
          <button type="button" class="btn-ghost" onclick="deleteRule('${r.id}')">Delete</button>
        </div>
      </div>
      <div class="rotation-slot-preview" data-rule-slots="${escape(r.id)}" aria-label="Upcoming schedule slots"></div></div>`;
    }
    $("addFolderForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const path = $("folderPath").value.trim();
      const scan = $("folderScanInterval").value;
      const message = $("folderFormMsg");
      const submit = e.currentTarget.querySelector('[type="submit"]');
      message.textContent = "";
      message.classList.remove("error");
      if (!path) {
        message.textContent = "✕ Enter a folder path.";
        message.classList.add("error");
        $("folderPath").focus();
        return;
      }
      submit.disabled = true;
      try {
        const res = await api(`${API}/folders`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path, scanInterval: Number(scan) }) });
        const j = await res.json();
        if (!res.ok) throw new Error(j.error || "could not add folder");
        $("folderPath").value = "";
        $("folders").innerHTML = "Loading…";
        loadFolders();
      } catch (er) {
        message.textContent = `✕ ${er.message}`;
        message.classList.add("error");
      } finally {
        submit.disabled = false;
      }
    });
    $("folderPath").addEventListener("input", () => {
      $("folderFormMsg").textContent = "";
      $("folderFormMsg").classList.remove("error");
    });
    function populateChannels(selectId, chosen) {
      const sel = $(selectId);
      sel.innerHTML = "";
      (window._channels || []).forEach(c => {
        const o = document.createElement("option");
        o.value = c.id;
        o.textContent = `${c.name}${c.active ? "" : " (inactive"}`;
        if (c.id === chosen) o.selected = true;
        sel.appendChild(o);
      });
    }
    window.openRuleForm = function (folderId, ruleId) {
      $("ruleId").value = ruleId || "";
      $("ruleFolderId").value = folderId;
      $("ruleMsg").textContent = "";
      $("ruleForm").reset();
      $("ruleStartDate").value = new Date().toISOString().slice(0, 10);
      populateChannels("ruleChannel", "");
      if (ruleId) {
        api(`${API}/folders/${encodeURIComponent(folderId)}/rules`).then(async (res) => {
          const rules = await res.json();
          const r = rules.find((x) => x.id === ruleId);
          if (!r) return;
          $("ruleChannel").value = r.channelId;
          $("ruleFreq").value = r.frequency;
          $("ruleIntervalN").value = r.intervalN ?? 1;
          $("ruleWeekdays").value = r.weekdays ?? "";
          $("ruleTimeOfDay").value = r.timeOfDay || "09:00";
          $("ruleTimezone").value = r.timezone || "UTC";
          $("ruleStartDate").value = r.startDate ? new Date(r.startDate * 1000).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10);
          $("rulePool").value = r.poolMode;
          $("ruleTemplate").value = r.captionTemplate ?? "";
          $("ruleActive").value = r.active ? "1" : "0";
        });
      }
      $("ruleModal").style.display = "flex";
      $("ruleChannel").focus();
    };
    window.closeRuleForm = function () { $("ruleModal").style.display = "none"; };
    $("ruleCancel").addEventListener("click", () => closeRuleForm());
    $("ruleModal").addEventListener("click", (e) => { if (e.target === $("ruleModal")) closeRuleForm(); });
    $("ruleForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const freq = $("ruleFreq").value;
      const body = {
        channelId: $("ruleChannel").value,
        frequency: freq,
        intervalN: freq === "every_n_days" ? Number($("ruleIntervalN").value) : undefined,
        weekdays: freq === "weekdays" ? $("ruleWeekdays").value : undefined,
        timeOfDay: $("ruleTimeOfDay").value,
        timezone: $("ruleTimezone").value,
        startDate: $("ruleStartDate").value,
        poolMode: $("rulePool").value,
        captionTemplate: $("ruleTemplate").value || undefined,
        active: $("ruleActive").value === "1" ? true : false,
      };
      try {
        let res;
        if ($("ruleId").value) {
          res = await api(`${API}/rules/${encodeURIComponent($("ruleId").value)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        } else {
          res = await api(`${API}/folders/${encodeURIComponent($("ruleFolderId").value)}/rules`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        }
        const j = await res.json();
        if (!res.ok) throw new Error(j.error || "could not save rule");
        closeRuleForm();
        loadFolders();
      } catch (er) { $("ruleMsg").textContent = `✗ ${er.message}`; }
    });
    window.rescanFolder = async function (id) {
      const r = await api(`${API}/folders/${encodeURIComponent(id)}/rescan`, { method: "POST" });
      const j = await r.json();
      loadFolders();
    };
    window.deleteRule = async function (id) {
      if (!(await confirmAction("Stop this schedule rule?", { title: "Stop schedule rule", confirmLabel: "Stop", danger: true }))) return;
      const r = await api(`${API}/rules/${encodeURIComponent(id)}`, { method: "DELETE" });
      if (r.ok) loadFolders();
    };

    // ---- DB Explorer (read-only) ----
    // Read-only table viewer.
    // The table catalog stays visible above the selected table's row viewer.
    window.__explorerTables = [];      // [{ name, rowCount }]
    window.__explorerTable = null;     // currently-viewed table name

    function renderTableTabs() {
      const box = $("explorerTables");
      const tables = window.__explorerTables || [];
      $("explorerTableCount").textContent = `${tables.length} ${tables.length === 1 ? "table" : "tables"}`;
      if (!tables.length) { box.innerHTML = '<div class="explorer-empty">No tables found.</div>'; return; }
      box.innerHTML = tables.map((t) => {
        const count = t.rowCount != null ? Number(t.rowCount).toLocaleString() : "—";
        return `<button type="button" class="cc-btn explorer-table-button ${t.name === window.__explorerTable ? "cc-btn--active" : ""}" aria-pressed="${t.name === window.__explorerTable}" onclick="loadExplorerTable('${escape(t.name)}')"><span>${escape(t.name)}</span><span class="explorer-count">${count}</span></button>`;
      }).join("");
    }

    window.loadExplorerTables = async function () {
      const resBox = $("explorerResult");
      if (!window.__explorerTable) resBox.innerHTML = '<span class="muted">Select a table to view its rows.</span>';
      try {
        const res = await api(`${API}/explorer/tables`);
        const j = await res.json();
        if (!res.ok) throw new Error(j.error || "failed to list tables");
        window.__explorerTables = j.tables || [];
        renderTableTabs();
        // Auto-open the first table so the viewer below is never empty.
        if (!window.__explorerTable && window.__explorerTables[0]) loadExplorerTable(window.__explorerTables[0].name);
      } catch (e) {
        $("explorerTables").innerHTML = `<span class="pill error"><span class="dot"></span> ✗ ${escape(e.message)}</span>`;
      }
    };

    // Browse rows of a single table (read-only; server-side row cap).
    window.loadExplorerTable = async function (name) {
      window.__explorerTable = name;
      renderTableTabs();                       // keep the list on top, highlight active tab
      const resBox = $("explorerResult");
      resBox.innerHTML = '<span class="muted">Loading…</span>';
      try {
        const res = await api(`${API}/explorer/table/${encodeURIComponent(name)}`);
        const j = await res.json();
        if (!res.ok) throw new Error(j.error || "failed");
        renderExplorerResults(j);
      } catch (e) {
        resBox.innerHTML = `<span class="pill error"><span class="dot"></span> ✗ ${escape(e.message)}</span>`;
      }
    };

    function renderExplorerResults(j) {
      const box = $("explorerResult");
      if (!j.columns || !j.columns.length) {
        box.innerHTML = '<div class="explorer-empty">This table has no columns to display.</div>';
        return;
      }
      const rows = j.rows || [];
      let html = `<div class="explorer-result-heading"><h3>${escape(window.__explorerTable || "Table")}</h3><span class="muted">${Number(j.rowCount || 0).toLocaleString()} rows${j.truncated ? " · first 100 shown" : ""}</span></div><div class="explorer-grid-wrap"><table class='explorer-table'><thead><tr>` +
        j.columns.map((c) => `<th>${escape(c)}</th>`).join("") + "</tr></thead><tbody>";
      if (!rows.length) { html += "<tr><td colspan='" + j.columns.length + "' class='explorer-null'>No rows in this table yet.</td></tr>"; }
      else {
        html += rows.map((r) => "<tr>" + j.columns.map((c) => `<td>${r[c] == null ? '<span class="explorer-null">NULL</span>' : escape(r[c])}</td>`).join("") + "</tr>").join("");
      }
      html += "</tbody></table></div>";
      box.innerHTML = html;
    }

    // ---- Auth: profile + logout ----
    async function loadProfile() {
      let j;
      try {
        const response = await api(`${API}/auth/profile`);
        if (!response.ok) return;
        j = await response.json();
      }
      catch (_) { return; } // 401 → already redirected to /login
      const menu = $("userMenu");
      if (!j || typeof j !== "object") {
        menu.textContent = "Account unavailable";
        $("profile").textContent = "Your account could not be loaded. Please sign in again.";
        return;
      }
      menu.innerHTML = `<span class="dot sage"></span><span style="color:var(--color-muted)">Account: ${escape(j.name || j.email)}</span>`;
      $("pName").value = j.name || "";
      $("pEmail").value = j.email || "";
      $("profile").innerHTML = `<span class="pill done"><span class="dot"></span> Signed in</span>
        <div class="muted" style="margin-top:.35rem">Sign-in email: ${escape(j.email)}</div>`;
    }

    $("saveProfile")?.addEventListener("click", async () => {
      const name = $("pName").value.trim();
      const email = $("pEmail").value.trim();
      try {
        const res = await api(`${API}/auth/profile`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, email }) });
        const j = await res.json();
        if (!res.ok) throw new Error(j.error || "failed");
        loadProfile();
        $("profile").innerHTML = `<span class="pill done"><span class="dot"></span> Profile saved</span>
          <div class="muted" style="margin-top:.35rem">Sign-in email: ${escape(j.email)}</div>`;
      } catch (e) { $("profile").innerHTML = `<span class="pill failed"><span class="dot"></span> ${e.message}</span>`; }
    });

    $("logoutBtn")?.addEventListener("click", async () => {
      try {
        const response = await api(`${API}/auth/logout`, { method: "POST" });
        if (!response.ok) throw new Error("Could not sign out. Please try again.");
        window.location.href = "/login";
      } catch (error) {
        if (error.message !== "not authenticated") toast(error.message, "error");
      }
    });


    // "New upload" button scrolls to the schedule form
    $("newUpload")?.addEventListener("click", () => {
      location.hash = "#upload";
    });

    const composeSelectedAccounts = new Set();
    function composeDestinations() {
      return [
        ...(window._channels || []).filter(c => c.active).map(c => ({ key: `youtube:${c.id}`, platform: "youtube", name: c.name })),
        ...(window._instagramAccounts || []).filter(c => c.active).map(c => ({ key: `instagram:${c.id}`, platform: "instagram", name: c.username })),
        ...(window._facebookPages || []).filter(c => c.active).map(c => ({ key: `facebook:${c.id}`, platform: "facebook", name: c.name })),
      ];
    }
    function renderComposeDestinations() {
      const mode = $("composeDestination")?.value;
      if (!mode) return;
      const accounts = composeDestinations();
      const box = $("composeAccounts");
      box.hidden = mode !== "choose";
      box.replaceChildren();
      for (const [platform, title] of [["youtube","YouTube"],["facebook","Facebook Pages"],["instagram","Instagram"]]) {
        const group = document.createElement("fieldset");
        group.style.cssText = "border:1px solid var(--border,#ddd);border-radius:8px;margin:.5rem 0;padding:.6rem";
        const legend = document.createElement("legend");
        legend.textContent = title;
        group.append(legend);
        const entries = accounts.filter(a => a.platform === platform);
        if (!entries.length) {
          const note = document.createElement("span");
          note.className = "muted";
          note.textContent = "No connected accounts";
          group.append(note);
        }
        entries.forEach(account => {
          const label = document.createElement("label");
          label.style.cssText = "display:flex;align-items:center;gap:.5rem;padding:.25rem";
          const input = document.createElement("input");
          input.type = "checkbox";
          input.checked = composeSelectedAccounts.has(account.key);
          input.addEventListener("change", () => {
            if (input.checked) composeSelectedAccounts.add(account.key);
            else composeSelectedAccounts.delete(account.key);
            updateComposeDestinationHint();
          });
          label.append(input, document.createTextNode(account.name));
          group.append(label);
        });
        box.append(group);
      }
      updateComposeDestinationHint();
    }
    function selectedComposeDestinations() {
      const mode = $("composeDestination").value;
      return mode === "auto" ? [] : composeDestinations().filter(a => mode === "all" || composeSelectedAccounts.has(a.key));
    }
    function updateComposeDestinationHint() {
      const mode = $("composeDestination").value;
      const destinations = selectedComposeDestinations();
      const hasYoutube = mode === "auto" || destinations.some(a => a.platform === "youtube");
      $("madeForKids").required = hasYoutube;
      $("madeForKids").closest("div").hidden = !hasYoutube;
      $("composeDestinationHint").textContent = mode === "auto"
        ? "Auto-select uses an available YouTube channel."
        : `${destinations.length} connected account(s) selected. Each video will be queued once per account.`;
    }
    $("composeDestination")?.addEventListener("change", renderComposeDestinations);

    function resetScheduleForm() {
      $("scheduleForm").reset();
      composeSelectedAccounts.clear();
      renderComposeDestinations();
      $("fileList").innerHTML = '<span class="muted">No files chosen.</span>';
      $("videoSelectionCount").textContent = "No files selected";
      fileRows.length = 0;
      $("msg").textContent = "";
    }

    // Show each selected filename once, with its optional publish title below.
    $("videoInput")?.addEventListener("change", () => {
      const list = $("fileList");
      fileRows.length = 0;
      const files = Array.from($("videoInput").files || []);
      $("videoSelectionCount").textContent = files.length
        ? `${files.length} video${files.length === 1 ? "" : "s"} selected`
        : "No files selected";
      if (!files.length) {
        list.innerHTML = '<span class="muted">No files chosen.</span>';
        return;
      }
      list.innerHTML = "";
      for (const f of files) {
        const row = document.createElement("div");
        row.className = "schedule-file";
        const meta = document.createElement("div");
        meta.className = "schedule-file-meta";
        const icon = document.createElement("span");
        icon.className = "schedule-file-icon";
        icon.setAttribute("aria-hidden", "true");
        icon.textContent = "▶";
        const details = document.createElement("div");
        details.style.minWidth = "0";
        const name = document.createElement("span");
        name.className = "schedule-file-name";
        name.textContent = f.name;
        name.title = f.name;
        const size = document.createElement("div");
        size.className = "schedule-file-size";
        size.textContent = formatBytes(f.size);
        details.append(name, size);
        meta.append(icon, details);
        const titleWrap = document.createElement("div");
        titleWrap.className = "schedule-file-title";
        const titleLabel = document.createElement("label");
        titleLabel.className = "field-label";
        titleLabel.textContent = "Video title";
        const inp = document.createElement("input");
        inp.type = "text";
        inp.className = "field";
        inp.placeholder = "Optional — defaults to the file name";
        inp.setAttribute("aria-label", `Video title for ${f.name}`);
        titleWrap.append(titleLabel, inp);
        row.append(meta, titleWrap);
        list.appendChild(row);
        fileRows.push({ file: f, input: inp });
      }
    });

    const videoDropzone = $("videoDropzone");
    ["dragenter", "dragover"].forEach((eventName) => videoDropzone?.addEventListener(eventName, (event) => {
      event.preventDefault();
      videoDropzone.classList.add("is-dragging");
    }));
    ["dragleave", "drop"].forEach((eventName) => videoDropzone?.addEventListener(eventName, (event) => {
      event.preventDefault();
      videoDropzone.classList.remove("is-dragging");
    }));
    videoDropzone?.addEventListener("drop", (event) => {
      const files = Array.from(event.dataTransfer?.files || []).filter((file) => file.type.startsWith("video/"));
      if (!files.length) return;
      const transfer = new DataTransfer();
      files.forEach((file) => transfer.items.add(file));
      $("videoInput").files = transfer.files;
      $("videoInput").dispatchEvent(new Event("change", { bubbles: true }));
    });

    $("scheduleForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = $("submitBtn"); btn.disabled = true; btn.textContent = "Scheduling…";
      $("msg").textContent = "";

      if (!fileRows.length) {
        $("msg").innerHTML = '<span class="pill failed"><span class="dot"></span> ✗ Select at least one video</span>';
        btn.disabled = false; btn.textContent = "Schedule upload(s)";
        return;
      }
      const destinationMode = $("composeDestination").value;
      const destinations = selectedComposeDestinations();
      if (destinationMode !== "auto" && !destinations.length) {
        $("msg").textContent = "Choose at least one connected account.";
        btn.disabled = false; btn.textContent = "Upload";
        return;
      }
      if ((destinationMode === "auto" || destinations.some(a => a.platform === "youtube")) && $("madeForKids").value === "") {
        $("msg").innerHTML = '<span class="pill failed"><span class="dot"></span> ✗ Choose whether the YouTube video is made for kids</span>';
        btn.disabled = false; btn.textContent = "Schedule upload(s)";
        return;
      }

      const data = new FormData();
      const meta = {
        titles: fileRows.map((r) => r.input.value.trim()), // one per file, in order (blank → filename)
        description: $("description").value,
        hashtags: $("hashtags").value,
        tags: $("tags").value,
        category: $("category")?.value || null,
        privacy: $("privacy").value,
        selfDeclaredMadeForKids: $("madeForKids").value === "" ? null : $("madeForKids").value === "true",

      };
      const sa = $("scheduleAt").value;
      if (sa) meta.scheduleAt = new Date(sa).toISOString(); // browser-local → absolute UTC
      const uploads = fileRows.flatMap(row => {
        const targets = destinationMode === "auto" ? [{ platform: "youtube", key: "youtube:" }] : destinations;
        return targets.map(target => {
          const id = target.key.slice(target.platform.length + 1) || null;
          return { file: row.file, item: {
            platform: target.platform,
            format: target.platform === "instagram" ? "reel" : "video",
            title: target.platform === "instagram" ? ($("description").value.trim() || row.input.value.trim() || row.file.name) : (row.input.value.trim() || row.file.name),
            description: $("description").value,
            hashtags: $("hashtags").value, tags: $("tags").value,
            privacy: $("privacy").value, selfDeclaredMadeForKids: meta.selfDeclaredMadeForKids,
            scheduleAt: meta.scheduleAt,
            channelId: target.platform === "youtube" ? id : null,
            instagramAccountId: target.platform === "instagram" ? id : null,
            facebookPageId: target.platform === "facebook" ? id : null,
          }};
        });
      });
      data.append("metadata", JSON.stringify({ items: uploads.map(u => u.item) }));
      uploads.forEach(u => data.append("video", u.file)); // files, in order

      try {
        const res = await api(`${API}/videos`, { method: "POST", body: data });
        const j = await res.json();
        if (!res.ok) throw new Error(j.error || "failed");
        const ids = (j.created || []).map((c) => c.id.slice(0, 8)).join(", ");
        $("msg").innerHTML =
          `<span class="pill done"><span class="dot"></span> ✓ ${j.message} ` +
          `(${j.count} video(s)${ids ? `, ids: ${ids}` : ""})</span>`;
        resetScheduleForm();
        loadJobs();
      } catch (err) {
        $("msg").innerHTML = `<span class="pill failed"><span class="dot"></span> ✗ ${err.message}</span>`;
      } finally {
        btn.disabled = false; btn.textContent = "Schedule upload(s)";
      }
    });

    $("bulkUploadForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const button = $("bulkSubmitBtn");
      const message = $("bulkMsg");
      message.textContent = "";
      const selectedRows = bulkFileRows.filter((entry) => entry.selected);
      if (!selectedRows.length) {
        message.textContent = "Select at least one video to schedule.";
        return;
      }
      if (selectedRows.some((entry) => entry.scheduleMode === "scheduled" && !entry.scheduleAt)) {
        const unscheduled = selectedRows.find((entry) => entry.scheduleMode === "scheduled" && !entry.scheduleAt);
        message.textContent = `Choose a schedule date and time for ${unscheduled.file.name}.`;
        return;
      }
      for (const entry of selectedRows) {
        const platforms = entry.platformOverride
          ? [entry.platform]
          : (window.bulkTargetPlatforms?.length ? window.bulkTargetPlatforms : [entry.platform]);
        const title = entry.title.trim() || entry.file.name;
        if (platforms.some((target) => target.startsWith("youtube:")) && title.length > 100) {
          message.textContent = `YouTube title for ${entry.file.name} is ${title.length} characters; shorten it to 100 or fewer.`;
          return;
        }
        for (const target of platforms) {
          const [platform] = target.split(":");
          if (!isCaptionWithinLimit(platform, entry.description, window.bulkDefaults.hashtags)) {
            const max = platform === "youtube" ? "5,000 characters including hashtags" : "2,200 characters";
            message.textContent = `${platform === "youtube" ? "YouTube description" : "Instagram caption"} for ${entry.file.name} exceeds ${max}.`;
            return;
          }
        }
      }
      const items = selectedRows.map((entry) => {
        const [platform, format] = entry.platform.split(":");
        const item = {
          platform,
          format,
          title: entry.title.trim() || entry.file.name,
          description: platform === "youtube" ? entry.description : "",
          caption: platform === "instagram" ? entry.description : undefined,
          channelId: entry.channelId || null,
          instagramAccountId: entry.instagramAccountId || null,
          facebookPageId: entry.facebookPageId || null,
          privacy: entry.privacy,
        };
        if (entry.scheduleMode === "scheduled") {
          const scheduledTime = new Date(entry.scheduleAt);
          if (Number.isNaN(scheduledTime.getTime())) return null;
          item.scheduleAt = scheduledTime.toISOString();
        }
        return item;
      });
      if (items.some((item) => item === null)) {
        message.textContent = "One or more selected videos have an invalid schedule time.";
        return;
      }
      // Expand selected platform × compatible account combinations into jobs.
      // Pair every generated metadata item with its own file as required by API.
      const selectedAccounts = [...window.bulkTargetIds];
      const selectedPlatforms = window.bulkTargetPlatforms;
      const itemsForSubmit = [];
      const filesForSubmit = [];
      items.forEach((item, index) => {
        const entry = selectedRows[index];
        const platforms = entry.platformOverride
          ? [entry.platform]
          : (selectedPlatforms?.length ? selectedPlatforms : [`${item.platform}:${item.format}`]);
        platforms.forEach((target) => {
          const [platform, format] = target.split(":");
          if (platform === "youtube") {
            const channels = selectedAccounts.filter((id) => id.startsWith("youtube:")).map((id) => id.slice("youtube:".length));
            const destinations = entry.channelOverride ? [entry.channelId] : channels.length ? channels : [entry.channelId || null];
            destinations.forEach((channelId) => {
              itemsForSubmit.push({ ...item, platform, format, title: entry.title.trim() || entry.file.name, description: entry.description, hashtags: normalizeHashtags(window.bulkDefaults.hashtags), tags: window.bulkDefaults.tags, caption: undefined, privacy: entry.privacyOverride ? entry.privacy : window.bulkDefaults.privacy, selfDeclaredMadeForKids: window.bulkDefaults.madeForKids === "" ? null : window.bulkDefaults.madeForKids === "true", channelId, instagramAccountId: null, facebookPageId: null });
              filesForSubmit.push(entry.file);
            });
          } else if (platform === "instagram") {
            const accounts = selectedAccounts.filter((id) => id.startsWith("instagram:")).map((id) => id.slice("instagram:".length));
            const destinations = entry.accountOverride ? [entry.instagramAccountId] : accounts.length ? accounts : [entry.instagramAccountId || null];
            destinations.forEach((instagramAccountId) => {
              itemsForSubmit.push({ ...item, platform, format, title: entry.title.trim() || entry.file.name, description: "", caption: entry.description, privacy: entry.privacyOverride ? entry.privacy : window.bulkDefaults.privacy, channelId: null, instagramAccountId, facebookPageId: null });
              filesForSubmit.push(entry.file);
            });
          } else if (platform === "facebook") {
            const pages = selectedAccounts.filter((id) => id.startsWith("facebook:")).map((id) => id.slice("facebook:".length));
            const destinations = entry.facebookPageOverride ? [entry.facebookPageId] : pages.length ? pages : [entry.facebookPageId || null];
            destinations.forEach((facebookPageId) => {
              itemsForSubmit.push({ ...item, platform, format, title: entry.title.trim() || entry.file.name, description: entry.description, caption: undefined, privacy: entry.privacyOverride ? entry.privacy : window.bulkDefaults.privacy, channelId: null, instagramAccountId: null, facebookPageId });
              filesForSubmit.push(entry.file);
            });
          }
        });
      });
      if (itemsForSubmit.some((item) => item.platform === "instagram" && !item.instagramAccountId)) {
        message.textContent = "Select at least one Instagram account for Reel uploads.";
        return;
      }
      if (itemsForSubmit.some((item) => item.platform === "facebook" && !item.facebookPageId)) {
        message.textContent = "Select at least one Facebook Page for video uploads.";
        return;
      }
      if (!itemsForSubmit.length) {
        message.textContent = "Choose at least one publishing destination.";
        return;
      }
      if (itemsForSubmit.some((item) => item.platform === "youtube" && item.selfDeclaredMadeForKids === null)) {
        message.textContent = "Choose whether each YouTube upload is made for kids.";
        return;
      }
      const data = new FormData();
      const metadata = {
        items: itemsForSubmit,
      };
      data.append("metadata", JSON.stringify(metadata));
      filesForSubmit.forEach((file) => data.append("video", file));
      button.disabled = true;
      button.textContent = "Scheduling…";
      try {
        const response = await api(`${API}/videos`, { method: "POST", body: data });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Could not queue uploads");
        const scheduledCount = result.created.filter((item) => item.scheduledAt > Math.floor(Date.now() / 1000)).length;
        const immediateCount = result.created.length - scheduledCount;
        const parts = [];
        if (scheduledCount) parts.push(`${scheduledCount} scheduled`);
        if (immediateCount) parts.push(`${immediateCount} added to queue`);
        message.textContent = `Added ${result.created.length} upload${result.created.length === 1 ? "" : "s"} to the queue${parts.length ? ` · ${parts.join(", ")}` : ""}. View the Queue to check upload times.`;
        const selectedFiles = new Set(selectedRows.map((entry) => entry.file));
        for (let index = bulkFileRows.length - 1; index >= 0; index--) {
          const entry = bulkFileRows[index];
          if (selectedFiles.has(entry.file)) {
            URL.revokeObjectURL(entry.previewUrl);
            bulkFileRows.splice(index, 1);
          }
        }
        renderBulkRows();
        loadJobs();
      } catch (error) {
        message.textContent = error.message;
      } finally {
        button.disabled = false;
        updateBulkSelection();
      }
    });

    initHomeWorkspace();
    initSettingsWorkspace();
    initLibraryWorkspace({
      loadYoutube: () => window.loadInsights(),
      loadFacebook: () => window.loadFacebookInsights(),
      loadInstagram: () => window.loadInstagramInsights(),
    });
    initConnectionsWorkspace(loadChannels);
    window.renderScheduleCalendar = initScheduleWorkspace({
      getJobs: () => appState.jobs,
      onEdit: (id) => window.openEdit(id),
    });
    window.loadJobs = loadJobs;

    loadProfile();
    loadChannels().then(() => { renderBulkRows(); loadInstagramAccounts(); loadFacebookPages(); });
    loadHealth();
    loadJobs();
    const FOLDER_AUTO_REFRESH_KEY = "castline-folder-auto-refresh";
    const folderAutoRefresh = $("folderAutoRefresh");
    folderAutoRefresh.checked = localStorage.getItem(FOLDER_AUTO_REFRESH_KEY) !== "disabled";
    let folderRefreshTimer = null;
    const syncFolderAutoRefresh = () => {
      if (folderRefreshTimer) {
        clearInterval(folderRefreshTimer);
        folderRefreshTimer = null;
      }
      if (folderAutoRefresh.checked) {
        folderRefreshTimer = setInterval(() => {
          if (document.visibilityState === "visible" && location.hash === "#rotation") loadFolders();
        }, 5000);
        localStorage.setItem(FOLDER_AUTO_REFRESH_KEY, "enabled");
      } else {
        localStorage.setItem(FOLDER_AUTO_REFRESH_KEY, "disabled");
      }
    };
    folderAutoRefresh.addEventListener("change", syncFolderAutoRefresh);
    syncFolderAutoRefresh();
    // Poll local job rows only while the visible Studio Desk has active work.
    // This does not call any YouTube API; the worker owns all platform requests.
    setInterval(() => {
      updateDashboardCountdowns();
      const activeWork = (window._jobs || []).some((job) => ["pending", "processing", "uploading"].includes(job.status));
      if (document.visibilityState === "visible" && location.hash === "#desk" && activeWork) loadJobs();
    }, 30000);
    let focusTicking = false;
    const refreshOnFocus = () => {
      if (!focusTicking) {
        focusTicking = true;
        if (location.hash === "#desk") loadJobs();
        loadChannels();
        setTimeout(() => (focusTicking = false), 1500);
      }
    };
    window.addEventListener("focus", refreshOnFocus);
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && location.hash === "#desk") refreshOnFocus(); });
    if (location.hash === "#rotation") loadFolders();
    if (location.hash === "#explorer") loadExplorerTables();
    window.addEventListener("hashchange", () => {
      if (location.hash === "#rotation") loadFolders();
      if (location.hash === "#explorer") loadExplorerTables();
    });
