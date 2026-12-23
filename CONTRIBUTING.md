# Contributing to AI Tank Brawl

Thanks for helping make AI Tank Brawl better! Contributions of bots, engine
fixes, docs, map ideas and UI polish are all welcome.

## Quick start

```bash
git clone <your-fork>
cd ai-tank-brawl
node --test test/*.test.mjs      # 56+ tests, no dependencies
node validate.mjs --all          # protocol + smoke tests for bundled bots
node server.mjs --port 3000      # open http://localhost:3000
```

Node.js **20+** is required. The project has **zero runtime dependencies** —
please keep it that way unless there is a very strong reason.

## Contributing a bot

1. Put your strategy in `bots/your-bot.mjs` (use `bots/_template.mjs` and
   `bots/lib/kit.mjs` as a starting point).
2. Read [docs/BOT_API.md](docs/BOT_API.md) — it is the complete protocol guide.
3. Validate it: `node validate.mjs bots/your-bot.mjs`.
4. Benchmark it: `node bench.mjs bots/your-bot.mjs --suite standard`.
5. Add a short note (approach, score, known weaknesses) in your pull request.

Strategies run in separate processes and only receive the public observation
snapshot; they can submit **only** `throttle`, `turn`, `turret` and `fire`.
Game rules live exclusively in `engine.mjs` and cannot be changed by bots.

## Contributing to the engine / UI

- Keep the simulation **deterministic**: same seed + same commands = same
  result. Avoid `Math.random()` in host code.
- Every round change should keep the 60 Hz tick, draw-on-timeout and the
  process-isolated bot boundary intact.
- Run `node --test test/*.test.mjs` and `node validate.mjs --all` before
  opening a PR. Screenshots are welcome for UI changes.
- Follow the existing style: zero-dependency ESM, small modules, Chinese UI
  strings with bilingual docs.

## Commit / PR checklist

- [ ] Tests pass locally
- [ ] `node validate.mjs --all` passes
- [ ] Docs updated when behavior, API or rules change
- [ ] No generated data (`data/`, videos, logs) committed

## Reporting issues

Please include your OS, Node version, the command you ran, and (if possible)
the exact seed / lineup / rules to reproduce. For strategy questions, attach
the benchmark JSON or the browser console output.

## License

By contributing you agree that your contributions are licensed under the
MIT License (see [LICENSE](LICENSE)).
