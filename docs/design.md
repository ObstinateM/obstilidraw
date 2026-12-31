# Design system

The interface follows the look of Excalidraw: violet accent, white islands with a soft shadow, Assistant for text and Excalifont for the few large titles. Everything it is made of lives in three places.

- `src/web/design/tokens.css`: every colour, text size, space, height, radius, speed and layer. The dark theme, the larger targets for fingers and reduced motion are changes of tokens, not of components.
- `src/web/design/components.css` and `src/web/ui.tsx`: the components, their look and their behaviour.
- `pages.css`, `editor.css` and `present.css`: only the layout of one page, written with the tokens.

`tests/design.test.ts` fails when a colour, a text size, a space or a speed is written by hand outside the tokens.

## Which component

| To | Use |
| --- | --- |
| Do something | `Button`. One `primary` per view, `soft` for the rest, `ghost` in a toolbar, `danger` for what cannot be undone |
| Explain an icon, a face or a cut text | `tip("Name", "What it does")`, spread on the element. Never the `title` attribute |
| Show people | `Avatar`, `Avatars` (with `live` for those who are there), `PersonLine` in a list |
| Open details without leaving the page | `HoverCard`: pointer, click and keyboard |
| List things | `<ul className="list">`. Every line has the height of `--row` |
| Turn on or off at once | `Toggle` |
| Change a value in a list | `Select` with `className="select quiet"`: it reads as text, and shows it can change under the pointer |
| Do what is seldom done | `Menu`, beside the title of what it acts on. Never over a drawing, never a row of buttons at the foot of a dialog |
| Switch between two or three views | `Segments` |
| Explain, warn or refuse in place | `Notice` |
| Say what just happened | `say(t("Link copied"))`, with an action when it can be undone |
| Say that something is under way | `say.busy(t("Saving"))`, or `busy` in `useChange`. It only appears after a third of a second |
| Wait for a list | `Bones`, `CardBones`. `Loading` only when the shape of what comes is unknown |

## Rules

- Every text exists in English and in French. Write the English in the code, `t("Move {title}", { title })`, and its French in `src/web/french.ts`: a missing one is a type error. `plural` counts, `rich` puts elements inside a sentence, `heard` translates what the server says, `named` the names it gives. Leave room: French is often a third longer.
- Nothing moves by itself. What is loading already has its final size, a busy button keeps its width, a message appears under or over what is there. `tests/e2e/feel.spec.ts` measures it on every page, wide and on a phone.
- Every action answers: pressed at once, a message when it takes time, a message when it is done, and "Undo" when that is possible.
- A change that the server will most likely accept is shown before the answer (`now` in `useChange`), and taken back when it is refused.
- Motion says where something comes from. `--fast` answers the pointer, `--normal` shows something, `--slow` moves something large. People who ask for less motion get none.
