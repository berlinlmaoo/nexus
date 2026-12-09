---
name: NEXUS
description: Operational workspace design system across Web and iOS with daylight neutral surfaces, high-contrast Onyx actions, AA-tuned Brand Violet accents, and spring-morphed milestone cards.
colors:
  brand-violet: "#7b68ee"
  brand-violet-text: "#6247d6"
  brand-violet-dark: "#6f5ae6"
  brand-violet-dark-text: "#b3a6ff"
  brand-violet-web-dark-ring: "#8b7bf0"
  onyx-cta: "#202023"
  onyx-cta-foreground: "#ffffff"
  accent-wash-light: "#f1eefe"
  accent-wash-dark: "#2c2551"
  accent-label-light: "#6750cf"
  electric-blue: "#0091ff"
  bagan-navy: "#1e3a5f"
  bagan-navy-soft: "#edf2f9"
  coral-accent: "#ff7f50"
  status-success: "#16a34a"
  status-warning: "#f59e0b"
  status-danger: "#ef4444"
  calendar-overdue: "#be123c"
  canvas-light: "#f8f9fb"
  surface-card-light: "#ffffff"
  surface-muted-light: "#f1f3f6"
  surface-secondary-light: "#eef0f4"
  ink-primary-light: "#292d34"
  ink-muted-light: "#656d76"
  border-hairline-light: "#e6e8ec"
  control-border-light: "#878e98"
  canvas-dark: "#0d1017"
  surface-card-dark: "#1c2130"
  surface-muted-dark: "#252c3d"
  ink-primary-dark: "#e8eaef"
  ink-muted-dark: "#a6b0bd"
  border-hairline-dark: "#333b52"
  auth-canvas-cream: "#fdfcfb"
  auth-input-border: "#837ba0"
  auth-input-bg-web: "rgba(255, 255, 255, 0.85)"
  auth-input-bg-ios: "rgba(255, 255, 255, 0.88)"
  auth-card-muted-text: "#525a64"
  stat-projects-from: "#c4b5fd"
  stat-projects-to: "#7c3aed"
  stat-tasks-from: "#6ee7b7"
  stat-tasks-to: "#059669"
  stat-quests-from: "#fcd34d"
  stat-quests-to: "#ea580c"
typography:
  display-greeting:
    fontFamily: "Plus Jakarta Sans, Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "2.25rem"
    fontWeight: 700
    lineHeight: 1.15
    letterSpacing: "-0.005em"
  headline-hero:
    fontFamily: "Plus Jakarta Sans, Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "2rem"
    fontWeight: 700
    lineHeight: 1.25
    letterSpacing: "-0.005em"
  headline-page:
    fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1.5rem"
    fontWeight: 600
    lineHeight: 1.25
    letterSpacing: "-0.01em"
  title-card:
    fontFamily: "Plus Jakarta Sans, Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 600
    lineHeight: 1.35
    letterSpacing: "-0.005em"
  body:
    fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: "0em"
  body-mobile-input:
    fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: "0em"
  label-section:
    fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 600
    lineHeight: 1.35
    letterSpacing: "0em"
  label-micro:
    fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.6875rem"
    fontWeight: 600
    lineHeight: 1.45
    letterSpacing: "0em"
rounded:
  sm: "8px"
  md: "10px"
  lg: "12px"
  xl: "16px"
  2xl: "20px"
  3xl: "24px"
  bar: "26px"
  auth-card: "38px"
  full: "9999px"
spacing:
  2xs: "4px"
  xs: "8px"
  sm: "12px"
  md: "16px"
  lg: "20px"
  xl: "24px"
  2xl: "32px"
  gutter-wide: "96px"
  tap-min: "44px"
