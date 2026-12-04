import { createPluginRuntime } from "every-plugin";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Plugin from "../src/index.ts";

describe("Counter plugin", () => {
  const runtime = createPluginRuntime({ registry: { counter: { module: Plugin } } });
  let loaded: Awaited<ReturnType<typeof runtime.usePlugin<"counter">>>;

  beforeAll(async () => {
    loaded = await runtime.usePlugin("counter", {
      variables: {},
      secrets: { COUNTER_DATABASE_URL: ":memory:" },
    });
  });

  afterAll(async () => {
    await runtime.shutdown();
  });

  it("the counter journey", async () => {
    // spec/counter/index.md, "A counter starts at zero and moves one step at a time"; spec/counter/index.md, "Only a counter below its maximum can be incremented, only a positive one decremented, and only a nonzero one reset"; spec/counter/index.md, "A count stays between zero and its maximum"
    const client = loaded.createClient();

    expect(await client.status()).toEqual({ count: 0 });
    await expect(client.decrement()).rejects.toThrow("Refused by the rules: decrement");
    await expect(client.reset()).rejects.toThrow("Refused by the rules: reset");

    expect(await client.increment()).toEqual({ count: 1 });
    expect(await client.increment()).toEqual({ count: 2 });
    expect(await client.decrement()).toEqual({ count: 1 });

    for (let count = 2; count <= 10; count += 1) {
      expect(await client.increment()).toEqual({ count });
    }
    await expect(client.increment()).rejects.toThrow("Refused by the rules: increment");
    expect(await client.status()).toEqual({ count: 10 });

    expect(await client.reset()).toEqual({ count: 0 });
    expect(await client.status()).toEqual({ count: 0 });
  });
});
