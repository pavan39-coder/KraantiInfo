import Article from "../models/Article.js";
import { findEditorialImage } from "./EditorialImageFinder.js";

const BLOGGER_API = "https://www.googleapis.com/blogger/v3";
const TOKEN_URL = "https://oauth2.googleapis.com/token";

let cachedAccessToken = "";
let accessTokenExpiresAt = 0;

export function isBloggerPublishingEnabled() {
  return process.env.BLOGGER_AUTO_PUBLISH_ENABLED === "true";
}

export function isBloggerConfigured() {
  return Boolean(
    process.env.BLOGGER_BLOG_ID &&
    process.env.BLOGGER_CLIENT_ID &&
    process.env.BLOGGER_CLIENT_SECRET &&
    process.env.BLOGGER_REFRESH_TOKEN
  );
}

function escapeHtml(value = "") {
  return String(value).replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

function renderArticleVideo(value = "", title = "Article video") {
  let url;
  try {
    url = new URL(value);
  } catch {
    return "";
  }
  if (url.protocol !== "https:") return "";

  const host = url.hostname.toLowerCase();
  let embedUrl = "";
  if (["youtu.be", "www.youtube.com", "youtube.com", "m.youtube.com", "youtube-nocookie.com", "www.youtube-nocookie.com"].includes(host)) {
    const parts = url.pathname.split("/").filter(Boolean);
    const videoId = host === "youtu.be"
      ? parts[0]
      : url.searchParams.get("v") || (/(?:embed|shorts|live)\//.test(url.pathname) ? parts.at(-1) : "");
    if (/^[a-zA-Z0-9_-]{6,20}$/.test(videoId || "")) {
      embedUrl = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(videoId)}`;
    }
  } else if (["vimeo.com", "www.vimeo.com", "player.vimeo.com"].includes(host)) {
    const videoId = url.pathname.split("/").filter(Boolean).find(part => /^\d{6,12}$/.test(part));
    if (videoId) embedUrl = `https://player.vimeo.com/video/${encodeURIComponent(videoId)}`;
  }

  if (!embedUrl) return `<p><a href="${escapeHtml(url.href)}" rel="nofollow noopener noreferrer">Watch the original video</a></p>`;
  return `<figure class="article-video"><iframe src="${escapeHtml(embedUrl)}" title="${escapeHtml(title)}" width="560" height="315" loading="lazy" style="width:100%;max-width:560px;aspect-ratio:16/9" referrerpolicy="strict-origin-when-cross-origin" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowfullscreen></iframe></figure>`;
}

function getSyncLabel(articleId) {
  return `kraantiinfo-article-${String(articleId).replace(/[^a-zA-Z0-9_-]/g, "")}`;
}

export function buildBloggerContent(article, articleUrl = "") {
  const paragraphs = String(article.body || article.summary || "")
    .split(/\n\s*\n/)
    .map(paragraph => paragraph.trim())
    .filter(Boolean)
    .map(paragraph => {
      const heading = paragraph.match(/^(#{1,3})\s+(.+)$/);
      if (heading) {
        const level = heading[1].length === 3 ? "h3" : "h2";
        return `<${level}>${escapeHtml(heading[2])}</${level}>`;
      }
      return `<p>${escapeHtml(paragraph).replace(/\n/g, "<br>")}</p>`;
    })
    .join("\n");
  const imageUrl = /^https:\/\//i.test(article.image || "") ? article.image : "";
  const image = imageUrl
    ? `<p style="margin:1rem 0;text-align:center"><img src="${escapeHtml(imageUrl)}" alt="${escapeHtml(article.imageAlt || article.title)}" style="display:block;width:auto;max-width:100%;max-height:480px;height:auto;object-fit:contain;margin:0 auto" /></p>`
    : "";
  const imageAttributionUrl = /^https:\/\//i.test(article.imageAttributionUrl || "") ? article.imageAttributionUrl : "";
  const imageLicenseUrl = /^https:\/\//i.test(article.imageLicenseUrl || "") ? article.imageLicenseUrl : "";
  const imageCreditText = escapeHtml(article.imageCredit || "Image credit");
  const imageLicenseText = escapeHtml(article.imageLicense || "");
  const imageCredits = image
    ? `<p><small>Image: ${imageAttributionUrl ? `<a href="${escapeHtml(imageAttributionUrl)}" rel="nofollow noopener">${imageCreditText}</a>` : imageCreditText}${imageLicenseText ? ` (${imageLicenseUrl ? `<a href="${escapeHtml(imageLicenseUrl)}" rel="nofollow noopener">${imageLicenseText}</a>` : imageLicenseText})` : ""}</small></p>`
    : "";
  const video = renderArticleVideo(article.videoUrl, article.title || "Article video");
  const sourceUrl = /^https:\/\//i.test(article.sourceUrl || "") ? article.sourceUrl : "";
  const source = sourceUrl
    ? `<p><strong>Reporting source:</strong> <a href="${escapeHtml(sourceUrl)}" rel="nofollow noopener">${escapeHtml(article.sourceName || "Original source")}</a></p>`
    : "";
  const KraantiInfo = articleUrl
    ? `<p><small>Read the full report on <a href="${escapeHtml(articleUrl)}">KraantiInfo</a>.</small></p>`
    : "";
  const disclosure = article.autoPublished
    ? "<p><small>This AI-assisted report was automatically published from attributed source material and has not been independently verified.</small></p>"
    : "";
  return [
    `<p><em>${escapeHtml(article.summary || "")}</em></p>`, image, imageCredits, paragraphs, video,
    source, disclosure, KraantiInfo
  ].filter(Boolean).join("\n");
}

async function getAccessToken() {
  if (cachedAccessToken && Date.now() < accessTokenExpiresAt - 60_000) return cachedAccessToken;
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: process.env.BLOGGER_CLIENT_ID,
      client_secret: process.env.BLOGGER_CLIENT_SECRET,
      refresh_token: process.env.BLOGGER_REFRESH_TOKEN,
      grant_type: "refresh_token"
    }),
    signal: AbortSignal.timeout(15_000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.access_token) {
    cachedAccessToken = "";
    accessTokenExpiresAt = 0;
    throw new Error(`Google OAuth token refresh failed (${response.status}): ${data.error_description || data.error || "Check Blogger OAuth credentials."}`);
  }
  cachedAccessToken = data.access_token;
  accessTokenExpiresAt = Date.now() + Number(data.expires_in || 3600) * 1000;
  return cachedAccessToken;
}

async function bloggerRequest(path, options = {}) {
  const accessToken = await getAccessToken();
  const response = await fetch(`${BLOGGER_API}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      ...options.headers
    },
    signal: AbortSignal.timeout(20_000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = data.error?.message || `Blogger API request failed (${response.status}).`;
    throw new Error(message.slice(0, 500));
  }
  return data;
}

async function findExistingPost(blogId, label) {
  const query = new URLSearchParams({ labels: label, status: "live", maxResults: "10", fetchBodies: "false" });
  const data = await bloggerRequest(`/blogs/${encodeURIComponent(blogId)}/posts?${query}`);
  return data.items?.find(post => post.labels?.includes(label)) || null;
}

function articleUrl(article) {
  const base = (process.env.PUBLIC_SITE_URL || "https://kraantiinfo.vercel.app").replace(/\/$/, "");
  return `${base}/?article=${encodeURIComponent(String(article._id))}`;
}

export async function publishArticleToBlogger(article, { force = false } = {}) {
  if (!isBloggerPublishingEnabled()) return { status: "disabled", message: "Blogger auto-publishing is disabled." };
  if (!isBloggerConfigured()) return { status: "not_configured", message: "Blogger OAuth credentials and BLOGGER_BLOG_ID are not configured." };
  if (article.status !== "published") throw new Error("Only KraantiInfo articles already published to the site can be sent to Blogger.");
  if (!article._id) throw new Error("The published article must have a database ID before Blogger sync.");
  if (article.bloggerSync?.status === "published" && article.bloggerSync?.postId && !force) {
    return { status: "published", postId: article.bloggerSync.postId, postUrl: article.bloggerSync.postUrl };
  }

  const label = article.bloggerSync?.label || getSyncLabel(article._id);
  // Keep Blogger labels to stable values accepted by its API. Model-generated
  // SEO phrases have caused generic INVALID_ARGUMENT failures on posts.insert.
  const labels = [...new Set([
    "KraantiInfo",
    article.category,
    label
  ].map(value => String(value || "").trim()).filter(Boolean))];
  article.bloggerSync = {
    status: "pending",
    postId: article.bloggerSync?.postId || "",
    postUrl: article.bloggerSync?.postUrl || "",
    label,
    lastAttemptAt: new Date(),
    error: ""
  };
  await article.save();

  try {
    const blogId = process.env.BLOGGER_BLOG_ID;
    if (force) {
      const image = await findEditorialImage({
        title: article.title,
        description: `${article.summary || ""} ${article.category || ""}`,
        imageUrl: ""
      }, article.tags || []);
      if (!image?.url) {
        throw new Error("No reusable landscape image was found, so the Blogger hero was left unchanged.");
      }
      article.image = image.url;
      article.imageAlt = article.title;
      article.imageCredit = image.credit;
      article.imageAttributionUrl = image.attributionUrl;
      article.imageLicense = image.license;
      article.imageLicenseUrl = image.licenseUrl;
      await article.save();
    }
    // Blogger labels provide an idempotency key so a retry after a network timeout
    // can find a post that Google created even if its first response was lost.
    let post = article.bloggerSync?.postId
      ? await bloggerRequest(`/blogs/${encodeURIComponent(blogId)}/posts/${encodeURIComponent(article.bloggerSync.postId)}?fetchBody=false`)
      : await findExistingPost(blogId, label);
    if (post && force) {
      post = await bloggerRequest(`/blogs/${encodeURIComponent(blogId)}/posts/${encodeURIComponent(post.id)}`, {
        method: "PATCH",
        body: JSON.stringify({
          kind: "blogger#post",
          id: post.id,
          blog: { id: blogId },
          title: article.title,
          content: buildBloggerContent(article, articleUrl(article)),
          labels
        })
      });
    } else if (!post) {
      post = await bloggerRequest(`/blogs/${encodeURIComponent(blogId)}/posts?isDraft=false`, {
        method: "POST",
        body: JSON.stringify({
          kind: "blogger#post",
          blog: { id: blogId },
          title: article.title,
          content: buildBloggerContent(article, articleUrl(article)),
          labels
        })
      });
    }
    if (!post.id) throw new Error("Blogger did not return a post ID.");
    article.bloggerSync = { status: "published", postId: post.id, postUrl: post.url || "", label, lastAttemptAt: new Date(), error: "" };
    await article.save();
    return { status: "published", postId: post.id, postUrl: post.url || "" };
  } catch (error) {
    article.bloggerSync = { status: "failed", postId: article.bloggerSync?.postId || "", postUrl: article.bloggerSync?.postUrl || "", label, lastAttemptAt: new Date(), error: error.message.slice(0, 500) };
    await article.save();
    throw error;
  }
}

export async function retryFailedBloggerArticles({ limit = 25 } = {}) {
  if (!isBloggerPublishingEnabled() || !isBloggerConfigured()) {
    return { enabled: false, attempted: 0, published: 0, failed: 0 };
  }
  const articles = await Article.find({ status: "published", "bloggerSync.status": "failed" })
    .sort({ "bloggerSync.lastAttemptAt": 1 })
    .limit(Math.min(Math.max(Number(limit) || 25, 1), 100));
  let published = 0;
  let failed = 0;
  for (const article of articles) {
    try {
      await publishArticleToBlogger(article);
      published += 1;
    } catch (error) {
      failed += 1;
      console.error(`Blogger retry failed for KraantiInfo article ${article._id}: ${error.message}`);
    }
  }
  return { enabled: true, attempted: articles.length, published, failed };
}