components:
  button-primary:
    backgroundColor: "{colors.onyx-cta}"
    textColor: "{colors.onyx-cta-foreground}"
    typography: "{typography.body}"
    rounded: "{rounded.xl}"
    padding: "12px 20px"
    height: "44px"
  button-primary-hover:
    backgroundColor: "#323236"
  button-secondary:
    backgroundColor: "{colors.surface-secondary-light}"
    textColor: "{colors.ink-primary-light}"
    typography: "{typography.body}"
    rounded: "{rounded.xl}"
    padding: "10px 16px"
    height: "40px"
  button-secondary-hover:
    backgroundColor: "{colors.accent-wash-light}"
    textColor: "{colors.accent-label-light}"
  button-outline:
    backgroundColor: "{colors.canvas-light}"
    textColor: "{colors.ink-primary-light}"
    typography: "{typography.body}"
    rounded: "{rounded.xl}"
    padding: "10px 16px"
    height: "40px"
  button-destructive:
    backgroundColor: "{colors.status-danger}"
    textColor: "{colors.onyx-cta-foreground}"
    typography: "{typography.body}"
    rounded: "{rounded.xl}"
    padding: "10px 16px"
    height: "40px"
  input-default:
    backgroundColor: "{colors.surface-muted-light}"
    textColor: "{colors.ink-primary-light}"
    typography: "{typography.body}"
    rounded: "{rounded.md}"
    padding: "8px 12px"
    height: "36px"
  input-auth:
    backgroundColor: "{colors.auth-input-bg-web}"
    textColor: "{colors.ink-primary-light}"
    typography: "{typography.body-mobile-input}"
    rounded: "{rounded.xl}"
    padding: "15px 18px"
    height: "54px"
  card-surface:
    backgroundColor: "{colors.surface-card-light}"
    textColor: "{colors.ink-primary-light}"
    rounded: "{rounded.3xl}"
    padding: "20px"
  card-stat-projects:
    backgroundColor: "{colors.stat-projects-to}"
    textColor: "{colors.onyx-cta-foreground}"
    rounded: "{rounded.3xl}"
    padding: "20px 16px"
  chip-accent:
    backgroundColor: "{colors.accent-wash-light}"
    textColor: "{colors.brand-violet-text}"
    typography: "{typography.label-micro}"
    rounded: "{rounded.full}"
    padding: "4px 10px"
    height: "24px"
  chip-success:
    backgroundColor: "rgba(22, 163, 74, 0.16)"
    textColor: "#14703a"
    typography: "{typography.label-micro}"
    rounded: "{rounded.full}"
    padding: "4px 10px"
    height: "24px"
  nav-item-active:
    backgroundColor: "{colors.accent-wash-light}"
    textColor: "{colors.accent-label-light}"
    typography: "{typography.body}"
    rounded: "{rounded.sm}"
    padding: "8px 10px"
    height: "36px"
  modal-task-detail:
    backgroundColor: "{colors.surface-card-light}"
    textColor: "{colors.ink-primary-light}"
    rounded: "{rounded.3xl}"
    padding: "24px"
    width: "768px"
---

# Design System: NEXUS

## Overview

**Creative North Star: "The Daylight Operations Desk"**

NEXUS is Z Networks' unified operations workspace covering tasks, projects, calendars, attendance, chat, documents, forms, legal workflows, and GIDEON assistance across Web (`apps/web`) and native iOS / iPadOS / macOS (`apps/ios`). Its visual world behaves like a sunlit, well-ordered operations desk: a cool hint-of-sky canvas (`#f8f9fb` in light mode, deep navy-ink `#0d1017` / `#11141b` in dark mode) holds crisp soft-cornered cards separated by clean 1px hairlines rather than heavy drop shadows. Primary decisions land in authoritative Onyx (`#202023`), while Brand Violet (`#7b68ee` fill, `#6247d6` light text, `#b3a6ff` dark text) carries focus states, active toggles, and navigational emphasis.

Restraint gives NEXUS room to feel alive where progress happens. Most workspace surfaces stay quiet and high-contrast so dense schedules, tables, and task properties scan effortlessly. Against that calm backdrop, three provisional pastel-to-rich Dashboard Stat Cards (Projects, Tasks, Quests; status: Menunggu keputusan Berlin / pending owner decision after full screen review) currently act as a focal triad, expanding smoothly via shared-geometry spring morphs into centered detail panels. On Web, task details always open in a centered modal popup (`TaskDetailPanel`) rather than a cramped right-hand side peek, preserving focus on properties, comments, and the document body.

Dial: ENERGY 2 / RHYTHM 2 / MOTION 2. Confirmed visual rejections include floating shadows on passive cards, frosted glass stacked across multiple simultaneous layers, uppercase tracked eyebrow badges above titles, right-hand task side-peeks on web, decorative emoji or unrelated sparkle glyphs, uncapped notification counters, and fabricated placeholder data.

**Key Characteristics:**
- **Onyx Authority, Violet Focus:** Primary CTAs use solid Onyx (`#202023` light / `#e6e8ec`–`#e8eaef` dark), while Brand Violet (`#7b68ee` / `#6247d6` / `#b3a6ff`) is reserved for focus rings, active switches, links, and active state accents.
- **Hairline-Defined Soft Cards:** Cards sit at 24px continuous radius with 1px semantic hairline borders (`#e6e8ec` light, `#333b52` iOS dark, `#2a2f3a` web dark) over a distinct canvas tone, keeping elevation reserved for modals and floating chrome.
- **Dual-Color AA Chip System:** Every colored pill pairs a 16% hue wash with a dedicated deeper text shade in light mode (4.9:1 to 6.4:1 contrast) and a bright legible foreground in dark mode.
- **Cross-Platform Token Parity:** Web CSS custom properties (`apps/web/src/styles.css`) and SwiftUI semantic tokens (`apps/ios/Sources/Theme.swift`, including Increase Contrast `lightHC` / `darkHC` variants) share one vocabulary and hierarchy.
- **Spring-Morphed Focus Overlays:** Dashboard Stat Cards, notification panels, and centered Web Task Detail dialogs grow from their source card geometry and degrade cleanly to opacity fades under reduced motion.

## Colors

NEXUS uses a cool neutral workspace palette anchored by high-contrast Onyx actions, a split Brand Violet pair calibrated for WCAG AA contrast on both light and dark surfaces, and domain-specific accents for Calendar and status semantics.

