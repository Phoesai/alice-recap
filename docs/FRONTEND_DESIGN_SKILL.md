# ALICE Recap — Frontend & UI/UX Design Skill

Every frontend change in `apps/web` MUST obey these 5 mandatory rules:

1. **Single-Source-of-Truth (Zero Duplicate Widgets)**
   - Before adding any preview box, action bar, or progress panel, locate and replace the existing component.
   - Never render two preview stages or multiple `Start Processing` bars on the same screen.

2. **Top Navbar Item Budget (Max 5 Links)**
   - Keep top navigation strictly to 5 primary destinations (`Hub`, `Studio`, `Library`, `All Tools ▾`, `Plans`) plus a compact right-side utility cluster (`Credits`, `Theme`, `MY/EN`, `Account ▾`).
   - Move secondary links (`Manual mode`, `Help`, `Settings`, `Admin`, `Sign out`) inside the `Account ▾` dropdown menu so nothing ever overflows horizontally at `1280px` width.

3. **Zero Overlapping / Floating Boxes**
   - Never use uncontained `fixed` or broken `sticky` overlays that cover headers or buttons.
   - Use clean CSS Grid (`grid-cols-1 lg:grid-cols-12` with `min-w-0` and `overflow-hidden`) so left controls and right preview sit cleanly side-by-side without overlapping.

4. **Theme Contrast Parity (Coral Cream Light & Midnight Crimson Dark)**
   - Never hardcode dark text (`text-black`, `text-slate-900`) on dark surfaces.
   - Always use semantic theme tokens (`text-brand-foreground`, `text-brand-muted`, `bg-brand-surface`) so text has >= 4.5:1 contrast in both light and dark modes.

5. **No Empty Placeholder Cards**
   - Never render `"coming soon"` cards or empty decorative containers in production pages.
