# anyvideotranslate.com redesign (replaces the old Chrome extension site)

Reference pages: pages/Main.html (home), pages/Translate.html (web translator),
pages/Watch.html (watch a translation). Match their layout, text, colours, fonts and
spacing exactly. They are responsive: grids use auto-fit and wrap at phone width.
Ignore the <x-dc>, <helmet> and script wrappers; copy the Google Fonts link (Anek)
and the colours from the same design system as the app (see avt-design/DESIGN.md).
Logo: logo.svg. Favicon and social image: icon.png.

## Positioning (applies to every page)
  An international app. The main selling point is natural, authentic-sounding voices
  that keep the speaker's emotion, not "another translator". Indian and African
  languages are mentioned as part of the language list, not as the main focus.

## Pages and routes
  /               Home (Main.html): hero, "Voices that sound like real people" with
                  three playable voice samples, three-step summary, call to action.
  /how-it-works   HowItWorks.html: steps, "Subtitles make you read" band, privacy.
  /languages      Languages.html: search, languages grouped by region, each in its own
                  script; speaker icon = natural voice available. Generate the lists
                  from the backend's real supported-language config, not hardcoded.
  /pricing        Pricing.html: free-minutes banner, four packs, "How minutes work".
  /faq            FAQ.html: questions (native <details>), contact card.
  /translate      Translate.html (signed-in web translator).
  /watch/:id      Watch.html.
  /privacy, /terms   Keep the existing legal text, restyled to match.
  Remove all Chrome extension content, links and install buttons.
  "Get the Android app" / "Get it on Google Play" buttons link to the Play Store
  listing (placeholder until published), using Google's official badge image.

## Voice samples on the home page
  Three short real samples (joyful, emotional, calm): original clip plus our translated
  audio. I will provide the clips; use placeholders until then.

## Web translator: same backend and rules as the app
  - Upload with progress to POST /jobs, poll GET /jobs/{id}, play GET /jobs/{id}/result,
    DELETE on "remove". Allow the website's domain in the backend CORS settings.
  - Same credits system and balance as the app (RevenueCat customer = signed-in user).
  - Free minutes on the web REQUIRE sign-in (Google or email link). The app keeps its
    device-based free minutes. One person gets the 5 free minutes only once, across
    app and web (same account).
  - Buying minutes on the web: RevenueCat Web Billing (or another provider I choose),
    same four packs and local prices. Purchases add to the same balance as the app.
  - Watch page: transcript from the job's utterances with timestamps; clicking a line
    seeks the video; "English voice / Original" switches the audio track; Download saves
    the MP4; ratings go to the backend.
  - "Detected: <language> · Wrong language?" lets the user re-translate once for free.

## Hosting
  Keep Netlify and the domain. The site can be static HTML/CSS/JS calling the backend API.
