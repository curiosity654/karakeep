import { pathToFileURL } from "node:url";

import { Readability } from "@mozilla/readability";
import DOMPurify from "dompurify";
import { HttpProxyAgent } from "http-proxy-agent";
import { HttpsProxyAgent } from "https-proxy-agent";
import { JSDOM, VirtualConsole } from "jsdom";
import metascraper from "metascraper";
import metascraperAmazon from "metascraper-amazon";
import metascraperAuthor from "metascraper-author";
import metascraperDate from "metascraper-date";
import metascraperDescription from "metascraper-description";
import metascraperImage from "metascraper-image";
import metascraperPublisher from "metascraper-publisher";
import metascraperTitle from "metascraper-title";
import metascraperUrl from "metascraper-url";
import metascraperX from "metascraper-x";
import metascraperYoutube from "metascraper-youtube";
import { getRandomProxy } from "network";
import winston from "winston";

import serverConfig from "@karakeep/shared/config";
import logger from "@karakeep/shared/logger";

import metascraperAmazonImproved from "../metascraper-plugins/metascraper-amazon-improved";
import metascraperReddit from "../metascraper-plugins/metascraper-reddit";
import metascraperSafeFavicon from "../metascraper-plugins/metascraper-safe-favicon";
import {
  parseSubprocessErrorSchema,
  parseSubprocessInputSchema,
  parseSubprocessOutputSchema,
} from "../workers/utils/parseHtmlSubprocessIpc";

// Redirect all log output to stderr so it doesn't interfere with the JSON protocol on stdout.
logger.clear();
logger.add(new winston.transports.Stream({ stream: process.stderr }));

const metascraperParser = metascraper([
  metascraperDate({
    dateModified: true,
    datePublished: true,
  }),
  metascraperAmazonImproved(),
  metascraperAmazon(),
  metascraperYoutube({
    gotOpts: {
      agent: {
        http: serverConfig.proxy.httpProxy
          ? new HttpProxyAgent(getRandomProxy(serverConfig.proxy.httpProxy))
          : undefined,
        https: serverConfig.proxy.httpsProxy
          ? new HttpsProxyAgent(getRandomProxy(serverConfig.proxy.httpsProxy))
          : undefined,
      },
    },
  }),
  metascraperReddit(),
  metascraperAuthor(),
  metascraperPublisher(),
  metascraperTitle(),
  metascraperDescription(),
  metascraperX(),
  metascraperImage(),
  metascraperSafeFavicon(),
  metascraperUrl(),
]);

/**
 * Many sites use custom data-* attributes for lazy loading images instead of the
 * standard `src` attribute (e.g. WeChat's data-src, data-actualsrc, data-srv, or
 * the common data-original / data-lazy patterns used by jQuery plugins).
 *
 * Readability and DOMPurify both operate on the DOM, so images with no `src` are
 * either ignored or their placeholders are stripped.  We normalise these attributes
 * to `src` *before* passing the document to Readability so that the extracted
 * article retains the actual image URLs.
 */
const LAZY_SRC_ATTRS = [
  "data-src",
  "data-actualsrc",
  "data-srv",
  "data-original",
  "data-lazy",
  "data-lazyload",
  "data-img-src",
  "data-url",
];

const KNOWN_ARTICLE_CONTAINER_SELECTOR = "#js_content, .rich_media_content";

