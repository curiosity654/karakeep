import { describe, expect, test, vi } from "vitest";

vi.mock("network", () => ({
  getRandomProxy: vi.fn((proxies: string[]) => proxies[0]),
}));

vi.mock("@karakeep/shared/config", () => ({
  default: {
    proxy: {},
  },
}));

vi.mock("@mozilla/readability", () => ({
  Readability: class {
    parse() {
      throw new Error("Readability should not run for WeChat containers");
    }
  },
}));

import {
  extractKnownArticleImage,
  extractKnownArticleImageMetadata,
  extractReadableContent,
} from "./parseHtmlSubprocess";

const coverDataUri =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
const inlineImageDataUri = `data:image/gif;base64,${"A".repeat(512)}`;

const wechatHtml = `
        <!doctype html>
        <html>
          <head>
            <title>SingleFile WeChat Archive</title>
            <style>${".noise{}".repeat(200)}</style>
            <script>window.__singlefile = true;</script>
          </head>
          <body>
            <div id="js_content" class="rich_media_content">
              <p>短微信正文</p>
              <img
                src="${coverDataUri}"
                data-src="https://example.com/wechat.jpg"
                onerror="alert(1)"
              >
              <a href="javascript:alert(1)" onclick="alert(1)">bad link</a>
            </div>
          </body>
        </html>
      `;

describe("extractReadableContent", () => {
  test("falls back to WeChat article containers and sanitizes the result", () => {
    const readableContent = extractReadableContent(
      wechatHtml,
      "https://mp.weixin.qq.com/s/example",
    );

    expect(readableContent).not.toBeNull();
    expect(readableContent?.content).toContain("短微信正文");
    expect(readableContent?.content).toContain(
      'src="https://example.com/wechat.jpg"',
    );
    expect(readableContent?.content).not.toContain("onerror");
    expect(readableContent?.content).not.toContain("onclick");
    expect(readableContent?.content).not.toContain("javascript:");
  });

  test("keeps SingleFile inline images instead of replacing them with WeChat hotlink URLs", () => {
    const readableContent = extractReadableContent(
      `
        <html>
          <body>
            <div id="js_content" class="rich_media_content">
              <p>正文图片</p>
              <img
                src="${inlineImageDataUri}"
                data-src="https://mmbiz.qpic.cn/hotlink-protected.gif"
              >
            </div>
          </body>
        </html>
      `,
      "https://mp.weixin.qq.com/s/example",
    );

    expect(readableContent?.content).toContain(`src="${inlineImageDataUri}"`);
    expect(readableContent?.content).not.toContain(
      "https://mmbiz.qpic.cn/hotlink-protected.gif",
    );
  });

  test("removes placeholder images without a real lazy-load source", () => {
    const readableContent = extractReadableContent(
      `
        <html>
          <body>
            <div id="js_content" class="rich_media_content">
              <p>正文图片</p>
              <img class="rich_pages wxw-img" src="data:," data-src="">
            </div>
          </body>
        </html>
      `,
      "https://mp.weixin.qq.com/s/example",
    );

    expect(readableContent?.content).toContain("正文图片");
    expect(readableContent?.content).not.toContain('src="data:,"');
    expect(readableContent?.content).not.toContain("wxw-img");
  });
});

describe("extractKnownArticleImage", () => {
  test("uses the first WeChat article image as metadata fallback", () => {
    expect(
      extractKnownArticleImage(
        wechatHtml,
        "https://mp.weixin.qq.com/s/example",
      ),
    ).toBe("https://example.com/wechat.jpg");

    expect(
      extractKnownArticleImageMetadata(
        wechatHtml,
        "https://mp.weixin.qq.com/s/example",
      ),
    ).toEqual({
      url: "https://example.com/wechat.jpg",
      dataUri: null,
    });
  });

  test("keeps real SingleFile inline image metadata for local banner storage", () => {
    expect(
      extractKnownArticleImageMetadata(
        `
          <html>
            <body>
              <div id="js_content" class="rich_media_content">
                <p>正文图片</p>
                <img
                  src="${inlineImageDataUri}"
                  data-src="https://mmbiz.qpic.cn/hotlink-protected.gif"
                >
              </div>
            </body>
          </html>
        `,
        "https://mp.weixin.qq.com/s/example",
      ),
    ).toEqual({
      url: "https://mmbiz.qpic.cn/hotlink-protected.gif",
      dataUri: inlineImageDataUri,
    });
  });
});
