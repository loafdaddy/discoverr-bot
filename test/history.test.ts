import assert from "node:assert/strict";
import fs from "fs/promises";
import os from "os";
import path from "path";
import { describe, it } from "node:test";
import { SuggestionHistory } from "../src/discovery/history";

describe("SuggestionHistory TTL", () => {
  it("prunes entries older than suggestedTtlDays", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "discoverr-history-"));
    const filePath = path.join(dir, "suggested.json");

    const oldDate = new Date();
    oldDate.setUTCDate(oldDate.getUTCDate() - 120);
    const recentDate = new Date();
    recentDate.setUTCDate(recentDate.getUTCDate() - 10);

    await fs.writeFile(
      filePath,
      JSON.stringify({
        "movie:1": {
          title: "Old",
          type: "movie",
          tmdbId: 1,
          category: "trending",
          suggestedAt: oldDate.toISOString().split("T")[0]
        },
        "movie:2": {
          title: "Recent",
          type: "movie",
          tmdbId: 2,
          category: "trending",
          suggestedAt: recentDate.toISOString().split("T")[0]
        }
      }),
      "utf8"
    );

    const history = new SuggestionHistory(filePath, 90, 90);
    await history.load();

    assert.equal(history.has("movie:1"), false);
    assert.equal(history.has("movie:2"), true);
    assert.equal(history.size, 1);
  });

  it("uses requestedTtlDays when requestedAt is set", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "discoverr-history-"));
    const filePath = path.join(dir, "suggested.json");

    const suggested = new Date();
    suggested.setUTCDate(suggested.getUTCDate() - 60);
    const requested = new Date();
    requested.setUTCDate(requested.getUTCDate() - 40);

    await fs.writeFile(
      filePath,
      JSON.stringify({
        "movie:9": {
          title: "Requested",
          type: "movie",
          tmdbId: 9,
          category: "trending",
          suggestedAt: suggested.toISOString().split("T")[0],
          requestedAt: requested.toISOString().split("T")[0]
        }
      }),
      "utf8"
    );

    // Suggested TTL 90 would keep it; requested TTL 30 expires it.
    const history = new SuggestionHistory(filePath, 90, 30);
    await history.load();
    assert.equal(history.has("movie:9"), false);
  });

  it("ttl 0 never prunes that memory class", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "discoverr-history-"));
    const filePath = path.join(dir, "suggested.json");

    const oldDate = new Date();
    oldDate.setUTCDate(oldDate.getUTCDate() - 400);

    await fs.writeFile(
      filePath,
      JSON.stringify({
        "movie:3": {
          title: "Forever",
          type: "movie",
          tmdbId: 3,
          category: "trending",
          suggestedAt: oldDate.toISOString().split("T")[0]
        }
      }),
      "utf8"
    );

    const history = new SuggestionHistory(filePath, 0, 90);
    await history.load();
    assert.equal(history.has("movie:3"), true);
  });

  it("markRequested sets requestedAt", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "discoverr-history-"));
    const filePath = path.join(dir, "suggested.json");
    const history = new SuggestionHistory(filePath, 90, 90);
    await history.load();

    history.set("tv:5", {
      title: "Show",
      type: "tv",
      tmdbId: 5,
      category: "tv-show-of-the-day",
      suggestedAt: "2026-01-01"
    });
    history.markRequested("tv", 5, "2026-07-20");
    const entry = history.get("tv:5");
    assert.ok(entry);
    assert.equal(entry.requestedAt, "2026-07-20");
    assert.equal(entry.suggestedAt, "2026-01-01");
  });

  it("ensureLoaded does not reload and wipe in-memory entries", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "discoverr-history-"));
    const filePath = path.join(dir, "suggested.json");
    await fs.writeFile(filePath, "{}", "utf8");
    const history = new SuggestionHistory(filePath, 90, 90);
    await history.load();
    history.set("movie:1", {
      title: "Unsaved",
      type: "movie",
      tmdbId: 1,
      category: "trending",
      suggestedAt: "2026-09-07"
    });
    await history.ensureLoaded();
    assert.equal(history.has("movie:1"), true);
  });

  it("refuses to overwrite a corrupt history file", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "discoverr-history-"));
    const filePath = path.join(dir, "suggested.json");
    const corrupt = "{not-json";
    await fs.writeFile(filePath, corrupt, "utf8");
    const history = new SuggestionHistory(filePath, 90, 90);
    await history.load();
    history.markRequested("movie", 1, "2026-09-07");
    await history.save();
    const onDisk = await fs.readFile(filePath, "utf8");
    assert.equal(onDisk, corrupt);
  });

  it("preserves malformed history files and in-memory entries", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "discoverr-history-"));
    const filePath = path.join(dir, "suggested.json");
    const malformed = [
      "null",
      "[]",
      "42",
      '{"movie:1": null}',
      '{"movie:1": []}',
      '{"movie:1": 42}',
      '{"movie:1": "bad"}'
    ];

    try {
      await fs.writeFile(filePath, "{}", "utf8");
      const history = new SuggestionHistory(filePath, 0, 0);
      await history.load();
      history.markRequested("tv", 5, "2026-09-07");

      for (const raw of malformed) {
        await fs.writeFile(filePath, raw, "utf8");
        await history.load();
        assert.equal(history.has("tv:5"), true, raw);
        assert.equal(history.size, 1, raw);
        await history.save();
        assert.equal(await fs.readFile(filePath, "utf8"), raw);
      }

      // After the operator repairs the file, a successful load permits writes.
      await fs.writeFile(filePath, "{}", "utf8");
      await history.load();
      history.markRequested("movie", 9, "2026-09-07");
      await history.save();
      const recovered = JSON.parse(await fs.readFile(filePath, "utf8"));
      assert.equal(recovered["movie:9"].requestedAt, "2026-09-07");
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("allows a fresh history instance to recover from a null entry", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "discoverr-history-"));
    const filePath = path.join(dir, "suggested.json");
    const corrupt = '{"movie:1":null}';

    try {
      await fs.writeFile(filePath, corrupt, "utf8");
      const history = new SuggestionHistory(filePath, 90, 90);
      await history.load();
      assert.equal(history.size, 0);
      history.markRequested("movie", 2, "2026-09-07");
      await history.save();
      assert.equal(await fs.readFile(filePath, "utf8"), corrupt);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