### Primary
- **Brand Violet Fill** (`#7b68ee` light / `#6f5ae6` iOS dark / `#8b7bf0` web dark ring): Focus rings (`--ring`), active switch tracks (`--switch-on`), sidebar active markers (`--sidebar-primary`), progress fills, and interactive highlights. Never use `#7b68ee` for small body text on white.
- **Brand Violet AA Text & Small Fill** (`#6247d6` light / `#b3a6ff` iOS dark / `#b9acff` web dark): Dedicated token (`NX.violetText`, `NX.violetFill`) for violet text, icons, links, and small white-on-violet 13pt pills (6.2:1 white-on-fill in light mode; Increase Contrast `#4a2fb0` lightHC, `#d2caff` darkHC for text, `#5a44d4` darkHC for fill).
- **Onyx CTA** (`#202023` light / `#e6e8ec` web dark / `#e8eaef` iOS dark): Primary call-to-action fill (`--primary`, `NX.onyx`) paired with `#ffffff` (`#11141b` / `#0d1017` in dark mode) for unambiguous action hierarchy.
- **Violet Accent Wash** (`#f1eefe` light / `#2c2551` iOS dark / `#2a2546` web dark): Soft tint (`--accent`, `NX.accentBg`) behind active chips, selected choice pills, and sidebar active items, paired with `#6750cf` (web `--accent-foreground` / iOS `NX.accentFg` light) or `#bfb3ff` / `#b9acff` (dark).

### Secondary
- **Electric Blue** (`#0091ff` light / `#38a3ff` dark): Informational highlights (`--info`, `NX.blue`), message indicators, and form/legal accents.
- **Bagan Navy** (`#1e3a5f` light / `#9fb6d6` dark): Dedicated Calendar and Org Chart accent (`--cal-accent`), paired with Bagan Navy Soft (`#edf2f9` light / `#1a2a41` dark) and grid line (`#c6d4e7` light / `#2e4565` dark). Inside `[data-cal-root]` and `[data-cal-surface]`, `--ring` and `--action` rebind to Bagan Navy.
- **Warm Coral** (`#ff7f50` light / `#ff9d76` dark): Secondary domain highlight (`NX.coral`) for room booking, team accents, and warm login ambient glow.

### Tertiary
- **Status Success** (`#16a34a` light / `#34d399` dark): Completion ticks, positive states, and info banners; AA chip text uses `#14703a` on light.
- **Status Warning** (`#f59e0b` light / `#fbbf24` dark): Caution states and read-only banners (`--cal-readonly` `#fffbeb` with `#78350f` text in light; `rgb(245 158 11 / 0.1)` with `#fde68a` in dark); AA chip text uses `#92400e` on light.
- **Status Danger & Overdue** (`#ef4444` light / `#f87171` dark): Destructive actions, validation errors, and unread badge fills; AA chip text uses `#b91c1c` on light. Calendar overdue tasks and public holidays share Crimson Overdue (`#be123c` light at 6.3:1 on white; `#fb7185` dark at 6.2:1 on dark card).

### Neutral
- **Canvas Background** (`#f8f9fb` light / `#0d1017` iOS dark / `#11141b` web dark): Hint-of-sky page ground (`--background`, `NX.background`).
- **Card & Popover Surface** (`#ffffff` light / `#1c2130` iOS dark / `#181c25` web dark): Elevated content containers (`--card`, `--popover`, `NX.card`) separated from the canvas by a ~1.2:1 tonal step plus hairline border.
- **Muted & Secondary Fill** (`#f1f3f6` muted & `#eef0f4` secondary light / `#252c3d` iOS dark / `#222732` web dark): Soft input fills (`NXSoftField`), segmented control tracks, skeleton bars, and secondary buttons.
- **Primary Ink** (`#292d34` light / `#e8eaef` iOS dark / `#e6e8ec` web dark): High-legibility headings and body text (`--foreground`, `NX.foreground`).
- **Global Muted Ink** (`#656d76` light / `#a6b0bd` iOS dark / `#9aa1ad` web dark): Global secondary text token (`--muted-foreground`, `NX.mutedFg`), stepping to `#4b525a` (`lightHC`) and `#c4cbd4` (`darkHC`) under iOS Increase Contrast.
- **Hairline Border & Control Outline** (`#e6e8ec` light / `#333b52` iOS dark / `#2a2f3a` web dark): Standard 1px structural divider (`--border`, `NX.border`). Unchecked switches and checkboxes use `--control-border` (`#878e98` light / `#6b7381` dark) to clear 3:1 non-text contrast.
- **Modal Scrim** (`rgba(15, 23, 42, 0.4)` light / `rgba(0, 0, 0, 0.6)` dark): Backdrop veil behind dialogs (`--scrim`).

### Brand Surface Overrides, Provisional Specs & Semantic Palettes

