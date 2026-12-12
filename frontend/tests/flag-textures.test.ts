import assert from "node:assert/strict";
import test from "node:test";
import { G } from "../src/pages/live-screen/renderer/shared.js";
import "../src/pages/live-screen/renderer/textures.js";

test("flag failures back off up to 30s, coalesce in-flight calls and recover", (t) => {
  let now = 0;
  t.mock.method(Date, "now", () => now);
  const requests: MockImage[] = [];

  class MockImage {
    onerror!: () => void;
    onload!: () => void;
    set src(url: string) {
      assert.equal(url, "flag.svg");
      requests.push(this);
    }
  }

  Object.defineProperty(globalThis, "Image", {
    configurable: true,
    value: MockImage,
  });
  t.after(() => Reflect.deleteProperty(globalThis, "Image"));
  const get = () => G.flagTex("flag.svg");
  assert.equal(get(), null);
  for (const delay of [1000, 2000, 4000, 8000, 16000, 30000, 30000]) {
    const count = requests.length;
    now += 40_000;
    assert.equal(get(), null);
    assert.equal(requests.length, count);
    requests[count - 1].onerror();
    now += delay - 1;
    assert.equal(get(), null);
    assert.equal(requests.length, count);
    now++;
    assert.equal(get(), null);
    assert.equal(requests.length, count + 1);
  }

  const loaded = requests.at(-1)!;
  loaded.onload();
  assert.equal(get(), loaded);
});

test("an unavailable mip canvas uses the original texture without retrying every frame", (t) => {
  let attempts = 0;
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      createElement: () => {
        attempts++;
        return {
          getContext: () => null,
        };
      },
    },
  });
  t.after(() => Reflect.deleteProperty(globalThis, "document"));
  const image = {
    width: 240,
    height: 160,
  };
  assert.equal(G.flagMip(image, 24), image);
  assert.equal(G.flagMip(image, 32), image);
  assert.equal(attempts, 1);
});
