// Turns what the browser's speech recognition hears into co-driver calls.

export type Call =
  | { kind: 'corner'; dir: 1 | -1; sev: number } // dir: 1 right, -1 left
  | { kind: 'jump' }
  | { kind: 'half'; dir: 1 | -1 } // a direction with no number after it
  | { kind: 'go' }
  | { kind: 'again' }
  | { kind: 'next' }
  | { kind: 'no' };

const DIRS: Record<string, 1 | -1> = {
  left: -1, lift: -1, lef: -1, l: -1,
  right: 1, write: 1, rite: 1, wright: 1, righty: 1, r: 1,
};

// Speech recognition likes to hear ordinary words instead of numbers.
const NUMS: Record<string, number> = {
  '1': 1, one: 1, won: 1, wan: 1, hairpin: 1,
  '2': 2, two: 2, to: 2, too: 2,
  '3': 3, three: 3, tree: 3, free: 3,
  '4': 4, four: 4, for: 4, fore: 4,
  '5': 5, five: 5, fife: 5, hive: 5,
  '6': 6, six: 6, sex: 6, sics: 6, sick: 6, flat: 6,
};

const WORDS: Record<string, Call['kind']> = {
  jump: 'jump', jumps: 'jump', jumped: 'jump', jumping: 'jump', crest: 'jump', bump: 'jump',
  go: 'go', start: 'go', begin: 'go',
  again: 'again', restart: 'again', retry: 'again',
  next: 'next',
  no: 'no', nope: 'no', wrong: 'no', cancel: 'no', undo: 'no', scratch: 'no',
};

/** `final` is false while the recogniser may still add words to the phrase. */
export function parse(text: string, final: boolean): Call[] {
  const tokens = text
    .toLowerCase()
    .replace(/([a-z])(\d)/g, '$1 $2')
    .replace(/(\d)([a-z])/g, '$1 $2')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
  const calls: Call[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    const next = tokens[i + 1];
    const dir = DIRS[t];
    if (dir !== undefined) {
      const sev = next === undefined ? undefined : NUMS[next];
      if (sev !== undefined) {
        calls.push({ kind: 'corner', dir, sev });
        i++;
      } else if (next === undefined && !final) {
        break; // the number may still be coming
      } else if (t.length > 1) {
        calls.push({ kind: 'half', dir });
      }
      continue;
    }
    if (t === 'hairpin' && next !== undefined && DIRS[next] !== undefined && next.length > 1) {
      calls.push({ kind: 'corner', dir: DIRS[next]!, sev: 1 });
      i++;
      continue;
    }
    const kind = WORDS[t];
    if (kind === 'jump' || kind === 'go' || kind === 'again' || kind === 'next' || kind === 'no') {
      calls.push({ kind });
    }
  }
  return calls;
}

export function callText(c: Call): string {
  if (c.kind === 'corner') return `${c.dir === 1 ? 'right' : 'left'} ${c.sev}`;
  if (c.kind === 'half') return c.dir === 1 ? 'right' : 'left';
  return c.kind;
}

export function sameCall(a: Call, b: Call): boolean {
  return callText(a) === callText(b);
}

/** `failed`: the browser has speech recognition but its service cannot be reached. `nomic`: no microphone. */
export type MicState = 'unsupported' | 'idle' | 'listening' | 'denied' | 'failed' | 'nomic';

interface RecResult {
  isFinal: boolean;
  0: { transcript: string };
}
interface RecEvent {
  resultIndex: number;
  results: { length: number; [i: number]: RecResult };
}
interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((e: RecEvent) => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  start(): void;
}
type RecognitionCtor = new () => Recognition;

export interface Listener {
  supported: boolean;
  start(): void;
}

/**
 * `onCall` gets a key that stays the same while the recogniser revises a phrase,
 * so a call that changes from "left 3" to "left 2" can be corrected instead of added twice.
 */
export function createListener(
  onCall: (key: string, call: Call) => void,
  onHeard: (text: string) => void,
  onState: (state: MicState) => void,
): Listener {
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
  if (Ctor === undefined) {
    onState('unsupported');
    return { supported: false, start() {} };
  }
  let session = 0;
  let wanted = false;
  let running = false;
  let stopped: MicState | null = null; // why listening ended for good, if it did
  const seen = new Map<string, string>();
  const rec = new Ctor();
  rec.lang = 'en-US';
  rec.continuous = true;
  rec.interimResults = true;
  rec.maxAlternatives = 1;
  rec.onstart = () => {
    running = true;
    onState('listening');
  };
  rec.onresult = (e) => {
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const res = e.results[i]!;
      const text = res[0].transcript;
      onHeard(text.trim());
      parse(text, res.isFinal).forEach((call, pos) => {
        const key = `${session}:${i}:${pos}`;
        const text = callText(call);
        if (seen.get(key) === text) return;
        seen.set(key, text);
        onCall(key, call);
      });
    }
  };
  rec.onerror = (e) => {
    // 'no-speech' and 'aborted' are ordinary: listening just starts again.
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') stopped = 'denied';
    else if (e.error === 'audio-capture') stopped = 'nomic';
    else if (e.error === 'network' || e.error === 'language-not-supported') stopped = 'failed';
    if (stopped) wanted = false;
  };
  rec.onend = () => {
    running = false;
    session++;
    seen.clear();
    if (wanted) setTimeout(begin, 200);
    else onState(stopped ?? 'idle');
  };
  function begin(): void {
    if (running) return;
    try {
      rec.start();
    } catch {
      // already starting
    }
  }
  return {
    supported: true,
    start() {
      wanted = true;
      stopped = null;
      begin();
    },
  };
}
