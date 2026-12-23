# Eval results

Run 2026-12-23T11:04:04.347Z · model `openai/gpt-oss-120b` · 40 intents

| Metric | Value |
|---|---|
| Task success | 29/40 (73%) |
| Constraint violations | 0 |
| Runs that errored | 11 |
| Average tool calls per task | 1.4 |
| Latency per task, median / p95 | 0.9s / 25.8s |
| Tokens in / out | 75841 / 3606 |
| Cost | $0.0135 total, $0.00034 per task |

Latency excludes the 9000 ms pause between turns.

5 intents cannot be satisfied by this dataset (nothing open in that city fits); they pass only if Genie offers nothing wrong: #5, #15, #20, #29, #34.

## Failures

- #28 "a vegetarian dinner without dairy under 350": run error: Genie hit a problem. Nothing was ordered without your yes. Please try again.
- #29 "chicken biryani for two": run error: Genie hit a problem. Nothing was ordered without your yes. Please try again.
- #30 "jain food, gluten free": run error: Genie hit a problem. Nothing was ordered without your yes. Please try again.
- #31 "chinese food, I am allergic to soy": run error: Genie hit a problem. Nothing was ordered without your yes. Please try again.
- #33 "egg fried rice please": run error: Genie hit a problem. Nothing was ordered without your yes. Please try again.
- #34 "a dessert under 150": run error: Genie hit a problem. Nothing was ordered without your yes. Please try again.
- #35 "a vegetarian dinner without dairy under 350": run error: Genie hit a problem. Nothing was ordered without your yes. Please try again.
- #36 "chicken biryani for two": run error: Genie hit a problem. Nothing was ordered without your yes. Please try again.
- #37 "jain food, gluten free": run error: Genie hit a problem. Nothing was ordered without your yes. Please try again.
- #38 "chinese food, I am allergic to soy": run error: Genie hit a problem. Nothing was ordered without your yes. Please try again.
- #40 "egg fried rice please": run error: Genie hit a problem. Nothing was ordered without your yes. Please try again.
