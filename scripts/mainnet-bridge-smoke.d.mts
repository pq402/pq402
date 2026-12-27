/** The parts of the SDK that a test replaces are plain values, so this doesn't pin their types. */
export function run(options: {
  argv: string[];
  env: Record<string, string | undefined>;
  sdk: object;
  /** `@pq402xyz/sdk/qavvi`. Only `--qavvi` uses it. */
  qavvi?: object;
  dir: string;
  fetch?: typeof fetch;
  print?: (text: string) => void;
  pollMs?: number;
}): Promise<number>;
