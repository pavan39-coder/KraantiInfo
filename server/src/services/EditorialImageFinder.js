const COMMONS_API = "https://commons.wikimedia.org/w/api.php";
const COMMONS_FILE_PAGE = "https://commons.wikimedia.org/wiki/";
const COMMONS_REUSE_GUIDE = "https://commons.wikimedia.org/wiki/Commons:Reusing_content_outside_Wikimedia";

const stopWords = new Set([
  "about", "after", "amid", "among", "around", "before", "between", "from", "into", "latest", "more", "news", "report", "says", "said", "the", "this", "what", "when", "where", "which", "while", "with", "world", "will", "their", "they", "have", "has", "been", "over", "under", "india"
]);

function cleanText(value, maxLength = 500) {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

function stripHtml(value = "") {
  return String(value)
    .replace(/<[^>]*>/g, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function allowedLicense(shortName) {
  return /^(?:CC0(?:\s|$)|CC BY(?:-SA)?(?:\s|$)|Public domain(?:\s|$)|PD(?:-|\s|$))/i.test(cleanText(shortName, 100));
}

function imageTokens(value) {
  return (String(value || "").toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) || [])
    .filter(token => !stopWords.has(token) && !/^\d+$/.test(token));
}

function imageSearchQueries(candidate, keywords) {
  const titleTokens = [...new Set(imageTokens(candidate?.title))];
  const descriptionTokens = [...new Set(imageTokens(candidate?.description))]
    .filter(token => !titleTokens.includes(token));
  const keywordTokens = [...new Set(imageTokens((keywords || []).join(" ")))];
  const queries = [
    titleTokens.slice(0, 3).join(" "),
    titleTokens.slice(0, 2).join(" "),
    ...titleTokens.slice(0, 3),
    descriptionTokens.slice(0, 2).join(" "),
    keywordTokens.slice(0, 2).join(" ")
  ];
  return [...new Set(queries.map(query => query.trim()).filter(query => query.length >= 4))].slice(0, 5);
}

function sourceProvidedImage(candidate) {
  if (!/^https:\/\//i.test(candidate?.imageUrl || "")) return null;
  return {
    url: candidate.imageUrl,
    credit: cleanText(candidate.sourceName || candidate.source?.name, 160) || "Original source",
    attributionUrl: /^https:\/\//i.test(candidate.url || "") ? candidate.url : "",
    license: "Source-permitted image",
    licenseUrl: "",
    provider: "source"
  };
}

export async function findEditorialImage(candidate, keywords = [], { fetchImpl = fetch } = {}) {
  const sourceImage = sourceProvidedImage(candidate);
  if (sourceImage) return sourceImage;

  const storyTokens = [...new Set(imageTokens([
    candidate?.title,
    candidate?.description,
    ...(Array.isArray(keywords) ? keywords : [])
  ].filter(Boolean).join(" ")))];
  const searchQueries = imageSearchQueries(candidate, Array.isArray(keywords) ? keywords : []);
  if (!searchQueries.length || !storyTokens.length) return null;

  // Keep the whole optional lookup bounded; otherwise five unavailable Commons
  // queries could make article generation appear to hang for forty seconds.
  const signal = AbortSignal.timeout(8_000);
  try {
    for (const searchQuery of searchQueries) {
      try {
        const params = new URLSearchParams({
          action: "query",
          generator: "search",
          gsrsearch: searchQuery,
          gsrnamespace: "6",
          gsrlimit: "20",
          prop: "imageinfo",
          iiprop: "url|mime|size|extmetadata",
          iiextmetadatafilter: "Artist|LicenseShortName|LicenseUrl|ImageDescription",
          iiurlwidth: "1200",
          format: "json",
          formatversion: "2"
        });
        const response = await fetchImpl(`${COMMONS_API}?${params}`, {
          headers: {
            Accept: "application/json",
            "User-Agent": "KraantiInfo/1.0 (https://www.kraantiinfo.in/)"
          },
          signal
        });
        if (!response.ok) continue;
        const payload = await response.json();
        const pages = Array.isArray(payload.query?.pages) ? payload.query.pages : [];
        const relevantPages = pages.map(page => {
          const info = page.imageinfo?.[0];
          const description = stripHtml(info?.extmetadata?.ImageDescription?.value || "");
          const searchableText = `${page.title || ""} ${description}`.toLowerCase();
          const relevance = storyTokens.reduce((score, token) => score + Number(searchableText.includes(token)), 0);
          const width = Number(info?.width || 0);
          const height = Number(info?.height || 0);
          const aspectRatio = width && height ? width / height : 0;
          const isLogo = /\b(?:logo|icon|wordmark|symbol|badge|emblem)\b/i.test(searchableText);
          const isChart = /\b(?:chart|graph|infographic|price|candlestick|trading)\b/i.test(searchableText);
          return { page, info, relevance, width, height, aspectRatio, isLogo, isChart };
        }).sort((left, right) => right.relevance - left.relevance);

        for (const { page, info, relevance, width, height, aspectRatio, isLogo, isChart } of relevantPages) {
          const metadata = info?.extmetadata || {};
          const license = stripHtml(metadata.LicenseShortName?.value || "");
          const imageUrl = info?.thumburl || info?.url || "";
          if (relevance < 1) continue;
          if (!/^https:\/\//i.test(imageUrl) || !/^image\/(?:jpeg|png|webp)$/i.test(info?.mime || "")) continue;
          // Blogger's theme crops post images into a landscape hero. Avoid square
          // logos and small images that become oversized or lose their subject.
          if (isLogo || isChart || width < 640 || height < 400 || aspectRatio < 1.4 || aspectRatio > 2.2) continue;
          if (!allowedLicense(license)) continue;

          const filePage = `${COMMONS_FILE_PAGE}${encodeURIComponent(String(page.title || "").replaceAll(" ", "_"))}`;
          const credit = stripHtml(metadata.Artist?.value || info.user || "Wikimedia Commons contributor").slice(0, 240);
          const licenseUrl = /^https:\/\//i.test(metadata.LicenseUrl?.value || "")
            ? metadata.LicenseUrl.value
            : COMMONS_REUSE_GUIDE;
          return {
            url: imageUrl,
            credit: credit || "Wikimedia Commons contributor",
            attributionUrl: filePage,
            license,
            licenseUrl,
            provider: "Wikimedia Commons"
          };
        }
      } catch (error) {
        console.warn(`Editorial image search failed for one query: ${error.message}`);
      }
    }
  } catch (error) {
    console.warn(`Editorial image lookup failed: ${error.message}`);
  }
  return null;
}
