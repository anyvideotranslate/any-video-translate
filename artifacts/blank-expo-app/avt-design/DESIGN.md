# Any Video Translate: new design (replaces brand/BRAND.md entirely)

Reference screens: screens/*.html (open in a browser). Match layout, spacing, sizes,
colours and text exactly, building them as React Native screens. The HTML is only a
visual reference; ignore the <x-dc>, <helmet> and script wrappers. Style.html shows
the colours and type.

## Colours
  Cream          #FAF6F0  app background
  White          #FFFFFF  cards, tab bar, inputs
  Plum           #24173A  main text, dark cards, active toggles
  Plum light     #3D2763  end of dark card gradient (160deg, Plum -> Plum light)
  Marigold       #F4A62A  main buttons (with Plum text), progress, highlights
  Marigold tint  #FCEBCB  credits chip, selected items, active tab background
  Marigold deep  #8A5300  links and small accent text on cream
  Taupe          #6B6274  secondary text
  Line           #ECE4D9  dividers, borders
  Leaf           #2E7D5B  "Ready" and success; Leaf tint #DFF1E7

## Typography: Anek (Google Fonts), one family for every script
  Install: @expo-google-fonts/anek-latin plus anek-tamil, anek-devanagari,
  anek-malayalam, anek-telugu, anek-kannada, anek-bangla (and others as needed).
  Use the matching Anek script font wherever a language name or transcript is shown
  in that script.
  Headlines: Anek Latin Bold, wide (width ~112%, e.g. the "SemiExpanded Bold" style),
             letter-spacing -0.015em. Sizes: 30-32 screen titles, 22-28 section titles.
  Body: Anek Latin Regular/Medium/SemiBold. 17 large, 15-16 normal, 13-14 small.
  Labels: 12px SemiBold, uppercase, letter-spacing 0.08em, Taupe.
  Never go below 12px. Numbers use tabular figures.

## Layout and sizes
  4px spacing grid; screen side padding 16-20px.
  Corners: cards 20px, big cards 26-28px, sheets 28px top, buttons and chips fully round.
  Buttons: 56px tall. Main = Marigold with Plum text. Secondary = Plum outline.
  Touch targets at least 48px. Switches 48-52 x 30-32, Plum when on with Marigold knob.

## Navigation
  Bottom tab bar on the four main screens: Translate, Library, Credits, Me.
  78px tall, white, top border Line. Active tab: icon inside a 60x32 Marigold-tint pill,
  label Bold Plum. Inactive: Taupe.
  Choosing a language and confirming a video open as bottom sheets over a dark overlay.
  Translating and Watch are full screens with a back button (no tab bar).

## Screens and flow
  1. Welcome (first launch only): plum top with two speech bubbles (Tamil -> English),
     headline, "5 free minutes to start", Get started, I already have an account.
  2. Translate (home tab): greeting + "What shall we translate?", credits chip (opens
     Credits). Dark card: "Translate into" language pill (opens Language sheet), large
     dashed "Choose a video or voice note" area, WhatsApp share tip.
     "Pick up where you left off": in-progress and ready translations.
  3. Language sheet: search (accepts native or English names), Recent chips, Indian
     languages then World languages, each shown in its own script plus English name.
  4. Confirm sheet (after picking a file): file name, length, size; Spoken language
     (Detect automatically), Translate into, Original sound; "Uses 4 of your 5 minutes";
     button "Translate · 4 min". If not enough credits, the button becomes
     "Get more minutes" and opens Credits.
  5. Translating: step text + "Step 3 of 4 · about 2 min left", 4-part progress bar,
     LIVE PREVIEW of finished lines (original script above, translation below) as they
     arrive from the server, "Notify me when it's ready" switch,
     "Translate another while you wait".
  6. Watch: video on top; "English voice / Original" switch; Save, Share, New language,
     Rate; "What they said" transcript with timestamps, current line highlighted and
     tappable to jump there.
  7. Library tab: filter chips All / Ready / In progress; Today and Earlier groups;
     statuses: progress bar, "Ready · 42 min left", "Watched", "Removed · translate again".
  8. Credits tab: balance card, 2x2 packs (Most popular on 60, Best value on 500),
     buy button showing the selected pack, "Invite family, you both get 10 min".
  9. Me tab: Guest card with Sign in with Google / Email link; Preferences (Translate
     into, Original sound, Notify when ready); Privacy (Delete right after I watch);
     Support (Help and questions, Contact us: hello@anyvideotranslate.com); Privacy,
     Terms, version.

## Copy rules
  Short, warm, plain. Never show "Unavailable"; show a skeleton while loading.
  Use "minutes" with users, not "credits", except "1 credit = 1 minute".
