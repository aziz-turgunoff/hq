# HQ360 UI

The design system every screen builds on (Task 6b). Screens import from `../ui` only and use
tokens, never raw colours or sizes. Live reference of every component: `#/gallery` (signed in).

Principles (apple-design skill, spec §5.2): feedback on press, springs that start from the
on-screen value, restraint, translucent chrome over content, system type, light and dark
following the phone, reduced motion honoured everywhere.

## Tokens (`src/styles/tokens.css`)

| Group | Custom properties |
| --- | --- |
| Colour roles | `--bg` `--surface` `--surface-2` `--elevated` `--fill` `--fill-2` `--separator` `--label` `--label-2` `--label-3` `--tint` `--on-tint` `--tint-text` `--tint-soft` `--destructive` `--destructive-soft` `--success` `--warning` `--bar` `--sidebar` `--scrim` `--toast-bg` `--toast-label` |
| Stage colours | `--stage-review` … `--stage-done` (one per `STAGES` key) |
| Type | `--font` `--font-display` `--font-mono`; styles `--t-large` `--t-title1..3` `--t-headline` `--t-body` `--t-callout` `--t-subhead` `--t-footnote` `--t-caption` `--t-caption2`, with tracking `--t-*-track`. Classes `.t-large` … `.t-caption`, `.secondary`, `.tertiary`, `.tnum` |
| Spacing | `--s-1` (4) … `--s-9` (48), `--gutter` (page side padding) |
| Radii | `--r-xs` 6, `--r-sm` 8, `--r-md` 10, `--r-lg` 14, `--r-xl` 20, `--r-full` |
| Layout | `--nav-h` `--tabbar-h` `--sidebar-w` `--content-max` `--row-min` (44 phone / 40 laptop), `--safe-top/bottom/left/right` (device insets plus Telegram fullscreen insets) |
| Materials | `--blur-bar` `--blur-thick`, `--shadow-1..3`, `--edge-light` |
| Motion | `--dur-instant` `--dur-fast` `--dur-base`; `--spring` + `--spring-dur` (damping 1.0, response 0.35 s, as `linear()`), `--spring-bounce` + `--spring-bounce-dur` (damping 0.8, only after a flick), `--ease-out` / `--ease-in` (mirrored pair) |

Theme: light by default, dark by `prefers-color-scheme`. Inside Telegram, `<html data-theme>`
follows `WebApp.colorScheme` and the colour roles are overridden inline from `themeParams`
(`lib/telegram.ts`). `prefers-reduced-transparency` and `prefers-contrast: more` make bars solid.

Breakpoint: **900 px**. Below: bottom tab bar, bottom sheets, 17 px body. From 900: sidebar,
centred dialogs, 15 px body, wider gutters. Use `useIsDesktop()` / `DESKTOP_QUERY` in code.

## Components

| Component | Use |
| --- | --- |
| `Button` | `variant` primary (one per screen) / secondary / plain / destructive; `size` sm / md / lg; `loading`, `icon`, `block` |
| `IconButton` | icon only, `label` required; `variant` plain / filled / tinted; hit area ≥ 44 px |
| `ListGroup`, `ListRow` | inset grouped list. Row: `title`, `subtitle`, `detail`, `icon` + `iconColor`, `leading`, `trailing`, `chevron`, `destructive`, `center`, `onClick` / `href` |
| `Card` | surface; `interactive` adds press feedback and button semantics; `flush` |
| `Sheet` | `open`, `onClose` (must set open false), `title`, `headerLeading`, `headerTrailing` (default close button), `footer`. Phone: bottom sheet, drag the header down to dismiss (1:1, rubber band, momentum projection, velocity hand-off). ≥ 900: centred dialog. Focus trap, Escape, focus return, inert background, scroll lock. Put `data-autofocus` on the first field |
| `SegmentedControl` | `value`, `options`, `onChange`, `label`; sliding thumb, arrow keys |
| `TextField`, `TextArea`, `Select` | `label`, `hint`, `error` (inline, `aria-invalid`) plus native props |
| `Chip`, `Tag` | filter pill (`selected`); static label (`tone`, `dot` colour) |
| `Avatar` | initials, stable colour per name |
| `EmptyState` | `icon`, `title`, `message` (one line), `action`, `compact` |
| `Skeleton`, `SkeletonText` | loading placeholders; static under reduced motion |
| `ToastProvider`, `useToast()` | `show({ message, icon, action: { label, onAction }, duration, tone, onClose(reason) })`. Delete-with-undo: delete, show "Undo", restore in `onAction` (spec §5.1) |
| `LargeTitleHeader`, `PageShell` | iOS large title that collapses into a translucent bar on scroll; `eyebrow`, `subtitle`, `actions`, `leading`; `wide` for full-width content (Board columns) |
| `Spinner`, `Logo` | activity indicator; the app tile (vector, from `mark.ts`) |
| `Icon` | `name` from `icons.tsx` (24 grid, 1.75 stroke, currentColor), `size`, `weight` |