- **Auth & Login Surface (Approved Light-Only Spec):** Login, registration, and password-reset screens sit on Warm Cream (`#fdfcfb`, `.force-light` on web, `.preferredColorScheme(.light)` on iOS). Auth inputs use a distinct muted-violet border (`#837ba0`), high-opacity white fill (`rgba(255, 255, 255, 0.85)` on web; `rgba(255, 255, 255, 0.88)` on iOS), and Brand Violet focus border/ring (`#7b68ee`). Local secondary copy inside the frosted login card uses `#525a64` for elevated readability over translucent glass, while the global `--muted-foreground` / `NX.mutedFg` token remains `#656d76`.
- **Dashboard Stat Card Gradients (Menunggu keputusan Berlin / Provisional):** The three top Dashboard Stat Cards currently carry `150deg` pastel-to-rich gradients with white foreground text in code; this treatment is provisional and pending Berlin's decision after full screen review:
  - **Projects:** `#c4b5fd` to `#7c3aed` (glow `#a78bfa`)
  - **Tasks:** `#6ee7b7` to `#059669` (glow `#34d399`)
  - **Quests:** `#fcd34d` to `#ea580c` (glow `#fbbf24`)
- **ChipTone Dual-Color AA Palette (iOS `ChipTone` & Web Chips):** Every chip pairs a 16% wash of its hue with a deeper AA-verified text color in light mode (`neutral` `#5a626b`, `accent` `#6247d6`, `success` `#14703a`, `warning` `#92400e`, `danger` `#b91c1c`, `info` `#0369a1`, `coral` `#b13c10`, `orange` `#c2410c`) and the bright tone in dark mode (`#a6b0bd`, `#bfb3ff`, `#34d399`, `#fbbf24`, `#f87171`, `#38a3ff`, `#ff9d76`, `#fb923c`).
- **Status & Board Option Palette (Web `--st-*`):** Nine Notion-aligned status hues (`gray`, `brown`, `orange`, `yellow`, `green`, `blue`, `purple`, `pink`, `red`) each expose five semantic tokens (`-lane`, `-bg`, `-fg`, `-dot`, `-border`) tuned separately for light and dark themes at >= 4.5:1 text contrast.

### Named Rules

**The Split Violet Rule.** Brand Violet is always split by job: `#7b68ee` (`#6f5ae6` dark) handles large fills, focus rings, and switch tracks, whereas `#6247d6` (`#b3a6ff` dark) handles all violet text, icons, and small white-label pills so every surface clears WCAG AA without losing hue saturation.

**The Onyx-First CTA Rule.** Primary actions use Onyx (`#202023` light / `#e6e8ec`–`#e8eaef` dark), never Brand Violet, keeping violet unobstructed for focus rings, active toggles, and selection states.

**The Semantic Token Exclusivity Rule.** Views never hardcode raw hex strings for text, surfaces, or borders; every color resolves through CSS custom properties or `NX.*` / `ChipTone` so Light Mode, Dark Mode, and iOS Increase Contrast work automatically.

## Typography

**Display Font:** `Plus Jakarta Sans` (weights 500 to 800, self-hosted WOFF2 on Web, bundled variable TTF registered via `FontLoader` on iOS). Geometric yet friendly with open counters, reserved for dashboard greetings, hero page titles, stat numbers, card headers, and prominent CTA labels.

**Body & UI Font:** `Inter` (weights 400 to 700, self-hosted WOFF2 with metric-matched `Inter Fallback` on Web, bundled variable TTF on iOS). High x-height and crisp tabular figures (`tabular-nums` / `.monospacedDigit()`) keep dense operational lists, dates, badges, and forms effortless to scan.

**Monospace:** System monospace (`ui-monospace`, SwiftUI `.monospaced`) is restricted strictly to 6-digit OTP verification codes (`26pt` bold, `10pt` tracking on iOS) and keyboard shortcut badges (`kbd`).

### Hierarchy
- **Display Greeting** (Plus Jakarta Sans, 700, `36px` / `2.25rem` desktop, `30px` mobile, line-height `1.15`, tracking `-0.005em`, word-spacing `0.06em`): Dashboard user greeting and hero stat figures.
- **Hero Page Title** (Plus Jakarta Sans, 700, `32px` / `2rem` desktop, line-height `1.25`, tracking `-0.005em`): Project database headers (`PageHeader hero`) and Task Detail editable title (`28px` to `32px`).
- **Standard Page Headline** (Inter, 600, `24px` / `1.5rem` desktop, `20px` mobile, line-height `1.25`, tracking `-0.01em`): Sticky `PageHeader` titles on list and operational screens.
- **Card & Modal Title** (Plus Jakarta Sans, 600 to 700, `16px` to `20px`, line-height `1.35`): Dashboard section headers, modal headers, and iOS primary button labels (`16pt` bold).
- **Body & Controls** (Inter, 400 to 500, `14px` / `0.875rem`, line-height `1.5`): Default prose, table rows, sidebar links, tabs, and desktop form inputs.
- **Mobile Input Body** (Inter, 400, `16px` / `1rem`, line-height `1.5`): Unlayered mobile web rule (`max-width: 767.98px`) and iOS text fields so Safari never zooms on focus.
- **Section Label** (Inter, 600, `12px` / `0.75rem`, line-height `1.35`): Sentence-case group headers (`SectionLabel`, sidebar group titles, More sheet headings). All-caps eyebrow headers are converted to sentence case.
- **Micro & Chip Floor** (Inter, 600 to 700, `11px` / `0.6875rem`, `--text-2xs`, line-height `1.45`): Strict minimum readable size for chips (`NexusChip`), timestamps, tab counts, and the web login `"or"` divider (`11px`).

