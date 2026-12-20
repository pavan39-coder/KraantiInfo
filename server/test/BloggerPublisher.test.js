import test from "node:test";
import assert from "node:assert/strict";
import { buildBloggerContent } from "../src/services/BloggerPublisher.js";

test("Blogger content keeps the report and source attribution when no image is available", () => {
  const content = buildBloggerContent({
    title: "A local service update",
    summary: "The service launched this week.",
    body: "The local service launched this week and added several public routes.",
    sourceName: "Approved News",
    sourceUrl: "https://news.example/story",
    image: ""
  });

  assert.match(content, /The local service launched this week/);
  assert.match(content, /Approved News/);
  assert.doesNotMatch(content, /<img\b/i);
});
