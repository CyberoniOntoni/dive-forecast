import { BENCHMARK_OUT_PATH, main } from "./replay";

// `npm run replay` with the full results written to data/benchmark-results.json as well. Always the benchmark's reports.
main([...process.argv.slice(2), "--benchmark"], BENCHMARK_OUT_PATH).catch((err) => {
  console.error("Benchmark CLI script encountered an error:", err);
  process.exit(1);
});