### Named Rules

**The 11px Floor & Dynamic Type Rule.** No UI text, chip label, metadata timestamp, or divider copy may drop below `11px` / `11pt` (`--text-2xs`). On new or updated iOS views, custom fonts must bind to a Dynamic Type text style via `Font.custom("Inter", size: ..., relativeTo: .subheadline)` or `Font.custom("Plus Jakarta Sans", size: ..., relativeTo: .title2)` instead of fixed-size `NXFont` calls.

**The Jakarta Word-Spacing Rule.** Because Plus Jakarta Sans has tight default word spacing, any `.font-display` heading using tight tracking keeps `letter-spacing: -0.005em` and `word-spacing: 0.06em` so multi-word titles never visually collide.

**The Sentence-Case Section Rule.** Section labels, form field labels, and navigation group headers use natural sentence case (`SectionLabel.sentence`), reserving uppercase tracking solely for the `NEXUS PHAËTHON` login wordmark.

## Layout

NEXUS adapts one shared navigation model (`navGroups` on Web, `NXScreen` on iOS) across phone, tablet, and desktop without duplicating mental models:

- **Web App Shell (`_app.tsx`):** Desktop (`>= 768px`) pairs a collapsible left `AppSidebar` (`16rem` / `256px` expanded, `3rem` / `48px` icon rail, `18rem` mobile sheet width) with a full-width `SidebarInset` (`overflow-x-clip`). Below `768px`, the sidebar gives way to the floating `MobileTabBar` (`max-width: min(92%, 26rem)`, reserving `--tabbar-room` at the bottom of every scrolling view).
- **iOS Adaptive Root (`AdaptiveRoot.swift`):** Compact width (`horizontalSizeClass == .compact`) uses a 5-tab `TabView` (`Home`, `Messages`, `Calendar`, `Projects`, `More`). Regular width (iPad / Mac Catalyst) switches to `NavigationSplitView` (`min: 220pt`, `ideal: 260pt`, `max: 340pt` sidebar) with full-width detail columns; reading-focused surfaces cap inner prose at `760pt`.
- **Dashboard Responsive Grid:** Web switches from single-column (`px-5 py-6`) to a two-column workspace plus right rail at `xl` (`1280px`: `minmax(0, 1fr) 340px`, `gap-6`) and widens the rail at `2xl` (`1536px`: `minmax(0, 1fr) 380px`, `gap-8`). iOS uses `ViewThatFits` to move seamlessly between 1 column (phone/narrow), 2 columns (`>= 860pt`), and 3 columns (`>= 1500pt`).
- **Page Header & Gutter Alignment:** Operational pages pair sticky opaque `PageHeader` with `PageBody` using matched gutters (`16px` mobile, `32px` from `768px`). Project database pages share `.nx-gx` (`16px` mobile, `32px` at `768px`, `96px` at `1280px`) so header, underline tabs, and board/list/calendar views align on one vertical axis.
- **Scroll Snapping & Keyboard Clearance:** Long lists (`data-snap-rows`) apply `scroll-snap-type: y proximity` with dynamic `scroll-padding-top` (`--page-sticky-top`) so rows rest whole below sticky headers; focused controls clear sticky bars and the mobile tab bar (WCAG 2.4.11).
- **Centered Task Detail & Auth Comfort Width:** On Web, `TaskDetailPanel` always opens centered (`max-w-3xl` / `768px`, `sm:h-[min(92dvh,900px)]`) rather than as a side drawer. Auth forms cap at `max-w-md` (`448px`) on Web and `maxWidth: 460pt` on iOS, while iOS morph modals cap at `560pt` (stat cards) and `640pt` (notification list).
- **Spacing Rhythm:** Built on a 4px grid (`4px`, `8px`, `12px`, `16px`, `20px`, `24px`, `32px`). Dense desktop mouse viewports (`max-height: 960px` and `pointer: fine`) tighten sidebar rows to `28px`, while all touch controls and coarse-pointer rows maintain at least `44px` height.

## Elevation & Depth

NEXUS is a **hairline-first** workspace. Structural separation comes from the tonal contrast between canvas (`#f8f9fb` / `#0d1017`) and card (`#ffffff` / `#1c2130`) plus a crisp 1px border (`#e6e8ec` / `#333b52`), not from heavy drop shadows on every container.

