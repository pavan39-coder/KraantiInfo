const COMMONS_API = "https://commons.wikimedia.org/w/api.php";
const COMMONS_FILE_PAGE = "https://commons.wikimedia.org/wiki/";
const COMMONS_REUSE_GUIDE = "https://commons.wikimedia.org/wiki/Commons:Reusing_content_outside_Wikimedia";

const stopWords = new Set([
  "about", "after", "amid", "from", "into", "latest", "more", "news", "report", "says", "the", "this", "what", "when", "with", "world", "india"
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
    .filter(token => !stopWords.has(token));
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

  const searchTerms = [candidate?.title, ...(Array.isArray(keywords) ? keywords : []), candidate?.category]
    .map(value => cleanText(value, 100))
    .filter(Boolean)
    .slice(0, 5);
  const searchQuery = searchTerms.join(" ").slice(0, 240);
  if (!searchQuery) return null;

  const params = new URLSearchParams({
    action: "query",
    generator: "search",
    gsrsearch: searchQuery,
    gsrnamespace: "6",
    gsrlimit: "10",
    prop: "imageinfo",
    iiprop: "url|mime|extmetadata",
    iiurlwidth: "1200",
    format: "json",
    formatversion: "2"
  });

  try {
    const response = await fetchImpl(`${COMMONS_API}?${params}`, {
      headers: {
        Accept: "application/json",
        "User-Agent": "KraantiInfo/1.0 (https://www.kraantiinfo.in/)"
      },
      signal: AbortSignal.timeout(10_000)
    });
    if (!response.ok) return null;
    const payload = await response.json();
    const pages = Array.isArray(payload.query?.pages) ? payload.query.pages : [];
    const relevantTokens = imageTokens(searchTerms.join(" "));

    for (const page of pages) {
      const info = page.imageinfo?.[0];
      const metadata = info?.extmetadata || {};
      const license = stripHtml(metadata.LicenseShortName?.value || "");
      const imageUrl = info?.thumburl || info?.url || "";
      if (!/^https:\/\//i.test(imageUrl) || !/^image\/(?:jpeg|png|webp)$/i.test(info?.mime || "")) continue;
      if (!allowedLicense(license)) continue;

      const description = stripHtml(metadata.ImageDescription?.value || "");
      const searchableText = `${page.title || ""} ${description}`.toLowerCase();
      if (relevantTokens.length && !relevantTokens.some(token => searchableText.includes(token))) continue;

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
    console.warn(`Editorial image lookup failed: ${error.message}`);
  }
  return null;
}