const KNOWN_ARTICLE_CONTAINER_RE =
  /<([a-zA-Z][\w:-]*)(?=[^>]*(?:\bid\s*=\s*(["'])js_content\2|\bclass\s*=\s*(["'])[^"']*\brich_media_content\b[^"']*\3))[^>]*>/i;

function isPlaceholderDataImage(value: string): boolean {
  if (value === "data:,") {
    return true;
  }

  if (!value.startsWith("data:image/")) {
    return false;
  }

  // Lazy-load placeholders are usually tiny transparent data URIs. SingleFile
  // stores real images as much larger data URIs, and those must not be replaced
  // with remote hotlink-protected URLs such as WeChat's mmbiz.qpic.cn images.
  return value.length < 256;
}

function normalizeLazyLoadImages(document: Document): void {
  const images = document.querySelectorAll("img");
  for (const img of images) {
    // Only fill in src if it is absent or a known placeholder (blank / data:)
    const currentSrc = img.getAttribute("src") ?? "";
    const needsSrc =
      !currentSrc || currentSrc === "#" || isPlaceholderDataImage(currentSrc);

    if (!needsSrc && currentSrc.startsWith("data:image/")) {
      for (const attr of LAZY_SRC_ATTRS) {
        img.removeAttribute(attr);
      }
      continue;
    }

    if (!needsSrc) {
      continue;
    }

    let replacementSrc: string | null = null;
    for (const attr of LAZY_SRC_ATTRS) {
      const value = img.getAttribute(attr);
      if (value && value.trim() && !value.startsWith("data:")) {
        replacementSrc = value.trim();
        break;
      }
    }

    if (replacementSrc) {
      img.setAttribute("src", replacementSrc);
    } else {
      img.remove();
    }
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function extractKnownArticleContainerMarkup(
  htmlContent: string,
): string | null {
  const openingTagMatch = KNOWN_ARTICLE_CONTAINER_RE.exec(htmlContent);
  if (!openingTagMatch) {
    return null;
  }

  const tagName = openingTagMatch[1].toLowerCase();
  const contentStart = openingTagMatch.index + openingTagMatch[0].length;
  const tagRe = new RegExp(`</?${escapeRegExp(tagName)}(?:\\s[^>]*)?>`, "gi");
  tagRe.lastIndex = contentStart;

  let depth = 1;
  for (
    let match = tagRe.exec(htmlContent);
    match;
    match = tagRe.exec(htmlContent)
  ) {
    if (match[0].startsWith("</")) {
      depth -= 1;
    } else {
      depth += 1;
    }

    if (depth === 0) {
      const content = htmlContent.slice(contentStart, match.index).trim();
      return content || null;
    }
  }

  return null;
}

function parseHtmlFragment(htmlContent: string, url: string): JSDOM {
  const virtualConsole = new VirtualConsole();
  return new JSDOM(`<body>${htmlContent}</body>`, { url, virtualConsole });
}

function sanitizeHTML(html: string): string {
  const purifyWindow = new JSDOM("").window;
  try {
    const purify = DOMPurify(purifyWindow);
    return purify.sanitize(html);
  } finally {
    purifyWindow.close();
  }
}

function extractKnownArticleContainer(document: Document): string | null {
  const articleContainer = document.querySelector(
    KNOWN_ARTICLE_CONTAINER_SELECTOR,
  );
  if (!articleContainer) {
    return null;
  }

  const content = articleContainer.innerHTML.trim();
  if (!content || !articleContainer.textContent?.trim()) {
    return null;
  }

  const purifiedHTML = sanitizeHTML(content);
  return purifiedHTML.trim() ? purifiedHTML : null;
}

function sanitizeKnownArticleMarkup(
  htmlContent: string,
  url: string,
): string | null {
  const dom = parseHtmlFragment(htmlContent, url);
  try {
    normalizeLazyLoadImages(dom.window.document);
    if (!dom.window.document.body.textContent?.trim()) {
      return null;
    }

    const purifiedHTML = sanitizeHTML(dom.window.document.body.innerHTML);
    return purifiedHTML.trim() ? purifiedHTML : null;
  } finally {
    dom.window.close();
  }
}

function normalizeImageUrl(
  value: string | null,
  baseUrl: string,
): string | null {
  const trimmedValue = value?.trim();
  if (
    !trimmedValue ||
    trimmedValue === "#" ||
    trimmedValue.startsWith("data:")
  ) {
    return null;
  }

  try {
    const parsedUrl = new URL(trimmedValue, baseUrl);
    return ["http:", "https:"].includes(parsedUrl.protocol)
      ? parsedUrl.toString()
      : null;
  } catch {
    return null;
  }
}

interface ArticleImageMetadata {
  url: string | null;
  dataUri: string | null;
}

function extractImageDataUri(value: string | null): string | null {
  const trimmedValue = value?.trim();
  if (!trimmedValue?.startsWith("data:image/")) {
    return null;
  }
  if (isPlaceholderDataImage(trimmedValue)) {
    return null;
  }
  return trimmedValue;
}

function hasKnownArticleContainerSignature(htmlContent: string): boolean {
  return (
    htmlContent.includes("js_content") ||
    htmlContent.includes("rich_media_content")
  );
}

function extractFirstImageMetadata(
  root: ParentNode,
  baseUrl: string,
): ArticleImageMetadata | null {
  for (const img of root.querySelectorAll("img")) {
    const dataUri = extractImageDataUri(img.getAttribute("src"));
    const srcUrl = normalizeImageUrl(img.getAttribute("src"), baseUrl);
    let url = srcUrl;

    if (!url) {
      for (const attr of LAZY_SRC_ATTRS) {
        const lazyUrl = normalizeImageUrl(img.getAttribute(attr), baseUrl);
        if (lazyUrl) {
          url = lazyUrl;
          break;
        }
      }
    }

    if (url || dataUri) {
      return { url, dataUri };
    }
  }

  return null;
}

export function extractKnownArticleImageMetadata(
  htmlContent: string,
  url: string,
): ArticleImageMetadata | null {
  const knownArticleMarkup = extractKnownArticleContainerMarkup(htmlContent);
  if (knownArticleMarkup) {
    const dom = parseHtmlFragment(knownArticleMarkup, url);
    try {
      return extractFirstImageMetadata(dom.window.document.body, url);
    } finally {
      dom.window.close();
    }
  }

  const virtualConsole = new VirtualConsole();
  const dom = new JSDOM(htmlContent, { url, virtualConsole });
  try {
    const articleContainer = dom.window.document.querySelector(
      KNOWN_ARTICLE_CONTAINER_SELECTOR,
    );
    return articleContainer
      ? extractFirstImageMetadata(articleContainer, url)
      : null;
  } finally {
    dom.window.close();
  }
}

export function extractKnownArticleImage(
  htmlContent: string,
  url: string,
): string | null {
  return extractKnownArticleImageMetadata(htmlContent, url)?.url ?? null;
}

export function extractReadableContent(
  htmlContent: string,
  url: string,
): { content: string } | null {
  const knownArticleMarkup = extractKnownArticleContainerMarkup(htmlContent);
  if (knownArticleMarkup) {
    const fallbackContent = sanitizeKnownArticleMarkup(knownArticleMarkup, url);
    if (fallbackContent) {
      return { content: fallbackContent };
    }
  }

  const virtualConsole = new VirtualConsole();
  const dom = new JSDOM(htmlContent, { url, virtualConsole });
  try {
    normalizeLazyLoadImages(dom.window.document);

    const fallbackContent = extractKnownArticleContainer(dom.window.document);
    if (fallbackContent) {
      return { content: fallbackContent };
    }

    const readableContent = new Readability(dom.window.document).parse();
    if (readableContent && typeof readableContent.content === "string") {
      const purifiedHTML = sanitizeHTML(readableContent.content);
      if (purifiedHTML.trim()) {
        return { content: purifiedHTML };
      }
    }

    return null;
  } finally {
    dom.window.close();
  }
}

async function main() {
  // Read all of stdin
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  const input = parseSubprocessInputSchema.parse(
    JSON.parse(Buffer.concat(chunks).toString()),
  );
  const { htmlContent, url, jobId } = input;

  logger.info(
    `[Crawler][${jobId}] Will attempt to extract metadata from page ...`,
  );

  // Run metascraper
  const meta = await metascraperParser({
    url,
    html: htmlContent,
    validateUrl: false,
  });

  logger.info(`[Crawler][${jobId}] Done extracting metadata from the page.`);

  if (
    !meta.image ||
    meta.image.startsWith("data:") ||
    hasKnownArticleContainerSignature(htmlContent)
  ) {
    const articleImage = extractKnownArticleImageMetadata(htmlContent, url);
    if (articleImage?.url) {
      meta.image = articleImage.url;
    }
    if (articleImage?.dataUri) {
      meta.imageDataUri = articleImage.dataUri;
    }
  }

  // Conditionally run readability (skip if metascraper already provided readable content, e.g. Reddit plugin)
  let readableContent: { content: string } | null = null;
  if (meta.readableContentHtml) {
    // Sanitize plugin-provided HTML through DOMPurify (the extractReadableContent
    // path already does this, but the direct-content path was missing it).
    readableContent = { content: sanitizeHTML(meta.readableContentHtml) };
  }

  if (!readableContent) {
    logger.info(
      `[Crawler][${jobId}] Will attempt to extract readable content ...`,
    );
    readableContent = extractReadableContent(
      meta.contentHtml ?? htmlContent,
      url,
    );
    logger.info(`[Crawler][${jobId}] Done extracting readable content.`);
  }

  const output = parseSubprocessOutputSchema.parse({
    metadata: meta,
    readableContent,
  });

  // Write the result as JSON to stdout
  process.stdout.write(JSON.stringify(output));
}

async function runMain() {
  await main();
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  runMain().catch(async (err: unknown) => {
    const errorOutput = parseSubprocessErrorSchema.parse({
      error: err instanceof Error ? err.message : String(err),
      stack: err instanceof Error ? err.stack : undefined,
    });

    const json = JSON.stringify(errorOutput);
    if (!process.stdout.write(json)) {
      await new Promise<void>((resolve) =>
        process.stdout.once("drain", resolve),
      );
    }

    process.exitCode = 1;
  });
}