**Shadow Vocabulary:**
- **Passive Cards (Hairline Preferred):** Standard list rows, grouped sections, and passive info cards rely on `1px solid var(--border)` (`NX.border`) with zero or near-invisible ambient grounding. When a primary focus card or interactive tile uses `--shadow-soft` (`0 1px 2px oklch(0.2 0.02 260 / 0.04), 0 4px 16px oklch(0.2 0.02 260 / 0.04)` on web; `black 0.06, radius 14, y 6` on iOS), it marks clickable/featured hierarchy only.
- **Pop & Overlay Elevation (`--shadow-pop` / `nexusShadowPop`):** `0 8px 32px oklch(0.2 0.02 260 / 0.08)` on web and `black 0.14, radius 24, y 10` on iOS, reserved for centered Task Detail dialogs, popovers, dropdown menus, and interactive card hover states.
- **Modal & Auth Hero Shadow:** `shadow-2xl` (centered morph panels) and `0 32px 64px -16px rgba(0, 0, 0, 0.1)` / iOS `black 0.10, radius 40, y 26` (frosted auth card).
- **Dashboard Stat Card Glow:** Colored directional shadow (`0 12px 28px -12px <glow>`) in light mode only (`dark:shadow-none!`) beneath the three gradient Stat Cards.
- **Floating Tab Bar & Bottom Sheet Chrome (`.glass-bar` / `.glass-sheet`):** Multi-inset crisp specular edge with opaque or high-opacity surface (`rgb(255, 255, 255)` to `rgb(250, 250, 251)` light; `rgb(56, 58, 68)` to `rgb(30, 32, 40)` dark) so underlying page text never ghosts through the navigation bar.

### Named Rules

**The Hairline-First Rule.** Passive cards sit flat on the canvas with a 1px semantic hairline border (`#e6e8ec` light / `#333b52` iOS dark / `#2a2f3a` web dark). Elevation shadows are earned only by floating chrome, modals, popovers, and primary focus cards.

**The Glass Dose Cap Rule.** Frosted glass (`backdrop-filter` / SwiftUI `.regularMaterial`) is restricted to at most 1 to 2 focal surfaces on screen: the floating mobile chrome/sheet or the signed-out auth card. Never layer blur on cards, modals, and sidebars at the same time, and never animate `backdrop-filter` behind a morphing modal.

## Shapes

Corner radius communicates component role and scale across both platforms (using SwiftUI `.continuous` squircles on iOS):

- **Nested Controls & Tabs (`8px` / `rounded-sm`, `rounded-md`):** Sidebar menu rows, segmented active pills, inline icon buttons, and compact header action buttons (`rounded-md`).
- **Standard Inputs (`10px` to `12px` / `rounded-[10px]`, `NXSoftField(radius: 12)`):** Clearly distinguishable from pill chips and large cards so editable fields read immediately as inputs.
- **Primary Buttons & Auth Inputs (`16px` / `rounded-2xl`, `16pt`):** `NexusPrimaryButton`, `OnyxCTA`, web login inputs, and auth alert boxes.
- **Cards, Stat Tiles & Centered Modals (`24px` / `rounded-3xl`, `nexusCard(radius: 24)`):** Dashboard section cards, the three gradient Stat Cards, `MorphPanel`, and `TaskDetailPanel` (`sm:rounded-3xl`, full-bleed on phones).
- **Floating Chrome & Auth Hero (`26px` to `38px`):** Mobile floating tab bar (`26px`), mobile More sheet top corners (`28px`), and the frosted login card (`38pt` iOS / `40px` web).
- **Full Capsules (`9999px` / `Capsule()`):** Status chips (`NexusChip`, `StatusPill`), avatars, switches, search pills, and count badges. Never make every button, card, and input a full pill.

## Components

### Buttons
Authoritative Onyx primary buttons lead each screen; supporting actions step down quietly to secondary, outline, or ghost treatments.
- **Primary (`button--primary` / `NexusPrimaryButton`):** Onyx fill (`#202023` light / `#e6e8ec`–`#e8eaef` dark), `#ffffff` text (`#11141b`–`#0d1017` dark), `16px` radius, `px-5 py-3` (`15pt` vertical padding on iOS), `>= 44px` touch target.
- **Secondary / Outline / Ghost / Destructive:** Secondary uses `#eef0f4` (`#222732` dark) hovering to `#f1eefe` (`#2a2546` dark); Outline uses `1px solid var(--border)` on canvas; Ghost stays transparent until hover; Destructive uses `#ef4444` (`#f87171` dark) or soft `#ef4444` at 10% tint.
- **States:** Hover lifts subtly (`-1px` on web) or deepens opacity (`bg-primary/90`); Active presses to `scale(0.98)` (`0.97` on shadcn `Button`, spring `response: 0.3, dampingFraction: 0.7` on iOS); Focus shows `2px` Brand Violet ring (`--ring`); Disabled dims to `opacity: 0.4`–`0.5` with `cursor: not-allowed` and no press scale.

