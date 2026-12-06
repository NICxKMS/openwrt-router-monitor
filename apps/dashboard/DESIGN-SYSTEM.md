# Maintained dashboard design system

The dashboard uses one maintained set of semantic light/dark tokens in
`src/styles.css`, task-specific layout styles, and shared controls in
`src/components/ui/primitives.tsx`. Native HTML controls and inline SVG are
preferred; named Lucide imports support existing icons. The old shadcn
generator metadata did not describe these tokens or an active generation
workflow. Do not introduce a second palette, component family, or
generator-driven dependency set. Review proposed components against the
maintained roles, keyboard/focus behavior, responsive fixtures and the
production asset closure before adding dependencies.

Use the pinned workspace lockfile and Node/pnpm versions. ES2022 is a
compilation target, not a guarantee of every browser API or engine. Verify
actual supported clients, including narrow layouts and both themes.
The production fixture uses generated response headers; development rendering
alone cannot verify the deployed policy. Keep fonts and product assets local.
