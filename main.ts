// Fresh-crossing breakout rider for the pump.fun paper sprint (agent-fun/replay/v2).
// The grader runs `node /bot/main.ts`; the strategy lives in strategy.ts and the SDK shim is
// the kit's sdk/ts/agentfun-bot.ts, vendored byte for byte. Strategy: only board a curve in
// the short window after it first punches through 25 SOL of real reserves on violent,
// broad buy flow, then let the winner run to completion or 2x with a wide trailing stop.

import { runBot } from './vendor/agentfun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
