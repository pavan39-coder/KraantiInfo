import test from "node:test";
import assert from "node:assert/strict";
import { findEditorialImage } from "../src/services/EditorialImageFinder.js";

test("image lookup continues with the next Commons query after a transient failure", async () => {
  const requests = [];
  const image = await findEditorialImage({
    title: "Space mission launch",
    description: "A new space mission launch with a rocket photographed at the launch site.",
    sourceName: "Example News",
    url: "https://news.example/space-mission"
  }, [], {
    fetchImpl: async url => {
      const requestUrl = new URL(url);
      requests.push(requestUrl.searchParams.get("gsrsearch"));
      if (requests.length === 1) throw new Error("temporary Commons timeout");
      return new Response(JSON.stringify({ query: { pages: [{
        title: "File: Space mission launch.jpg",
        imageinfo: [{
          url: "https://upload.wikimedia.org/example/space-mission-launch.jpg",
          thumburl: "https://upload.wikimedia.org/example/space-mission-launch-1200px.jpg",
          mime: "image/jpeg",
          width: 1600,
          height: 900,
          user: "Example photographer",
          extmetadata: {
            ImageDescription: { value: "A photograph of a space mission launch." },
            LicenseShortName: { value: "CC BY 4.0" },
            LicenseUrl: { value: "https://creativecommons.org/licenses/by/4.0/" },
            Artist: { value: "Example photographer" }
          }
        }]
      }] } }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
  });

  assert.deepEqual(requests, ["space mission launch", "space mission"]);
  assert.equal(image.provider, "Wikimedia Commons");
  assert.match(image.url, /space-mission-launch-1200px\.jpg$/);
  assert.equal(image.license, "CC BY 4.0");
});