### Inputs & Auth Forms
Operational inputs stay calm and border-light, while signed-out auth forms carry higher-contrast edges over translucent glass.
- **Standard Workspace Input (`Input` / `NXSoftField`):** `10px`–`12px` radius, muted fill (`bg-muted/40` web / `NX.muted` iOS), `1px` hairline border on web (borderless until focus/error on iOS), `14px` text desktop / `16px` mobile (`max-width: 767.98px`). Focus switches to `bg-background` with Brand Violet border and `2px` soft ring (`--ring/20` web, `NX.violet 0.55` 1.5pt iOS); Error switches to `--destructive` (`NX.danger 0.7`) border.
- **Approved Login & Auth Input:** `16px` radius, `padding: 15px 18px` (`px-5 py-4` web), fill `rgba(255, 255, 255, 0.85)` on web and `rgba(255, 255, 255, 0.88)` on iOS, resting border `1px solid #837ba0`, and focus border/ring `#7b68ee`. Local secondary labels on the login card use `#525a64`, and the web `"or"` divider renders at `11px` bold.
- **OTP Input (`OneTimeCodeField`):** Centered 6-digit ASCII numeric monospace (`26pt` bold, `10pt` tracking) with `.oneTimeCode` autofill.

### Cards & Dashboard Stat Cards
Standard cards stay quiet on the canvas; the three Dashboard Stat Cards are currently the only colorful gradient hero row (provisional, Menunggu keputusan Berlin after full screen review).
- **Soft Surface Card (`.card` / `nexusCard`):** `24px` radius, `#ffffff` (`#1c2130` iOS dark / `#181c25` web dark) fill, `1px` hairline border (`#e6e8ec` / `#333b52` / `#2a2f3a`), `16px`–`20px` padding. Interactive cards opt in (`.card--interactive`) to `-2px` hover lift, subtle primary border, and `--shadow-pop`.
- **Dashboard Gradient Stat Cards (`StatCardButton` / `StatCardView`, Provisional / Menunggu keputusan Berlin):** 3-column equal-height row (`Projects` `#c4b5fd -> #7c3aed`, `Tasks` `#6ee7b7 -> #059669`, `Quests` `#fcd34d -> #ea580c`), `24px` radius, `150deg` gradient, frosted white icon badge (`bg-white/25`), Plus Jakarta Sans bold figure (`30px`–`36px`), and shared-layout spring morph into a centered detail panel (`max-w-lg` web / `560pt` iOS). Pending owner decision after full screen review. On load error, displays an explicit retry prompt instead of a fake zero.

### Chips & Status Pills
Compact full-capsule indicators engineered for AA legibility without visual clutter.
- **Dual-Color AA Chip (`NexusChip` / `.chip`):** `9999px` capsule, `px-2.5 py-1` (`8pt` x `4pt` iOS), `11px`–`12px` semibold/bold Inter (`>= 11px` floor). Uses `ChipTone` (16% tint wash + AA deeper foreground on light; bright tone on dark) or web `--st-*` status tokens with optional 6px leading status dot.
- **Counter Badges:** Capped strictly at `99+` across sidebar rows, dashboard notification bell, and mobile tab bar icons (`count > 99 ? "99+" : String(count)`), never overflowing or obscuring icons.

### Navigation & Page Tabs
Calm, grouped navigation with clear active indicators that survive icon-only collapse and mobile viewports.
- **Desktop / iPad Sidebar (`AppSidebar` / `SidebarRoot`):** Grouped under sentence-case headers (`Home`, `Work`, `Team`, `System`), active item highlighted with `#f1eefe` wash and `#6750cf` / `#292d34` foreground (`#2a2546` / `#b9acff` dark), integrated Search (`Cmd+K`) + GIDEON trigger, bottom fade when scrollable, and user profile + theme/language/shortcut footer.
- **Mobile Navigation (`MobileTabBar` / `TabView`):** 5 primary slots (`Home`, `Messages`, `Calendar`, `Projects`, `More`). Web floats a `26px` opaque glass-edged pill with spring-sliding active lozenge (`.glass-indicator`), hiding automatically while typing; `More` opens a `28px` top-rounded sheet closable via Escape or close button (`44x44px`).
- **Underline Page Tabs (`PageTabs` / `NXUnderlineTabs`):** Horizontal scroll-snapped underline strip (`2px` foreground active bar, `14px` medium/semibold text, quiet muted count pills, `min-h-11` on touch) with whole-tab clipping, edge fades, and chevron overflow cues.
- **Segmented Toggle (`Segmented`):** Inline light track (`bg-muted`, `rounded-lg`) with raised active surface (`bg-background shadow-sm`), never heavy black pills.

### Modals & Centered Task Detail
Focused work opens centered with predictable Escape dismissal, focus trapping, and scroll-lock compensation.
- **Centered Web Task Detail (`TaskDetailPanel`):** Opens centered (`max-w-3xl` / `768px`, `sm:h-[min(92dvh,900px)]`, `sm:rounded-3xl`, `shadow-pop`), never as a right-hand side peek. Performs a manual FLIP transform morph from the clicked card's live bounding rect and shrinks back symmetrically on close; degrades to a quick fade under reduced motion. Inside: editable hero title, structured property rows, comments, attachments, and TipTap block body.
- **Morph & Standard Dialogs (`MorphPanel` / `DialogContent`):** `24px` radius (`rounded-3xl`) for rich panels and `12px`–`16px` for alert confirmations, plain scrim without per-frame animated blur, keyboard focus trap (`useModalFocusTrap`), and `Escape` to dismiss.