Helpers: `springTo`, `project`, `rubberband`, `VelocityTracker` (`motion.ts`) for gesture work
such as Board drag (Task 7); `useMediaQuery`, `useIsDesktop`, `useReducedMotion`, `useDelayed`.

## Screen skeletons and layouts for later tasks

- `screens/Today.tsx` (Task 9): top 3 (`rankToday` for the owner, due date for friends) with "See all",
  owner-only "waiting on others" (R20) and the monthly goal (inline edit, owner only). Rows hold two
  tap targets (task sheet, project link pushed with `from='today'`). Rules are pure in `lib/today.ts`.
  Also exports `TodaySkeleton`, `todayLabel()` (date in Asia/Tashkent).
- `screens/Board.tsx` (Task 7): the stage board. Phones stack stages as sections (an empty stage
  collapses to its header via `is-empty`) and drag between them by long-press; laptops scroll
  columns sideways. A card opens the project page; the board's sheet only creates. Owner: a
  "Personal" bucket row; friends: a "Tasks assigned to you" list for projects they cannot see.
  `lib/stages.ts`: `stageLabel`, `stageColor`. `lib/dnd.ts`: the shared drag sensors (6 px mouse,
  250 ms long-press touch), collision and auto-scroll. `components/`: `ProjectCard`,
  `ProjectSheet`, `ConfirmDialog`.
- `screens/Project.tsx` (Task 8): `#/project/<id>` (or `#/project/personal`), pushed over Board.
  Details, `Members`, `TaskList` (status columns with the Board's drag), and a marked
  `data-slot="task-10-money"` section for Task 10 (owner / co-founder only). `TaskSheet` (with
  `Comments`) mirrors RLS and tasks_guard via `lib/tasks.ts`; `lib/taskLabels.ts` has status and
  area names, status colours and short dates.
- `lib/data.ts`: the shared, typed data layer (see its header). `lib/position.ts`: `between()`.
- `screens/Money.tsx` (Task 10): filters (project, month), `SummaryCard` (spent / earned / net, "who put
  in what" on shared projects, "not counted: N without a rate"), by project, by month, entries; quick add
  in `components/MoneySheet.tsx`. One UZS/USD choice for every total: `lib/currency.ts`
  (`useDisplayCurrency`). Loading, save and delete-with-Undo: `lib/useMoney.ts`; pure rules:
  `lib/money.ts` (on top of `shared/money.ts`). `components/ProjectMoney.tsx` fills the project page's
  `task-10-money` slot (owner / co-founder only). Opening Money runs `backfillRates()`.
- `screens/People.tsx` (Task 10, owner): people with @username and open tasks; `components/PersonSheet.tsx`
  adds / edits (username rules in `lib/people.ts`) and turns access off/on with Undo.
- `screens/Settings.tsx`: account, language, appearance (follows the phone), install, about, sign out.

## App plumbing

- `lib/router.ts`: hash routes `#/today|board|money|people|settings|gallery|project/<id>`, `navigate(path, replace?, from?)`, `projectOrigin()` ('today' or 'board': where a project page was opened from),
  `goBack(to)` (a pushed page's back control: pops when opened from `to`, else replaces, so Android back never
  returns to it), `useRoute()`, `tabOf()`, `isUuid()`.
- `lib/auth.tsx`: `useAuth()` → `session`, `me`, `isOwner`, `isCofounder`, `loading`, `meStatus`
  (`idle | loading | ready | error`), `signOut`, `refreshMe`.
- `i18n`: `t()`, `useLang()`; its `setLang` is a user pick that persists to `people.language`.
- `lib/install.ts`: `useInstall()`, `promptInstall()`. `lib/telegram.ts`: `getTelegram()`, `haptic()`.
