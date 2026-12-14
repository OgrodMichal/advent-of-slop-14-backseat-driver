# Backseat Driver

A voice-controlled rally game, made for day 14 ("Backseat driver") of
[Advent of AI Slop](https://advent-of-slop.quesma.com/day/14/).

Play it: https://ogrodmichal.github.io/advent-of-slop-14-backseat-driver/

You are the co-driver. The driver is a dachshund-shaped car that cannot see the road, so you read the pace notes
out loud and it does exactly what you say, right or wrong.

- "Left 3", "Right 5": direction and severity. 1 is a hairpin, 6 is nearly flat.
- "Jump": for a crest.
- "No": the driver forgets the last note it heard.
- "Go" starts, "Again" reruns the stage, "Next" moves to a longer one.

Call a corner faster than it is and the car slides wide or leaves the road; call it slower and it crawls. Say
nothing and it goes straight on into the trees.

It needs a browser with speech recognition (Chrome, Edge, Safari) and a microphone. Where there is none, a text
box appears and notes can be typed instead (`l3`, `r5`, `jump`).

## Sources

No external data, pictures or sounds. The road, the trees, the dog and the beeps are all drawn and synthesised in
the browser. Speech is recognised by the browser's own Web Speech API, which may send audio to the browser maker.

## How it was made

Built in one session with Claude Code (model: Claude Fable 5.2) from the Advent of AI Slop template: Vite and
TypeScript, a 2D canvas, no libraries. Token use was not recorded.

```sh
pnpm install
pnpm dev      # http://localhost:5173/
pnpm build
```