### Empty, Loading & Error States
Every data surface ships all three operational states using one shared component pair (`EmptyState` + `LoadError` on Web; `EmptyState` + `LoadErrorView` on iOS).
- **Empty State:** Calm centered layout with a muted icon in a soft circle (`44px`–`56px`, `bg-muted`), clear title, concise reason explaining why it is empty, and one actionable CTA (`EmptyAction`, `min-h-11` on touch; outline secondary variant when the header already shows the same primary CTA).
- **Loading State:** Content-shaped `Skeleton` blocks or contextual inline progress (`Signing you in...`), never a bare infinite spinner over a blank screen.
- **Error State (`LoadError` / `LoadErrorView`):** Four honest shapes (`offline`, `notFound`, `forbidden`, `server`) with specific recovery actions (`Try again` button for transient/offline failures; no misleading retry on 403/404).

### Switches & Selection Controls
- **Switch (`Switch`):** `36px x 20px` capsule with `.tap-area` extending hit target by `12px` on touch screens. Checked state always uses `--switch-on` (`#7b68ee` light / `#8b7bf0` dark), never Onyx; unchecked track uses `--control-border` (`#878e98` light / `#6b7381` dark) for >= 3:1 contrast; keyboard focus uses a `2px` outline in `--ring`.

## Do's and Don'ts

### Do:
- **Do** use Onyx (`#202023` light / `#e6e8ec`–`#e8eaef` dark) for primary CTAs and Brand Violet (`#7b68ee` fill, `#6247d6` light text/small fill, `#b3a6ff` dark text) for focus rings, active switches, links, and selection highlights.
- **Do** define cards with soft 24px corners (`rounded-3xl` / `nexusCard(radius: 24)`) and 1px hairline borders (`#e6e8ec` light / `#333b52` iOS dark / `#2a2f3a` web dark) over `#f8f9fb` / `#0d1017`–`#11141b` canvases.
- **Do** apply the approved auth form tokens on login, register, and reset screens: `#837ba0` input border, `white/85` (web) or `white/88` (iOS) input fill, `#7b68ee` focus ring, `#525a64` local secondary text on the frosted login card, and `11px` for the web `"or"` divider while keeping global `--muted-foreground` / `NX.mutedFg` at `#656d76`.
- **Do** treat the three Dashboard Stat Card pastel-to-rich gradients (`Projects` `#c4b5fd` to `#7c3aed`, `Tasks` `#6ee7b7` to `#059669`, `Quests` `#fcd34d` to `#ea580c`) as provisional (Menunggu keputusan Berlin / pending owner decision after full screen review) rather than extending this gradient style to other cards.
- **Do** open Web task details in the centered `TaskDetailPanel` modal (`max-w-3xl`, `sm:rounded-3xl`) with FLIP morph and full keyboard Escape + focus-trap support.
- **Do** use `Plus Jakarta Sans` for display/headings and `Inter` for body/UI at `>= 11px` / `11pt`, and use `Font.custom(..., size:, relativeTo:)` on new iOS screens to honor Dynamic Type.
- **Do** pair every data view with complete Empty, Loading, and Error states (`EmptyState`, `Skeleton`, `LoadError` / `LoadErrorView`) stating the cause and the next recovery action.
- **Do** honor `prefers-reduced-motion` / `accessibilityReduceMotion` on every morph, reveal, and counter animation.

### Don't:
- **Don't** use the em dash character (U+2014) anywhere in UI copy (R-02); use a comma, period, colon, or parentheses instead.
- **Don't** ship buttons or interactive controls smaller than `44x44pt` / `44x44px`, including dense iOS toolbars with more than 3 to 4 actions (R-03); expand small hit areas with `.tap-area` / `pointer-coarse:min-h-11` on web and `.touchTarget44(drawn:)` on iOS.
- **Don't** render text smaller than `11pt` / `11px` or use fixed-size fonts without Dynamic Type (`relativeTo:`) on new iOS screens (R-03).
- **Don't** place decorative emoji (such as hourglass, paperclip, or trophy glyphs) or decorative sparkle glyphs (`✦` / `Sparkles`) in copy, chips, or buttons outside genuine GIDEON assistant context (R-04).
- **Don't** apply uniform floating drop shadows across all passive cards (R-12); reserve shadows for floating chrome, modals, popovers, and primary focus cards, and use 1px hairline borders everywhere else.
- **Don't** apply glassmorphism (`backdrop-filter` / SwiftUI material) to more than 1 to 2 elements at once (R-10); on iOS restrict translucent materials to system bars, floating chrome, and the auth card.
- **Don't** show uncapped numeric badges such as `406` overflowing or overlapping icons; always cap notification and unread counters at `99+` (R-09).
- **Don't** leave dead buttons with no action or ship data screens without Empty, Loading, and Error states that provide a clear recovery path (R-26, R-27).
- **Don't** hardcode raw hex colors in views that break Dark Mode or iOS Increase Contrast; always reference semantic CSS variables or `NX.*` / `ChipTone` tokens (R-25, R-34).
- **Don't** display realistic-looking fabricated numbers, metrics, testimonials, or fake user names in production screens; render real data, honest zero states, or explicitly labeled placeholders (R-17, R-38).
