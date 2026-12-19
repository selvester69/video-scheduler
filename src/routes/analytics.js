import { Router } from "express";
import { google } from "googleapis";
import { db } from "../db.js";
import { oauthClientForChannel } from "../services/youtube-auth.js";
import { getFacebookVideoInsights, listFacebookPublishedVideos } from "../services/facebook.js";
import { getInstagramMediaInsights } from "../services/instagram.js";

const router = Router();
const RANGE_DAYS = new Set([7, 28, 90]);

router.use((_req, res, next) => {
  res.set("Cache-Control", "no-store, no-cache, must-revalidate");
  next();
});

function dateString(date) {
  return date.toISOString().slice(0, 10);
}

function errorReason(error) {
  const status = error?.response?.status || error?.code;
  const message = error?.response?.data?.error?.message || error?.message || "Could not load analytics";
  const reason = String(error?.response?.data?.error?.errors?.[0]?.reason || error?.response?.data?.error?.status || "").toLowerCase();
  if (["accessnotconfigured", "servicedisabled", "service_disabled"].includes(reason) ||
      /youtube analytics api has not been used|api has not been used|is disabled/i.test(String(message))) {
    return { code: "api_disabled", message: "The YouTube Analytics API is disabled for this Google Cloud project. Enable it, wait a few minutes, then refresh." };
  }
  if (["insufficientpermissions", "autherror", "invalidcredentials", "forbidden"].includes(reason) || Number(status) === 401 ||
      (Number(status) === 403 && /does not have permission|permission denied|analytics.*access/i.test(String(message))) ||
      /insufficient authentication scopes|insufficient permission/i.test(String(message))) {
    return { code: "reauthorize", message: "This channel’s Google authorization does not include YouTube Analytics read access. Reconnect it and approve the requested access." };
  }
  return { code: "unavailable", message };
}

router.get("/youtube", async (req, res) => {
  const days = Number(req.query.days || 28);
  if (!RANGE_DAYS.has(days)) return res.status(400).json({ error: "days must be 7, 28, or 90" });

  const requestedChannel = String(req.query.channelId || "");
  const channels = await db.prepare(
    `SELECT id, name, active, access_token, refresh_token, token_expires_at FROM channels WHERE active = 1 ORDER BY name`
  ).all();
  const selected = requestedChannel ? channels.filter((channel) => channel.id === requestedChannel) : channels;
  if (requestedChannel && !selected.length) return res.status(404).json({ error: "YouTube channel not found or inactive" });

  const end = new Date();
  end.setUTCHours(0, 0, 0, 0);
  end.setUTCDate(end.getUTCDate() - 1); // YouTube reports can lag; use the last complete day.
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - days + 1);
  const startDate = dateString(start);
  const endDate = dateString(end);

  const reports = await Promise.all(selected.map(async (channel) => {
    try {
      const analytics = google.youtubeAnalytics({ version: "v2", auth: oauthClientForChannel(channel) });
      const response = await analytics.reports.query({
        ids: "channel==MINE",
        startDate,
        endDate,
        metrics: "views,comments,likes,subscribersGained,estimatedMinutesWatched",
        dimensions: "day",
        sort: "day",
      });
      const rows = (response.data.rows || []).map((row) => ({
        date: row[0],
        views: Number(row[1] || 0),
        comments: Number(row[2] || 0),
        likes: Number(row[3] || 0),
        subscribers: Number(row[4] || 0),
        watchMinutes: Number(row[5] || 0),
      }));
      return {
        id: channel.id,
        name: channel.name,
        available: true,
        totals: rows.reduce((total, row) => ({
          views: total.views + row.views,
          comments: total.comments + row.comments,
          likes: total.likes + row.likes,
          subscribers: total.subscribers + row.subscribers,
          watchMinutes: total.watchMinutes + row.watchMinutes,
        }), { views: 0, comments: 0, likes: 0, subscribers: 0, watchMinutes: 0 }),
        daily: rows,
      };
    } catch (error) {
      const diagnostic = errorReason(error);
      return { id: channel.id, name: channel.name, available: false, error: diagnostic.message, errorCode: diagnostic.code };
    }
  }));

  const totals = reports.reduce((total, report) => {
    if (!report.available) return total;
    for (const metric of Object.keys(total)) total[metric] += report.totals[metric];
    return total;
  }, { views: 0, comments: 0, likes: 0, subscribers: 0, watchMinutes: 0 });

  const daily = new Map();
  reports.filter((report) => report.available).forEach((report) => {
    report.daily.forEach((row) => {
      const aggregate = daily.get(row.date) || { date: row.date, views: 0, comments: 0 };
      aggregate.views += row.views;
      aggregate.comments += row.comments;
      daily.set(row.date, aggregate);
    });
  });

  res.json({
    provider: "youtube",
    days,
    startDate,
    endDate,
    totals,
    daily: [...daily.values()].sort((a, b) => a.date.localeCompare(b.date)),
    channels: reports,
    availableChannelCount: reports.filter((report) => report.available).length,
  });
});

