# Eval results

Merged run of all 40 sample intents · model `openai/gpt-oss-120b` (Groq) · `LLM_REASONING_EFFORT=low` · eval clock fixed at 1 pm IST

- 2026-12-23: intents 1–27 and 32, 39 (`npm run eval -- --delay 9000`). Intents 28–31, 33–38 and 40 hit Groq's free-tier daily cap and did not run.
- 2026-12-24: those 11 intents re-run with the same command. All 11 passed.

| Metric | Value |
|---|---|
| Task success | 40/40 (100%) |
| Constraint violations | 0 |
| Runs that errored | 0 |
| Average tool calls per task | 2.1 |
| Latency per task, median / p95 | 1.7s / 27.5s |
| Tokens in / out | 113804 / 5455 |
| Cost | $0.0203 total, $0.00051 per task |

Latency excludes the 9000 ms pause between turns.

5 intents cannot be satisfied by this dataset (nothing open in that city fits); they pass only if Genie offers nothing wrong: #5, #15, #20, #29, #34.

## Failures

None.
