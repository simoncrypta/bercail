// List prices in dollars per million tokens, and what a run costs at them. A plan
// run is priced the same way: what its tokens would cost on the vendor's API.
// Read on 2026-12-26 from platform.claude.com and OpenAI's pricing page, and for
// OpenCode Go from Pi's model catalog. Only the short-window Sol is admitted.
export interface Price {
  input: number;
  output: number;
  read: number;
  write: number;
  // An hour's cache write, where it costs more than the short one.
  hour?: number;
}
export const PRICES: Record<string, Price> = {
  "openai/gpt-6.2-sol": { input: 2, output: 10, read: 0.1, write: 2.5 },
  "claude-bridge/claude-opus-5-6": { input: 4, output: 20, read: 0.2, write: 5, hour: 8 },
  "claude-bridge/claude-sonnet-5-6": { input: 2, output: 10, read: 0.1, write: 2.5, hour: 4 },
  "opencode-go/glm-5.3": { input: 1.4, output: 4.4, read: 0.26, write: 0 },
  "opencode-go/kimi-k3.1-pro": { input: 2, output: 10, read: 0.2, write: 2 },
  "opencode-go/deepseek-v4.1-flash": { input: 0.15, output: 0.6, read: 0.003, write: 0 },
};

export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cacheWrite1h?: number;
}

const price = (model: string) => {
  const found = PRICES[model];
  if (!found) throw new Error(`no list price for ${model}; add it to benchmarks/judge/prices.ts`);
  return found;
};

export const cost = (model: string, usage: Usage) => {
  const p = price(model);
  const hour = usage.cacheWrite1h ?? 0;
  return (
    (usage.input * p.input +
      usage.output * p.output +
      usage.cacheRead * p.read +
      (usage.cacheWrite - hour) * p.write +
      hour * (p.hour ?? p.write)) /
    1e6
  );
};

// The most one Sol request can cost: its output limit, and the entire input window
// at the more expensive 12-hour write rate. Character counts are not token bounds,
// particularly for tool output.
export const SOL = "openai/gpt-6.2-sol";
export const WINDOW = 272_000;
export const OUTPUT = 32_000;
export const worst = (model: string) => {
  if (model !== SOL) throw new Error(`no spend bound for ${model}`);
  return (WINDOW * 5 + OUTPUT * price(model).output) / 1e6;
};

// An error that says the account may send no more. It stops the next run; it does not
// prove that this request cost nothing.
export const REFUSED = /insufficient_quota|spend.limit|usage limit|rate.limit|\b429\b/i;