router.get("/facebook", async (req, res) => {
  const days = Number(req.query.days || 28);
  if (!RANGE_DAYS.has(days)) return res.status(400).json({ error: "days must be 7, 28, or 90" });

  const requestedPageId = String(req.query.pageId || "");
  const pages = await db.prepare(
    `SELECT id, name, access_token FROM facebook_pages WHERE active = 1 ORDER BY name`
  ).all();
  const selectedPages = requestedPageId ? pages.filter((page) => page.id === requestedPageId) : pages;
  if (requestedPageId && !selectedPages.length) {
    return res.status(404).json({ error: "Facebook Page not found or inactive" });
  }

  const end = new Date();
  end.setUTCHours(0, 0, 0, 0);
  end.setUTCDate(end.getUTCDate() - 1);
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - days + 1);
  const startDate = dateString(start);
  const endDate = dateString(end);
  const since = Math.floor(start.getTime() / 1000);
  const until = Math.floor(end.getTime() / 1000) + 86400;

  // Read the connected Page library so videos published outside Castline are included.
  const publishedVideos = [];
  const listingErrors = new Map();
  let listingTruncated = false;
  for (const page of selectedPages) {
    let cursor = "";
    const seen = new Set();
    for (let pageNumber = 0; pageNumber < 10; pageNumber++) {
      try {
        const result = await listFacebookPublishedVideos(page, cursor);
        for (const video of result.items) {
          const published = Date.parse(video.publishedAt);
          if (Number.isFinite(published) && published >= since * 1000 && published < until * 1000) {
            publishedVideos.push({ job_id: video.id, video_id: video.id, title: video.title,
              permalink: video.url, page_id: page.id, published_at: Math.floor(published / 1000) });
          }
        }
        if (!result.nextCursor || seen.has(result.nextCursor)) break;
        seen.add(result.nextCursor);
        cursor = result.nextCursor;
        if (pageNumber === 9) listingTruncated = true;
      } catch (error) {
        listingErrors.set(page.id, error.message || "Could not load Page videos");
        break;
      }
    }
  }
  publishedVideos.sort((a, b) => b.published_at - a.published_at);

  const byPage = new Map(selectedPages.map((page) => [page.id, {
    id: page.id,
    name: page.name,
    available: true,
    videos: [],
    error: listingErrors.get(page.id) || null,
  }]));
  const selectedVideos = publishedVideos.filter((video) => byPage.has(video.page_id)).slice(0, 100);

  for (let index = 0; index < selectedVideos.length; index += 5) {
    await Promise.all(selectedVideos.slice(index, index + 5).map(async (video) => {
      const page = selectedPages.find((item) => item.id === video.page_id);
      const report = byPage.get(video.page_id);
      try {
        const views = await getFacebookVideoInsights(video.video_id, page.access_token);
        report.videos.push({
          id: video.job_id,
          title: video.title,
          videoId: video.video_id,
          permalink: video.permalink,
          publishedAt: video.published_at,
          views,
          available: true,
        });
      } catch (error) {
        const permissionError = [10, 200].includes(Number(error.code))
          || /permission|insight|#10\b|#200\b/i.test(error.message || "");
        report.videos.push({
          id: video.job_id,
          title: video.title,
          videoId: video.video_id,
          permalink: video.permalink,
          publishedAt: video.published_at,
          views: null,
          available: false,
          error: permissionError
            ? "Grant the Meta read_insights permission, then reconnect this Facebook Page."
            : error.message,
        });
      }
    }));
  }

  const reports = [...byPage.values()].map((page) => {
    page.videos.sort((a, b) => Number(b.publishedAt) - Number(a.publishedAt));
    const availableVideos = page.videos.filter((video) => video.available);
    const unavailableVideos = page.videos.filter((video) => !video.available);
    return {
      ...page,
      available: !page.error && (page.videos.length === 0 || availableVideos.length > 0),
      totals: {
        videos: page.videos.length,
        views: availableVideos.reduce((sum, video) => sum + video.views, 0),
      },
      partial: unavailableVideos.length > 0 && availableVideos.length > 0,
      errors: [...(page.error ? [{ title: "Page videos", error: page.error }] : []), ...unavailableVideos.map((video) => ({ title: video.title, error: video.error }))],
    };
  });

  res.json({
    provider: "facebook",
    truncated: listingTruncated || publishedVideos.length > 100,
    days,
    startDate,
    endDate,
    metricScope: "Lifetime views for Facebook videos published during the selected date range.",
    totals: reports.reduce((total, page) => {
      if (page.available) {
        total.videos += page.totals.videos;
        total.views += page.totals.views;
      }
      return total;
    }, { videos: 0, views: 0 }),
    pages: reports,
    availablePageCount: reports.filter((page) => page.available).length,
    truncated: publishedVideos.filter((video) => byPage.has(video.page_id)).length > selectedVideos.length,
  });
});

