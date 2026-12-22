import test from "node:test";
import assert from "node:assert/strict";
import { forecastHigh, weatherScore } from "../src/lib/weather.ts";

test("Houston normal extremes and midpoint anchor the weekly scale", () => {
  for (const [high, expected] of [
    [50, -1],
    [63.2, -1],
    [79.4, 0],
    [95.6, 1],
    [105, 1],
  ]) {
    assert.ok(Math.abs(weatherScore(high) - expected) < 1e-10);
  }
  assert.equal(weatherScore(null), 0);
});

test("only complete weeks yield a temperature", async (t) => {
  const highs = [71, 72, 73, 74, 75, 76, 77];
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      daily: { time: ["2026-12-20"], temperature_2m_max: highs },
    }),
  );
  assert.equal(await forecastHigh("2026-12-20"), 74);
  highs[0] = null;
  assert.equal(await forecastHigh("2026-12-20"), null);
  highs.pop();
  assert.equal(await forecastHigh("2026-12-20"), null);
});
