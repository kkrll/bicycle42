// The page's design system: its variables (design tokens), which the host draws in a view of its
// own in place of the page (the "tokens" pane; see Pane in protocol.ts). Types only.
//
// The overlay reads them from the page's stylesheets: every custom property a rule declares, with
// the rule it is in (so a variable has a value per theme), what it comes to on the root element,
// and how many rules use it. A stylesheet of another origin cannot be read as rules: its variables
// are those the root element has in effect, with no rule to name. Nothing is read unless the
// host's view asks ("view" until "stop"), and again only when asked ("refresh") or after a change
// the view made itself.
//
// The page changing its theme while the view is up (a class or an attribute of the root element's,
// the system's scheme) is told without being asked.
//
// A value the reviewer sets is the page's at once: written in the rule it is set for, in that
// rule itself (so the cascade is the page's own: its layers, its specificity, its order), and put
// back exactly; only a value with no rule named is in a stylesheet of the layer's own, over the
// page's. It stays until it is put back ("reset") or the page is loaded again. The agent is told
// by the host, in words: the overlay sends no note for it.
// Its strings are the page's own text: the host draws them as text, never as markup.

/** What a variable's value is, as far as it can be told from the value (and, for a font, the name). */
export type TokenKind = "colour" | "size" | "time" | "ease" | "shadow" | "font" | "number" | "other"

/** One rule that declares the variable: where ("`:root`", "`.dark`", "`@media (prefers-color-scheme:
 *  dark) :root`"), and the value as it is written there (`var(--gray-900)`, not what it comes to). */
export type TokenWhere = {
  scope: string
  value: string
  /** The declaration the root element's value comes from, of those whose selector matches it and
   *  whose conditions hold (at-rules, the stylesheet's media and whether it is on, an import's):
   *  at most one of a variable's. */
  on?: true
  /** The value written is itself a colour (no `var()` in it): that colour. */
  lch?: Lch
  /** The reviewer's value for this rule, not yet in the code; and what was written there. */
  set?: string
  was?: string
}

/** A colour as the page's own engine reads it, in OKLCH: lightness 0…1, chroma, hue in degrees,
 *  alpha 0…1. Not cut to sRGB (a display-p3 red has its own chroma); a grey has chroma 0. */
export type Lch = [l: number, c: number, h: number, alpha: number]

export type Token = {
  name: string
  kind: TokenKind
  /** What it comes to on the root element, the `var()`s in it put in. Of a variable only a
   *  component's rule declares (`local`), the value as that rule writes it. */
  value: string
  /** A colour: the value as a CSS colour, when the value itself is only its numbers
   *  (`--background: 0 0% 100%` is `hsl(0 0% 100%)`). */
  css?: string
  /** A colour, as the engine reads `value` (`css`, when it has one) in the page: `light-dark()`
   *  as the page's scheme has it. */
  lch?: Lch
  /** A colour whose value is only its numbers: the function its uses wrap it in
   *  (`hsl(var(--x) / 0.5)`: "hsl"; told from the name and the numbers when no use says), and
   *  whether the numbers are written with commas (`15, 23, 42`, for `rgba(var(--x), 0.5)`). A
   *  value set is to be written the same way, with no alpha of its own. Not given when the
   *  numbers carry an alpha of their own (`240 10% 4% / 0.5`): such a variable is not a colour
   *  here, and is changed as text. */
  bare?: { fn: "hsl" | "rgb" | "oklch"; commas?: true }
  /** Registered (`@property`, or from script): its syntax, whether it inherits, its initial value. */
  registered?: { syntax: string; inherits: boolean; initial?: string }
  /** A size: in px (a plain number: the number), to put a scale in order. */
  size?: number
  /** The rules that declare it, in the stylesheets' order; none when no readable rule does. */
  where: TokenWhere[]
  /** How many rules' declarations use it (`var(--name)`), other variables' included. */
  uses: number
  /** Not in effect on the root element: a component's own. */
  local?: true
  /** The reviewer's value where no rule is named for it (a variable no readable rule declares):
   *  set on the root element's rule.
   *  A value set for a rule is that rule's (`where[i].set`). `value` is what it now comes to. */
  set?: string
  /** …and what it came to before. */
  was?: string
  /** A value is set and the page's own declaration still wins (an `!important` in a layer, a
   *  registered property that will not take the value, a rule whose value does not show on the
   *  rule's own elements, a rule that could not be written): what is shown is not what was set. */
  held?: true
}

/** Two colour variables one rule uses together, text on ground: `color: var(--fg)` and
 *  `background-color: var(--bg)` (or `background`) in the same rule. What contrast is asked of. */
export type TokenPair = { fg: string; bg: string; rules: number; where: string[] }

/** A value the page's rules write out themselves, with no variable: a colour, or a size where
 *  the page has a scale of that kind (spacing, radius, text). What a suggestion is made of. */
export type LooseValue = {
  kind: "colour" | "space" | "radius" | "text"
  /** As it is written most often. */
  value: string
  /** How many rules write it, and a few of their selectors. */
  rules: number
  where: string[]
  /** The variables that say the same (a size: of this kind only), the most used first. None: the
   *  page has no variable for it. */
  tokens: string[]
  /** A colour: as the page's engine reads it. */
  lch?: Lch
}

export type TokensView = {
  tokens: Token[]
  /** Values written out in two rules or more (a size: three) or that a variable already says,
   *  the most written first, sixty at most. */
  loose: LooseValue[]
  /** The pairs of colour variables rules use together, the most used first, two hundred at most. */
  pairs: TokenPair[]
  /** Stylesheets that could not be read as rules (another origin's). */
  unread: number
  /** There are more variables than are listed. */
  partial: boolean
}

/** What the host's view asks. "view": it is shown, read the variables (and again on "refresh")
 *  until "stop". "set": this value for the variable, on the page at once, in one rule: `scope` is
 *  the rule's place in the variable's `where`; without it, the declaration in effect on the root
 *  element (`on`); else, of a variable the root element has none of (`local`), the first rule
 *  listed; else the root element's own rule. The other rules (another
 *  theme's) keep theirs. An empty value puts that one back. "reset": every value put back. */
export type TokensAct =
  | { type: "view" }
  | { type: "stop" }
  | { type: "refresh" }
  | { type: "set"; name: string; value: string; scope?: number }
  | { type: "reset" }