router.get("/instagram", async (req, res) => {
  const days = Number(req.query.days || 28);
  if (!RANGE_DAYS.has(days)) return res.status(400).json({ error: "days must be 7, 28, or 90" });

  const requestedAccountId = String(req.query.accountId || "");
  const accounts = await db.prepare(
    `SELECT id, username, access_token, token_expires_at
      FROM instagram_accounts WHERE active = 1 ORDER BY username`
  ).all();
  const selectedAccounts = requestedAccountId
    ? accounts.filter((account) => account.id === requestedAccountId)
    : accounts;
  if (requestedAccountId && !selectedAccounts.length) {
    return res.status(404).json({ error: "Instagram account not found or inactive" });
  }

  const end = new Date();
  end.setUTCHours(0, 0, 0, 0);
  end.setUTCDate(end.getUTCDate() - 1);
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - days + 1);
  const startDate = dateString(start);
  const endDate = dateString(end);
  const since = Math.floor(start.getTime() / 1000);
  const until = Math.floor(end.getTime() / 1000) + 86400;

  const publishedReels = await db.prepare(
    `SELECT jobs.id AS job_id, jobs.title, instagram_uploads.instagram_media_id AS media_id,
        instagram_uploads.permalink, instagram_uploads.created_at AS published_at,
        jobs.instagram_account_id AS account_id
      FROM jobs
      JOIN instagram_uploads ON instagram_uploads.job_id = jobs.id
      WHERE jobs.platform = 'instagram' AND jobs.status = 'done'
        AND instagram_uploads.created_at >= @since AND instagram_uploads.created_at < @until
        AND jobs.instagram_account_id IS NOT NULL
      ORDER BY instagram_uploads.created_at DESC`
  ).all({ since, until });

  const byAccount = new Map(selectedAccounts.map((account) => [account.id, {
    id: account.id,
    username: account.username,
    reels: [],
  }]));
  const filteredReels = publishedReels.filter((reel) => byAccount.has(reel.account_id));
  const selectedReels = filteredReels.slice(0, 100);

  for (let index = 0; index < selectedReels.length; index += 5) {
    await Promise.all(selectedReels.slice(index, index + 5).map(async (reel) => {
      const account = selectedAccounts.find((item) => item.id === reel.account_id);
      const report = byAccount.get(reel.account_id);
      try {
        const insights = await getInstagramMediaInsights(reel.media_id, account);
        report.reels.push({
          id: reel.job_id,
          title: reel.title,
          mediaId: reel.media_id,
          permalink: reel.permalink,
          publishedAt: reel.published_at,
          insights,
          available: true,
        });
      } catch (error) {
        const permissionError = [10, 200].includes(Number(error.code))
          || /permission|insight|#10\b|#200\b/i.test(error.message || "");
        report.reels.push({
          id: reel.job_id,
          title: reel.title,
          mediaId: reel.media_id,
          permalink: reel.permalink,
          publishedAt: reel.published_at,
          insights: null,
          available: false,
          error: permissionError
            ? "Grant instagram_business_manage_insights, then reconnect this Instagram account."
            : error.message,
        });
      }
    }));
  }

  const metricTotals = {
    views: 0,
    reach: 0,
    likes: 0,
    comments: 0,
    saves: 0,
    shares: 0,
    interactions: 0,
  };
  const metricCounts = Object.fromEntries(Object.keys(metricTotals).map((key) => [key, 0]));
  const reports = [...byAccount.values()].map((account) => {
    account.reels.sort((a, b) => Number(b.publishedAt) - Number(a.publishedAt));
    const availableReels = account.reels.filter((reel) => reel.available);
    for (const reel of availableReels) {
      const metrics = reel.insights;
      for (const [key, metricName] of [
        ["views", "views"],
        ["reach", "reach"],
        ["likes", "likes"],
        ["comments", "comments"],
        ["saves", "saved"],
        ["shares", "shares"],
        ["interactions", "total_interactions"],
      ]) {
        if (Number.isFinite(metrics[metricName])) {
          metricTotals[key] += metrics[metricName];
          metricCounts[key] += 1;
        }
      }
    }
    return {
      ...account,
      available: account.reels.length === 0 || availableReels.length > 0,
      errors: account.reels.filter((reel) => !reel.available)
        .map((reel) => ({ title: reel.title, error: reel.error })),
    };
  });
  for (const key of Object.keys(metricTotals)) {
    if (metricCounts[key] === 0) metricTotals[key] = null;
  }

  res.json({
    provider: "instagram",
    days,
    startDate,
    endDate,
    metricScope: "Lifetime Reel insights for Reels published through this app during the selected date range.",
    totals: { reels: selectedReels.length, ...metricTotals },
    accounts: reports,
    availableAccountCount: reports.filter((account) => account.reels.some((reel) => reel.available)).length,
    truncated: filteredReels.length > selectedReels.length,
  });
});

export default router;
